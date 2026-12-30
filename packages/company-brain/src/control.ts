import { setTimeout as sleep } from "node:timers/promises";
import { postgres } from "./db.ts";
import { enrolments } from "./enrolment.ts";
import { databasePool } from "./production-db.ts";
import type { Settings } from "./tenants.ts";

export function selfService(env: Settings) {
  if (env.DIRAYA_PROVISION_URL !== undefined)
    throw new Error("Provisioning credentials belong only on the private provisioner");
  return env.DIRAYA_CONTROL_URL !== undefined;
}

export async function control(env: Settings) {
  if (["TENANTS","DATABASE_URL","TENANT_ID","ORGANISATION","MIGRATION_DATABASE_URL","MODEL_API_KEY",
    "SOURCE_ADMINS","BACKGROUND_GRANTS","EMPLOYEES","TEAMS_POLICY"].some(name => env["DIRAYA_" + name] !== undefined)
    || Object.keys(env).some(k => /^DIRAYA_.*_(DATABASE_URL|ORGANISATION|BACKGROUND_GRANTS)$/.test(k)))
    throw new Error("Do not mix fixed tenant settings with self-service");
  const changes = new EventTarget();
  const pool = databasePool({
    DIRAYA_DATABASE_URL: env.DIRAYA_CONTROL_URL, DIRAYA_DATABASE_CA: env.DIRAYA_DATABASE_CA,
    DIRAYA_DATABASE_POOL_SIZE: "2",
  }, "runtime", async client => {
    // Re-subscribe on every connection, including replacements. One stays open
    // between polls, and both remain available for registry queries.
    client.on("notification", ({ channel, payload }) => {
      if (!payload) changes.dispatchEvent(new Event(channel));
    });
    try {
      await client.query("LISTEN diraya_provision; LISTEN diraya_refresh; LISTEN diraya_rollout");
    } catch {
      console.error("Diraya notifications unavailable. Checking periodically.");
    }
  });
  try {
    const db = postgres(pool);
    // Check the registry upgrade before admitting administrators or claiming work.
    await db.query("SELECT install_after, install_ticket, watch_grants FROM diraya_enrolments WHERE false");
    const registry = enrolments(db, env.DIRAYA_SETUP_KEY ?? "", Number(env.DIRAYA_MAX_ORGANISATIONS));
    const check = await db.query(`SELECT 1 FROM pg_roles r JOIN pg_database d ON d.datname=current_database()
      WHERE r.rolname=current_user AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls
        OR has_schema_privilege('public','CREATE') OR has_database_privilege(d.oid,'CREATE')
        OR has_table_privilege('diraya_enrolments','DELETE,TRUNCATE,TRIGGER')
        OR pg_has_role((SELECT relowner FROM pg_class WHERE oid='diraya_enrolments'::regclass),'MEMBER'))
      AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
        WHERE a.grantee=0 AND a.privilege_type='CONNECT')
      AND has_table_privilege('diraya_enrolments','SELECT')
      AND has_table_privilege('diraya_enrolments','INSERT')
      AND has_table_privilege('diraya_enrolments','UPDATE')`);
    if (check.rows.length !== 1) throw new Error();
    return { registry, supervise: supervise.bind(null, changes), close: () => pool.end() };
  } catch {
    await pool.end();
    throw new Error("Check the restricted control database, schema, capacity and setup key");
  }
}

// Register before reading durable state. A hint during a running task skips its
// next sleep, without starting a concurrent task or losing a committed change.
export async function supervise(
  changes: EventTarget, channel: "diraya_provision" | "diraya_refresh" | "diraya_rollout",
  signal: AbortSignal, task: () => Promise<unknown>,
) {
  while (!signal.aborted) {
    const pending = new AbortController();
    const wake = () => pending.abort();
    changes.addEventListener(channel, wake, { once: true });
    let more;
    try {
      more = await task();
    } catch {
      console.error("Diraya control database refresh failed");
    }
    if (more !== true && !pending.signal.aborted)
      await sleep(10000, undefined, { signal: AbortSignal.any([signal, pending.signal]) }).catch(() => {});
    changes.removeEventListener(channel, wake);
  }
}
