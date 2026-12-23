import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { companyBrain, openAI } from "../src/index.ts";
import { terms } from "../src/ranking.ts";
import { pdf } from "./pdf.ts";

// Only public implementation facts go to the API. Never accept a document or tenant as input.
const facts = new Map([
  ["ranking", "Diraya uses a constant of 60 for reciprocal rank fusion."],
  ["access", "Diraya checks file access for every reader before sharing an answer."],
]);

test("approved OpenAI project answers across languages and abstains on missing evidence", async (t) => {
  const { DIRAYA_TEST_OPENAI_KEY: key, DIRAYA_TEST_OPENAI_MODEL: model } = process.env;
  if (!key?.trim() || !model?.trim()) throw new Error("Configure a dedicated test project and model first.");
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  const brain = companyBrain({
    db,
    models: openAI(async () => key, model),
    library: {
      tenant: "provider-test",
      drive: "public-facts",
      changes: async () => ({
        cursor: "done",
        more: false,
        changes: [...facts.keys()].map((item) => ({ item, etag: "v1" })),
      }),
      isCurrent: async () => true,
      download: async ({ item }) => pdf(facts.get(item)!),
      inspect: async ({ item }) => ({ title: item, url: "https://github.com/minnhaaaaa/Diraya" }),
    },
    authorize: async () => true,
    allowText: async () => true,
    onAbstention: (reason) => t.diagnostic(reason),
  });
  await brain.connect();
  await brain.syncPage();
  for (const item of facts.keys()) assert.equal(await brain.indexNext(), "indexed", item);
  const context = { actor: "reviewer", assignment: "provider-test", purpose: "evaluation", audience: [] };
  for (const question of [
    "What numeric constant does Diraya use for reciprocal rank fusion? Include the number in a sentence.",
    "ما قيمة الثابت المستخدم في دمج الرتب التبادلي؟ اذكر الرقم في جملة عربية.",
  ]) {
    await t.test(question, async () => {
      const result = await brain.ask(context, question);
      assert.equal(result.status, "answered");
      const { statement, citation } = result.claims[0]!;
      assert.equal(citation.quote, facts.get("ranking"));
      assert.equal(citation.page, 1);
      assert.ok(terms(statement).includes("60"));
      assert.ok((question.startsWith("ما") ? /\p{Script=Arabic}/u : /\p{Script=Latin}/u).test(statement));
    });
  }
  for (const question of ["When was Diraya founded?", "متى تأسست دراية؟"]) {
    await t.test(question, async () => {
      assert.equal((await brain.ask(context, question)).status, "insufficient_evidence");
    });
  }
});
