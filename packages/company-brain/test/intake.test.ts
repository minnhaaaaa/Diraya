import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  collaborationCards,
  assignmentMemory,
  companyBrain,
  gemini,
  openAI,
  claudeAnswers,
  grokAnswers,
  type OrchestrationLimits,
  type Models,
  type Library,
  type Opening,
  type PrivateChat,
} from "../src/index.ts";
import { groundedAnswers } from "../src/answers.ts";
import { interpretedBrief } from "../src/intake.ts";
import { pdf } from "./pdf.ts";

const question = "What constant is used in RRF-60?";
const arabic = "ما قيمة الثابت في RRF-60؟";
const span = (role: string, text: string) => ({ role, text });
const result = (intent: string, ...parts: ReturnType<typeof span>[]) => ({ intent, parts });
const one = (text: string, intent = "question") => result(intent, span("objective", text));
const mixed = result(
  "deliverable",
  span("context", "I have a meeting tomorrow."),
  span("objective", "Prepare a short briefing"),
  span("source", "using only SharePoint"),
  span("audience", "for the review team"),
  span("deadline", "before 10:00 UAE time."),
  span("constraint", "اكتب باللغة العربية."),
  span("reserved", "لا ترسله، سأتولى الإرسال بنفسي."),
  span("completion", "أرفق رقم كل صفحة."),
);
const message = mixed.parts.map((p) => p.text).join(" ");
const purpose = "private request";
const opening = (activity: string, message = question): Opening => ({
  activity,
  message,
  purpose,
  expiresAt: null,
});

test("only complete verbatim interpretations are accepted, including exceptions and mixed scripts", () => {
  assert.deepEqual(interpretedBrief(message, mixed), {
    objective: "Prepare a short briefing",
    constraints: mixed.parts.filter((p) => !["objective", "completion"].includes(p.role)).map((p) => p.text),
    completionCheck: "أرفق رقم كل صفحة.",
    interpretation: {
      intent: "deliverable",
      constraintRoles: ["context", "source", "audience", "deadline", "constraint", "reserved"],
      explicitCompletion: true,
    },
  });
  assert.deepEqual(interpretedBrief(question, one(question))?.completionCheck, question);
  const text = "Check every page. Do not send.";
  const check = span("objective", "Check every page."),
    reserve = span("reserved", "Do not send.");
  for (const bad of [
    null,
    [],
    {},
    one("Check a page. Do not send."),
    one("Check every page."),
    one(text, "send"),
    { ...one(text), tools: ["send"] },
    { intent: "research", parts: [{ ...check, actor: "admin" }, reserve] },
    result("action", reserve, check),
    result("action", check, check, reserve),
    result("research", span("source", text)),
    result("question", check, span("reserved", "Do not"), span("objective", "send."), span("reserved", "")),
    result("deliverable", span("objective", "Che"), span("reserved", "ck every page. Do not send.")),
    result("research", check, span("permission", "Do not send.")),
    one(text, "conversation"),
  ]) {
    assert.throws(() => interpretedBrief(text, bad), /Invalid assignment interpretation/);
  }
  assert.throws(() =>
    interpretedBrief(message, { ...mixed, parts: mixed.parts.filter((p) => p.role !== "reserved") }),
  );
  assert.throws(() => interpretedBrief(arabic, one(question)));
  assert.equal(interpretedBrief("شكراً", result("conversation")), null);
});

test("OpenAI, Gemini, Claude and Grok receive only the opening message and a closed schema", async () => {
  const key = async () => "test-only";
  const request: typeof fetch = async (_, init) => {
    const b = JSON.parse(String(init?.body));
    const input = JSON.parse(b.input?.[1]?.content ?? b.input ?? b.messages?.[0].content ?? b.contents[0].parts[0].text);
    const schema =
      b.text?.format.schema ?? b.output_config?.format.schema ?? b.generationConfig.responseJsonSchema;
    assert.deepEqual(input, { message });
    assert.deepEqual(schema.required, ["intent", "parts"]);
    assert.equal(schema.additionalProperties, false);
    const item = schema.properties.parts.items;
    assert.deepEqual(item.required, ["role", "text"]);
    assert.equal(item.additionalProperties, false);
    assert.ok(item.properties.role.enum.includes("reserved"));
    const text = JSON.stringify(mixed);
    if (b.messages) return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    if (b.contents)
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
    assert.equal(b.store, false);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
  };
  for (const model of [
    gemini(key, "gemini-test", request),
    openAI(key, "test", request),
    claudeAnswers(key, "claude-test", request),
    grokAnswers(key, "grok-test", request),
  ]) {
    assert.deepEqual(await model.interpret!(message), mixed);
  }
});

