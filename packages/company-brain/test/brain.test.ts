import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { companyBrain, type Library, type Models, type Request } from "../src/index.ts";
import { ExpiredCursor } from "../src/sharepoint.ts";
import { terms } from "../src/ranking.ts";

// This isolated test document is constructed in memory and processed by real Poppler.
function pdf(text: string) {
  const stream = "BT /F1 14 Tf 24 100 Td (" + text + ") Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let data = "%PDF-1.4\n";
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (const [i, obj] of objects.entries()) {
    xref += String(data.length).padStart(10, "0") + " 00000 n \n";
    data += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return Buffer.from(
    data + xref + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + data.length + "\n%%EOF",
  );
}

const user: Request = { actor: "a", audience: ["a"], assignment: "one", purpose: "test" };
const group = { ...user, audience: ["a", "b"] };
const noAnswer = { status: "insufficient_evidence" };

test("hybrid retrieval across real PostgreSQL, pgvector and PDF extraction", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await db.exec(schema);
  await db.exec(schema);
  const docs = new Map([
    ["a", "Alpha"],
    ["b", "Beta"],
    ["c", "Gamma"],
  ]);
  let version = "v1",
    revoked = false,
    expired = false;
  let calls = 0;
  const library: Library = {
    tenant: "org",
    drive: "drive",
    async changes() {
      if (expired) throw new ExpiredCursor();
      return {
        more: false,
        cursor: "next",
        changes: [...docs.keys()].map((item) => ({ item, etag: version })),
      };
    },
    async isCurrent(f) {
      return f.etag === version;
    },
    async download(f) {
      return pdf(docs.get(f.item)!);
    },
    async inspect(f, reader) {
      if (revoked || f.etag !== version || (reader === "b" && f.item !== "a")) return null;
      return { title: f.item, url: "https://example.org/" + f.item };
    },
  };
  const seen: string[][] = [];
  const models: Models = {
    space: "test",
    dimensions: 2,
    async embed(values) {
      // Exact search favours Alpha. Cosine search favours Beta.
      return values.map((x) => (x === "Alpha" ? [0, 1] : x === "Gamma" ? [-1, 0] : [1, 0]));
    },
    async verify(_, claims) {
      return claims.map(() => true);
    },
    async generate(_, evidence) {
      calls++;
      seen.push(evidence.map((p) => p.text));
      return [{ statement: "result", evidence: 1, quote: evidence[0]!.text }];
    },
  };
  const options = { db, library, models, authorize: async () => true, allowText: async () => true };
  const brain = companyBrain(options);
  await brain.connect();
  await brain.syncPage();
  for (const item of docs.keys()) assert.equal(await brain.indexNext(), "indexed", item);
  await t.test(
    "English keyword and cosine results fuse by chunk. Arabic tokens survive SQL search",
    async () => {
      const result = await brain.ask(user, "Alpha?");
      assert.equal(result.status, "answered");
      assert.equal(result.claims[0]!.citation.quote, "Alpha");
      assert.equal(result.claims[0]!.citation.page, 1);
      assert.equal(result.claims[0]!.citation.version, "v1");
      assert.equal(seen[0]![1], "Beta");
      await brain.ask(user, "مرادف");
      assert.equal(seen[1]![0], "Beta");
      const arabic = await db.query<{ matched: boolean }>(
        "SELECT to_tsvector('english',$1) @@ to_tsquery('english',$2) AS matched",
        [terms("دليل الإجازات").join(" "), terms("الاجازات").join(" ")],
      );
      assert.equal(arabic.rows[0]?.matched, true);
    },
  );

  await t.test("restrict a shared answer to the intersection of live readers", async () => {
    await brain.ask(group, "Beta");
    assert.deepEqual(seen.at(-1), ["Alpha"]);
    const before = calls;
    revoked = true;
    assert.deepEqual(await brain.ask(group, "Alpha"), noAnswer);
    revoked = false;
    assert.equal(calls, before);
  });

  await t.test("deny missing policy, forged citation, invented quote and mid-call revocation", async () => {
    await assert.rejects(companyBrain({ ...options, authorize: async () => false }).ask(user, "x"), /denied/);
    const unsupported = companyBrain({ ...options, models: { ...models, verify: async () => [false] } });
    assert.deepEqual(await unsupported.ask(user, "Alpha?"), noAnswer);
    for (const [evidence, quote] of [
      [7, "Alpha"],
      [1, "invented"],
    ] as const) {
      const invalid = companyBrain({
        ...options,
        models: { ...models, generate: async () => [{ statement: "claim", evidence, quote }] },
      });
      assert.deepEqual(await invalid.ask(user, "Alpha?"), noAnswer);
    }
    const race = companyBrain({
      ...options,
      models: {
        ...models,
        async generate(q, p) {
          revoked = true;
          return models.generate(q, p);
        },
      },
    });
    assert.deepEqual(await race.ask(user, "Alpha?"), noAnswer);
    revoked = false;
  });

  await t.test(
    "withhold a whole answer when one qualifier fails or source access changes during verification",
    async () => {
      const incomplete = companyBrain({
        ...options,
        models: {
          ...models,
          generate: async () => [
            { statement: "claim", evidence: 1, quote: "Alpha" },
            { statement: "unsupported qualification", evidence: 1, quote: "Alpha" },
          ],
          verify: async () => [true, false],
        },
      });
      assert.deepEqual(await incomplete.ask(user, "Alpha?"), noAnswer);
      const race = companyBrain({
        ...options,
        models: {
          ...models,
          verify: async () => {
            revoked = true;
            return [true];
          },
        },
      });
      assert.deepEqual(await race.ask(user, "Alpha?"), noAnswer);
      revoked = false;
    },
  );
  await t.test("isolate identical drive and item IDs across organisations and embedding spaces", async () => {
    const other = companyBrain({ ...options, library: { ...library, tenant: "second" } });
    await other.connect();
    assert.deepEqual(await other.ask(user, "Alpha?"), noAnswer);
    await other.disconnect();
    assert.equal((await brain.ask(user, "Alpha?")).status, "answered");
    await assert.rejects(
      companyBrain({ ...options, models: { ...models, space: "changed" } }).ask(user, "x"),
      /Reindex/,
    );
  });

  await t.test("no duplicate indexing, stale replies, or unapproved text after updates", async () => {
    await brain.syncPage();
    assert.equal(await brain.indexNext(), "idle");
    version = "v2";
    assert.deepEqual(await brain.ask(user, "Alpha?"), noAnswer);
    await brain.syncPage();
    assert.deepEqual(await brain.ask(user, "Alpha?"), noAnswer);
    const blocked = companyBrain({ ...options, allowText: async () => false });
    assert.equal(await blocked.indexNext(), "unreadable");
    assert.equal(await brain.indexNext(), "indexed");
    const removed = companyBrain({
      ...options,
      library: {
        ...library,
        changes: async () => ({ changes: [{ item: "b", deleted: true }], cursor: "deleted", more: false }),
      },
    });
    await removed.syncPage();
    assert.deepEqual(await brain.ask(user, "Beta"), noAnswer);
  });

  await t.test("expired cursor clears old records. Disconnect invalidates in-flight work", async () => {
    expired = true;
    assert.equal((await brain.syncPage()).reset, true);
    expired = false;
    assert.equal(await brain.indexNext(), "idle");
    await brain.syncPage();
    const race = companyBrain({
      ...options,
      models: {
        ...models,
        async embed(values, kind) {
          await brain.disconnect();
          await brain.connect();
          return models.embed(values, kind);
        },
      },
    });
    assert.equal(await race.indexNext(), "stale");
    assert.deepEqual(await brain.ask(user, "Alpha"), noAnswer);
    await brain.disconnect();
    await assert.rejects(brain.syncPage(), /disconnected/);
  });
});
