import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeAnswers } from "../src/index.ts";
const model = "claude-haiku-4-5";
const key = async () => "test-only";

test("Claude uses only the approved text endpoint and the shared evidence checks", async () => {
  const answers = claudeAnswers(key, model, async (url, init) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(new Headers(init?.headers).get("x-api-key"), "test-only");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.ok(!String(init?.body).includes("test-only"));
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, model);
    assert.equal(body.thinking, undefined);
    assert.equal(body.output_config.format.type, "json_schema");
    const input = JSON.parse(body.messages[0].content);
    assert.equal(body.max_tokens, input.claims ? 128 : 512);
    if (!input.claims) assert.equal(input.language, "Arabic");
    else {
      const verdicts = body.output_config.format.schema.properties.verdicts;
      assert.equal(verdicts.minItems, 1);
      assert.equal(verdicts.maxItems, undefined);
    }
    const output = input.claims
      ? { verdicts: ["supported"] }
      : { answer: "قيمة الثابت هي ٦٠.", evidence: "constant of 60" };
    return Response.json({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(output) }],
    });
  });
  const question = "ما قيمة الثابت؟";
  const passage = { id: 2, text: "Diraya uses a constant of 60." };
  const claims = await answers.generate(question, [passage]);
  assert.equal(claims[0]?.quote, passage.text);
  assert.deepEqual(await answers.verify(question, claims), [true]);
  assert.deepEqual(await answers.verify(question, [...claims, ...claims]), []);
  assert.deepEqual(await answers.generate(question, [{ id: 1, text: "missing" }]), []);
  assert.equal("embed" in answers, false);
});

test("Haiku 5.5 keeps both short requests in text-only mode", async () => {
  const seen: number[] = [];
  const answers = claudeAnswers(key, "claude-haiku-5-5", async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "claude-haiku-5-5");
    assert.deepEqual(body.thinking, { type: "disabled" });
    seen.push(body.max_tokens);
    const output =
      seen.length === 1 ? { evidence: "RRF", answer: "RRF uses 60." } : { verdicts: ["supported"] };
    return Response.json({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(output) }],
    });
  });
  const question = "What constant does RRF use?";
  const claims = await answers.generate(question, [{ id: 1, text: "RRF uses 60." }]);
  assert.equal(claims.length, 1);
  assert.deepEqual(await answers.verify(question, claims), [true]);
  assert.deepEqual(seen, [512, 128]);
});

test("Claude fails closed for missing credentials, incomplete text, refusals and quota failures", async () => {
  const missing = claudeAnswers(
    async () => "",
    model,
    async () => assert.fail("unexpected call"),
  );
  await assert.rejects(missing.generate("q", [{ id: 1, text: "source" }]), /connection unavailable/);
  const claim = { quote: "source", statement: "a" };
  for (const stop_reason of ["max_tokens", "refusal", "tool_use"]) {
    const adapter = claudeAnswers(key, model, async () =>
      Response.json({
        stop_reason,
        content: [{ type: "text", text: JSON.stringify({ verdicts: ["supported"] }) }],
      }),
    );
    assert.deepEqual(await adapter.verify("q", [claim]), []);
  }
  const denied = claudeAnswers(key, model, async () => new Response("sensitive", { status: 429 }));
  await assert.rejects(denied.verify("q", [claim]), { message: "Claude request failed: 429" });
});
