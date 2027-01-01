import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  citationUrl,
  teamsRoster,
  sourceManagement,
  collaborationCards,
  submitCollaboration,
  type Library,
  type Models,
  type SharedRef,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

test("Teams citation links request the cited PDF page without changing source or message URLs", () => {
  const url = "https://unit.sharepoint.com/Shared%20Documents/Guide.PDF?web=1";
  const page = { title: "Guide.PDF", url, page: 3, version: "v1", partial: false };
  assert.equal(citationUrl(page), url + "#page=3");
  assert.equal(page.url, url);
  assert.equal(citationUrl({ ...page, url: url + "#page=1" }), url + "#page=3");
  assert.equal(citationUrl({ ...page, url: url + "#section" }), url + "#section");
  assert.equal(citationUrl({ ...page, source: "outlook", attachment: true }), url);
  assert.equal(citationUrl({ ...page, url: "https://unit.sharepoint.com/doc" }), "https://unit.sharepoint.com/doc");
  assert.equal(citationUrl({ ...page, page: 0 }), url);
  assert.throws(() => citationUrl({ ...page, url: "https://name@unit.sharepoint.com/Guide.pdf" }));
  assert.throws(() => citationUrl({ ...page, url: "http://unit.sharepoint.com/Guide.pdf" }));
});

const tenant = "tenant";
const owner = "owner",
  peer = "peer",
  third = "third";
const people = [owner, peer];
const destination = "19:group@thread.v2";
const names = new Map([
  [owner, "Reader"],
  [peer, "الزميل"],
]);
const english = collaborationCards("en", names),
  arabic = collaborationCards("ar", names);
const objective = "Check the retrieval settings.";
const brief = {
  objective,
  purpose: "private purpose",
  constraints: ["hidden instruction"],
  completionCheck: "private review",
};
const privateQuestion = "Which constant is used for private lookup RRF-10?";
const commonQuestion = "What is the setting for RRF-60?";
const common = "RRF-60 uses a rank fusion constant of 60.";
const restricted = "RRF-10 is a restricted test passage.";
const denied = /Collaboration unavailable/;

test("Teams roster reads delegated membership across pages and fails closed on unknown identities", async () => {
  let failure = "";
  const calls: string[] = [];
  const members = teamsRoster(
    async (org, actor) => {
      assert.equal(org, tenant);
      assert.equal(actor, owner);
      return "test-only";
    },
    async (input, init) => {
      const url = String(input);
      calls.push(url);
      assert.equal(init?.redirect, "error");
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-only");
      const root = "https://graph.microsoft.com/v1.0/chats/" + encodeURIComponent(destination);
      assert.ok(url.startsWith(root));
      if (url === root + "?$expand=members")
        return Response.json({
          id: destination,
          tenantId: tenant,
          chatType: failure === "private" ? "oneOnOne" : "group",
        });
      if (failure === "revoked") return new Response(null, { status: 403 });
      const last = url.includes("?skip");
      const row = {
        "@odata.type": "#microsoft.graph.aadUserConversationMember",
        tenantId: tenant,
        userId: last ? peer : owner,
      };
      if (last && failure === "foreign") row.tenantId = "other";
      if (last && failure === "unknown") row["@odata.type"] = "unsupported";
      if (last && failure === "duplicate") row.userId = owner;
      const next = failure === "redirect" ? "https://example.org/blocked" : root + "/members?skip=1";
      return Response.json({
        value: [row],
        ...(!last || failure === "cycle" ? { "@odata.nextLink": next } : {}),
      });
    },
  );
  const scope = { tenant, actor: owner, destination };
  assert.deepEqual(await members(scope), people);
  assert.equal(calls.length, 3);
  for (failure of ["private", "revoked", "foreign", "unknown", "duplicate", "redirect", "cycle"])
    await assert.rejects(members(scope), /membership unavailable/, failure);
});

