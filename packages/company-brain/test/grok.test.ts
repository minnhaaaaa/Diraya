import assert from "node:assert/strict";
import { test } from "node:test";
import { grokAnswers } from "../src/index.ts";

const key = async () => "test-only";
const question = "ما قيمة الثابت؟";
const passage = { id: 2, text: "RRF uses a constant of 60." };
const message = (text: string) => ({ type: "message", content: [{ type: "output_text", text }] });

test("Grok sends a bounded, stateless request and grounds the Arabic answer in its source", async () => {
  const answers = grokAnswers(key, "grok-test", async (url, init) => {
    assert.equal(url, "https://api.grok.com/v1/responses");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-only");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(!String(init?.body).includes("test-only"));
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "grok-test");
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 2000);
    assert.equal(body.tools, undefined);
    assert.deepEqual(body.input.map((m: { role: string }) => m.role), ["system", "user"]);
    const data = JSON.parse(body.input[1].content);
    const format = body.text.format;
    assert.equal(format.type, "json_schema");
    assert.equal(format.strict, true);
    assert.equal(format.schema.additionalProperties, false);
    assert.equal(format.name, data.claims ? "check_evidence" : "cited_answer");
    if (!data.claims) assert.equal(data.language, "Arabic");
    const answer = data.claims
      ? { verdicts: ["supported"] }
      : { evidence: "constant of 60", answer: "قيمة الثابت هي ٦٠." };
    return Response.json({ status: "completed", output: [{ type: "reasoning" }, message(JSON.stringify(answer))] });
  });
  const claims = await answers.generate(question, [passage]);
  assert.deepEqual(claims, [{ evidence: 2, quote: passage.text, statement: "قيمة الثابت هي ٦٠." }]);
  assert.deepEqual(await answers.verify(question, claims), [true]);
  assert.deepEqual(await answers.verify(question, [...claims, ...claims]), []);
  assert.deepEqual(await answers.generate(question, [{ id: 1, text: "Other source" }]), []);
  assert.equal("embed" in answers, false);
});

test("Grok fails closed for incomplete, refused, malformed and ambiguous responses", async () => {
  const supported = message(JSON.stringify({ verdicts: ["supported"] }));
  const claims = [{ quote: "source", statement: "a" }];
  const verify = (response: Response) =>
    grokAnswers(key, "grok-test", async () => response).verify(question, claims);
  for (const result of [
    { status: "incomplete", output: [supported] },
    { status: "completed", error: {}, output: [supported] },
    { status: "completed", output: [{ ...supported, status: "incomplete" }] },
    { status: "completed", output: [supported, supported] },
    { status: "completed", output: [{ type: "message", content: [...supported.content, { type: "refusal" }] }] },
  ]) assert.deepEqual(await verify(Response.json(result)), []);
  for (const response of [
    new Response("private"),
    Response.json({ status: "completed", output: [message("private")] }),
  ]) await assert.rejects(verify(response), { message: "Invalid model response" });
  await assert.rejects(verify(new Response("private", { status: 429 })), { message: "Model request failed: 429" });
  assert.throws(() => grokAnswers(key, "grok-test/other"), /Invalid Grok model/);
  const missing = grokAnswers(async () => "", "grok-test", async () => assert.fail("unexpected call"));
  await assert.rejects(missing.verify(question, claims), /connection unavailable/);
});
