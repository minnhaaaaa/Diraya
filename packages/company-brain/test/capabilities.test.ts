import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  type OrchestrationLimits,
  type Library,
  type Models,
  type Authority,
  type Capability,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";
import { planner, validatedPlan } from "../src/planning.ts";

const check = "How does QA-10 check claims?";
const search = { tool: "search", question: "What is the RRF-60 constant?", dependencies: [] };
const procedure = { tool: "procedure", question: check, dependencies: [] };
const review = { tool: "review", question: "How are claims checked?", dependencies: [1] };
const verifiedText = "Each claim is checked against its source.";
const doc = "QA-10 applies to Retrieval. " + verifiedText;
const yes = async () => true;
const tenant = "tenant",
  actor = "owner";
const rules: OrchestrationLimits = {
  tools: ["search", "review", "procedure"],
  revision: "one",
  maxSteps: 4,
  parallelism: 2,
  maxModelCalls: 20,
};
const brief = {
  objective: "Check QA-10",
  purpose: "research",
  completionCheck: "Cite the page",
  constraints: [],
};
test("the provider schema includes only discovered operations and the explicit gap option", async () => {
  const plan = planner(async (prompt, input, _, schema) => {
    assert.match(prompt, /procedure —/);
    assert.doesNotMatch(prompt, /search —|review —|outlook/i);
    assert.deepEqual(input, {
      objective: brief.objective,
      constraints: [],
      completionCheck: brief.completionCheck,
      tools: ["procedure"],
      maxSteps: 1,
      change: undefined,
    });
    assert.doesNotMatch(JSON.stringify(input), /purpose|tenant|assignment/);
    assert.deepEqual(JSON.parse(JSON.stringify(schema)).properties.steps.items.properties.tool.enum, [
      "procedure",
      "unavailable",
    ]);
    return { steps: [procedure] };
  });
  assert.deepEqual(validatedPlan(await plan(brief, ["procedure"], 1), 1), [procedure]);
  for (const tool of ["outlook_draft", "send", "constructor", "__proto__"])
    assert.throws(() => validatedPlan([{ ...procedure, tool }], 1));
});
test("runtime capability discovery over indexed, permission-checked evidence", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql", "assignments.sql"])
    await db.exec(await readFile(new URL("../" + file, import.meta.url), "utf8"));
  let denied = "",
    blocked = "",
    rejected = "",
    policy: OrchestrationLimits | null = rules;
  let authority: Authority = "authoritative";
  let authorityOffline = false;
  let roster = [actor, "peer"],
    version = "1";
  const library: Library = {
    tenant,
    drive: "library",
    changes: async () => ({
      cursor: "next",
      more: false,
      changes: [
        { item: "procedure", etag: version },
        { item: "ranking", etag: "1" },
      ],
    }),
    isCurrent: async (f) => f.item !== "procedure" || f.etag === version,
    download: async (f) => pdf(f.item === "procedure" ? doc : "RRF-60 uses a constant of 60."),
    inspect: async (f, reader) =>
      blocked === f.item + "/" + reader || !(await library.isCurrent(f))
        ? null
        : {
            title: f.item === "procedure" ? "Authorised guide" : "Ranking",
            url: "https://example.org/" + f.item,
          },
  };
  let requested: unknown = [procedure];
  let planHook = async () => {},
    generateHook = async () => {};
  const planned: { input: object; tools: readonly Capability[] }[] = [];
  const contexts: string[][] = [];
  let checks = 0,
    embeds = 0;
  const calls = () => planned.length + contexts.length + checks + embeds;
  const models: Models = {
    space: "test",
    dimensions: 2,
    graph: {
      extract: async (text) =>
        text.includes("QA-10")
          ? [
              {
                subjectKind: "procedure",
                subject: "QA-10",
                predicate: "applies_to",
                objectKind: "project",
                object: "Retrieval",
              },
            ]
          : [],
      verify: async () => [true],
    },
    plan: async (input, tools) => {
      planned.push({ input, tools });
      await planHook();
      return requested;
    },
    embed: async (texts, kind) => {
      if (kind === "query") embeds++;
      return texts.map(() => [1, 0]);
    },
    generate: async (q, pages) => {
      contexts.push(pages.map((p) => p.text));
      await generateHook();
      return [
        {
          statement: q === search.question ? "The constant is 60." : verifiedText,
          quote: pages[0]!.text,
          evidence: pages[0]!.id,
        },
      ];
    },
    verify: async () => {
      checks++;
      return [true];
    },
  };
  const build = (enabled = true, provider = models, source = library) =>
    companyBrain({
      db,
      library: source,
      models: provider,
      knowledgeGraph: enabled,
      conflictResolution: {
        authority: async ({ item }) => {
          if (authorityOffline && item === "procedure") throw new Error("Private authority service detail");
          return authority;
        },
      },
      authorize: async (_, action) => action !== denied,
      allowText: async (_, text) => text !== rejected,
      orchestration: async () => policy,
    });
  const memory = (who = actor) =>
    assignmentMemory({
      db,
      chat: { tenant, actor: who, conversation: "private" },
      authorize: yes,
      allowText: yes,
    });
  let activity = 0;
  const start = async (objective = brief.objective) =>
    memory().start("start" + activity++, { ...brief, objective }, null);
  const group = (personal = false) =>
    build().collaborate({
      chat: {
        tenant,
        actor,
        conversation: personal ? "private" : "shared",
        kind: personal ? "personal" : "group",
      },
      members: async () => roster,
      authorize: yes,
      allowText: async (_, text) => text !== rejected,
    });
  const tools = async (ref: Awaited<ReturnType<typeof start>>) =>
    (await build().discover(memory(), ref)).artifacts.tools;
  await t.test("disconnected or inoperable research is blocked before spending or planning", async () => {
    const task = await start();
    assert.deepEqual(await tools(task), []);
    const gap = await build().orchestrate(memory(), task);
    assert.equal(gap.status, "blocked");
    assert.equal(gap.limit, "capabilities");
    assert.match(JSON.stringify(collaborationCards("en", new Map()).evidence(gap)), /Check access/);
    assert.match(JSON.stringify(collaborationCards("ar", new Map()).evidence(gap)), /صلاحيات الوصول/);
    await build().connect();
    assert.equal(
      (await build(true, { ...models, plan: undefined }).discover(memory(), task)).status,
      "warning",
    );
    for (const allowed of [[], ["review"], ["procedure"]] as Capability[][]) {
      policy = { ...rules, tools: allowed };
      assert.deepEqual(await tools(task), []);
      assert.equal((await build().orchestrate(memory(), await start())).calls, 0);
    }
    policy = { ...rules, maxSteps: 1 };
    assert.deepEqual(await tools(task), ["search"]);
    policy = rules;
    assert.equal(calls(), 0);
  });
  await build().syncPage();
  for (let n = 0; n < 2; n++) assert.equal(await build().indexNext(), "indexed");
  for (let n = 0; n < 2; n++) assert.equal(await build().indexNext(), "graph_checked");

  await t.test("a matching graph edge needs live authority, source scope and readable evidence", async () => {
    const task = await start("تحقق من QA-١٠");
    const before = calls();
    const report = await build().discover(memory(), task);
    assert.deepEqual(report.artifacts.tools, ["search", "procedure", "review"]);
    assert.deepEqual(report.artifacts.sources, ["sharepoint"]);
    assert.deepEqual(report.artifacts.procedures, [
      {
        title: "Authorised guide",
        url: "https://example.org/procedure",
        page: 1,
        partial: false,
        version: "1",
      },
    ]);
    assert.doesNotMatch(JSON.stringify(report), /Each claim|owner|tenant|library/);
    assert.equal((await tools(await start("Check Retrieval"))).includes("procedure"), true);
    assert.deepEqual(await tools(await start("Check Retrievals")), ["search", "review"]);
    assert.deepEqual(await tools(await start("Check pre-Retrieval")), ["search", "review"]);
    assert.ok((await tools(await start("Check Retrievals, then retrieval."))).includes("procedure"));
    assert.deepEqual(await tools(await start("Check QA-100")), ["search", "review"]);
    assert.deepEqual(await tools(await start("Check QA-11 for Retrieval")), ["search", "review"]);
    assert.deepEqual((await build(false).discover(memory(), task)).artifacts.tools, ["search", "review"]);
    assert.deepEqual(
      (await build(true, models, { ...library, drive: "elsewhere" }).discover(memory(), task)).artifacts
        .tools,
      [],
    );
    for (authority of ["reference", "withdrawn"] as const)
      assert.deepEqual(await tools(task), ["search", "review"]);
    authority = "authoritative";
    rejected = doc;
    assert.deepEqual(await tools(task), ["search", "review"]);
    rejected = "";
    blocked = "procedure/owner";
    assert.deepEqual(await tools(task), ["search", "review"]);
    blocked = "";
    assert.equal(calls(), before);
  });

  await t.test(
    "the planner sees operation names only and the procedure worker cites a governing page",
    async () => {
      const task = await start();
      const before = calls();
      requested = [procedure, review];
      const result = await build().orchestrate(memory(), task);
      assert.equal(result.status, "verified");
      assert.equal(result.steps[0]!.citations[0]!.title, "Authorised guide");
      assert.deepEqual(planned.at(-1), {
        input: { objective: brief.objective, constraints: [], completionCheck: brief.completionCheck },
        tools: ["search", "procedure", "review"],
      });
      assert.deepEqual(contexts.slice(-2), [[doc], [doc]]);
      assert.equal(calls() - before, 5);
      assert.equal((await build().orchestrate(memory(), task)).calls, 5);
      authority = "reference";
      const changed = await build().orchestrate(memory(), task);
      assert.deepEqual(
        changed.steps.map((s) => s.status),
        ["unavailable", "waiting"],
      );
      assert.doesNotMatch(JSON.stringify(changed), /Authorised guide|Each claim|example.org/);
      assert.equal(calls() - before, 5);
      authority = "authoritative";
    },
  );

  await t.test(
    "a missing reference may use a governing procedure only while its authority is current",
    async (t) => {
      policy = { ...rules, revision: "coordinate", allowSpecialistHelp: true, maxReplans: 1 };
      requested = [search, { ...review, question: check }];
      t.after(() => {
        policy = rules;
        requested = [procedure];
        authority = "authoritative";
      });
      const proposals: string[][] = [];
      let withdraw = false;
      const provider: Models = {
        ...models,
        requestHelp: async (_, __, ___, available) => {
          proposals.push([...available]);
          if (withdraw) authority = "reference";
          return { tool: "procedure", question: check };
        },
        generate: async (q, pages) =>
          models.generate(q, q === check ? pages.filter((p) => p.text === doc) : pages),
      };
      const withoutComparison = await build(true, provider).orchestrate(memory(), await start());
      assert.equal(withoutComparison.planRevision, 1);
      assert.equal(proposals.length, 0);
      let comparisons = 0;
      provider.compare = async (_, __, pairs) => {
        comparisons++;
        return pairs.map(() => "compatible");
      };
      const broker = build(true, provider);
      policy = { ...policy, maxModelCalls: 9 };
      const limited = await broker.orchestrate(memory(), await start());
      assert.equal(limited.steps[1]?.help, "limit");
      assert.equal(proposals.length, 0);
      policy = { ...policy, maxModelCalls: 20 };
      const before = calls();
      const report = await broker.orchestrate(memory(), await start());
      assert.equal(report.status, "verified");
      assert.equal(comparisons, 1);
      assert.equal(report.calls, calls() - before + proposals.length + comparisons);
      assert.deepEqual(
        report.steps.map((s) => [s.tool, s.dependencies, s.citations[0]?.title]),
        [
          ["search", [], "Ranking"],
          ["procedure", [], "Authorised guide"],
          ["review", [1, 2], "Authorised guide"],
        ],
      );
      withdraw = true;
      const held = await broker.orchestrate(memory(), await start());
      assert.deepEqual(proposals, [
        ["search", "procedure"],
        ["search", "procedure"],
      ]);
      assert.equal(held.planRevision, 1);
      assert.equal(held.steps[1]?.help, "declined");
      assert.doesNotMatch(JSON.stringify(held), /Authorised guide|Each claim/);
    },
  );

  await t.test(
    "a private procedure cannot cross a group boundary, even through a forged planner choice",
    async () => {
      const task = await start(),
        personal = group(true);
      const joined = await personal.confirm((await personal.preview(task, "shared", roster)).token);
      blocked = "procedure/peer";
      const report = await group().discover(joined);
      assert.deepEqual(report.artifacts.tools, ["search", "review"]);
      assert.deepEqual(report.artifacts.procedures, []);
      assert.equal((await tools(task)).includes("procedure"), true);
      requested = [procedure, search, review];
      const before = calls();
      const result = await group().orchestrate(joined);
      assert.deepEqual(planned.at(-1)?.tools, ["search", "review"]);
      assert.deepEqual(
        result.steps.map((s) => s.status),
        ["unavailable", "verified", "waiting"],
      );
      assert.equal(calls() - before, 4);
      assert.doesNotMatch(JSON.stringify(result), /Authorised guide|Each claim/);
      assert.deepEqual(contexts.at(-1), ["RRF-60 uses a constant of 60."]);
      blocked = "";
      roster = [actor, "another"];
      await assert.rejects(group().discover(joined));
      roster = [actor, "peer"];
    },
  );

  await t.test(
    "discovery rechecks policy and identity, even when the host retains an older observation",
    async () => {
      const task = await start();
      const old = await build().discover(memory(), task);
      old.artifacts.tools.push("search");
      policy = { ...rules, tools: ["procedure"] };
      assert.deepEqual(await tools(task), ["procedure"]);
      for (denied of ["read", "generate"]) await assert.rejects(build().discover(memory(), task));
      denied = "";
      await assert.rejects(build().discover(memory("peer"), task));
      policy = null;
      await assert.rejects(build().discover(memory(), task));
      policy = rules;
      await memory().change(task, "wait", { kind: "wait", reason: "Needs clarification" });
      await assert.rejects(build().discover(memory(), task));
    },
  );

  await t.test(
    "an unreachable procedure authority does not disable an unrelated permitted search",
    async () => {
      const task = await start();
      authorityOffline = true;
      try {
        const report = await build().discover(memory(), task);
        assert.deepEqual(report.artifacts.tools, ["search", "review"]);
        assert.doesNotMatch(JSON.stringify(report), /Private authority|guide/);
        requested = [search];
        const answer = await build().orchestrate(memory(), task);
        assert.equal(answer.status, "verified");
        assert.deepEqual(planned.at(-1)?.tools, ["search", "review"]);
      } finally {
        authorityOffline = false;
      }
    },
  );

  await t.test(
    "a background refresh rediscovers access instead of trusting its previous procedure",
    async () => {
      policy = { ...rules, tools: ["procedure"], maxReplans: 2 };
      requested = [procedure];
      const task = await start();
      const report = await build().orchestrate(memory(), task);
      const queue = build().background({ authorize: yes, resolve: async () => memory() });
      const watch = await queue.watch({ kind: "personal", actor, conversation: "private" }, report);
      await memory().change(task, "revise", {
        kind: "revise",
        brief: { ...brief, objective: "Review QA-10 again" },
      });
      const before = calls();
      authority = "reference";
      try {
        assert.deepEqual(await queue.next(), { status: "stopped", watch });
        assert.equal(calls(), before);
      } finally {
        authority = "authoritative";
        policy = rules;
      }
    },
  );

  await t.test(
    "permission loss after planning stops that procedure while an independent search completes",
    async () => {
      policy = { ...rules, maxReplans: 2 };
      requested = [procedure, search, review];
      const before = calls();
      planHook = async () => {
        blocked = "procedure/owner";
      };
      const result = await build().orchestrate(memory(), await start());
      planHook = async () => {};
      blocked = "";
      assert.deepEqual(
        result.steps.map((s) => s.status),
        ["unavailable", "verified", "waiting"],
      );
      assert.equal(calls() - before, 4);
      assert.deepEqual(contexts.at(-1), ["RRF-60 uses a constant of 60."]);
    },
  );

  await t.test("a withdrawal during generation prevents verification or release", async () => {
    policy = { ...rules, maxReplans: 2 };
    blocked = "";
    planHook = async () => {};
    requested = [procedure];
    const before = calls();
    generateHook = async () => {
      authority = "withdrawn";
    };
    const result = await build().orchestrate(memory(), await start());
    generateHook = async () => {};
    authority = "authoritative";
    assert.equal(result.status, "blocked");
    assert.equal(calls() - before, 2);
    assert.doesNotMatch(JSON.stringify(result), /Authorised guide|Each claim|example.org/);
  });

  await t.test(
    "the previous source configuration cannot be reused after a replacement or disconnect",
    async () => {
      const task = await start();
      version = "2";
      await build().syncPage();
      assert.deepEqual(await tools(task), ["search", "review"]);
      await build().disconnect();
      const before = calls();
      assert.deepEqual(await tools(task), []);
      assert.equal((await build().orchestrate(memory(), task)).status, "blocked");
      assert.equal(calls(), before);
    },
  );
});
