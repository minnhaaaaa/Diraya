import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  assignmentMemory,
  collaborationCards,
  submitCollaboration,
  type CollaborationOptions,
  type SharedChange,
} from "../src/index.ts";
import { collaboration } from "../src/collaboration.ts";

let db: PGlite;
const schema = await readFile(new URL("../assignments.sql", import.meta.url), "utf8");

const tenant = "test";
const alice = "first",
  bob = "second",
  group = "group-chat";
const names = new Map([
  [alice, "Reader"],
  [bob, "الزميل"],
]);
const rejected = /Collaboration unavailable|Invalid work update|Invalid collaboration action/;
const noRead = async () => assert.fail("Tracking work should never call a reader");
const cards = collaborationCards("en", names, "Asia/Dubai");
const arabic = collaborationCards("ar", names, "Asia/Dubai");

async function shared(activity: string) {
  const owner = { tenant, actor: alice, conversation: "personal" };
  const memory = assignmentMemory({
    db,
    chat: owner,
    authorize: async () => true,
    allowText: async () => true,
  });
  const assignment = await memory.start(
    activity,
    {
      objective: "Check the bilingual cards",
      purpose: "private context",
      constraints: ["private task"],
      completionCheck: "private check",
    },
    null,
  );
  let members = [alice, bob];
  const policy: Pick<CollaborationOptions, "authorize" | "allowText"> = {
    authorize: async () => true,
    allowText: async () => true,
  };
  function session(actor: string, personal = false) {
    return collaboration(
      db,
      tenant,
      { answer: noRead, reopen: noRead },
      {
        chat: {
          tenant,
          actor,
          conversation: personal ? "personal" : group,
          kind: personal ? "personal" : "group",
        },
        members: async () => members,
        ...policy,
      },
    );
  }
  const me = () => session(alice, true);
  const invite = () => me().preview(assignment, group, members);
  const confirm = async () => me().confirm((await invite()).token);
  let ref = await confirm();
  const view = (actor = alice) => session(actor).summary(assignment.id);
  let serial = 0;
  const change = async (edit: SharedChange, actor = alice) => {
    ref = await session(actor).change(ref, String(++serial), edit);
    return view();
  };
  const add = async (text: string, dependsOn?: string) =>
    (await change({ kind: "add", text, dependsOn })).work.at(-1)!.id;
  const done = (item: string) => change({ kind: "update", item, state: "done" }, bob);
  return {
    view,
    change,
    add,
    done,
    session,
    policy,
    invite,
    confirm,
    memory,
    assignment,
    ref,
    replace: () => {
      members = [alice, "replacement"];
    },
  };
}

