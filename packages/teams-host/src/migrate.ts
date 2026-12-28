// Applies this package's tables with the separate migration credential. Run the
// Company Brain's own db:migrate first.
import { readFile } from "node:fs/promises";
import { postgres } from "@diraya/company-brain";
import { databasePool } from "../../company-brain/src/production-db.ts";

const pool = databasePool(process.env, "migration");
try {
  const sql = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await postgres(pool).transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('diraya:migrate',0))");
    await tx.query(sql);
  });
  console.log("Teams database migration complete");
} catch (error) {
  // Driver errors can contain connection details.
  const code = String((error as { code?: unknown } | null)?.code ?? "");
  console.error("Teams database migration failed" + (/^[0-9A-Z]{5}$/.test(code) ? ` (SQLSTATE ${code})` : ""));
  process.exitCode = 1;
} finally {
  await pool.end();
}
