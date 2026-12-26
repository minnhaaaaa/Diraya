import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  sourceManagement,
  type Library,
  type Models,
  type Request,
} from "../src/index.ts";
import { rank } from "../src/db.ts";
import { pdf } from "./pdf.ts";

// Public implementation facts and test-only record codes. The cited PDF is
// deliberately outside both top-60 lists unless the question names the ID.
const question = "What is the reciprocal rank setting?";
const origin = "The reciprocal rank setting is in RRF-2026-07. See RRF-2026-07.";
const detail = "RRF-2026-07 specifies a constant of 60.";
const request: Request = {
  actor: "reader",
  audience: ["reader"],
  assignment: "test",
  assignmentRevision: "1",
  purpose: "test",
};
const group = { ...request, audience: ["reader", "peer"] };
const withheld = { status: "insufficient_evidence" };

test("permission-aware record relationships in the Company Brain", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  await t.test(
    "deduplicate exact IDs across digit shapes and reject partial codes, dates, paths and ordinary prose",
    async () => {
      const references = async (text: string) =>
        (await db.query<{ ids: string[] }>("SELECT brain_record_ids($1) AS ids", [text])).rows[0]!.ids;
      assert.deepEqual(await references("RRF-2026-07, RRF‑٢٠٢٦‑٠٧. RRF-۲۰۲۶-۰۷."), ["RRF-2026-07"]);
      assert.deepEqual(await references("سجل-١٢٣، سجل-123 وسجل آخر."), ["سجل-123"]);
      assert.deepEqual(await references("RRF-07 RRF-70 RRF-7"), ["RRF-07", "RRF-7", "RRF-70"]);
      assert.deepEqual(
        await references(
          "2026-12-26 release-123 A-2 aRRF-12 RRF-12A RRF-12.3 RRF-12-note https://example.org/RRF-12",
        ),
        [],
      );
    },
  );

  const books = new Map([
    ["index", [origin]],
    ["pages", Array.from({ length: 64 }, (_, i) => "Retrieval test passage " + (i + 1) + ".")],
    ["details", ["Implementation notes.", detail]],
    ["different", ["RRF-2026-070 has an extra digit."]],
  ]);
  const versions = new Map([...books.keys()].map((k) => [k, "v1"]));
  let forbidden = "",
    excluded = "",
    changedTitle = false;
  const inspected = new Set<string>();
  const library: Library = {
    tenant: "one",
    drive: "approved",
    changes: async () => ({
      cursor: "next",
      more: false,
      changes: [...versions].map(([item, etag]) =>
        books.has(item) ? { item, etag } : { item, deleted: true as const },
      ),
    }),
    isCurrent: async (f) => books.has(f.item) && versions.get(f.item) === f.etag,
    download: async (file) => pdf(...books.get(file.item)!),
    inspect: async (file, reader) => {
      inspected.add(file.item + "/" + reader);
      if (!(await library.isCurrent(file)) || forbidden === file.item + "/" + reader) return null;
      return {
        title: changedTitle && reader === "peer" && file.item === "details" ? "other" : file.item,
        url: "https://example.org/" + file.item,
      };
    },
  };
  const modelInputs: string[][] = [];
  let verifications = 0;
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts, kind) =>
      texts.map((text) =>
        kind === "query" || text === origin ? [1, 0] : text.startsWith("Retrieval test") ? [0, 1] : [-1, 0],
      ),
    generate: async (q, pages) => {
      modelInputs.push(pages.map((p) => p.text));
      const hit = pages.find((p) => p.text === detail);
      return hit
        ? [
            {
              evidence: hit.id,
              quote: hit.text,
              statement: q.startsWith("ما") ? "قيمة الثابت هي 60." : "The constant is 60.",
            },
          ]
        : [];
    },
    verify: async () => {
      verifications++;
      return [true];
    },
  };
  const options = {
    db,
    library,
    models,
    authorize: async () => true,
    allowText: async (_: unknown, text: string) => !excluded || !text.includes(excluded),
  };
  const brain = companyBrain(options);
  const index = async () => {
    await brain.syncPage();
    while ((await brain.indexNext()) !== "idle") {}
  };
  await brain.connect();
  await index();
  const via = {
    recordId: "RRF-2026-07",
    source: { title: "index", url: "https://example.org/index", page: 1, version: "v1", partial: false },
  };
  const page = {
    title: "details",
    url: "https://example.org/details",
    page: 2,
    version: "v1",
    partial: false,
  };

  await t.test(
    "follow one permitted record to a page missing from both rankings and cite the two original versions",
    async () => {
      const scope = await db.query<{ generation: string }>("SELECT generation FROM brain_sources");
      const { lists } = await rank(db, scope.rows[0]!.generation, question, [1, 0]);
      assert.ok(lists.flat().every((p) => p.item !== "details"));
      const result = await brain.ask(group, question);
      assert.equal(result.status, "answered");
      assert.deepEqual(result.claims[0]!.citation, { ...page, quote: detail, via });
      const shown = modelInputs.at(-1)!;
      assert.equal(shown.length, 6);
      assert.equal(shown.filter((x) => x === detail).length, 1);
      assert.ok(!shown.some((x) => x.includes("extra digit")));
      assert.ok(inspected.has("index/peer") && inspected.has("details/peer"));
      assert.equal(verifications, 1);
    },
  );
  await t.test(
    "find an English page from a right-to-left PDF with Arabic digits in its reference",
    async () => {
      const arabic = companyBrain({
        ...options,
        library: {
          ...library,
          drive: "arabic",
          download: async (f) =>
            f.item === "index" ? pdf("مرجع الترتيب في دراية RRF-٢٠٢٦-٠٧") : library.download(f),
        },
        models: {
          ...models,
          embed: async (texts, kind) =>
            models.embed(
              texts.map((s) => (s.includes("الترتيب") ? origin : s)),
              kind,
            ),
        },
      });
      await arabic.connect();
      await arabic.syncPage();
      while ((await arabic.indexNext()) !== "idle") {}
      const result = await arabic.ask(group, "ما قيمة ثابت الترتيب في دراية؟");
      assert.equal(result.status, "answered");
      assert.equal(result.claims[0]!.statement, "قيمة الثابت هي 60.");
      assert.deepEqual(result.claims[0]!.citation, { ...page, quote: detail, via });
      assert.ok(modelInputs.at(-1)![0]!.includes("RRF-٢٠٢٦-٠٧"));
    },
  );
  await t.test(
    "Arabic exact lookup remains independent of a restricted document mentioning the same ID",
    async () => {
      forbidden = "index/peer";
      const answer = await brain.ask(group, "ما قيمة الثابت في RRF-٢٠٢٦-٠٧؟");
      assert.equal(answer.status, "answered");
      assert.deepEqual(answer.claims[0]!.citation, { ...page, quote: detail });
      assert.equal(modelInputs.at(-1)![0], detail);
      assert.ok(!modelInputs.at(-1)!.includes(origin));
      forbidden = "";
    },
  );
  await t.test(
    "a hidden origin cannot lead to a visible page and a hidden destination never reaches generation",
    async () => {
      for (const hidden of ["index/peer", "details/peer", "details/reader"]) {
        forbidden = hidden;
        inspected.clear();
        const before = modelInputs.length;
        assert.deepEqual(await brain.ask(group, question), withheld);
        assert.equal(modelInputs.length, before + 1);
        assert.ok(!modelInputs.at(-1)!.includes(detail));
        if (hidden === "index/peer") {
          assert.ok(!inspected.has("details/reader"));
          assert.ok(!modelInputs.at(-1)!.includes(origin));
        }
      }
      forbidden = "";
      changedTitle = true;
      assert.deepEqual(await brain.ask(group, question), withheld);
      assert.ok(!modelInputs.at(-1)!.includes(detail));
      changedTitle = false;
      excluded = detail;
      assert.deepEqual(await brain.ask(group, question), withheld);
      assert.ok(!modelInputs.at(-1)!.includes(detail));
      excluded = "";
    },
  );
  await t.test("missing or restricted record IDs cannot fall back to a near match", async () => {
    const before = modelInputs.length;
    assert.deepEqual(await brain.ask(group, "What is RRF-2026-7?"), withheld);
    forbidden = "different/peer";
    assert.deepEqual(await brain.ask(group, "What is RRF-2026-070?"), withheld);
    assert.deepEqual(await brain.ask(group, "Compare RRF-2026-07 and RRF-2026-070."), withheld);
    forbidden = "";
    assert.equal(modelInputs.length, before);
  });
  await t.test("a matching record alone cannot pass the claim verifier", async () => {
    const skeptical = companyBrain({ ...options, models: { ...models, verify: async () => [false] } });
    assert.deepEqual(await skeptical.ask(request, question), withheld);
  });
  await t.test("stop on changes at generation, verification and release", async () => {
    for (const stage of ["generate", "verify", "release", "policy"]) {
      let gates = 0,
        drafts = 0,
        reviews = 0;
      const subject = companyBrain({
        ...options,
        authorize: async (_, action) => {
          if (action === "generate" && ++gates === 2 && stage === "generate") forbidden = "details/peer";
          return true;
        },
        models: {
          ...models,
          generate: async (q, pages) => {
            drafts++;
            if (stage === "verify") forbidden = "index/reader";
            if (stage === "policy") excluded = detail;
            return models.generate(q, pages);
          },
          verify: async () => {
            reviews++;
            if (stage === "release") forbidden = "details/peer";
            return [true];
          },
        },
      });
      assert.deepEqual(await subject.ask(group, question), withheld, stage);
      assert.equal(drafts, stage === "generate" ? 0 : 1);
      assert.equal(reviews, stage === "release" ? 1 : 0);
      forbidden = excluded = "";
    }
  });
  await t.test(
    "the same drive or record ID in another organisation or library cannot supply a related page",
    async () => {
      for (const scope of [
        { tenant: "other", drive: "approved" },
        { tenant: "one", drive: "other" },
      ]) {
        const other = companyBrain({
          ...options,
          library: {
            ...library,
            ...scope,
            changes: async () => ({
              cursor: "private",
              more: false,
              changes: [{ item: "index", etag: "v1" }],
            }),
          },
        });
        await other.connect();
        await other.syncPage();
        assert.equal(await other.indexNext(), "indexed");
        inspected.clear();
        assert.deepEqual(await other.ask(group, question), withheld);
        assert.deepEqual(modelInputs.at(-1), [origin]);
        assert.ok(!inspected.has("details/reader"));
      }
    },
  );

  const memory = () =>
    assignmentMemory({
      db,
      chat: { tenant: library.tenant, actor: request.actor, conversation: "personal" },
      authorize: async () => true,
      allowText: async () => true,
    });
  const task = await memory().start(
    "open",
    { objective: "Read the reference", purpose: "test", completionCheck: "Check the page", constraints: [] },
    null,
    { question, drive: library.drive },
  );
  await t.test(
    "carry only opaque keys across pause and recovery and recheck both ends on every read",
    async () => {
      assert.equal((await brain.askAssignment(memory(), task)).status, "answered");
      const paused = await memory().change(task, "pause", { kind: "wait", reason: "Waiting for review" });
      const stored = await db.query(
        "SELECT evidence,evidence_origins FROM assignment_revisions WHERE assignment=$1",
        [task.id],
      );
      assert.equal(stored.rows.length, 2);
      assert.doesNotMatch(JSON.stringify(stored.rows), /RRF-|example.org|details|constant/);
      const restored = await memory().fromActivity("open");
      assert.equal(restored.revision, paused.revision);
      assert.deepEqual(await brain.assignmentCitations(memory(), restored), [{ ...page, via }]);
      for (const end of ["index", "details"]) {
        forbidden = end + "/reader";
        assert.deepEqual(await brain.assignmentCitations(memory(), restored), []);
      }
      forbidden = "";
      excluded = origin;
      assert.deepEqual(await brain.assignmentCitations(memory(), restored), []);
      excluded = "";
    },
  );
  await t.test("replace and delete a reference without reviving a previously checked link", async () => {
    const restored = await memory().resume(task.id);
    versions.set("index", "v2");
    assert.deepEqual(await brain.assignmentCitations(memory(), restored), []);
    books.set("index", [origin.replaceAll("RRF-2026-07", "RRF-2026-08")]);
    await index();
    assert.deepEqual(await brain.ask(group, question), withheld);
    assert.ok(!modelInputs.at(-1)!.includes(detail));
    versions.set("index", "v3");
    books.set("index", [origin]);
    await index();
    const fresh = await brain.ask(group, question);
    assert.equal(fresh.status, "answered");
    assert.equal(fresh.claims[0]!.citation.via?.source.version, "v3");
    assert.deepEqual(await brain.assignmentCitations(memory(), restored), []);
    books.delete("details");
    await index();
    assert.deepEqual(await brain.ask(group, question), withheld);
    assert.ok(!modelInputs.at(-1)!.includes(detail));
  });
  await t.test("disconnect clears both the citation and its origin from all saved revisions", async () => {
    const admin = sourceManagement({
      db,
      admin: { tenant: library.tenant, actor: "admin" },
      connectors: {},
      models,
      authorize: async () => true,
      reconcile: async () => {},
    });
    const source = "sharepoint";
    const review = await admin.run({ action: "disconnect", source, revision: "initial" });
    assert.equal(review.kind, "review");
    await admin.run({ action: "confirm", source, token: review.token });
    const rows = await db.query(
      "SELECT evidence,evidence_origins,source_withdrawn FROM assignment_revisions WHERE assignment=$1",
      [task.id],
    );
    assert.equal(rows.rows.length, 2);
    for (const row of rows.rows)
      assert.deepEqual(row, { evidence: [], evidence_origins: {}, source_withdrawn: true });
    await assert.rejects(brain.assignmentCitations(memory(), await memory().resume(task.id)), /unavailable/);
  });
});
