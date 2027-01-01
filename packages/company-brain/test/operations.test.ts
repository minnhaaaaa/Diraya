import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  sourceManagement,
  collaborationCards,
  outlookDraftConnector,
  outlookSendConnector,
  replyAllRecipients,
  type SendOptions,
  type MailSelection,
  type MicrosoftMessages,
  type Library,
  type Models,
  type DraftOptions,
  type OrchestrationLimits,
  gemini,
  openAI,
  claudeAnswers,
  grokAnswers,
} from "../src/index.ts";
import { validatedPlan } from "../src/planning.ts";
import { pdf } from "./pdf.ts";

const query = "RRF-60";
const question = "What is the rank fusion constant for RRF-60?";
const text = "The rank fusion constant of 60 applies to RRF-60.";
const mail = { tool: "outlook", question, query, dependencies: [] };
const chat = { tool: "teams", question: "ما قيمة الثابت في RRF-60؟", query, dependencies: [] };
const review = { tool: "review", question: "What value did the evidence confirm?", dependencies: [1, 2] };
const write = "save an Outlook draft";
const objective = "Check RRF-60 and " + write;
const content = { subject: "Diraya review", body: "The rank fusion constant is 60.\nللمراجعة فقط." };
const proposal = {
  operation: "outlook_draft",
  ...content,
  citations: [{ source: 1, quote: "constant of 60" }],
};

test("all four adapters keep delegated searches, draft and send proposals separate", async () => {
  const requested = "Check RRF-60 and send an email";
  const http: typeof fetch = async (_, init) => {
    const b = JSON.parse(String(init!.body));
    const input = JSON.parse(b.input?.[1]?.content ?? b.input ?? b.messages?.[0].content ?? b.contents[0].parts[0].text);
    const schema =
      b.text?.format.schema ?? b.output_config?.format.schema ?? b.generationConfig.responseJsonSchema;
    assert.equal(schema.additionalProperties, false);
    const draft = !!schema.properties.operation;
    const withFiles = input.brief?.objective === "Forward the selected email and attach the PDF";
    const send = input.brief?.objective === requested || withFiles;
    const action = send ? "outlook_send" : "outlook_draft";
    if (draft) {
      assert.deepEqual(input, {
        brief: {
          objective: withFiles
            ? "Forward the selected email and attach the PDF"
            : send
              ? requested
              : objective,
          constraints: [],
        },
        ...(withFiles ? { delivery: { kind: "forward", files: 1 } } : {}),
        sources: [text],
        actions: [action],
      });
      assert.deepEqual(schema.properties.operation.enum, [action, "unavailable"]);
      assert.equal(schema.properties.to, undefined);
    } else {
      assert.deepEqual(schema.properties.steps.items.properties.tool.enum, [
        "outlook",
        "teams",
        "unavailable",
      ]);
      assert.ok(schema.properties.steps.items.required.includes("query"));
    }
    const textOut = JSON.stringify(draft ? { ...proposal, operation: action } : { steps: [mail, chat] });
    if (b.messages)
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: textOut }] });
    if (b.contents)
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: textOut }] } }],
      });
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: textOut }] }],
    });
  };
  const key = async () => "offline";
  for (const model of [
    openAI(key, "test", http),
    gemini(key, "gemini-test", http),
    claudeAnswers(key, "claude-test", http),
    grokAnswers(key, "grok-test", http),
  ]) {
    const brief = { objective, constraints: [] };
    assert.deepEqual(await model.plan!(brief, ["outlook", "teams"], 2, undefined, false, true), [mail, chat]);
    assert.deepEqual(await model.planDraft!(brief, [text]), proposal);
    assert.deepEqual(
      await model.planDraft!(
        { objective: "Forward the selected email and attach the PDF", constraints: [] },
        [text],
        "outlook_send",
        { kind: "forward", files: 1 },
      ),
      { ...proposal, operation: "outlook_send" },
    );
    assert.deepEqual(
      await model.planDraft!({ objective: requested, constraints: [] }, [text], "outlook_send"),
      {
        ...proposal,
        operation: "outlook_send",
      },
    );
  }
  for (const bad of [undefined, "", "a OR b", "from:a", "a\r\nb", "أ".repeat(161), 'a"b']) {
    assert.throws(() => validatedPlan([{ ...mail, query: bad }], 2));
  }
  for (const forged of [
    { ...mail, actor: "peer" },
    { ...mail, tool: "send" },
    { ...mail, tool: "outlook_send" },
    { ...mail, tool: "outlook_draft" },
    { ...mail, tool: "search" },
  ])
    assert.throws(() => validatedPlan([forged], 1));
});

