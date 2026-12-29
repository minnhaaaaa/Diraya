import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  companyBrain,
  gemini,
  openAI,
  claudeAnswers,
  grokAnswers,
  type Library,
  type Models,
  type GraphModel,
  type Request,
} from "../src/index.ts";
import { rank } from "../src/db.ts";
import { pdf } from "./pdf.ts";

// Offline contract fixtures only. No directory, credentials or hosted provider.
const project = { kind: "project", id: "PRJ-17" } as const;
const request: Request = {
  actor: "reader",
  audience: ["reader"],
  assignment: "test",
  assignmentRevision: "1",
  purpose: "test",
};
const group = { ...request, audience: ["reader", "peer"] };
const lead = {
  subjectKind: "person",
  subject: "Reviewer (ID-101)",
  predicate: "works_on",
  objectKind: "project",
  object: "Diraya (PRJ-17)",
} as const;
const made = {
  subjectKind: "person",
  subject: lead.subject,
  predicate: "made",
  objectKind: "decision",
  object: "Decision DEC-23",
};
const applies = {
  subjectKind: "decision",
  subject: made.object,
  predicate: "applies_to",
  objectKind: "project",
  object: lead.object,
};
const implementsDecision = {
  subjectKind: "procedure",
  subject: "Review SOP-19",
  predicate: "implements",
  objectKind: "decision",
  object: made.object,
};
const arabic = {
  subjectKind: "person",
  subject: "المراجع",
  predicate: "owns",
  objectKind: "procedure",
  object: "إجراء التحقق",
};
const leadText = lead.subject + " works on " + lead.object + ".";
const extract = { relationships: [lead] };
const checks = { verdicts: [true] };

test("the four answer adapters use the approved connection for structured extraction and verification", async () => {
  const key = async () => "test-only";
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    const provider = String(url).includes("googleapis") ? "gemini" : body.messages ? "claude" : Array.isArray(body.input) ? "grok" : "openai";
    const input = JSON.parse(body.input?.[1]?.content ?? body.input ?? body.messages?.[0].content ?? body.contents[0].parts[0].text);
    assert.equal(input.passage, leadText);
    const schema =
      body.text?.format.schema ??
      body.output_config?.format.schema ??
      body.generationConfig.responseJsonSchema;
    const output = input.candidates ? checks : extract;
    calls.push(provider + "/" + Object.keys(output)[0]);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(output));
    const text = JSON.stringify(output);
    if (provider === "gemini")
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
    if (provider === "claude")
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    assert.equal(body.store, false);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
  };
  for (const { graph } of [
    gemini(key, "gemini-test", fetcher),
    openAI(key, "test", fetcher),
    claudeAnswers(key, "claude-test", fetcher),
    grokAnswers(key, "grok-test", fetcher),
  ]) {
    assert.ok(graph);
    assert.deepEqual(await graph.extract(leadText), [lead]);
    assert.deepEqual(await graph.verify(leadText, [lead]), [true]);
  }
  assert.deepEqual(
    calls,
    ["gemini", "openai", "claude", "grok"].flatMap((p) => [p + "/relationships", p + "/verdicts"]),
  );
});

