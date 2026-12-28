import { Pool } from "pg";
import { postgres, type SQL } from "./db.ts";

type Settings = Readonly<Record<string, string | undefined>>;

export function databasePool(env: Settings, purpose: "runtime" | "migration") {
  const key = purpose === "runtime" ? "DIRAYA_DATABASE_URL" : "DIRAYA_MIGRATION_DATABASE_URL";
  try {
    const url = new URL(env[key] ?? "");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const port = url.port ? Number(url.port) : 5432;
    const [user, password, database] = [url.username, url.password, url.pathname.slice(1)].map(
      decodeURIComponent,
    );
    const size = purpose === "runtime" ? (env.DIRAYA_DATABASE_POOL_SIZE ?? "10") : "1";
    // Pass only explicit pg options. URL parameters must never override the TLS policy.
    if (
      !["postgresql:", "postgres:"].includes(url.protocol) ||
      !host ||
      !port ||
      !user ||
      !password ||
      !database ||
      database.includes("/") ||
      [user, password, database].some((s) => /[\x00-\x1f\x7f]/u.test(s)) ||
      url.hash ||
      (url.search && url.search !== "?sslmode=verify-full") ||
      !/^[1-9]\d*$/.test(size) ||
      !Number.isSafeInteger(Number(size))
    )
      throw new Error();
    const pool = new Pool({
      host,
      port,
      database,
      user,
      password,
      ssl: { rejectUnauthorized: true, ca: env.DIRAYA_DATABASE_CA || undefined },
      max: Number(size),
      connectionTimeoutMillis: 10_000,
    });
    // pg evicts a broken idle connection. Keep connection details out of process logs.
    pool.on("error", () => console.error("Diraya database connection lost"));
    return pool;
  } catch {
    throw new Error("Check " + key + " and DIRAYA_DATABASE_POOL_SIZE");
  }
}

// Parse the current columns and functions without scanning or changing company records.
export async function checkStorage(db: SQL) {
  await db.query(`SELECT '[1]'::vector <=> '[1]'::vector,
      brain_record_ids(''), brain_run_drives('', '[]'::jsonb),
      (SELECT scan_state FROM brain_sources WHERE false),
      (SELECT file_id FROM brain_files WHERE false),
      (SELECT graph_checked_at FROM brain_chunks WHERE false),
      (SELECT turn_until FROM assignments WHERE false),
      (SELECT evidence_drives FROM assignment_revisions WHERE false),
      (SELECT mail_excerpt FROM assignment_findings WHERE false),
      (SELECT work_id FROM assignment_group_events WHERE false),
      (SELECT evidence_drives FROM assignment_runs WHERE false),
      (SELECT human_input FROM assignment_runs WHERE false),
      (SELECT execution_digest FROM assignment_drafts WHERE false),
      (SELECT drive FROM assignment_documents WHERE false)
    WHERE false`);
  const { rows } = await db.query(`SELECT 1 FROM (VALUES
      ('brain_sources','UPDATE DELETE'), ('brain_files','UPDATE DELETE'), ('brain_chunks','UPDATE'), ('brain_relationships',''),
      ('brain_source_changes',''), ('brain_source_reviews','UPDATE DELETE'),
      ('assignments','UPDATE DELETE'), ('assignment_revisions','UPDATE'), ('assignment_invitations','UPDATE DELETE'),
      ('assignment_groups','UPDATE'), ('assignment_group_events','UPDATE'), ('assignment_findings','UPDATE DELETE'),
      ('assignment_work','UPDATE DELETE'), ('assignment_runs','UPDATE'), ('assignment_watches','UPDATE DELETE'),
      ('assignment_drafts','UPDATE'), ('assignment_documents','UPDATE')
    ) AS required(relation, changes)
    WHERE NOT has_table_privilege(relation, 'SELECT') OR NOT has_table_privilege(relation, 'INSERT')
       OR (changes LIKE '%UPDATE%' AND NOT has_table_privilege(relation, 'UPDATE'))
       OR (changes LIKE '%DELETE%' AND NOT has_table_privilege(relation, 'DELETE'))
    LIMIT 1`);
  if (rows.length) throw new Error("Missing database privileges");
}

export async function openProductionDatabase(env: Settings = process.env) {
  const pool = databasePool(env, "runtime");
  const db = postgres(pool);
  try {
    await checkStorage(db);
    // A migration URL pasted under the runtime name also passes the table checks.
    const { rows } = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = current_user
      AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls
        OR has_schema_privilege(current_schema(), 'CREATE')
        OR has_database_privilege(current_database(), 'CREATE'))
      AND NOT EXISTS (SELECT 1 FROM pg_class
        WHERE oid IN ('brain_sources'::regclass, 'assignments'::regclass)
          AND pg_has_role(relowner, 'MEMBER'))`);
    if (!rows.length) throw new Error("Expected a restricted runtime role");
    return { db, close: () => pool.end() };
  } catch {
    await pool.end();
    throw new Error("Check the PostgreSQL connection, TLS trust, schema, pgvector and runtime grants");
  }
}