test("private Microsoft 365 operations and approved draft through Graph with controlled HTTP", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "diraya-operations-"));
  const open = () => new PGlite(directory, { extensions: { vector } });
  let db = open();
  t.after(async () => {
    await db.close();
    await rm(directory, { force: true, recursive: true });
  });
  for (const name of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + name, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const yes = async () => true;
  const tenant = "tenant",
    actor = "owner",
    mailbox = "owner@example.org",
    resource = "approved-users",
    conversation = "private";
  const room = "19:approved@thread.v2";
  const identity = { tenant, actor, conversation };
  let pdfAllowed = true;
  const graphAddress = (address: string) => ({ emailAddress: { address } });
  const original = {
    id: "parent",
    toRecipients: [mailbox.toUpperCase(), "peer@example.org", "reader@example.org"].map(graphAddress),
    ccRecipients: ["PEER@example.org", "observer@example.org", mailbox].map(graphAddress),
    bccRecipients: [graphAddress("never-copy@example.org")],
    changeKey: "source-1",
    internetMessageId: "<parent@example.org>",
    isDraft: false,
    subject: "RRF evidence",
    sentDateTime: "2026-12-10T12:00:00Z",
    body: { contentType: "text", content: "Please check the rank constant.\r\nللمراجعة" },
    from: { emailAddress: { address: "author@example.org" } },
    replyTo: [{ emailAddress: { address: "reader@example.org" } }],
    hasAttachments: false,
  };
  const sourceFile = {
    "@odata.type": "#microsoft.graph.fileAttachment",
    id: "selected",
    name: "ملاحظات.txt",
    isInline: false,
    contentType: "text/plain",
    contentBytes: Buffer.from("Public RRF text").toString("base64"),
  };
  const library: Library = {
    tenant,
    drive: "docs",
    changes: async () => ({ changes: [{ item: "ref", etag: "1" }], cursor: "next", more: false }),
    download: async () => pdf(text),
    isCurrent: yes,
    inspect: async (file, reader) =>
      file.item === "extra"
        ? pdfAllowed && reader === actor && file.etag === "current"
          ? { title: "Reference.pdf", url: "https://example.org/reference" }
          : null
        : { title: "PDF", url: "https://example.org/guide" },
  };
  const requests: { url: URL; body: any; method?: string }[] = [],
    created: any[] = [];
  let mailVersion = "1",
    chatVersion = "1",
    lost = false,
    missing = false,
    more = false,
    untrusted = false,
    inline = false;
  let hidden = false,
    badToken = false;
  let saved: any;
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method: init?.method, body });
    assert.equal(url.origin, "https://graph.microsoft.com");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    const headers = new Headers(init?.headers);
    assert.match(headers.get("Authorization")!, /^Bearer (read|draft)-token$/);
    const path = url.pathname.slice("/v1.0".length);
    if (path.startsWith("/me/messages/parent")) {
      assert.equal(headers.get("Authorization"), "Bearer read-token");
      if (path === "/me/messages/parent/attachments/selected") return Response.json(sourceFile);
      if (path === "/me/messages/parent/attachments")
        return Response.json({ value: original.hasAttachments ? [{ id: "never-forward" }] : [] });
      assert.equal(path, "/me/messages/parent");
      return Response.json(original);
    }
    if (path === "/me/messages" && init?.method === "POST") {
      assert.equal(headers.get("Authorization"), "Bearer draft-token");
      created.push(body);
      saved = {
        ...body,
        id: "draft-id",
        changeKey: "first",
        isDraft: true,
        ccRecipients: body.ccRecipients ?? [],
        bccRecipients: body.bccRecipients ?? [],
        replyTo: [],
        hasAttachments: false,
        webLink: "https://outlook.office.com/mail/drafts/draft-id",
      };
      if (lost) throw Error("unknown after dispatch");
      return Response.json({ id: "untrusted-response" }, { status: 201 });
    }
    if (path === "/me/messages" && url.searchParams.has("$filter")) {
      assert.ok(url.searchParams.get("$filter")!.includes(saved.singleValueExtendedProperties[0].value));
      return Response.json({
        value: missing ? [] : [{ id: "draft-id", changeKey: saved.changeKey }],
        ...(more ? { "@odata.nextLink": "https://invalid.example.org/" } : {}),
      });
    }
    if (path === "/me/messages/draft-id/attachments")
      return Response.json({ value: inline ? [{ id: "inline" }] : [] });
    if (path === "/me/messages/draft-id") {
      assert.match(url.searchParams.get("$expand")!, /singleValueExtendedProperties/);
      return Response.json(saved);
    }
    if (path === "/me/messages") {
      assert.equal(url.searchParams.get("$search"), '"RRF-60"');
      return Response.json({ value: [{ id: "mail-id" }] });
    }
    if (path === "/me/messages/mail-id") {
      return Response.json({
        id: "mail-id",
        subject: "Private message",
        body: { contentType: "text", content: text },
        changeKey: mailVersion,
        isDraft: false,
        receivedDateTime: "2026-12-01T00:00:00Z",
        hasAttachments: false,
        webLink: untrusted ? "https://lookalike.example.org" : "https://outlook.office.com/mail/message",
      });
    }
    if (path === "/chats/" + encodeURIComponent(room) + "/messages") {
      assert.equal(init?.method, "GET");
      assert.equal(url.searchParams.get("$top"), "50");
      const hit = {messageType:"message",body:{contentType:"text",content:"RRF-60 stale list text"}};
      return Response.json({value:[
        {...hit,id:"foreign",chatId:"blocked"},
        {...hit,id:"allowed",chatId:room},
      ]});
    }
    if (path === "/chats/" + encodeURIComponent(room) + "/messages/allowed") {
      return Response.json({
        chatId: room,
        id: "allowed",
        etag: chatVersion,
        messageType: "message",
        createdDateTime: "2026-12-02T00:00:00Z",
        body: { contentType: "html", content: "<p>قيمة الثابت 60 في RRF-60.</p>" },
        webUrl: null,
      });
    }
    throw Error("Unexpected request " + path);
  };
  const base: OrchestrationLimits = {
    revision: "policy",
    tools: ["outlook", "teams", "review"],
    maxModelCalls: 15,
    maxSteps: 4,
    parallelism: 2,
  };
  let policy = base,
    denied = "",
    denyText = "",
    phaseDenied = "",
    plans: unknown = [mail, chat, review],
    proposed: unknown = proposal;
  let onGenerate = async () => {},
    onCompose = async () => {};
  const evidence: string[][] = [],
    modelDrafts: unknown[] = [],
    available: unknown[] = [];
  const models: Models = {
    space: "test",
    dimensions: 2,
    plan: async (_, tools) => {
      available.push(tools);
      return plans;
    },
    embed: async (texts) => texts.map(() => [1, 0]),
    generate: async (q, pages) => {
      evidence.push(pages.map((p) => p.text));
      await onGenerate();
      const item = pages[0]!;
      return [
        {
          statement: q === chat.question ? "قيمة الثابت هي 60." : "The constant is 60.",
          evidence: item.id,
          quote: item.text,
        },
      ];
    },
    verify: async () => [true],
    verifyObjective: async (requirements, __, destination) => ({
      checks: [
        {
          requirement: 1,
          verdict: "destination_required",
          gap: destination === "outlook_send" ? requirements[0]!.text : write,
          evidence: [],
        },
        { requirement: 2, verdict: "supported", gap: "", evidence: [{ source: 1, quote: "constant of 60" }] },
      ],
    }),
    planDraft: async (brief, sources, action, delivery) => {
      modelDrafts.push({ brief, sources, action, delivery });
      await onCompose();
      return proposed;
    },
  };
  const microsoftMessages: MicrosoftMessages = {
    request: http,
    delegated: async (org, source, request) => {
      assert.equal(org, tenant);
      assert.deepEqual(request.audience, [actor]);
      if (source === denied) return null;
      return {
        tenant,
        actor: badToken ? "another" : actor,
        revision: "grant",
        resources: [source === "teams" ? room : resource],
        token: "read-token",
      };
    },
  };
  let github: import("../src/index.ts").ConnectedMessages | undefined;
  const brain = (messages = microsoftMessages) =>
    companyBrain({
      db,
      models,
      library,
      github,
      microsoftMessages: messages,
      orchestration: async () => policy,
      authorize: async (_, action) => action !== denied,
      allowText: async (_, value) => !denyText || !value.includes(denyText),
    });
  const mem = (who = actor) =>
    assignmentMemory({ db, chat: { ...identity, actor: who }, authorize: yes, allowText: yes });
  let counter = 0;
  const start = (goal = objective) =>
    mem().start(
      "open-" + counter++,
      {
        objective: goal,
        purpose: "private host purpose",
        completionCheck: "Check the constant",
        constraints: [],
      },
      null,
    );
  const channelIdentity = {
    teamId: "11111111-1111-4111-8111-111111111111",
    channelId: "19:approved@thread.tacv2",
  };
  const channel = channelIdentity.teamId + ":" + channelIdentity.channelId;
  const admin = () =>
    sourceManagement({
      db,
      admin: { tenant, actor: "admin" },
      models,
      authorize: yes,
      connectors: {
        outlook: { inspect: async () => ({ state: "granted", options: [{ id: resource, label: "Mail" }] }) },
        teams: { inspect: async () => ({ state: "granted", options: [{ id: room, label: "Chat" }] }) },
        teamsChannels: { inspect: async () => ({
          state: "granted", options: [{ id: channel, label: "Updates" }],
        }) },
      },
      reconcile: async () => {},
    });
  const connector = outlookDraftConnector(
    async (target) => ({ ...target, token: "draft-token", actor: hidden ? "another" : target.actor }),
    http,
  );
  const options: DraftOptions = {
    outlook: connector,
    authorize: async (_, phase) =>
      phase === phaseDenied ? null : { revision: "draft-1", mailbox, resource },
  };
  const drafts = (who = actor) => brain().drafts(mem(who), options);
  const input = () => ({
    activity: "prepare-" + counter++,
    to: ["reader@example.org"],
    expiresAt: new Date(Date.now() + 600_000),
  });
  const approval = (operation: string) => ({ action: "approveDraft", operation });
  const draftPolicy = { ...base, objectiveVerification: { outlookDraftIntent: "compose-review" } };

  await t.test(
    "private search needs the admin selection and employee grant, even without SharePoint",
    async () => {
      const task = await start();
      assert.equal((await brain().discover(mem(), task)).status, "warning");
      for (const [source, id] of [
        ["teams", room],
        ["outlook", resource],
      ] as const)
        await admin().run({ action: "save", source, revision: "initial", resources: [id] });
      const report = await brain().discover(mem(), task);
      assert.deepEqual(report.artifacts.tools, ["outlook", "teams", "review"]);
      assert.deepEqual(report.artifacts.sources, ["outlook", "teams"]);
      assert.equal(requests.length, 0);
      badToken = true;
      assert.equal((await brain().discover(mem(), task)).status, "warning");
      badToken = false;
      denied = "generate";
      await assert.rejects(brain().discover(mem(), task));
      denied = "teams";
      assert.deepEqual((await brain().discover(mem(), task)).artifacts.sources, ["outlook"]);
      await assert.rejects(brain().orchestrate(mem(), task), /Invalid orchestration plan/);
      assert.equal(requests.length, 0);
      denied = "";
    },
  );
  await t.test("private channel search binds posts and replies to approved resources and reopens before disclosure", async () => {
    const source = "teamsChannels";
    const reader = { actor, audience: [actor], assignment: "channel", assignmentRevision: "1", purpose: "Test" };
    const { teamId, channelId } = channelIdentity;
    const root = "/v1.0/teams/" + teamId + "/channels/" + encodeURIComponent(channelId) + "/messages/";
    const link = "https://teams.microsoft.com/l/message/" + encodeURIComponent(channelId) + "/";
    const original = plans;
    let granted = true, reply = false, mismatch = false, etag = "1", reads = 0;
    const service = brain({
      delegated: async (org, tool, q) => {
        assert.equal(org, tenant);
        assert.equal(q.actor, actor);
        assert.equal(tool, source);
        return granted ? { tenant, actor, token: "scoped", revision: "grant", resources: [channel] } : null;
      },
      request: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, "https://graph.microsoft.com");
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer scoped");
        assert.equal(init?.redirect, "error");
        reads++;
        const id = reply ? "200" : "100";
        if (url.pathname === "/v1.0/search/query") {
          const search = JSON.parse(String(init?.body)).requests[0];
          assert.deepEqual(search.fields, ["id", "channelIdentity", "webUrl"]);
          assert.deepEqual(search.query, { queryString: '"RRF-60"' });
          return Response.json({ value: [{ hitsContainers: [{ hits: [
            { resource: { id: "1", chatId: room } },
            { resource: { id: "2", channelIdentity: { ...channelIdentity, channelId: "19:other@thread.tacv2" } } },
            { resource: { id: "3", channelIdentity: { ...channelIdentity, teamId: "22222222-2222-4222-8222-222222222222" } } },
            { resource: { id: "4", channelIdentity, webUrl: "https://untrusted.invalid/" } },
            { resource: { id: "5", channelIdentity, webUrl: link + "5?parentMessageId=../other" } },
            { resource: { id, channelIdentity, webUrl: link + id + "?parentMessageId=100", body: { content: "stale snippet" } } },
          ] }] }] });
        }
        assert.equal(url.pathname, root + (reply ? "100/replies/200" : "100"));
        return Response.json({
          id, etag, messageType: "message", replyToId: reply ? "100" : null,
          channelIdentity: mismatch ? { ...channelIdentity, teamId: actor } : channelIdentity,
          createdDateTime: "2026-12-02T00:00:00Z",
          body: { contentType: "text", content: text },
        });
      },
    });
    const ask = () => service.askMessages(reader, source, question);
    try {
      policy = { ...base, tools: [source] };
      plans = [{ ...mail, tool: source }];
      await assert.rejects(ask, /Missing grant/);
      await admin().run({ action: "save", source, revision: "initial", resources: [channel] });
      await assert.rejects(service.askMessages({ ...reader, audience: [actor, "peer"] }, source, question));
      granted = false;
      await assert.rejects(ask, /Missing grant/);
      granted = true;
      assert.equal(reads, 0);
      for (reply of [false, true]) {
        const result = await ask();
        assert.ok(result.status === "answered");
        assert.equal(result.claims[0]!.citation.source, source);
        assert.equal(result.claims[0]!.citation.url, link + (reply ? "200" : "100") + "?groupId=" + teamId + "&parentMessageId=100");
        assert.equal(evidence.at(-1)?.length, 1);
        assert.ok(evidence.at(-1)![0]!.includes(text));
      }
      mismatch = true;
      await assert.rejects(ask, /Private messages unavailable/);
      mismatch = false;
      onGenerate = async () => { etag = "2"; };
      assert.deepEqual(await ask(), { status: "insufficient_evidence" });
      onGenerate = async () => { granted = false; };
      assert.deepEqual(await ask(), { status: "insufficient_evidence" });
    } finally {
      policy = base;
      plans = original;
      onGenerate = async () => {};
    }
  });
  await t.test("private GitHub, Outlook and Teams briefing verifies every original before disclosure",async()=>{
    const original=plans;
    const reader={actor,audience:[actor],assignment:"brief",assignmentRevision:"1",purpose:"Test"};
    const link="https://github.com/example/demo/pull/42";
    let active=true, reads=0;
    github={
      delegated:async()=>active ? {tenant,actor,subject:"17",token:"scoped",revision:"1",resources:["example/demo"]}:null,
      request:async(url,init)=>{
        assert.equal(String(url),"https://api.github.com/repos/example/demo/pulls/42");
        assert.equal(init?.redirect,"error");
        reads++;
        return Response.json({html_url:link,number:42,title:"Fusion",body:text,updated_at:"2026-01-01",merged:false,state:"open"});
      }
    };
    try {
      policy={...base,tools:[...base.tools,"github"]};
      plans=[mail,chat];
      const service=brain();
      const run=()=>service.brief(reader,question,link,["outlook","teams"]);
      const result=await run();
      assert.deepEqual(result.map(r=>r.source),["github","outlook","teams"]);
      assert.equal(result[0]?.url,link);
      assert.ok(!JSON.stringify(result).includes("State: open"));
      const n=reads;
      await assert.rejects(service.brief({...reader,audience:[actor,"other"]},question,link,["outlook","teams"]));
      await assert.rejects(service.brief(reader,question,link.replace("example","other"),["outlook","teams"]));
      assert.equal(reads,n);
      onGenerate=async()=>{active=false;};
      await assert.rejects(run());
    } finally {policy=base; plans=original; github=undefined; onGenerate=async()=>{};}
  });
  await t.test("playground uses only the requested delegated message source", async () => {
    const reader = { actor, audience: [actor], assignment: "comparison", assignmentRevision: "1", purpose: "Test" };
    const original = plans;
    try {
      for (const source of ["teams", "outlook"] as const) {
        const step = source === "teams" ? chat : mail;
        plans = [step];
        const result = await brain().askMessages(reader, source, step.question);
        assert.ok(result.status === "answered");
        assert.equal(result.claims[0]?.citation.source, source);
        denied = source;
        await assert.rejects(brain().askMessages(reader, source, step.question));
        denied = "";
      }
    } finally { plans = original; denied = ""; }
  });
  await t.test(
    "a private English and Arabic review uses only fresh text, keeps message bodies out of storage and rechecks on replay",
    async () => {
      const task = await start();
      const result = await brain().orchestrate(mem(), task);
      assert.equal(result.status, "verified", JSON.stringify(result.steps.map((s) => s.status)));
      assert.equal(result.calls, 7);
      assert.equal(result.steps[0]?.citations[0]?.source, "outlook");
      assert.equal(result.steps[1]?.citations[0]?.source, "teams");
      assert.match(
        result.steps[1]!.citations[0]!.url,
        /teams\.microsoft\.com\/l\/message\/.+\/allowed\?context=/,
      );
      assert.equal(result.steps[1]?.claims?.[0]?.statement, "قيمة الثابت هي 60.");
      assert.equal(evidence.at(-1)?.length, 2);
      assert.doesNotMatch(JSON.stringify(evidence), /hidden|snippet|<p>/);
      assert.ok(!requests.some((r) => r.url.href.includes("foreign")));
      const card = collaborationCards("ar", new Map()).evidence(result);
      assert.equal(card.content.rtl, true);
      assert.doesNotMatch(JSON.stringify(card), /صفحة 1|read-token|draft-token|@thread/);
      const record = await db.query("SELECT steps FROM assignment_runs WHERE assignment=$1", [task.id]);
      assert.doesNotMatch(
        JSON.stringify(record.rows),
        /Private message|constant of 60|read-token|office\.com|thread\.v2/,
      );
      assert.equal(
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM brain_chunks")).rows[0]?.n,
        0,
      );
      const again = await brain().orchestrate(mem(), task);
      assert.equal(again.calls, 7);
      chatVersion = "2";
      const changed = await brain().orchestrate(mem(), task);
      assert.equal(changed.status, "partial");
      assert.deepEqual(
        changed.steps.map((s) => s.status),
        ["verified", "evidence_changed", "waiting"],
      );
      assert.equal(changed.steps[1]?.citations.length, 0);
      chatVersion = "1";
    },
  );
  await t.test(
    "shared planning cannot discover personal messages or use a forged personal search",
    async () => {
      const task = await start(),
        people = [actor, "peer"];
      const session = (personal = false) =>
        brain().collaborate({
          chat: {
            ...identity,
            kind: personal ? "personal" : "group",
            conversation: personal ? conversation : "group",
          },
          members: async () => people,
          allowText: yes,
          authorize: yes,
        });
      const owner = session(true),
        joined = await owner.confirm((await owner.preview(task, "group", people)).token);
      const before = requests.length;
      assert.equal((await session().discover(joined)).status, "warning");
      const result = await session().orchestrate(joined);
      assert.equal(result.limit, "capabilities");
      assert.equal(requests.length, before);
    },
  );
  await t.test(
    "unapproved links, redactions, permission changes and missing messages cannot become evidence",
    async () => {
      plans = [mail];
      untrusted = true;
      const before = evidence.length;
      assert.equal((await brain().orchestrate(mem(), await start())).status, "blocked");
      untrusted = false;
      denyText = "Private message";
      assert.equal((await brain().orchestrate(mem(), await start())).status, "blocked");
      assert.equal(evidence.length, before);
      denyText = "";
      onGenerate = async () => {
        denied = "outlook";
      };
      const stopped = await brain().orchestrate(mem(), await start());
      assert.equal(stopped.status, "blocked");
      assert.doesNotMatch(JSON.stringify(stopped), /Private message|constant of 60|office\.com/);
      denied = "";
      onGenerate = async () => {};
    },
  );
  await t.test(
    "a review can combine an authorised PDF with live mail under the same private assignment",
    async () => {
      await brain().connect();
      await brain().syncPage();
      assert.equal(await brain().indexNext(), "indexed");
      policy = { ...base, tools: ["outlook", "search", "review"] };
      plans = [{ tool: "search", question, dependencies: [] }, mail, review];
      const result = await brain().orchestrate(mem(), await start());
      assert.equal(result.status, "verified", JSON.stringify(result.steps.map((s) => s.status)));
      assert.equal(result.steps[0]?.citations[0]?.page, 1);
      assert.equal(result.steps[1]?.citations[0]?.source, "outlook");
      assert.equal(evidence.at(-1)?.length, 2);
    },
  );
  await t.test(
    "verified research proposes exact text once, waits for private approval and reconciles a lost create after restart",
    async () => {
      policy = draftPolicy;
      plans = [mail];
      const task = await start(),
        request = input();
      const plan = await drafts().plan(task, request);
      assert.equal(plan.state, "pending", JSON.stringify(plan));
      assert.ok(plan.state === "pending");
      assert.equal(plan.calls, 5);
      const { operation } = plan.preview;
      assert.deepEqual(plan.preview.content, { to: request.to, ...content });
      assert.equal(modelDrafts.length, 1);
      assert.doesNotMatch(
        JSON.stringify(modelDrafts),
        /private host purpose|@example|read-token|draft-token|mail-id/,
      );
      assert.equal(created.length, 0);
      assert.deepEqual(await drafts().plan(task, request), plan);
      assert.equal(
        (await drafts().plan(task, { ...request, to: ["other@example.org"] })).state,
        "unavailable",
      );
      assert.equal(modelDrafts.length, 1);
      await assert.rejects(drafts("peer").decide(approval(operation)));
      await assert.rejects(drafts().decide({ ...approval(operation), body: "forged" }));
      await assert.rejects(drafts().execute(operation));
      assert.equal(created.length, 0);
      lost = true;
      missing = true;
      const decision = await drafts().decide(approval(operation));
      assert.equal(decision.state, "uncertain");
      assert.equal(created.length, 1);
      assert.deepEqual(Object.keys(created[0]).sort(), [
        "body",
        "singleValueExtendedProperties",
        "subject",
        "toRecipients",
      ]);
      assert.deepEqual(created[0].body, { contentType: "Text", content: content.body });
      assert.deepEqual(created[0].toRecipients, [{ emailAddress: { address: request.to[0] } }]);
      assert.equal(created[0].singleValueExtendedProperties[0].value, operation);
      assert.ok(!requests.some((r) => r.url.pathname.includes("send")));
      await db.close();
      db = open();
      missing = false;
      lost = false;
      more = true;
      assert.equal((await drafts().reconcile(operation)).state, "uncertain");
      more = false;
      const verified = await drafts().decide(approval(operation));
      assert.ok(verified.state === "verified");
      assert.equal(verified.artifacts.messageId, "draft-id");
      assert.equal(verified.artifacts.webLink, saved.webLink);
      assert.match(
        JSON.stringify(collaborationCards("ar", new Map()).draftResult(verified)),
        /فتح في Outlook/,
      );
      assert.equal(verified.completion?.status, "verified");
      assert.equal(created.length, 1);
      inline = true;
      assert.equal((await drafts().reconcile(operation)).state, "changed");
      inline = false;
      assert.equal((await drafts().reconcile(operation)).state, "changed");
    },
  );
  await t.test("draft-only approval preserves both copy roles and never sends", async () => {
    const extra = { cc: ["cc@example.org"], bcc: ["bcc@example.org"] };
    const result = await drafts().plan(await start(), { ...input(), ...extra });
    assert.ok(result.state === "pending");
    assert.equal((await drafts().decide(approval(result.preview.operation))).state, "verified");
    assert.deepEqual(saved.ccRecipients, extra.cc.map(graphAddress));
    assert.deepEqual(saved.bccRecipients, extra.bcc.map(graphAddress));
    assert.ok(!requests.some(({ url }) => url.pathname.includes("send")));
    saved.bccRecipients = [];
    assert.equal((await drafts().reconcile(result.preview.operation)).state, "changed");
  });
  await t.test(
    "a rejected preview, missing authority, unsupported operation or invented quote never writes",
    async () => {
      const before = created.length;
      const task = await start(),
        spec = input();
      phaseDenied = "compose";
      const prior = modelDrafts.length;
      assert.equal((await drafts().plan(task, spec)).state, "unavailable");
      assert.equal(modelDrafts.length, prior);
      phaseDenied = "";
      for (proposed of [
        { ...proposal, operation: "send" },
        { ...proposal, to: ["other@example.org"] },
        { ...proposal, citations: [{ source: 1, quote: "not in the message" }] },
      ]) {
        assert.equal((await drafts().plan(task, spec)).state, "unavailable");
      }
      proposed = proposal;
      const valid = await drafts().plan(task, spec);
      assert.ok(valid.state === "pending");
      const { operation } = valid.preview;
      assert.equal((await drafts().decide({ action: "rejectDraft", operation })).state, "rejected");
      await assert.rejects(drafts().decide(approval(operation)));
      assert.equal((await drafts().plan(task, spec)).state, "unavailable");
      assert.equal(created.length, before);
    },
  );
  await t.test("a late source edit prevents both a pending preview and an approved write", async () => {
    const before = created.length;
    onCompose = async () => {
      mailVersion = "replaced";
    };
    assert.equal((await drafts().plan(await start(), input())).state, "unavailable");
    onCompose = async () => {};
    const prepared = await drafts().plan(await start(), input());
    assert.ok(prepared.state === "pending");
    const { operation } = prepared.preview;
    await drafts().submit(approval(operation));
    mailVersion = "new";
    await assert.rejects(drafts().execute(operation));
    assert.equal(created.length, before);
  });
  await t.test("a corrected request replaces the prior approval but cannot revive an old card", async () => {
    const before = created.length,
      task = await start();
    const planned = await drafts().plan(task, input());
    assert.ok(planned.state === "pending");
    await drafts().submit(approval(planned.preview.operation));
    const revised = await mem().change(task, "correct-draft", {
      kind: "revise",
      brief: { ...task, objective: objective + " in Arabic" },
    });
    const next = await drafts().plan(revised, input());
    assert.ok(next.state === "pending");
    assert.notEqual(next.preview.operation, planned.preview.operation);
    await assert.rejects(drafts().execute(planned.preview.operation));
    await assert.rejects(drafts().decide(approval(planned.preview.operation)));
    assert.equal(created.length, before);
    const receipt = await drafts().decide(approval(next.preview.operation));
    assert.equal(receipt.state, "verified");
    assert.equal(created.length, before + 1);
    saved.body.content = "Changed in Outlook";
    const changed = await drafts().decide(approval(next.preview.operation));
    assert.equal(changed.state, "changed");
    assert.ok(!("completion" in changed));
    assert.equal(created.length, before + 1);
  });
  await t.test("draft composition is charged once and cannot refresh an exhausted allowance", async () => {
    policy = { ...draftPolicy, maxModelCalls: 4 };
    const task = await start(),
      spec = input(),
      before = modelDrafts.length;
    assert.equal((await drafts().plan(task, spec)).state, "budget");
    assert.equal((await drafts().plan(task, spec)).state, "budget");
    assert.equal(modelDrafts.length, before);
    policy = draftPolicy;
  });
  await t.test(
    "a connector grant for another actor cannot create or verify under the requested identity",
    async () => {
      const before = requests.length;
      hidden = true;
      const target = { tenant, actor, mailbox, operation: "973c4f73-de02-466f-b0b1-a2b5a2dd249f" };
      await assert.rejects(connector.create(target, { ...content, to: input().to }));
      await assert.rejects(connector.readByOperation(target));
      assert.equal(requests.length, before);
    },
  );
  await t.test("separately authorised Outlook sending", async (t) => {
    const sendPolicy = { ...base, objectiveVerification: { outlookSendIntent: "mail-review" } };
    const begin = () => start("Check RRF-60 and send an email");
    const send = (operation: string) => ({ action: "approveSend", operation });
    const outgoing = { ...proposal, operation: "outlook_send" };
    const sentFolder = "/v1.0/me/mailFolders/sentitems/messages";
    const sends: any[] = [];
    const sentPaths: string[] = [];
    const phases: string[] = [];
    let item: any;
    let visible = false,
      duplicate = false,
      truncated = false,
      drop = false,
      wrongIdentity = false;
    const destination: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(init?.redirect, "error");
      const headers = new Headers(init?.headers);
      if (init?.method === "POST") {
        assert.ok(
          [
            "/v1.0/me/sendMail",
            "/v1.0/me/messages/parent/reply",
            "/v1.0/me/messages/parent/replyAll",
            "/v1.0/me/messages/parent/forward",
          ].includes(url.pathname),
        );
        sentPaths.push(url.pathname);
        assert.equal(headers.get("Authorization"), "Bearer send-token");
        const payload = JSON.parse(String(init.body));
        sends.push(payload);
        const sender = { emailAddress: { address: mailbox } };
        item = {
          ...payload.message,
          sender,
          from: sender,
          id: "sent-id",
          changeKey: "1",
          isDraft: false,
          sentDateTime: new Date().toISOString(),
          ccRecipients: payload.message.ccRecipients ?? [],
          bccRecipients: payload.message.bccRecipients ?? [],
          replyTo: [],
          hasAttachments: !!payload.message.attachments?.length,
          webLink: "https://outlook.office.com/mail/sentitems/sent-id",
        };
        if (/\/reply(All)?$/.test(url.pathname))
          item.internetMessageHeaders = [
            ...item.internetMessageHeaders,
            { name: "In-Reply-To", value: original.internetMessageId },
          ];
        if (drop) throw Error("lost response");
        return new Response(null, { status: 202 });
      }
      assert.equal(init?.method, "GET");
      assert.equal(headers.get("Authorization"), "Bearer verify-token");
      if (url.pathname === sentFolder) {
        assert.equal(url.searchParams.get("$select"), "id,changeKey,internetMessageHeaders");
        assert.match(url.searchParams.get("$filter")!, /^sentDateTime ge /);
        const row = {
          id: item.id,
          changeKey: item.changeKey,
          internetMessageHeaders: item.internetMessageHeaders,
        };
        return Response.json({
          value: visible ? [row, ...(duplicate ? [row] : [])] : [],
          ...(truncated ? { "@odata.nextLink": "https://example.org/" } : {}),
        });
      }
      if (url.pathname === "/v1.0/me/messages/sent-id/attachments")
        return Response.json({
          value: inline
            ? [{ id: "extra" }]
            : (item.attachments ?? []).map((_: unknown, i: number) => ({ id: String(i) })),
        });
      if (url.pathname.startsWith("/v1.0/me/messages/sent-id/attachments/")) {
        const id = url.pathname.split("/").at(-1)!;
        return Response.json({ isInline: false, ...item.attachments[Number(id)], id });
      }
      assert.equal(url.pathname, sentFolder + "/sent-id");
      assert.match(headers.get("Prefer")!, /outlook.body-content-type="text"/);
      return Response.json(item);
    };
    const config: SendOptions = {
      outlook: outlookSendConnector(
        async (target, phase) => ({
          ...target,
          token: phase + "-token",
          actor: wrongIdentity ? "peer" : target.actor,
        }),
        destination,
      ),
      authorizeSend: async (_, phase, __, message, _expires, details) => {
        phases.push(phase);
        if (phase === "send" && !details && !message?.cc && !message?.bcc)
          assert.deepEqual(message, { to: ["reader@example.org"], ...content });
        return phase === phaseDenied ? null : { revision: "send-1", mailbox, resource };
      },
    };
    const outbox = (who = actor) => brain().outbox(mem(who), config);
    const prepare = async () => {
      const task = await begin();
      const plan = await outbox().plan(task, input());
      assert.ok(plan.state === "pending", JSON.stringify(plan));
      return plan.preview.operation;
    };
    plans = [mail];
    hidden = false;
    await t.test("a draft card cannot be upgraded to send and a model cannot supply recipients", async () => {
      policy = draftPolicy;
      const task = await start();
      const draft = await drafts().plan(task, input());
      assert.ok(draft.state === "pending");
      await assert.rejects(outbox().decide(send(draft.preview.operation)));
      await assert.rejects(drafts().decide(send(draft.preview.operation)));
      assert.equal((await outbox().plan(task, input())).state, "unavailable");
      policy = sendPolicy;
      const request = await begin();
      for (proposed of [proposal, { ...outgoing, to: ["other@example.org"] }])
        assert.equal((await outbox().plan(request, input())).state, "unavailable");
      proposed = outgoing;
      const operation = await prepare();
      await assert.rejects(drafts().decide(approval(operation)));
      await assert.rejects(outbox().decide(approval(operation)));
      await assert.rejects(outbox().decide({ ...send(operation), to: ["other@example.org"] }));
      await assert.rejects(outbox("peer").decide(send(operation)));
      await assert.rejects(outbox().execute(operation));
      assert.equal((await outbox().decide({ action: "rejectSend", operation })).state, "rejected");
      await assert.rejects(outbox().decide(send(operation)));
      assert.equal(sends.length, 0);
    });
    await t.test(
      "the send grant, read-back grant and original evidence must survive until dispatch",
      async () => {
        for (const deniedPhase of ["send", "verify", "approve", "source"]) {
          const operation = await prepare();
          await outbox().submit(send(operation));
          phaseDenied = deniedPhase;
          if (phaseDenied === "source") mailVersion = "send-edited";
          await assert.rejects(outbox().execute(operation));
          phaseDenied = "";
          await assert.rejects(outbox().execute(operation));
        }
        const operation = await prepare();
        wrongIdentity = true;
        assert.equal((await outbox().decide(send(operation))).state, "uncertain");
        wrongIdentity = false;
        assert.equal(sends.length, 0);
      },
    );
    await t.test(
      "the private bilingual preview sends only its exact content and 202 alone is inconclusive",
      async () => {
        const task = await begin();
        const spec = input();
        const plan = await outbox().plan(task, spec);
        assert.ok(plan.state === "pending");
        const { operation } = plan.preview;
        assert.equal(plan.preview.action, "outlook_send");
        assert.deepEqual(await outbox().plan(task, spec), plan);
        assert.match(JSON.stringify(modelDrafts.at(-1)), /outlook_send/);
        const report = await brain().orchestrate(mem(), task);
        const source = { ...report.reference, planRevision: report.planRevision };
        assert.deepEqual((await outbox().discover(source, spec.expiresAt)).artifacts.actions, [
          "outlook_send",
        ]);
        for (const locale of ["en", "ar"] as const) {
          const card: ReturnType<ReturnType<typeof collaborationCards>["draft"]>["content"] =
            collaborationCards(locale, new Map()).draft(plan.preview).content;
          assert.equal(card.rtl, locale === "ar");
          assert.equal(card.actions[0]?.title, locale === "ar" ? "إرسال البريد الإلكتروني" : "Send email");
          assert.deepEqual(
            card.actions.map((a) => a.data),
            [send(operation), { action: "rejectSend", operation }],
          );
          const displayed = JSON.stringify(card.body);
          for (const field of [mailbox, ...spec.to, content.subject, ...content.body.split("\n")])
            assert.ok(displayed.includes(field));
        }
        assert.equal(sends.length, 0);
        const pending = await outbox().decide(send(operation));
        assert.ok(pending.state === "uncertain");
        assert.equal(sends.length, 1);
        assert.equal(phases.includes("send"), true);
        assert.doesNotMatch(JSON.stringify(pending), /completion|webLink/);
        const submitted = sends[0];
        assert.deepEqual(Object.keys(submitted), ["message"]);
        assert.deepEqual(Object.keys(submitted.message).sort(), [
          "body",
          "internetMessageHeaders",
          "subject",
          "toRecipients",
        ]);
        assert.deepEqual(submitted.message.toRecipients, [{ emailAddress: { address: spec.to[0] } }]);
        assert.equal(submitted.message.subject, content.subject);
        assert.deepEqual(submitted.message.body, { contentType: "Text", content: content.body });
        assert.equal(submitted.message.internetMessageHeaders[0].name, "x-diraya-reference");
        assert.ok(!JSON.stringify(submitted).includes(operation));
        assert.equal((await outbox().decide(send(operation))).state, "uncertain");
        visible = true;
        truncated = true;
        assert.equal((await outbox().reconcile(operation)).state, "uncertain");
        truncated = false;
        duplicate = true;
        assert.equal((await outbox().reconcile(operation)).state, "uncertain");
        duplicate = false;
        const original = structuredClone(item);
        for (const invalid of [
          { internetMessageHeaders: [] },
          { sender: { emailAddress: { address: "peer@example.org" } } },
          { sentDateTime: "invalid" },
          { sentDateTime: "2099-01-01T00:00:00Z" },
          { from: { emailAddress: { address: "other@example.org" } } },
          { webLink: "https://example.org/" },
        ]) {
          item = { ...original, ...invalid };
          assert.equal((await outbox().reconcile(operation)).state, "uncertain");
        }
        item = original;
        const verified = await outbox().reconcile(operation);
        assert.ok(verified.state === "verified");
        assert.equal(verified.completion?.target, "outlook_send");
        assert.equal(verified.artifacts.webLink, item.webLink);
        assert.match(
          JSON.stringify(collaborationCards("ar", new Map()).draftResult(verified)),
          /العناصر المرسلة/,
        );
        assert.match(verified.summary, /delivery is unconfirmed/);
        assert.equal((await outbox().decide(send(operation))).state, "verified");
        assert.equal(sends.length, 1);
        item.bccRecipients = [{ emailAddress: { address: "other@example.org" } }];
        assert.equal((await outbox().reconcile(operation)).state, "changed");
        item.bccRecipients = [];
        assert.equal((await outbox().reconcile(operation)).state, "changed");
      },
    );
    await t.test(
      "Arabic intake distinguishes a send request from preparing text for the employee",
      async (t) => {
        policy = { ...sendPolicy, allowIntake: true };
        t.after(() => {
          policy = sendPolicy;
          delete models.interpret;
        });
        const before = sends.length;
        for (const intent of ["deliverable", "action"]) {
          const goal =
            intent === "action"
              ? "تحقّق من RRF-60 ثم أرسل رسالة بريد إلكتروني."
              : "أعد مسودة فقط، ولا ترسلها.";
          models.interpret = async () => ({
            intent,
            parts: [
              { role: "objective", text: goal },
              { role: "completion", text: "تحقّق من الثابت." },
            ],
          });
          const opening = await brain().intake(mem(), {
            message: goal + " تحقّق من الثابت.",
            activity: "arabic-" + intent,
            purpose: "review",
            expiresAt: null,
          });
          assert.ok(opening.status === "ready");
          const result = await outbox().plan(opening.assignment, input());
          if (intent === "deliverable") assert.equal(result.state, "unavailable");
          else {
            assert.ok(result.state === "pending", JSON.stringify(result));
            assert.equal(result.preview.action, "outlook_send");
            assert.equal(
              (await outbox().decide({ action: "rejectSend", operation: result.preview.operation })).state,
              "rejected",
            );
          }
        }
        assert.equal(sends.length, before);
      },
    );
    await t.test("expired send approval and a revoked send policy cannot dispatch", async () => {
      const before = sends.length;
      const target = { tenant, actor, mailbox, operation: "973c4f73-de02-466f-b0b1-a2b5a2dd249f" };
      await assert.rejects(config.outlook.send(target, { ...content, to: input().to }, new Date(0)));
      const operation = await prepare();
      await outbox().submit(send(operation));
      policy = draftPolicy;
      await assert.rejects(outbox().execute(operation));
      policy = sendPolicy;
      await assert.rejects(outbox().execute(operation));
      assert.equal(sends.length, before);
    });
    await t.test("two dispatchers, a lost response and a restart never resend", async () => {
      const operation = await prepare();
      const before = sends.length;
      await outbox().submit(send(operation));
      drop = true;
      visible = false;
      const results = await Promise.all([outbox().execute(operation), outbox().execute(operation)]);
      assert.ok(results.every((v) => v.state === "uncertain"));
      assert.equal(sends.length, before + 1);
      await db.close();
      db = open();
      visible = true;
      const receipt = await outbox().decide(send(operation));
      assert.equal(receipt.state, "verified");
      assert.equal(sends.length, before + 1);
      drop = false;
    });
    await t.test("a destination mismatch never closes the assignment or triggers another send", async () => {
      for (const edit of [
        { subject: "changed" },
        { toRecipients: [] },
        { isDraft: true },
        { body: { contentType: "text", content: "changed" } },
        { hasAttachments: true },
      ]) {
        const operation = await prepare();
        visible = false;
        assert.equal((await outbox().decide(send(operation))).state, "uncertain");
        const before = sends.length;
        Object.assign(item, edit);
        visible = true;
        const check = await outbox().reconcile(operation);
        assert.equal(check.state, "changed");
        assert.ok(!("completion" in check));
        assert.equal(sends.length, before);
      }
    });
    const parent = { message: original.id, version: original.changeKey };
    const reply = { thread: { ...parent, kind: "reply" } } as const;
    const forward = { thread: { ...parent, kind: "forward" } } as const;
    const attachment = { ...parent, source: "outlook", attachment: sourceFile.id } as const;
    const document = { source: "sharepoint", drive: "docs", item: "extra", version: "current" } as const;
    const withFiles = { attachments: [attachment, document] };
    const requested = (delivery: MailSelection) =>
      start(
        "Check RRF-60 and " +
          (delivery.thread?.kind ?? "send an email") +
          (delivery.attachments ? " with the selected files" : ""),
      );
    const prepareMail = async (delivery: MailSelection) => {
      const task = await requested(delivery);
      const spec = { ...input(), delivery };
      const plan = await outbox().plan(task, spec);
      assert.ok(plan.state === "pending", JSON.stringify(plan));
      return { task, spec, preview: plan.preview, operation: plan.preview.operation };
    };
    let permitted = true;
    const authorize: NonNullable<SendOptions["authorizeDelivery"]> = async (chat, ref, account, to) => {
      assert.equal(chat.actor, actor);
      assert.equal(account, mailbox);
      assert.ok(ref.revision);
      assert.equal(to.length, 1);
      return permitted;
    };
    await t.test(
      "thread and file references need independent permission and cannot inject recipients, raw bytes or URLs",
      async () => {
        const before = sends.length;
        const task = await requested(reply);
        const tries = async (delivery: MailSelection, to = input().to) => {
          assert.equal((await outbox().plan(task, { ...input(), to, delivery })).state, "unavailable");
        };
        const count = () => requests.filter((r) => r.url.pathname.includes("/parent")).length;
        const reads = count();
        await tries(reply);
        config.authorizeDelivery = authorize;
        for (const forged of [
          { thread: { ...reply.thread, kind: "unknown" } },
          { attachments: [{ ...attachment, contentBytes: "abc" }] },
          { attachments: [{ ...document, url: "https://example.org/" }] },
          { attachments: Array(11).fill(attachment) },
        ])
          await tries(forged as MailSelection);
        permitted = false;
        await tries(reply);
        permitted = true;
        assert.equal(count(), reads);
        await tries(reply, ["author@example.org"]);
        await tries(reply, ["reader@example.org", "peer@example.org"]);
        assert.equal(sends.length, before);
      },
    );
    await t.test(
      "a new message binds two approved file versions, keeps bytes private and verifies the files after restart",
      async () => {
        const { task, spec, preview, operation } = await prepareMail(withFiles);
        assert.deepEqual(
          preview.details?.files.map((f) => f.name),
          [sourceFile.name, "Reference.pdf"],
        );
        assert.deepEqual(await outbox().preview(operation), preview);
        assert.equal(
          (await outbox().plan(task, { ...spec, delivery: { attachments: [attachment] } })).state,
          "unavailable",
        );
        assert.equal((await outbox().plan(task, { ...spec, delivery: undefined })).state, "unavailable");
        const record = async () =>
          (
            await db.query("SELECT content,mail_receipt FROM assignment_drafts WHERE operation=$1", [
              operation,
            ])
          ).rows[0];
        assert.ok(!JSON.stringify(await record()).includes(sourceFile.contentBytes));
        const model = JSON.stringify(modelDrafts.at(-1));
        assert.match(model, /"files":2/);
        assert.doesNotMatch(model, /parent@example|ملاحظات|Reference\.pdf|contentBytes/);
        for (const locale of ["ar", "en"] as const) {
          const card = JSON.stringify(collaborationCards(locale, new Map()).draft(preview));
          assert.ok(card.includes(sourceFile.name) && card.includes("Reference.pdf"));
          assert.doesNotMatch(card, /contentBytes|sha256|drive|never-forward/);
        }
        const before = sends.length;
        drop = true;
        visible = false;
        const result = await outbox().decide(send(operation));
        assert.equal(result.state, "uncertain");
        assert.equal(sentPaths.at(-1), "/v1.0/me/sendMail");
        assert.equal(item.attachments[0].contentBytes, sourceFile.contentBytes);
        assert.deepEqual(Buffer.from(item.attachments[1].contentBytes, "base64"), Buffer.from(pdf(text)));
        assert.equal(item.attachments.length, 2);
        assert.equal(((await record()) as any).content, null);
        assert.doesNotMatch(JSON.stringify(await record()), /parent|ملاحظات|Reference\.pdf|contentBytes/);
        await db.close();
        db = open();
        drop = false;
        visible = true;
        item.attachments.reverse();
        assert.equal((await outbox().decide(send(operation))).state, "verified");
        item.attachments[1].contentBytes = Buffer.from("Edited RRF text").toString("base64");
        assert.equal((await outbox().reconcile(operation)).state, "changed");
        assert.equal(sends.length, before + 1);
      },
    );
    await t.test("a reply uses the verified Reply-To and checks In-Reply-To on the sent copy", async () => {
      const { operation, preview } = await prepareMail({ ...reply, attachments: [attachment] });
      assert.deepEqual(preview.content.to, ["reader@example.org"]);
      assert.equal(preview.content.subject, "RE: " + original.subject);
      assert.equal(preview.content.body, content.body);
      assert.equal(preview.details?.original?.from, "author@example.org");
      const card = collaborationCards("ar", new Map()).draft(preview);
      assert.equal(card.content.actions[0]?.title, "إرسال الرد");
      assert.match(JSON.stringify(card), /يختلف عنوان الرد/);
      await assert.rejects(outbox().decide({ ...send(operation), thread: { message: "other" } }));
      const result = await outbox().decide(send(operation));
      assert.equal(result.state, "verified");
      assert.equal(sentPaths.at(-1), "/v1.0/me/messages/parent/reply");
      assert.equal(item.attachments[0].name, sourceFile.name);
      item.internetMessageHeaders[1].value = "<other@example.org>";
      assert.equal((await outbox().reconcile(operation)).state, "changed");
    });
    await t.test(
      "a native forward contains the exact reviewed source text and only the approved destinations",
      async () => {
        const { operation, preview } = await prepareMail(forward);
        assert.equal(preview.content.subject, "FW: " + original.subject);
        assert.ok(preview.content.body.endsWith(original.body.content.replace("\r\n", "\n")));
        assert.equal(
          collaborationCards("en", new Map()).draft(preview).content.actions[0]?.title,
          "Forward email",
        );
        assert.equal((await outbox().decide(send(operation))).state, "verified");
        assert.equal(sentPaths.at(-1), "/v1.0/me/messages/parent/forward");
        assert.equal(item.body.content, preview.content.body);
        assert.equal(item.toRecipients.length, 1);
        assert.equal(item.attachments, undefined);
      },
    );
    await t.test("forwarding a message with existing files cannot carry an unselected file", async () => {
      original.hasAttachments = true;
      const { operation, preview } = await prepareMail({ ...forward, attachments: [document] });
      assert.ok(preview.details?.original?.hasFiles);
      assert.equal((await outbox().decide(send(operation))).state, "verified");
      assert.equal(sentPaths.at(-1), "/v1.0/me/sendMail");
      assert.deepEqual(
        item.attachments.map((f: any) => f.name),
        ["Reference.pdf"],
      );
      assert.equal(item.body.content, preview.content.body);
      assert.doesNotMatch(JSON.stringify(sends.at(-1)), /never-forward|parent@example/);
      original.hasAttachments = false;
    });
    await t.test(
      "changing the source, bytes, selected library access or disclosure authority invalidates approval",
      async () => {
        const before = sends.length;
        for (const change of ["message", "replyTo", "file", "grant", "library", "selection"]) {
          const { operation } = await prepareMail({ ...reply, ...withFiles });
          await outbox().submit(send(operation));
          const initial = structuredClone(original),
            bytes = sourceFile.contentBytes;
          if (change === "message") original.changeKey = "new";
          if (change === "replyTo") original.replyTo = [];
          if (change === "file") sourceFile.contentBytes = Buffer.from("Edited RRF text").toString("base64");
          if (change === "grant") permitted = false;
          if (change === "library") pdfAllowed = false;
          if (change === "selection") denied = "outlook";
          await assert.rejects(outbox().execute(operation));
          Object.assign(original, initial);
          sourceFile.contentBytes = bytes;
          permitted = true;
          pdfAllowed = true;
          denied = "";
          await assert.rejects(outbox().execute(operation));
        }
        assert.equal(sends.length, before);
      },
    );
    await t.test(
      "invalid, duplicate, inline or oversized files fail closed without sending anything",
      async () => {
        const before = sends.length;
        const task = await requested(withFiles);
        const initial = structuredClone(sourceFile);
        for (const bad of [
          { isInline: true },
          { "@odata.type": "#microsoft.graph.itemAttachment" },
          { name: "../private.txt" },
          { contentBytes: "broken" },
          { contentBytes: Buffer.alloc(2_800_001).toString("base64") },
          { contentBytes: Buffer.alloc(3_000_000).toString("base64") },
        ]) {
          Object.assign(sourceFile, bad);
          const result = await outbox().plan(task, { ...input(), delivery: withFiles });
          assert.equal(result.state, "unavailable");
          Object.assign(sourceFile, initial);
        }
        const duplicate = { attachments: [attachment, attachment] };
        assert.equal((await outbox().plan(task, { ...input(), delivery: duplicate })).state, "unavailable");
        assert.equal(sends.length, before);
      },
    );
    await t.test(
      "a changed attachment selection replaces the card and the former approval cannot send",
      async () => {
        const before = sends.length;
        const { task, operation } = await prepareMail(withFiles);
        await outbox().submit(send(operation));
        const report = await brain().orchestrate(mem(), task);
        const next = await outbox().propose({
          source: { ...report.reference, planRevision: report.planRevision },
          intent: "mail-review",
          activity: "changed-file",
          content: { to: input().to, ...content },
          expiresAt: input().expiresAt,
          delivery: { attachments: [document] },
        });
        assert.notEqual(next.operation, operation);
        await assert.rejects(outbox().execute(operation));
        await assert.rejects(outbox().decide(send(operation)));
        assert.equal(
          (await outbox().decide({ action: "rejectSend", operation: next.operation })).state,
          "rejected",
        );
        assert.equal(sends.length, before);
      },
    );
    await t.test(
      "a reply without Reply-To checks the original sender and a missing sent file keeps the result open",
      async () => {
        const prior = original.replyTo;
        original.replyTo = [];
        const task = await requested(reply);
        const result = await outbox().plan(task, {
          ...input(),
          to: ["author@example.org"],
          delivery: { ...reply, attachments: [document] },
        });
        assert.ok(result.state === "pending");
        const operation = result.preview.operation;
        visible = false;
        assert.equal((await outbox().decide(send(operation))).state, "uncertain");
        visible = true;
        item.attachments = [];
        assert.equal((await outbox().reconcile(operation)).state, "changed");
        original.replyTo = prior;
      },
    );

    const copied = { cc: ["observer@example.org"], bcc: ["private@example.org"] };
    const all = {
      ...copied,
      to: ["reader@example.org", "peer@example.org"],
      cc: [...copied.cc, "added@example.org"],
    };
    const replyAll = { thread: { ...parent, kind: "replyAll" } } as const;
    const approvedRecipients: string[][] = [];
    config.authorizeDelivery = async (chat, ref, account, to) => {
      assert.equal(chat.actor, actor);
      assert.equal(account, mailbox);
      assert.ok(ref.revision);
      approvedRecipients.push([...to]);
      return permitted;
    };
    await t.test(
      "reply all derives visible roles, excludes self and duplicates, and never copies an original BCC",
      async () => {
        assert.deepEqual(
          replyAllRecipients(mailbox, [mailbox], [], ["peer@example.org", "PEER@example.org"]),
          { to: ["peer@example.org"], cc: [] },
        );
        assert.throws(() => replyAllRecipients(mailbox, [mailbox], [], []));
        const task = await requested(replyAll);
        const spec = { ...input(), ...all, delivery: replyAll };
        const beginRead = requests.length;
        for (const wrong of [
          { to: input().to },
          { cc: [] },
          { to: [...all.to, ...all.cc], cc: [] },
          { to: ["author@example.org", "peer@example.org"] },
        ])
          assert.equal((await outbox().plan(task, { ...spec, ...wrong })).state, "unavailable");
        const plan = await outbox().plan(task, spec);
        assert.ok(plan.state === "pending", JSON.stringify(plan));
        const { preview } = plan;
        assert.deepEqual(preview.content, { ...content, ...all, subject: "RE: " + original.subject });
        assert.deepEqual(approvedRecipients.at(-1), [...all.to, ...all.cc, ...all.bcc]);
        assert.doesNotMatch(
          JSON.stringify(modelDrafts.at(-1)),
          /private@example|peer@example|observer@example|never-copy/,
        );
        assert.match(JSON.stringify(modelDrafts.at(-1)), /replyAll/);
        assert.equal(
          (await outbox().plan(task, { ...spec, bcc: ["other@example.org"] })).state,
          "unavailable",
        );
        for (const locale of ["en", "ar"] as const) {
          const card = collaborationCards(locale, new Map()).draft(preview);
          assert.equal(card.content.actions[0]?.title, locale === "en" ? "Reply all" : "الرد على الجميع");
          assert.deepEqual(card.content.actions[0]?.data, send(preview.operation));
          assert.doesNotMatch(JSON.stringify(card.content.actions), /@/);
          const body = JSON.stringify(card.content.body);
          for (const field of [...all.to, ...all.cc, ...all.bcc, locale === "en" ? "BCC" : "نسخة مخفية"])
            assert.ok(body.includes(field));
          assert.doesNotMatch(body, /never-copy/);
        }
        await assert.rejects(outbox().decide({ ...send(preview.operation), bcc: ["unknown@example.org"] }));
        const result = await outbox().decide(send(preview.operation));
        assert.equal(result.state, "verified");
        assert.equal(sentPaths.at(-1), "/v1.0/me/messages/parent/replyAll");
        assert.deepEqual(item.toRecipients, all.to.map(graphAddress));
        assert.deepEqual(item.ccRecipients, all.cc.map(graphAddress));
        assert.deepEqual(item.bccRecipients, all.bcc.map(graphAddress));
        assert.doesNotMatch(JSON.stringify(result), /@example/);
        const reads = requests.slice(beginRead).filter(({ url }) => url.pathname.endsWith("/parent"));
        assert.ok(
          reads.length &&
            reads.every(({ url }) => {
              const fields = url.searchParams.get("$select")!;
              return fields.includes("toRecipients,ccRecipients") && !fields.includes("bccRecipients");
            }),
        );
        item.internetMessageHeaders.pop();
        assert.equal((await outbox().reconcile(preview.operation)).state, "changed");
      },
    );
    await t.test(
      "copy lists are explicit, validated across roles, and protected against a sent CC/BCC swap",
      async () => {
        const task = await begin();
        const spec = { ...input(), ...copied };
        const before = sends.length;
        for (const bad of [
          { cc: ["READER@example.org"] },
          { bcc: ["OBSERVER@example.org"] },
          { bcc: ["a@example.org\nTo: other@example.org"] },
          { cc: [""] },
          { bcc: ["a@b.com,c@d.com"] },
        ]) {
          assert.equal((await outbox().plan(task, { ...spec, ...bad })).state, "unavailable");
        }
        assert.equal(sends.length, before);
        const plan = await outbox().plan(task, spec);
        assert.ok(plan.state === "pending");
        const op = plan.preview.operation;
        assert.equal(
          (await outbox().plan(task, { ...spec, cc: copied.bcc, bcc: copied.cc })).state,
          "unavailable",
        );
        assert.equal((await outbox().decide(send(op))).state, "verified");
        assert.deepEqual(item.ccRecipients, copied.cc.map(graphAddress));
        assert.deepEqual(item.bccRecipients, copied.bcc.map(graphAddress));
        [item.ccRecipients, item.bccRecipients] = [item.bccRecipients, item.ccRecipients];
        assert.equal((await outbox().reconcile(op)).state, "changed");
        assert.equal(sends.length, before + 1);
      },
    );
    await t.test("a changed visible audience invalidates an approved reply all", async () => {
      const before = sends.length;
      const plan = await outbox().plan(await requested(replyAll), { ...input(), ...all, delivery: replyAll });
      assert.ok(plan.state === "pending");
      const op = plan.preview.operation;
      await outbox().submit(send(op));
      original.ccRecipients.push(graphAddress("new@example.org"));
      try {
        await assert.rejects(outbox().execute(op));
      } finally {
        original.ccRecipients.pop();
      }
      assert.equal(sends.length, before);
    });

    await t.test(
      "large attachments use separate draft permission, guarded chunks and an immutable Sent Items lookup",
      async (t) => {
        const file = Buffer.alloc(4_500_000, 70);
        file.write("%PDF-");
        const delivery = { ...replyAll, attachments: [attachment, document] };
        const spec = () => ({ ...input(), ...all, delivery });
        const oldDownload = library.download;
        let changed = false;
        library.download = async (ref, access) => {
          if (ref.item !== "extra") return oldDownload(ref, access);
          assert.equal(access?.reader, actor);
          assert.ok(access.limit > file.length);
          const data = Buffer.from(file);
          if (changed) data.write("modified", 100);
          return data;
        };
        t.after(() => {
          library.download = oldDownload;
        });
        const missing = await outbox().plan(await requested(delivery), spec());
        assert.equal(missing.state, "unavailable");
        const id = "staged-id";
        const base = "/v1.0/me/messages/" + id;
        const remote =
          "https://outlook.office.com/api/v2.0/Users('test')/Messages('draft')/AttachmentSessions('s')?authtoken=private-session";
        const sender = graphAddress(mailbox);
        const expirationDateTime = new Date(Date.now() + 300_000).toISOString();

        for (const mode of [
          "delayed",
          "revoked",
          "changed draft",
          "changed file",
          "invalid range",
          "expired session",
          "untrusted URL",
        ]) {
          await t.test(mode, async () => {
            changed = false;
            let created = 0,
              submitted = 0,
              chunks = 0,
              offset = 0,
              canUpload = true,
              published = false;
            let staged: any, small: any;
            const uploaded = Buffer.alloc(file.length);
            const responses: typeof fetch = async (input, init) => {
              const url = new URL(String(input));
              const headers = new Headers(init?.headers);
              assert.equal(init?.redirect, "error");
              if (init?.method === "PUT") {
                chunks++;
                assert.equal(url.href, remote);
                assert.equal(headers.has("Authorization"), false);
                assert.equal(init.credentials, "omit");
                const part = init.body as Uint8Array;
                assert.ok(part.length <= 4 * 1024 * 1024);
                assert.equal(headers.get("Content-Length"), String(part.length));
                assert.equal(
                  headers.get("Content-Range"),
                  "bytes " + offset + "-" + (offset + part.length - 1) + "/" + file.length,
                );
                uploaded.set(part, offset);
                offset += part.length;
                if (mode === "revoked") canUpload = false;
                if (offset < file.length)
                  return Response.json({
                    nextExpectedRanges: [mode === "invalid range" ? "12-" : String(offset)],
                    expirationDateTime,
                  });
                staged.hasAttachments = true;
                if (mode === "changed draft") staged.bccRecipients = [graphAddress("surprise@example.org")];
                if (mode === "changed file") changed = true;
                return new Response(null, { status: 201 });
              }
              assert.equal(url.origin, "https://graph.microsoft.com");
              assert.match(headers.get("Prefer")!, /ImmutableId/);
              const path = url.pathname;
              if (init?.method === "POST") {
                if (path === base + "/send") {
                  submitted++;
                  assert.equal(headers.get("Authorization"), "Bearer send");
                  assert.equal(headers.get("If-Match"), 'W/"v1"');
                  assert.equal(init.body, undefined);
                  assert.deepEqual(uploaded, file);
                  staged.isDraft = false;
                  staged.sentDateTime = new Date().toISOString();
                  staged.changeKey = "v2";
                  throw Error("lost acknowledgement");
                }
                assert.equal(headers.get("Authorization"), "Bearer upload");
                const body = JSON.parse(String(init.body));
                if (path === "/v1.0/me/messages/parent/createReplyAll") {
                  created++;
                  staged = {
                    ...body.message,
                    id,
                    isDraft: true,
                    hasAttachments: false,
                    changeKey: "v1",
                    "@odata.etag": 'W/"v1"',
                    replyTo: [],
                    from: sender,
                    sender,
                  };
                  staged.internetMessageHeaders.push({
                    name: "In-Reply-To",
                    value: original.internetMessageId,
                  });
                  return Response.json({ id, isDraft: true }, { status: 201 });
                }
                if (path === base + "/attachments") {
                  small = { ...body, id: "small", isInline: false };
                  assert.equal(small.contentBytes, sourceFile.contentBytes);
                  return Response.json({ id: "small" }, { status: 201 });
                }
                assert.equal(path, base + "/attachments/createUploadSession");
                assert.deepEqual(body, {
                  AttachmentItem: {
                    name: "Reference.pdf",
                    size: file.length,
                    contentType: "application/pdf",
                    attachmentType: "file",
                  },
                });
                return Response.json(
                  {
                    uploadUrl:
                      mode === "untrusted URL"
                        ? remote.replace("outlook.office.com", "other.example.org")
                        : remote,
                    expirationDateTime:
                      mode === "expired session" ? new Date(0).toISOString() : expirationDateTime,
                    nextExpectedRanges: ["0-"],
                  },
                  { status: 201 },
                );
              }
              assert.equal(headers.get("Authorization"), "Bearer verify");
              if (path === base) return Response.json(staged);
              if (path === base + "/attachments")
                return Response.json({ value: [{ id: "large" }, { id: "small" }] });
              if (path === base + "/attachments/small") return Response.json(small);
              if (path === base + "/attachments/large")
                return Response.json({
                  id: "large",
                  "@odata.type": "#microsoft.graph.fileAttachment",
                  isInline: false,
                  name: "Reference.pdf",
                  contentType: "application/pdf",
                  size: file.length,
                });
              if (path === base + "/attachments/large/$value") return new Response(uploaded);
              assert.equal(path, sentFolder + "/" + id);
              return published ? Response.json(staged) : new Response(null, { status: 404 });
            };
            const large = () =>
              brain().outbox(mem(), {
                ...config,
                authorizeUpload: async (chat, phase, _, message, expires, details) => {
                  assert.equal(phase, "upload");
                  assert.equal(chat.actor, actor);
                  assert.deepEqual(message?.bcc, all.bcc);
                  assert.equal(details?.files[1]?.size, file.length);
                  assert.ok(expires.getTime() > Date.now());
                  return canUpload ? { revision: "send-1", mailbox, resource } : null;
                },
                outlook: outlookSendConnector(
                  async (target, phase) => ({ ...target, token: phase }),
                  responses,
                ),
              });
            const plan = await large().plan(await requested(delivery), spec());
            assert.ok(plan.state === "pending", JSON.stringify(plan));
            const { operation } = plan.preview;
            assert.equal(created, 0);
            assert.match(
              JSON.stringify(collaborationCards("en", new Map()).draft(plan.preview)),
              /creates an Outlook draft/,
            );
            const result = await large().decide(send(operation));
            assert.equal(result.state, "uncertain");
            assert.equal(created, 1);
            assert.equal(
              chunks,
              mode === "untrusted URL" || mode === "expired session"
                ? 0
                : mode === "revoked" || mode === "invalid range"
                  ? 1
                  : 2,
            );
            const stored = (
              await db.query("SELECT content,mail_upload FROM assignment_drafts WHERE operation=$1", [
                operation,
              ])
            ).rows[0];
            assert.deepEqual(stored, {
              content: null,
              mail_upload: { stage: mode === "delayed" ? "dispatch" : "draft", id },
            });
            if (mode === "delayed") {
              assert.equal(submitted, 1);
              assert.deepEqual(uploaded, file);
              await db.close();
              db = open();
              published = true;
              assert.equal((await large().decide(send(operation))).state, "verified");
              uploaded[9] = 10;
              assert.equal((await large().reconcile(operation)).state, "changed");
            } else {
              assert.ok("uploadPending" in result && result.uploadPending);
              assert.match(
                JSON.stringify(collaborationCards("ar", new Map()).draftResult(result)),
                /المسودات/,
              );
              canUpload = true;
              assert.equal((await large().decide(send(operation))).state, "uncertain");
            }
            assert.equal(created, 1);
            assert.equal(submitted, mode === "delayed" ? 1 : 0);
          });
        }
      },
    );
  });
});
