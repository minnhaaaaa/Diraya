import { interpreter } from "../src/intake.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { assignmentMemory, companyBrain } from "../src/index.ts";
import { planner, teamsChatQuestion } from "../src/planning.ts";
import { employeeChats } from "../src/source-contract.ts";

const english = 'In our Teams chat, what was the “Rank Fusion” constant?';
const arabic = "في محادثة تيمز، ما هو «ثابت الدمج»؟";
const unquoted = "What did we agree in the Teams chat?";

test("numbered intake keeps short unpunctuated questions verbatim and partitions complex requests", async () => {
  const calls: string[][] = [];
  let intent = "question";
  const interpret = interpreter(async (_, __, ___, schema) => {
    calls.push((schema as { required: string[] }).required);
    return { intent };
  }, true);
  for (const [text, query] of [
    ["What is the project reference in our Teams chat", "project reference"],
    ["ما هو موعد التسليم في محادثة تيمز", "موعد التسليم"],
  ] as const) {
    assert.deepEqual(await interpret(text), { intent: "question", parts: [{ role: "objective", text }] });
    assert.deepEqual(calls.pop(), ["intent"]);
    assert.deepEqual(teamsChatQuestion({ objective: text, constraints: [], interpretation: {
      intent: "question", explicitCompletion: false, constraintRoles: [],
    }}), { query });
  }
  for (const text of [
    "What is the reference and send it to the owner",
    "What is the date only if confirmed",
    "What is the reference; keep the owner private",
    "ما هو موعد التسليم ثم أرسل النتيجة",
    "ما هو موعد التسليم وأرسل النتيجة",
    "Send a message",
  ]) {
    await interpret(text);
    assert.deepEqual(calls.pop(), ["intent", "parts"]);
  }
  intent = "action";
  assert.equal(await interpret("What is the reference"), null);
  assert.deepEqual(calls, [["intent"]]);
});

test("explicit chat routing never promotes a quote, comparison or negative instruction to a source request", () => {
  const brief = { objective: english, constraints: [], interpretation: {
    intent: "question" as const, explicitCompletion: false, constraintRoles: [],
  }};
  for (const objective of [
    'Where is "in our Teams chat" mentioned?',
    'Compare "Rank Fusion" in Teams chat and SharePoint?',
    'What does the PDF say about "Rank Fusion" in Teams chat?',
    'Don’t search in Teams chat for "Rank Fusion"?',
    'لا تبحث في محادثة تيمز عن «ثابت الدمج»؟',
    'In Teams chat, what is "Alpha"? What is "Beta"?',
    'Which Teams chat explains "Rank Fusion"?',
  ]) assert.equal(teamsChatQuestion({ ...brief, objective }), undefined);
  assert.deepEqual(teamsChatQuestion({ ...brief, objective: 'What did our Teams chat say about "Rank Fusion"?' }), { query: "Rank Fusion" });
  assert.deepEqual(teamsChatQuestion({ ...brief, objective: "What is the project reference in our Teams chat?" }),
    { query: "project reference" });
  assert.deepEqual(teamsChatQuestion({ ...brief, objective: "ما هو موعد التسليم في محادثة تيمز؟" }),
    { query: "موعد التسليم" });
  assert.equal(teamsChatQuestion({ ...brief, constraints: ["Only current"] }), undefined);
  assert.equal(teamsChatQuestion({ ...brief, completionCheck: "Check again" }), undefined);
  assert.deepEqual(teamsChatQuestion({ ...brief, objective: 'In Teams chat what is "Alpha OR Beta"?' }), { unsupported: true });
});

