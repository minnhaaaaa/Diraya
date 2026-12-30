import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  runBackgroundWorker,
  type CollaborationOptions,
  assignmentMemory,
  companyBrain,
  collaborationCards,
  gemini,
  openAI,
  claudeAnswers,
  grokAnswers,
  type OrchestrationLimits,
  type Models,
  type Library,
} from "../src/index.ts";
import { validatedPlan } from "../src/planning.ts";
import { groundedAnswers } from "../src/answers.ts";
import { pdf } from "./pdf.ts";

const first = "What constant is used in RRF-60?";
const second = "ما هي آلية المراجعة في QA-10؟";
const follow = "Which constant do the approved pages support?";
const search = (question: string) => ({ tool: "search", question, dependencies: [] });
const review = { tool: "review", question: follow, dependencies: [1, 2] };
const parallel = [search(first), search(second), review];
const limits: OrchestrationLimits = {
  revision: "permissions-1",
  maxSteps: 5,
  maxModelCalls: 20,
  parallelism: 2,
  tools: ["search", "review"],
};
const brief = {
  objective: "Check retrieval and review",
  constraints: ["English and Arabic"],
  completionCheck: "Identify both source pages",
  purpose: "private purpose",
};

test("only bounded, acyclic read plans without duplicated work are accepted", () => {
  assert.deepEqual(validatedPlan(parallel, 3), parallel);
  for (const raw of [
    null,
    [],
    parallel.concat(parallel),
    [search(first), search("  " + first.toUpperCase())],
    [{ ...search(first), tool: "send" }],
    [{ ...search(first), actor: "another" }],
    [{ ...review, dependencies: [1] }],
    [search(first), { ...review, dependencies: [2] }],
    [search(first), { ...review, dependencies: [1, 1] }],
    [{ ...search(first), dependencies: [1] }],
    [search("  ")],
    [search("\u202e")],
  ])
    assert.throws(() => validatedPlan(raw, 3), /Invalid orchestration plan/);
});

test("only an explicit evidence gap can request help, never refusal, malformed output or an ambiguous quote", async () => {
  const passages = [
    { id: 1, text: "same" },
    { id: 2, text: "same" },
  ];
  let gaps = 0;
  for (const response of [
    null,
    {},
    { answer: "", evidence: 42 },
    { answer: "", evidence: "", tool: "search" },
    { answer: "an answer", evidence: "same" },
  ]) {
    const model = groundedAnswers(async () => response);
    assert.deepEqual(await model.generate(first, passages, () => gaps++), []);
  }
  assert.equal(gaps, 0);
  const missing = groundedAnswers(async () => ({ answer: "", evidence: "" }));
  assert.deepEqual(await missing.generate(first, passages, () => gaps++), []);
  assert.equal(gaps, 1);
});

test("four adapters isolate objective verification from planning and helper requests", async () => {
  const key = async () => "test-only";
  const objective = { objective: first, constraints: [] };
  const help = { tool: "search", question: first };
  const requirements = [{ kind: "objective" as const, text: first }];
  const sources = [{ text: "RRF-60 uses a constant of 60.", partial: false }];
  const coverage = {
    checks: [
      { requirement: 1, verdict: "supported", gap: "", evidence: [{ source: 1, quote: "constant of 60" }] },
    ],
  };
  const request: typeof fetch = async (_, init) => {
    const b = JSON.parse(String(init?.body));
    const input = JSON.parse(b.input?.[1]?.content ?? b.input ?? b.messages?.[0].content ?? b.contents[0].parts[0].text);
    const shape =
      b.text?.format.schema ?? b.output_config?.format.schema ?? b.generationConfig.responseJsonSchema;
    if (shape.properties.checks) {
      assert.deepEqual(input, { requirements, sources });
      assert.equal(shape.additionalProperties, false);
      const item = shape.properties.checks.items;
      assert.equal(item.additionalProperties, false);
      assert.deepEqual(item.properties.verdict.enum, ["supported", "missing", "destination_required"]);
      assert.deepEqual(item.properties.evidence.items.required, ["source", "quote"]);
    } else if (shape.properties.steps) {
      assert.deepEqual(input, { ...objective, tools: ["search"], maxSteps: 2 });
      assert.deepEqual(shape.properties.steps.items.properties.tool.enum, ["search", "unavailable"]);
    } else {
      assert.deepEqual(input, {
        brief: objective,
        question: follow,
        prerequisites: [second],
        tools: ["search"],
      });
      assert.deepEqual(shape.properties.tool.enum, ["search", "unavailable"]);
      assert.deepEqual(shape.required, ["tool", "question"]);
      assert.equal(shape.additionalProperties, false);
    }
    const text = JSON.stringify(
      shape.properties.checks ? coverage : shape.properties.steps ? { steps: [search(first)] } : help,
    );
    if (b.messages) return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    if (b.contents)
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
    assert.equal(b.store, false);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
  };
  for (const m of [
    gemini(key, "gemini-test", request),
    openAI(key, "test", request),
    claudeAnswers(key, "claude-test", request),
    grokAnswers(key, "grok-test", request),
  ]) {
    assert.deepEqual(await m.plan!(objective, ["search"], 2), [search(first)]);
    assert.deepEqual(await m.requestHelp!(objective, follow, [second], ["search"]), help);
    assert.deepEqual(await m.verifyObjective!(requirements, sources), coverage);
  }
});

