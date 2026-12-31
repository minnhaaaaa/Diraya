import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudflareModel, workersAI } from "../src/cloudflare.ts";
import { scheduleClaim } from "../src/meetings.ts";
import { validatedPlan } from "../src/planning.ts";

test("the free model uses one account for multilingual retrieval, grounded answers and verification", async () => {
  const account = "e".repeat(32);
  const base = "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/";
  const text = "المشاركة تتطلب موافقة كل قارئ.";
  const passages = [
    { id: 357, text: "المشاركة تتطلب ملفًا." },
    { id: 813, text: "\u200f" + text },
  ];
  const timings: string[] = [];
  const model = workersAI(account, async () => "dedicated-token", async (url, init) => {
    assert.equal(init?.redirect,"error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer dedicated-token");
    const body = JSON.parse(String(init?.body));
    if (url === base + "@cf/baai/bge-m3") {
      assert.deepEqual(body.text, [text]);
      return Response.json({ success:true, result:{ data:[Array(1024).fill(1)] } });
    }
    assert.equal(url,base + cloudflareModel);
    assert.equal(body.temperature, 0);
    assert.equal(body.response_format.type, "json_schema");
    assert.ok(body.messages[1].content.includes(text));
    const schema = body.response_format.json_schema;
    const input = JSON.parse(body.messages[1].content);
    if (schema.properties.verdicts) {
      assert.deepEqual(input.claims, [{ statement: text, quote: text }]);
      return Response.json({ success: true, result: { response: { verdicts: ["supported"] } } });
    }
    assert.equal(input.language, "Arabic");
    assert.deepEqual(input.sources, [{ id: "1", text: passages[0]!.text }, { id: "2", text }]);
    assert.doesNotMatch(body.messages[1].content, /357|813/);
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.source_id.type, "string");
    assert.deepEqual(schema.properties.source_id.enum, ["0", "1", "2"]);
    return Response.json({ success: true, result: { response: JSON.stringify({ source_id: "2", answer: text }) } });
  }, (stage, ms) => {
    timings.push(stage + ":" + ms);
    throw new Error("Metric offline");
  });
  assert.equal((await model.embed([text],"query"))[0]?.length,model.dimensions);
  const claims = await model.generate("من يجب أن يوافق؟", passages);
  assert.deepEqual(claims, [{ evidence: 813, quote: passages[1]!.text, statement: text }]);
  assert.deepEqual(await model.verify("من يجب أن يوافق؟",claims),[true]);
  assert.ok(model.interpret && model.plan && model.verifyObjective);
  assert.match(timings.join(","), /^embedding:\d+,cited_answer:\d+,check_evidence:\d+$/);
});

test("mixed-language terminology comes from the question and evidence, never the system prompt", async () => {
  const model = workersAI("a".repeat(32), async () => "test-only", async (_, init) => {
    const { messages } = JSON.parse(String(init?.body));
    assert.doesNotMatch(messages[0].content, /Data Sync|Unknown Product/i);
    const input = JSON.parse(messages[1].content);
    assert.equal(input.language, "Arabic");
    assert.deepEqual(input.originalTerms, ["Data Sync"]);
    return Response.json({ success: true, result: { response: { source_id: "1", answer: "تعمل خدمة Data Sync يوميًا." } } });
  });
  const text = "The data sync service runs every day.";
  const claims = await model.generate("متى تعمل خدمة Data Sync مقارنةً بخدمة Unknown Product؟", [{ id: 10, text }]);
  assert.equal(claims[0]?.quote, text);
});

test("a mixed-language calendar reply reaches one independent Arabic audit with its source time intact", async () => {
  const title = "Quarterly Programme Coordination Meeting";
  const question = "شو كان موعد " + title;
  const start = "2026-10-04T09:01:00.000Z", end = "2026-10-04T09:38:00.000Z";
  const quote = title + "\nScheduled (UTC) " + start + " to " + end + ".";
  const claim = scheduleClaim(question, {
    source: "teamsMeetings", title, quote, url: "https://outlook.office365.com/calendar/item/1",
    page: 1, version: "v1", partial: false, schedule: { start: Date.parse(start), end: Date.parse(end) },
  });
  assert.ok(claim);
  assert.ok(claim.statement.includes(title));
  assert.match(claim.statement, /09:01.*09:38.*UTC/u);
  const stages: string[] = [];
  const model = workersAI("a".repeat(32), async () => "test-only", async (_, init) => {
    const { messages } = JSON.parse(String(init?.body));
    assert.ok(!messages[0].content.includes(title));
    assert.deepEqual(JSON.parse(messages[1].content), {
      question, answer_language: "Arabic", answer: claim.statement, source: quote,
    });
    const response = { language: "valid", support: "yes", coverage: "complete" };
    return Response.json({ success: true, result: { response } });
  }, stage => stages.push(stage));
  const audit = { verifier: model.verifyObjective! };
  assert.deepEqual(await model.verify(question, [claim], audit), [true]);
  assert.deepEqual(audit, { verifier: model.verifyObjective, supported: { question, quote } });
  assert.deepEqual(stages, ["check_evidence"]);
});