test("a small Teams roster needs one live read, with paged fallback and no cached membership", async () => {
  let calls = 0;
  const rows = people.map(userId => ({ "@odata.type": "#microsoft.graph.aadUserConversationMember",
    tenantId: tenant, userId }));
  const chat = { id: destination, tenantId: tenant, chatType: "group", members: rows,
    "members@odata.nextLink": undefined as string | undefined };
  const roster = teamsRoster(async () => "delegated", async input => {
    calls++;
    return Response.json(String(input).endsWith("/members") ? { value: rows } : chat);
  });
  const scope = { tenant, actor: owner, destination };
  assert.deepEqual(await roster(scope), people);
  assert.equal(calls, 1);
  chat.members = rows.slice(0, 1);
  chat["members@odata.nextLink"] = "https://example.org/untrusted";
  assert.deepEqual(await roster(scope), people);
  assert.equal(calls, 3);
  chat["members@odata.nextLink"] = undefined;
  chat.members = [{...rows[0]!, tenantId: "other"}];
  await assert.rejects(roster(scope), /membership unavailable/);
  chat.members = Array(25).fill(rows[0]);
  assert.deepEqual(await roster(scope), people);
  assert.equal(calls, 6);
});

test("multiplayer collaboration in one durable assignment", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "diraya-group-"));
  const open = () => new PGlite(folder, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(folder, { recursive: true, force: true });
  });
  for (const file of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + file, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  let roster = [...people],
    forbid = "",
    role = "",
    denyLiveRead = false,
    rejectText = "",
    label = "guide",
    etag = "1";
  const library: Library = {
    tenant,
    drive: "documents",
    changes: async () => ({
      cursor: "next",
      more: false,
      changes: [
        { item: "guide", etag },
        { item: "private", etag: "1" },
      ],
    }),
    isCurrent: async (f) => (f.item === "guide" ? f.etag === etag : f.etag === "1"),
    download: async (f) => pdf(f.item === "guide" ? common : restricted),
    inspect: async (f, reader) => {
      if (
        !(await library.isCurrent(f)) ||
        forbid === f.item + "/" + reader ||
        (f.item === "private" && reader !== owner)
      )
        return null;
      return { title: f.item === "guide" ? label : "restricted-title", url: "https://example.org/" + f.item };
    },
  };
  const inputs: string[][] = [];
  const views: string[][] = [];
  let onGenerate = async () => {},
    onEmbed = async () => {},
    onVerify = async () => {};
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts) => {
      await onEmbed();
      return texts.map(() => [1, 0]);
    },
    generate: async (q, pages) => {
      inputs.push([q, ...pages.map((p) => p.text)]);
      await onGenerate();
      const p = pages[0]!;
      return [
        {
          evidence: p.id,
          statement: q.startsWith("ما") ? "قيمة الثابت هي 60." : "A generated reply.",
          quote: p.text,
        },
      ];
    },
    verify: async () => {
      await onVerify();
      return [true];
    },
  };
  const brain = () =>
    companyBrain({
      db,
      library,
      models,
      authorize: async (_, action, request) => {
        if (action === "generate" && request) views.push([...request.audience]);
        return true;
      },
      allowText: async () => true,
    });
  function memory(actor = owner) {
    return assignmentMemory({
      db,
      chat: { tenant, actor, conversation: "personal-" + actor },
      authorize: async () => true,
      allowText: async () => true,
    });
  }
  const privateChat = (actor: string) => "personal-" + actor;
  function client(
    actor: string,
    kind: "personal" | "group" = "group",
    conversation = kind === "personal" ? privateChat(actor) : destination,
    org = tenant,
  ) {
    return brain().collaborate({
      chat: { tenant: org, actor, kind, conversation },
      members: async (where) => {
        assert.equal(where.tenant, tenant);
        assert.equal(where.destination, destination);
        return roster;
      },
      authorize: async (access, phase) =>
        !(denyLiveRead && phase === "live" && access.action === "read") &&
        role !== access.chat.actor + "/" + access.action,
      allowText: async (_, text) => text !== rejectText,
    });
  }
  const privateOwner = () => client(owner, "personal");
  const privatePeer = () => client(peer, "personal");
  await brain().connect();
  await brain().syncPage();
  for (let i = 0; i < 2; i++) assert.equal(await brain().indexNext(), "indexed");
  const task = await memory().start("start", brief, null, {
    drive: library.drive,
    question: privateQuestion,
  });
  await t.test("shared timeline pages delivered turns and edits, with live source and roster checks", async () => {
    const fresh = await memory().start("timeline", brief, null);
    const invitation = await privateOwner().preview(fresh, destination, people);
    let ref = await privateOwner().confirm(invitation.token);
    const room = client(owner);
    const unsent = await room.ask(ref, commonQuestion);
    assert.equal(unsent.status, "answered");
    assert.equal((await privatePeer().history(ref)).entries.length, 1);
    for (let n = 0; n < 7; n++) {
      const answer = await room.ask(ref, commonQuestion);
      await room.delivered(answer, "turn-" + n, "reply-" + n);
      await room.delivered(answer, "turn-" + n, "repeat");
    }
    ref = await room.change(ref, "open", { kind: "add", text: "Initial scope" });
    const item = (await room.summary(ref.id)).work[0]!.id;
    ref = await room.change(ref, "fix", { kind: "correct", item, text: "Revised scope" });
    async function all() {
      const entries = [];
      let cursor: string | undefined;
      do {
        const page = await privatePeer().history(ref, cursor);
        entries.push(...page.entries);
        cursor = page.next;
      } while (cursor);
      return entries;
    }
    const visible = await all();
    assert.deepEqual(visible.filter(e => e.reply).map(e => e.reply), Array.from({length:7}, (_,i) => "reply-" + i));
    assert.deepEqual(visible.slice(-2).map(e => e.text), ["Initial scope", "Revised scope"]);
    assert.doesNotMatch(JSON.stringify(visible), /hidden instruction|private purpose/);
    forbid = "guide/peer";
    assert.equal((await all()).filter(e => e.reply).length, 0);
    forbid = "";
    roster.push(third);
    await assert.rejects(privatePeer().history(ref), denied);
    const changed = await privateOwner().preview(fresh, destination, roster);
    ref = await privateOwner().confirm(changed.token);
    assert.deepEqual((await all()).map(e => e.text), [objective]);
    roster = [...people];
    await memory().remove(fresh);
  });

  const preview = () => privateOwner().preview(task, destination, people);
  let shared: SharedRef;
  await t.test(
    "only the original personal chat can preview the objective, never its private history",
    async () => {
      await assert.rejects(privatePeer().preview(task, destination, people), denied);
      await assert.rejects(client(owner).preview(task, destination, people), denied);
      await assert.rejects(client(owner, "personal", "other").preview(task, destination, people), denied);
      await assert.rejects(privateOwner().preview(task, destination, [owner, peer, peer]), denied);
      await assert.rejects(privateOwner().preview(task, destination, [owner, third]), denied);
      await assert.rejects(client(peer).summary(task.id), denied);
      rejectText = objective;
      await assert.rejects(preview(), denied);
      rejectText = "";
      role = "owner/invite";
      await assert.rejects(preview(), denied);
      role = "";
      const proposed = await preview();
      assert.equal(proposed.objective, objective);
      assert.deepEqual(proposed.audience, people);
      assert.doesNotMatch(JSON.stringify(proposed), /private|hidden|RRF-10/);
      await assert.rejects(privatePeer().confirm(proposed.token), denied);
      roster.push(third);
      await assert.rejects(privateOwner().confirm(proposed.token), denied);
      roster = [...people];
      await db.query("UPDATE assignment_invitations SET expires_at=now()");
      await assert.rejects(privateOwner().confirm(proposed.token), denied);
    },
  );

  await t.test(
    "bind the confirmed group once, keep the same ID and isolate private and shared access",
    async () => {
      const first = await preview(),
        last = await preview();
      await assert.rejects(privateOwner().confirm(first.token), denied);
      const card = english.invitation(last);
      assert.doesNotMatch(JSON.stringify(card), /private purpose|hidden instruction|RRF-10|personal-owner/);
      assert.equal(card.content.actions[0]!.title, "Share assignment");
      shared = await submitCollaboration(privateOwner(), "join", card.content.actions[0]!.data);
      assert.equal(shared.id, task.id);
      await assert.rejects(privateOwner().confirm(last.token), denied);
      const summary = await client(peer).summary(task.id);
      assert.equal(summary.objective, last.objective);
      assert.equal(summary.lead, owner);
      assert.deepEqual(summary.findings, []);
      assert.doesNotMatch(JSON.stringify(summary), /personal-|private|hidden|RRF-10/);
      await assert.rejects(memory(peer).resume(task.id), /unavailable/);
      await assert.rejects(client(third).summary(task.id), denied);
      await assert.rejects(client(peer, "group", "other").summary(task.id), denied);
      assert.throws(() => client(peer, "group", destination, "other"), denied);
      role = "peer/read";
      await assert.rejects(client(peer).summary(task.id), denied);
      role = "";
    },
  );

  await t.test(
    "private questions use just the employee's grants and shared prompts exclude restricted material",
    async () => {
      const personal = await privateOwner().ask(shared, privateQuestion);
      assert.equal(personal.status, "answered");
      assert.equal(personal.claims[0]?.citation.quote, restricted);
      assert.deepEqual(views.at(-1), [owner]);
      const before = inputs.length;
      assert.equal((await client(peer).ask(shared, privateQuestion)).status, "insufficient_evidence");
      assert.equal(inputs.length, before);
      const answer = await client(peer).ask(shared, "ما قيمة الثابت RRF-٦٠؟");
      assert.equal(answer.status, "answered");
      assert.deepEqual(views.at(-1), people);
      assert.equal(inputs.at(-1)!.length, 2);
      assert.equal(inputs.at(-1)![1], common);
      await assert.rejects(privateOwner().previewFinding(shared, privateQuestion), denied);
      await assert.rejects(client(owner).previewFinding(shared, commonQuestion), denied);
      assert.equal((await memory().resume(task.id)).question, privateQuestion);
    },
  );

  await t.test("a changed roster blocks model access, verification and final disclosure", async () => {
    const before = inputs.length;
    const join = async () => {
      roster = [...people, third];
    };
    onEmbed = join;
    await assert.rejects(client(owner).ask(shared, commonQuestion), denied);
    assert.equal(inputs.length, before);
    roster = [...people];
    onEmbed = async () => {};
    onGenerate = join;
    onVerify = async () => assert.fail("verification used a stale audience");
    await assert.rejects(client(owner).ask(shared, commonQuestion), denied);
    roster = [...people];
    onGenerate = async () => {};
    onVerify = join;
    await assert.rejects(client(owner).ask(shared, commonQuestion), denied);
    await assert.rejects(client(owner).summary(shared.id), denied);
    roster = [...people];
    onVerify = async () => {};
  });
  await t.test("only the proposer can confirm the exact page and brief previews expire", async () => {
    const preview = await privatePeer().previewFinding(shared, commonQuestion);
    assert.deepEqual(preview.audience, people);
    assert.equal(preview.citation.quote, common);
    assert.doesNotMatch(JSON.stringify(preview), /A generated reply|What is the setting/);
    const publish = { kind: "publish", finding: preview.id } as const;
    await assert.rejects(privateOwner().change(shared, "wrong-owner", publish), denied);
    await assert.rejects(client(peer).change(shared, "wrong-chat", publish), denied);
    await assert.rejects(client(peer, "personal", "other").change(shared, "wrong-personal", publish), denied);
    label = "renamed";
    await assert.rejects(privatePeer().change(shared, "renamed", publish), denied);
    label = "guide";
    forbid = "guide/owner";
    await assert.rejects(privatePeer().change(shared, "lost-access", publish), denied);
    forbid = "";
    role = "peer/publish";
    await assert.rejects(privatePeer().change(shared, "lost-role", publish), denied);
    role = "";
    rejectText = common;
    await assert.rejects(privatePeer().change(shared, "excluded", publish), denied);
    rejectText = "";
    await db.query("UPDATE assignment_findings SET expires_at=now()");
    await assert.rejects(privatePeer().change(shared, "expired", publish), denied);
    assert.deepEqual((await client(owner).summary(task.id)).findings, []);
  });

  await t.test(
    "publish once, recover across a database restart and rebuild citations without another provider call",
    async (recovery) => {
      const proposed = await privatePeer().previewFinding(shared, commonQuestion);
      const publish = { kind: "publish", finding: proposed.id } as const;
      const old = shared;
      const card = arabic.contribution(proposed);
      assert.equal(card.content.actions[0]!.title, "مشاركة المقتطف");
      assert.equal(card.content.rtl, true);
      assert.doesNotMatch(JSON.stringify(card.content.actions), /RRF-60|example.org|reply/);
      shared = await submitCollaboration(privatePeer(), "share", card.content.actions[0]!.data);
      const before = inputs.length;
      await db.close();
      db = open();
      assert.deepEqual(await privatePeer().change(old, "share", publish), shared);
      await assert.rejects(privatePeer().change(old, "share", { ...publish, finding: "different" }), denied);
      const renewed = await preview();
      assert.deepEqual(await privateOwner().confirm(renewed.token), shared);
      const summary = await client(owner).summary(task.id);
      assert.equal(summary.findings.length, 1);
      const rendered = english.summary(summary);
      assert.match(JSON.stringify(rendered), /rank fusion constant/);
      assert.doesNotMatch(
        JSON.stringify(rendered),
        /restricted|generated reply|What is the setting|private purpose|fingerprint/,
      );
      assert.deepEqual(
        await submitCollaboration(client(peer), "refresh", rendered.content.actions[0]!.data),
        summary,
      );
      await assert.rejects(submitCollaboration(client(peer), "forged", { action: "takeover" }), /Invalid/);
      assert.deepEqual(summary.findings[0]?.citation, proposed.citation);
      assert.equal(summary.findings[0]?.actor, peer);
      assert.equal(inputs.length, before);
      const saved = await db.query("SELECT * FROM assignment_findings");
      assert.equal(saved.rows.length, 1);
      assert.doesNotMatch(
        JSON.stringify(saved.rows),
        /RRF-60|example.org|setting|generated reply|rank fusion/,
      );
      assert.equal(
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM brain_chunks")).rows[0]!.n,
        2,
      );
      await recovery.test(
        "a follow-up can use exactly the selected contribution without private context",
        async () => {
          const followUp = "What does this passage say?";
          onEmbed = async () => assert.fail("a selected passage must not search other material");
          const answer = await client(owner).ask(shared, followUp, proposed.id);
          assert.equal(answer.status, "answered");
          assert.equal(answer.claims[0]?.citation.quote, common);
          assert.deepEqual(inputs.at(-1), [followUp, common]);
          assert.equal(
            (await client(owner).ask(shared, privateQuestion, proposed.id)).status,
            "insufficient_evidence",
          );
          const calls = inputs.length;
          denyLiveRead = true;
          await assert.rejects(client(owner).ask(shared, followUp, { index: 0 }), denied);
          await assert.rejects(client(owner).ask(shared, followUp), denied);
          assert.equal(inputs.length, calls);
          denyLiveRead = false;
          role = "owner/read";
          await assert.rejects(client(owner).ask(shared, followUp, proposed.id), denied);
          role = "";
          forbid = "guide/peer";
          await assert.rejects(client(owner).ask(shared, followUp, proposed.id), denied);
          forbid = "";
          await assert.rejects(client(owner).ask(shared, followUp, "unknown"), denied);
          onEmbed = async () => {};
        },
      );
      for (const reader of people) {
        forbid = "guide/" + reader;
        assert.deepEqual((await client(peer).summary(task.id)).findings, []);
      }
      forbid = "";
      etag = "2";
      assert.deepEqual((await client(owner).summary(task.id)).findings, []);
      etag = "1";
      rejectText = common;
      assert.deepEqual((await client(owner).summary(task.id)).findings, []);
      rejectText = "";
      await assert.rejects(
        client(owner).change(shared, "remove", { kind: "withdraw", finding: proposed.id }),
        denied,
      );
      shared = await client(peer).change(shared, "remove", { kind: "withdraw", finding: proposed.id });
      assert.deepEqual((await client(owner).summary(task.id)).findings, []);
      assert.equal((await db.query("SELECT * FROM assignment_findings")).rows.length, 0);
    },
  );

  await t.test(
    "correcting work stops an in-flight answer and invalidates previews without changing the private request",
    async () => {
      const added = await client(owner).change(shared, "add-review", {
        kind: "add",
        text: "Review the answer",
      });
      const item = (await client(peer).summary(added.id)).work[0]!.id;
      const draft = await privatePeer().previewFinding(added, commonQuestion);
      const before = await preview();
      onGenerate = async () => {
        shared = await client(peer).change(added, "correct-review", {
          kind: "correct",
          item,
          text: "راجع الاقتباس",
        });
      };
      onVerify = async () => assert.fail("verified a superseded assignment");
      await assert.rejects(client(owner).ask(added, commonQuestion), denied);
      onGenerate = async () => {};
      onVerify = async () => {};
      await assert.rejects(privateOwner().confirm(before.token), denied);
      await assert.rejects(
        privatePeer().change(shared, "outdated", { kind: "publish", finding: draft.id }),
        denied,
      );
      assert.equal((await memory().resume(task.id)).question, privateQuestion);
      assert.equal((await client(peer).ask(shared, commonQuestion)).status, "answered");
      assert.deepEqual(inputs.at(-1), [commonQuestion, common]);
      assert.equal((await db.query("SELECT * FROM brain_chunks")).rows.length, 2);
    },
  );

  await t.test(
    "handoff transfers coordination only, stops the active answer and preserves the private owner",
    async () => {
      role = "owner/handoff";
      await assert.rejects(client(owner).change(shared, "hand", { kind: "handoff", to: peer }), denied);
      role = "";
      await assert.rejects(client(owner).change(shared, "hand", { kind: "handoff", to: third }), denied);
      const prior = shared;
      onGenerate = async () => {
        shared = await client(owner).change(prior, "hand", { kind: "handoff", to: peer });
      };
      onVerify = async () => assert.fail("superseded work reached verification");
      await assert.rejects(client(owner).ask(prior, commonQuestion), denied);
      onGenerate = async () => {};
      onVerify = async () => {};
      assert.equal((await client(peer).summary(task.id)).lead, peer);
      assert.equal((await client(peer).summary(task.id)).work[0]?.title, "راجع الاقتباس");
      assert.equal(shared.id, task.id);
      await assert.rejects(memory(peer).resume(task.id), /unavailable/);
      assert.equal((await privatePeer().ask(shared, privateQuestion)).status, "insufficient_evidence");
      assert.equal((await memory().resume(task.id)).question, privateQuestion);
      shared = await client(owner).change(shared, "control", { kind: "takeover" });
      assert.equal((await client(peer).summary(task.id)).lead, owner);
    },
  );

  await t.test(
    "simultaneous controls allow one writer and paused work cannot issue a new model call",
    async () => {
      const preview = await privatePeer().previewFinding(shared, commonQuestion);
      const prior = shared;
      const attempts = await Promise.allSettled(
        people.map((actor) => client(actor).change(prior, "pause-" + actor, { kind: "pause" })),
      );
      const accepted = attempts.filter((a) => a.status === "fulfilled");
      assert.equal(accepted.length, 1);
      shared = accepted[0]!.value;
      assert.equal((await client(peer).summary(task.id)).status, "paused");
      const before = inputs.length;
      await assert.rejects(client(peer).ask(shared, commonQuestion), denied);
      assert.equal(inputs.length, before);
      shared = await client(peer).change(shared, "resume", { kind: "resume" });
      await assert.rejects(
        privatePeer().change(shared, "stale", { kind: "publish", finding: preview.id }),
        denied,
      );
      assert.equal((await client(peer).summary(task.id)).status, "active");
    },
  );

  await t.test(
    "a replacement audience receives no previous contributions and departed members lose future access",
    async () => {
      const finding = await privateOwner().previewFinding(shared, commonQuestion);
      shared = await privateOwner().change(shared, "publish", { kind: "publish", finding: finding.id });
      assert.equal((await client(peer).summary(task.id)).findings.length, 1);
      roster = [owner, third];
      await assert.rejects(client(owner).summary(task.id), denied);
      await assert.rejects(client(peer).ask(shared, commonQuestion), denied);
      const replacement = await privateOwner().preview(task, destination, roster);
      shared = await privateOwner().confirm(replacement.token);
      assert.deepEqual((await client(third).summary(task.id)).findings, []);
      assert.deepEqual((await client(third).summary(task.id)).work, []);
      assert.deepEqual((await client(third).summary(task.id)).activity, []);
      await assert.rejects(client(peer).summary(task.id), denied);
      await assert.rejects(privatePeer().ask(shared, commonQuestion), denied);
      shared = await client(third).change(shared, "stop", { kind: "cancel" });
      assert.equal((await client(owner).summary(task.id)).status, "cancelled");
      await assert.rejects(client(owner).change(shared, "revive", { kind: "resume" }), denied);
      await assert.rejects(client(owner).ask(shared, commonQuestion), denied);
      assert.equal((await memory().resume(task.id)).question, privateQuestion);
    },
  );

  await t.test(
    "a private edit invalidates the old projection, pending invitation and in-flight group answer",
    async () => {
      roster = [...people];
      const second = await memory().start("second", brief, null);
      const invitation = await privateOwner().preview(second, destination, people);
      const group = await privateOwner().confirm(invitation.token);
      const earlier = await privateOwner().preview(second, destination, people);
      onVerify = async () => {
        await memory().change(second, "edit", {
          kind: "revise",
          brief: { ...brief, objective: "new private objective" },
        });
      };
      await assert.rejects(client(peer).ask(group, commonQuestion), denied);
      onVerify = async () => {};
      await assert.rejects(privateOwner().confirm(earlier.token), denied);
      await assert.rejects(client(owner).summary(second.id), denied);
      const revised = await memory().resume(second.id);
      assert.equal(revised.objective, "new private objective");
      await memory().remove(revised);
      await memory().remove(task);
      for (const table of [
        "assignment_invitations",
        "assignment_groups",
        "assignment_findings",
        "assignment_group_events",
        "assignment_work",
      ]) {
        assert.equal((await db.query("SELECT * FROM " + table)).rows.length, 0);
      }
    },
  );
  await t.test(
    "revoking a citation hides its work, dependents, counts and activity. Withdrawal removes them permanently",
    async () => {
      const fresh = await memory().start("with-citation", brief, null);
      const join = await privateOwner().confirm(
        (await privateOwner().preview(fresh, destination, people)).token,
      );
      const proposal = await privatePeer().previewFinding(join, commonQuestion);
      const published = await privatePeer().change(join, "publish", {
        kind: "publish",
        finding: proposal.id,
      });
      const view = () => client(owner).summary(fresh.id);
      const form = english.summary(await view()).content.body.find((b) => "actions" in b)!.actions[0]!.card
        .actions[0]!.data;
      const linked = await submitCollaboration(client(peer), "link", {
        ...form,
        finding: proposal.id,
        task: "Review reference",
      });
      const id = (await view()).work[0]!.id;
      const child = await client(owner).change(linked, "after", {
        kind: "add",
        dependsOn: id,
        text: "Review dependent",
      });
      const other = await client(owner).change(child, "other", { kind: "add", text: "Independent" });
      assert.equal((await view()).progress.total, 3);
      assert.notEqual(other.version, published.version);
      const before = inputs.length;
      await db.close();
      db = open();
      assert.equal((await view()).progress.blocked, 1);
      assert.match(JSON.stringify(english.summary(await view())), /Review reference/);
      forbid = "guide/peer";
      const filtered = await view();
      assert.equal(filtered.progress.total, 1);
      assert.equal(filtered.activity.length, 1);
      assert.doesNotMatch(
        JSON.stringify([filtered, arabic.summary(filtered)]),
        /Review reference|Review dependent|RRF-60|guide/,
      );
      await assert.rejects(
        client(owner).change(other, "guess", { kind: "update", item: id, state: "done" }),
        denied,
      );
      await assert.rejects(
        client(owner).change(other, "new", { kind: "add", finding: proposal.id, text: "No access" }),
        denied,
      );
      forbid = "";
      etag = "2";
      assert.equal((await view()).progress.total, 1);
      etag = "1";
      assert.equal((await view()).progress.total, 3);
      await client(peer).change(other, "remove", { kind: "withdraw", finding: proposal.id });
      assert.equal((await view()).progress.total, 1);
      assert.equal(
        (await db.query("SELECT * FROM assignment_work WHERE assignment=$1", [fresh.id])).rows.length,
        1,
      );
      assert.equal(inputs.length, before);
      await memory().remove(fresh);
    },
  );
  await t.test(
    "admin impact includes shared-only evidence, removes previews and preserves unrelated work",
    async () => {
      const fresh = await memory().start("share-only", brief, null);
      const invite = await privateOwner().preview(fresh, destination, people);
      const joined = await privateOwner().confirm(invite.token);
      const proposal = await privatePeer().previewFinding(joined, commonQuestion);
      const published = await privatePeer().change(joined, "publish", {
        kind: "publish",
        finding: proposal.id,
      });
      const attached = await client(owner).change(published, "review", {
        kind: "add",
        text: "Relies on source",
        finding: proposal.id,
      });
      const unlinked = await client(peer).change(attached, "independent", {
        kind: "add",
        text: "Independent",
      });
      await privateOwner().previewFinding(unlinked, commonQuestion);
      const { run } = sourceManagement({
        db,
        admin: { tenant, actor: "admin" },
        models,
        authorize: async () => true,
        connectors: {},
        reconcile: async () => {},
      });
      const review = await run({ action: "disconnect", source: "sharepoint", revision: "initial" });
      assert.equal(review.kind, "review");
      assert.equal(review.assignments, 1);
      await run({ action: "confirm", source: "sharepoint", token: review.token });
      const summary = await client(peer).summary(fresh.id);
      assert.notEqual(summary.version, unlinked.version);
      assert.deepEqual(
        summary.work.map((item) => item.title),
        ["Independent"],
      );
      assert.equal(summary.activity.length, 1);
      assert.equal(summary.status, "active");
      assert.deepEqual(summary.findings, []);
      assert.deepEqual((await db.query("SELECT * FROM assignment_findings")).rows, []);
      assert.equal((await memory().resume(fresh.id)).sourceWithdrawn, false);
    },
  );
});
