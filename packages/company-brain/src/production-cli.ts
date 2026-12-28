import { readFile } from "node:fs/promises";
import { postgres } from "./db.ts";
import { checkPdfTools } from "./pdf.ts";
import { checkStorage, databasePool, openProductionDatabase } from "./production-db.ts";
import { productionProfile, readProductionProfile } from "./production.ts";

async function migrate() {
  const pool = databasePool(process.env, "migration");
  try {
    const scripts = await Promise.all(
      ["schema.sql", "assignments.sql"].map((name) =>
        readFile(new URL("../" + name, import.meta.url), "utf8"),
      ),
    );
    await postgres(pool).transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('diraya:migrate',0))");
      for (const script of scripts) await tx.query(script);
      await checkStorage(tx);
    });
  } catch {
    throw new Error(
      "Diraya migration failed. Check the migration connection, scripts, pgvector and privileges",
    );
  } finally {
    await pool.end();
  }
}

async function check() {
  productionProfile(readProductionProfile());
  const connection = await openProductionDatabase();
  try {
    await checkPdfTools();
  } finally {
    await connection.close();
  }
}

// Do not print raw driver errors, JSON or subprocess output.
try {
  if (process.argv[2] === "migrate") {
    await migrate();
    console.log("Diraya database migration complete");
  } else if (process.argv[2] === "check") {
    await check();
    console.log("Organisation settings, PostgreSQL, pgvector, Poppler and Arabic/English OCR checks passed");
  } else throw new Error("Use pnpm db:migrate or pnpm production:check");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Production setup failed");
  process.exitCode = 1;
}
