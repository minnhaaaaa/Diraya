import assert from "node:assert/strict";
import { test } from "node:test";
import { interpreter, openingIntent } from "../src/intake.ts";
import { requestedSource } from "../src/planning.ts";

const common = { source: "auto", query: "", when: "recent", details: "schedule", parts: [], intent: "question" };
test("private intake uses one semantic call for informal settings, mixed language and ordinary questions", async () => {
  for (const numbered of [true, false]) {
    for (const [message, fields] of [
      ["can u see me teams chats", { intent: "sources" }],
      ["how do I connect my calls", { intent: "sources", source: "teamsMeetings", details: "meetingChat" }],
      ["وين أقدر أغير اللي تقراه", { intent: "sources" }],
      ["عن موعد الشحن شو قالوا بالـ Teams", { source: "teams", query: "موعد الشحن" }],
      ["raya anything on the budget in that channel", { source: "teamsChannels", query: "budget" }],
      ["check the docs and slack for my budget", {}],
    ] as const) {
      let calls = 0;
      const model = interpreter(async (_, input, stage, schema) => {
        calls++;
        assert.equal(stage, "interpret_assignment");
        assert.deepEqual(input, { message });
        assert.deepEqual((schema as { required: string[] }).required.sort(), Object.keys(common).sort());
        return { ...common, ...fields };
      }, numbered);
      const result = openingIntent(message, await model(message, "private"));
      assert.equal(calls, 1);
      if ("intent" in fields) {
        assert.deepEqual(result, { view: "sources", parsed: null });
      } else {
        assert.equal(result.parsed?.objective, message);
        const route = requestedSource(result.parsed!);
        assert.equal(route?.source, "source" in fields ? fields.source : undefined);
        assert.equal(route?.query, "query" in fields ? fields.query : undefined);
      }
    }
  }
});

test("meeting time windows do not need made-up topics, and a rejected subject cannot widen scope", () => {
  for (const when of ["latest", "recent", "next"]) {
    const parsed = openingIntent("اجتماعاتي", { ...common, source: "teamsMeetings", when }).parsed!;
    assert.equal(requestedSource(parsed)?.query, when);
  }
  const meeting = { ...common, source: "teamsMeetings", when: "latest", details: "attendance", query: "الميزانية" };
  const raw = openingIntent("مين حضر آخر اجتماع الميزانية", meeting);
  assert.equal(requestedSource(raw.parsed!)?.query, "الميزانية");
  assert.equal(raw.parsed?.interpretation.lookup?.details, "attendance");
  const chat = openingIntent("what did they say about budget on the call chat", {
    ...common, source: "teams", details: "meetingChat", query: "budget",
  });
  assert.equal(chat.parsed?.interpretation.lookup?.meetingChat, true);
  assert.equal(requestedSource(chat.parsed!)?.source, "teams");
  assert.throws(() => openingIntent("who came to my last planning call", meeting));
});

test("models cannot enable connections or select unregistered tools, and research retains its scope", async () => {
  const text = "search only gmail for the invoice";
  const proposal = { ...common, intent: "research", source: "gmail", query: "invoice",
    parts: [{ text, role: "objective" }] };
  assert.equal(requestedSource(openingIntent(text, proposal).parsed!)?.source, "gmail");
  assert.throws(() => openingIntent(text, { ...common, source: "mailSend" }));
  assert.throws(() => openingIntent(text, { ...common, source: "teamsMeetings", details: "meetingChat" }));
  assert.throws(() => openingIntent(text, { ...common, intent: "sources", enable: ["gmail"] }));
  assert.throws(() => openingIntent(text, { ...proposal, intent: "sources" }));
  const invalid = interpreter(async () => ({intent: "question", parts: []}), true);
  await assert.rejects(invalid(text, "private"));
});

test("a conversation scope requires the employee's own title or name and preserves the original question", () => {
  for (const [details, thread, query, question] of [
    ["groupThread", "group", "التشغيل اليومي", "ماذا كتبوا في مجموعة التشغيل\u00a0اليومي؟"],
    ["meetingThread", "meeting", "قسم التخطيط", "شو انكتب في شات اجتماع قسم  التخطيط؟"],
    ["peerThread", "oneOnOne", "Lila Khan", "the delivery date in my Teams DM with Lila Khan pls"],
  ] as const) {
    const fields = { ...common, details, source: "teams", query };
    const { parsed } = openingIntent(question, fields);
    assert.equal(parsed?.objective, question);
    assert.deepEqual(parsed?.interpretation.lookup, { source: "teams", query, thread,
      ...(thread === "meeting" ? { meetingChat: true } : {}) });
    for (const invalid of [{ source: "teamsChannels" }, { query: "" }, { query: "Invented" }])
      assert.throws(() => openingIntent(question, { ...fields, ...invalid }));
  }
  assert.throws(() => openingIntent("show the Northeast chat", {
    ...common, source: "teams", details: "groupThread", query: "East",
  }));
  const meeting = openingIntent("من حضر اجتماع قسم\u00a0التخطيط؟", {
    ...common, source: "teamsMeetings", details: "attendance", query: "قسم التخطيط",
  });
  assert.equal(requestedSource(meeting.parsed!)?.query, "قسم التخطيط");
});

