import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  sourceManagement,
  selectedResources,
  type Library,
  type Models,
  type SourceConnector,
  type SourceName,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

test("admin source management and live index controls", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql", "assignments.sql"]) {
    const schema = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(schema);
    await db.exec(schema);
  }
  const actor = "admin",
    tenant = "one";
  let eligible = true,
    permitted = ["a", "b"],
    available = true,
    notified = 0,
    offline = false;
  const connector: SourceConnector = {
    async inspect() {
      if (!available) throw new Error("private provider detail");
      return { state: "granted", options: permitted.map((id) => ({ id, label: "Library " + id })) };
    },
  };
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    generate: async (_, pages) => [{ evidence: 1, quote: pages[0]!.text, statement: "The constant is 60." }],
    verify: async () => [true],
  };
  const connectors: Partial<Record<SourceName, SourceConnector>> = {
    sharepoint: connector,
    gmail: { inspect: async () => ({ state: "pending_consent" }), begin: async () => "/consent/gmail" },
    teams: { inspect: async () => ({ state: "granted", options: [{ id: "channel", label: "Channel" }] }) },
  };
  function admin(org = tenant, who = actor) {
    return sourceManagement({
      db,
      admin: { tenant: org, actor: who },
      authorize: async () => eligible,
      models,
      connectors,
      reconcile: async () => {
        notified++;
        if (offline) throw new Error("private worker error");
      },
    });
  }
  const { run } = admin();
  const list = async () => {
    const result = await run({ action: "list" });
    assert.equal(result.kind, "list");
    return result.rows;
  };
  const sp = async () => (await list()).find((row) => row.source === "sharepoint")!;
  const save = async (resources: string[], revision?: string) =>
    run({ action: "save", source: "sharepoint", revision: revision ?? (await sp()).revision, resources });
  const preview = async () => {
    const result = await run({ action: "disconnect", source: "sharepoint", revision: (await sp()).revision });
    assert.equal(result.kind, "review");
    return result;
  };
  const confirm = (token: string) => ({ action: "confirm", source: "sharepoint", token }) as const;
  const denied = /denied/;
  const changed = /changed/;
  const source = (drive: string, org = tenant): Library => ({
    tenant: org,
    drive,
    changes: async () => ({ cursor: "next", more: false, changes: [{ item: "guide", etag: "v1" }] }),
    isCurrent: async () => true,
    download: async () => pdf("Diraya uses a constant of 60 for reciprocal rank fusion."),
    inspect: async () => ({ title: "Guide", url: "https://example.org/guide" }),
  });
  const build = (library: Library, edits: Partial<Models> = {}) =>
    companyBrain({
      db,
      library,
      models: { ...models, ...edits },
      authorize: async () => true,
      allowText: async () => true,
    });
  const a = build(source("a")),
    b = build(source("b"));
  const memory = assignmentMemory({
    db,
    chat: { tenant, actor: "reader", conversation: "personal" },
    authorize: async () => true,
    allowText: async () => true,
  });
  const assignment = async (drive: string, id: string) =>
    memory.start(
      id,
      {
        objective: "Review the constant",
        constraints: [],
        purpose: "test",
        completionCheck: "Check the page",
      },
      null,
      { drive, question: "What constant?" },
    );
  const selected = () => selectedResources(db, tenant, "sharepoint");

  await t.test("deny non-admin reads, authorisation, configuration and removal", async () => {
    eligible = false;
    try {
      await assert.rejects(list(), denied);
      await assert.rejects(run({ action: "connect", source: "gmail" }), denied);
      await assert.rejects(save(["a"], "initial"), denied);
      await assert.rejects(run({ action: "disconnect", source: "sharepoint", revision: "initial" }), denied);
      await assert.rejects(run(confirm("invalid")), denied);
    } finally {
      eligible = true;
    }
    assert.deepEqual(await selected(), []);
  });

  await t.test(
    "losing administrator rights while waiting to write leaves the selection unchanged",
    async () => {
      let current = true;
      let sent = false;
      const controls = sourceManagement({
        db: {
          query: db.query.bind(db),
          transaction: (run) =>
            db.transaction(async (tx) => {
              current = false;
              return run(tx);
            }),
        },
        admin: { tenant: "revoked", actor },
        authorize: async () => current,
        connectors,
        models,
        reconcile: async () => {
          sent = true;
        },
      });
      await assert.rejects(
        controls.run({ action: "save", source: "sharepoint", revision: "initial", resources: ["a"] }),
        denied,
      );
      assert.deepEqual(await selectedResources(db, "revoked", "sharepoint"), []);
      assert.equal(sent, false);
    },
  );

  await t.test("show all eight sources and only start consent through a host route", async () => {
    const rows = await list();
    assert.equal(rows.length, 8);
    assert.equal(rows.find((r) => r.source === "teamsChannels")?.status, "unavailable");
    assert.equal(rows.find((r) => r.source === "teamsMeetings")?.status, "unavailable");
    assert.equal(rows.find((r) => r.source === "gmail")?.status, "pending_consent");
    assert.equal(rows.find((r) => r.source === "slack")?.status, "unavailable");
    assert.equal(rows.find((r) => r.source === "slack")?.action, null);
    assert.deepEqual(await run({ action: "connect", source: "gmail" }), {
      kind: "authorize",
      path: "/consent/gmail",
    });
    await assert.rejects(run({ action: "connect", source: "slack" }), /unavailable/);
    const broker = connectors.gmail!;
    for (const path of ["https://example.org/", "//example.org", "/\\example.org", "javascript:alert(1)"]) {
      connectors.gmail = { ...broker, begin: async () => path };
      await assert.rejects(run({ action: "connect", source: "gmail" }), /Invalid/);
    }
    connectors.gmail = broker;
    await assert.rejects(
      run({ action: "save", source: "gmail", resources: ["a"], revision: "initial" }),
      /grant/,
    );
    await assert.rejects(save(["a", "a"]), /Invalid/);
    await assert.rejects(save([]), /Invalid/);
    await assert.rejects(save(["not-approved"]), /grant/);
    assert.equal(notified, 0);
  });

  await t.test("mail sources can be selected independently and survive a failed consent check", async () => {
    const org = "mail";
    const handler = admin(org);
    const access: SourceConnector = {
      inspect: async () => ({ state: "granted", options: [{ id: "eligible", label: "Eligible users" }] }),
    };
    const original = connectors.gmail!;
    connectors.gmail = connectors.outlook = access;
    async function set(source: "gmail" | "outlook", active: boolean) {
      const current = await handler.run({ action: "list" });
      assert.equal(current.kind, "list");
      const revision = current.rows.find((r) => r.source === source)!.revision;
      if (active) await handler.run({ action: "save", source, resources: ["eligible"], revision });
      else {
        const result = await handler.run({ action: "disconnect", source, revision });
        assert.equal(result.kind, "review");
        await handler.run({ action: "confirm", source, token: result.token });
      }
    }
    const both = () =>
      Promise.all([selectedResources(db, org, "gmail"), selectedResources(db, org, "outlook")]);
    assert.deepEqual(await both(), [[], []]);
    await set("gmail", true);
    assert.deepEqual(await both(), [["eligible"], []]);
    await set("outlook", true);
    assert.deepEqual(await both(), [["eligible"], ["eligible"]]);
    connectors.gmail = { inspect: async () => ({ state: "disconnected" }) };
    const partial = await handler.run({ action: "list" });
    assert.equal(partial.kind, "list");
    assert.equal(partial.rows.find((r) => r.source === "gmail")?.status, "restricted");
    assert.equal(partial.rows.find((r) => r.source === "outlook")?.status, "ready");
    await set("gmail", false);
    assert.deepEqual(await both(), [[], ["eligible"]]);
    await set("outlook", false);
    assert.deepEqual(await both(), [[], []]);
    connectors.gmail = original;
    delete connectors.outlook;
    notified = 0;
  });

  await t.test(
    "save approved libraries once, reject concurrent edits and isolate sources and organisations",
    async () => {
      const settled = await Promise.allSettled([save(["b", "a"], "initial"), save(["a", "b"], "initial")]);
      assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
      assert.deepEqual(await selected(), ["a", "b"]);
      const row = await sp();
      assert.equal(row.status, "syncing");
      assert.equal(row.progress?.scanned, false);
      await save(["b", "a"]);
      assert.equal(notified, 1);
      await assert.rejects(save(["a"], "initial"), changed);
      await assert.rejects(a.disconnect(), /source settings/);
      await run({ action: "save", source: "teams", revision: "initial", resources: ["channel"] });
      assert.deepEqual(await selectedResources(db, tenant, "teams"), ["channel"]);
      await admin("two").run({ action: "save", source: "sharepoint", revision: "initial", resources: ["a"] });
      assert.deepEqual(await selectedResources(db, "two", "sharepoint"), ["a"]);
      assert.equal((await sp()).revision, row.revision);
      for (const item of [a, b]) {
        await item.syncPage();
        assert.equal((await sp()).status, "syncing");
        assert.equal(await item.indexNext(), "indexed");
      }
      const ready = await sp();
      assert.equal(ready.status, "ready");
      assert.equal(typeof ready.progress?.oldestScanAt, "number");
      assert.deepEqual(ready.progress, {
        files: 2,
        pending: 0,
        issues: 0,
        scanned: true,
        scanFailed: false,
        oldestScanAt: ready.progress?.oldestScanAt,
      });
      const audit = await db.query(
        "SELECT actor,resources FROM brain_source_changes WHERE tenant=$1 AND source='sharepoint'",
        [tenant],
      );
      assert.deepEqual(audit.rows, [{ actor, resources: ["a", "b"] }]);
    },
  );

  await t.test(
    "a failed scan reports a gap until every delta page succeeds without losing the original grant",
    async () => {
      const last = (await sp()).progress?.oldestScanAt;
      const library = source("a");
      const worker = build(library);
      library.changes = async () => {
        throw new Error("provider error with private data");
      };
      await assert.rejects(worker.syncPage(), /provider error/);
      const failed = await sp();
      assert.equal(failed.status, "attention");
      assert.equal(failed.progress?.scanFailed, true);
      assert.equal(failed.progress?.oldestScanAt, last);
      assert.deepEqual(failed.selected, ["a", "b"]);
      assert.ok(!JSON.stringify(failed).includes("provider error"));
      library.changes = async () => ({ cursor: "page2", changes: [], more: true });
      await worker.syncPage();
      assert.equal((await sp()).status, "syncing");
      await a.syncPage();
      assert.equal((await sp()).status, "ready");
    },
  );

  await t.test(
    "confirm reductions against the current grant, actor, tenant, affected work and revision",
    async () => {
      const first = await assignment("a", "work-a");
      assert.equal((await a.askAssignment(memory, first)).status, "answered");
      const unaffected = await assignment("b", "work-b");
      assert.equal((await b.askAssignment(memory, unaffected)).status, "answered");
      const pending = await assignment("a", "pending");
      const worker = await memory.begin(source("a"), pending);
      const narrow = async () => {
        const result = await save(["b"]);
        assert.equal(result.kind, "review");
        return result;
      };
      const impact = await narrow();
      assert.deepEqual(
        [impact.removed, impact.files, impact.assignments, impact.disconnect],
        [1, 1, 2, false],
      );
      assert.ok(!JSON.stringify(impact).includes("Review the constant"));
      assert.deepEqual(await selected(), ["a", "b"]);
      await assert.rejects(admin(tenant, "other").run(confirm(impact.token)), changed);
      await assert.rejects(admin("two").run(confirm(impact.token)), changed);
      eligible = false;
      try {
        await assert.rejects(run(confirm(impact.token)), denied);
      } finally {
        eligible = true;
      }
      permitted = ["a"];
      await assert.rejects(run(confirm(impact.token)), /grant/);
      assert.equal((await sp()).status, "restricted");
      assert.equal((await sp()).progress, undefined);
      permitted = ["a", "b"];
      await assignment("a", "new-work");
      await assert.rejects(run(confirm(impact.token)), changed);
      const second = await narrow();
      assert.equal(second.assignments, 3);
      await assert.rejects(run(confirm(impact.token)), changed);
      await run(confirm(second.token));
      await assert.rejects(run(confirm(second.token)), changed);
      assert.deepEqual(await selected(), ["b"]);
      await assert.rejects(a.connect(), /source settings/);
      await assert.rejects(a.syncPage(), /disconnected/);
      await assert.rejects(worker.finish([]), /unavailable/);
      assert.equal((await memory.resume(first.id)).sourceWithdrawn, true);
      await assert.rejects(a.assignmentCitations(memory, first), /unavailable/);
      assert.equal((await b.assignmentCitations(memory, unaffected)).length, 1);
      assert.equal((await sp()).progress?.files, 1);
      assert.deepEqual(await selectedResources(db, "two", "sharepoint"), ["a"]);
      assert.deepEqual(await selectedResources(db, tenant, "teams"), ["channel"]);
      await save(["a", "b"]);
      await assert.rejects(a.askAssignment(memory, pending), /unavailable/);
    },
  );

  await t.test(
    "expire old previews and stop in-flight answers on disconnect even if the broker is down",
    async () => {
      const expired = await preview();
      await db.query("UPDATE brain_source_reviews SET expires_at=now()");
      await assert.rejects(run(confirm(expired.token)), changed);
      const review = await preview();
      const task = await assignment("b", "during");
      await assert.rejects(run(confirm(review.token)), changed);
      available = false;
      assert.equal((await sp()).status, "unavailable");
      const latest = await preview();
      assert.equal(latest.disconnect, true);
      const during = build(source("b"), {
        async generate(q, passages) {
          await run(confirm(latest.token));
          return models.generate(q, passages);
        },
        verify: async () => assert.fail("withdrawn evidence reached the verifier"),
      });
      await assert.rejects(during.askAssignment(memory, task), /unavailable/);
      assert.deepEqual(await selected(), []);
      assert.equal((await memory.resume(task.id)).sourceWithdrawn, true);
      await assert.rejects(b.indexNext(), /disconnected/);
      const rows = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM brain_chunks");
      assert.equal(rows.rows[0]!.n, 0);
      available = true;
    },
  );

  await t.test(
    "a failed worker notification is visible and the committed scope survives a restart",
    async () => {
      offline = true;
      const result = await save(["a"]);
      assert.equal(result.kind, "list");
      assert.equal(result.notifyFailed, true);
      assert.ok(!JSON.stringify(result).includes("private worker error"));
      const fresh = await admin().run({ action: "list" });
      assert.equal(fresh.kind, "list");
      assert.deepEqual(fresh.rows.find((r) => r.source === "sharepoint")?.selected, ["a"]);
      assert.equal((await sp()).status, "syncing");
      offline = false;
    },
  );

  await t.test("a reconnect during model authorisation cannot send the old evidence", async () => {
    await a.syncPage();
    assert.equal(await a.indexNext(), "indexed");
    const pending = await preview();
    let checks = 0;
    const reader = companyBrain({
      db,
      library: source("a"),
      allowText: async () => true,
      models: { ...models, generate: async () => assert.fail("old evidence reached generation") },
      authorize: async (_, action) => {
        if (action === "generate" && ++checks === 2) {
          await run(confirm(pending.token));
          await save(["a"]);
        }
        return true;
      },
    });
    const request = {
      actor: "reader",
      audience: ["reader"],
      assignment: "one",
      assignmentRevision: "1",
      purpose: "test",
    };
    assert.deepEqual(await reader.ask(request, "What constant?"), { status: "insufficient_evidence" });
    assert.equal(checks, 2);
    assert.deepEqual(await selected(), ["a"]);
    assert.equal((await sp()).progress?.files, 0);
  });
});