test("only an explicit numbered abstention signals missing evidence", async () => {
  let calls = 0, gaps = 0;
  let response: unknown;
  const model = workersAI("c".repeat(32), async () => "test-only", async () => {
    calls++;
    return Response.json({ success: true, result: { response } });
  });
  const answer = "Every reader must approve.";
  const passages = [{ id: 42, text: answer }];
  const gap = () => { gaps++; };
  const generate = () => model.generate("Who must approve?", passages, gap);
  assert.deepEqual(await model.generate("Who must approve?", [], gap), []);
  assert.equal(calls, 0);
  for (response of [
    null, "malformed", [], { answer }, { evidence: "reader", answer },
    { source_id: "1", answer, quote: "fabricated" },
    { source_id: "1", answer: " " }, { source_id: "1", answer: 123 },
    { source_id: "0", answer: " " }, { source_id: "0", answer: "", extra: true },
    ...[0, 1, "0", "2", "42", "01", "1.0", "+1", " 1", "١"].map(source_id => ({ source_id, answer })),
  ]) assert.deepEqual(await generate(), [], JSON.stringify(response));
  assert.equal(gaps, 0);
  response = { source_id: "0", answer: "" };
  assert.deepEqual(await generate(), []);
  assert.equal(gaps, 1);
  response = { source_id: "1", answer };
  assert.deepEqual(await generate(), [{ evidence: 42, quote: answer, statement: answer }]);
  assert.equal(gaps, 1);
});

test("short sentences are valid but reader fragments in either language cannot trigger a lookup", async () => {
  for (const [question, sentence, fragments] of [
    ["Who can read it?", "Everyone can.", ["each reader’s", "each reader's", "Each reader."]],
    ["من يستطيع قراءته؟", "يستطيع الجميع.", ["كل قارئ", "كل قارئ."]],
  ] as const) {
    let answer: string = sentence;
    const model = workersAI("b".repeat(32), async () => "test-only", async () =>
      Response.json({ success: true, result: { response: { source_id: "1", answer } } }));
    const quote = "Every reader has access";
    const generate = () => model.generate(question, [{ id: 7, text: quote }], () => assert.fail("unexpected lookup"));
    assert.deepEqual(await generate(), [{ evidence: 7, quote, statement: sentence }]);
    for (answer of fragments) assert.deepEqual(await generate(), [], answer);
  }
});

test("daily quota stops all clients on that account until UTC reset, with no paid fallback", async t => {
  t.mock.timers.enable({ apis:["Date"], now:Date.UTC(2026,11,29,23,59,58) });
  let calls = 0;
  const make = () => workersAI("f".repeat(32), async () => "one-key", async () => {
    calls++;
    return Response.json({ success:false, errors:[{ code:3036, message:"private" }] },{ status:429 });
  });
  const first = make();
  await assert.rejects(first.embed(["one"],"query"),/allowance exhausted/);
  assert.equal(first.pausedUntil?.(),Date.UTC(2026,11,30));
  await assert.rejects(make().verify("q",[{statement:"test",quote:"test"}]),/allowance exhausted/);
  assert.equal(calls,1);
  t.mock.timers.tick(2500);
  await assert.rejects(make().embed(["one"],"query"),/allowance exhausted/);
  assert.equal(calls,2);
  const malformed = workersAI("d".repeat(32),async () => "two-key",async () =>
    Response.json({ success:true,result:{data:[[1,2]]} }));
  await assert.rejects(malformed.embed(["x"],"passage"),/Invalid embeddings/);
  assert.throws(() => workersAI("../",async () => "bad"),/Invalid Workers/);
});

