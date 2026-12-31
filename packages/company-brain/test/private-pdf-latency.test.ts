import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { assignmentMemory, companyBrain } from "../src/index.ts";

test("private PDF planning rechecks the generation grant once after discovery and honours withdrawal", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql", "assignments.sql"]) {
    await db.exec(await readFile(new URL("../" + file, import.meta.url), "utf8"));
  }
  const chat = { tenant: "tenant", actor: "owner", conversation: "private" };
  const memory = assignmentMemory({ db, chat, authorize: async () => true, allowText: async () => true });
  const plans: number[] = [];
  let checks = 0;
  let withdraw = false;
  const brain = companyBrain({
    db,
    library: {
      tenant: chat.tenant, drive: "docs",
      changes: async () => ({ changes: [], cursor: "next", more: false }),
      isCurrent: async () => false, download: async () => null, inspect: async () => null,
    },
    models: {
      space: "private", dimensions: 2,
      interpret: async text => ({ intent: "question", parts: [{ role: "objective", text }] }),
      plan: async brief => {
        plans.push(checks);
        return [{ tool: "search", question: brief.objective, dependencies: [] }];
      },
      embed: async texts => texts.map(() => [1, 0]),
      generate: async () => [], verify: async () => [],
    },
    orchestration: async () => ({
      revision: "policy", maxSteps: 2, maxModelCalls: 8, parallelism: 1,
      tools: ["search", "review"], allowIntake: true, objectiveVerification: "research",
    }),
    allowText: async () => true,
    authorize: async (_, action) => action !== "generate" || ++checks === 1 || !withdraw,
  });
  await brain.connect();
  for (const activity of ["allowed", "revoked"]) {
    const intake = await brain.intake(memory, {
      activity, message: "What is on page three?", purpose: "personal", expiresAt: null,
    });
    assert.ok(intake.status === "ready");
    checks = 0;
    withdraw = activity === "revoked";
    const run = brain.orchestrate(memory, intake.assignment);
    if (withdraw) await assert.rejects(run, /Access denied/);
    else await run;
    assert.deepEqual(plans, [2]);
  }
});
