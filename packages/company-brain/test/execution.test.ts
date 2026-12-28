import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  sharePointDocuments,
  type AssignmentActions,
  type Models,
  type Library,
  type SendOptions,
  type DraftOptions,
  type ExecutionOptions,
  type OrchestrationLimits,
} from "../src/index.ts";
import { pdf } from "./pdf.ts";

const yes = async () => true;
const tenant = "tenant",
  actor = "owner",
  drive = "docs",
  folder = "folder",
  mailbox = "owner@example.org";
const fact = "The rank fusion constant is 60.";
const question = "What is the rank fusion constant?";
const quote = "constant is 60";
const origin = "https://unit.sharepoint.com";
const expiresAt = new Date(Date.now() + 600_000);

test("coordinated assignment destinations with controlled HTTP", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const name of ["schema.sql", "assignments.sql"]) {
    const sql = await readFile(new URL("../" + name, import.meta.url), "utf8");
    await db.exec(sql);
    await db.exec(sql);
  }
  const library: Library = {
    tenant,
    drive,
    changes: async () => ({ changes: [{ item: "ref", etag: "1" }], cursor: "next", more: false }),
    download: async () => pdf(fact),
    isCurrent: yes,
    inspect: async () => ({ title: "Guide.pdf", url: origin + "/Guide.pdf" }),
  };
  const files = new Map<string, { bytes: Uint8Array; version: string }>();
  let target = "",
    writes = 0,
    sends = 0,
    modelsCalled = 0,
    hidden = false,
    deny = "",
    lost = false,
    mailHidden = false;
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input)),
      headers = new Headers(init?.headers);
    if (url.origin === origin) {
      assert.equal(headers.has("authorization"), false);
      if (url.pathname === "/upload") {
        assert.equal(init?.method, "PUT");
        const bytes = init.body as Uint8Array;
        assert.equal(headers.get("content-range"), "bytes 0-" + (bytes.length - 1) + "/" + bytes.length);
        files.set(target, { bytes, version: "first" });
        writes++;
        if (lost) throw Error("Lost response");
        return new Response(null, { status: 201 });
      }
      return new Response(Buffer.from(files.get(url.pathname.slice(1))!.bytes));
    }
    assert.equal(url.origin, "https://graph.microsoft.com");
    assert.equal(headers.get("authorization"), "Bearer " + (init?.method === "POST" ? "write" : "verify"));
    const path = decodeURIComponent(url.pathname.split("/items/")[1]!);
    if (path.endsWith("/createUploadSession")) {
      target = path.split("/")[1]!.slice(0, -1);
      assert.equal(JSON.parse(String(init?.body)).item["@microsoft.graph.conflictBehavior"], "fail");
      return Response.json({ uploadUrl: origin + "/upload", expirationDateTime: expiresAt });
    }
    if (path.endsWith("/content")) {
      assert.equal(init?.redirect, "manual");
      return new Response(null, { status: 302, headers: { location: origin + "/" + path.split("/")[0] } });
    }
    const name = path.split("/").pop()!;
    const file = files.get(name);
    if (!file || hidden) return new Response(null, { status: 404 });
    return Response.json({
      id: name,
      name,
      eTag: file.version,
      parentReference: { driveId: drive, id: folder },
      webUrl: origin + "/" + name,
      size: file.bytes.length,
      file: {},
    });
  };
  const connector = sharePointDocuments(
    "unit.sharepoint.com",
    async (target, phase) => ({ ...target, token: phase }),
    http,
  );
  const outbox: SendOptions["outlook"] = {
    send: async (target, content) => {
      sends++;
      sent = {
        ...target,
        content,
        cc: [],
        bcc: [],
        version: "1",
        messageId: "id",
        sentAt: new Date().toISOString(),
        from: mailbox,
        sender: mailbox,
        isDraft: false,
        hasAttachments: false,
      };
    },
    readSentByOperation: async () => (mailHidden ? null : sent),
  };
  let sent: Awaited<ReturnType<typeof outbox.readSentByOperation>> = null;
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    interpret: async (message) => ({ intent: "action", parts: [{ role: "objective", text: message }] }),
    plan: async () => [{ tool: "search", question, dependencies: [] }],
    generate: async (_, sources) => {
      modelsCalled++;
      return [{ statement: fact, evidence: sources[0]!.id, quote }];
    },
    verify: async () => [true],
    verifyObjective: async (requirements) => ({
      checks: requirements.map((r, i) => ({
        requirement: i + 1,
        verdict: "destination_required",
        gap: r.text,
        evidence: [],
      })),
    }),
    planDraft: async (_, __, action) => ({
      operation: action,
      subject: "Review",
      body: fact,
      citations: [{ source: 1, quote }],
    }),
  };
  let plan: AssignmentActions,
    researchOnly = false;
  const policy = (): OrchestrationLimits => ({
    revision: "policy",
    tools: ["search"],
    maxModelCalls: 16,
    maxSteps: 4,
    parallelism: 2,
    allowIntake: true,
    ...(researchOnly
      ? { maxReplans: 2, humanInput: { responder: actor }, objectiveVerification: "research" }
      : {
          documentIntents: plan.documents?.map((v) => v.intent),
          objectiveVerification: plan.mail
            ? plan.mail.action === "outlook_draft"
              ? { outlookDraftIntent: "mail" }
              : { outlookSendIntent: "mail" }
            : "destination",
        }),
  });
  const brain = companyBrain({
    db,
    library,
    models,
    authorize: yes,
    allowText: yes,
    orchestration: async () => policy(),
  });
  await brain.connect();
  await brain.syncPage();
  assert.equal(await brain.indexNext(), "indexed");
  await db.query(
    "INSERT INTO brain_source_changes(tenant,source,actor,resources) VALUES ($1,'outlook',$2,$3)",
    [tenant, actor, ["approved"]],
  );
  const memory = (conversation = "private") =>
    assignmentMemory({ db, chat: { tenant, actor, conversation }, authorize: yes, allowText: yes });
  const options: ExecutionOptions = {
    resolve: async () => plan,
    documents: { connector, authorize: async (_, phase) => phase !== deny },
    send: {
      outlook: outbox,
      authorizeSend: async () => ({ revision: "1", resource: "approved", mailbox }),
    },
  };
  let draft: Awaited<ReturnType<NonNullable<DraftOptions["outlook"]>["readByOperation"]>> = null;
  options.draft = {
    authorize: async () => ({ revision: "1", resource: "approved", mailbox }),
    outlook: {
      create: async (target, content) => {
        draft = {
          ...target,
          content,
          cc: [],
          bcc: [],
          messageId: "draft",
          version: "1",
          isDraft: true,
          hasAttachments: false,
        };
      },
      readByOperation: async () => draft,
    },
  };
  const service = (conversation?: string) => brain.execution(memory(conversation), options);
  const begin = async (key: string, email = true, count = 1) => {
    plan = {
      documents: Array.from({ length: count }, (_, i) => ({
        intent: "doc" + i,
        drive,
        folder,
        name: key + i + ".docx",
        title: "Review & دراسة",
        expiresAt,
      })),
      ...(email
        ? {
            mail: {
              intent: "mail",
              action: "outlook_send" as const,
              request: { activity: key + "-send", to: ["reader@example.org"], expiresAt },
            },
          }
        : {}),
    };
    const state = await service().start({
      activity: key,
      message: "Check the rank fusion constant and write the report" + (email ? " and email it." : "."),
      purpose: "research",
      expiresAt: null,
    });
    assert.ok(state.status === "approval" && state.action === "document", JSON.stringify(state));
    return {
      state,
      ref: state.reference,
      decision: { action: "approveDocument", operation: state.preview.operation },
    };
  };
  await t.test("intake to Word to independently approved Outlook send, including replays", async () => {
    const { ref, decision, state } = await begin("report");
    assert.equal(writes, 0);
    assert.equal(sends, 0);
    const cards = collaborationCards("ar", new Map());
    assert.equal(cards.execution(state).content.rtl, true);
    assert.deepEqual(cards.document(state.preview).content.actions[0]!.data, decision);
    const calls = modelsCalled;
    assert.deepEqual(await service().resume(ref), state);
    assert.equal((await service("different").decide(ref, decision)).status, "blocked");
    await assert.rejects(service().decide(ref, { ...decision, folder: "attacker" }));
    const next = await service().decide(ref, decision);
    assert.ok(next.status === "approval" && next.action === "outlook_send", JSON.stringify(next));
    assert.equal(modelsCalled, calls);
    assert.equal(writes, 1);
    assert.equal(sends, 0);
    const unpack = unzipSync(files.get("report0.docx")!.bytes);
    const xml = strFromU8(unpack["word/document.xml"]!);
    assert.match(xml, /Review &amp; دراسة/);
    assert.match(xml, /Guide.pdf · 1/);
    assert.match(xml, /constant is 60/);
    assert.ok(next.preview.content.body.includes(origin + "/report0.docx"));
    const approve = { action: "approveSend", operation: next.preview.operation };
    await assert.rejects(brain.outbox(memory(), options.send!).decide(approve));
    assert.equal(sends, 0);
    const result = await service().decide(ref, approve);
    assert.equal(result.status, "verified", JSON.stringify(result));
    assert.ok(JSON.stringify(cards.execution(result)).includes(origin + "/report0.docx"));
    assert.equal((await service().resume(ref)).status, "verified");
    await service().decide(ref, approve);
    assert.equal(writes, 1);
    assert.equal(sends, 1);
  });

  await t.test("a pair of documents can feed a draft without sending anything", async () => {
    const before = sends;
    plan = {
      documents: ["Arabic", "English"].map((intent) => ({
        intent,
        drive,
        folder,
        name: intent + ".docx",
        title: intent,
        expiresAt,
      })),
      mail: {
        intent: "mail",
        action: "outlook_draft",
        request: { activity: "draft-mail", to: ["reader@example.org"], expiresAt },
      },
    };
    let state = await service().start({
      activity: "draft",
      message: "Write the reports and prepare a draft email with their links.",
      purpose: "research",
      expiresAt: null,
    });
    for (const intent of ["Arabic", "English"]) {
      assert.ok(state.status === "approval" && state.action === "document", JSON.stringify(state));
      assert.equal(state.preview.content.title, intent);
      state = await service().decide(state.reference, {
        action: "approveDocument",
        operation: state.preview.operation,
      });
    }
    assert.ok(state.status === "approval" && state.action === "outlook_draft", JSON.stringify(state));
    const { reference, preview } = state;
    for (const name of ["Arabic", "English"])
      assert.ok(preview.content.body.includes(origin + "/" + name + ".docx"));
    assert.equal(
      (await service().decide(reference, { action: "approveSend", operation: preview.operation })).status,
      "blocked",
    );
    assert.equal(
      (await service().decide(reference, { action: "approveDraft", operation: preview.operation })).status,
      "verified",
    );
    assert.equal(sends, before);
  });
  await t.test("a changed document cancels downstream mail even if a preview was issued", async () => {
    const { ref, decision } = await begin("drift");
    const next = await service().decide(ref, decision);
    assert.ok(next.status === "approval" && next.action === "outlook_send");
    const before = sends;
    files.get("drift0.docx")!.version = "someone-edited";
    const res = await service().decide(ref, { action: "approveSend", operation: next.preview.operation });
    assert.equal(res.status, "changed");
    assert.equal(sends, before);
    assert.equal((await service().resume(ref)).status, "changed");
  });
  await t.test("a lost write can only be reconciled and never silently repeated", async () => {
    const { ref, decision } = await begin("recovery", false);
    const before = writes;
    lost = hidden = true;
    const result = await service().decide(ref, decision);
    assert.equal(result.status, "uncertain");
    assert.equal((await service().resume(ref)).status, "uncertain");
    lost = hidden = false;
    assert.equal((await service().resume(ref)).status, "verified");
    assert.equal(writes, before + 1);
    const rows = await db.query("SELECT content,state FROM assignment_documents WHERE assignment=$1", [
      ref.id,
    ]);
    assert.deepEqual(rows.rows, [{ content: null, state: "verified" }]);
  });
  await t.test("two documents need ordered approvals and a rejection persists", async () => {
    const { ref, decision } = await begin("order", false, 2);
    const before = writes;
    const result = await service().decide(ref, decision);
    assert.ok(result.status === "approval" && result.action === "document");
    assert.equal(result.documents[0]?.name, "order0.docx");
    assert.equal(result.preview.destination.name, "order1.docx");
    assert.equal(
      (await service().decide(ref, { action: "rejectDocument", operation: result.preview.operation })).status,
      "rejected",
    );
    assert.equal((await service().resume(ref)).status, "rejected");
    assert.equal(writes, before + 1);
  });
  await t.test(
    "no dispatch with a forged operation, changed parameters, denied policy or expired preview",
    async () => {
      const { ref, decision } = await begin("guards", false);
      const before = writes;
      assert.equal((await service().decide(ref, { ...decision, operation: "bad" })).status, "blocked");
      const job = plan.documents![0]!;
      plan = { documents: [{ ...job, name: "Different.docx" }] };
      assert.equal((await service().decide(ref, decision)).status, "changed");
      plan = { documents: [job] };
      deny = "write";
      assert.equal((await service().decide(ref, decision)).status, "blocked");
      deny = "";
      assert.equal((await service().decide(ref, decision)).status, "changed");
      const expired = await begin("expires", false);
      await db.query(
        "UPDATE assignment_documents SET expires_at=clock_timestamp()-interval '1 minute' WHERE assignment=$1",
        [expired.ref.id],
      );
      assert.equal((await service().decide(expired.ref, expired.decision)).status, "changed");
      assert.equal(writes, before);
    },
  );
  await t.test("concurrent workers cannot dispatch the same operation twice", async () => {
    const { ref, decision } = await begin("race", false);
    const before = writes;
    await Promise.all([service().decide(ref, decision), service().decide(ref, decision)]);
    assert.equal((await service().resume(ref)).status, "verified");
    assert.equal(writes, before + 1);
  });
  await t.test("unconfirmed mail waits for Sent Items and never repeats the send", async () => {
    const { ref, decision } = await begin("sent");
    const next = await service().decide(ref, decision);
    assert.ok(next.status === "approval" && next.action === "outlook_send");
    const before = sends;
    mailHidden = true;
    assert.equal(
      (await service().decide(ref, { action: "approveSend", operation: next.preview.operation })).status,
      "uncertain",
    );
    assert.equal((await service().resume(ref)).status, "uncertain");
    mailHidden = false;
    assert.equal((await service().resume(ref)).status, "verified");
    assert.equal(sends, before + 1);
  });
  await t.test(
    "an ambiguous research request pauses for a private answer then resumes without a write",
    async () => {
      const before = [writes, sends];
      researchOnly = true;
      models.interpret = async (message) => ({
        intent: "unclear",
        parts: [{ role: "objective", text: message }],
      });
      models.plan = async (b) =>
        b.constraints.length
          ? [{ tool: "search", question, dependencies: [] }]
          : [{ tool: "clarify", question: "Which constant?", dependencies: [] }];
      models.verifyObjective = async (reqs) => ({
        checks: reqs.map((_, i) => ({
          requirement: i + 1,
          verdict: "supported",
          gap: "",
          evidence: [{ source: 1, quote }],
        })),
      });
      const research = companyBrain({
        db,
        library,
        models,
        authorize: yes,
        allowText: yes,
        orchestration: async () => policy(),
      }).execution(memory());
      const result = await research.start({
        activity: "clarification",
        message: "Check its value.",
        purpose: "review",
        expiresAt: null,
      });
      assert.ok(result.status === "needs_input", JSON.stringify(result));
      const answer = { action: "answer", request: result.input.id, answer: "Rank fusion constant" };
      const resumed = await research.answer(result.reference, "reply", answer);
      assert.equal(resumed.status, "verified", JSON.stringify(resumed));
      assert.deepEqual([writes, sends], before);
    },
  );
});

