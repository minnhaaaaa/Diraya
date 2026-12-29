import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PoolClient } from "pg";
import { postgres } from "./db.ts";
import { databasePool, openProductionDatabase } from "./production-db.ts";

// CREATE ROLE cannot bind parameters. Send a PostgreSQL SCRAM verifier so the
// generated ASCII password never appears in SQL text, including server logs.
function scram(password: string) {
  const salt = randomBytes(16);
  const rounds = 4096;
  const key = pbkdf2Sync(password, salt, rounds, 32, "sha256");
  const sign = (label: string) => createHmac("sha256", key).update(label).digest();
  const stored = createHash("sha256").update(sign("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${rounds}:${salt.toString("base64")}$${stored}:${sign("Server Key").toString("base64")}`;
}

// Serialize the short reservation/clone step on the private maintenance DB.
// The provisioner owns it and a separate, closed, pgvector-only template.
async function reserve(client: PoolClient, tenant: string, password: string) {
  await client.query("SET search_path = pg_catalog");
  await client.query("SET lock_timeout = '60s'");
  await client.query("SELECT pg_advisory_lock(hashtextextended('diraya:bootstrap',0))");
  const access = await client.query(`SELECT 1 FROM pg_roles r
    JOIN pg_database d ON d.datdba=r.oid AND d.datname=current_database()
    JOIN pg_database t ON t.datdba=r.oid AND t.datname='diraya_template'
    WHERE r.rolname=current_user AND r.rolcreatedb AND r.rolcreaterole
      AND NOT (r.rolsuper OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS (SELECT 1 FROM pg_roles a WHERE a.rolname='azure_pg_admin'
        AND pg_has_role(r.oid,a.oid,'MEMBER'))
      AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relkind IN ('r','p','v','f','m') AND relname<>'diraya_bootstrap')
      AND NOT t.datallowconn AND NOT t.datistemplate AND NOT d.datistemplate
      AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',r.oid)))
        WHERE grantee=0 AND privilege_type='CONNECT')`);
  if (!access.rowCount) throw new Error();

  await client.query("BEGIN");
  await client.query(`CREATE TABLE IF NOT EXISTS public.diraya_bootstrap (
    tenant uuid PRIMARY KEY, slot text UNIQUE NOT NULL, role_oid oid UNIQUE NOT NULL, database_oid oid UNIQUE
  )`);
  const identity = await client.query(`SELECT 1 FROM pg_class
    WHERE oid='public.diraya_bootstrap'::regclass AND relowner=current_user::regrole AND relkind='r'
      AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) WHERE grantee<>relowner)`);
  if (!identity.rowCount) throw new Error();
  const { rows: [previous] } = await client.query<{ slot: string; role_oid: number; database_oid: number | null }>(
    "SELECT slot,role_oid,database_oid FROM public.diraya_bootstrap WHERE tenant=$1", [tenant],
  );
  // Never build identifiers from a customer ID. Only our own reserved slot
  // may be resumed and only if the original PostgreSQL objects still exist.
  const slot = previous?.slot ?? randomBytes(16).toString("hex");
  if (!/^[a-f0-9]{32}$/.test(slot)) throw new Error();
  const db = "diraya_" + slot;
  const role = "diraya_app_" + slot;
  const { rows: [existing] } = await client.query(
    "SELECT oid, datallowconn, datdba=current_user::regrole AS owned FROM pg_database WHERE datname=$1", [db],
  );
  if (!previous) {
    if (existing) throw new Error();
    await client.query(`CREATE ROLE ${role} NOLOGIN NOINHERIT PASSWORD '${scram(password)}'`);
    await client.query(`INSERT INTO public.diraya_bootstrap(tenant,slot,role_oid)
      VALUES ($1,$2,$3::regrole)`, [tenant, slot, role]);
  } else {
    const valid = await client.query(`SELECT 1 FROM pg_roles r WHERE r.rolname=$1 AND r.oid=$2
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)`, [role, previous.role_oid]);
    if (!valid.rowCount || (existing && !existing.owned)) throw new Error();
    if (previous.database_oid !== null) {
      if (existing?.oid !== previous.database_oid || !existing.datallowconn) throw new Error();
      await client.query("COMMIT");
      return { db, role };
    }
    if (existing?.datallowconn) throw new Error();
  }
  await client.query("COMMIT");

  // CREATE DATABASE cannot be transactional. Keep it closed until its object
  // ID and CONNECT restrictions commit together, including after a restart.
  if (!existing) await client.query(`CREATE DATABASE ${db} TEMPLATE diraya_template ALLOW_CONNECTIONS false`);
  await client.query("BEGIN");
  await client.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
  const pinned = await client.query(`UPDATE public.diraya_bootstrap SET database_oid=d.oid
    FROM pg_database d WHERE tenant=$1 AND d.datname=$2 AND d.datdba=current_user::regrole
      AND NOT d.datallowconn AND NOT d.datistemplate`, [tenant, db]);
  if (!pinned.rowCount) throw new Error();
  await client.query(`ALTER DATABASE ${db} ALLOW_CONNECTIONS true`);
  await client.query("COMMIT");
  return { db, role };
}

async function bootstrap(url: URL, ca: string | undefined, tenant: string, role: string) {
  const pool = databasePool({ DIRAYA_MIGRATION_DATABASE_URL: url.href, DIRAYA_DATABASE_CA: ca }, "migration");
  try {
    await postgres(pool).transaction(async (tx) => {
      await tx.query("SET LOCAL search_path = public");
      await tx.query("SET LOCAL lock_timeout = '60s'");
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('diraya:migrate',0))");
      // All grants, the binding and login activation commit together. A retry
      // never rotates a password, re-enables a login or restores revoked grants.
      if ((await tx.query("SELECT 1 WHERE to_regclass('public.diraya_tenant') IS NOT NULL")).rows.length) return;
      // Azure's public schema can belong to the managed administrator. Require
      // the template to be clean and locked down before applying any DDL.
      const clean = await tx.query(`SELECT 1 FROM pg_namespace n
        WHERE n.nspname='public'
          AND EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector' AND extnamespace=n.oid)
          AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace=n.oid)
          AND NOT EXISTS (SELECT 1 FROM aclexplode(n.nspacl)
            WHERE grantee=0 AND privilege_type='CREATE')`);
      if (!clean.rows.length) throw new Error();
      await tx.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      for (const file of ["../schema.sql", "../assignments.sql", "../../teams-host/schema.sql"]) {
        await tx.query(await readFile(new URL(file, import.meta.url), "utf8"));
      }
      // Use the operator scripts under this same outer transaction.
      for (const file of ["runtime-grants.sql", "bind-tenant.sql"]) {
        const script = await readFile(new URL("../../../deploy/azure/" + file, import.meta.url), "utf8");
        const wrapper = /^(?:--[^\n]*\n)*\\set ON_ERROR_STOP on\r?\nBEGIN;\r?\n([\s\S]+)\r?\nCOMMIT;\s*$/;
        const body = wrapper.exec(script)?.[1];
        if (!body) throw new Error();
        await tx.query(body.replaceAll(':"runtime_role"', role)
          .replaceAll(":'runtime_role'", `'${role}'`).replaceAll(":'tenant_id'", `'${tenant}'`));
      }
      await tx.query(`GRANT CONNECT ON DATABASE ${url.pathname.slice(1)} TO ${role}`);
      await tx.query(`ALTER ROLE ${role} LOGIN`);
    });
  } finally {
    await pool.end();
  }
}

// For the private provisioning job only. The caller verifies directory authority
// and durably stores a random per-tenant password before the first attempt.
export async function provisionTenant(
  serverUrl: string, tenant: string, password: string, ca?: string,
): Promise<string> {
  let stage = "validation";
  try {
    if (
      typeof tenant !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(tenant) ||
      typeof password !== "string" || !/^[\w-]{43,128}$/.test(password)
    )
      throw new Error();
    const pool = databasePool({ DIRAYA_MIGRATION_DATABASE_URL: serverUrl, DIRAYA_DATABASE_CA: ca }, "migration");
    stage = "reservation";
    let slot;
    try {
      const client = await pool.connect();
      client.on("error", () => {}); // No connection details in process logs.
      try {
        slot = await reserve(client, tenant, password);
      } finally {
        client.release(true); // Closing also rolls back failures and releases the session lock.
      }
    } finally {
      await pool.end();
    }
    stage = "schema installation";
    const url = new URL(serverUrl);
    url.pathname = "/" + slot.db;
    await bootstrap(url, ca, tenant, slot.role);
    stage = "verification";
    url.username = slot.role;
    url.password = password;
    const connection = await openProductionDatabase({
      DIRAYA_DATABASE_URL: url.href, DIRAYA_DATABASE_CA: ca, DIRAYA_DATABASE_POOL_SIZE: "1",
    }, tenant, true);
    await connection.close();
    return url.href;
  } catch {
    throw new Error("Diraya database setup failed during " + stage);
  }
}
