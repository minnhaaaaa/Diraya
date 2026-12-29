import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  entraDirectory,
  gemini,
  openAI,
  claudeAnswers,
  grokAnswers,
  sourceManagement,
  type Library,
  type Authority,
  type Models,
  type Request,
  type SourceConnector,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

const tenant = "one";
const actor = "reader";
const request: Request = {
  actor,
  audience: [actor, "peer"],
  assignment: "test",
  assignmentRevision: "1",
  purpose: "test",
};
const question = "What is the constant for RRF-60?";
const oldText = "RRF-60 specifies a constant of 40.";
const currentText = "RRF-60 specifies a constant of 60.";
const person = "Reviewer ID-101";
const personText = person + " works on Diraya PRJ-17.";
const lead = {
  subjectKind: "person",
  subject: person,
  predicate: "works_on",
  objectKind: "project",
  object: "Diraya PRJ-17",
};
const project = { kind: "project", id: "PRJ-17" } as const;
const withheld = { status: "insufficient_evidence" };

test("the four provider adapters send numbered pairs and receive no authority or source metadata", async () => {
  const key = async () => "test-only";
  const sources = [oldText, currentText];
  const fetcher: typeof fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(body.input?.[1]?.content ?? body.input ?? body.messages?.[0].content ?? body.contents[0].parts[0].text);
    assert.deepEqual(input, { question, sources, pairs: [[1, 2]] });
    const schema =
      body.text?.format.schema ??
      body.output_config?.format.schema ??
      body.generationConfig.responseJsonSchema;
    assert.deepEqual(schema.properties.verdicts.items.enum, ["compatible", "conflict"]);
    const text = JSON.stringify({ verdicts: ["conflict"] });
    if (body.messages) return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }] });
    if (body.contents)
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] });
    assert.equal(body.store, false);
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
  };
  for (const adapter of [
    gemini(key, "gemini-test", fetcher),
    openAI(key, "test", fetcher),
    claudeAnswers(key, "claude-test", fetcher),
    grokAnswers(key, "grok-test", fetcher),
  ]) {
    assert.deepEqual(await adapter.compare!(question, sources, [[1, 2]]), ["conflict"]);
  }
});

