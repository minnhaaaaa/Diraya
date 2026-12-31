import assert from "node:assert/strict";
import { test } from "node:test";
import { cloudflareModel, type Database } from "@diraya/company-brain";
import { createHost, readSettings } from "../src/production.ts";

const tenant = "11111111-1111-4111-8111-111111111111";
const config = {
  DIRAYA_TENANT_ID: tenant,
  DIRAYA_APP_ID: "22222222-2222-4222-8222-222222222222",
  DIRAYA_APP_SECRET: "unused",
  DIRAYA_EMPLOYEES: "33333333-3333-4333-8333-333333333333",
  DIRAYA_RETENTION_DAYS: "7",
  DIRAYA_ORGANISATION: JSON.stringify({
    tenant, primary: "drive", libraries: [{ drive: "drive", host: "test.sharepoint.com" }],
    limits: { revision: "probe", tools: ["search"], maxReplans: 1, maxSteps: 3,
      parallelism: 1, maxModelCalls: 12, allowIntake: true },
  }),
  DIRAYA_MODEL_API_KEY: "answer-secret",
};
const db: Database = {
  async query(sql) {
    assert.ok(sql.includes("has_table_privilege") ||
      sql === "SELECT oauth_connection,exchange_id FROM teams_sign_ins LIMIT 0" ||
      sql === "SELECT connections FROM teams_personal_choices LIMIT 0");
    return { rows: [] };
  },
  async transaction() { throw new Error("Unexpected transaction"); },
};
const vectors = { DIRAYA_EMBEDDING_PROVIDER: "openai", DIRAYA_EMBEDDING_API_KEY: "vector-secret" };

test("the Teams host only sends text to the separately approved answer and embedding accounts", async t => {
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body));
    assert.equal(init?.redirect, "error");
    assert.doesNotMatch(String(init?.body), /answer-secret|vector-secret/);
    seen.push(url);
    if (url === "https://api.openai.com/v1/embeddings") {
      assert.equal(headers.get("authorization"), "Bearer vector-secret");
      assert.equal(body.model, "text-embedding-3-small");
      return Response.json({ data: [{ index: 0, embedding: [1] }] });
    }
    if (url === "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents") {
      assert.equal(headers.get("x-goog-api-key"), "vector-secret");
      return Response.json({ embeddings: [{ values: [2] }] });
    }
    const text = JSON.stringify({ evidence: "constant", answer: "60." });
    if (url === "https://api.anthropic.com/v1/messages") {
      assert.equal(headers.get("x-api-key"), "answer-secret");
      assert.equal(body.model, "claude-test");
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    }
    assert.equal(url, "https://api.grok.com/v1/responses");
    assert.equal(headers.get("authorization"), "Bearer answer-secret");
    assert.equal(body.model, "grok-test");
    return Response.json({ status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text }] },
    ] });
  });
  for (const answer of ["grok", "claude"]) {
    for (const vector of ["gemini", "openai"]) {
      const env = {
        ...config, ...vectors, DIRAYA_MODEL_PROVIDER: answer, DIRAYA_MODEL: answer + "-test",
        DIRAYA_EMBEDDING_PROVIDER: vector,
      };
      const web = await createHost("application", db, env);
      const worker = await createHost("worker", db, env);
      const model = web.host.brain.models;
      assert.equal(model.space, worker.host.brain.models.space);
      assert.equal(model.space, vector === "gemini" ? "gemini-embedding-2:qa-v1" : "text-embedding-3-small");
      assert.equal(model.dimensions, 1536);
      assert.deepEqual(await worker.host.brain.models.embed(["source"], "passage"), [[vector === "gemini" ? 2 : 1]]);
      assert.equal((await model.generate("value?", [{ id: 7, text: "constant of 60" }]))[0]?.evidence, 7);
      assert.ok(model.plan && model.verifyObjective && model.interpret && model.graph && model.planDraft);
    }
  }
  assert.equal(seen.length, 8);
});

test("missing, shared, unexpected or unapproved embedding credentials block startup", async () => {
  for (const provider of ["grok", "claude"]) {
    const env = { ...config, DIRAYA_MODEL_PROVIDER: provider, DIRAYA_MODEL: provider + "-test" };
    for (const bad of [
      {}, { ...vectors, DIRAYA_EMBEDDING_PROVIDER: "other" },
      { ...vectors, DIRAYA_EMBEDDING_API_KEY: "" },
      { ...vectors, DIRAYA_EMBEDDING_API_KEY: config.DIRAYA_MODEL_API_KEY },
    ]) assert.throws(() => readSettings({ ...env, ...bad }), /Check DIRAYA_EMBEDDING_/);
    await assert.rejects(createHost("worker", db, { ...env, ...vectors, DIRAYA_MODEL: "wrong" }), /Invalid/);
  }
  assert.throws(() => readSettings({
    ...config, ...vectors, DIRAYA_MODEL_PROVIDER: "gemini", DIRAYA_MODEL: "gemini-test",
  }), /Unexpected embedding credentials/);
});

test("Workers AI requires the configured account and fixed generation model, without a second provider", async t => {
  const account = "a".repeat(32);
  const env = {
    ...config, DIRAYA_MODEL_PROVIDER: "cloudflare", DIRAYA_MODEL: cloudflareModel, DIRAYA_CLOUDFLARE_ACCOUNT_ID: account,
  };
  assert.throws(() => readSettings({ ...env, DIRAYA_CLOUDFLARE_ACCOUNT_ID: "other" }), /CLOUDFLARE_ACCOUNT_ID/);
  assert.throws(() => readSettings({ ...env, DIRAYA_MODEL: "other" }), /DIRAYA_MODEL/);
  assert.throws(() => readSettings({ ...env, ...vectors }), /Unexpected embedding credentials/);
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/" + cloudflareModel);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer answer-secret");
    return Response.json({ success: true, result: { response: { verdicts: ["supported"] } } });
  });
  const { host } = await createHost("application", db, env);
  assert.equal(host.brain.models.space, "@cf/baai/bge-m3");
  assert.deepEqual(await host.brain.models.verify("q", [{ statement: "A", quote: "A" }]), [true]);
});
