import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  gemini,
  openAI,
  claudeAnswers,
  type OrchestrationLimits,
  type Models,
  type Library,
} from "../src/index.ts";
import { validatedPlan } from "../src/planning.ts";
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

test("three planner adapters send only the brief and enabled capabilities", async () => {
  const key = async () => "test-only";
  const request: typeof fetch = async (_, init) => {
    const b = JSON.parse(String(init?.body));
    const input = JSON.parse(b.input ?? b.messages?.[0].content ?? b.contents[0].parts[0].text);
    assert.deepEqual(input, { objective: first, tools: ["search"], constraints: [], maxSteps: 2 });
    const shape =
      b.text?.format.schema ?? b.output_config?.format.schema ?? b.generationConfig.responseJsonSchema;
    assert.deepEqual(shape.properties.steps.items.properties.tool.enum, ["search", "unavailable"]);
    const text = JSON.stringify({ steps: [search(first)] });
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
  ])
    assert.deepEqual(await m.plan!({ objective: first, constraints: [] }, ["search"], 2), [search(first)]);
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
  let revoked = "";
  const library: Library = {
    tenant,
    drive: "docs",
    changes: async () => ({
      cursor: "next",
      more: false,
      changes: Object.keys(docs).map((item) => ({ item, etag: "1" })),
    }),
    download: async (f) => pdf(docs[f.item]!),
    isCurrent: async () => true,
    inspect: async (f, reader) =>
      revoked === f.item + "/" + reader || (f.item === "hidden" && reader !== actor)
        ? null
        : { title: f.item, url: "https://example.org/" + f.item },
  };
  let proposed: unknown = parallel;
  const plans: object[] = [],
    generations: { q: string; pages: string[] }[] = [];
  let embeds = 0,
    checks = 0;
  let planHook = async () => {},
    generateHook = async (_q: string) => {},
    embedHook = async () => {};
  const models: Models = {
    space: "test",
    dimensions: 2,
    plan: async (input) => {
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
    generate: async (q, pages) => {
      generations.push({ q, pages: pages.map((p) => p.text) });
      await generateHook(q);
      const p = pages.find((p) => p.text.includes(q === second ? "QA-10" : "RRF-60"));
      return p
        ? [
            {
              statement: q === second ? "تتم مراجعة كل ادعاء وفق مصدره." : "The constant is 60.",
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
      allowText: async (_, value) => value !== rejected,
      orchestration: async () => policy,
    });
  const memory = (who = actor) =>
    assignmentMemory({
      db,
      chat: { ...chat, actor: who },
      authorize: async (_, action) => role !== action,
      allowText: async () => true,
    });
  const group = (who = actor, personal = false) =>
    brain().collaborate({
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
  let number = 0;
  const start = async () => memory().start("activity-" + number++, brief, null);
  const calls = () => plans.length + embeds + generations.length + checks;
  await brain().connect();
  await brain().syncPage();
  for (const _ of Object.keys(docs)) assert.equal(await brain().indexNext(), "indexed");

  await t.test("a direct question reopens its citation after restart without model spend", async () => {
    proposed = [search(first)];
    const task = await start();
    const before = calls();
    const report = await brain().orchestrate(memory(), task);
    assert.equal(report.mode, "direct");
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
});