test("private chat questions use only a current delegated chat and preserve the exact employee phrase", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql", "assignments.sql"])
    await db.exec(await readFile(new URL("../" + file, import.meta.url), "utf8"));
  const tenant = "org", actor = "reader", room = "19:allowed@thread.v2", other = "19:other@thread.v2";
  const chat = { tenant, actor, conversation: "private" };
  const yes = async () => true;
  const memory = assignmentMemory({ db, chat, authorize: yes, allowText: yes });
  let resources = [room], enabled = false, revoke = false, reads = 0, generations = 0, embeds = 0;
  const plans: unknown[] = [];
  const probes: string[] = [];
  let reject = false;
  let html: string | undefined;
  let body = "The Rank Fusion constant is 60.";
  const brain = companyBrain({
    db,
    library: {
      tenant, drive: "docs",
      changes: async () => ({ changes: [], cursor: "next", more: false }),
      isCurrent: yes, download: async () => null, inspect: async () => null,
    },
    models: {
      space: "private", dimensions: 2,
      interpret: async text => ({ intent: "question", parts: [{ role: "objective", text }] }),
      plan: planner(async (_, data) => { plans.push(data); throw new Error("planner"); }, true),
      embed: async texts => { embeds++; return texts.map(() => [1, 0]); },
      generate: async (_, pages) => {
        generations++;
        return [{ evidence: pages[0]!.id, statement: body, quote: body }];
      },
      verify: async () => [!reject],
      verifyObjective: async () => ({ checks: [{ requirement: 1, verdict: "supported", gap: "", evidence: [{ source: 1, quote: body }] }] }),
    },
    microsoftMessages: {
      delegated: async (_, source) => (probes.push(source), enabled) && source === "teams"
        ? { token: "employee", tenant, actor, resources, revision: "1" } : null,
      request: async input => {
        reads++;
        const url = new URL(String(input));
        const root = "/v1.0/chats/" + encodeURIComponent(room) + "/messages";
        const message = { id: "2", chatId: room, messageType: "message", etag: "1",
          createdDateTime: "2026-12-30", body: html ? { contentType: "html", content: html } : { contentType: "text", content: body } };
        if (url.pathname === root + "/2") return Response.json(message);
        assert.equal(url.pathname, root);
        if (revoke) enabled = false;
        return Response.json({ value: [message] });
      },
    },
    orchestration: async () => ({
      revision: "policy", maxSteps: 2, maxModelCalls: 8, parallelism: 1,
      tools: ["search", "outlook", "teams", "review"], allowIntake: true, objectiveVerification: "research",
    }),
    allowText: yes, authorize: yes,
  });
  await brain.connect();
  const select = () => db.query("INSERT INTO brain_source_changes(tenant,actor,source,resources) VALUES ($1,$2,'teams',$3)",
    [tenant, actor, resources]);
  let serial = 0;
  async function ask(message: string) {
    const intake = await brain.intake(memory, {
      activity: "q" + serial++, message, purpose: "personal", expiresAt: null,
    });
    assert.ok(intake.status === "ready");
    return brain.orchestrate(memory, intake.assignment);
  }
  assert.equal((await ask(english)).limit, "capabilities");
  await select();
  assert.equal((await ask(unquoted)).limit, "capabilities");
  assert.equal(reads, 0);
  enabled = true;
  for (const [question, query] of [[english, "Rank Fusion"], [arabic, "ثابت الدمج"]] as const) {
    body = question === arabic ? "ثابت الدمج يساوي 60." : "The Rank Fusion constant is 60.";
    const answer = await ask(question);
    assert.equal(answer.status, "verified");
    assert.equal(answer.completion?.status, "verified");
    assert.equal(answer.steps[0]?.question, question);
    assert.equal(answer.steps[0]?.citations[0]?.source, "teams");
    const row = await db.query<{ query: string }>("SELECT steps->0->>'query' AS query FROM assignment_runs WHERE assignment=$1",
      [answer.reference.id]);
    assert.equal(row.rows[0]?.query, query);
  }
  body = "The Rank Fusion constant is 60.";
  for (const formatted of [false, true]) {
    const question = "What is the Rank Fusion constant in our Teams chat" + (formatted ? "?" : "");
    html = formatted ? "<p><strong>" + body + "</strong></p>" : "<p>" + body + "</p>";
    const result = await ask(question);
    assert.equal(result.completion?.status, "verified");
    assert.equal(result.steps[0]?.citations[0]?.partial, formatted);
    assert.equal(result.steps[0]?.question, question);
  }
  html = undefined;
  assert.equal((await ask(english.replace("Rank Fusion", "Missing"))).status, "blocked");
  revoke = true;
  assert.equal((await ask(english)).status, "blocked");
  assert.ok(probes.length && probes.every(p => p === "teams"));
  assert.equal(generations, 4);
  body = "Delivery date is 14 March.";
  enabled = true;
  revoke = false;
  const direct = "What is the delivery date in our Teams chat";
  const extracted = await ask(direct);
  assert.equal(extracted.completion?.status, "verified");
  // This older interpreter has no model-selected source. It must generate a draft.
  assert.equal(generations, 5);
  reject = true;
  assert.equal((await ask(direct)).status, "blocked");
  assert.equal(generations, 6);
  reject = false;
  assert.equal(plans.length, 0);
  assert.equal(embeds, 0);
  enabled = true;
  for (const scope of [[room], [room, other], [employeeChats]]) {
    resources = scope;
    await select();
    await assert.rejects(ask(scope.length === 1 && scope[0] === room ? unquoted : english), /Planning unavailable/);
    assert.deepEqual((plans.at(-1) as {tools: unknown}).tools, ["teams"]);
  }
});
