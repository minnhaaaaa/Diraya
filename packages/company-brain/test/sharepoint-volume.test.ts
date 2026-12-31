import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { companyBrain, sharePoint } from "../src/index.ts";
import { pdf } from "./pdf.ts";

test("SharePoint filters 1,002 pages, checks 101 readers and refuses a stale citation", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));

  const audience = Array.from({ length: 101 }, (_, n) => "reader" + n);
  const group = { actor: audience[0]!, audience, assignment: "a", assignmentRevision: "1", purpose: "work" };
  const host = "test.sharepoint.com";
  const delta = "https://graph.microsoft.com/v1.0/drives/docs/root/delta";
  const files = ["a", "b", "c", "shared", "private"];
  const question = "What is the review date for CYCLE-8701?";
  let version = "v1", withdraw = true, replace = false;
  const fact = () => "CYCLE-8701 review date is " + (version === "v1" ? "12 May." : "16 May.");
  const pages = (id: string) => {
    if (id === "private") return pdf("CYCLE-8701 private review date is 14 May.");
    const offset = files.indexOf(id) * 250;
    const noise = Array.from({ length: 250 }, (_, n) => "CYCLE-" + (offset + n) + " review date is 13 May.");
    return id === "shared" ? pdf(...noise, fact()) : pdf(...noise);
  };
  const reads: string[] = [];
  let pending = 0, peak = 0;
  const library = sharePoint({ tenant: "org", drive: "docs" }, host, {
    service: async () => "index",
    delegated: async (_, reader) => reader,
  }, async (input, init) => {
    const url = new URL(String(input));
    const token = new Headers(init?.headers).get("authorization");
    const metadata = (id: string) => ({
      id, name: id + ".pdf", eTag: id === "shared" ? version : "v1",
      webUrl: "https://" + host + "/" + id + ".pdf", file: { mimeType: "application/pdf" },
    });
    if (url.href.startsWith(delta)) {
      assert.equal(token, "Bearer index");
      const changed = url.search ? ["shared"] : files;
      return Response.json({ value: changed.map(metadata), "@odata.deltaLink": delta + "?cursor=" + version });
    }
    const id = url.pathname.split("/")[5]!;
    assert.ok(files.includes(id));
    if (url.pathname.endsWith("/content")) {
      assert.equal(token, "Bearer index");
      return new Response(new Uint8Array(pages(id)));
    }
    if (token !== "Bearer index") {
      const reader = token!.slice("Bearer ".length);
      assert.ok(audience.includes(reader));
      if (id === "private") {
        assert.equal(reader, group.actor, "do not involve peers after the requester was denied");
        return new Response(null, { status: 403 });
      }
      assert.equal(id, "shared", "unrelated files must be filtered before delegated requests");
      reads.push(reader);
      peak = Math.max(++pending, peak);
      await new Promise<void>(resolve => setImmediate(resolve));
      pending--;
      if (withdraw && reader === audience.at(-1)) return new Response(null, { status: 403 });
    }
    return Response.json(metadata(id));
  });
  let generations = 0;
  const brain = companyBrain({
    db, library, authorize: async () => true, allowText: async () => true,
    models: {
      space: "test", dimensions: 2,
      // Embeddings deliberately tie. The explicit record must beat a thousand lookalikes.
      embed: async texts => texts.map(() => [1, 0]),
      generate: async (_, evidence) => {
        generations++;
        assert.deepEqual(evidence, [{ id: 1, text: fact() }]);
        return [{ statement: fact(), evidence: 1, quote: fact() }];
      },
      verify: async () => {
        if (replace) version = "v2";
        return [true];
      },
    },
  });
  await brain.connect();
  await brain.syncPage();
  for (const file of files) assert.equal(await brain.indexNext(), "indexed", file);
  assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM brain_chunks")).rows, [{ n: 1002 }]);

  const denied = { status: "insufficient_evidence" };
  assert.deepEqual(await brain.ask(group, question), denied);
  assert.equal(generations, 0);
  assert.deepEqual(reads, audience);
  assert.equal(peak, 5, "check peers concurrently within the five-request limit");
  withdraw = false;
  async function checkAnswer() {
    const answer = await brain.ask(group, question);
    assert.equal(answer.status, "answered");
    assert.deepEqual(answer.claims[0]?.citation, {
      title: "shared.pdf", url: "https://" + host + "/shared.pdf",
      version, page: 251, quote: fact(), partial: false,
    });
  }
  await checkAnswer();
  replace = true;
  assert.deepEqual(await brain.ask(group, question), denied);
  assert.equal(version, "v2");
  assert.deepEqual(await brain.ask(group, question), denied);
  assert.equal(generations, 2);
  await brain.syncPage();
  assert.deepEqual(await brain.ask(group, question), denied);
  assert.equal(await brain.indexNext(), "indexed");
  await checkAnswer();
  assert.equal(peak, 5);
});