test("general Teams and SharePoint questions keep their scope without requesting connection settings", async () => {
  for (const [source, query, message] of [
    ["teams", "handover", "what did we say about the handover in Teams?"],
    ["search", "مشاركة الملفات", "حسب مستند مشاركة الملفات في SharePoint مين لازم يقدر يفتح الملف؟"],
  ] as const) {
    const model = interpreter(async (_, input, stage, schema) => {
      assert.equal(stage, "interpret_assignment");
      assert.deepEqual(input, { message });
      const details = (schema as { properties: { details: { enum: string[] } } }).properties.details;
      assert.ok(details.enum.includes("general"));
      return { ...common, source, query, details: "general" };
    }, true);
    const result = openingIntent(message, await model(message, "private"));
    assert.equal(result.view, undefined);
    assert.equal(result.parsed?.objective, message);
    assert.deepEqual(result.parsed?.interpretation.lookup, { source, query });
  }
});

test("a named Teams group and a meeting with the same title require distinct permissions", () => {
  const selection = { ...common, source: "teams", query: "Project Review" };
  const group = openingIntent("What did they say in the Project Review group chat?",
    { ...selection, details: "groupThread" });
  assert.deepEqual(group.parsed?.interpretation.lookup, {
    source: "teams", query: selection.query, thread: "group",
  });
  const meeting = openingIntent("What did they say in the Project Review meeting chat?",
    { ...selection, details: "meetingThread" });
  assert.deepEqual(meeting.parsed?.interpretation.lookup, {
    source: "teams", query: selection.query, thread: "meeting", meetingChat: true,
  });
  for (const details of ["groupThread", "meetingThread", "meetingChat"])
    assert.throws(() => openingIntent(selection.query, { ...selection, source: "search", details }));
  assert.throws(() => openingIntent(selection.query, { ...selection, details: "inboxMail" }));
});

test("an empty sendMail partition preserves the whole employee request only for the Outlook picker", () => {
  const message = "Please email me the handover date, but leave out the supplier names.";
  const request = { ...common, intent: "action", source: "outlook", details: "sendMail" };
  const result = openingIntent(message, request);
  assert.equal(result.parsed?.objective, message);
  assert.equal(result.parsed?.interpretation.mailChoice, "outlook_send");
  assert.equal(result.parsed?.interpretation.lookup, undefined);
  for (const invalid of [
    { intent: "question" }, { source: "gmail" }, { query: "supplier" },
    { parts: [{ role: "objective", text: "Please email me the handover date" }] },
    { parts: [{ role: "objective", text: "Email all supplier names." }] },
  ]) assert.throws(() => openingIntent(message, { ...request, ...invalid }));
});

test("an email request can carry a document question without authorising a send or choosing the research source", async () => {
  for (const message of [
    "Could you email me a summary from the policy document?",
    "من فضلك أرسل لي بالبريد ملخص المستند مع الاستثناءات",
  ]) {
    const stages: string[] = [];
    const classify = interpreter(async (prompt, input, stage) => {
      stages.push(stage);
      assert.deepEqual(input, { message });
      assert.ok(!prompt.includes(message));
      return { ...common, intent: "outlook_send", details: "general", query: "invented topic" };
    }, true);
    const { parsed } = openingIntent(message, await classify(message, "private"));
    assert.equal(parsed?.objective, message);
    assert.equal(parsed?.interpretation.mailChoice, "outlook_send");
    assert.equal(requestedSource(parsed!), undefined);
    assert.deepEqual(stages, ["interpret_assignment"]);
  }
});

test("only a dedicated mail intent can request the picker, and no lookup fields become instructions", async () => {
  const question = "Could you save a draft with the delivery date from our agreement?";
  const choice = { ...common, intent: "outlook_draft", details: "general", query: "delivery date" };
  const predict = (fields: Record<string, unknown>) => interpreter(async (_, __, ___, schema) => {
    const options = (schema as { properties: Record<"intent" | "details", { enum: string[] }> }).properties;
    assert.ok(options.intent.enum.includes("outlook_draft") && options.intent.enum.includes("outlook_send"));
    assert.ok(!options.details.enum.includes("sendMail") && !options.details.enum.includes("saveDraft"));
    return { ...choice, ...fields };
  }, true)(question, "private");
  const { parsed } = openingIntent(question, await predict({}));
  assert.equal(parsed?.objective, question);
  assert.equal(parsed?.interpretation.mailChoice, "outlook_draft");
  assert.equal(parsed?.interpretation.lookup, undefined);
  assert.equal(openingIntent(question, await predict({ intent: "question" })).parsed?.interpretation.mailChoice, undefined);
  for (const changed of [
    { intent: "question", details: "sendMail" }, { source: "unknown" }, { query: ["destination"] },
    { parts: [{ role: "objective", text: "send" }] }, { recipient: "outside@example.com" },
  ]) await assert.rejects(predict(changed));
});
