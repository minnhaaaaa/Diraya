import { tenantSettings } from "./tenants.ts";
import { readFile } from "node:fs/promises";
import { DatabaseError } from "pg";
import { postgres } from "./db.ts";
import { openRuntime } from "./runtime.ts";
import { checkPdfTools } from "./pdf.ts";
import { checkStorage, databasePool, openProductionDatabase } from "./production-db.ts";
import { productionProfile, readProductionProfile } from "./production.ts";

async function migrate() {
  const pool = databasePool(process.env, "migration");
  let stage = "loading SQL scripts";
  try {
    const scripts = await Promise.all(
      ["schema.sql", "assignments.sql"].map(async (name) => ({
        name,
        sql: await readFile(new URL("../" + name, import.meta.url), "utf8"),
      })),
    );
    stage = "opening the migration transaction";
    await postgres(pool).transaction(async (tx) => {
      stage = "acquiring the migration lock";
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('diraya:migrate',0))");
      for (const script of scripts) {
        stage = script.name;
        await tx.query(script.sql);
      }
      stage = "checking storage";
      await checkStorage(tx);
      stage = "committing the migration";
    });
  } catch (error) {
    const code = error instanceof DatabaseError ? error.code : undefined;
    const status = code && /^[0-9A-Z]{5}$/.test(code) ? " (SQLSTATE " + code + ")" : "";
    throw new Error("Diraya migration failed during " + stage + status);
  } finally {
    await pool.end();
  }
}

async function check() {
  for (const env of tenantSettings(process.env)) {
    const { tenant } = productionProfile(readProductionProfile(env.DIRAYA_ORGANISATION ?? ""));
    const shared = process.env.DIRAYA_TENANTS !== undefined;
    if (shared && tenant !== env.DIRAYA_TENANT_ID) throw new Error("Directory mismatch");
    const connection = await openProductionDatabase(env, tenant, shared);
    await connection.close();
  }
  await checkPdfTools();
}

// Do not print raw driver errors, JSON or subprocess output.
try {
  if (process.argv[2] === "migrate") {
    await migrate();
    console.log("Diraya database migration complete");
  } else if (process.argv[2] === "check") {
    await check();
    console.log("Organisation settings, PostgreSQL, pgvector, Poppler and Arabic/English OCR checks passed");
  } else if (process.argv[2] === "check-host") {
    // Validate both entry points, including the Teams schema. No listeners or sync jobs.
    const selected = process.argv[3];
    if (selected && !["application", "worker"].includes(selected)) throw new Error("Unknown host role");
    for (const role of ["application", "worker"] as const) {
      if (selected && selected !== role) continue;
      const runtime = await openRuntime(role);
      await runtime.close();
      console.log("Diraya " + role + " host check passed");
    }
  } else throw new Error("Use pnpm db:migrate, pnpm production:check or pnpm production:check-host");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Production setup failed");
  process.exitCode = 1;
}