test("SharePoint replacement checks the selected version again and refuses an unexpected transfer host", async () => {
  const target = {
    tenant,
    actor,
    drive,
    folder,
    name: "Review.docx",
    operation: "op",
    replace: { id: "item", version: '"v1"' },
  };
  let version = target.replace.version,
    session = origin + "/upload";
  let puts = 0,
    posts = 0;
  const connector = sharePointDocuments(
    "unit.sharepoint.com",
    async (target, phase) => ({ ...target, token: phase }),
    async (input, init) => {
      if (init?.method === "POST") {
        assert.equal(new Headers(init.headers).get("if-match"), target.replace.version);
        assert.ok(String(input).endsWith("/items/item/createUploadSession"));
        posts++;
        version = '"v2"';
        return Response.json({ uploadUrl: session, expirationDateTime: expiresAt });
      }
      if (init?.method === "PUT") {
        puts++;
        return new Response(null, { status: 201 });
      }
      return Response.json({
        id: "item",
        name: target.name,
        eTag: version,
        parentReference: { driveId: drive, id: folder },
        webUrl: origin + "/Review.docx",
        size: 2,
        file: {},
      });
    },
  );
  const write = () => connector.write(target, new Uint8Array([1, 2]), expiresAt, async () => {});
  await assert.rejects(write());
  await assert.rejects(write());
  assert.equal(posts, 1);
  version = target.replace.version;
  session = "https://attacker.invalid/upload";
  await assert.rejects(write());
  assert.equal(posts, 2);
  assert.equal(puts, 0);
});