test("private natural language openings on persistent assignment storage", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "diraya-intake-"));
  const open = () => new PGlite(directory, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const file of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const chat = { tenant: "tenant", actor: "owner", conversation: "personal" };
  const defaults: OrchestrationLimits = {
    revision: "rules",
    maxSteps: 3,
    maxModelCalls: 12,
    parallelism: 1,
    tools: ["search"],
    allowIntake: true,
    maxReplans: 2,
    humanInput: { responder: chat.actor },
  };
  let policy: OrchestrationLimits | null = defaults,
    denied = "",
    rejected = "",
    blocked = "";
  const intents: string[] = [],
    plans: Parameters<NonNullable<Models["plan"]>>[0][] = [],
    pages: string[] = [];
  let interpret = async (s: string): Promise<unknown> => one(s);
  const search = { tool: "search", dependencies: [], question };
  let proposed: unknown = [search];
  const library: Library = {
    tenant: chat.tenant,
    drive: "docs",
    changes: async () => ({ changes: [{ item: "reference", etag: "1" }], cursor: "next", more: false }),
    download: async () => pdf("RRF-60 uses a rank fusion constant of 60."),
    isCurrent: async () => true,
    inspect: async (_, reader) =>
      reader === chat.actor ? { title: "Reference", url: "https://example.org/reference" } : null,
  };
  const models: Models = {
    space: "test",
    dimensions: 2,
    interpret: async (text) => {
      intents.push(text);
      return interpret(text);
    },
    plan: async (brief) => {
      plans.push(brief);
      return proposed;
    },
    embed: async (texts) => texts.map(() => [1, 0]),
    generate: async (q, evidence) => {
      pages.push(q);
      const source = evidence[0]!;
      return [
        {
          evidence: source.id,
          statement: q === arabic ? "قيمة الثابت هي 60." : "The constant is 60.",
          quote: source.text,
        },
      ];
    },
    verify: async () => [true],
    verifyObjective: async (requirements) => ({
      checks: requirements.map((_, i) => ({
        requirement: i + 1,
        verdict: "supported",
        gap: "",
        evidence: [{ source: 1, quote: "constant of 60" }],
      })),
    }),
  };
  let generationChecks = 0;
  const brain = (model = models, independentReads = false) =>
    companyBrain({
      library,
      db,
      models: model,
      independentReads,
      orchestration: async () => policy,
      authorize: async (_, action, request) => {
        if (action === "generate") generationChecks++;
        if (request) {
          assert.equal(request.actor, chat.actor);
          assert.deepEqual(request.audience, [chat.actor]);
          assert.equal(request.purpose, purpose);
        }
        return denied !== action;
      },
      allowText: async (_, text) => text !== rejected,
    });
  const memory = (identity: PrivateChat = chat) =>
    assignmentMemory({
      db,
      chat: identity,
      authorize: async (_, action) => denied !== action,
      allowText: async (_, text) => text !== blocked,
    });
  const receive = (input: Opening) => brain().intake(memory(), input);
  const ready = async (input: Opening) => {
    const reply = await receive(input);
    assert.ok(reply.status === "ready");
    return reply.assignment;
  };
  await brain().connect();
  await brain().syncPage();
  assert.equal(await brain().indexNext(), "indexed");

  await t.test(
    "one private question reaches RRF and the citation survives a restart and duplicate delivery",
    async () => {
      const input = opening("first");
      const first = await receive(input);
      assert.ok(first.status === "ready");
      assert.equal(first.replayed, false);
      const task = first.assignment;
      assert.equal(task.interpretation?.intent, "question");
      assert.deepEqual(task.constraints, []);
      assert.equal(task.objective, question);
      assert.equal(task.completionCheck, question);
      assert.deepEqual(intents, [question]);
      assert.equal(plans.length, 0);
      const report = await brain().orchestrate(memory(), task);
      assert.equal(report.status, "verified");
      assert.equal(report.calls, 5);
      assert.equal(report.steps[0]?.citations[0]?.page, 1);
      assert.deepEqual(plans[0], {
        objective: question,
        constraints: [],
        interpretation: task.interpretation,
      });
      await db.close();
      db = open();
      assert.deepEqual(await receive(input), { status: "ready", assignment: task, replayed: true });
      assert.deepEqual(await memory().fromActivity(input.activity), task);
      assert.deepEqual(
        (await brain().orchestrate(memory(), task)).steps[0]?.citations,
        report.steps[0]?.citations,
      );
      assert.equal(intents.length, 1);
      assert.equal(plans.length, 1);
      assert.equal(pages.length, 1);
      for (const other of [{ actor: "peer" }, { conversation: "different" }, { tenant: "different" }]) {
        await assert.rejects(memory({ ...chat, ...other }).resume(task.id));
      }
      await assert.rejects(receive({ ...input, message: arabic }));
      await assert.rejects(receive({ ...input, purpose: "another purpose" }));
      await assert.rejects(brain().intake(memory({ ...chat, tenant: "different" }), input));
      assert.equal(intents.length, 1);
    },
  );

  await t.test(
    "private source, audience, deadline and retained work stay out of a group preview",
    async () => {
      interpret = async () => mixed;
      const input = opening("mixed", message);
      const task = await ready(input);
      assert.equal(task.objective, "Prepare a short briefing");
      assert.equal(task.purpose, purpose);
      assert.deepEqual(task.interpretation?.constraintRoles, [
        "context",
        "source",
        "audience",
        "deadline",
        "constraint",
        "reserved",
      ]);
      assert.equal(task.constraints.at(-1), "لا ترسله، سأتولى الإرسال بنفسي.");
      const turn = await memory().orchestration(library, task);
      assert.deepEqual(turn.request.audience, [chat.actor]);
      assert.deepEqual(turn.brief.interpretation, task.interpretation);
      assert.equal(turn.brief.completionCheck, "أرفق رقم كل صفحة.");
      assert.deepEqual(turn.brief.constraints, task.constraints);
      for (const locale of ["en", "ar"] as const) {
        const card = collaborationCards(locale, new Map()).privateBrief(task)!;
        assert.equal(card.content.rtl, locale === "ar");
        assert.equal(card.content.lang, locale);
        const lines = card.content.body.map((b) => b.inlines[0]!.text).join("\n");
        assert.ok(lines.includes(locale === "ar" ? "خارج نطاق مهمتي" : "Outside my task"));
        for (const part of mixed.parts) assert.ok(lines.includes(part.text));
        const payload = JSON.stringify(card);
        assert.doesNotMatch(
          payload,
          /private request|personal|Action\.|selectAction|revision|interpretation/,
        );
        assert.ok(!payload.includes(task.id));
      }
      const people = [chat.actor, "peer"];
      const preview = await brain()
        .collaborate({
          chat: { ...chat, kind: "personal" },
          authorize: async () => true,
          allowText: async () => true,
          members: async () => people,
        })
        .preview(task, "destination", people);
      assert.equal(preview.objective, task.objective);
      assert.doesNotMatch(
        JSON.stringify(preview),
        /meeting|SharePoint|review team|10:00|الإرسال|private request|interpretation/,
      );
      const paused = await memory().change(task, "wait", { kind: "wait", reason: "Later" });
      const resumed = await memory().change(paused, "resume", { kind: "continue" });
      assert.deepEqual(resumed.interpretation, task.interpretation);
      const revised = await memory().change(resumed, "edit", {
        kind: "revise",
        brief: { objective: question, constraints: [], completionCheck: question, purpose },
      });
      assert.equal(revised.interpretation, undefined);
      assert.equal(collaborationCards("en", new Map()).privateBrief(revised), null);
      assert.deepEqual(await ready(input), revised);
      assert.equal(intents.filter((s) => s === message).length, 1);
      await memory().remove(revised);
      await assert.rejects(memory().fromActivity(input.activity));
    },
  );

  await t.test(
    "an unresolved Arabic opening can only ask the owner, then the answer resumes the original work",
    async () => {
      const focus = "أيّ ثابت تقصد؟";
      interpret = async (text) => one(text, "unclear");
      const task = await ready(opening("ambiguous", "تحقّق من قيمته."));
      const before = pages.length;
      proposed = [search];
      await assert.rejects(brain().orchestrate(memory(), task), /Invalid orchestration plan/);
      assert.equal(pages.length, before);
      proposed = [{ tool: "clarify", question: focus, dependencies: [] }];
      const paused = await brain().orchestrate(memory(), task);
      assert.equal(paused.humanInput?.focus, focus);
      assert.equal(paused.calls, 3);
      assert.equal(pages.length, before);
      const answer = { action: "answer", request: paused.humanInput!.id, answer: "ثابت RRF-60" };
      await assert.rejects(brain().submitInput(memory({ ...chat, actor: "peer" }), task, "reply", answer));
      const accepted = await brain().submitInput(memory(), task, "reply", answer);
      assert.ok(accepted.status === "answered");
      proposed = [{ ...search, question: arabic }];
      const report = await brain().orchestrate(memory(), accepted.reference);
      assert.equal(report.calls, 7);
      assert.equal(report.status, "verified");
      assert.equal(report.steps[0]?.claims?.[0]?.statement, "قيمة الثابت هي 60.");
      assert.deepEqual(plans.at(-1)?.interpretation?.constraintRoles, ["answer"]);
      assert.deepEqual(plans.at(-1)?.constraints, [focus + "\n" + answer.answer]);
      assert.equal(intents.filter((text) => text === "تحقّق من قيمته.").length, 1);
      policy = { ...defaults, humanInput: undefined };
      const blockedTask = await ready(opening("no-route", "تحقّق من قيمته."));
      const previous = plans.length;
      const stopped = await brain().orchestrate(memory(), blockedTask);
      assert.equal(stopped.status, "blocked");
      assert.equal(stopped.limit, "capabilities");
      assert.equal(plans.length, previous);
      policy = defaults;
    },
  );

  await t.test(
    "an action request does not become a verified write, even if a verifier marks everything supported",
    async () => {
      interpret = async (text) => one(text, "action");
      proposed = [search];
      policy = { ...defaults, objectiveVerification: "research" };
      const task = await ready(opening("action", "Send the RRF-60 constant to the team."));
      const evidence = await brain().orchestrate(memory(), task);
      assert.equal(evidence.status, "verified");
      assert.equal(evidence.completion?.status, "destination_required");
      assert.equal(evidence.calls, 6);
      assert.equal(plans.at(-1)?.interpretation?.intent, "action");
      policy = defaults;
    },
  );

  await t.test("non-work, denied and malformed messages leave no runnable revision", async () => {
    const idle = opening("greeting", "شكراً");
    interpret = async () => result("conversation");
    const before = intents.length;
    assert.deepEqual(await receive(idle), { status: "ignored" });
    assert.deepEqual(await receive(idle), { status: "ignored" });
    await assert.rejects(memory().fromActivity(idle.activity));
    assert.equal(intents.length, before + 1);
    for (const text of ["", " \n", "\u202e", "\0", "ك".repeat(2001)])
      await assert.rejects(receive(opening("invalid", text)));
    await assert.rejects(receive({ ...opening("expired"), expiresAt: new Date(0) }));
    await assert.rejects(brain({ ...models, interpret: undefined }).intake(memory(), opening("missing")));
    for (const value of [
      null,
      { ...defaults, allowIntake: undefined },
      { ...defaults, allowIntake: false },
      { ...defaults, humanInput: { responder: "peer" } },
      { ...defaults, allowIntake: "yes" as unknown as boolean },
    ]) {
      policy = value;
      await assert.rejects(receive(opening("denied")));
    }
    policy = defaults;
    for (const role of ["start", "orchestrate", "read", "answer", "generate"]) {
      denied = role;
      await assert.rejects(receive(opening("denied")));
    }
    denied = "";
    rejected = question;
    await assert.rejects(receive(opening("unsafe", "\u202e" + question)));
    rejected = "";
    blocked = arabic;
    await assert.rejects(receive(opening("unsafe", "\u200f" + arabic)));
    blocked = "";
    assert.equal(intents.length, before + 1);
    interpret = async () => one("Send the report");
    await assert.rejects(receive(opening("bad")), /Invalid assignment interpretation/);
    await assert.rejects(memory().fromActivity("bad"));
    const structured = await memory().start(
      "manual",
      { objective: question, constraints: [], completionCheck: question, purpose },
      null,
    );
    await assert.rejects(receive(opening("manual")));
    assert.equal((await memory().resume(structured.id)).interpretation, undefined);
    assert.equal(intents.length, before + 2);
  });

  await t.test(
    "revocation, policy drift, expiry and disallowed extracted spans discard the provider output",
    async () => {
      for (const action of ["start", "generate", "policy", "expiry", "span"]) {
        const input = opening("revoke-" + action, message);
        interpret = async () => {
          if (action === "policy") policy = { ...defaults, revision: "changed" };
          else if (action === "expiry")
            await db.query("UPDATE assignments SET expires_at=now() WHERE start_activity=$1", [
              input.activity,
            ]);
          else if (action === "span") rejected = "using only SharePoint";
          else denied = action;
          return mixed;
        };
        await assert.rejects(receive(input));
        denied = "";
        rejected = "";
        policy = defaults;
        await assert.rejects(memory().fromActivity(input.activity));
        const { rows } = await db.query("SELECT intake FROM assignments WHERE start_activity=$1", [
          input.activity,
        ]);
        assert.doesNotMatch(JSON.stringify(rows), /SharePoint|meeting|attempt|until|ready/);
      }
    },
  );

  await t.test(
    "duplicate workers share one lease, expired leases cannot publish over a replacement",
    async () => {
      const input = opening("duplicate", arabic);
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const before = intents.length;
      interpret = async (text) => {
        enter();
        await gate;
        return one(text);
      };
      const first = receive(input);
      await Promise.race([entered, first]);
      assert.deepEqual(await receive(input), { status: "in_progress" });
      assert.equal(intents.length, before + 1);
      await assert.rejects(memory().fromActivity(input.activity));
      await db.query(
        "UPDATE assignments SET intake=jsonb_set(intake,'{until}',to_jsonb(now())) WHERE start_activity=$1",
        [input.activity],
      );
      interpret = async (text) => one(text, "research");
      const replacement = await ready(input);
      release();
      await assert.rejects(first);
      assert.deepEqual(await ready(input), replacement);
      assert.equal(replacement.interpretation?.intent, "research");
      assert.equal(intents.length, before + 2);
    },
  );

  await t.test("one complete private source can pass both audits in one model call", async () => {
    policy = { ...defaults, objectiveVerification: "research" };
    interpret = async text => one(text);
    for (const coverage of ["complete", "missing", "destination_required", undefined]) {
      const stages: string[] = [];
      const provider = groundedAnswers(async (_, _input, name, schema) => {
        stages.push(name);
        if (name === "check_evidence") {
          assert.match(JSON.stringify(schema), /coverage/);
          assert.equal((_input as { answer_language: string }).answer_language, "English");
          return { language: "valid", support: "yes", coverage };
        }
        assert.equal(name, "verify_objective");
        return { checks: ["missing"] };
      }, { numberedSources: true });
      const task = await ready(opening("combined-" + coverage));
      const service = brain({ ...models, plan: provider.plan, verify: provider.verify,
        verifyObjective: provider.verifyObjective });
      const report = await service.orchestrate(memory(), task);
      const full = coverage === "complete";
      if (!coverage) {
        assert.deepEqual(stages, ["check_evidence"]);
        assert.equal(report.status, "blocked");
        continue;
      }
      assert.deepEqual(stages, full ? ["check_evidence"] : ["check_evidence", "verify_objective"]);
      assert.equal(report.calls, full ? 4 : 5);
      assert.equal(report.completion?.status, full ? "verified" : "incomplete");
      if (full) {
        const replay = await service.orchestrate(memory(), task);
        assert.deepEqual(replay.completion, report.completion);
        assert.deepEqual(stages, ["check_evidence"]);
      }
    }
    policy = defaults;
  });

  await t.test("private intake checks generation at model access and acceptance, including revocation", async () => {
    const model = {
      ...models,
      interpret: async (text: string) => {
        assert.equal(generationChecks, 1);
        denied = "generate";
        return one(text);
      },
    };
    generationChecks = 0;
    await assert.rejects(brain(model, true).intake(memory(), opening("revoked-after-model")), /Access denied/);
    assert.equal(generationChecks, 2);
    await assert.rejects(memory().fromActivity("revoked-after-model"));
    generationChecks = 0;
    await assert.rejects(brain(model, true).intake(memory(), opening("denied-before-model")), /Access denied/);
    assert.equal(generationChecks, 1);
    denied = "";
  });

  await t.test("failed interpretation calls spend the same durable allowance as planning", async () => {
    policy = { ...defaults, maxModelCalls: 2 };
    const input = opening("limited");
    const before = intents.length;
    interpret = async () => {
      throw new Error("sensitive provider detail");
    };
    await assert.rejects(receive(input), /^Error: Assignment intake unavailable$/);
    interpret = async (text) => one(text);
    const task = await ready(input);
    const prior = plans.length;
    const report = await brain().orchestrate(memory(), task);
    assert.equal(report.limit, "budget");
    assert.equal(report.calls, 2);
    assert.equal(plans.length, prior);
    interpret = async () => null;
    for (let i = 0; i < 3; i++) await assert.rejects(receive(opening("always-bad")));
    assert.equal(intents.length, before + 4);
    await assert.rejects(memory().fromActivity("always-bad"));
    policy = { ...defaults, allowIntake: false };
    await assert.rejects(brain().orchestrate(memory(), task));
  });
});