describe("Shared assignment progress", () => {
  before(async () => {
    db = new PGlite();
    await db.exec(schema);
  });
  after(async () => {
    await db.close();
  });
  test("a correction reopens only its branch, retaining independent reports and discarding stale notes", async () => {
    const { change, add, done, view } = await shared("correction");
    const parent = await add("Check wording");
    const next = await add("Check layout", parent);
    const last = await add("Review card", next);
    const independent = await add("Verify link");
    await assert.rejects(done(next), rejected);
    const started = await change(
      { kind: "update", state: "working", item: parent, text: "Reviewing labels" },
      bob,
    );
    assert.deepEqual(started.progress, { total: 4, done: 0, working: 1, open: 1, blocked: 2 });
    await done(parent);
    await change({ kind: "decide", item: next, text: "Use previous width" });
    await done(next);
    await done(last);
    await done(independent);
    assert.equal((await view()).progress.done, 4);
    const corrected = await change({ kind: "correct", item: parent, text: "تحقق من العناوين بالعربية" }, bob);
    assert.equal(corrected.work[0]?.title, "تحقق من العناوين بالعربية");
    assert.deepEqual(
      corrected.work.map((w) => [w.state, w.waiting]),
      [
        ["open", false],
        ["open", true],
        ["open", true],
        ["done", false],
      ],
    );
    assert.deepEqual(corrected.progress, { total: 4, done: 1, blocked: 2, working: 0, open: 1 });
    assert.deepEqual(await view(bob), corrected);
    assert.doesNotMatch(JSON.stringify(corrected), /previous width|Check wording|Reviewing labels|private/);
    assert.equal(corrected.activity.length, 5);
    assert.equal(corrected.activity[0]?.actor, bob);
    assert.equal(corrected.activity[0]?.action, "correct");
    assert.ok(corrected.activity[0]?.at instanceof Date);
    await db.exec(schema);
    assert.deepEqual(await view(), corrected);
  });

  test("a conflict waits for an authorised decision without stopping independent work", async () => {
    const { change, add, done, view, policy } = await shared("dispute");
    const item = await add("Review the wording");
    const dependent = await add("Format", item);
    const other = await add("Review the citations");
    await change({ kind: "dispute", item, text: "Which wording should we use?" }, bob);
    await assert.rejects(done(item), rejected);
    await assert.rejects(done(dependent), rejected);
    await assert.rejects(change({ kind: "correct", item, text: "Ignore the dispute" }), rejected);
    policy.authorize = async (a) => !(a.action === "decide" && a.chat.actor === bob);
    const decision = { kind: "decide", item, text: "Use the Arabic labels" } as const;
    await assert.rejects(change(decision, bob), rejected);
    assert.equal((await done(other)).progress.done, 1);
    const result = await change(decision);
    assert.equal(result.work[0]?.decision, decision.text);
    assert.equal(result.work[0]?.note, null);
    assert.equal(result.work[1]?.waiting, true);
    await done(item);
    assert.equal((await view()).work[1]?.waiting, false);
    const blocked = await change({
      kind: "update",
      state: "blocked",
      item: dependent,
      text: "Awaiting review",
    });
    assert.equal(blocked.progress.blocked, 1);
    assert.match(JSON.stringify(cards.summary(blocked)), /Awaiting review/);
    assert.equal((await done(dependent)).progress.done, 3);
  });

  test("Teams submissions are versioned, attributed to the caller and usable in English and Arabic", async () => {
    const { session, view, ref, assignment, memory, invite, confirm } = await shared("cards");
    const original = cards.summary(await view());
    const add = original.content.body.find((b) => "actions" in b)!.actions[0]!.card.actions[0]!.data;
    const input = { ...add, task: "تحقق من الصفحة", actor: alice };
    await assert.rejects(submitCollaboration(session(alice, true), "private", input), rejected);
    const saved = await submitCollaboration(session(bob), "add", input);
    assert.deepEqual(await submitCollaboration(session(bob), "add", input), saved);
    await assert.rejects(submitCollaboration(session(bob), "add", { ...input, task: "Changed" }), rejected);
    const first = await view();
    assert.deepEqual(saved, first);
    assert.equal(first.work.length, 1);
    assert.equal(first.activity[0]?.actor, bob);
    const arabicCard = arabic.summary(first).content;
    assert.equal(arabicCard.rtl, true);
    assert.ok(arabicCard.body.every((block) => !("horizontalAlignment" in block)));
    assert.match(JSON.stringify(arabicCard), /آخر التغييرات/);
    assert.match(JSON.stringify(arabicCard), /الزميل/);
    const progress = arabicCard.body.find((b) => "actions" in b)!.actions[1]!.card.actions[0]!.data;
    const payload = {
      ...progress,
      item: first.work[0]!.id,
      operation: "blocked",
      detail: "بانتظار المراجعة",
    };
    await submitCollaboration(session(alice), "block", payload);
    assert.equal((await view()).progress.blocked, 1);
    await assert.rejects(
      submitCollaboration(session(alice), "stale", { ...payload, operation: "done" }),
      rejected,
    );
    const current = cards.summary(await view()).content;
    const fix = current.body.find((b) => "actions" in b)!.actions[1]!.card.actions[0]!.data;
    await submitCollaboration(session(bob), "fix", {
      ...fix,
      item: payload.item,
      operation: "correct",
      detail: "Check both pages",
    });
    assert.equal((await view()).work[0]?.title, "Check both pages");
    const goal = cards.summary(await view()).content.actions[1]!.card.actions[0]!.data;
    const changed = await submitCollaboration(session(alice), "redirect", {
      ...goal,
      goal: "Check the corrected pages",
    });
    assert.equal(changed.id, ref.id);
    assert.equal((await invite()).objective, "Check the corrected pages");
    assert.deepEqual(await confirm(), {
      id: changed.id,
      revision: changed.revision,
      version: changed.version,
    });
    assert.equal((await memory.resume(ref.id)).objective, assignment.objective);
    assert.doesNotMatch(JSON.stringify(cards.summary(await view())), /private|بانتظار المراجعة|fingerprint/);
  });

  test("screen every branch, reject invalid submissions and clear the old audience's work on replacement", async () => {
    const { session, policy, view, add, ref, invite, confirm, replace, change, assignment } =
      await shared("screen");
    const current = session(alice);
    for (const text of [" ", "a".repeat(2001), "\u202e", "t\0x"])
      await assert.rejects(current.change(ref, "bad", { kind: "add", text }), rejected);
    await assert.rejects(
      current.change(ref, "bad", { kind: "add", text: "No source", finding: "missing" }),
      rejected,
    );
    policy.allowText = async (_, text) => text !== "Restricted";
    await assert.rejects(change({ kind: "add", text: "Re\u202estricted" }), rejected);
    const id = await add("Parent");
    await add("Dependent", id);
    const separate = await add("Independent");
    await assert.rejects(change({ kind: "update", item: id, state: "blocked" }), rejected);
    policy.allowText = async (access, text) => access.action !== "read" || text !== "Parent";
    const filtered = await view();
    assert.deepEqual(
      filtered.work.map((w) => w.id),
      [separate],
    );
    assert.equal(filtered.progress.total, 1);
    assert.equal(filtered.activity.length, 1);
    assert.doesNotMatch(JSON.stringify(cards.summary(filtered)), /Parent|Dependent/);
    await assert.rejects(change({ kind: "correct", item: id, text: "leak" }), rejected);
    policy.authorize = async (a) => !(a.target === separate && a.report === "done");
    await assert.rejects(change({ kind: "update", item: separate, state: "done" }), rejected);
    await change({ kind: "redirect", text: "Current group only" });
    replace();
    await assert.rejects(view(), rejected);
    assert.equal((await invite()).objective, assignment.objective);
    await confirm();
    const replacement = await view("replacement");
    assert.equal(replacement.objective, assignment.objective);
    assert.deepEqual(replacement.work, []);
    assert.deepEqual(replacement.activity, []);
    await assert.rejects(view(bob), rejected);
  });

  test("simultaneous edits keep one winner and a failed event rolls its work back", async () => {
    const { session, view, ref, memory, assignment } = await shared("race");
    const results = await Promise.allSettled(
      [alice, bob].map((actor) => session(actor).change(ref, "race", { kind: "add", text: actor })),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const winner = await view();
    const actor = winner.activity[0]!.actor;
    assert.equal(winner.work[0]?.title, actor);
    await assert.rejects(session(actor).change(winner, "race", { kind: "add", text: "Replay" }), rejected);
    assert.deepEqual(await view(), winner);
    const paused = await session(actor).change(winner, "pause", { kind: "pause" });
    await assert.rejects(
      session(actor).change(paused, "advance", { kind: "update", item: winner.work[0]!.id, state: "done" }),
      rejected,
    );
    const revised = await session(actor).change(paused, "edit", {
      kind: "correct",
      item: winner.work[0]!.id,
      text: "Corrected",
    });
    assert.equal((await view()).status, "paused");
    await session(actor).change(revised, "cancel", { kind: "cancel" });
    const closed = await view();
    assert.equal(closed.progress.total, 0);
    assert.equal(cards.summary(closed).content.actions.length, 1);
    await memory.remove(assignment);
    assert.deepEqual(
      (await db.query("SELECT * FROM assignment_work WHERE assignment=$1", [assignment.id])).rows,
      [],
    );
  });

  test("a lost refresh retries the committed form once, and a changed goal preserves disputes but reopens reports", async () => {
    const { view, session, policy, ref, assignment } = await shared("lost-refresh");
    const form = { action: "add", ...ref, task: "Check the citation" };
    policy.authorize = async (access) => access.version === ref.version;
    await assert.rejects(submitCollaboration(session(bob), "lost", form), rejected);
    policy.authorize = async () => true;
    const retry = await submitCollaboration(session(bob), "lost", form);
    const current = await view();
    assert.deepEqual(retry, current);
    assert.equal(current.work.length, 1);
    assert.equal(current.activity.length, 1);
    const first = current.work[0]!.id;
    const done = await session(alice).change(current, "done", { kind: "update", item: first, state: "done" });
    await session(bob).change(done, "more", { kind: "add", text: "Check formatting" });
    const second = await view();
    const dispute = await session(bob).change(second, "conflict", {
      kind: "dispute",
      item: second.work[1]!.id,
      text: "Choose a width",
    });
    await session(alice).change(dispute, "redirect", { kind: "redirect", text: "Check both languages" });
    const goal = await view();
    assert.equal(goal.id, assignment.id);
    assert.deepEqual(
      goal.work.map((w) => w.state),
      ["open", "disputed"],
    );
    assert.equal(goal.progress.done, 0);
  });
});
