import { test } from "node:test";
import assert from "node:assert/strict";
import { gemini, openAI } from "../src/index.ts";
import { GenerationUnavailable, VerificationUnavailable } from "../src/answers.ts";
import { checkProvider } from "./provider-cases.ts";

const key = async () => "test-only";
const model = "gemini-3.1-flash-lite";
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/";

function reply(output: object, finishReason = "STOP") {
  const parts = [{ thought: true, text: "ignore" }, { text: JSON.stringify(output) }];
  return Response.json({ candidates: [{ finishReason, content: { parts } }] });
}

test("Gemini uses separate question and passage instructions and preserves batch order", async () => {
  let query = false;
  const adapter = gemini(key, model, async (url, init) => {
    assert.equal(url, endpoint + "gemini-embedding-2:batchEmbedContents");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-only");
    assert.ok(!String(init?.body).includes("test-only"));
    const { requests } = JSON.parse(String(init?.body));
    const texts = query
      ? ["task: question answering | query: كيف؟"]
      : ["title: none | text: one", "title: none | text: اثنان"];
    assert.deepEqual(
      requests,
      texts.map((text) => ({
        model: "models/gemini-embedding-2",
        content: { parts: [{ text }] },
        outputDimensionality: adapter.dimensions,
      })),
    );
    return Response.json({ embeddings: texts.map((_, i) => ({ values: [i + 1] })) });
  });
  assert.notEqual(adapter.space, openAI(key, "approved").space);
  assert.deepEqual(await adapter.embed(["one", "اثنان"], "passage"), [[1], [2]]);
  query = true;
  assert.deepEqual(await adapter.embed(["كيف؟"], "query"), [[1]]);
});

test("Gemini refuses invalid configuration, quota errors, missing vectors and incomplete output", async () => {
  const missing = gemini(
    async () => "",
    model,
    async () => assert.fail("unexpected request"),
  );
  await assert.rejects(missing.embed(["text"], "query"), /unavailable/);
  assert.throws(() => gemini(key, "gemini-x/other?key=x"), /Invalid Gemini model/);
  const denied = gemini(key, model, async () => new Response("sensitive", { status: 429 }));
  await assert.rejects(denied.embed(["text"], "query"), { message: "Gemini request failed: 429" });
  const empty = gemini(key, model, async () => Response.json({ embeddings: [] }));
  await assert.rejects(empty.embed(["text"], "query"), /Missing embeddings/);
  for (const response of [
    Response.json({ promptFeedback: { blockReason: "SAFETY" } }),
    reply({ verdicts: ["supported"] }, "MAX_TOKENS"),
    Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "private" }] } }] }),
  ]) {
    const adapter = gemini(key, model, async () => response);
    await assert.rejects(
      adapter.verify("Q", [{ statement: "A", quote: "evidence" }]),
      /did not complete|Invalid Gemini response/,
    );
  }
});

test("a stalled Gemini verification body hits its own deadline and cannot supply a verdict", async (t) => {
  const controller = new AbortController();
  const deadlines = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const adapter = gemini(key, model, async (_, init) => {
    assert.equal(init?.signal, controller.signal);
    const body = new ReadableStream({
      start(stream) {
        controller.abort(new DOMException("expired", "TimeoutError"));
        stream.error(new DOMException("response was interrupted", "AbortError"));
      },
    });
    return new Response(body);
  });
  await assert.rejects(
    adapter.verify("question", [{ statement: "answer", quote: "quote" }]),
    VerificationUnavailable,
  );
  assert.deepEqual(
    deadlines.mock.calls.map((call) => call.arguments[0]),
    [10_000],
  );
});

test("generation uses a short deadline and never returns partial text or retries embedding failures", async (t) => {
  const signal = new AbortController().signal;
  const deadlines = t.mock.method(AbortSignal, "timeout", () => signal);
  const adapter = gemini(key, model, async (url, init) => {
    assert.equal(init?.signal, signal);
    if (String(url).endsWith("batchEmbedContents")) return new Response("private", { status: 503 });
    assert.equal(JSON.parse(String(init?.body)).generationConfig.maxOutputTokens, 512);
    return reply({ answer: "Draft", evidence: "source" }, "MAX_TOKENS");
  });
  await assert.rejects(adapter.generate("question", [{ id: 1, text: "source" }]), /did not complete/);
  await assert.rejects(adapter.embed(["question"], "query"), { message: "Gemini request failed: 503" });
  assert.deepEqual(
    deadlines.mock.calls.map((c) => c.arguments[0]),
    [10000, 60000],
  );
});