test("Workers AI preserves question wording and cannot invent planner steps or operations", async () => {
  const first = "Which clauses apply? Answer in one sentence.";
  const second = "من يملك الصلاحية؟";
  const message = first + " " + second;
  let response: unknown = { intent: "question" };
  let input: Record<string, unknown> = {};
  const model = workersAI(
    "d".repeat(32),
    async () => "test-only",
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.temperature, 0);
      input = JSON.parse(body.messages[1].content);
      return Response.json({ success: true, result: { response } });
    },
  );
  const question = first.split("? ")[0]! + "?";
  assert.deepEqual(await model.interpret!(question), {
    intent: "question",
    parts: [{ role: "objective", text: question }],
  });
  assert.equal(input.message, question);
  response = { intent: "question", parts: [] };
  assert.equal(await model.interpret!(question), null);
  const brief = {
    objective: message,
    constraints: [],
    interpretation: { intent: "question" as const, constraintRoles: [], explicitCompletion: false },
  };
  const plan = () => model.plan!(brief, ["search"], 2);
  for (response of [
    { steps: [] },
    { steps: ["search"] },
    { steps: ["outlook", "search"] },
    { steps: ["search", "search", "search"] },
    { steps: ["search", "search"], tool: "other" },
  ])
    assert.equal(await plan(), null);
  response = { steps: ["search", "unavailable"] };
  assert.deepEqual(await plan(), [
    { tool: "search", question: first, dependencies: [] },
    { tool: "unavailable", question: second, dependencies: [] },
  ]);
  assert.deepEqual(input.questions, [first, second]);
  // A different capability set requires the full planner, including the message search query.
  const steps = [{ tool: "outlook", question: first, query: "clauses", dependencies: [] }];
  response = { steps };
  assert.deepEqual(await model.plan!(brief, ["search", "outlook"], 2), steps);
  assert.equal(input.objective, message);
});

test("Workers AI only binds complete objective results to exact numbered sources", async () => {
  let response: unknown;
  const model = workersAI(
    "e".repeat(32),
    async () => "test-only",
    async () => Response.json({ success: true, result: { response } }),
  );
  const requirements = [{ kind: "objective" as const, text: "Find the evidence" }];
  const first = { text: "Original source text", partial: false };
  const second = { text: "مصدر ثانٍ", partial: false };
  const verify = () => model.verifyObjective!(requirements, [first, second]);
  for (response of [
    { checks: [] },
    { checks: [1] },
    { checks: ["0"] },
    { checks: ["3"] },
    { checks: ["1", "1"] },
    { checks: ["1"], quote: "invented" },
    { checks: [",1"] },
    { checks: ["1,2"] },
  ])
    assert.equal(await verify(), null);
  response = { checks: ["all"] };
  assert.equal(await model.verifyObjective!(requirements, [first]), null);
  assert.deepEqual(await verify(), {
    checks: [
      {
        requirement: 1,
        verdict: "supported",
        gap: "",
        evidence: [
          { source: 1, quote: first.text },
          { source: 2, quote: second.text },
        ],
      },
    ],
  });
  for (const verdict of ["destination_required", "missing"]) {
    response = { checks: [verdict] };
    assert.deepEqual(await verify(), {
      checks: [
        {
          requirement: 1,
          verdict,
          gap: requirements[0]!.text,
          evidence: [],
        },
      ],
    });
  }
});

test("a numbered Outlook send requires an explicit request and complete factual coverage", async () => {
  const request = "أرسل لي بالإيميل جواب هذا السؤال: متى سيتم تسليم الطلب؟";
  const objective = { kind: "objective" as const, text: request };
  const sources = [{ text: "The order will be delivered on Monday.", partial: false }];
  let response: unknown;
  let detailed = false;
  const model = workersAI("b".repeat(32), async () => "offline", async (_, init) => {
    const { messages, response_format } = JSON.parse(String(init?.body));
    const schema = response_format.json_schema;
    if (detailed) assert.deepEqual(schema.required, ["checks"]);
    else {
      assert.deepEqual(JSON.parse(messages[1].content), { request, sources });
      assert.deepEqual(schema.required, ["operation", "coverage"]);
      assert.deepEqual(schema.properties.operation.enum, ["outlook_send", "unavailable"]);
      assert.deepEqual(schema.properties.coverage.enum, ["complete", "missing"]);
      assert.equal(schema.additionalProperties, false);
    }
    return Response.json({ success: true, result: { response } });
  });
  const verify = () => model.verifyObjective!([objective], sources, "outlook_send");
  const expected = (verdict: string) => ({
    checks: [{ requirement: 1, verdict, gap: request, evidence: [] }],
  });
  const complete = { operation: "outlook_send", coverage: "complete" };
  response = complete;
  assert.deepEqual(await verify(), expected("destination_required"));
  assert.deepEqual(await model.verifyObjective!([objective], [], "outlook_send"), expected("missing"));
  for (response of [
    { ...complete, coverage: "missing" },
    { ...complete, operation: "unavailable" },
    { operation: "unavailable", coverage: "missing" },
  ]) assert.deepEqual(await verify(), expected("missing"));
  for (response of [
    {}, { ...complete, coverage: ["complete"] }, { ...complete, operation: "outlook_draft" },
    { ...complete, gap: "invented" }, { ...complete, sent: true }, { ...complete, coverage: "partial" },
    { operation: "outlook_send" }, { coverage: "complete" },
  ]) assert.equal(await verify(), null);

  // Additional conditions and document deliverables need the detailed audit.
  detailed = true;
  response = expected("missing");
  await model.verifyObjective!([objective, { kind: "constraint", text: "Only if confirmed" }], sources, "outlook_send");
  await model.verifyObjective!([objective, { kind: "completion_check", text: "Verify it" }], sources, "outlook_send");
  await model.verifyObjective!([objective], sources, "outlook_send", 1);
  await model.verifyObjective!([objective], sources, "outlook_draft");
});

