import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { assignmentMemory, companyBrain, type Library, type Models, type PrivateChat } from "../src/index.ts";
import { pdf } from "./pdf.ts";

const chat = { tenant: "tenant", actor: "reader", conversation: "personal" };
const brief = {
  objective: "Check Diraya's retrieval settings.",
  constraints: ["اقتبس الصفحة", "Read only"],
  completionCheck: "Open the relevant page.",
  purpose: "retrieval review",
};
const question = "What constant does Diraya use for reciprocal rank fusion?";
const ask = { kind: "ask", drive: "drive", question } as const;
const fact = "Diraya uses a constant of 60 for reciprocal rank fusion.";
const denied = /Assignment unavailable/;

test("private assignment memory and Company Brain", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "diraya-assignment-test-"));
  const open = () => new PGlite(folder, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(folder, { recursive: true, force: true });
  });
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  const schema = await readFile(new URL("../assignments.sql", import.meta.url), "utf8");
  await db.exec(schema);
  await db.exec(schema);
  let authorised = true;
  const memory = (identity: PrivateChat = chat) =>
    assignmentMemory({
      db,
      chat: identity,
      authorize: async () => authorised,
      allowText: async (_, value) => value !== "النص",
    });
  const start = (event: string) => memory().start(event, brief, null);

  await t.test("deduplicate intake and reopen the right pending question after a disk restart", async () => {
    const [a, b] = await Promise.all([start("opening"), start("opening")]);
    assert.deepEqual(a, b);
    assert.equal(a.revision, "1");
    const pending = await memory().change(a, "question", ask);
    assert.deepEqual(await memory().change(a, "question", ask), pending);
    const waiting = await memory().change(pending, "pause", { kind: "wait", reason: "في انتظار الإذن" });
    assert.equal(waiting.revision, "3");
    const other = await start("unrelated");
    assert.notEqual(other.id, a.id);
    await db.close();
    db = open();
    const resumed = await memory().fromActivity("opening");
    assert.deepEqual(resumed, waiting);
    assert.deepEqual(await memory().resume(a.id), waiting);
    assert.deepEqual(resumed.constraints, brief.constraints);
    assert.equal(resumed.question, question);
    await assert.rejects(memory().begin({ tenant: chat.tenant, drive: ask.drive }, resumed), denied);
    const next = await memory().change(resumed, "continue", { kind: "continue" });
    assert.equal(next.waitingFor, null);
    assert.equal(next.question, question);
    assert.equal(next.id, a.id);
    assert.equal(next.revision, "4");
  });

  await t.test(
    "scope chat, owner and tenant independently and recheck access on every operation",
    async () => {
      const original = await start("same-event");
      for (const key of ["tenant", "actor", "conversation"]) {
        const other = memory({ ...chat, [key]: "other" });
        await assert.rejects(other.resume(original.id), denied);
        await assert.rejects(other.fromActivity("same-event"), denied);
        await assert.rejects(other.change(original, "edit", ask), denied);
        await assert.rejects(other.remove(original), denied);
        assert.notEqual((await other.start("same-event", brief, null)).id, original.id);
      }
      authorised = false;
      try {
        await assert.rejects(memory().resume(original.id), denied);
        await assert.rejects(memory().change(original, "edit", ask), denied);
        await assert.rejects(memory().remove(original), denied);
        await assert.rejects(start("blocked"), denied);
      } finally {
        authorised = true;
      }
      await assert.rejects(memory().fromActivity("blocked"), denied);
      assert.deepEqual(await memory().resume(original.id), original);
    },
  );

  await t.test("screen private text before storage and prevent stale edits", async () => {
    await assert.rejects(memory().start("hidden", { ...brief, objective: "\u202bﺍﻟﻨﺺ\u202c" }, null), denied);
    await assert.rejects(memory().fromActivity("hidden"), denied);
    const first = await start("edits");
    await assert.rejects(memory().change(first, "unsafe", { ...ask, question: "النص" }), denied);
    const result = await Promise.allSettled(
      ["first", "second"].map((objective) =>
        memory().change(first, objective, { kind: "revise", brief: { ...brief, objective } }),
      ),
    );
    assert.equal(result.filter((x) => x.status === "fulfilled").length, 1);
    const current = await memory().resume(first.id);
    assert.equal(current.revision, "2");
    await assert.rejects(memory().change(first, "late", ask), /Assignment changed/);
    await assert.rejects(memory().remove(first), denied);
    assert.deepEqual(await memory().resume(first.id), current);
  });

  await t.test("expiry denies reads and authorised removal deletes all revisions", async () => {
    await assert.rejects(memory().start("expired", brief, new Date(0)), denied);
    const pending = await memory().change(await start("remove"), "question", ask);
    await db.query("UPDATE assignments SET expires_at=now() WHERE id=$1", [pending.id]);
    await assert.rejects(memory().resume(pending.id), denied);
    await memory().remove(pending);
    const result = await db.query("SELECT 1 FROM assignment_revisions WHERE assignment=$1", [pending.id]);
    assert.equal(result.rows.length, 0);
  });

  let revoked = false,
    version = "v1",
    modelCalls = 0,
    link = "https://example.org/original";
  const library: Library = {
    tenant: chat.tenant,
    drive: ask.drive,
    changes: async () => ({ cursor: "next", more: false, changes: [{ item: "guide", etag: version }] }),
    isCurrent: async (file) => file.etag === version,
    download: async () => pdf(fact),
    async inspect(file, reader) {
      assert.equal(reader, chat.actor);
      return revoked || file.etag !== version ? null : { title: "Guide", url: link };
    },
  };
  const models: Models = {
    space: "test",
    dimensions: 2,
    async embed(texts) {
      modelCalls++;
      return texts.map(() => [1, 0]);
    },
    async generate(q, passages) {
      modelCalls++;
      assert.equal(q, question);
      assert.equal(passages[0]?.text, fact);
      return [{ statement: "The constant is 60.", quote: fact, evidence: 1 }];
    },
    async verify() {
      modelCalls++;
      return [true];
    },
  };
  function brain(overrides: Partial<Models> = {}, source = library) {
    return companyBrain({
      db,
      library: source,
      models: { ...models, ...overrides },
      allowText: async () => true,
      authorize: async (_, action, request) => {
        if (action === "read" || action === "generate") {
          assert.equal(request?.actor, chat.actor);
          assert.deepEqual(request?.audience, [chat.actor]);
          assert.equal(request?.purpose, brief.purpose);
          assert.ok(request?.assignmentRevision);
        }
        return true;
      },
    });
  }
  await t.test(
    "missing source consent keeps the original question pending without invoking a model",
    async () => {
      const pending = await memory().start("before-consent", brief, null, ask);
      assert.equal(pending.revision, "1");
      assert.equal(pending.question, question);
      assert.deepEqual(await memory().start("before-consent", brief, null, ask), pending);
      await assert.rejects(brain().askAssignment(memory(), pending), /Source disconnected/);
      assert.equal(modelCalls, 0);
      assert.deepEqual(await memory().fromActivity("before-consent"), pending);
    },
  );
  await brain().connect();
  await brain().syncPage();
  assert.equal(await brain().indexNext(), "indexed");
  const queue = async (name: string) => memory().change(await start(name), "ask", ask);

  await t.test("resume the saved question once approved access is available", async () => {
    const ready = await memory().fromActivity("before-consent");
    assert.equal((await brain().askAssignment(memory(), ready)).status, "answered");
    assert.ok((await memory().resume(ready.id)).checkedAt);
  });

  await t.test(
    "restore only currently authorised citations without storing the generated answer or PDF text",
    async () => {
      const pending = await queue("citation");
      for (const scope of [{ drive: "other" }, { tenant: "other" }]) {
        await assert.rejects(brain({}, { ...library, ...scope }).askAssignment(memory(), pending), denied);
      }
      const result = await brain().askAssignment(memory(), pending);
      assert.equal(result.status, "answered");
      const calls = modelCalls;
      await db.close();
      db = open();
      const after = await memory().resume(pending.id);
      assert.ok(after.checkedAt);
      await assert.rejects(brain().askAssignment(memory(), after), /already checked/);
      const saved = await db.query("SELECT * FROM assignment_revisions WHERE assignment=$1", [pending.id]);
      for (const value of [fact, "The constant is 60.", link, "Guide"])
        assert.ok(!JSON.stringify(saved.rows).includes(value));
      link = "https://example.org/current";
      assert.deepEqual(await brain().assignmentCitations(memory(), after), [
        { title: "Guide", url: link, page: 1, version: "v1", partial: false },
      ]);
      revoked = true;
      assert.deepEqual(await brain().assignmentCitations(memory(), after), []);
      revoked = false;
      version = "v2";
      assert.deepEqual(await brain().assignmentCitations(memory(), after), []);
      await brain().syncPage();
      assert.deepEqual(await brain().assignmentCitations(memory(), after), []);
      assert.equal(modelCalls, calls);
      assert.equal(await brain().indexNext(), "indexed");
      assert.deepEqual(await brain().assignmentCitations(memory(), after), []);
    },
  );

  await t.test(
    "waiting preserves checked references without replaying a model or bypassing a new denial",
    async () => {
      const task = await queue("checked-pause");
      assert.equal((await brain().askAssignment(memory(), task)).status, "answered");
      const checked = await memory().resume(task.id);
      const calls = modelCalls;
      const waiting = await memory().change(checked, "pause", { kind: "wait", reason: "Awaiting review" });
      assert.deepEqual(waiting.checkedAt, checked.checkedAt);
      assert.equal((await brain().assignmentCitations(memory(), waiting)).length, 1);
      const next = await memory().change(waiting, "resume", { kind: "continue" });
      await assert.rejects(brain().askAssignment(memory(), next), /already checked/);
      let lookups = 0;
      const revokedDuringRead = brain(
        {},
        {
          ...library,
          async inspect(file, reader) {
            if (++lookups > 1) return null;
            return library.inspect(file, reader);
          },
        },
      );
      assert.deepEqual(await revokedDuringRead.assignmentCitations(memory(), next), []);
      assert.equal(modelCalls, calls);
    },
  );

  await t.test(
    "losing permission to read assignment state stops verification even with a valid library grant",
    async () => {
      const pending = await queue("read-revoked");
      let allowed = true;
      const session = assignmentMemory({
        db,
        chat,
        authorize: async (_, action) => action !== "read" || allowed,
        allowText: async () => true,
      });
      const subject = brain({
        async generate(q, passages) {
          allowed = false;
          return models.generate(q, passages);
        },
        verify: async () => assert.fail("read access was lost before verification"),
      });
      await assert.rejects(subject.askAssignment(session, pending), denied);
      assert.equal((await memory().resume(pending.id)).checkedAt, null);
    },
  );

  await t.test("a failed model call keeps the question available for explicit recovery", async () => {
    const pending = await queue("failure");
    const failed = brain({
      async generate() {
        throw new Error("test provider unavailable");
      },
    });
    await assert.rejects(failed.askAssignment(memory(), pending), /test provider unavailable/);
    const restored = await memory().fromActivity("failure");
    assert.equal(restored.checkedAt, null);
    assert.equal(restored.question, question);
    assert.equal((await brain().askAssignment(memory(), restored)).status, "answered");
  });

  await t.test("block duplicate workers and reject a late result after reclaiming a lost lease", async () => {
    const pending = await queue("claim");
    const old = await memory().begin(library, pending);
    const before = modelCalls;
    await assert.rejects(brain().askAssignment(memory(), pending), denied);
    assert.equal(modelCalls, before);
    await db.query(
      "UPDATE assignment_revisions SET lease_until=now() WHERE assignment=$1 AND attempt IS NOT NULL",
      [pending.id],
    );
    const replacement = await memory().begin(library, pending);
    await assert.rejects(old.finish([]), denied);
    await old.release();
    await replacement.check();
    await replacement.release();
    assert.equal((await brain().askAssignment(memory(), pending)).status, "answered");
  });

  await t.test("a human edit during generation invalidates the worker and blocks disclosure", async () => {
    const pending = await queue("during");
    const changing = brain({
      async generate(q, passages) {
        await memory().change(pending, "edited", {
          kind: "revise",
          brief: { ...brief, objective: "Changed." },
        });
        return models.generate(q, passages);
      },
      verify: async () => assert.fail("superseded text reached verification"),
    });
    await assert.rejects(changing.askAssignment(memory(), pending), denied);
    const latest = await memory().resume(pending.id);
    assert.equal(latest.objective, "Changed.");
    assert.equal(latest.question, null);
    await assert.rejects(brain().assignmentCitations(memory(), pending), denied);
  });

  await t.test(
    "verified evidence is withdrawn on disconnect while the user's objective remains",
    async () => {
      const pending = await queue("disconnect");
      await brain().askAssignment(memory(), pending);
      await brain().disconnect();
      assert.deepEqual(await brain().assignmentCitations(memory(), pending), []);
      assert.equal((await memory().resume(pending.id)).objective, brief.objective);
    },
  );
});
