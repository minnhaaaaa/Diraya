import { compare } from "../src/playground.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  microsoft365,
  type Microsoft365Options,
  type Models,
  type SendOptions,
  type TeamsIdentity,
} from "../src/index.ts";
import { applyDelta, current, embeddingSpace, prioritizeFile } from "../src/db.ts";
import { checksum } from "../src/word.ts";
import { pdf } from "./pdf.ts";

const tenant = "tenant",
  drive = "docs",
  actor = "owner",
  host = "unit.sharepoint.com";
const fact = "The rank fusion constant is 60.",
  quote = "constant is 60",
  question = "What is the rank fusion constant?";
const yes = async () => true;
const identity: TeamsIdentity = {
  tenant,
  actor,
  conversation: "private",
  activity: "start",
  kind: "personal",
  locale: "en",
};
const event = { type: "message", text: question } as const;
const session = (activity: string, changes: Partial<TeamsIdentity> = {}): TeamsIdentity => ({
  ...identity,
  activity,
  ...changes,
});

test("Microsoft 365 server integration with isolated Graph and model transports", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const name of ["schema.sql", "assignments.sql"]) {
    await db.exec(await readFile(new URL("../" + name, import.meta.url), "utf8"));
  }
  const requests: string[] = [],
    terms: string[] = [],
    roster = [actor, "peer"];
  let canWatch = true;
  let etag = "v1",
    employee = true,
    allowRead = true,
    wrongGrant = false,
    throttle = false,
    interpreted = 0,
    generated = 0,
    downloads = 0;
  const models: Models = {
    space: "test",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    interpret: async (text) => {
      interpreted++;
      return { intent: "question", parts: [{ role: "objective", text }] };
    },
    plan: async (b) => [{ tool: "search", question: b.objective, dependencies: [] }],
    generate: async (_, sources) => {
      generated++;
      return [{ evidence: sources.find((s) => s.text.includes(fact))!.id, statement: fact, quote }];
    },
    verify: async () => [true],
    verifyObjective: async (reqs) => ({
      checks: reqs.map((_, i) => ({
        requirement: i + 1,
        verdict: "supported",
        gap: "",
        evidence: [{ source: 1, quote }],
      })),
    }),
  };
  const graph: typeof fetch = async (url, init) => {
    const { origin, pathname, search } = new URL(String(url));
    const bearer = new Headers(init?.headers).get("authorization");
    requests.push(bearer + " " + pathname + search);
    if (origin === "https://" + host && pathname === "/signed" && !bearer)
      return new Response(new Uint8Array(pdf("Reference guide.", fact)), {
        headers: { "Content-Type": "application/pdf" },
      });
    if (origin !== "https://graph.microsoft.com" || !bearer) return new Response(null, { status: 401 });
    if (pathname.startsWith("/v1.0/chats/room") && bearer.startsWith("Bearer roster-"))
      return Response.json(
        pathname.endsWith("/members")
          ? {
              value: roster.map((userId) => ({
                "@odata.type": "#microsoft.graph.aadUserConversationMember",
                userId,
                tenantId: tenant,
              })),
            }
          : { id: "room", chatType: "group", tenantId: tenant },
      );
    const root = "/v1.0/drives/docs";
    const file = {
      id: "ref",
      file: { mimeType: "application/pdf" },
      parentReference: { driveId: drive },
      name: "Guide.pdf",
      webUrl: "https://" + host + "/Guide.pdf",
      eTag: etag,
    };
    if (pathname.startsWith(root + "/root/search(") && bearer === "Bearer user-owner") {
      terms.push(decodeURIComponent(pathname));
      if (throttle) return new Response(null, { status: 429 });
      return Response.json({
        value: [
          { ...file, id: "outside", parentReference: { driveId: "elsewhere" } },
          { ...file, id: "shortcut", remoteItem: {} },
          file,
        ],
      });
    }
    if (pathname === root + "/root/delta" && bearer === "Bearer service") {
      return Response.json({ value: [file], "@odata.deltaLink": origin + pathname + "?token=next" });
    }
    if (
      pathname === root + "/items/ref" &&
      (bearer === "Bearer service" || (allowRead && bearer.startsWith("Bearer user-")))
    )
      return Response.json(file);
    if (pathname === root + "/items/ref/content" && bearer === "Bearer service") {
      downloads++;
      return new Response(null, { status: 302, headers: { location: "https://" + host + "/signed" } });
    }
    return new Response(null, { status: 403 });
  };
  const options: Microsoft365Options<TeamsIdentity> = {
    tenant,
    brain: {
      db,
      models,
      authorize: yes,
      allowText: yes,
      orchestration: async (_, request) => ({
        revision: "rules",
        tools: ["search"],
        parallelism: 1,
        maxSteps: 4,
        maxModelCalls: 16,
        allowIntake: true,
        objectiveVerification: "research",
        maxReplans: 2,
        humanInput: { responder: request.actor },
      }),
    },
    sharePoint: {
      hosts: new Map([[drive, host]]),
      primary: drive,
      request: graph,
      grant: async (access) => ({
        ...access,
        actor: wrongGrant ? "unrelated" : access.actor,
        token: access.actor === null ? "service" : "user-" + access.actor,
      }),
      lookup: async (_scope, _request, text) => (text.includes("rank fusion") ? "rank fusion" : null),
    },
    teams: {
      verify: async (s) => ({ ...s, current: async () => employee }),
      opening: async () => ({ purpose: "review", expiresAt: null }),
      memory: { authorize: yes, allowText: yes },
      authorizeBackground: async (target) => canWatch && target.actor === actor,
      collaboration: {
        authorize: yes,
        allowText: yes,
        rosterGrant: async (tenant, actor) => ({ tenant, actor, token: "roster-" + actor }),
        request: graph,
      },
    },
    admin: {
      verify: async (s) => ({ ...s, current: yes }),
      authorize: async (who) => who.actor === "admin",
      reconcile: async () => {},
      connectors: {
        outlook: {
          inspect: async () => ({ state: "granted", options: [{ id: "approved", label: "Mailbox" }] }),
        },
        teams: { inspect: async () => ({ state: "granted", options: [{ id: "room", label: "Chat" }] }) },
        sharepoint: {
          inspect: async () => ({
            state: "granted",
            options: [
              { id: drive, label: "Library" },
              { id: "outside", label: "Other" },
            ],
          }),
        },
      },
    },
  };
  const runtime = microsoft365(options);
  const admin = session("settings", { actor: "admin" });
  const save = { action: "save", source: "sharepoint", revision: "initial", resources: [drive] } as const;
  await t.test("admin selection must be granted, registered and in the verified tenant", async () => {
    assert.deepEqual(await runtime.personal(identity, event), { status: "unavailable" });
    await assert.rejects(runtime.sources(identity, { action: "list" }));
    await assert.rejects(runtime.sources({ ...admin, tenant: "other" }, { action: "list" }));
    await assert.rejects(runtime.sources(admin, { ...save, resources: ["outside"] }));
    const saved = await runtime.sources(admin, { ...save, resources: [drive] });
    assert.equal(saved.kind, "list");
    assert.equal(requests.length + interpreted, 0);
  });
  await t.test(
    "rejects an unverified chat, group, wrong tenant or forged routing fields before intake",
    async () => {
      employee = false;
      assert.deepEqual(await runtime.personal(identity, event), { status: "unavailable" });
      employee = true;
      for (const changes of [{ kind: "group" as const }, { tenant: "other" }, { activity: "" }])
        assert.deepEqual(await runtime.personal({ ...identity, ...changes }, event), {
          status: "unavailable",
        });
      const forged = { ...event, actor: "peer" };
      assert.deepEqual(await runtime.personal(identity, forged), { status: "unavailable" });
      assert.equal(interpreted + requests.length, 0);
    },
  );
  const reply = await runtime.personal(identity, event);
  assert.ok("card" in reply, JSON.stringify(reply));
  const ref = reply.reference;
  await t.test(
    "delegated search prioritizes one permitted PDF and returns the checked page to the opening activity",
    async () => {
      assert.equal(reply.status, "verified", JSON.stringify(reply));
      assert.deepEqual(reply.target, { tenant, actor, conversation: "private", activity: "start" });
      const card = JSON.stringify(reply.card);
      assert.match(card, /Guide\.pdf/);
      assert.match(card, /page 2/i);
      assert.match(JSON.stringify(reply.card.content.body[0]), /constant is 60/);
      assert.doesNotMatch(card, /Bearer|user-owner|signed|token=/);
      assert.equal(downloads, 1);
      assert.equal(terms.length, 1);
      assert.ok(terms[0]!.endsWith("search(q='rank fusion')"));
      assert.equal(
        requests.some((r) => /items\/(outside|shortcut)/.test(r)),
        false,
      );
      assert.equal(
        (await db.query<{ cursor_url: string | null }>("SELECT cursor_url FROM brain_sources")).rows[0]
          ?.cursor_url,
        null,
      );
    },
  );
  await t.test("playground separates the baseline and checks delegated access through disclosure", async () => {
    const inputs: string[] = [];
    let active = true;
    const provider: Models = { ...models, baseline: async q => { inputs.push(q); return "No context."; } };
    const context: Parameters<typeof compare>[0] = {
      db, host: { tenant, brain: { ...options.brain, models: provider } }, http: graph, library: { drive, host },
      session: { tenant, actor, csrf: "test", access: "user-owner", subject: "test", until: Date.now()+60000 },
      profile: { operations: ["read","generate"], limits: {
        revision: "rules", tools: ["search"], maxSteps: 4, parallelism: 1, maxModelCalls: 16,
      } },
      active: async () => active,
    };
    const query = { question, source: "sharepoint" } as const;
    assert.deepEqual(await compare(context), { sources: ["sharepoint"] });
    await assert.rejects(compare(context, { question, source: "outlook" }));
    const result = await compare(context, query);
    assert.ok("answer" in result);
    assert.equal(result.answer, fact);
    assert.equal(result.citations[0]?.page, 2);
    assert.deepEqual(inputs, [question]);
    const before = generated;
    allowRead = false;
    try {
      assert.deepEqual(await compare(context, query), { baseline: "No context.", answer: null, citations: [] });
      assert.equal(generated, before);
    } finally { allowRead = true; }
    provider.verify = async () => { active = false; return [true]; };
    await assert.rejects(compare(context, query));
  });
  await t.test(
    "redelivery and restart use one persisted opening, isolated by employee and chat",
    async () => {
      const again = await microsoft365(options).personal(identity, event);
      assert.ok("reference" in again);
      assert.deepEqual(again.reference, ref);
      assert.equal(interpreted, 1);
      assert.equal(terms.length, 1);
      const resume = { type: "resume", opening: "start" } as const;
      for (const changes of [{ actor: "peer" }, { conversation: "elsewhere" }])
        assert.deepEqual(await runtime.personal(session("resume", changes), resume), {
          status: "unavailable",
        });
      throttle = true;
      const reopened = await microsoft365(options).personal(session("resume"), resume);
      throttle = false;
      assert.ok(reopened.status === "verified");
      assert.match(JSON.stringify(reopened.card.content.body[0]), /constant is 60/);
      assert.match(JSON.stringify(reopened.card), /Guide\.pdf/);
      assert.equal(downloads, 1);
      assert.equal((await db.query("SELECT id FROM assignments")).rows.length, 1);
    },
  );

  await t.test(
    "duplicate during the first lookup receives no competing card and stale removal reviews fail",
    async () => {
      const list = await runtime.sources(admin, { action: "list" });
      assert.ok(list.kind === "list");
      const revision = list.rows.find((row) => row.source === "sharepoint")!.revision;
      const review = () => runtime.sources(admin, { action: "disconnect", source: "sharepoint", revision });
      // Exercise the idempotent upgrade from runs without stored drive dependencies.
      await db.query("UPDATE assignment_runs SET evidence_drives=NULL");
      await db.exec(await readFile(new URL("../assignments.sql", import.meta.url), "utf8"));
      const before = await review();
      assert.ok(before.kind === "review" && before.assignments === 1);
      let entered!: () => void, release!: () => void;
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const proceed = new Promise<void>((resolve) => {
        release = resolve;
      });
      const start = () =>
        microsoft365({
          ...options,
          sharePoint: {
            ...options.sharePoint,
            lookup: async () => {
              entered();
              await proceed;
              return "rank fusion";
            },
          },
        }).personal(session("overlap"), event);
      const first = start();
      await Promise.race([ready, first.then(() => assert.fail("lookup skipped"))]);
      try {
        assert.deepEqual(await start(), { status: "in_progress" });
      } finally {
        release();
      }
      assert.equal((await first).status, "verified");
      await assert.rejects(
        runtime.sources(admin, { action: "confirm", source: "sharepoint", token: before.token }),
        /changed/,
      );
      const after = await review();
      assert.ok(after.kind === "review" && after.assignments === 2);
      // A lost host lease is recoverable. An active lease is fenced.
      await db.query(
        "UPDATE assignments SET turn_token=gen_random_uuid(),turn_until=now()-interval '1 second' WHERE start_activity='overlap'",
      );
      assert.equal((await start()).status, "verified");
    },
  );

  await t.test(
    "a selected linked library can stand alone with bounded reads and fresh access checks",
    async () => {
      let reads = 0,
        selections = 0,
        metadata = 0;
      const source = microsoft365({
        ...options,
        brain: {
          ...options.brain,
          db: {
            query: async (q, values) => {
              reads++;
              if (q.includes("FROM brain_source_changes")) selections++;
              return db.query(q, values);
            },
            transaction: (fn) => db.transaction(fn),
          },
        },
        sharePoint: {
          ...options.sharePoint,
          primary: "idle",
          linked: [drive],
          hosts: new Map([
            ["idle", host],
            [drive, host],
          ]),
          request: async (url, init) => {
            assert.ok(!String(url).includes("/drives/idle/"));
            if (String(url).includes("/items/ref")) metadata++;
            return graph(url, init);
          },
        },
      });
      assert.equal((await source.personal(session("linked"), event)).status, "verified");
      assert.ok(
        reads < 180 && selections < 50 && metadata <= 8,
        JSON.stringify({ reads, selections, metadata }),
      );
      allowRead = false;
      try {
        const withheld = await source.personal(session("linked"), event);
        assert.doesNotMatch(JSON.stringify(withheld), /Guide\.pdf|constant is 60/);
      } finally {
        allowRead = true;
      }
    },
  );

  await t.test(
    "private preview and confirmation use the actual Teams roster, including changes after sharing",
    async () => {
      const owner = await runtime.collaboration(identity);
      const invite = await owner.session.preview(ref, "room", [actor, "peer"]);
      await (
        await runtime.collaboration(session("confirm"))
      ).submit({ action: "confirm", token: invite.token });
      const peer = await runtime.collaboration(
        session("read", { kind: "group", conversation: "room", actor: "peer" }),
      );
      const summary = await peer.session.summary(ref.id);
      assert.equal(summary.id, ref.id);
      assert.doesNotMatch(JSON.stringify(summary), /Guide\.pdf|constant is 60|user-owner/);
      roster.push("extra");
      await assert.rejects(peer.submit({ action: "refresh", id: ref.id }));
      roster.pop();
      employee = false;
      await assert.rejects(peer.session.summary(ref.id));
      employee = true;
    },
  );
  await t.test(
    "wrong delegated subject and revoked employee access withhold evidence before generation",
    async () => {
      const before = generated;
      for (const [activity, wrong] of [
        ["grant", true],
        ["denied", false],
      ] as const) {
        wrongGrant = wrong;
        allowRead = wrong;
        const result = await runtime.personal(session(activity), event);
        assert.notEqual(result.status, "verified");
        assert.doesNotMatch(JSON.stringify(result), /Guide\.pdf|constant is 60|Bearer|unrelated/);
      }
      allowRead = true;
      assert.equal(before, generated);
      assert.equal(downloads, 1);
    },
  );
  await t.test("a revoked Teams session during generation cannot receive the card", async () => {
    const generate = models.generate;
    models.generate = async (...args) => {
      employee = false;
      return generate!(...args);
    };
    const result = await runtime.personal(session("revoked"), event);
    models.generate = generate;
    assert.equal(employee, false);
    employee = true;
    assert.deepEqual(result, { status: "unavailable" });
  });
  await t.test(
    "a clarification accepts an answer only from its employee, private conversation and exact card",
    async () => {
      const clarify = microsoft365({
        ...options,
        brain: {
          ...options.brain,
          models: {
            ...models,
            interpret: async (text) => ({ intent: "unclear", parts: [{ role: "objective", text }] }),
            plan: async (b) =>
              b.constraints.length
                ? [{ tool: "search", question, dependencies: [] }]
                : [{ tool: "clarify", question: "Which constant?", dependencies: [] }],
          },
        },
      });
      const result = await clarify.personal(session("unclear"), {
        type: "message",
        text: "Check its value.",
      });
      assert.ok(result.status === "needs_input", JSON.stringify(result));
      const request = JSON.stringify(result.card).match(/"request":"([^"]+)"/)?.[1];
      assert.ok(request);
      const data = { action: "answer", request, answer: "Rank fusion constant" };
      const submit = { type: "submit", data } as const;
      for (const changes of [{ actor: "peer" }, { conversation: "other" }])
        assert.deepEqual(await clarify.personal(session("reply", changes), submit), {
          status: "unavailable",
        });
      assert.deepEqual(
        await clarify.personal(session("reply"), { ...submit, data: { ...data, assignment: ref.id } }),
        { status: "unavailable" },
      );
      const answer = await clarify.personal(session("reply"), submit);
      assert.equal(answer.status, "verified", JSON.stringify(answer));
      assert.ok("reference" in answer && answer.reference.revision !== result.reference.revision);
      const again = await clarify.personal(session("reply"), submit);
      assert.ok(again.status === "verified");
      assert.deepEqual(again.reference, answer.reference);
      for (const activity of [
        session("other-reply"),
        session("reply", { actor: "peer" }),
        session("reply", { conversation: "other" }),
      ])
        assert.deepEqual(await clarify.personal(activity, submit), { status: "unavailable" });
      assert.deepEqual(
        await clarify.personal(session("reply"), { type: "submit", data: { ...data, answer: "Changed" } }),
        { status: "unavailable" },
      );
      assert.equal(
        (
          await db.query("SELECT revision FROM assignment_revisions WHERE assignment=$1", [
            answer.reference.id,
          ])
        ).rows.length,
        2,
      );
    },
  );
  await t.test(
    "document approval resolves its original assignment and verifies one write after restart",
    async () => {
      let digest = "",
        writes = 0;
      const expiresAt = new Date(Date.now() + 600_000);
      const create = () =>
        microsoft365({
          ...options,
          brain: {
            ...options.brain,
            models: {
              ...models,
              interpret: async (text) => ({ intent: "action", parts: [{ role: "objective", text }] }),
              plan: async () => [{ tool: "search", question, dependencies: [] }],
              verifyObjective: async (reqs) => ({
                checks: reqs.map((r, i) => ({
                  requirement: i + 1,
                  verdict: "destination_required",
                  gap: r.text,
                  evidence: [],
                })),
              }),
            },
            orchestration: async () => ({
              revision: "doc-policy",
              tools: ["search"],
              parallelism: 1,
              maxSteps: 4,
              maxModelCalls: 16,
              allowIntake: true,
              objectiveVerification: "destination",
              documentIntents: ["write"],
            }),
          },
          teams: {
            ...options.teams,
            execution: {
              resolve: async () => ({
                documents: [
                  {
                    intent: "write",
                    drive,
                    folder: "folder",
                    name: "Report.docx",
                    title: "RRF report",
                    expiresAt,
                  },
                ],
              }),
              documents: {
                authorize: yes,
                connector: {
                  write: async (target, bytes, _, check) => {
                    await check();
                    assert.equal(target.actor, actor);
                    writes++;
                    digest = checksum(bytes);
                  },
                  read: async () =>
                    digest
                      ? { id: "result", version: "v1", url: "https://" + host + "/Report.docx", digest }
                      : null,
                },
              },
            },
          },
        });
      const preview = await create().personal(session("doc"), {
        type: "message",
        text: "Check the rank fusion constant and write the report.",
      });
      assert.ok(preview.status === "approval", JSON.stringify(preview));
      const operation = JSON.stringify(preview.card).match(/"operation":"([^"]+)"/)?.[1];
      assert.ok(operation);
      const submit = { type: "submit", data: { action: "approveDocument", operation } } as const;
      assert.deepEqual(await create().personal(session("approve", { actor: "peer" }), submit), {
        status: "unavailable",
      });
      assert.deepEqual(
        await create().personal(session("approve"), { ...submit, data: { ...submit.data, drive: "other" } }),
        { status: "unavailable" },
      );
      assert.equal(writes, 0);
      const replies = await Promise.all(
        Array.from({ length: 6 }, () =>
          create().personal(session("approve", { timeZone: "Unknown/Zone" }), submit),
        ),
      );
      assert.equal(replies.filter((r) => r.status === "in_progress").length, 5);
      const saved = replies.find((r) => r.status === "verified");
      assert.ok(saved, JSON.stringify(replies));
      assert.match(JSON.stringify(saved), /Report\.docx/);
      await create().personal(session("approve"), submit);
      assert.equal(writes, 1);
      const pending = await create().personal(session("pending-doc"), {
        type: "message",
        text: "Check the rank fusion constant and write the report.",
      });
      assert.equal(pending.status, "approval");
    },
  );
  let watchId: string;
  await t.test("only the verified private owner can explicitly watch this checked plan", async () => {
    assert.ok(reply.planRevision);
    const checkpoint = { reference: ref, planRevision: reply.planRevision };
    const watches = await runtime.watches(session("watch"));
    canWatch = false;
    await assert.rejects(watches.watch(checkpoint));
    canWatch = true;
    watchId = await watches.watch(checkpoint);
    assert.equal(await watches.watch(checkpoint), watchId);
    await assert.rejects(
      (await runtime.watches(session("stop", { conversation: "elsewhere" }))).stop(watchId),
    );
  });
  await t.test("worker advances the separate delta cursor and resumes it after restart", async () => {
    const run = async (expected: string) => {
      const controller = new AbortController();
      const events: string[] = [];
      await runtime.runLibraries(
        AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        1000,
        (row) => {
          events.push(row.event);
          if (row.event === expected || row.event.endsWith("error")) controller.abort();
        },
      );
      assert.ok(events.includes(expected), JSON.stringify(events));
    };
    await run("reconciled");
    assert.equal(downloads, 1);
    etag = "v2";
    await run("indexed");
    assert.ok(requests.some((q) => q.endsWith("/root/delta?token=next")));
    assert.equal(downloads, 2);
    assert.deepEqual((await db.query("SELECT etag,status FROM brain_files")).rows, [
      { etag: "v2", status: "indexed" },
    ]);
  });

  await t.test("a separate assignment worker verifies changed pages without a chat token", async () => {
    const events: string[] = [];
    const controller = new AbortController();
    await microsoft365(options).runAssignments(
      AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      1000,
      (event) => {
        events.push(event.status);
        controller.abort();
      },
    );
    assert.deepEqual(events, ["refreshed"]);
    await (await runtime.watches(session("disable"))).stop(watchId);
    assert.equal((await db.query("SELECT id FROM assignment_watches")).rows.length, 0);
  });
  await t.test(
    "Arabic query in a private activity produces an RTL reply with a checked citation",
    async () => {
      let translations = 0;
      const arabic = microsoft365({
        ...options,
        sharePoint: { ...options.sharePoint, lookup: async () => "ثابت" },
        brain: {
          ...options.brain,
          models: {
            ...models,
            generate: async (_, sources) => {
              translations++;
              return [
                {
                  evidence: sources.find((s) => s.text.includes(fact))!.id,
                  statement: "قيمة الثابت هي 60.",
                  quote,
                },
              ];
            },
          },
          orchestration: async (scope, req) => ({
            ...(await options.brain.orchestration(scope, req))!,
            maxModelCalls: 10,
          }),
        },
      });
      const result = await arabic.personal(session("arabic", { locale: "ar" }), {
        type: "message",
        text: "ما قيمة ثابت الدمج؟",
      });
      assert.ok(result.status === "verified", JSON.stringify(result));
      assert.equal(result.card.content.rtl, true);
      assert.equal(result.card.content.lang, "ar");
      assert.match(JSON.stringify(result.card.content.body[0]), /قيمة الثابت هي 60/);
      assert.match(JSON.stringify(result.card), /Guide\.pdf/);
      assert.ok(terms.at(-1)?.includes("ثابت"));
      const resume = { type: "resume", opening: "arabic" } as const;
      for (const action of [{ type: "message", text: "ما قيمة ثابت الدمج؟" } as const, resume]) {
        const replay = await arabic.personal(session("arabic", { locale: "ar" }), action);
        assert.ok(replay.status === "verified");
        assert.match(JSON.stringify(replay.card.content.body[0]), /قيمة الثابت هي 60/);
      }
      assert.equal(translations, 3);
      const limited = await arabic.personal(session("read-ar", { locale: "ar" }), resume);
      assert.ok(limited.status === "verified");
      assert.match(JSON.stringify(limited.card), /مقتطف من المصدر الأصلي/);
      assert.equal(translations, 3);
      assert.doesNotMatch(
        JSON.stringify((await db.query("SELECT steps FROM assignment_runs")).rows),
        /قيمة الثابت هي 60/,
      );
      allowRead = false;
      try {
        assert.doesNotMatch(
          JSON.stringify(await arabic.personal(session("revoked-ar", { locale: "ar" }), resume)),
          /قيمة الثابت هي 60|Guide\.pdf/,
        );
      } finally {
        allowRead = true;
      }
    },
  );

  await t.test("unrelated lookup terms and missing indexing authority never go to Graph search", async () => {
    const before = terms.length;
    const unrelated = microsoft365({
      ...options,
      sharePoint: { ...options.sharePoint, lookup: async () => "unrelated" },
    });
    assert.equal((await unrelated.personal(session("unrelated"), event)).status, "verified");
    const denied = microsoft365({
      ...options,
      brain: { ...options.brain, authorize: async (_, op) => op !== "index" },
    });
    assert.equal((await denied.personal(session("no-index"), event)).status, "verified");
    assert.equal(terms.length, before);
  });

  await t.test("an Outlook send requires its own approval and a replay cannot send twice", async () => {
    await runtime.sources(admin, {
      action: "save",
      source: "outlook",
      resources: ["approved"],
      revision: "initial",
    });
    let sends = 0;
    const mailbox = "owner@example.org";
    const expiresAt = new Date(Date.now() + 600_000);
    let sent: Awaited<ReturnType<SendOptions["outlook"]["readSentByOperation"]>> = null;
    const mail = microsoft365({
      ...options,
      brain: {
        ...options.brain,
        models: {
          ...models,
          interpret: async (text) => ({ intent: "action", parts: [{ role: "objective", text }] }),
          plan: async () => [{ tool: "search", question, dependencies: [] }],
          planDraft: async (_, __, operation) => ({
            operation,
            subject: "Review",
            body: fact,
            citations: [{ source: 1, quote }],
          }),
          verifyObjective: async (reqs) => ({
            checks: reqs.map((r, i) => ({
              requirement: i + 1,
              verdict: "destination_required",
              gap: r.text,
              evidence: [],
            })),
          }),
        },
        orchestration: async () => ({
          revision: "mail-policy",
          tools: ["search"],
          parallelism: 1,
          maxSteps: 4,
          maxModelCalls: 16,
          allowIntake: true,
          objectiveVerification: { outlookSendIntent: "mail" },
        }),
      },
      teams: {
        ...options.teams,
        execution: {
          resolve: async () => ({
            mail: {
              action: "outlook_send",
              intent: "mail",
              request: { activity: "email", to: ["reader@example.org"], expiresAt },
            },
          }),
          send: {
            authorizeSend: async () => ({ revision: "1", resource: "approved", mailbox }),
            outlook: {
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
              readSentByOperation: async () => sent,
            },
          },
        },
      },
    });
    const preview = await mail.personal(session("send"), {
      type: "message",
      text: "Check the rank fusion constant and email it.",
    });
    assert.ok(preview.status === "approval", JSON.stringify(preview));
    const operation = JSON.stringify(preview.card).match(/"operation":"([^"]+)"/)?.[1];
    assert.ok(operation);
    const submit = { type: "submit", data: { action: "approveSend", operation } } as const;
    assert.deepEqual(
      await mail.personal(session("approve-mail"), {
        type: "submit",
        data: { action: "approveDraft", operation },
      }),
      { status: "unavailable" },
    );
    assert.deepEqual(await mail.personal(session("approve-mail", { kind: "group" }), submit), {
      status: "unavailable",
    });
    assert.equal(sends, 0);
    const replies = await Promise.all(
      Array.from({ length: 6 }, () =>
        mail.personal(session("approve-mail", { timeZone: "Arabian Standard Time" }), submit),
      ),
    );
    assert.equal(replies.filter((r) => r.status === "verified").length, 1, JSON.stringify(replies));
    assert.equal(replies.filter((r) => r.status === "in_progress").length, 5);
    await mail.personal(session("approve-mail"), submit);
    assert.equal(sends, 1);
    const pending = await mail.personal(session("pending-mail"), {
      type: "message",
      text: "Check the rank fusion constant and email it.",
    });
    assert.equal(pending.status, "approval");
  });
  await t.test("a foreground search result cannot overwrite a newer delta checkpoint", async () => {
    const space = embeddingSpace(models);
    const scope = { tenant, drive };
    const source = await current(db, scope, space);
    assert.ok(source?.cursor_url);
    const queued = await prioritizeFile(db, scope, space, { item: "ref", etag: "older" }, async () => {
      await applyDelta(db, source, { changes: [], cursor: source.cursor_url!, more: false });
      return true;
    });
    assert.equal(queued, undefined);
    assert.deepEqual((await db.query("SELECT etag,status FROM brain_files")).rows, [
      { etag: "v2", status: "indexed" },
    ]);
  });
  await t.test("a delayed delta cannot overwrite or delete a newer foreground revision", async () => {
    const scope = { tenant, drive },
      space = embeddingSpace(models);
    const previous = await current(db, scope, space);
    assert.ok(previous);
    const queued = await prioritizeFile(db, scope, space, { item: "race", etag: "current" }, yes);
    assert.ok(queued);
    for (const change of [{ item: "race", deleted: true } as const, { item: "race", etag: "old" }]) {
      await assert.rejects(
        applyDelta(db, previous, { changes: [change], cursor: "old-cursor", more: false }),
        /changed/,
      );
    }
    assert.equal((await current(db, scope, space))?.cursor_url, previous.cursor_url);
    assert.deepEqual((await db.query("SELECT revision FROM brain_files WHERE item='race'")).rows, [
      { revision: queued },
    ]);
    const fresh = await current(db, scope, space);
    assert.ok(fresh);
    await applyDelta(db, fresh, {
      changes: [{ item: "race", deleted: true }],
      cursor: previous.cursor_url!,
      more: false,
    });
    assert.equal((await db.query("SELECT revision FROM brain_files WHERE item='race'")).rows.length, 0);
  });

  await t.test("a multi-page delta cycle stops before committing the repeated page", async () => {
    const seen: string[] = [];
    const stop = new AbortController();
    const worker = microsoft365({
      ...options,
      sharePoint: {
        ...options.sharePoint,
        request: async (url) => {
          const page = String(url).split("?")[1]!;
          seen.push(page);
          assert.ok(seen.length <= 3);
          return Response.json({
            value: [],
            "@odata.nextLink": String(url).split("?")[0] + "?" + (page === "A" ? "B" : "A"),
          });
        },
      },
    });
    await worker.runLibraries(
      AbortSignal.any([stop.signal, AbortSignal.timeout(3000)]),
      1000,
      ({ event }) => {
        assert.equal(event, "sync_error");
        stop.abort();
      },
    );
    assert.deepEqual(seen, ["token=next", "A", "B"]);
    assert.deepEqual((await db.query("SELECT scan_state FROM brain_sources")).rows, [
      { scan_state: "failed" },
    ]);
  });

  await t.test(
    "disconnect invalidates an in-flight answer and a saved source cannot be reconnected by a worker",
    async () => {
      const rows = await runtime.sources(admin, { action: "list" });
      assert.ok(rows.kind === "list");
      const revision = rows.rows.find((r) => r.source === "sharepoint")!.revision;
      const review = await runtime.sources(admin, { action: "disconnect", source: "sharepoint", revision });
      assert.ok(review.kind === "review");
      const revoke = microsoft365({
        ...options,
        brain: {
          ...options.brain,
          models: {
            ...models,
            generate: async (...args) => {
              await runtime.sources(admin, { action: "confirm", source: "sharepoint", token: review.token });
              return models.generate(...args);
            },
          },
        },
      });
      assert.deepEqual(await revoke.personal(session("disconnect"), event), { status: "unavailable" });
      assert.equal((await db.query("SELECT generation FROM brain_sources")).rows.length, 0);
      for (const table of ["assignment_documents", "assignment_drafts"]) {
        const { rows } = await db.query(`SELECT state,content FROM ${table} ORDER BY state`);
        assert.deepEqual(rows, [
          { state: "superseded", content: null },
          { state: "verified", content: null },
        ]);
      }
      const count = requests.length;
      assert.deepEqual(await runtime.personal(session("after"), event), { status: "unavailable" });
      await runtime.runLibraries(AbortSignal.timeout(100), 1000, () =>
        assert.fail("disconnected worker started"),
      );
      assert.equal(requests.length, count);
    },
  );
  await t.test("independent private Outlook and Teams readers work without a SharePoint index", async () => {
    await runtime.sources(admin, {
      action: "save",
      source: "teams",
      resources: ["room"],
      revision: "initial",
    });
    const count = requests.length;
    const date = "2026-12-01T00:00:00Z";
    const body = { contentType: "text", content: fact };
    const paths: string[] = [];
    const reader = microsoft365({
      ...options,
      brain: {
        ...options.brain,
        models: {
          ...models,
          plan: async () => [
            { tool: "outlook", question, query: "RRF-60", dependencies: [] },
            { tool: "teams", question: "What value is in the chat?", query: "RRF-60", dependencies: [] },
          ],
        },
        orchestration: async () => ({
          revision: "messages",
          tools: ["outlook", "teams"],
          parallelism: 1,
          maxSteps: 4,
          maxModelCalls: 16,
          allowIntake: true,
          objectiveVerification: "research",
        }),
        microsoftMessages: {
          delegated: async (org, source, request) =>
            request.actor !== actor
              ? null
              : {
                  tenant: org,
                  actor,
                  revision: "access",
                  resources: [source === "teams" ? "room" : "approved"],
                  token: "private-" + source,
                },
          request: async (url, init) => {
            const path = new URL(String(url)).pathname.replace("/v1.0", "");
            const source = path.startsWith("/me") ? "outlook" : "teams";
            if (new Headers(init?.headers).get("authorization") !== "Bearer private-" + source)
              return new Response(null, { status: 403 });
            paths.push(path);
            if (path === "/me/messages") return Response.json({ value: [{ id: "mail" }] });
            if (path === "/me/messages/mail")
              return Response.json({
                id: "mail",
                subject: "Review",
                body,
                changeKey: "v1",
                isDraft: false,
                receivedDateTime: date,
                webLink: "https://outlook.office.com/mail/mail",
                hasAttachments: false,
              });
            if (path === "/search/query")
              return Response.json({
                value: [
                  {
                    hitsContainers: [
                      {
                        hits: [
                          { resource: { id: "chat", chatId: "room" } },
                          { resource: { id: "other", chatId: "outside" } },
                        ],
                      },
                    ],
                  },
                ],
              });
            if (path === "/chats/room/messages/chat")
              return Response.json({
                chatId: "room",
                id: "chat",
                etag: "v1",
                messageType: "message",
                createdDateTime: date,
                body,
                attachments: [],
              });
            throw Error("Unexpected path");
          },
        },
      },
    });
    const lookup = { type: "message", text: "Check RRF-60 in my mail and chats." } as const;
    const incomplete = await reader.personal(session("missing-record"), lookup);
    assert.equal(incomplete.status, "blocked");
    body.content = "RRF-60. " + fact;
    const result = await reader.personal(session("private-lookup"), lookup);
    assert.ok(result.status === "verified", JSON.stringify(result));
    const card = JSON.stringify(result.card);
    assert.match(card, /outlook\.office\.com/);
    assert.match(card, /teams\.microsoft\.com/);
    assert.ok(!paths.some((p) => p.includes("outside")));
    assert.equal(requests.length, count);
    assert.equal((await db.query("SELECT * FROM brain_files")).rows.length, 0);
  });
});