test("one-question audit needs independent positive verdicts and the original verifier", async () => {
  let response: Record<string,unknown> = {};
  const model = workersAI("c".repeat(32), async () => "test", async (_, init) => {
    const { messages } = JSON.parse(String(init?.body));
    const data = JSON.parse(messages[1].content);
    if (data.answer_language === "Arabic") assert.match(messages[0].content, /الترجمة/);
    return Response.json({ success:true, result:{ response } });
  });
  const question = "من يمكنه فتح الملف؟";
  const claims = [{ statement: "كل قارئ.", quote: "Every reader." }];
  const verifier = model.verifyObjective!;
  const complete = { language:"valid", support:"yes", coverage:"complete" };
  for (const bad of [{ support:"no" }, { language:"invalid" }, { coverage:["complete"] }, { extra:true }]) {
    const audit = { verifier };
    response = { ...complete, ...bad };
    assert.deepEqual(await model.verify(question, claims, audit), [false]);
    assert.ok(!("supported" in audit));
  }
  response = complete;
  const audit = { verifier };
  assert.deepEqual(await model.verify(question, claims, audit), [true]);
  assert.deepEqual(audit, { verifier, supported:{ question, quote:"Every reader." } });
  response = { verdicts:["supported"] };
  const custom = { verifier: async () => null };
  assert.deepEqual(await model.verify(question, claims, custom), [true]);
  assert.ok(!("supported" in custom));
});

test("mail evidence planning separates recipients and actions from document and chat lookups", async () => {
  const document = { tool: "search", question: "What does the delivery policy require?", dependencies: [] };
  const chat = { tool: "teams", question: "متى أكدوا موعد الشحن؟", query: "موعد الشحن", dependencies: [] };
  const tools = ["search", "teams", "outlook"] as const;
  for (const action of ["outlook_send", "outlook_draft"] as const) {
    const send = action === "outlook_send";
    const objective = send ? "Email me the delivery policy." : "احفظ مسودة بموعد الشحن من محادثتنا.";
    let forged: object | undefined;
    const model = workersAI("c".repeat(32), async () => "offline", async (_, init) => {
      const { messages, response_format } = JSON.parse(String(init?.body));
      const prompt = messages[0].content;
      assert.match(prompt, /separately reviewed actions/);
      assert.match(prompt, send ? /private review.*Outlook send/ : /Outlook draft.*Sending is unsupported/);
      assert.doesNotMatch(prompt, /including external actions/);
      const input = JSON.parse(messages[1].content);
      assert.equal(input.objective, objective);
      assert.equal(input.maxSteps, undefined);
      assert.equal(input.tools, undefined);
      assert.equal(input.interpretation, undefined);
      assert.equal(input.completionCheck, undefined);
      const steps = response_format.json_schema.properties.steps;
      assert.equal(steps.minItems, 1);
      assert.equal(steps.maxItems, 2);
      assert.deepEqual(steps.items.properties.tool.enum, [...tools, "unavailable"]);
      assert.deepEqual(steps.items.required, ["tool", "question", "topic"]);
      assert.deepEqual(Object.keys(steps.items.properties).sort(), ["question", "tool", "topic"]);
      const { tool, question } = send ? document : chat;
      const step = { tool, question, topic: send ? "delivery policy" : chat.query };
      return Response.json({ success: true, result: { response: { steps: [forged ?? step] } } });
    });
    const plan = () => model.plan!({ objective, constraints: [], completionCheck: objective,
      interpretation: { intent: "action", mailChoice: action, constraintRoles: [], explicitCompletion: false },
    }, tools, 2, undefined, false, action);
    assert.deepEqual(validatedPlan(await plan(), 2), [send ? document : chat]);
    for (forged of [
      { tool: "outlook", question: chat.question, topic: "unrelated" },
      { tool: "search", question: document.question, topic: "delivery", to: "new@example.org" },
      { tool: "outlook_send", question: document.question, topic: "delivery" },
    ]) {
      const invalid = await plan();
      assert.throws(() => validatedPlan(invalid, 2), /Invalid orchestration plan/);
    }
  }
  for (const invalid of [
    [], [document, chat, { ...chat, question: "Who confirmed?" }],
    [{ ...document, query: chat.query }], [{ ...chat, query: "" }], [{ ...document, tool: "outlook_send" }],
  ]) assert.throws(() => validatedPlan(invalid, 2), /Invalid orchestration plan/);
});