test("Company Brain typed knowledge graph", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await db.exec(schema);
  await db.exec(schema);
  const docs = new Map([
    ["a", leadText],
    ["b", leadText + " Reviewer (ID-101) made Decision DEC-23."],
    ["c", "Decision DEC-23 applies to Diraya (PRJ-17)."],
    ["d", "Review SOP-19 implements Decision DEC-23."],
    ["e", "Reviewer (ID-102) works on Diraya (PRJ-17)."],
    ["f", "المراجع مسؤول عن إجراء التحقق."],
    ["g", "المراجع مسؤول عن إجراء التحقق."],
    ["h", "Reviewer (ID-101) did not approve Review SOP-19."],
  ]);
  const versions = new Map([...docs.keys()].map((item) => [item, "v1"]));
  let hidden = "",
    deny = false,
    policy = "",
    calls = 0,
    verified = 0;
  const seen: string[][] = [];
  const library: Library = {
    tenant: "one",
    drive: "library",
    changes: async () => ({
      cursor: "cursor",
      more: false,
      changes: [...versions].map(([item, etag]) =>
        docs.has(item) ? { item, etag } : { item, deleted: true as const },
      ),
    }),
    isCurrent: async (f) => docs.has(f.item) && f.etag === versions.get(f.item),
    download: async (f) => pdf(docs.get(f.item)!),
    inspect: async (f, reader) =>
      !(await library.isCurrent(f)) || hidden === f.item + "/" + reader
        ? null
        : { title: f.item, url: "https://example.org/" + f.item },
  };
  const graph: GraphModel = {
    async extract(text) {
      calls++;
      if (text === leadText)
        return [
          lead,
          lead,
          { ...lead, subject: "Absent" },
          { ...lead, subject: "ID-10" },
          { ...lead, predicate: "delete" },
        ];
      if (text.includes("made Decision")) return [lead, made, { ...lead, subject: "ID-101" }];
      if (text.includes("applies to")) return [applies];
      if (text.includes("implements")) return [implementsDecision];
      if (text.includes("ID-102")) return [{ ...lead, subject: "Reviewer (ID-102)" }];
      if (text.includes("المراجع")) return [arabic];
      if (text.includes("did not"))
        return [{ ...lead, predicate: "approved", objectKind: "procedure", object: "Review SOP-19" }];
      return [];
    },
    async verify(text, facts) {
      verified++;
      if (text === leadText) assert.deepEqual(facts, [lead]);
      return facts.map(() => !text.includes("did not"));
    },
  };
  const models: Models = {
    space: "test",
    dimensions: 2,
    graph,
    embed: async (texts) => texts.map(() => [1, 0]),
    generate: async (_, pages) => {
      seen.push(pages.map((p) => p.text));
      return [];
    },
    verify: async () => [],
  };
  const options = {
    db,
    library,
    models,
    knowledgeGraph: true,
    authorize: async () => !deny,
    allowText: async (_: unknown, text: string) => !policy || !text.includes(policy),
  };
  const disabled = companyBrain({ ...options, knowledgeGraph: false });
  const brain = companyBrain(options);
  async function drain(worker: typeof brain) {
    for (let i = 0; i < 40; i++) if ((await worker.indexNext()) === "idle") return;
    assert.fail("worker never became idle");
  }
  const decision = { kind: "decision", id: "DEC-23" } as const;
  await disabled.connect();
  await disabled.syncPage();
  await t.test(
    "existing document search requires no extraction spend without explicit enablement",
    async () => {
      await drain(disabled);
      assert.equal(calls, 0);
      assert.deepEqual(await disabled.relationships(request, project), []);
      assert.throws(
        () => companyBrain({ ...options, models: { ...models, graph: undefined } }),
        /unavailable/,
      );
    },
  );
  await t.test(
    "two workers backfill once, skip unsupported and invented edges and retain per-page provenance",
    async () => {
      await Promise.all([drain(brain), drain(brain)]);
      assert.equal(calls, docs.size);
      assert.equal(verified, calls);
      await brain.syncPage();
      await drain(brain);
      assert.equal(calls, docs.size);
      const edges = await brain.relationships(request, project);
      assert.equal(edges.length, 3);
      const first = edges.find((r) => r.subject.id === "ID-101")!;
      assert.equal(first.predicate, "works_on");
      assert.deepEqual(
        first.evidence.map((c) => c.title),
        ["a", "b"],
      );
      assert.equal(first.evidence[0]?.page, 1);
      assert.equal(first.evidence[0]?.version, "v1");
      assert.equal(first.evidence[0]?.quote, leadText);
      assert.ok(edges.some((r) => r.subject.id === "ID-102"));
      const procedure = await brain.relationships(request, { kind: "procedure", id: "SOP-19" });
      assert.deepEqual(
        procedure.map((r) => r.predicate),
        ["implements"],
      );
      assert.deepEqual(await brain.relationships(request, { kind: "decision", id: "PRJ-17" }), []);
      assert.deepEqual(await brain.relationships(request, { kind: "project", id: "PRJ-١٧" }), edges);
    },
  );
  await t.test("a project can lead to a decision, its maker and an implementing procedure", async () => {
    const edges = await brain.relationships(request, project);
    const link = edges.find((edge) => edge.predicate === "applies_to")!;
    assert.equal(link.subject.kind, "decision");
    const connected = await brain.relationships(request, { kind: link.subject.kind, id: link.subject.id! });
    assert.deepEqual(
      connected.map((edge) => edge.predicate),
      ["made", "applies_to", "implements"],
    );
    assert.deepEqual(
      connected.map((edge) => edge.evidence[0]!.title),
      ["b", "c", "d"],
    );
    assert.equal(connected[0]!.subject.kind, "person");
    assert.equal(connected[2]!.subject.kind, "procedure");
  });
  await t.test(
    "identical Arabic names without stable IDs stay separate and retain the Arabic quote",
    async () => {
      const edges = await brain.relationships(group, { kind: "person", label: "المراجع" });
      assert.equal(edges.length, 2);
      assert.ok(
        edges.every(
          (e) =>
            e.subject.id === null && e.object.id === null && e.evidence[0]?.quote.includes("إجراء التحقق"),
        ),
      );
    },
  );
  await t.test(
    "filter each source before merging or returning a relationship to a new audience",
    async () => {
      hidden = "b/peer";
      const shared = await brain.relationships(group, project);
      assert.deepEqual(
        shared.find((e) => e.subject.id === "ID-101")?.evidence.map((x) => x.title),
        ["a"],
      );
      assert.deepEqual(
        (await brain.relationships(group, decision)).map((e) => e.predicate),
        ["applies_to", "implements"],
      );
      assert.equal((await brain.relationships(request, decision)).length, 3);
      policy = "applies to";
      assert.deepEqual(
        (await brain.relationships(group, decision)).map((e) => e.predicate),
        ["implements"],
      );
      hidden = policy = "";
      deny = true;
      await assert.rejects(brain.relationships(request, project), /denied/);
      deny = false;
      await assert.rejects(brain.relationships(request, { ...project, label: "Diraya" }), /Invalid/);
    },
  );
  await t.test(
    "relationships vote only for real passages and hidden evidence stays out of the model",
    async () => {
      const scope = await db.query<{ generation: string }>("SELECT generation FROM brain_sources");
      const q = "Who works on PRJ-17?";
      const { lists } = await rank(db, scope.rows[0]!.generation, q, [1, 0], true);
      assert.deepEqual(
        lists[2]?.map((f) => f.item),
        ["a", "b", "c", "e"],
      );
      hidden = "b/peer";
      await brain.ask(group, q);
      assert.ok(seen.at(-1)!.includes(leadText));
      assert.ok(
        seen.at(-1)!.every((text) => [...docs.values()].includes(text) && !text.includes("made Decision")),
      );
      hidden = "";
    },
  );
  await t.test("same identifiers in an independent tenant or library produce no graph results", async () => {
    for (const scope of [{ tenant: "other" }, { drive: "other" }]) {
      const other = companyBrain({ ...options, library: { ...library, ...scope } });
      await other.connect();
      assert.deepEqual(await other.relationships(request, project), []);
    }
  });
  await t.test("an extraction hold leaves the passage pending and cannot spend its retries", async () => {
    const held = companyBrain({
      ...options,
      library: {
        ...library,
        drive: "hold",
        changes: async () => ({ cursor: "cursor", more: false, changes: [{ item: "a", etag: "v1" }] }),
      },
      authorize: async (_, action) => action !== "extract",
    });
    await held.connect();
    await held.syncPage();
    assert.equal(await held.indexNext(), "indexed");
    const before = calls;
    for (let i = 0; i < 4; i++) assert.equal(await held.indexNext(), "idle");
    assert.equal(calls, before);
    assert.deepEqual(await held.relationships(request, project), []);
    const resumed = companyBrain({ ...options, library: { ...library, drive: "hold" } });
    assert.equal(await resumed.indexNext(), "graph_checked");
    assert.equal((await resumed.relationships(request, project)).length, 1);
    await held.disconnect();
  });
  await t.test("a malformed verdict publishes nothing and the next attempt can recover", async () => {
    const source = {
      ...library,
      drive: "invalid-verdict",
      changes: async () => ({ cursor: "cursor", more: false, changes: [{ item: "a", etag: "v1" }] }),
    };
    const failed = companyBrain({
      ...options,
      library: source,
      models: { ...models, graph: { ...graph, verify: async () => ["true"] } },
    });
    await failed.connect();
    await failed.syncPage();
    assert.equal(await failed.indexNext(), "indexed");
    await assert.rejects(failed.indexNext(), /Invalid relationship response/);
    assert.deepEqual(await failed.relationships(request, project), []);
    assert.equal(await failed.indexNext(), "idle");
    await db.query("UPDATE brain_chunks SET graph_retry_at=now() WHERE graph_checked_at IS NULL");
    const retry = companyBrain({ ...options, library: source });
    assert.equal(await retry.indexNext(), "graph_checked");
    assert.equal((await retry.relationships(request, project)).length, 1);
    await retry.disconnect();
  });
  await t.test("withhold on a grant change during lookup", async () => {
    let reads = 0;
    const subject = companyBrain({
      ...options,
      library: {
        ...library,
        inspect: async (f, reader) => {
          if (f.item === "d" && ++reads === 2) return null;
          return library.inspect(f, reader);
        },
      },
    });
    assert.deepEqual(await subject.relationships(request, decision), []);
  });
  await t.test("a revised or deleted page withdraws only the claims it supported", async () => {
    versions.set("b", "v2");
    docs.set("b", "No supported relationship.");
    assert.deepEqual(
      (await brain.relationships(request, decision)).map((r) => r.predicate),
      ["applies_to", "implements"],
    );
    docs.delete("d");
    await brain.syncPage();
    await drain(brain);
    assert.deepEqual(
      (await brain.relationships(request, decision)).map((r) => r.predicate),
      ["applies_to"],
    );
    assert.equal(
      (await brain.relationships(request, project)).find((r) => r.subject.id === "ID-101")?.evidence.length,
      1,
    );
  });
  await t.test(
    "do not publish when authority or the source changes between extraction and verification",
    async () => {
      versions.set("a", "v2");
      await brain.syncPage();
      assert.equal(await brain.indexNext(), "indexed");
      const subject = companyBrain({
        ...options,
        models: {
          ...models,
          graph: {
            extract: async () => {
              deny = true;
              return [lead];
            },
            verify: async () => assert.fail("revoked passage reached verification"),
          },
        },
      });
      await assert.rejects(subject.indexNext(), /denied/);
      deny = false;
      assert.equal(
        (await brain.relationships(request, project)).some((r) => r.subject.id === "ID-101"),
        false,
      );
      await db.query("UPDATE brain_chunks SET graph_retry_at=now() WHERE graph_checked_at IS NULL");
      const stale = companyBrain({
        ...options,
        models: {
          ...models,
          graph: {
            ...graph,
            verify: async () => {
              versions.set("a", "v3");
              await brain.syncPage();
              return [true];
            },
          },
        },
      });
      assert.equal(await stale.indexNext(), "stale");
      assert.ok(!(await brain.relationships(request, project)).some((r) => r.subject.id === "ID-101"));
      await brain.disconnect();
      assert.equal((await db.query("SELECT 1 FROM brain_relationships")).rows.length, 0);
    },
  );
});
