import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  type Models,
  type ConnectedMessages,
  type Library,
  type CollaborationOptions,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

const yes = async () => true;
const tenant = "tenant",
  actor = "owner",
  peer = "peer",
  drive = "docs",
  mail = "approved",
  channel = "T123:C123";
const fact = "The rank fusion constant is 60.";
const privateDetail = "Private unrelated text";
const text = fact + " " + privateDetail;
const target = "What is the rank fusion constant?";
const query = "rank fusion";
const file = pdf("First page", "The rank fusion constant is 60.");
test("connected message retrieval and private contributions", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const name of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + name, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const enable = (source: string, resources: string[]) =>
    db.query("INSERT INTO brain_source_changes(tenant,source,actor,resources) VALUES ($1,$2,$3,$4)", [
      tenant,
      source,
      actor,
      resources,
    ]);
  await enable("slack", [channel]);
  await enable("gmail", [mail]);
  await enable("outlook", [mail]);
  const logs: string[] = [],
    seen: string[][] = [];
  let recentReview = false;
  let gmailVersion = "one",
    slackVersion = "",
    access = true,
    allowShare = true,
    allowFile = false,
    wrongActor = false;
  const timestamp = "1704220800.123456";
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const header = new Headers(init?.headers).get("authorization")!;
    logs.push(url.pathname + " " + header);
    assert.equal(init?.redirect, "error");
    if (url.hostname === "gmail.googleapis.com") {
      assert.match(header, /^Bearer gmail-(peer|owner)$/);
      if (url.pathname.endsWith("/messages")) {
        assert.equal(url.searchParams.get("q"), recentReview ? "before:" + Date.parse("2026-12-02T00:00:00Z") / 1000 : '"rank fusion"');
        return Response.json({ messages: [{ id: "mail1" }] });
      }
      if (url.pathname.endsWith("/attachments/pdf"))
        return Response.json({ data: file.toString("base64url") });
      assert.equal(url.pathname, "/gmail/v1/users/me/messages/mail1");
      return Response.json({
        id: "mail1",
        historyId: gmailVersion,
        labelIds: ["INBOX"],
        payload: {
          mimeType: "multipart/mixed",
          headers: [{ name: "Subject", value: "Restricted subject" }],
          parts: [
            { mimeType: "text/plain", body: { data: Buffer.from(text).toString("base64url") } },
            {
              mimeType: "application/pdf",
              partId: "2",
              filename: "Guide.pdf",
              body: { attachmentId: "pdf", size: file.length },
            },
          ],
        },
      });
    }
    if (url.hostname === "graph.microsoft.com") {
      assert.equal(header, "Bearer outlook-peer");
      if (recentReview && url.pathname.endsWith("/me/messages"))
        assert.equal(url.searchParams.get("$filter"), "receivedDateTime lt 2026-12-02T00:00:00.000Z");
      if (url.pathname.endsWith("/me/messages")) return Response.json({ value: [{ id: "m1" }] });
      return Response.json({
        id: "m1",
        changeKey: gmailVersion,
        subject: "Restricted subject",
        webLink: "https://outlook.office.com/mail/test",
        body: { contentType: "text", content: text },
        receivedDateTime: "2026-12-01T00:00:00Z",
        isDraft: false,
        hasAttachments: false,
      });
    }
    assert.equal(header, "Bearer slack-owner");
    if (url.hostname === "files.slack.com") return new Response(file);
    assert.equal(url.hostname, "slack.com");
    if (url.pathname === "/api/files.info")
      return Response.json({
        ok: true,
        file: {
          id: "F123",
          mimetype: "application/pdf",
          size: file.length,
          name: "Slack guide.pdf",
          shares: { public: { C123: [{ ts: timestamp }] } },
          permalink: "https://unit.slack.com/files/U123/F123/guide.pdf",
          url_private_download: "https://files.slack.com/files-pri/T123-F123/download/guide.pdf",
        },
      });
    assert.equal(url.pathname, "/api/assistant.search.context");
    const args = JSON.parse(String(init?.body));
    assert.ok(args.query.endsWith("in:<#C123>"));
    assert.deepEqual(args.channel_types, ["public_channel"]);
    const hit = {
      message_ts: timestamp,
      channel_id: "C123",
      team_id: "T123",
      permalink: "https://unit.slack.com/archives/C123/p1704220800123456",
      content: fact + slackVersion,
    };
    return Response.json({
      ok: true,
      results: {
        messages: [
          { ...hit, channel_id: "C999", content: "restricted channel" },
          { ...hit, team_id: "T999", content: "other tenant" },
          hit,
        ],
        files: [{ file_id: "F123", team_id: "T123", channel_id: "C123" }],
      },
    });
  };
  const external = (source: "gmail" | "slack"): ConnectedMessages => ({
    request: http,
    authorizeFile: async () => allowFile,
    delegated: async (_, request) =>
      access
        ? {
            tenant,
            actor: wrongActor ? "other" : request.actor,
            token: source + "-" + request.actor,
            resources: [source === "slack" ? channel : mail],
            revision: "grant",
            subject: "user-" + request.actor,
            ...(source === "slack" ? { workspace: "T123" } : {}),
          }
        : null,
  });
  const library: Library = {
    tenant,
    drive,
    changes: async () => ({ changes: [], cursor: "1", more: false }),
    download: async () => null,
    isCurrent: yes,
    inspect: async () => null,
  };
  let tool: "gmail" | "slack" = "gmail";
  let wantPDF = false;
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async texts => texts.map(() => [1, 0]),
    plan: async () => [{ tool, question: target, query, dependencies: [] }],
    generate: async (_, pages) => {
      seen.push(pages.map((p) => p.text));
      const item = wantPDF ? (pages.find((p) => p.text.trim() === fact) ?? pages[0]!) : pages[0]!;
      return [{ evidence: item.id, statement: fact, quote: fact }];
    },
    verify: async () => [true],
  };
  const brain = companyBrain({
    library,
    db,
    models,
    authorize: yes,
    allowText: yes,
    gmail: external("gmail"),
    slack: external("slack"),
    microsoftMessages: {
      request: http,
      delegated: async (_, source, r) =>
        access
          ? { tenant, actor: r.actor, token: source + "-" + r.actor, revision: "grant", resources: [mail] }
          : null,
    },
    orchestration: async () => ({
      revision: "1",
      tools: ["gmail", "slack", "outlook"],
      parallelism: 2,
      maxModelCalls: 12,
      maxSteps: 3,
    }),
  });
  const chat = { tenant, actor, conversation: "own-chat" };
  const memory = assignmentMemory({ db, chat, authorize: yes, allowText: yes });
  let counter = 0;
  const start = () =>
    memory.start(
      "task-" + counter++,
      { objective: target, constraints: [], purpose: "review", completionCheck: "Confirm the constant" },
      null,
    );
  for (const source of ["gmail", "slack"] as const) {
    await t.test(source + " selection, replay, source change and disclosure", async () => {
      tool = source;
      const assignment = await start();
      const report = await brain.orchestrate(memory, assignment);
      assert.equal(report.status, "verified", JSON.stringify(report));
      assert.equal(report.steps[0]?.citations[0]?.source, source);
      assert.doesNotMatch(JSON.stringify(seen), /other tenant|restricted channel/);
      assert.doesNotMatch(JSON.stringify(logs), /attachments\/pdf|files.info/);
      const rows = await db.query("SELECT steps FROM assignment_runs WHERE assignment=$1", [assignment.id]);
      assert.doesNotMatch(JSON.stringify(rows), /unrelated|Restricted subject|slack-owner|gmail-owner/);
      if (source === "gmail") gmailVersion = "two";
      else slackVersion = " Updated";
      const later = await brain.orchestrate(memory, assignment);
      assert.notEqual(later.status, "verified");
      wrongActor = true;
      assert.ok(!(await brain.discover(memory, await start())).artifacts.tools.includes(source));
      wrongActor = false;
    });
  }
  await t.test("PDFs require separate permission and retain page numbers", async () => {
    allowFile = true;
    wantPDF = true;
    for (tool of ["gmail", "slack"] as const) {
      const report = await brain.orchestrate(memory, await start());
      assert.equal(report.status, "verified", JSON.stringify(report));
      assert.ok(report.steps[0]?.citations[0]?.attachment);
      assert.equal(report.steps[0]?.citations[0]?.page, 2);
    }
    wantPDF = false;
    allowFile = false;
  });
  let members = [actor, peer];
  const collab = (who: string, group = false) => {
    const options: CollaborationOptions = {
      chat: {
        tenant,
        actor: who,
        conversation: group ? "room" : who === actor ? "own-chat" : "other-chat",
        kind: group ? "group" : "personal",
      },
      authorize: yes,
      allowText: yes,
      members: async () => members,
      authorizeMailbox: async (_, p) =>
        p.contributor === peer && allowShare && (p.phase !== "disclose" || p.excerpt === fact),
    };
    return brain.collaborate(options);
  };
  for (const source of ["gmail", "outlook"] as const) {
    await t.test(
      source + " selected excerpt can be used by a colleague without their mailbox grant",
      async () => {
        const assignment = await start(),
          owner = collab(actor),
          other = collab(peer),
          group = collab(actor, true);
        const invite = await owner.preview(assignment, "room", members);
        let ref = await owner.confirm(invite.token);
        const before = logs.length;
        await assert.rejects(group.searchMailbox(ref, source, query));
        await assert.rejects(owner.searchMailbox(ref, source, query));
        allowFile = true;
        recentReview = true;
        await assert.rejects(other.suggestMailbox(ref, [source], "2026-02-30"));
        const suggestion = await other.suggestMailbox(ref, [source], "2026-12-01");
        recentReview = false;
        assert.equal(suggestion?.draft.citation.quote, fact);
        assert.equal(suggestion?.source, source);
        const { choice } = (await other.searchMailbox(ref, source, query))[0]!;
        assert.ok(logs.slice(before).every((l) => !l.includes("/attachments/")));
        allowFile = false;
        await assert.rejects(other.previewMailbox(ref, { choice, query, source, quote: "invented" }));
        await assert.rejects(other.previewMailbox(ref, { choice, query, source, quote: privateDetail }));
        const preview = await other.previewMailbox(ref, { choice, query, source, quote: fact });
        const cards = collaborationCards(
          "ar",
          new Map([
            [peer, "Peer"],
            [actor, "Owner"],
          ]),
        );
        const card = cards.contribution(preview);
        assert.doesNotMatch(
          JSON.stringify(card),
          /Restricted|Private|mail1|example|outlook.office|gmail.com/,
        );
        assert.equal((await group.summary(ref.id)).findings.length, 0);
        await assert.rejects(owner.change(ref, "steal", { kind: "publish", finding: preview.id }));
        ref = await other.change(ref, "publish", { kind: "publish", finding: preview.id });
        const view = await group.summary(ref.id);
        assert.equal(view.findings[0]?.citation.quote, fact);
        assert.doesNotMatch(
          JSON.stringify(cards.summary(view)),
          /Restricted|Private|mail1|gmail.com|outlook.office/,
        );
        const automatic = await group.askTogether(ref, target, [source]);
        assert.equal(automatic.status, "answered");
        await group.delivered(automatic, "reply-" + source, "original-" + source);
        assert.ok((await group.history(ref)).entries.some(e => e.reply === "original-" + source));
        assert.deepEqual(seen.at(-1), [fact]);
        const answer = await group.ask(ref, target, preview.id);
        assert.equal(answer.status, "answered");
        assert.deepEqual(seen.at(-1), [fact]);
        assert.ok(logs.slice(before).every((line) => line.endsWith("-peer")));
        const stored = await db.query("SELECT * FROM assignment_findings WHERE assignment=$1", [
          assignment.id,
        ]);
        assert.doesNotMatch(JSON.stringify(stored), /rank fusion|Restricted|unrelated/);
        members = [actor];
        await assert.rejects(group.summary(ref.id));
        members = [actor, peer];
        allowShare = false;
        assert.deepEqual((await group.history(ref)).entries.map(e => e.label), ["start"]);
        assert.equal((await group.summary(ref.id)).findings.length, 0);
        allowShare = true;
        access = false;
        assert.equal((await group.summary(ref.id)).findings.length, 0);
        access = true;
        gmailVersion += "new";
        assert.equal((await group.summary(ref.id)).findings.length, 0);
        await assert.rejects(group.ask(ref, target, preview.id));
        await other.change(ref, "withdraw", { kind: "withdraw", finding: preview.id });
      },
    );
  }
  await enable("gmail", []);
  assert.ok(!(await brain.discover(memory, await start())).artifacts.tools.includes("gmail"));
});