test("timeouts and 503s are classified by stage, credentials and quota errors stay final", async () => {
  const claims = [{ statement: "answer", quote: "evidence" }];
  for (const status of [401, 403, 429, 503]) {
    const adapter = gemini(key, model, async () => new Response("private", { status }));
    await assert.rejects(
      adapter.verify("question", claims),
      status === 503 ? VerificationUnavailable : { message: "Gemini request failed: " + status },
    );
    await assert.rejects(
      adapter.generate("question", [{ id: 1, text: "evidence" }]),
      status === 503 ? GenerationUnavailable : { message: "Gemini request failed: " + status },
    );
  }
  const stalled = gemini(key, model, async () => {
    throw new DOMException("timed out", "TimeoutError");
  });
  await assert.rejects(stalled.verify("question", claims), VerificationUnavailable);
  await assert.rejects(stalled.generate("question", [{ id: 1, text: "source" }]), GenerationUnavailable);
  await assert.rejects(stalled.embed(["question"], "query"), { name: "TimeoutError" });
});

test("Gemini requires one matching quote and explicit support", async () => {
  let evidence = "shared";
  const adapter = gemini(key, model, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(body.contents[0].parts[0].text);
    return reply(input.claims ? { verdicts: ["unsupported"] } : { answer: "Supported?", evidence });
  });
  const sources = [
    { id: 1, text: "shared phrase" },
    { id: 2, text: "shared text" },
  ];
  assert.deepEqual(await adapter.generate("Question?", sources), []);
  evidence = "invented";
  assert.deepEqual(await adapter.generate("Question?", sources), []);
  assert.deepEqual(await adapter.verify("Question?", [{ statement: "Unsupported", quote: "shared text" }]), [
    false,
  ]);
});

test("Gemini test harness exercises bilingual PDFs, RRF and citations with controlled responses", async (t) => {
  let calls = 0;
  const adapter = gemini(key, model, async (url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    if (body.requests) {
      const embeddings = body.requests.map(({ content }: { content: { parts: { text: string }[] } }) => {
        const text = content.parts[0]!.text;
        const values = Array(adapter.dimensions).fill(0);
        values[/rank fusion/i.test(text) ? 0 : /قارئ|sharing|مشاركة/u.test(text) ? 1 : 2] = 1;
        return { values };
      });
      return Response.json({ embeddings });
    }
    assert.equal(url, endpoint + model + ":generateContent");
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.ok(body.systemInstruction.parts[0].text);
    const schema = body.generationConfig.responseJsonSchema;
    const input = JSON.parse(body.contents[0].parts[0].text);
    if (input.claims) {
      assert.equal(body.generationConfig.maxOutputTokens, 128);
      assert.deepEqual(schema.required, ["verdicts"]);
      return reply({ verdicts: ["supported"] });
    }
    assert.equal(body.generationConfig.maxOutputTokens, 512);
    assert.deepEqual(schema.required, ["evidence", "answer"]);
    if (/founded|تأسست/u.test(input.question)) return reply({ answer: "", evidence: "" });
    const ar = input.language === "Arabic";
    if (/rank fusion/i.test(input.question))
      return reply({ evidence: "constant of 60", answer: ar ? "قيمة الثابت هي ٦٠." : "The constant is 60." });
    return reply({
      evidence: "صلاحية كل قارئ",
      answer: ar ? "تتحقق دراية من صلاحية كل قارئ." : "Diraya checks each reader's file access.",
    });
  });
  await checkProvider(t, adapter);
  assert.equal(calls, 18);
  calls = 0;
  await checkProvider(t, adapter, "access");
  assert.equal(calls, 8);
  calls = 0;
  await checkProvider(t, adapter, "arabic");
  assert.equal(calls, 10);
});