test("linked sources, authority and conflicts", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const name of ["schema.sql", "assignments.sql"]) {
    const script = await readFile(new URL("../" + name, import.meta.url), "utf8");
    await db.exec(script);
    await db.exec(script);
  }
  const compared: string[][] = [];
  const generated: string[][] = [];
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    graph: {
      extract: async (text) =>
        text.includes(personText)
          ? [lead]
          : text.includes("DEC-19")
            ? [
                {
                  subjectKind: "decision",
                  subject: "Decision DEC-19",
                  predicate: "applies_to",
                  objectKind: "project",
                  object: "Diraya PRJ-17",
                },
              ]
            : [],
      verify: async (_, facts) => facts.map(() => true),
    },
    compare: async (_, sources, pairs) => {
      compared.push([...sources]);
      return pairs.map(([a, b]) =>
        [oldText, currentText].every((text) => [sources[a - 1], sources[b - 1]].includes(text))
          ? "conflict"
          : "compatible",
      );
    },
    generate: async (q, pages) => {
      generated.push(pages.map((p) => p.text));
      const hit = pages.find((p) => p.text === currentText);
      return hit
        ? [
            {
              statement: q.startsWith("ما") ? "قيمة الثابت هي 60." : "The constant is 60.",
              evidence: hit.id,
              quote: hit.text,
            },
          ]
        : [];
    },
    verify: async () => [true],
  };
  const grant = (...ids: string[]): SourceConnector => ({
    inspect: async () => ({ state: "granted", options: ids.map((id) => ({ id, label: id })) }),
  });
  const { run } = sourceManagement({
    db,
    admin: { tenant, actor: "admin" },
    authorize: async () => true,
    models,
    connectors: { sharepoint: grant("a", "b", "c"), entra: grant("directory") },
    reconcile: async () => {},
  });
  const selection = await run({
    source: "sharepoint",
    action: "save",
    revision: "initial",
    resources: ["a", "b", "c"],
  });
  assert.equal(selection.kind, "list");
  const revision = selection.rows.find((r) => r.source === "sharepoint")!.revision;
  const docs: Record<string, Record<string, string>> = {
    a: {
      record: oldText,
      copy: oldText,
      person: personText,
      guide: "The reciprocal rank setting is recorded in RRF-60.",
    },
    b: { record: currentText, person: personText, decision: "Decision DEC-19 applies to Diraya PRJ-17." },
    c: { record: "RRF-60 from an unlinked source.", person: personText },
  };
  let blocked = "",
    excluded = "",
    newVersion = "v1";
  const inspected: string[] = [];
  function library(drive: string): Library {
    const files = docs[drive]!;
    const version = (item: string) => (drive === "b" && item === "record" ? newVersion : "v1");
    return {
      tenant,
      drive,
      changes: async () => ({
        cursor: "next",
        more: false,
        changes: Object.keys(files).map((item) => ({ item, etag: version(item) })),
      }),
      download: async (file) => pdf(files[file.item]!),
      isCurrent: async (file) => version(file.item) === file.etag,
      inspect: async (file, reader) => {
        const path = drive + "/" + file.item;
        inspected.push(path);
        if (blocked === path + "/" + reader || version(file.item) !== file.etag) return null;
        return { title: path, url: "https://example.org/" + path };
      },
    };
  }
  const a = library("a"),
    b = library("b"),
    c = library("c");
  const options = {
    db,
    library: a,
    models,
    knowledgeGraph: true,
    authorize: async () => true,
    allowText: async ({ drive }: { drive: string }, text: string) => excluded !== drive + "/" + text,
  };
  async function sync(library: Library) {
    const worker = companyBrain({ ...options, library });
    await worker.syncPage();
    for (let i = 0; i < 180; i++) if ((await worker.indexNext()) === "idle") return;
    assert.fail("worker stalled");
  }
  for (const lib of [a, b, c]) await sync(lib);
  let authority: Record<string, Authority> = { b: "authoritative" };
  const config = {
    ...options,
    linkedLibraries: [b],
    conflictResolution: {
      authority: async ({ drive }: { drive: string }) => authority[drive] ?? ("reference" as const),
    },
  };
  const brain = companyBrain(config);
  const memory = () =>
    assignmentMemory({
      db,
      chat: { tenant, actor, conversation: "personal" },
      authorize: async () => true,
      allowText: async () => true,
    });
  const start = (activity: string, q = question) =>
    memory().start(
      activity,
      { objective: "Read the evidence", constraints: [], purpose: "test", completionCheck: "Check the page" },
      null,
      { drive: "a", question: q },
    );
  await t.test(
    "link only the host's authorised same-tenant libraries, merge by stable ID and retain both citations",
    async () => {
      assert.throws(
        () => companyBrain({ ...config, linkedLibraries: [{ ...b, tenant: "other" }] }),
        /Invalid linked/,
      );
      assert.throws(() => companyBrain({ ...config, linkedLibraries: [a] }), /Invalid linked/);
      const edges = await brain.relationships(request, project);
      assert.equal(edges.length, 2);
      assert.deepEqual(
        edges.find((e) => e.subject.id === "ID-101")!.evidence.map((c) => c.title),
        ["a/person", "b/person"],
      );
      assert.equal(edges.find((e) => e.predicate === "applies_to")?.subject.id, "DEC-19");
      assert.equal((await companyBrain(options).relationships(request, project)).length, 1);
      assert.ok(!inspected.some((s) => s.startsWith("c/")));
      blocked = "b/person/peer";
      const shared = (await brain.relationships(request, project)).find((e) => e.subject.id === "ID-101")!;
      assert.deepEqual(
        shared.evidence.map((c) => c.title),
        ["a/person"],
      );
      blocked = "";
    },
  );
  await t.test(
    "one current authority beats duplicate references across sources in English and Arabic",
    async () => {
      for (const q of [question, "ما قيمة الثابت RRF-٦٠؟"]) {
        const result = await brain.ask(request, q);
        assert.equal(result.status, "answered");
        assert.equal(result.claims[0]!.citation.title, "b/record");
        assert.equal(result.resolution?.preferred[0]?.title, "b/record");
        assert.equal(compared.at(-1)!.filter((t) => t === oldText).length, 1);
        assert.ok(!generated.at(-1)!.includes(oldText));
        assert.ok(!compared.at(-1)!.some((text) => text.includes("unlinked")));
      }
    },
  );
  await t.test(
    "a tie returns only the conflicting citations and keeps the assignment open for a permitted retry",
    async () => {
      const task = await start("tie");
      const before = generated.length;
      for (const asserted of ["reference", "authoritative"] as const) {
        authority = { a: asserted, b: asserted };
        const result = await brain.askAssignment(memory(), task);
        assert.equal(result.status, "conflict");
        assert.deepEqual(result.citations.map((c) => c.quote).sort(), [oldText, currentText]);
        assert.ok(result.citations.every((c) => c.page === 1 && c.version === "v1"));
        assert.equal((await memory().resume(task.id)).checkedAt, null);
      }
      assert.equal(generated.length, before);
      authority = { b: "authoritative" };
      assert.equal((await brain.askAssignment(memory(), task)).status, "answered");
      assert.equal((await brain.assignmentCitations(memory(), task))[0]?.title, "b/record");
    },
  );
  await t.test("never let content policy, withdrawal or a hidden file cause a visible conflict", async () => {
    const before = compared.length;
    authority = { a: "withdrawn", b: "authoritative" };
    assert.equal((await brain.ask(request, question)).status, "answered");
    assert.equal(compared.length, before);
    assert.deepEqual(generated.at(-1), [currentText]);
    authority = {};
    blocked = "b/record/peer";
    assert.deepEqual(await brain.ask(request, question), withheld);
    assert.ok(!compared.at(-1)!.includes(currentText));
    blocked = "";
    excluded = "b/" + currentText;
    const calls = compared.length;
    assert.deepEqual(await brain.ask(request, question), withheld);
    assert.equal(compared.length, calls);
    excluded = "";
    authority = { b: "authoritative" };
  });
  await t.test(
    "check secondary read and model grants and reject missing or malformed comparisons",
    async () => {
      const blockedLibrary = companyBrain({ ...config, authorize: async (scope) => scope.drive !== "b" });
      assert.ok(
        !(await blockedLibrary.relationships(request, project)).some((e) => e.predicate === "applies_to"),
      );
      const before = generated.length;
      const denied = companyBrain({
        ...config,
        authorize: async (scope, action) => scope.drive !== "b" || action !== "compare",
      });
      await assert.rejects(denied.ask(request, question), /denied/);
      let approvals = 0;
      const expired = companyBrain({
        ...config,
        models: { ...models, compare: async () => assert.fail("revoked model grant reached comparison") },
        authorize: async (scope, action) => scope.drive !== "b" || action !== "generate" || ++approvals === 1,
      });
      await assert.rejects(expired.ask(request, question), /denied/);
      for (const verdicts of [null, [], ["compatible"], ["authoritative", "compatible", "compatible"]]) {
        const invalid = companyBrain({ ...config, models: { ...models, compare: async () => verdicts } });
        assert.deepEqual(await invalid.ask(request, question), withheld);
      }
      assert.deepEqual(
        await companyBrain({ ...config, models: { ...models, compare: undefined } }).ask(request, question),
        withheld,
      );
      assert.equal(generated.length, before);
    },
  );
  await t.test("authority, audience access and document versions must survive the comparison", async () => {
    for (const action of [
      () => (authority = {}),
      () => (blocked = "b/record/peer"),
      () => (newVersion = "v2"),
    ]) {
      const subject = companyBrain({
        ...config,
        models: {
          ...models,
          compare: async (...args) => {
            action();
            return models.compare!(...args);
          },
          generate: async () => assert.fail("stale evidence reached the answer model"),
        },
      });
      assert.deepEqual(await subject.ask(request, question), withheld);
      authority = { b: "authoritative" };
      blocked = "";
      newVersion = "v1";
    }
  });
  await t.test(
    "directory enrichment requires a selected scope and a single identical delegated match per reader",
    async () => {
      const identity = { id: "object-1", displayName: "Directory test label", employeeId: "ID-101" };
      let mode = "ok";
      const readers: string[] = [];
      const directory = entraDirectory(
        {
          tenant,
          resource: "directory",
          authorize: async (r, id) => r.actor === actor && id === identity.employeeId && mode !== "denied",
          delegated: async (reader) => {
            readers.push(reader);
            return reader;
          },
        },
        async (url, init) => {
          const target = new URL(String(url));
          assert.equal(target.origin, "https://graph.microsoft.com");
          assert.equal(target.pathname, "/v1.0/users");
          assert.equal(target.searchParams.get("$select"), "id,employeeId,displayName");
          assert.equal(target.searchParams.get("$filter"), "employeeId eq 'ID-101'");
          assert.equal(target.searchParams.get("$top"), "2");
          assert.equal(init?.redirect, "error");
          const peer = new Headers(init?.headers).get("Authorization") === "Bearer peer";
          if (mode === "revoked" && peer) return new Response(null, { status: 403 });
          if (mode === "ambiguous") return Response.json({ value: [identity, identity] });
          if (mode === "partial") return Response.json({ value: [identity], "@odata.nextLink": "more" });
          if (mode === "mismatch" && peer) return Response.json({ value: [{ ...identity, id: "object-2" }] });
          if (mode === "wrong-id") return Response.json({ value: [{ ...identity, employeeId: "ID-10" }] });
          if (mode === "remove") blocked = "b/person/peer";
          return Response.json({ value: [identity] });
        },
      );
      assert.throws(
        () => companyBrain({ ...config, directory: { ...directory, tenant: "other" } }),
        /directory scope/,
      );
      const reader = companyBrain({ ...config, directory });
      const get = async () =>
        (await reader.relationships(request, project)).find((e) => e.subject.id === "ID-101")!.subject;
      assert.equal((await get()).directory, undefined);
      assert.equal(readers.length, 0);
      const connected = await run({
        action: "save",
        source: "entra",
        resources: ["directory"],
        revision: "initial",
      });
      assert.equal(connected.kind, "list");
      const matched = await get();
      assert.equal(matched.label, person);
      assert.deepEqual(matched.directory, {
        objectId: identity.id,
        source: "entra",
        displayName: identity.displayName,
        employeeId: identity.employeeId,
      });
      assert.deepEqual(readers, [actor, "peer"]);
      for (mode of ["denied", "revoked", "ambiguous", "partial", "mismatch", "wrong-id"])
        assert.equal((await get()).directory, undefined, mode);
      mode = "remove";
      assert.deepEqual(await reader.relationships(request, project), []);
      blocked = "";
      mode = "ok";
      const review = await run({
        action: "disconnect",
        source: "entra",
        revision: connected.rows.find((row) => row.source === "entra")!.revision,
      });
      assert.equal(review.kind, "review");
      const during = companyBrain({
        ...config,
        directory: {
          ...directory,
          lookup: async (id, reader) => {
            await run({ action: "confirm", source: "entra", token: review.token });
            return directory.lookup(id, reader);
          },
        },
      });
      assert.ok(!(await during.relationships(request, project)).some((e) => e.subject.directory));
      const before = readers.length;
      assert.equal((await get()).directory, undefined);
      assert.equal(await directory.lookup("ID-101' or true", actor), null);
      assert.equal(readers.length, before);
      const stored = await db.query("SELECT subject_label FROM brain_relationships");
      assert.ok(!JSON.stringify(stored.rows).includes(identity.displayName));
    },
  );
  await t.test(
    "no policy leaves disagreements unresolved and withdrawn records are absent from graph lookups",
    async () => {
      const noPreference = companyBrain({ ...options, linkedLibraries: [b] });
      const unresolved = await noPreference.ask(request, "ما قيمة الثابت RRF-٦٠؟");
      assert.equal(unresolved.status, "conflict");
      assert.match(unresolved.message, /المصادر/);
      authority.b = "withdrawn";
      const visible = await brain.relationships(request, project);
      assert.equal(visible.length, 1);
      assert.deepEqual(
        visible[0]?.evidence.map((p) => p.title),
        ["a/person"],
      );
      authority.b = "authoritative";
    },
  );
  await t.test(
    "an explicit record finds the governing source even behind 64 copies from another library",
    async () => {
      for (let i = 0; i < 64; i++) docs.a!["archive" + i] = oldText;
      await sync(a);
      const result = await brain.ask(request, question);
      assert.equal(result.status, "answered");
      assert.equal(result.claims[0]!.citation.title, "b/record");
      assert.equal(result.resolution?.reason, "authoritative_source");
      assert.ok(!generated.at(-1)!.includes(oldText));
    },
  );
  await t.test(
    "automatic citation links can cross library boundaries, survive pause and disappear on admin withdrawal",
    async () => {
      const task = await start("cross", "What is the reciprocal rank setting?");
      const result = await brain.askAssignment(memory(), task);
      assert.equal(result.status, "answered");
      assert.equal(result.claims[0]?.citation.title, "b/record");
      assert.equal(result.claims[0]?.citation.via?.source.title, "a/guide");
      const paused = await memory().change(task, "pause", { kind: "wait", reason: "Review" });
      const reopen = () => brain.assignmentCitations(memory(), paused);
      assert.equal((await reopen())[0]?.via?.source.title, "a/guide");
      blocked = "b/record/reader";
      assert.deepEqual(await reopen(), []);
      blocked = "";
      authority.b = "withdrawn";
      assert.deepEqual(await reopen(), []);
      authority.b = "reference";
      assert.deepEqual(await reopen(), []);
      authority.b = "authoritative";
      assert.equal((await reopen())[0]?.title, "b/record");
      const preview = await run({ action: "save", source: "sharepoint", revision, resources: ["a", "c"] });
      assert.equal(preview.kind, "review");
      assert.equal(preview.assignments, 2);
      const during = companyBrain({
        ...config,
        models: {
          ...models,
          compare: async (...args) => {
            await run({ action: "confirm", source: "sharepoint", token: preview.token });
            return models.compare!(...args);
          },
          generate: async () => assert.fail("disconnected source reached generation"),
        },
      });
      assert.deepEqual(await during.ask(request, question), withheld);
      assert.equal((await memory().resume(task.id)).sourceWithdrawn, true);
      const stored = await db.query(
        "SELECT evidence,evidence_origins,evidence_drives,evidence_preferred FROM assignment_revisions WHERE assignment=$1",
        [task.id],
      );
      assert.ok(
        stored.rows.every(
          (r) =>
            JSON.stringify(r) ===
            JSON.stringify({
              evidence: [],
              evidence_origins: {},
              evidence_drives: [],
              evidence_preferred: [],
            }),
        ),
      );
      assert.ok(!(await brain.relationships(request, project)).some((e) => e.predicate === "applies_to"));
    },
  );
});
