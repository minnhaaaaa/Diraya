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
