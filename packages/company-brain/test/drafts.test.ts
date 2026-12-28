import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  sourceManagement,
  type Library,
  type Models,
  type OrchestrationLimits,
  type DraftProposal,
  type DraftSnapshot,
  type DraftOptions,
  type OutlookDraftConnector,
  type PrivateChat,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

test("approved Outlook draft handoff with assignment storage and live evidence checks", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "diraya-draft-"));
  const open = () => new PGlite(directory, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  async function restart() {
    await db.close();
    db = open();
  }
  for (const file of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const actor = "owner",
    tenant = "tests";
  const identity = { tenant, actor, conversation: "original" };
  const mailbox = "owner@example.org",
    resource = "approved-users";
  const yes = async () => true;
  let policy = "approval-1",
    phaseDenied = "",
    blockedReader = "",
    version = "1",
    roster = [actor, "peer"],
    runPolicy = "research-1",
    redacted = "";
  const library: Library = {
    tenant,
    drive: "approved",
    changes: async () => ({ cursor: "current", more: false, changes: [{ item: "guide", etag: version }] }),
    isCurrent: async (f) => f.etag === version,
    download: async () => pdf("Diraya uses a rank fusion constant of 60."),
    inspect: async (f, reader) =>
      reader === blockedReader || f.etag !== version
        ? null
        : { title: "Guide", url: "https://example.org/guide" },
  };
  let modelCalls = 0;
  let objectiveVerification: OrchestrationLimits["objectiveVerification"];
  const models: Models = {
    dimensions: 2,
    space: "test",
    plan: async () => {
      modelCalls++;
      return [{ tool: "search", question: "Which rank fusion constant?", dependencies: [] }];
    },
    embed: async (texts) => {
      modelCalls++;
      return texts.map(() => [1, 0]);
    },
    generate: async (_, pages) => {
      modelCalls++;
      return [{ evidence: 1, quote: pages[0]!.text, statement: "The constant is 60." }];
    },
    verify: async () => {
      modelCalls++;
      return [true];
    },
  };
  const build = () =>
    companyBrain({
      db,
      library,
      models,
      authorize: yes,
      allowText: yes,
      orchestration: async () => ({
        tools: ["search"],
        revision: runPolicy,
        objectiveVerification,
        parallelism: 1,
        maxSteps: 2,
        maxModelCalls: 12,
        maxReplans: 2,
      }),
    });
  const memory = (chat: PrivateChat = identity) =>
    assignmentMemory({ db, chat, authorize: yes, allowText: async (_, text) => text !== redacted });
  const admin = () =>
    sourceManagement({
      db,
      admin: { actor: "admin", tenant },
      models,
      authorize: yes,
      connectors: {
        outlook: {
          inspect: async () => ({ state: "granted", options: [{ id: resource, label: "Approved" }] }),
        },
      },
      reconcile: async () => {},
    });
  const share = (person = actor, personal = false) => ({
    chat: {
      tenant,
      actor: person,
      conversation: personal ? "original" : "group",
      kind: personal ? ("personal" as const) : ("group" as const),
    },
    members: async () => roster,
    authorize: yes,
    allowText: yes,
  });
  const brief = {
    objective: "Verify the retrieval setting",
    constraints: [],
    purpose: "test",
    completionCheck: "Check the original page",
  };
  const draft = {
    to: ["reader@example.org"],
    subject: "مراجعة Diraya",
    body: "The constant is 60.\nللمراجعة فقط.",
  };
  const destination = new Map<string, DraftSnapshot>();
  const writes: string[] = [],
    reads: string[] = [];
  let loseResponse = false,
    unreachable = false;
  const outlook: OutlookDraftConnector = {
    create: async (target, content) => {
      writes.push(target.operation);
      destination.set(target.operation, {
        ...target,
        content: structuredClone(content),
        messageId: "message-" + target.operation,
        version: "1",
        isDraft: true,
        cc: [],
        bcc: [],
        hasAttachments: false,
      });
      if (loseResponse) throw Error("private upstream details");
    },
    readByOperation: async (target) => {
      reads.push(target.operation);
      if (unreachable) throw Error("private upstream details");
      return destination.get(target.operation) ?? null;
    },
  };
  let onAuthorize = async (_phase: string) => {};
  const options = (): DraftOptions => ({
    group: share(),
    outlook,
    authorize: async (chat, phase) => {
      await onAuthorize(phase);
      return chat.actor === actor && phase !== phaseDenied ? { revision: policy, resource, mailbox } : null;
    },
  });
  const service = (chat = identity) => build().drafts(memory(chat), options());
  let i = 0;
  const expires = () => new Date(Date.now() + 3600_000);
  async function request(group = false): Promise<DraftProposal> {
    const activity = "activity-" + ++i;
    const task = await memory().start(activity, brief, null);
    let item: string | undefined;
    async function research() {
      if (!group) return build().orchestrate(memory(), task);
      const personal = build().collaborate(share(actor, true)),
        session = build().collaborate(share());
      const joined = await personal.confirm((await personal.preview(task, "group", roster)).token);
      const added = await session.change(joined, "add", { kind: "add", text: "Review the evidence" });
      item = (await session.summary(task.id)).work[0]!.id;
      return session.orchestrate(added, item);
    }
    const report = await research();
    assert.equal(report.status, "verified");
    return {
      activity,
      intent: "draft",
      content: draft,
      expiresAt: expires(),
      source: { ...report.reference, planRevision: report.planRevision, item },
    };
  }
  const accept = (operation: string) => ({ action: "approveDraft", operation });
  const decline = (operation: string) => ({ action: "rejectDraft", operation });
  async function approved(input: DraftProposal) {
    const { operation } = await service().propose(input);
    assert.equal((await service().submit(accept(operation))).state, "approved");
    return operation;
  }
  await build().connect();
  await build().syncPage();
  assert.equal(await build().indexNext(), "indexed");

  await t.test("the admin selection, connector and a verified stored plan are required", async () => {
    const input = await request();
    assert.equal((await service().discover(input.source, input.expiresAt)).status, "warning");
    await assert.rejects(service().propose(input));
    await admin().run({ action: "save", source: "outlook", revision: "initial", resources: [resource] });
    await assert.rejects(
      build()
        .drafts(memory(), { ...options(), outlook: undefined })
        .propose(input),
    );
    await assert.rejects(service().propose({ ...input, source: { ...input.source, planRevision: 2 } }));
    const empty = await memory().start("missing", brief, null);
    await assert.rejects(
      service().propose({ ...input, source: { id: empty.id, revision: empty.revision, planRevision: 1 } }),
    );
    for (const content of [
      { ...draft, send: true },
      { ...draft, to: ["a@example.org,b@example.org"] },
      { ...draft, subject: "x\nBcc: xx" },
      { ...draft, body: "\u202eforged" },
    ])
      await assert.rejects(service().propose({ ...input, content }));
    assert.equal(writes.length, 0);
  });

  await t.test(
    "private discovery requires a live draft grant, connector and verified research without writing",
    async () => {
      const input = await request(),
        before = modelCalls;
      const { source, expiresAt } = input;
      const result = await service().discover(source, expiresAt);
      assert.equal(result.status, "success");
      assert.deepEqual(result.next_actions, ["request_approval"]);
      assert.deepEqual(result.artifacts.actions, ["outlook_draft"]);
      assert.deepEqual(result.artifacts.tools, []);
      assert.doesNotMatch(
        JSON.stringify(result),
        /example.org|approved-users|approval-1|owner|draft subject/,
      );
      phaseDenied = "discover";
      assert.equal((await service().discover(source, expiresAt)).status, "warning");
      phaseDenied = "";
      assert.equal(
        (await service({ ...identity, actor: "other" }).discover(source, expiresAt)).status,
        "warning",
      );
      assert.equal((await service().discover({ ...source, planRevision: 2 }, expiresAt)).status, "warning");
      assert.equal((await service().discover(source, new Date(0))).status, "warning");
      assert.equal(
        (
          await build()
            .drafts(memory(), { ...options(), outlook: undefined })
            .discover(source, expiresAt)
        ).status,
        "warning",
      );
      assert.equal(modelCalls, before);
      assert.equal((await db.query("SELECT 1 FROM assignment_drafts")).rows.length, 0);
      assert.deepEqual([writes.length, reads.length], [0, 0]);
      phaseDenied = "preview";
      await assert.rejects(service().propose(input));
      phaseDenied = "";
    },
  );

  await t.test("draft discovery involving group research requires every reader", async () => {
    const { source, expiresAt } = await request(true);
    assert.equal((await service().discover(source, expiresAt)).status, "success");
    blockedReader = "peer";
    const report = await service().discover(source, expiresAt);
    blockedReader = "";
    assert.equal(report.status, "warning");
    assert.deepEqual(report.artifacts.actions, []);
    assert.deepEqual([writes.length, reads.length], [0, 0]);
  });

  await t.test(
    "a private bilingual preview survives restart and cannot approve modified fields",
    async () => {
      const input = await request();
      const before = modelCalls;
      const preview = await service().propose(input);
      const { operation } = preview;
      assert.equal((await service().propose(input)).operation, operation);
      await assert.rejects(service().propose({ ...input, content: { ...draft, subject: "modified" } }));
      await restart();
      assert.deepEqual(await service().preview(operation), preview);
      for (const locale of ["en", "ar"] as const) {
        const card = collaborationCards(locale, new Map(), "Asia/Dubai").draft(preview);
        assert.equal(card.content.rtl, locale === "ar");
        assert.ok(JSON.stringify(card).includes(draft.subject));
        assert.deepEqual(
          card.content.actions.map((a) => a.data),
          [accept(operation), decline(operation)],
        );
        assert.doesNotMatch(JSON.stringify(card.content.actions), /reader@example|constant|subject/);
      }
      await assert.rejects(service().execute(operation));
      await assert.rejects(service().submit({ ...accept(operation), to: ["changed@example.org"] }));
      await assert.rejects(service().submit({ action: "send", operation }));
      for (const chat of [
        { ...identity, actor: "peer" },
        { ...identity, conversation: "group" },
      ]) {
        await assert.rejects(service(chat).preview(operation));
        await assert.rejects(service(chat).submit(accept(operation)));
      }
      assert.throws(() => service({ ...identity, tenant: "other" }));
      await service().submit(decline(operation));
      await assert.rejects(service().submit(accept(operation)));
      await assert.rejects(service().execute(operation));
      assert.equal(writes.length, 0);
      assert.equal(modelCalls, before);
    },
  );

  await t.test(
    "a replacement supersedes an approved draft and never replays the previous preview",
    async () => {
      const input = await request();
      const old = await approved(input);
      const changed = { ...input, activity: "replacement", content: { ...draft, subject: "Revised" } };
      const next = await approved(changed);
      assert.notEqual(old, next);
      await assert.rejects(service().execute(old));
      await assert.rejects(service().propose(input));
      await service().submit(accept(next));
      const result = await service().execute(next);
      assert.equal(result.state, "verified");
      assert.equal(destination.get(next)?.content.subject, "Revised");
      assert.equal(writes.filter((id) => id === next).length, 1);
      assert.ok(reads.includes(next));
      await assert.rejects(service().propose({ ...changed, activity: "another" }));
      const audit = await db.query(
        "SELECT decided_by,content,state,message_version FROM assignment_drafts WHERE operation=$1",
        [next],
      );
      assert.deepEqual(audit.rows, [
        { decided_by: actor, content: null, state: "verified", message_version: "1" },
      ]);
    },
  );

  await t.test(
    "only the specified approved draft can satisfy a destination objective after read-back",
    async (t) => {
      objectiveVerification = { outlookDraftIntent: "required-draft" };
      t.after(() => {
        objectiveVerification = undefined;
        delete models.verifyObjective;
        unreachable = false;
      });
      const action = "save an Outlook draft";
      const task = await memory().start(
        "complete-draft",
        { ...brief, objective: "Verify the constant and " + action },
        null,
      );
      const payloads: unknown[] = [];
      models.verifyObjective = async (...args) => {
        payloads.push(args);
        return {
          checks: [
            { requirement: 1, verdict: "destination_required", gap: action, evidence: [] },
            {
              requirement: 2,
              verdict: "supported",
              gap: "",
              evidence: [{ source: 1, quote: "constant of 60" }],
            },
          ],
        };
      };
      const report = await build().orchestrate(memory(), task);
      assert.equal(report.completion?.status, "destination_required");
      assert.equal(payloads.length, 1);
      assert.match(JSON.stringify(payloads), /outlook_draft/);
      assert.doesNotMatch(JSON.stringify(payloads), /required-draft|example.org|مراجعة/);
      const source = { ...report.reference, planRevision: report.planRevision };
      const proposal = {
        intent: "required-draft",
        activity: "right",
        source,
        content: draft,
        expiresAt: expires(),
      };
      const other = await approved({ ...proposal, intent: "unrelated", activity: "other" });
      const unrelated = await service().execute(other);
      assert.equal(unrelated.state, "verified");
      assert.ok(!("completion" in unrelated));
      const op = await approved(proposal);
      await assert.rejects(service().reconcile(op));
      unreachable = true;
      const unknown = await service().execute(op);
      assert.equal(unknown.state, "uncertain");
      assert.ok(!("completion" in unknown));
      unreachable = false;
      await restart();
      const verified = await service().reconcile(op);
      assert.equal(verified.state, "verified");
      assert.deepEqual(verified.completion, {
        status: "verified",
        target: "outlook_draft",
        reference: source,
      });
      assert.match(JSON.stringify(collaborationCards("ar", new Map()).draftResult(verified)), /تفي المسودة/);
      assert.equal(writes.filter((id) => id === op).length, 1);
      destination.get(op)!.content = { ...draft, subject: "Human edit" };
      const changed = await service().reconcile(op);
      assert.equal(changed.state, "changed");
      assert.ok(!("completion" in changed));
      assert.equal(payloads.length, 1);
    },
  );

  await t.test(
    "verified steps and a forged result cannot bypass missing research evidence for a draft",
    async (t) => {
      objectiveVerification = "research";
      t.after(() => {
        objectiveVerification = undefined;
        delete models.verifyObjective;
      });
      const before = writes.length;
      models.verifyObjective = async () => ({
        checks: [
          { requirement: 1, verdict: "missing", gap: "retrieval setting", evidence: [] },
          {
            requirement: 2,
            verdict: "supported",
            gap: "",
            evidence: [{ source: 1, quote: "constant of 60" }],
          },
        ],
      });
      const input = await request();
      const forged = { ...input.source, completion: { status: "verified" } };
      assert.equal((await service().discover(forged, input.expiresAt)).status, "warning");
      await assert.rejects(service().propose({ ...input, source: forged }));
      assert.equal(writes.length, before);
    },
  );

  await t.test(
    "expiry, policy changes, disabled read-back and lost draft authority prevent the write",
    async () => {
      const before = writes.length;
      const input = await request();
      await assert.rejects(service().propose({ ...input, expiresAt: new Date(0) }));
      const renew = () => approved({ ...input, activity: "renew-" + ++i });
      for (const phase of ["approve", "create", "verify"]) {
        const op = await renew();
        phaseDenied = phase;
        await assert.rejects(service().execute(op));
        phaseDenied = "";
        await assert.rejects(service().execute(op));
      }
      let op = await renew();
      redacted = draft.subject;
      await assert.rejects(service().execute(op));
      redacted = "";
      op = await renew();
      policy = "approval-2";
      await assert.rejects(service().execute(op));
      policy = "approval-1";
      op = await renew();
      runPolicy = "research-2";
      await assert.rejects(service().execute(op));
      runPolicy = "research-1";
      op = await renew();
      await db.query("UPDATE assignment_drafts SET expires_at=clock_timestamp() WHERE operation=$1", [op]);
      await assert.rejects(service().execute(op));
      assert.equal(writes.length, before);
    },
  );

  await t.test(
    "an edit while a grant is checked prevents dispatch. A revised proposal requires new approval",
    async () => {
      const input = await request(),
        op = await approved(input);
      const before = writes.length;
      onAuthorize = async (phase) => {
        if (phase !== "create") return;
        onAuthorize = async () => {};
        await memory().change(input.source, "correction", {
          kind: "revise",
          brief: { ...brief, objective: "Check again" },
        });
      };
      await assert.rejects(service().execute(op));
      const latest = await memory().resume(input.source.id);
      const plan = await build().orchestrate(memory(), latest);
      const updated = await service().propose({
        ...input,
        activity: "revised",
        source: { ...plan.reference, planRevision: plan.planRevision },
      });
      await assert.rejects(service().execute(updated.operation));
      assert.equal(writes.length, before);
      await service().submit(accept(updated.operation));
      assert.equal((await service().execute(updated.operation)).state, "verified");
      assert.equal(writes.length, before + 1);
    },
  );

  await t.test(
    "a source revision, revoked reader or replanned graph withdraws the old approval",
    async () => {
      const input = await request(),
        op = await approved(input);
      const before = writes.length;
      blockedReader = actor;
      await assert.rejects(service().execute(op));
      blockedReader = "";
      await assert.rejects(service().execute(op));
      const replacement = await approved({ ...input, activity: "new-grant" });
      const previous = await approved({ ...input, activity: "second", intent: "second-request" });
      version = "2";
      await assert.rejects(service().execute(replacement));
      await build().syncPage();
      assert.equal(await build().indexNext(), "indexed");
      const next = await build().orchestrate(memory(), input.source);
      assert.equal(next.planRevision, 2);
      await assert.rejects(service().execute(previous));
      assert.equal(writes.length, before);
    },
  );

  await t.test("a shared plan requires every current reader and an unchanged group version", async () => {
    const input = await request(true);
    const group = build().collaborate(share());
    const { id, item } = input.source;
    const op = await approved(input),
      before = writes.length;
    assert.doesNotMatch(JSON.stringify(await group.summary(id)), /reader@example.org|مراجعة Diraya/);
    blockedReader = "peer";
    await assert.rejects(service().execute(op));
    blockedReader = "";
    const afterGrant = await approved({ ...input, activity: "restored" });
    roster = [actor, "other"];
    await assert.rejects(service().execute(afterGrant));
    roster = [actor, "peer"];
    const currentOp = await approved({ ...input, activity: "after-roster" });
    const current = await group.summary(id);
    const updated = await build()
      .collaborate(share("peer"))
      .change(current, "change", { kind: "correct", item: item!, text: "Check the current revision" });
    await assert.rejects(service().execute(currentOp));
    assert.equal(writes.length, before);
    const plan = await group.orchestrate(updated, item);
    const replacement = await approved({
      ...input,
      activity: "renew",
      source: { ...updated, item, planRevision: plan.planRevision },
    });
    assert.equal((await service().execute(replacement)).state, "verified");
    assert.equal((await group.summary(id)).progress.done, 0);
  });

  await t.test(
    "competing workers create once. A lost response recovers by operation after a restart",
    async () => {
      const input = await request(),
        op = await approved(input);
      loseResponse = true;
      unreachable = true;
      const results = await Promise.all([service().execute(op), service().execute(op)]);
      assert.ok(results.every((r) => r.state === "uncertain"));
      assert.doesNotMatch(JSON.stringify(results), /private upstream|reader@example|constant/);
      assert.equal(writes.filter((id) => id === op).length, 1);
      await assert.rejects(service().propose({ ...input, activity: "duplicate" }));
      await restart();
      loseResponse = false;
      unreachable = false;
      const recovered = await service().reconcile(op);
      assert.equal(recovered.state, "verified");
      assert.equal(recovered.artifacts.messageId, "message-" + op);
      assert.equal((await service().execute(op)).state, "verified");
      assert.equal(writes.filter((id) => id === op).length, 1);
      assert.equal(
        JSON.stringify(collaborationCards("ar", new Map()).draftResult(recovered)).includes("لم تُرسل"),
        true,
      );
      await memory().remove(input.source);
      assert.equal(
        (await db.query("SELECT 1 FROM assignment_drafts WHERE operation=$1", [op])).rows.length,
        0,
      );
    },
  );

  await t.test(
    "a missing, mismatched or changed destination never grants success or a second write",
    async () => {
      const input = await request(),
        op = await approved(input);
      let count = 0;
      const silent: OutlookDraftConnector = {
        ...outlook,
        create: async () => {
          count++;
          throw Error("unavailable");
        },
      };
      const run = () => build().drafts(memory(), { ...options(), outlook: silent });
      assert.equal((await run().execute(op)).state, "uncertain");
      assert.equal((await run().execute(op)).state, "uncertain");
      assert.equal(count, 1);
      const foreign = {
        tenant,
        actor,
        mailbox,
        operation: "another",
        messageId: "message",
        isDraft: true,
        version: "1",
        content: draft,
        cc: [],
        bcc: [],
        hasAttachments: false,
      };
      destination.set(op, foreign);
      assert.equal((await run().reconcile(op)).state, "uncertain");
      for (const edit of [
        { isDraft: false },
        { cc: ["extra@example.org"] },
        { bcc: ["extra@example.org"] },
        { hasAttachments: true },
        { content: { ...draft, to: ["other@example.org"] } },
        { content: { ...draft, body: "Edited by a person" } },
      ]) {
        const operation = await approved(await request());
        assert.equal((await service().execute(operation)).state, "verified");
        const original = destination.get(operation)!;
        destination.set(operation, { ...original, ...edit });
        assert.equal((await service().reconcile(operation)).state, "changed");
        destination.set(operation, original);
        assert.equal((await service().execute(operation)).state, "changed");
        assert.equal(writes.filter((id) => id === operation).length, 1);
      }
    },
  );

  await t.test(
    "a correction after dispatch allows reconciliation but cannot complete the new assignment",
    async () => {
      const input = await request(),
        op = await approved(input);
      const connector: OutlookDraftConnector = {
        ...outlook,
        create: async (target, value) => {
          await outlook.create(target, value);
          await memory().change(input.source, "redirect", {
            kind: "revise",
            brief: { ...brief, objective: "New instructions" },
          });
        },
      };
      const result = await build()
        .drafts(memory(), { ...options(), outlook: connector })
        .execute(op);
      assert.equal(result.state, "stale");
      assert.equal(result.status, "warning");
      assert.equal((await service().reconcile(op)).state, "stale");
      assert.equal(writes.filter((id) => id === op).length, 1);
    },
  );

  await t.test(
    "disconnect and reconnect of the same mailbox cannot restore an earlier approval",
    async () => {
      const op = await approved(await request()),
        before = writes.length;
      const selected = async () => {
        const list = await admin().run({ action: "list" });
        assert.equal(list.kind, "list");
        return list.rows.find((r) => r.source === "outlook")!.revision;
      };
      const review = await admin().run({
        action: "disconnect",
        source: "outlook",
        revision: await selected(),
      });
      assert.equal(review.kind, "review");
      await admin().run({ action: "confirm", source: "outlook", token: review.token });
      await assert.rejects(service().execute(op));
      await admin().run({
        action: "save",
        source: "outlook",
        revision: await selected(),
        resources: [resource],
      });
      await assert.rejects(service().execute(op));
      assert.equal(writes.length, before);
    },
  );
});
