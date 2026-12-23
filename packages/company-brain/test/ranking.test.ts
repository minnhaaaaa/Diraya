import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkPages, reciprocalRankFusion, terms, validateVectors } from "../src/ranking.ts";
import { openAI } from "../src/openai.ts";

test("RRF gives a chunk common to both lists two independent votes, starting at rank 1", () => {
  const r = reciprocalRankFusion([
    ["z", "z", "both"],
    ["a", "both"],
  ]);
  assert.deepEqual(r, [
    { id: "both", score: 2 / 62 },
    { id: "a", score: 1 / 61 },
    { id: "z", score: 1 / 61 },
  ]);
  assert.deepEqual(reciprocalRankFusion([[], ["one"]]), [{ id: "one", score: 1 / 61 }]);
  assert.deepEqual(reciprocalRankFusion([[], []]), []);
});

test("normalisation is bilingual and chunk overlap never changes page attribution", () => {
  assert.deepEqual(terms("الإِجـازة ١٢٣ ID-4"), ["الاجازة", "123", "id", "4"]);
  const chunks = chunkPages(["", "تعليمات", "chunk ".repeat(700)]);
  assert.deepEqual(chunks[0], { page: 2, text: "تعليمات" });
  assert.ok(chunks.length > 3);
  assert.ok(chunks.slice(1).every((c) => c.page === 3 && c.text.length <= 1200));
});

test("reject missing, invalid, zero and wrong-dimension embeddings", () => {
  for (const v of [[], [[0, 0]], [[NaN, 1]], [[1]], [[Infinity, 1]]]) {
    assert.throws(() => validateVectors(v, 2, 1));
  }
});

test("OpenAI adapter restores embedding order, requests structured evidence, handles refusals", async () => {
  const model = openAI(
    async () => "test-only",
    "selected-model",
    async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(url).endsWith("embeddings")) {
        return Response.json({
          data: [
            { index: 1, embedding: [2] },
            { index: 0, embedding: [1] },
          ],
        });
      }
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(JSON.parse(body.input).sources, [{ id: "E1", text: "source" }]);
      return Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal" }] }],
      });
    },
  );
  assert.deepEqual(await model.embed(["a", "b"], "passage"), [[1], [2]]);
  assert.deepEqual(await model.generate("?", [{ id: 1, text: "source" }]), []);
});

test("the adapter resolves only issued citation IDs to the original passage and quote", async () => {
  let citation = "E2";
  const adapter = openAI(
    async () => "test-only",
    "selected-model",
    async () =>
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({ citation, statement: "a statement" }),
              },
            ],
          },
        ],
      }),
  );
  const evidence = [
    { id: 1, text: "First." },
    { id: 2, text: "Second." },
  ];
  assert.deepEqual(await adapter.generate("question", evidence), [
    { statement: "a statement", evidence: 2, quote: "Second." },
  ]);
  citation = "E3";
  assert.deepEqual(await adapter.generate("question", evidence), []);
});

test("background worker follows all delta pages, drains work and respects cancellation", async () => {
  const { runWorker } = await import("../src/worker.ts");
  const controller = new AbortController();
  const calls: string[] = [];
  let pages = 0;
  await runWorker(
    {
      async syncPage() {
        calls.push("delta");
        return { more: ++pages < 2, reset: false };
      },
      async indexNext() {
        controller.abort();
        return "indexed";
      },
    },
    controller.signal,
    10000,
    (event) => calls.push(event),
  );
  assert.deepEqual(calls, ["delta", "delta", "reconciled", "indexed"]);
});