test("dynamic evidence workers on persistent assignment storage, pgvector and Poppler", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "diraya-plans-"));
  const open = () => new PGlite(folder, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(folder, { force: true, recursive: true });
  });
  for (const file of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const tenant = "org",
    actor = "owner",
    chat = { tenant, actor, conversation: "personal" };
  const docs: Record<string, string> = {
    rank: "RRF-60 uses a rank fusion constant of 60.",
    review: "QA-10 checks each claim against its source.",
    hidden: "Private text is not a review input.",
  };
  let revoked = "",
    rankVersion = "1";
  const library: Library = {
    tenant,
    drive: "docs",
    changes: async () => ({
      cursor: "next",
      more: false,
      changes: Object.keys(docs).map((item) => ({ item, etag: item === "rank" ? rankVersion : "1" })),
    }),
    download: async (f) => pdf(docs[f.item]!),
    isCurrent: async () => true,
    inspect: async (f, reader) =>
      revoked === f.item + "/" + reader || (f.item === "hidden" && reader !== actor)
        ? null
        : { title: f.item, url: "https://example.org/" + f.item },
  };
  let proposed: unknown = parallel;
  const changes: unknown[] = [];
  const plans: object[] = [],
    generations: { q: string; pages: string[] }[] = [];
  let embeds = 0,
    checks = 0;
  let screenHook = async (_value: string) => {};
  let planHook = async () => {},
    generateHook = async (_q: string) => {},
    embedHook = async () => {};
  const models: Models = {
    space: "test",
    dimensions: 2,
    plan: async (input, _, __, change) => {
      changes.push(change);
      plans.push(input);
      await planHook();
      return proposed;
    },
    embed: async (texts, kind) => {
      if (kind === "query") {
        embeds++;
        await embedHook();
      }
      return texts.map(() => [1, 0]);
    },
    generate: async (q, pages, onMissingEvidence) => {
      generations.push({ q, pages: pages.map((p) => p.text) });
      await generateHook(q);
      const qa = q.includes("QA-10");
      const p = pages.find((p) => p.text.includes(qa ? "QA-10" : "RRF-60"));
      if (!p) onMissingEvidence?.();
      return p
        ? [
            {
              statement:
                q === second
                  ? "تتم مراجعة كل ادعاء وفق مصدره."
                  : qa
                    ? "Each claim is checked against its source."
                    : "The constant is 60.",
              quote: p.text,
              evidence: p.id,
            },
          ]
        : [];
    },
    verify: async () => {
      checks++;
      return [true];
    },
  };
  let policy: OrchestrationLimits | null = limits;
  let rejected = "",
    role = "",
    roster = [actor, "peer"];
  const brain = () =>
    companyBrain({
      db,
      library,
      models,
      authorize: async (_, action) => role !== action,
      allowText: async (_, value) => {
        await screenHook(value);
        return value !== rejected;
      },
      orchestration: async () => policy,
    });
  const memory = (who = actor) =>
    assignmentMemory({
      db,
      chat: { ...chat, actor: who },
      authorize: async (_, action) => role !== action,
      allowText: async () => true,
    });
  const groupOptions = (who = actor, personal = false): CollaborationOptions => ({
    chat: {
      tenant,
      actor: who,
      conversation: personal ? "personal" : "group",
      kind: personal ? "personal" : "group",
    },
    authorize: async (a) => role !== a.action,
    allowText: async () => true,
    members: async () => roster,
  });
  const group = (who = actor, personal = false) => brain().collaborate(groupOptions(who, personal));
  let number = 0;
  const start = async () => memory().start("activity-" + number++, brief, null);
  const requests: Parameters<NonNullable<Models["requestHelp"]>>[] = [];
  const reviews: Parameters<NonNullable<Models["verifyObjective"]>>[] = [];
  const calls = () => plans.length + embeds + generations.length + checks + requests.length + reviews.length;
  await brain().connect();
  await brain().syncPage();
  for (const _ of Object.keys(docs)) assert.equal(await brain().indexNext(), "indexed");

  await t.test("a direct question reopens its citation after restart without model spend", async () => {
    proposed = [search(first)];
    const task = await start();
    const before = calls();
    const report = await brain().orchestrate(memory(), task);
    assert.equal(report.mode, "direct");
    assert.equal(report.steps[0]?.specialist, undefined);
    assert.equal(report.status, "verified");
    assert.equal(report.calls, 4);
    assert.equal(calls() - before, 4);
    assert.equal(report.steps[0]?.citations[0]?.title, "rank");
    assert.equal(report.steps[0]?.claims?.[0]?.statement, "The constant is 60.");
    const stored = await db.query("SELECT * FROM assignment_runs");
    assert.doesNotMatch(
      JSON.stringify(stored.rows),
      /private purpose|example.org|The constant is 60|rank fusion constant/,
    );
    await db.close();
    db = open();
    const recovered = await brain().orchestrate(memory(), task);
    assert.deepEqual(recovered.steps[0]?.citations, report.steps[0]?.citations);
    assert.equal(calls() - before, 4);
    await assert.rejects(brain().orchestrate(memory("peer"), task));
    await memory().remove(task);
    assert.equal((await db.query("SELECT * FROM assignment_runs")).rows.length, 0);
  });

  await t.test(
    "two searches overlap. The review uses only verified passages and loses revoked input",
    async () => {
      proposed = parallel;
      const task = await start();
      const before = calls(),
        priorChecks = checks;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let active = 0,
        peak = 0;
      generateHook = async (q) => {
        if (q === follow) return;
        peak = Math.max(peak, ++active);
        if (active === 2) release();
        await gate;
        active--;
      };
      const timer = setTimeout(release, 3000);
      const report = await brain().orchestrate(memory(), task);
      clearTimeout(timer);
      generateHook = async () => {};
      assert.equal(peak, 2);
      assert.equal(report.status, "verified");
      assert.equal(report.mode, "delegated");
      assert.equal(report.calls, 9);
      assert.equal(checks - priorChecks, 3);
      assert.equal(calls() - before, 9);
      assert.equal(generations.at(-1)?.q, follow);
      assert.deepEqual(generations.at(-1)?.pages.sort(), [docs.rank, docs.review].sort());
      assert.ok(report.steps.every((s) => s.startedAt && s.endedAt));
      revoked = "rank/owner";
      const updated = await brain().orchestrate(memory(), task);
      assert.deepEqual(
        updated.steps.map((s) => s.status),
        ["evidence_changed", "verified", "waiting"],
      );
      assert.equal(updated.status, "partial");
      assert.doesNotMatch(JSON.stringify(updated), /rank fusion constant|example.org\/rank/);
      assert.equal(calls() - before, 9);
      const card = collaborationCards("ar", new Map()).evidence(updated);
      assert.equal(card.content.rtl, true);
      assert.match(JSON.stringify(card), /بانتظار الدليل/);
      assert.doesNotMatch(JSON.stringify(card), /example.org\/rank|private purpose|actions/);
      revoked = "";
    },
  );

  await t.test("an unsupported operation blocks just its dependents and cannot execute a write", async () => {
    policy = { ...limits, tools: ["search"] };
    proposed = [search(first), { tool: "unavailable", question: "Send an email", dependencies: [] }, review];
    const result = await brain().orchestrate(memory(), await start());
    assert.equal(result.status, "partial");
    assert.deepEqual(
      result.steps.map((s) => s.status),
      ["verified", "unavailable", "unavailable"],
    );
    assert.equal(result.calls, 4);
    policy = limits;
    const next = await brain().orchestrate(memory(), await start());
    assert.deepEqual(
      next.steps.map((s) => s.status),
      ["verified", "unavailable", "waiting"],
    );
    assert.equal(next.steps[2]!.startedAt, undefined);
    assert.match(
      JSON.stringify(collaborationCards("en", new Map()).evidence(next)),
      /Capability unavailable/,
    );
  });

  await t.test(
    "a plan-wide model allowance survives restart and cannot be overspent by siblings",
    async () => {
      proposed = parallel;
      policy = { ...limits, maxModelCalls: 4 };
      const task = await start();
      const before = calls();
      const report = await brain().orchestrate(memory(), task);
      assert.equal(report.calls, 4);
      assert.ok(report.steps.some((s) => s.status === "budget"));
      assert.equal(report.steps[2]!.status, "waiting");
      await db.close();
      db = open();
      assert.equal((await brain().orchestrate(memory(), task)).calls, 4);
      assert.equal(calls() - before, 4);
      policy = limits;
    },
  );

  await t.test("an interrupted branch resumes without duplicating a confirmed sibling", async () => {
    proposed = parallel;
    const task = await start();
    const initial = plans.length;
    generateHook = async (q) => {
      if (q === second) throw new Error("private upstream error");
    };
    const partial = await brain().orchestrate(memory(), task);
    generateHook = async () => {};
    assert.deepEqual(
      partial.steps.map((s) => s.status),
      ["verified", "interrupted", "waiting"],
    );
    assert.doesNotMatch(JSON.stringify(partial), /upstream|private purpose/);
    await db.close();
    db = open();
    const before = generations.length;
    const next = await brain().orchestrate(memory(), task);
    assert.deepEqual(
      generations.slice(before).map((g) => g.q),
      [second, follow],
    );
    assert.equal(next.status, "verified");
    assert.equal(plans.length - initial, 1);
    assert.equal(next.calls, 11);
  });

  await t.test(
    "only the owner with a current policy and explicit permission can start planning",
    async () => {
      proposed = [search(first)];
      const task = await start();
      const initial = calls();
      for (role of ["read", "answer", "orchestrate", "generate"])
        await assert.rejects(brain().orchestrate(memory(), task));
      role = "";
      policy = null;
      await assert.rejects(brain().orchestrate(memory(), task));
      policy = { ...limits, parallelism: 0 };
      await assert.rejects(brain().orchestrate(memory(), task));
      policy = limits;
      rejected = brief.completionCheck;
      await assert.rejects(brain().orchestrate(memory(), task));
      rejected = "";
      const waiting = await memory().change(task, "pause", { kind: "wait", reason: "pending" });
      await assert.rejects(brain().orchestrate(memory(), task));
      await assert.rejects(brain().orchestrate(memory(), waiting));
      const question = await memory().change(waiting, "ask", { kind: "ask", question: first, drive: "docs" });
      await assert.rejects(brain().orchestrate(memory(), question));
      assert.equal(calls(), initial);
      const other = await start();
      rejected = first;
      await assert.rejects(brain().orchestrate(memory(), other));
      rejected = "";
      assert.equal(calls() - initial, 1);
      assert.deepEqual(
        (await db.query("SELECT steps FROM assignment_runs WHERE assignment=$1", [other.id])).rows,
        [{ steps: [] }],
      );
    },
  );

  await t.test(
    "a duplicate attempt cannot acquire a busy assignment or issue another model call",
    async () => {
      const task = await start();
      const before = calls();
      let nested = "";
      planHook = async () => {
        planHook = async () => {};
        try {
          await brain().orchestrate(memory(), task);
        } catch {
          nested = "denied";
        }
      };
      const report = await brain().orchestrate(memory(), task);
      assert.equal(nested, "denied");
      assert.equal(report.status, "verified");
      assert.equal(calls() - before, 4);
      await db.query(
        "UPDATE assignment_runs SET attempt=gen_random_uuid(),lease_until=now()-interval '1 second' WHERE assignment=$1",
        [task.id],
      );
      assert.equal((await brain().orchestrate(memory(), task)).status, "verified");
      assert.equal(calls() - before, 4);
    },
  );

  await t.test(
    "policy change between embedding and generation and a private correction stop stale work",
    async () => {
      const task = await start();
      const before = generations.length;
      embedHook = async () => {
        policy = { ...limits, revision: "new" };
      };
      await assert.rejects(brain().orchestrate(memory(), task));
      embedHook = async () => {};
      assert.equal(generations.length, before);
      policy = limits;
      const changing = await start();
      planHook = async () => {
        await memory().change(changing, "revise", { kind: "revise", brief: { ...brief, objective: second } });
      };
      await assert.rejects(brain().orchestrate(memory(), changing));
      planHook = async () => {};
      assert.equal(generations.length, before);
      proposed = [search(second)];
      const revised = await brain().orchestrate(memory(), await memory().resume(changing.id));
      assert.equal(revised.steps[0]?.question, second);
      assert.equal(revised.status, "verified");
    },
  );

  await t.test(
    "the group planner sees only visible work and the decision. Correction stops an old answer",
    async () => {
      proposed = [search(first)];
      const task = await start();
      const personal = group(actor, true);
      const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
      const added = await group().change(joined, "work", { kind: "add", text: "Check the formula" });
      const item = (await group().summary(task.id)).work[0]!.id;
      const prior = await group().change(added, "decision", {
        kind: "decide",
        item,
        text: "Check the constant",
      });
      await assert.rejects(personal.orchestrate(prior, item));
      await assert.rejects(group().orchestrate(prior));
      await assert.rejects(group().orchestrate(prior, "wrong"));
      const before = checks;
      generateHook = async () => {
        await group("peer").change(prior, "correct", {
          kind: "correct",
          item,
          text: "Check the retrieval constant",
        });
      };
      await assert.rejects(group().orchestrate(prior, item));
      generateHook = async () => {};
      assert.equal(checks, before);
      assert.deepEqual(plans.at(-1), { objective: "Check the formula", constraints: ["Check the constant"] });
      assert.ok(generations.at(-1)?.pages.every((text) => !text.includes("Private")));
      const corrected = await group().summary(task.id);
      const verified = await group().orchestrate(corrected, item);
      assert.equal(verified.status, "verified");
      assert.deepEqual(plans.at(-1), { objective: "Check the retrieval constant", constraints: [] });
      assert.equal((await group().summary(task.id)).progress.done, 0);
      await assert.rejects(group("peer").orchestrate(corrected, item));
      const disputed = await group().change(corrected, "hold", {
        kind: "dispute",
        item,
        text: "Check both options",
      });
      await assert.rejects(group().orchestrate(disputed, item));
      const decision = await group().change(disputed, "resume", { kind: "decide", item, text: "Use both" });
      const paused = await group().change(decision, "pause", { kind: "pause" });
      await assert.rejects(group().orchestrate(paused, item));
      const resumed = await group().change(paused, "again", { kind: "resume" });
      planHook = async () => {
        roster = [actor, "other"];
      };
      await assert.rejects(group().orchestrate(resumed, item));
      roster = [actor, "peer"];
      planHook = async () => {};
    },
  );
  await t.test(
    "specialists only exist for runnable delegated work and close after verification",
    async () => {
      policy = { ...limits, maxCallsPerSpecialist: 4 };
      proposed = parallel;
      const task = await start();
      const before = calls();
      let observed: Awaited<ReturnType<ReturnType<typeof brain>["activeSpecialists"]>> = [];
      let reviewTeam: typeof observed = [];
      let arrived = 0;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      const timer = setTimeout(release, 4000);
      generateHook = async (q) => {
        if (q === follow) {
          reviewTeam = await brain().activeSpecialists(memory(), task);
          return;
        }
        if (++arrived === 2) {
          try {
            observed = await brain().activeSpecialists(memory(), task);
          } finally {
            release();
          }
        }
        await ready;
      };
      const report = await brain().orchestrate(memory(), task);
      clearTimeout(timer);
      generateHook = async () => {};
      policy = limits;
      assert.equal(report.status, "verified");
      assert.equal(calls() - before, 9);
      assert.deepEqual(
        observed.map((w) => [w.step, w.objective, w.tool, w.dependencies, w.calls, w.maxModelCalls]),
        [
          [1, first, "search", [], 2, 4],
          [2, second, "search", [], 2, 4],
        ],
      );
      assert.deepEqual(
        reviewTeam.map((w) => [w.step, w.tool, w.dependencies, w.calls]),
        [[3, "review", [1, 2], 1]],
      );
      const team = [...observed, ...reviewTeam];
      assert.equal(new Set(team.map((w) => w.id)).size, 3);
      assert.deepEqual(
        report.steps.map((step) => step.specialist?.id),
        team.map((w) => w.id),
      );
      assert.deepEqual(
        report.steps.map((step) => step.specialist?.calls),
        [3, 3, 2],
      );
      assert.doesNotMatch(
        JSON.stringify(team),
        /proof|rank fusion|example.org|private purpose|tenant|actor|attempt/,
      );
      for (const language of ["en", "ar"] as const) {
        const cards = collaborationCards(language, new Map());
        const card = cards.specialists(observed);
        assert.equal(card?.content.rtl, language === "ar");
        const payload = JSON.stringify(card);
        assert.ok(
          payload.includes(language === "ar" ? "\u2066" + first + "\u2069" : "\u2067" + second + "\u2069"),
        );
        assert.match(JSON.stringify(card), language === "en" ? /Source search/ : /البحث في المصادر/);
        assert.match(
          JSON.stringify(cards.evidence(report)),
          language === "en" ? /Evidence review/ : /مراجعة الأدلة/,
        );
        assert.doesNotMatch(JSON.stringify(card), /actions|example.org|private purpose/);
        assert.ok(!JSON.stringify(card).includes(team[0]!.id));
        assert.equal(cards.specialists([]), null);
      }
      policy = { ...limits, maxCallsPerSpecialist: 4 };
      assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
      const replay = await brain().orchestrate(memory(), task);
      assert.deepEqual(
        replay.steps.map((step) => step.specialist),
        report.steps.map((step) => step.specialist),
      );
      assert.equal(calls() - before, 9);
      policy = limits;
    },
  );

  await t.test("one usable task stays direct and blocked requirements never get a worker", async () => {
    const task = await start();
    policy = { ...limits, maxCallsPerSpecialist: 1 };
    proposed = [search(first), { tool: "unavailable", question: "Send", dependencies: [] }, review];
    const report = await brain().orchestrate(memory(), task);
    policy = limits;
    assert.equal(report.mode, "direct");
    assert.deepEqual(
      report.steps.map((s) => s.status),
      ["verified", "unavailable", "waiting"],
    );
    assert.ok(report.steps.every((s) => !s.specialist));
  });

  await t.test(
    "one specialist cannot reset its allowance on a failed request, restart or replay",
    async () => {
      policy = { ...limits, maxCallsPerSpecialist: 3 };
      proposed = parallel;
      const task = await start();
      const before = calls();
      generateHook = async (q) => {
        if (q === first) throw new Error("upstream interrupted");
      };
      const failed = await brain().orchestrate(memory(), task);
      generateHook = async () => {};
      assert.deepEqual(
        failed.steps.map((s) => s.status),
        ["interrupted", "verified", "waiting"],
      );
      assert.deepEqual(
        failed.steps.map((s) => s.specialist?.calls),
        [2, 3, undefined],
      );
      await db.close();
      db = open();
      const resumed = await brain().orchestrate(memory(), task);
      assert.deepEqual(
        resumed.steps.map((s) => s.status),
        ["budget", "verified", "waiting"],
      );
      assert.equal(resumed.steps[0]!.specialist!.id, failed.steps[0]!.specialist!.id);
      assert.equal(resumed.steps[0]!.specialist!.calls, 3);
      assert.equal(resumed.steps[2]!.specialist, undefined);
      assert.match(
        JSON.stringify(collaborationCards("en", new Map()).evidence(resumed)),
        /Specialist allowance reached/,
      );
      const replay = await brain().orchestrate(memory(), task);
      assert.equal(replay.calls, 7);
      assert.equal(calls() - before, 7);
      assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
      policy = limits;
    },
  );

  await t.test(
    "invalid specialist limits and injected worker grants fail before any worker starts",
    async () => {
      const task = await start();
      const before = calls();
      for (const maxCallsPerSpecialist of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
        policy = { ...limits, maxCallsPerSpecialist };
        await assert.rejects(brain().orchestrate(memory(), task));
      }
      policy = { ...limits, allowSpecialistHelp: "true" as unknown as boolean };
      await assert.rejects(brain().orchestrate(memory(), task));
      assert.equal(calls(), before);
      policy = limits;
      proposed = [{ ...search(first), specialist: { id: "chosen", maxModelCalls: 1000 } }, search(second)];
      await assert.rejects(brain().orchestrate(memory(), task), /Invalid orchestration plan/);
      assert.equal(calls() - before, 1);
      assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
    },
  );

  await t.test("group specialists stay inside the correct item and stop on a roster change", async () => {
    policy = { ...limits, parallelism: 1 };
    proposed = parallel;
    const task = await start();
    const personal = group(actor, true);
    const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
    const active = await group().change(joined, "new", { kind: "add", text: "Check both references" });
    const item = (await group().summary(task.id)).work[0]!.id;
    const before = calls();
    const seen: string[] = [];
    generateHook = async () => {
      const workers = await group().activeSpecialists(active, item);
      seen.push(...workers.map((s) => s.objective));
      assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
      await assert.rejects(personal.activeSpecialists(active, item));
      await assert.rejects(group().activeSpecialists(active, "other"));
      await assert.rejects(group().activeSpecialists(joined, item));
      await assert.rejects(brain().activeSpecialists(memory("peer"), task));
      roster = [actor, "new-member"];
      await assert.rejects(group().activeSpecialists(active, item));
      seen.push("denied");
    };
    try {
      await assert.rejects(group().orchestrate(active, item));
    } finally {
      roster = [actor, "peer"];
      generateHook = async () => {};
    }
    assert.deepEqual(seen, [first, "denied"]);
    assert.equal(calls() - before, 3);
    assert.deepEqual(await group().activeSpecialists(active, item), []);
    assert.equal((await group().summary(task.id)).progress.done, 0);
    policy = limits;
  });

  await t.test(
    "a lost lease hides the old specialist immediately and a retry retains its spend",
    async () => {
      policy = { ...limits, maxCallsPerSpecialist: 5, parallelism: 1 };
      proposed = parallel;
      const task = await start();
      let identity: string | undefined;
      const before = calls();
      generateHook = async () => {
        identity = (await brain().activeSpecialists(memory(), task))[0]?.id;
        await db.query(
          "UPDATE assignment_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE assignment=$1",
          [task.id],
        );
      };
      await assert.rejects(brain().orchestrate(memory(), task));
      generateHook = async () => {};
      assert.ok(identity);
      assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
      await db.close();
      db = open();
      const resumed = await brain().orchestrate(memory(), task);
      assert.equal(resumed.status, "verified");
      assert.equal(resumed.steps[0]?.specialist?.id, identity);
      assert.deepEqual(
        resumed.steps.map((s) => s.specialist?.calls),
        [5, 3, 2],
      );
      assert.equal(calls() - before, 11);
      assert.doesNotMatch(JSON.stringify(resumed), /"running"|"attempt"/);
      policy = limits;
    },
  );

  await t.test("a new limit during delegated work stops the old permission before verification", async () => {
    policy = { ...limits, parallelism: 1, maxCallsPerSpecialist: 6 };
    proposed = parallel;
    const task = await start();
    const before = calls();
    let beforeChange = 0;
    generateHook = async () => {
      beforeChange = (await brain().activeSpecialists(memory(), task)).length;
      policy = { ...limits, parallelism: 1, maxCallsPerSpecialist: 1 };
    };
    await assert.rejects(brain().orchestrate(memory(), task));
    generateHook = async () => {};
    assert.equal(beforeChange, 1);
    assert.equal(calls() - before, 3);
    assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
    policy = limits;
  });

  await t.test("a specialist whose lease ends during disclosure is absent from the live card", async () => {
    policy = { ...limits, parallelism: 1 };
    proposed = parallel;
    const task = await start();
    let count = -1;
    generateHook = async () => {
      screenHook = async (text) => {
        if (text === first)
          await db.query(
            "UPDATE assignment_runs SET lease_until=clock_timestamp()-interval '1 second' WHERE assignment=$1",
            [task.id],
          );
      };
      try {
        count = (await brain().activeSpecialists(memory(), task)).length;
      } finally {
        screenHook = async () => {};
      }
    };
    await assert.rejects(brain().orchestrate(memory(), task));
    generateHook = async () => {};
    policy = limits;
    assert.equal(count, 0);
  });

  await t.test("autonomous specialist coordination", async (t) => {
    const policyWithHelp = { ...limits, revision: "help", allowSpecialistHelp: true, maxReplans: 1 };
    const incomplete = { ...review, dependencies: [1] };
    const missing = [search(second), incomplete];
    const suggestion = { tool: "search", question: first };
    const help: NonNullable<Models["requestHelp"]> = async (...args) => {
      requests.push(args);
      return suggestion;
    };
    const initialVerify = models.verify;
    t.beforeEach(() => {
      policy = policyWithHelp;
      proposed = missing;
      models.requestHelp = help;
    });
    t.afterEach(() => {
      models.verify = initialVerify;
      delete models.requestHelp;
      policy = limits;
      generateHook = async () => {};
      rejected = revoked = "";
      roster = [actor, "peer"];
    });

    await t.test(
      "the same reviewer resumes with fresh pages and the next review follows the new indices",
      async () => {
        const downstream = "Does this establish a constant?";
        proposed = [...missing, { ...review, question: downstream, dependencies: [2] }];
        policy = { ...policyWithHelp, maxModelCalls: 13, maxCallsPerSpecialist: 3 };
        const task = await start();
        const before = calls(),
          prior = generations.length;
        const active: string[] = [];
        generateHook = async (q) => {
          if (q === follow) active.push((await brain().activeSpecialists(memory(), task))[0]!.id);
        };
        const report = await brain().orchestrate(memory(), task);
        assert.equal(report.status, "verified");
        assert.equal(report.change, "help");
        assert.equal(report.planRevision, 2);
        assert.equal(report.calls, 13);
        assert.equal(calls() - before, 13);
        assert.deepEqual(requests.at(-1), [
          {
            objective: brief.objective,
            constraints: brief.constraints,
            completionCheck: brief.completionCheck,
          },
          follow,
          [second],
          ["search"],
        ]);
        assert.deepEqual(
          report.steps.map((s) => [s.question, s.dependencies, s.help, s.specialist?.calls]),
          [
            [second, [], undefined, 3],
            [first, [], undefined, 3],
            [follow, [1, 2], "added", 3],
            [downstream, [3], undefined, 2],
          ],
        );
        assert.deepEqual(active, [report.steps[2]!.specialist!.id, report.steps[2]!.specialist!.id]);
        assert.deepEqual(
          generations
            .slice(prior)
            .filter((g) => g.q === follow)
            .map((g) => g.pages.length),
          [1, 2],
        );
        assert.deepEqual(generations.at(-1)?.pages, [docs.rank]);
        assert.equal(report.steps[2]!.claims?.[0]?.citation.title, "rank");
        assert.deepEqual(await brain().activeSpecialists(memory(), task), []);
        for (const language of ["en", "ar"] as const) {
          const card = collaborationCards(language, new Map()).evidence(report);
          assert.match(
            JSON.stringify(card),
            language === "ar" ? /طُلبت أدلة إضافية/ : /Additional evidence requested/,
          );
          assert.equal(card.content.rtl, language === "ar");
          assert.ok(!JSON.stringify(card).includes(active[0]!));
        }
        const stored = await db.query("SELECT * FROM assignment_runs WHERE assignment=$1", [task.id]);
        assert.doesNotMatch(
          JSON.stringify(stored.rows),
          /private purpose|example.org|The constant is 60|rank fusion constant/,
        );
      },
    );

    await t.test(
      "two simultaneous requests share one lookup and one revision at the step ceiling",
      async () => {
        proposed = [...missing, { ...incomplete, question: "What is the fusion constant?" }];
        policy = { ...policyWithHelp, maxSteps: 4, maxModelCalls: 15 };
        const before = calls(),
          queries = embeds,
          count = requests.length;
        const report = await brain().orchestrate(memory(), await start());
        assert.equal(report.status, "verified");
        assert.equal(calls() - before, 15);
        assert.equal(requests.length - count, 2);
        assert.equal(embeds - queries, 2);
        assert.equal(report.planRevision, 2);
        assert.deepEqual(
          report.steps.slice(2).map((s) => [s.help, s.dependencies]),
          [
            ["added", [1, 2]],
            ["reused", [1, 2]],
          ],
        );
      },
    );

    await t.test(
      "an existing independent answer moves before the reviewer without a new lookup or a swapped claim",
      async () => {
        proposed = [...missing, search(first)];
        policy = { ...policyWithHelp, maxSteps: 3, maxModelCalls: 11 };
        models.requestHelp = async (...args) => {
          requests.push(args);
          return { ...suggestion, question: "  " + first.toUpperCase() + "  " };
        };
        const before = calls(),
          queries = embeds;
        const report = await brain().orchestrate(memory(), await start());
        assert.equal(report.status, "verified");
        assert.equal(embeds - queries, 2);
        assert.equal(calls() - before, 11);
        assert.equal(report.steps[2]?.help, "reused");
        assert.deepEqual(
          report.steps.map((s) => [s.question, s.claims?.[0]?.citation.title]),
          [
            [second, "review"],
            [first, "rank"],
            [follow, "rank"],
          ],
        );
      },
    );

    await t.test(
      "a helper interrupted in generation resumes after restart without another request or a new worker",
      async () => {
        const task = await start();
        const before = calls(),
          count = requests.length;
        generateHook = async (q) => {
          if (q === first) throw new Error("interrupted");
        };
        const initial = await brain().orchestrate(memory(), task);
        assert.deepEqual(
          initial.steps.map((s) => s.status),
          ["verified", "interrupted", "waiting"],
        );
        assert.equal(initial.calls, 8);
        generateHook = async () => {};
        await db.close();
        db = open();
        const resumed = await brain().orchestrate(memory(), task);
        assert.equal(resumed.status, "verified");
        assert.equal(resumed.planRevision, 2);
        assert.deepEqual(
          resumed.steps.map((s) => s.specialist?.id),
          initial.steps.map((s) => s.specialist?.id),
        );
        assert.equal(resumed.steps[1]?.specialist?.calls, 5);
        assert.equal(calls() - before, 13);
        assert.equal(requests.length - count, 1);
        await brain().orchestrate(memory(), task);
        assert.equal(calls() - before, 13);
      },
    );

    await t.test(
      "disabled help, missing providers and exhausted limits cannot spend on a proposal",
      async () => {
        const count = requests.length;
        for (const overrides of [
          { allowSpecialistHelp: false },
          { maxReplans: 0 },
          { maxSteps: 2 },
          { maxModelCalls: 10 },
          { maxCallsPerSpecialist: 2 },
        ]) {
          policy = { ...policyWithHelp, ...overrides };
          const report = await brain().orchestrate(memory(), await start());
          assert.equal(report.planRevision, 1);
          assert.equal(report.steps.length, 2);
          assert.ok(report.calls <= 5);
          if ("maxReplans" in overrides || "maxSteps" in overrides || "maxModelCalls" in overrides)
            assert.equal(report.steps[1]?.help, "limit");
        }
        policy = policyWithHelp;
        delete models.requestHelp;
        const unchanged = await brain().orchestrate(memory(), await start());
        assert.equal(unchanged.steps[1]?.help, undefined);
        assert.equal(requests.length, count);
      },
    );

    await t.test("invalid, repeated and disallowed requests leave independent evidence intact", async () => {
      rejected = "restricted request";
      for (const value of [
        { tool: "send", question: first },
        { tool: "procedure", question: first },
        { tool: "review", question: follow },
        { ...suggestion, dependencies: [2] },
        { ...suggestion, actor: "peer" },
        { ...suggestion, question: second },
        { ...suggestion, question: rejected },
        { ...suggestion, question: "\u202e" },
        null,
      ]) {
        models.requestHelp = async (...args) => {
          requests.push(args);
          return value;
        };
        const task = await start();
        const result = await brain().orchestrate(memory(), task);
        assert.equal(result.planRevision, 1);
        assert.equal(result.calls, 6);
        assert.deepEqual(
          result.steps.map((s) => s.status),
          ["verified", "insufficient_evidence"],
        );
        assert.equal(result.steps[1]?.help, "declined");
        const stored = await db.query("SELECT steps FROM assignment_runs WHERE assignment=$1", [task.id]);
        assert.doesNotMatch(JSON.stringify(stored.rows), /restricted request|peer|send/);
      }
    });

    await t.test("unsupported claims do not invite another specialist", async () => {
      const count = requests.length;
      proposed = [search(first), incomplete];
      let checked = 0;
      models.verify = async () => [++checked === 1];
      const report = await brain().orchestrate(memory(), await start());
      assert.equal(report.steps[1]?.status, "insufficient_evidence");
      assert.equal(report.steps[1]?.help, undefined);
      assert.equal(requests.length, count);
    });

    await t.test("a different lookup returning the same page cannot trigger recursive help", async () => {
      models.requestHelp = async (...args) => {
        requests.push(args);
        return { tool: "search", question: "How is QA-10 checked?" };
      };
      policy = { ...policyWithHelp, maxReplans: 4 };
      const task = await start(),
        count = requests.length;
      const result = await brain().orchestrate(memory(), task);
      assert.equal(result.steps[2]?.status, "insufficient_evidence");
      assert.equal(result.steps[2]?.specialist?.calls, 1);
      assert.equal(result.calls, 9);
      assert.equal(result.planRevision, 2);
      await brain().orchestrate(memory(), task);
      assert.equal(requests.length - count, 1);
    });

    await t.test(
      "a lost proposal consumes its reservation once and never leaks provider details",
      async () => {
        const task = await start(),
          count = requests.length;
        models.requestHelp = async (...args) => {
          requests.push(args);
          throw new Error("private failure");
        };
        const held = await brain().orchestrate(memory(), task);
        assert.equal(held.calls, 6);
        assert.equal(held.steps[1]?.help, "declined");
        assert.doesNotMatch(JSON.stringify(held), /private failure/);
        const replay = await brain().orchestrate(memory(), task);
        assert.equal(replay.planRevision, 1);
        assert.equal(requests.length - count, 1);
      },
    );

    await t.test(
      "a shared Arabic review requests a missing reference without exposing private material",
      async () => {
        const task = await start();
        const personal = group(actor, true);
        const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
        const added = await group().change(joined, "arabic", { kind: "add", text: second });
        const item = (await group().summary(task.id)).work[0]!.id;
        proposed = [search(first), { ...incomplete, question: second }];
        models.requestHelp = async (...args) => {
          requests.push(args);
          return { tool: "search", question: second };
        };
        const before = calls();
        const result = await group().orchestrate(added, item);
        assert.equal(result.status, "verified");
        assert.equal(calls() - before, 10);
        assert.deepEqual(requests.at(-1), [
          { objective: second, constraints: [] },
          second,
          [first],
          ["search"],
        ]);
        assert.equal(result.steps[2]?.claims?.[0]?.statement, "تتم مراجعة كل ادعاء وفق مصدره.");
        assert.equal(result.steps[2]?.claims?.[0]?.citation.title, "review");
        assert.doesNotMatch(JSON.stringify(result), /private purpose|hidden/);
      },
    );

    await t.test("a roster change while requesting help stops the shared run before delegation", async () => {
      const task = await start();
      const personal = group(actor, true);
      const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
      const added = await group().change(joined, "coordinate", { kind: "add", text: "Check the constant" });
      const item = (await group().summary(task.id)).work[0]!.id;
      const queries = embeds,
        count = requests.length;
      models.requestHelp = async (...args) => {
        requests.push(args);
        roster = [actor, "other"];
        return suggestion;
      };
      await assert.rejects(group().orchestrate(added, item));
      assert.equal(requests.length - count, 1);
      assert.equal(embeds - queries, 1);
      assert.doesNotMatch(
        JSON.stringify(requests.at(-1)),
        /private|owner|peer|example.org|rank fusion constant/,
      );
    });
  });

  await t.test("objective completion verification", async (t) => {
    const enabled: OrchestrationLimits = {
      ...limits,
      revision: "check-objective",
      objectiveVerification: "research",
    };
    const rank = { source: 1, quote: "rank fusion constant of 60" };
    const qa = { source: 2, quote: "checks each claim" };
    const supported = (requirement: number, ...evidence: (typeof rank)[]) => ({
      requirement,
      verdict: "supported",
      gap: "",
      evidence,
    });
    const unresolved = (requirement: number, gap: string, verdict = "missing") => ({
      requirement,
      verdict,
      gap,
      evidence: [],
    });
    const taskFor = (objective: string, constraints: string[] = [], completionCheck = "Cite the constant") =>
      memory().start("objective-" + number++, { ...brief, objective, constraints, completionCheck }, null);
    const verify = (response: unknown) => {
      models.verifyObjective = async (...args) => {
        reviews.push(args);
        return response;
      };
    };
    const optimistic = { checks: [supported(1, rank), supported(2, rank)] };
    t.beforeEach(() => {
      policy = enabled;
      proposed = [search(first)];
      verify(optimistic);
    });
    t.afterEach(() => {
      policy = limits;
      delete models.verifyObjective;
      revoked = rejected = "";
      roster = [actor, "peer"];
    });

    await t.test(
      "a bilingual goal, constraint and completion check are independently cited and survive restart",
      async () => {
        proposed = parallel;
        const task = await taskFor(first, ["تحقق من QA-١٠"], "Cite both source pages");
        verify({ checks: [supported(1, rank), supported(2, qa), supported(3, rank, qa)] });
        const before = calls();
        const report = await brain().orchestrate(memory(), task);
        assert.equal(report.status, "verified");
        assert.equal(report.calls, 10);
        assert.equal(calls() - before, 10);
        assert.deepEqual(reviews.at(-1), [
          [
            { kind: "objective", text: first },
            { kind: "constraint", text: "تحقق من QA-١٠" },
            { kind: "completion_check", text: "Cite both source pages" },
          ],
          [
            { text: docs.rank, partial: false },
            { text: docs.review, partial: false },
          ],
        ]);
        assert.doesNotMatch(
          JSON.stringify(reviews.at(-1)),
          /private purpose|example.org|The constant is 60|Private text|owner|specialist/,
        );
        const coverage = report.completion;
        assert.ok(coverage?.status === "verified");
        assert.deepEqual(coverage.checks[2]!.evidence, [
          { step: 1, citation: 1, quote: rank.quote },
          { step: 2, citation: 1, quote: qa.quote },
        ]);
        const row = await db.query("SELECT objective_check FROM assignment_runs WHERE assignment=$1", [
          task.id,
        ]);
        assert.doesNotMatch(
          JSON.stringify(row.rows),
          /private purpose|example.org|Cite both|RRF-60|QA-10|rank fusion|تحقق/,
        );
        await db.close();
        db = open();
        const replay = await brain().orchestrate(memory(), task);
        assert.deepEqual(replay.completion, coverage);
        assert.equal(replay.calls, 10);
        assert.equal(calls() - before, 10);
        assert.match(
          JSON.stringify(collaborationCards("ar", new Map()).evidence(replay)),
          /تم التحقق من هدف البحث/,
        );
        revoked = "rank/" + actor;
        const lost = await brain().orchestrate(memory(), task);
        assert.deepEqual(lost.completion, { status: "blocked", reason: "steps" });
        assert.doesNotMatch(JSON.stringify(lost), /rank fusion constant|example.org\/rank/);
      },
    );

    await t.test("a completely verified plan can omit a record the model says is covered", async () => {
      for (const id of ["QA-10", "QA-١٠", "QA‑۱۰"]) {
        const goal = "Check RRF-60 and " + id;
        const result = await brain().orchestrate(memory(), await taskFor(goal));
        assert.equal(result.status, "verified");
        assert.ok(result.completion?.status === "incomplete");
        assert.equal(result.completion.checks[0]?.gap, goal);
        assert.deepEqual(result.completion.checks[0]?.evidence, []);
        assert.equal(result.completion.checks[1]?.verdict, "supported");
      }
    });

    await t.test("unmet clauses are quoted from the original brief and surfaced on both cards", async () => {
      const task = await taskFor("Check retrieval and review", ["Include the exception"], "Cite both pages");
      verify({
        checks: [unresolved(1, "review"), unresolved(2, "the exception"), unresolved(3, "both pages")],
      });
      const result = await brain().orchestrate(memory(), task);
      assert.ok(result.completion?.status === "incomplete");
      assert.deepEqual(
        result.completion.checks.map((c) => c.gap),
        ["review", "the exception", "both pages"],
      );
      for (const lang of ["en", "ar"] as const) {
        const card = collaborationCards(lang, new Map()).evidence(result);
        const text = JSON.stringify(card);
        assert.match(text, lang === "en" ? /Part of the request is still open/ : /لم يُستوفَ الطلب بالكامل/);
        assert.match(text, /the exception/);
        assert.match(text, /both pages/);
        assert.doesNotMatch(text, /Research objective verified|تم التحقق من هدف البحث/);
      }
    });

    await t.test(
      "a model cannot confirm delivery or override a host requirement for destination evidence",
      async () => {
        const task = await taskFor("Check the constant and save an Outlook draft");
        policy = { ...enabled, objectiveVerification: "destination" };
        const pending = await brain().orchestrate(memory(), task);
        assert.equal(pending.completion?.status, "destination_required");
        assert.match(
          JSON.stringify(collaborationCards("en", new Map()).evidence(pending)),
          /Confirmation from the destination/,
        );
        policy = enabled;
        verify({
          checks: [unresolved(1, "save an Outlook draft", "destination_required"), supported(2, rank)],
        });
        const external = await brain().orchestrate(memory(), await taskFor(task.objective));
        assert.ok(external.completion?.status === "destination_required");
        assert.equal(external.completion.checks[0]?.gap, "save an Outlook draft");
        assert.equal((await db.query("SELECT 1 FROM assignment_drafts")).rows.length, 0);
      },
    );

    await t.test(
      "no hidden spend when disabled, short of budget, missing a verifier or blocked on a step",
      async () => {
        const before = reviews.length;
        policy = limits;
        assert.equal((await brain().orchestrate(memory(), await taskFor(first))).completion, undefined);
        policy = { ...enabled, objectiveVerification: "done" as "research" };
        await assert.rejects(brain().orchestrate(memory(), await taskFor(first)));
        policy = { ...enabled, maxModelCalls: 4 };
        const atLimit = await brain().orchestrate(memory(), await taskFor(first));
        assert.deepEqual(atLimit.completion, { status: "blocked", reason: "budget" });
        assert.equal(atLimit.calls, 4);
        policy = enabled;
        proposed = [search(first), { ...search(second), tool: "unavailable" }];
        const partial = await brain().orchestrate(memory(), await taskFor(first));
        assert.deepEqual(partial.completion, { status: "blocked", reason: "steps" });
        proposed = [search(first)];
        delete models.verifyObjective;
        const absent = await brain().orchestrate(memory(), await taskFor(first));
        assert.deepEqual(absent.completion, { status: "blocked", reason: "unavailable" });
        assert.equal(reviews.length, before);
      },
    );

    await t.test(
      "malformed coverage, invented quotes, extra fields and unsupported gaps fail closed",
      async () => {
        const secondCheck = supported(2, rank);
        for (const raw of [
          null,
          { checks: [] },
          { checks: [supported(1, rank)] },
          { checks: [secondCheck, secondCheck] },
          { checks: [supported(1), secondCheck] },
          { checks: [supported(1, qa), secondCheck] },
          { checks: [supported(1, { ...rank, quote: "private invention" }), secondCheck] },
          { checks: [unresolved(1, "private invention"), secondCheck] },
          { checks: [{ ...supported(1, rank), action: "send" }, secondCheck] },
          { ...optimistic, complete: true },
        ]) {
          verify(raw);
          const result = await brain().orchestrate(memory(), await taskFor(first));
          assert.equal(result.status, "verified");
          assert.deepEqual(result.completion, { status: "blocked", reason: "unavailable" });
          assert.doesNotMatch(JSON.stringify(result), /private invention/);
          assert.equal(result.calls, 5);
        }
      },
    );

    await t.test("an interrupted coverage call stays charged, only the check needs retrying", async () => {
      policy = { ...enabled, maxModelCalls: 6 };
      const task = await taskFor(first);
      const before = calls();
      models.verifyObjective = async (...args) => {
        reviews.push(args);
        throw new Error("private upstream details");
      };
      const unavailable = await brain().orchestrate(memory(), task);
      assert.deepEqual(unavailable.completion, { status: "blocked", reason: "unavailable" });
      assert.equal(unavailable.calls, 5);
      assert.doesNotMatch(JSON.stringify(unavailable), /private upstream/);
      verify(optimistic);
      const recovered = await brain().orchestrate(memory(), task);
      assert.equal(recovered.completion?.status, "verified");
      assert.equal(recovered.calls, 6);
      assert.deepEqual((await brain().orchestrate(memory(), task)).completion, recovered.completion);
      assert.equal(calls() - before, 6);
    });

    await t.test(
      "losing a source during verification removes both the verdict and the old citation",
      async () => {
        models.verifyObjective = async (...args) => {
          reviews.push(args);
          revoked = "rank/" + actor;
          return optimistic;
        };
        const task = await taskFor(first);
        const result = await brain().orchestrate(memory(), task);
        assert.equal(result.steps[0]?.status, "evidence_changed");
        assert.deepEqual(result.completion, { status: "blocked", reason: "steps" });
        assert.doesNotMatch(
          JSON.stringify(result),
          /rank fusion constant|example.org\/rank|The constant is 60/,
        );
        const stored = await db.query("SELECT objective_check FROM assignment_runs WHERE assignment=$1", [
          task.id,
        ]);
        assert.deepEqual(stored.rows, [{ objective_check: null }]);
      },
    );

    await t.test(
      "a correction keeps the evidence and rechecks the new objective on the original allowance",
      async () => {
        policy = { ...enabled, maxReplans: 1, maxModelCalls: 7 };
        const task = await taskFor(first);
        const initial = await brain().orchestrate(memory(), task);
        assert.equal(initial.completion?.status, "verified");
        const next = await memory().change(task, "reassess", {
          kind: "revise",
          brief: {
            ...brief,
            objective: "Check RRF-60 and QA-10",
            constraints: [],
            completionCheck: task.completionCheck,
          },
        });
        const result = await brain().orchestrate(memory(), next);
        assert.equal(result.planRevision, 2);
        assert.equal(result.steps[0]?.reused, true);
        assert.equal(result.completion?.status, "incomplete");
        assert.equal(result.calls, 7);
        assert.equal(reviews.at(-1)?.[0][0]?.text, next.objective);
      },
    );

    await t.test(
      "a group review uses only the shared item and decision, and stops on membership change",
      async () => {
        const task = await taskFor("Private goal");
        const personal = group(actor, true);
        const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
        const added = await group().change(joined, "add", { kind: "add", text: first });
        const item = (await group().summary(task.id)).work[0]!.id;
        const prior = await group().change(added, "decide", {
          kind: "decide",
          item,
          text: "Use the source wording",
        });
        const result = await group().orchestrate(prior, item);
        assert.equal(result.completion?.status, "verified");
        assert.deepEqual(reviews.at(-1)?.[0], [
          { kind: "objective", text: first },
          { kind: "constraint", text: "Use the source wording" },
        ]);
        assert.doesNotMatch(
          JSON.stringify(reviews.at(-1)),
          /Private goal|Cite the constant|private purpose|owner|peer/,
        );
        assert.equal((await group().summary(task.id)).work[0]!.state, "open");
        const edited = await group().change(prior, "correct", {
          kind: "correct",
          item,
          text: "What is the retrieval constant?",
        });
        models.verifyObjective = async (...args) => {
          reviews.push(args);
          roster = [actor, "other"];
          return optimistic;
        };
        const before = reviews.length;
        await assert.rejects(group().orchestrate(edited, item));
        assert.equal(reviews.length - before, 1);
      },
    );
  });

  await t.test("human clarification and escalation", async (t) => {
    const prompt = "أيّ إصدار نعتمد لهذه المهمة؟";
    const ask = { tool: "clarify", question: prompt, dependencies: [] };
    const answer = (request: string, text = "Use the published version") => ({
      action: "answer",
      request,
      answer: text,
    });
    const escalate = (request: string) => ({ action: "escalate", request });
    const enabled = { ...limits, maxReplans: 2, revision: "decisions", humanInput: { responder: actor } };
    const shared = { ...enabled, humanInput: { responder: "peer", escalateTo: actor } };
    async function join() {
      const task = await start();
      const personal = group(actor, true);
      return personal.confirm((await personal.preview(task, "group", roster)).token);
    }
    t.beforeEach(() => {
      policy = enabled;
      proposed = [ask, search(first), { ...review, dependencies: [1, 2] }];
    });
    t.afterEach(() => {
      policy = limits;
      delete models.verifyObjective;
      delete models.compare;
      role = rejected = revoked = "";
      roster = [actor, "peer"];
      screenHook = async () => {};
    });

    await t.test(
      "the planner can flag one decision only when allowed and cannot name a recipient",
      async () => {
        const model = groundedAnswers(async (prompt, input, _, schema) => {
          assert.match(prompt, /one clarify/);
          assert.match(JSON.stringify(schema), /"clarify"/);
          assert.doesNotMatch(JSON.stringify(input), /responder|escalateTo/);
          return { steps: [ask] };
        });
        const raw = await model.plan(brief, ["search"], 2, undefined, true);
        assert.deepEqual(validatedPlan(raw, 2, undefined, true), [ask]);
        assert.throws(() => validatedPlan(raw, 2));
        for (const plan of [
          [ask, { ...ask, question: "Another choice?" }],
          [{ ...ask, responder: "peer" }],
          [search(first), { ...ask, dependencies: [1] }],
        ]) {
          assert.throws(() => validatedPlan(plan, 2, undefined, true));
        }
        const before = calls();
        for (const routing of [
          { responder: "peer" },
          { responder: actor, escalateTo: "outside" },
          { responder: actor, escalateTo: actor },
          { responder: " " },
        ]) {
          policy = { ...enabled, humanInput: routing };
          await assert.rejects(brain().orchestrate(memory(), await start()));
        }
        assert.equal(calls(), before);
        policy = limits;
        await assert.rejects(brain().orchestrate(memory(), await start()), /Invalid orchestration plan/);
      },
    );

    await t.test(
      "independent work finishes before a durable wait, then the owner can replan within the original budget",
      async () => {
        const task = await start(),
          before = calls();
        const report = await brain().orchestrate(memory(), task);
        assert.deepEqual(
          report.steps.map((s) => s.status),
          ["needs_input", "verified", "waiting"],
        );
        assert.equal(report.mode, "direct");
        assert.equal(report.status, "partial");
        assert.equal(report.calls, 4);
        assert.equal(report.steps[1]?.citations[0]?.title, "rank");
        const waiting = report.humanInput!;
        assert.equal(waiting.focus, prompt);
        assert.equal(waiting.assignee, actor);
        assert.equal(waiting.backup, undefined);
        assert.equal(waiting.reason, "clarify");
        assert.equal(waiting.planRevision, 1);
        await db.close();
        db = open();
        assert.deepEqual(await brain().pendingInput(memory(), task), waiting);
        assert.deepEqual((await brain().orchestrate(memory(), task)).humanInput, waiting);
        await assert.rejects(brain().pendingInput(memory("peer"), task));
        await assert.rejects(brain().submitInput(memory(), task, "pass", escalate(waiting.id)));
        const data = answer(waiting.id, "اعتمد النسخة المنشورة");
        const saved = await brain().submitInput(memory(), task, "answer", data);
        assert.ok(saved.status === "answered");
        assert.deepEqual(saved.reference, { id: task.id, revision: "2" });
        await assert.rejects(brain().submitInput(memory(), task, "replay", data));
        const next = await memory().resume(task.id);
        assert.equal(next.objective, brief.objective);
        assert.equal(next.completionCheck, brief.completionCheck);
        assert.equal(next.purpose, brief.purpose);
        assert.deepEqual(next.constraints, [...brief.constraints, prompt + "\n" + data.answer]);
        assert.equal(await brain().pendingInput(memory(), next), undefined);
        assert.equal(calls() - before, 4);
        proposed = [search(first)];
        const result = await brain().orchestrate(memory(), saved.reference);
        assert.equal(result.change, "instructions");
        assert.equal(result.planRevision, 2);
        assert.equal(result.calls, 8);
        assert.equal(result.status, "verified");
        assert.equal(result.humanInput, undefined);
        assert.deepEqual(plans.at(-1), {
          objective: brief.objective,
          constraints: next.constraints,
          completionCheck: brief.completionCheck,
        });
        assert.doesNotMatch(JSON.stringify(generations.at(-1)), /المنشورة/);
      },
    );

    await t.test(
      "bad payloads, screened text, changed permissions and revoked citations cannot advance the revision",
      async () => {
        const task = await start();
        const id = (await brain().orchestrate(memory(), task)).humanInput!.id;
        const before = calls();
        const submit = (data: unknown) => brain().submitInput(memory(), task, "answer", data);
        for (const data of [
          null,
          answer("another"),
          answer(id, " "),
          answer(id, "\u202e"),
          answer(id, "x".repeat(2001)),
          answer(id, "a\0b"),
          { ...answer(id), actor: "owner" },
          { ...escalate(id), to: "peer" },
          { ...answer(id), action: "approveDraft" },
        ])
          await assert.rejects(submit(data));
        rejected = "disallowed";
        await assert.rejects(submit(answer(id, "dis\u202eallowed")));
        rejected = "";
        role = "change";
        await assert.rejects(submit(answer(id)));
        role = "";
        policy = { ...enabled, maxSteps: 4 };
        await assert.rejects(submit(answer(id)));
        policy = enabled;
        revoked = "rank/owner";
        await assert.rejects(brain().pendingInput(memory(), task));
        await assert.rejects(submit(answer(id)));
        assert.equal(calls(), before);
        assert.equal((await memory().resume(task.id)).revision, task.revision);
        revoked = "";
        const change = await memory().change(task, "revise", {
          kind: "revise",
          brief: { ...brief, objective: first },
        });
        await assert.rejects(submit(answer(id)));
        assert.equal(await brain().pendingInput(memory(), change), undefined);
      },
    );

    await t.test(
      "only the designated participant can hand off once, stale cards cannot decide and the shared item stays open",
      async () => {
        policy = shared;
        const joined = await join();
        const added = await group().change(joined, "new", { kind: "add", text: first });
        const item = (await group().summary(joined.id)).work[0]!.id;
        const ref = await group().change(added, "prior", {
          kind: "decide",
          text: "Keep both languages",
          item,
        });
        const waiting = (await group().orchestrate(ref, item)).humanInput!;
        const before = calls();
        assert.equal(waiting.assignee, "peer");
        assert.equal(waiting.backup, actor);
        const peer = group("peer");
        assert.deepEqual(await peer.pendingInput(ref, item), waiting);
        await assert.rejects(group().submitInput(ref, "wrong", answer(waiting.id), item));
        await assert.rejects(
          peer.submitInput(ref, "spoof", { ...escalate(waiting.id), to: "outside" }, item),
        );
        await assert.rejects(peer.submitInput(ref, "wrong", answer(waiting.id)));
        roster = [actor, "stranger"];
        await assert.rejects(peer.pendingInput(ref, item));
        await assert.rejects(peer.submitInput(ref, "pass", escalate(waiting.id), item));
        roster = [actor, "peer"];
        const result = await peer.submitInput(ref, "pass", escalate(waiting.id), item);
        assert.ok(result.status === "escalated");
        const next = result.humanInput;
        assert.notEqual(next.id, waiting.id);
        assert.equal(next.assignee, actor);
        assert.equal(next.escalated, true);
        assert.equal(next.backup, undefined);
        assert.deepEqual(await group().pendingInput(ref, item), next);
        assert.deepEqual((await group().orchestrate(ref, item)).humanInput, next);
        await assert.rejects(peer.submitInput(ref, "stale", answer(waiting.id), item));
        await assert.rejects(group().submitInput(ref, "stale", answer(waiting.id), item));
        await assert.rejects(group().submitInput(ref, "again", escalate(next.id), item));
        role = "decide";
        await assert.rejects(group().submitInput(ref, "denied", answer(next.id), item));
        role = "";
        const command = answer(next.id);
        const saved = await group().submitInput(ref, "ok", command, item);
        assert.ok(saved.status === "answered");
        assert.equal(Number(saved.reference.version), Number(ref.version) + 1);
        const updated = await group().summary(joined.id);
        assert.equal(updated.work[0]!.state, "open");
        assert.equal(updated.work[0]!.decision, "Keep both languages\n" + prompt + "\n" + command.answer);
        assert.equal((await memory().resume(joined.id)).revision, joined.revision);
        assert.equal(before, calls());
        assert.doesNotMatch(JSON.stringify(updated), /private purpose/);
      },
    );

    await t.test(
      "a reply from a colleague cannot reset the original caller's budget or turn an instruction into evidence",
      async () => {
        policy = shared;
        const ref = await join();
        const prior = await group().orchestrate(ref);
        const reply = await group("peer").submitInput(ref, "answered", answer(prior.humanInput!.id));
        assert.ok(reply.status === "answered");
        const before = calls();
        proposed = [search(first)];
        await assert.rejects(group("peer").orchestrate(reply.reference));
        assert.equal(calls(), before);
        const resumed = await group().orchestrate(reply.reference);
        assert.equal(resumed.calls, prior.calls + 1);
        assert.equal(calls(), before + 1);
        assert.equal(resumed.steps[0]?.reused, true);
        assert.equal(resumed.steps[0]?.citations[0]?.title, "rank");
        assert.equal(resumed.planRevision, 2);
        assert.equal(resumed.change, "instructions");
        assert.doesNotMatch(JSON.stringify(generations.at(-1)), /published version/);
        const row = await db.query(
          "SELECT human_input FROM assignment_runs WHERE assignment=$1 AND group_version=$2",
          [ref.id, ref.version],
        );
        assert.match(JSON.stringify(row.rows), /answeredAt/);
        assert.doesNotMatch(JSON.stringify(row.rows), /published version|focus/);
      },
    );

    await t.test(
      "a competing answer and handoff have one winner, including a shared objective without items",
      async () => {
        policy = shared;
        const ref = await join();
        const input = (await group().orchestrate(ref)).humanInput!;
        const attempts = await Promise.allSettled([
          group("peer").submitInput(ref, "pass", escalate(input.id)),
          group("peer").submitInput(ref, "respond", answer(input.id)),
        ]);
        const won = attempts.filter((a) => a.status === "fulfilled");
        assert.equal(won.length, 1);
        if (won[0]!.value.status === "escalated") {
          const pending = await group().pendingInput(ref);
          await group().submitInput(ref, "backup", answer(pending!.id));
        }
        const latest = await group().summary(ref.id);
        assert.equal(Number(latest.version), Number(ref.version) + 1);
        assert.equal(latest.objective, brief.objective + "\n" + prompt + "\nUse the published version");
      },
    );

    await t.test(
      "two simultaneous private replies cannot create two revisions or overwrite the winner",
      async () => {
        const ref = await start();
        const input = (await brain().orchestrate(memory(), ref)).humanInput!;
        const results = await Promise.allSettled(
          ["first", "second"].map((a) => brain().submitInput(memory(), ref, a, answer(input.id, a))),
        );
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
        const saved = await memory().resume(ref.id);
        assert.equal(saved.revision, "2");
        assert.equal(
          saved.constraints.at(-1),
          prompt + "\n" + (results[0]!.status === "fulfilled" ? "first" : "second"),
        );
      },
    );

    await t.test(
      "a verified plan with a missing clause asks only for the gap. Provider failure and delivery never ask",
      async () => {
        proposed = [search(first)];
        policy = { ...enabled, objectiveVerification: "research" };
        const task = await start();
        const supported = (requirement: number) => ({
          requirement,
          verdict: "supported",
          gap: "",
          evidence: [{ source: 1, quote: "rank fusion constant of 60" }],
        });
        const response = (verdict: string) => ({
          checks: [
            supported(1),
            supported(2),
            { requirement: 3, verdict, gap: "both source pages", evidence: [] },
          ],
        });
        models.verifyObjective = async (...args) => {
          reviews.push(args);
          return response("missing");
        };
        const result = await brain().orchestrate(memory(), task);
        assert.equal(result.completion?.status, "incomplete");
        assert.equal(result.humanInput?.focus, "both source pages");
        assert.equal(result.humanInput?.reason, "missing");
        const before = calls();
        assert.deepEqual((await brain().orchestrate(memory(), task)).humanInput, result.humanInput);
        assert.equal(calls(), before);
        models.verifyObjective = async () => response("destination_required");
        const destination = await brain().orchestrate(memory(), await start());
        assert.equal(destination.completion?.status, "destination_required");
        assert.equal(destination.humanInput, undefined);
        models.verifyObjective = async () => {
          throw new Error("transport");
        };
        const failure = await brain().orchestrate(memory(), await start());
        assert.equal(failure.completion?.status, "blocked");
        assert.equal(failure.humanInput, undefined);
      },
    );

    await t.test(
      "conflicting citations are rechecked on every read and cannot be disclosed after revocation",
      async () => {
        proposed = [search("Which source applies?")];
        models.compare = async (_, __, pairs) => pairs.map(() => "conflict");
        const reader = companyBrain({
          db,
          library,
          models,
          conflictResolution: {},
          authorize: async () => true,
          allowText: async () => true,
          orchestration: async () => policy,
        });
        const task = await start();
        const result = await reader.orchestrate(memory(), task);
        assert.equal(result.steps[0]?.status, "conflict");
        const pending = result.humanInput!;
        assert.equal(pending.reason, "conflict");
        assert.ok(pending.citations!.length >= 2);
        assert.doesNotMatch(JSON.stringify(pending), /constant of 60|Private text/);
        assert.deepEqual(await reader.pendingInput(memory(), task), pending);
        const rows = await db.query("SELECT steps,human_input FROM assignment_runs WHERE assignment=$1", [
          task.id,
        ]);
        assert.doesNotMatch(JSON.stringify(rows.rows), /example.org|Private text|constant of 60/);
        revoked = "rank/owner";
        await assert.rejects(reader.pendingInput(memory(), task));
        await assert.rejects(reader.submitInput(memory(), task, "answer", answer(pending.id)));
      },
    );

    await t.test("a genuine evidence gap is different from a failed verification", async () => {
      const generate = models.generate,
        verify = models.verify;
      try {
        proposed = [search(first)];
        models.generate = async (_q, _p, missing) => {
          missing?.();
          return [];
        };
        const gap = await brain().orchestrate(memory(), await start());
        assert.equal(gap.humanInput?.reason, "missing");
        assert.equal(gap.humanInput?.focus, first);
        models.generate = generate;
        models.verify = async () => [false];
        const failure = await brain().orchestrate(memory(), await start());
        assert.equal(failure.steps[0]?.status, "insufficient_evidence");
        assert.equal(failure.humanInput, undefined);
      } finally {
        models.generate = generate;
        models.verify = verify;
      }
    });

    await t.test(
      "a capability gap allows a direction only. The last allowed call cannot start a reply loop",
      async () => {
        proposed = [{ tool: "unavailable", question: "Send the draft", dependencies: [] }];
        const blocked = await brain().orchestrate(memory(), await start());
        assert.equal(blocked.humanInput?.reason, "capability");
        assert.equal(blocked.status, "blocked");
        policy = { ...enabled, maxModelCalls: 1 };
        const limit = await brain().orchestrate(memory(), await start());
        assert.equal(limit.limit, "budget");
        assert.equal(limit.humanInput, undefined);
      },
    );

    await t.test("English and Arabic decision cards submit only the question token and action", async () => {
      policy = shared;
      const report = await group().orchestrate(await join());
      const request = report.humanInput!;
      for (const locale of ["ar", "en"] as const) {
        const cards = collaborationCards(
          locale,
          new Map([
            ["peer", "Participant"],
            [actor, "Team coordinator"],
          ]),
        );
        const card = cards.clarification(request).content;
        assert.equal(card.rtl, locale === "ar");
        assert.deepEqual(
          card.actions.map((a) => a.data),
          [{ action: "answer", request: request.id }, escalate(request.id)],
        );
        assert.match(JSON.stringify(card), /associatedInputs":"none/);
        assert.match(JSON.stringify(card), /isRequired":true/);
        assert.doesNotMatch(JSON.stringify(card), /owner|peer|private purpose|rank fusion/);
        assert.doesNotMatch(JSON.stringify(cards.evidence(report)), /Action.Submit/);
        assert.match(JSON.stringify(card), /Team coordinator/);
        assert.equal(cards.clarification({ ...request, backup: undefined }).content.actions.length, 1);
      }
    });
  });

  const adaptive = { ...limits, revision: "adaptive", maxReplans: 2 };
  await t.test("reordering work preserves the allowance of an unchanged specialist", async () => {
    policy = { ...adaptive, maxCallsPerSpecialist: 3 };
    proposed = parallel;
    const task = await start();
    generateHook = async (q) => {
      if (q === first) throw new Error("interruption");
    };
    const initial = await brain().orchestrate(memory(), task);
    generateHook = async () => {};
    const next = await memory().change(task, "update", {
      kind: "revise",
      brief: { ...brief, objective: "Review first, then check retrieval" },
    });
    proposed = [search(second), search(first), review];
    const result = await brain().orchestrate(memory(), next);
    assert.equal(result.planRevision, 2);
    assert.equal(result.steps[0]!.reused, true);
    assert.equal(result.steps[1]!.specialist!.id, initial.steps[0]!.specialist!.id);
    assert.equal(result.steps[1]!.specialist!.calls, 3);
    assert.deepEqual(
      result.steps.map((s) => s.status),
      ["verified", "budget", "waiting"],
    );
    assert.equal(result.calls, 8);
    policy = limits;
  });

  await t.test(
    "a private correction during work replans automatically and retains only identical branches",
    async () => {
      policy = adaptive;
      proposed = parallel;
      const task = await start();
      const before = calls();
      const corrected = "Review QA-10 again";
      const newSearch = "Which QA-10 check applies?";
      generateHook = async (q) => {
        if (q !== follow) return;
        generateHook = async () => {};
        proposed = [search(newSearch), search(first), review];
        await memory().change(task, "correct", { kind: "revise", brief: { ...brief, objective: corrected } });
      };
      const report = await brain().orchestrate(memory(), task);
      assert.equal(report.status, "verified");
      assert.equal(report.reference.revision, "2");
      assert.equal(report.planRevision, 2);
      assert.deepEqual(changes.at(-1), { reason: "instructions" });
      assert.deepEqual(plans.at(-1), {
        objective: corrected,
        constraints: brief.constraints,
        completionCheck: brief.completionCheck,
      });
      assert.deepEqual(
        report.steps.map((s) => s.reused === true),
        [false, true, false],
      );
      assert.equal(report.calls, 14);
      assert.equal(calls() - before, 14);
      assert.match(JSON.stringify(collaborationCards("en", new Map()).evidence(report)), /Plan 2/);
      await assert.rejects(brain().orchestrate(memory(), task));
      await db.close();
      db = open();
      const replay = await brain().orchestrate(memory(), await memory().resume(task.id));
      assert.equal(replay.planRevision, 2);
      assert.equal(calls() - before, 14);
      assert.equal(replay.steps[1]?.citations[0]?.title, "rank");
    },
  );

  await t.test(
    "a replacement PDF changes only its search and downstream reviews, including after restart",
    async () => {
      policy = adaptive;
      proposed = parallel;
      const task = await start();
      const firstRun = await brain().orchestrate(memory(), task);
      const startAt = generations.length;
      rankVersion = "2";
      docs.rank = "RRF-60 now specifies a constant of 60.";
      await brain().syncPage();
      assert.equal(await brain().indexNext(), "indexed");
      await db.close();
      db = open();
      const report = await brain().orchestrate(memory(), task);
      assert.equal(report.planRevision, 2);
      assert.equal(report.status, "verified");
      assert.equal(report.calls, 15);
      assert.deepEqual(
        generations.slice(startAt).map((g) => g.q),
        [first, follow],
      );
      assert.notEqual(report.steps[0]!.citations[0]!.version, firstRun.steps[0]!.citations[0]!.version);
      assert.notEqual(report.steps[0]!.specialist!.id, firstRun.steps[0]!.specialist!.id);
      assert.deepEqual(report.steps[1]!.specialist, firstRun.steps[1]!.specialist);
      assert.notEqual(report.steps[2]!.specialist!.id, firstRun.steps[2]!.specialist!.id);
      assert.equal(report.steps[1]?.reused, true);
      assert.deepEqual(changes.at(-1), {
        reason: "evidence",
        steps: parallel.map((step, i) => ({ ...step, affected: i !== 1 })),
      });
      assert.doesNotMatch(JSON.stringify(report), /rank fusion constant/);
      assert.match(JSON.stringify(collaborationCards("ar", new Map()).evidence(report)), /الخطة 2/);
      const replay = await brain().orchestrate(memory(), task);
      assert.equal(replay.calls, 15);
      assert.equal(replay.planRevision, 2);
    },
  );

  await t.test(
    "a colleague correction redirects an active group run without sharing the superseded brief",
    async () => {
      policy = adaptive;
      proposed = [search(first)];
      const task = await start(),
        personal = group(actor, true);
      const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
      const added = await group().change(joined, "add", { kind: "add", text: first });
      const item = (await group().summary(task.id)).work[0]!.id;
      const initialChecks = checks;
      generateHook = async () => {
        generateHook = async () => {};
        proposed = [search(second)];
        await group("peer").change(added, "edited", { kind: "correct", item, text: second });
      };
      const report = await group().orchestrate(added, item);
      assert.equal(report.status, "verified");
      assert.equal(report.planRevision, 2);
      assert.equal(report.reference.version, "3");
      assert.equal(checks - initialChecks, 1);
      assert.equal(report.calls, 7);
      assert.deepEqual(plans.at(-1), { objective: second, constraints: [] });
      assert.deepEqual(changes.at(-1), { reason: "instructions" });
      assert.doesNotMatch(JSON.stringify(report), /private purpose|RRF-60/);
      const unrelated = await group().change(await group().summary(task.id), "independent", {
        kind: "add",
        text: "Independent work",
      });
      const continued = await group().orchestrate(unrelated, item);
      assert.equal(continued.calls, 7);
      assert.equal(continued.planRevision, 2);
      assert.equal(continued.steps[0]?.reused, true);
      assert.equal((await group().summary(task.id)).progress.done, 0);
    },
  );

  await t.test(
    "replanning can add a search and change a review without dropping a failed question",
    async () => {
      policy = adaptive;
      const checkQA = { ...review, question: "What does QA-10 check?" };
      proposed = [search(first), search(second), checkQA];
      const task = await start();
      const original = await brain().orchestrate(memory(), task);
      revoked = "rank/owner";
      const after = generations.length;
      proposed = [search(second)];
      await assert.rejects(brain().orchestrate(memory(), task), /Invalid orchestration plan/);
      assert.equal(generations.length, after);
      assert.doesNotMatch(
        JSON.stringify(changes.at(-1)),
        /https|constant of 60|purpose|preferred|proof|citation|claims/,
      );
      const extra = search("Which sources does QA-10 check?");
      proposed = [search(second), extra, search(first), { ...checkQA, dependencies: [1, 2] }];
      const result = await brain().orchestrate(memory(), task);
      assert.equal(result.status, "partial");
      assert.equal(result.planRevision, 2);
      assert.deepEqual(
        result.steps.map((s) => s.status),
        ["verified", "verified", "insufficient_evidence", "verified"],
      );
      assert.equal(result.steps[0]?.reused, true);
      assert.equal(result.calls, original.calls + 2 + 3 + 1 + 2);
      assert.doesNotMatch(JSON.stringify(result), /example.org\/rank|constant of 60/);
      assert.ok(generations.slice(after).every((g) => g.pages.every((p) => !p.includes("RRF-60"))));
      revoked = "";
    },
  );

  await t.test("a withdrawn group PDF cannot spend the specialist's verification allowance", async () => {
    policy = adaptive;
    proposed = [search(first)];
    const task = await start(), personal = group(actor, true);
    const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
    const added = await group().change(joined, "add", { kind: "add", text: first });
    const item = (await group().summary(task.id)).work[0]!.id;
    const before = calls(), initialChecks = checks, generated = generations.length;
    generateHook = async () => { revoked = "rank/peer"; };
    try {
      const report = await group().orchestrate(added, item);
      assert.equal(generations.length - generated, 1);
      assert.equal(checks, initialChecks);
      assert.equal(report.calls, calls() - before);
      assert.doesNotMatch(JSON.stringify(report), /example.org\/rank|constant of 60/);
    } finally {
      revoked = "";
      generateHook = async () => {};
    }
  });

  await t.test(
    "a revision during generation stops the old verification and rechecks the new PDF",
    async () => {
      policy = adaptive;
      proposed = [search(first)];
      const task = await start();
      const checked = checks;
      generateHook = async () => {
        generateHook = async () => {};
        rankVersion = "3";
        docs.rank = "RRF-60 specifies 60 in the revised text.";
        await brain().syncPage();
        assert.equal(await brain().indexNext(), "indexed");
      };
      const report = await brain().orchestrate(memory(), task);
      assert.equal(report.planRevision, 2);
      assert.equal(report.calls, 7);
      assert.equal(checks - checked, 1);
      assert.equal(report.steps[0]?.citations[0]?.quote, docs.rank);
      assert.equal(report.change, "evidence");
    },
  );

  await t.test(
    "a corrected constraint invalidates matching work and both limits survive restart",
    async () => {
      for (const maxModelCalls of [4, 20]) {
        policy = { ...adaptive, maxReplans: 1, maxModelCalls };
        proposed = [search(first)];
        const task = await start(),
          initial = calls();
        await brain().orchestrate(memory(), task);
        const edit = await memory().change(task, "edit", {
          kind: "revise",
          brief: { ...brief, constraints: ["New constraint"] },
        });
        const changed = await brain().orchestrate(memory(), edit);
        if (maxModelCalls === 4) {
          assert.equal(changed.status, "blocked");
          assert.equal(changed.limit, "budget");
          assert.equal(changed.steps.length, 0);
        } else {
          assert.equal(changed.status, "verified");
          assert.equal(changed.calls, 8);
          assert.equal(changed.steps[0]?.reused, undefined);
        }
        const again = await memory().change(edit, "again", { kind: "revise", brief });
        await db.close();
        db = open();
        const result = await brain().orchestrate(memory(), again);
        assert.equal(result.status, "blocked");
        assert.equal(result.limit, maxModelCalls === 4 ? "budget" : "replans");
        assert.equal(result.calls, maxModelCalls === 4 ? 4 : 8);
        assert.equal(calls() - initial, result.calls);
        assert.doesNotMatch(
          JSON.stringify(collaborationCards("en", new Map()).evidence(result)),
          /0 of 0|RRF-60/,
        );
      }
    },
  );

  await t.test(
    "a paused, handed-off or changed audience cannot continue even after membership returns",
    async () => {
      policy = adaptive;
      proposed = [search(first)];
      for (const operation of ["pause", "handoff", "audience", "dispute"]) {
        const task = await start(),
          personal = group(actor, true);
        const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
        const active = await group().change(joined, "work", { kind: "add", text: first });
        const item = (await group().summary(task.id)).work[0]!.id;
        const before = calls();
        planHook = async () => {
          planHook = async () => {};
          if (operation === "pause") {
            const paused = await group().change(active, "pause", { kind: "pause" });
            await group().change(paused, "resume", { kind: "resume" });
          } else if (operation === "handoff") {
            const handedOff = await group().change(active, "handoff", { kind: "handoff", to: "peer" });
            await group("peer").change(handedOff, "back", { kind: "handoff", to: actor });
          } else if (operation === "dispute") {
            await group("peer").change(active, "hold", {
              kind: "dispute",
              item,
              text: "Conflicting instructions",
            });
          } else {
            await group("peer").change(active, "edited", { kind: "correct", item, text: second });
            roster = [actor, "other"];
          }
        };
        await assert.rejects(group().orchestrate(active, item));
        roster = [actor, "peer"];
        assert.equal(calls() - before, 1);
      }
    },
  );

  await t.test(
    "a changed policy, private pause or revoked permission stops an active correction",
    async () => {
      proposed = [search(first)];
      for (const operation of ["policy", "pause", "access", "purpose"]) {
        policy = adaptive;
        const task = await start(),
          initial = calls();
        planHook = async () => {
          planHook = async () => {};
          if (operation === "pause") {
            const waiting = await memory().change(task, "hold", { kind: "wait", reason: "Approval pending" });
            await memory().change(waiting, "resume", { kind: "continue" });
            return;
          }
          await memory().change(task, "correct", {
            kind: "revise",
            brief: {
              ...brief,
              objective: second,
              purpose: operation === "purpose" ? "New purpose" : brief.purpose,
            },
          });
          if (operation === "policy") policy = { ...adaptive, revision: "new" };
          if (operation === "access") role = "orchestrate";
        };
        await assert.rejects(brain().orchestrate(memory(), task));
        assert.equal(calls() - initial, 1);
        role = "";
      }
    },
  );

  await t.test(
    "exhausted replanning holds a revoked branch across retries and keeps the other citation",
    async () => {
      policy = { ...adaptive, maxReplans: 1 };
      proposed = parallel;
      const task = await start();
      await brain().orchestrate(memory(), task);
      const edit = await memory().change(task, "edit", {
        kind: "revise",
        brief: { ...brief, objective: "Recheck both" },
      });
      const updated = await brain().orchestrate(memory(), edit);
      assert.equal(updated.planRevision, 2);
      assert.equal(updated.calls, 10);
      assert.ok(updated.steps.every((step) => step.reused));
      revoked = "review/owner";
      const initial = calls();
      for (let i = 0; i < 2; i++) {
        const report = await brain().orchestrate(memory(), edit);
        assert.equal(report.limit, "replans");
        assert.equal(report.status, "partial");
        assert.deepEqual(
          report.steps.map((s) => s.status),
          ["verified", "evidence_changed", "waiting"],
        );
        assert.equal(report.steps[0]?.citations[0]?.title, "rank");
        assert.doesNotMatch(JSON.stringify(report), /example.org\/review|each claim against/);
        assert.equal(calls(), initial);
      }
      revoked = "";
    },
  );

  await t.test(
    "an automatic evidence revision leaves an unrelated interruption for explicit retry",
    async () => {
      policy = { ...adaptive, parallelism: 1 };
      proposed = parallel;
      const task = await start();
      const startAt = generations.length;
      generateHook = async (q) => {
        if (q === second) throw Error("Interrupted");
        if (rankVersion === "4") return;
        rankVersion = "4";
        docs.rank = "RRF-60 has a constant of 60 after the update.";
        await brain().syncPage();
        await brain().indexNext();
      };
      const result = await brain().orchestrate(memory(), task);
      generateHook = async () => {};
      assert.deepEqual(
        generations.slice(startAt).map((g) => g.q),
        [first, second, first],
      );
      assert.deepEqual(
        result.steps.map((s) => s.status),
        ["verified", "interrupted", "waiting"],
      );
      assert.equal(result.planRevision, 2);
      const retry = await brain().orchestrate(memory(), task);
      assert.equal(retry.status, "verified");
      assert.equal(retry.planRevision, 2);
      assert.deepEqual(
        generations.slice(startAt + 3).map((g) => g.q),
        [second, follow],
      );
    },
  );
  const privateOrigin = { kind: "personal" as const, actor, conversation: chat.conversation };
  let granted = true;
  const queue = (wrongActor = false) =>
    brain().background({
      authorize: async (target, action) =>
        target.tenant === tenant && target.drive === library.drive && (granted || action === "stop"),
      resolve: async (target) =>
        target.kind === "personal" ? memory(wrongActor ? "peer" : target.actor) : groupOptions(target.actor),
    });
  const edit = async (ref: { id: string; revision: string }, objective: string) =>
    memory().change(ref, "edit-" + ref.revision, { kind: "revise", brief: { ...brief, objective } });
  async function enrolled() {
    proposed = [search(first)];
    const task = await start();
    const report = await brain().orchestrate(memory(), task);
    const id = await queue().watch(privateOrigin, report);
    return { task, report, id };
  }

  await t.test(
    "background enrollment requires fresh authority and a verified plan, and stop is durable",
    async () => {
      proposed = [search(first)];
      policy = limits;
      const task = await start();
      const old = await brain().orchestrate(memory(), task);
      await assert.rejects(queue().watch(privateOrigin, old));
      policy = adaptive;
      const report = await brain().orchestrate(memory(), task);
      const before = calls();
      granted = false;
      await assert.rejects(queue().watch(privateOrigin, report));
      granted = true;
      await assert.rejects(queue(true).watch(privateOrigin, report));
      await assert.rejects(queue().watch({ ...privateOrigin, conversation: "other" }, report));
      await assert.rejects(queue().watch(privateOrigin, { ...report, planRevision: 2 }));
      assert.equal((await queue().next()).status, "idle");
      const id = await queue().watch(privateOrigin, report);
      assert.equal(await queue().watch(privateOrigin, report), id);
      const stored = await db.query("SELECT * FROM assignment_watches");
      assert.equal(stored.rows.length, 1);
      assert.doesNotMatch(JSON.stringify(stored.rows), /RRF-60|rank|https:|constant|private purpose|English/);
      await queue().stop(id);
      await queue().stop(id);
      await edit(task, "After stop");
      await assert.rejects(queue().watch(privateOrigin, report));
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls(), before);
    },
  );

  await t.test(
    "background coalesces corrections after restart and two workers refresh only once",
    async () => {
      policy = adaptive;
      const { task, id } = await enrolled();
      assert.equal((await queue().next()).status, "idle");
      const mid = await edit(task, "Superseded");
      const latest = await edit(mid, "تحقق من آلية المراجعة");
      proposed = [search(second)];
      await db.close();
      db = open();
      const before = calls();
      assert.deepEqual((await Promise.all([queue().next(), queue().next()])).map((x) => x.status).sort(), [
        "idle",
        "refreshed",
      ]);
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls() - before, 4);
      assert.equal((plans.at(-1)! as { objective: string }).objective, latest.objective);
      const replay = await brain().orchestrate(memory(), latest);
      assert.equal(replay.status, "verified");
      assert.equal(replay.planRevision, 2);
      assert.equal(replay.calls, 8);
      assert.equal(replay.steps[0]!.citations[0]!.title, "review");
      assert.equal(calls() - before, 4);
      await queue().stop(id);
    },
  );

  await t.test(
    "background waits for the cited replacement PDF, ignores unrelated files and reopens the new page",
    async () => {
      policy = adaptive;
      const { task, id } = await enrolled();
      const before = calls();
      docs.extra = "An unrelated passage.";
      await brain().syncPage();
      assert.equal(await brain().indexNext(), "indexed");
      assert.equal((await queue().next()).status, "idle");
      rankVersion = "5";
      docs.rank = "RRF-60 uses the constant 60 in the revised passage.";
      await brain().syncPage();
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls(), before);
      assert.equal(await brain().indexNext(), "indexed");
      assert.equal((await queue().next()).status, "refreshed");
      assert.equal((await queue().next()).status, "idle");
      const replay = await brain().orchestrate(memory(), task);
      assert.equal(replay.change, "evidence");
      assert.equal(replay.planRevision, 2);
      assert.match(replay.steps[0]!.citations[0]!.quote, /revised passage/);
      assert.equal(calls() - before, 4);
      await queue().stop(id);
    },
  );
  await t.test(
    "an authorised background correction creates only the newly required specialists",
    async () => {
      policy = adaptive;
      const { task, id } = await enrolled();
      const latest = await edit(task, "Also check the review and reconcile both");
      proposed = parallel;
      const before = calls();
      const active: number[] = [];
      generateHook = async () => {
        const workers = await brain().activeSpecialists(memory(), latest);
        for (const w of workers) if (w.planRevision === 2) active.push(w.step);
      };
      const result = await queue().next();
      generateHook = async () => {};
      await queue().stop(id);
      assert.equal(result.status, "refreshed");
      const replay = await brain().orchestrate(memory(), latest);
      assert.equal(replay.steps[0]!.reused, true);
      assert.deepEqual(active, [2, 3]);
      assert.deepEqual(
        replay.steps.map((s) => s.specialist?.calls),
        [undefined, 3, 2],
      );
      assert.equal(calls() - before, 6);
      assert.deepEqual(await brain().activeSpecialists(memory(), latest), []);
    },
  );

  await t.test(
    "an opted-in background correction coordinates a lookup without a second refresh",
    async (t) => {
      policy = { ...adaptive, allowSpecialistHelp: true };
      models.requestHelp = async (...args) => {
        requests.push(args);
        return { tool: "search", question: second };
      };
      t.after(() => {
        delete models.requestHelp;
        policy = adaptive;
      });
      const { task, id } = await enrolled();
      const latest = await edit(task, "Check the review procedure too");
      proposed = [search(first), { ...review, question: second, dependencies: [1] }];
      const before = calls();
      assert.equal((await queue().next()).status, "refreshed");
      assert.equal((await queue().next()).status, "idle");
      const replay = await brain().orchestrate(memory(), latest);
      assert.equal(replay.planRevision, 3);
      assert.equal(replay.change, "help");
      assert.equal(replay.steps[0]?.reused, true);
      assert.equal(replay.steps[2]?.citations[0]?.title, "review");
      assert.equal(calls() - before, 7);
      await queue().stop(id);
    },
  );

  await t.test(
    "an unattended clarification stops the watch and waits for the original private chat",
    async () => {
      policy = { ...adaptive, humanInput: { responder: actor } };
      const { task } = await enrolled();
      const latest = await edit(task, "Check the revised procedure");
      proposed = [{ tool: "clarify", question: "Which version?", dependencies: [] }, search(first)];
      assert.equal((await queue().next()).status, "stopped");
      const before = calls();
      const waiting = await brain().pendingInput(memory(), latest);
      assert.equal(waiting?.focus, "Which version?");
      assert.equal((await queue().next()).status, "idle");
      const saved = await brain().submitInput(memory(), latest, "reply", {
        action: "answer",
        request: waiting!.id,
        answer: "The published one",
      });
      assert.ok(saved.status === "answered");
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls(), before);
    },
  );

  await t.test("background work cannot advance a saved objective past an omitted record", async (t) => {
    policy = { ...adaptive, objectiveVerification: "research" };
    models.verifyObjective = async (...args) => {
      reviews.push(args);
      return {
        checks: args[0].map((_, i) => ({
          requirement: i + 1,
          verdict: "supported",
          gap: "",
          evidence: [{ source: 1, quote: "RRF-60" }],
        })),
      };
    };
    t.after(() => {
      policy = adaptive;
      delete models.verifyObjective;
    });
    const { task } = await enrolled();
    const latest = await edit(task, "Check RRF-60 and QA-١٠");
    const before = calls();
    assert.equal((await queue().next()).status, "stopped");
    const result = await brain().orchestrate(memory(), latest);
    assert.equal(result.completion?.status, "incomplete");
    assert.equal(calls() - before, 2);
    const forged = { ...result, completion: { status: "verified" } };
    await assert.rejects(queue().watch(privateOrigin, forged));
    assert.equal((await queue().next()).status, "idle");
  });

  async function sharedWatch() {
    proposed = [search(first)];
    const task = await start();
    const owner = group(actor, true);
    const joined = await owner.confirm((await owner.preview(task, "group", roster)).token);
    const active = await group().change(joined, "work", { kind: "add", text: "Check the retrieval formula" });
    const item = (await group().summary(task.id)).work[0]!.id;
    const report = await group().orchestrate(active, item);
    const origin = { kind: "group" as const, actor, conversation: "group", item };
    await assert.rejects(queue().watch({ ...origin, actor: "peer" }, report));
    const id = await queue().watch(origin, report);
    return { task, active, item, id };
  }
  await t.test(
    "background holds a dispute for a decision and never marks work done or shares private notes",
    async () => {
      policy = adaptive;
      const { task, active, item, id } = await sharedWatch();
      const before = calls();
      const hold = await group("peer").change(active, "dispute", {
        kind: "dispute",
        item,
        text: "Check both options",
      });
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls(), before);
      const decided = await group().change(hold, "decision", {
        kind: "decide",
        item,
        text: "راجع آلية المراجعة",
      });
      proposed = [search(second)];
      assert.equal((await queue().next()).status, "refreshed");
      assert.deepEqual(plans.at(-1), {
        objective: "Check the retrieval formula",
        constraints: ["راجع آلية المراجعة"],
      });
      assert.equal(calls() - before, 4);
      const replay = await group().orchestrate(decided, item);
      assert.equal(replay.status, "verified");
      assert.equal(replay.calls, 8);
      const latest = await group().summary(task.id);
      assert.equal(latest.progress.done, 0);
      assert.equal(latest.version, decided.version);
      assert.equal((await memory().resume(task.id)).revision, task.revision);
      await group().change(decided, "unrelated", { kind: "add", text: "Independent work" });
      assert.equal((await queue().next()).status, "refreshed");
      assert.equal(calls() - before, 4);
      await queue().stop(id);
    },
  );

  await t.test("background cannot follow a handoff and return, roster change or revoked reader", async () => {
    policy = adaptive;
    for (const reason of ["handoff", "roster", "reader"]) {
      const { active, item } = await sharedWatch();
      const before = calls();
      if (reason === "handoff") {
        const to = await group().change(active, "handoff", { kind: "handoff", to: "peer" });
        await group("peer").change(to, "return", { kind: "handoff", to: actor });
      } else {
        await group("peer").change(active, "correction", { kind: "correct", item, text: second });
        if (reason === "roster") roster = [actor, "someone-else"];
        else revoked = "rank/peer";
      }
      assert.equal((await queue().next()).status, "stopped", reason);
      roster = [actor, "peer"];
      revoked = "";
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls(), before);
    }
  });

  await t.test(
    "background rejects changed authority, even after the owner has continued a paused task",
    async () => {
      for (const reason of ["grant", "actor", "policy", "wait", "expired", "source", "purpose", "restored"]) {
        policy = adaptive;
        const { task } = await enrolled();
        const before = calls();
        if (reason === "wait") {
          const paused = await memory().change(task, "wait", { kind: "wait", reason: "Check first" });
          await memory().change(paused, "resume", { kind: "continue" });
        } else if (reason === "expired") {
          await db.query("UPDATE assignments SET expires_at=clock_timestamp() WHERE id=$1", [task.id]);
        } else if (reason === "purpose" || reason === "restored") {
          const changed = await memory().change(task, "other", {
            kind: "revise",
            brief: { ...brief, purpose: "Another purpose" },
          });
          if (reason === "restored") await edit(changed, brief.objective);
        } else {
          await edit(task, "New objective");
          if (reason === "grant") granted = false;
          if (reason === "policy") policy = { ...adaptive, revision: "different" };
          if (reason === "source") role = "read";
        }
        assert.equal((await queue(reason === "actor").next()).status, "stopped", reason);
        granted = true;
        role = "";
        assert.equal((await queue().next()).status, "idle");
        assert.equal(calls(), before);
      }
    },
  );

  await t.test("background checks authority between requests and respects a concurrent stop", async () => {
    policy = adaptive;
    for (const reason of ["revoked", "stop"]) {
      const { task, id } = await enrolled();
      const before = calls();
      await edit(task, "Correction");
      proposed = [search(second)];
      planHook = async () => {
        if (reason === "stop") await queue().stop(id);
        else granted = false;
      };
      assert.equal((await queue().next()).status, "stopped");
      planHook = async () => {};
      granted = true;
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls() - before, 1);
    }
  });

  await t.test(
    "background recovers an expired lease, preserves spend and stops at the existing limit",
    async () => {
      policy = { ...adaptive, maxModelCalls: 5 };
      const { task, id } = await enrolled();
      await edit(task, "Use the other search");
      proposed = [search(second)];
      await db.query(
        "UPDATE assignment_watches SET attempt=gen_random_uuid(),available_at=now()+interval '1 hour' WHERE id=$1",
        [id],
      );
      const before = calls();
      assert.equal((await queue().next()).status, "idle");
      await db.query("UPDATE assignment_watches SET available_at=now()-interval '1 second' WHERE id=$1", [
        id,
      ]);
      assert.equal((await queue().next()).status, "stopped");
      assert.equal((await queue().next()).status, "idle");
      assert.equal(calls() - before, 1);
      const { rows } = await db.query<{ calls: number }>(
        "SELECT calls FROM assignment_runs WHERE assignment=$1 ORDER BY revision",
        [task.id],
      );
      assert.deepEqual(
        rows.map((r) => r.calls),
        [4, 5],
      );
    },
  );

  await t.test(
    "the background loop drains a correction, aborts cleanly and deletion clears the watch",
    async () => {
      policy = adaptive;
      const { task, id } = await enrolled();
      const latest = await edit(task, "Review this again");
      const events: string[] = [];
      const controller = new AbortController();
      await assert.rejects(
        runBackgroundWorker(queue(), controller.signal, 0, () => {}),
        /Invalid polling/,
      );
      await runBackgroundWorker(
        queue(),
        AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        1000,
        (event) => {
          assert.deepEqual(event, { status: "refreshed", watch: id });
          events.push(event.status);
          controller.abort();
        },
      );
      assert.deepEqual(events, ["refreshed"]);
      await memory().remove(latest);
      assert.equal((await db.query("SELECT * FROM assignment_watches")).rows.length, 0);
    },
  );

  for (const update of ["correction", "PDF replacement"])
    await t.test(
      `a ${update} after the run releases its lease stays pending until the latest checkpoint`,
      async () => {
        policy = adaptive;
        const { task, id } = await enrolled();
        const firstEdit = await edit(task, "First change");
        let edited = false;
        const racing = brain().background({
          authorize: async () => {
            if (
              !edited &&
              (
                await db.query(
                  "SELECT 1 FROM assignment_runs WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND attempt IS NULL",
                  [tenant, task.id, firstEdit.revision],
                )
              ).rows.length
            ) {
              edited = true;
              if (update === "correction") await edit(firstEdit, "Last change");
              else {
                rankVersion = "6";
                docs.rank = "RRF-60 still uses a rank fusion constant of 60.";
                await brain().syncPage();
              }
            }
            return true;
          },
          resolve: async () => memory(),
        });
        const before = calls();
        assert.deepEqual(await racing.next(), { status: "pending", watch: id });
        assert.equal(edited, true);
        if (update !== "correction") {
          assert.equal((await queue().next()).status, "idle");
          assert.equal(await brain().indexNext(), "indexed");
        }
        assert.deepEqual(await queue().next(), { status: "refreshed", watch: id });
        assert.equal((await queue().next()).status, "idle");
        assert.equal(calls() - before, update === "correction" ? 2 : 5);
        assert.deepEqual(plans.at(-1), {
          objective: update === "correction" ? "Last change" : "First change",
          constraints: brief.constraints,
          completionCheck: brief.completionCheck,
        });
        await queue().stop(id);
      },
    );

  await t.test("an unrelated tenant or drive cannot claim or stop another watch", async () => {
    policy = adaptive;
    const { task, id } = await enrolled();
    await edit(task, "Changed");
    const before = calls();
    for (const other of [{ tenant: "other" }, { drive: "other" }]) {
      const foreign = companyBrain({
        db,
        library: { ...library, ...other },
        models,
        authorize: async () => true,
        allowText: async () => true,
        orchestration: async () => policy,
      }).background({
        authorize: async () => assert.fail("watch disclosed across scope"),
        resolve: async () => assert.fail("actor requested across scope"),
      });
      await foreign.stop(id);
      assert.deepEqual(await foreign.next(), { status: "idle" });
    }
    assert.equal(calls(), before);
    assert.deepEqual(await queue().next(), { status: "refreshed", watch: id });
    await queue().stop(id);
  });

  await t.test("background cannot resume a withdrawn library after a reconnect", async () => {
    policy = adaptive;
    const { task } = await enrolled();
    await edit(task, "Check again");
    await brain().disconnect();
    await brain().connect();
    const before = calls();
    assert.equal((await queue().next()).status, "stopped");
    assert.equal((await queue().next()).status, "idle");
    assert.equal(calls(), before);
  });
});
