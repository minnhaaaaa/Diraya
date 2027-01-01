import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import {
  productionMicrosoft365,
  readProductionProfile,
  type ProductionHost,
  type ProductionProfile,
  type WorkerEvent,
} from "../src/index.ts";
import { productionProfile, boundedLimits } from "../src/production.ts";
import { databasePool, checkStorage } from "../src/production-db.ts";
import { pdf } from "./pdf.ts";
import { application } from "../src/application-server.ts";

const tenant = "test",
  drive = "docs",
  host = "unit.sharepoint.com";
const profile = {
  tenant,
  primary: drive,
  libraries: [{ drive, host }],
  operations: ["sync", "index", "read", "generate"],
  limits: {
    revision: "org-1",
    tools: ["search"],
    maxSteps: 3,
    parallelism: 2,
    maxModelCalls: 12,
    maxReplans: 1,
    allowIntake: true,
  },
  workers: { librariesMs: 1000, assignmentsMs: 1000 },
} as const satisfies ProductionProfile;

test("strict tenant configuration rejects unregistered links, extra authority, bad budgets and timers", () => {
  const { limits } = profile;
  const invalid = [
    null,
    [],
    {},
    { ...profile, tenant: " " },
    { ...profile, token: "secret" },
    { ...profile, libraries: [] },
    { ...profile, libraries: [{ drive: "..", host }], primary: ".." },
    { ...profile, libraries: [{ drive, host: "unit.sharepoint.com.invalid" }] },
    { ...profile, libraries: [...profile.libraries, ...profile.libraries] },
    { ...profile, primary: "other" },
    { ...profile, linked: [drive] },
    { ...profile, linked: ["outside"] },
    { ...profile, operations: ["read", "read"] },
    { ...profile, operations: ["write"] },
    { ...profile, operations: ["read"] },
    { ...profile, workers: { typo: 1000 } },
    { ...profile, workers: { librariesMs: 999 } },
    { ...profile, workers: { assignmentsMs: 2 ** 31 } },
    { ...profile, limits: { ...limits, maxReplans: 0 } },
    { ...profile, limits: { ...limits, maxReplans: undefined } },
    ...[
      { maxSteps: 0 },
      { parallelism: 1.1 },
      { maxModelCalls: "10" },
      { maxReplans: -1 },
      { revision: "" },
      { tools: ["search", "search"] },
      { tools: ["outlook_send"] },
      { allowIntake: "true" },
      { objectiveVerification: { outlookSendIntent: "static" } },
      { humanInput: { responder: "static" } },
      { documentIntents: ["file"] },
    ].map((change) => ({ ...profile, limits: { ...limits, ...change } })),
  ];
  for (const value of invalid) assert.throws(() => productionProfile(value));
  assert.throws(() => readProductionProfile('{"secret":"private"'), {
    message: /^DIRAYA_ORGANISATION must contain a JSON object$/,
  });
  assert.doesNotThrow(() =>
    productionProfile({
      ...profile,
      limits: { ...limits, maxReplans: 0 },
      workers: { librariesMs: 1000 },
    }),
  );
  const raw = JSON.parse(JSON.stringify(profile));
  const loaded = productionProfile(raw);
  raw.operations.push("compare");
  raw.libraries.length = 0;
  raw.limits.tools.push("gmail");
  assert.equal(loaded.actions.has("compare"), false);
  assert.equal(loaded.hosts.get(drive), host);
  assert.deepEqual(loaded.ceiling.tools, ["search"]);
});

test("the stricter limits win and only the live assignment can provide destinations and routing", () => {
  const cap = { ...profile.limits, maxCallsPerSpecialist: 4 };
  const live = {
    revision: "turn-1",
    tools: ["search", "outlook"],
    maxSteps: 2,
    parallelism: 4,
    maxModelCalls: 20,
    maxReplans: 3,
    maxCallsPerSpecialist: 7,
    allowSpecialistHelp: true,
    objectiveVerification: { outlookDraftIntent: "intent" },
    humanInput: { responder: "reader", escalateTo: "lead" },
  } as const;
  assert.equal(boundedLimits(cap, null), null);
  assert.deepEqual(boundedLimits(cap, live), {
    ...live,
    revision: JSON.stringify([cap.revision, live.revision]),
    tools: ["search"],
    parallelism: 2,
    maxModelCalls: 12,
    maxReplans: 1,
    maxCallsPerSpecialist: 4,
    allowIntake: false,
    allowSpecialistHelp: false,
  });
  assert.deepEqual(boundedLimits(cap, { ...live, tools: ["gmail"] })?.tools, []);
  assert.equal(boundedLimits(cap, { ...live, maxReplans: undefined })?.maxReplans, 0);
  assert.throws(() => boundedLimits(cap, { ...live, maxModelCalls: -1 }));
});

test("database settings keep migration credentials separate and reject TLS overrides without leaking them", async () => {
  const url = "postgresql://app:private%40password@localhost:5544/diraya";
  assert.throws(
    () => databasePool({ DIRAYA_DATABASE_URL: url }, "migration"),
    /DIRAYA_MIGRATION_DATABASE_URL/,
  );
  assert.throws(() => databasePool({ DIRAYA_MIGRATION_DATABASE_URL: url }, "runtime"), /DIRAYA_DATABASE_URL/);
  for (const candidate of [
    "private",
    "http://app:private@host/db",
    "postgres://host/db",
    "postgres://user:private@host/",
    url + "?sslmode=disable",
    url + "?sslmode=require",
    url + "?host=other",
    url + "#private",
    url + "%00",
  ]) {
    assert.throws(() => databasePool({ DIRAYA_DATABASE_URL: candidate }, "runtime"), {
      message: /^Check DIRAYA_DATABASE_URL and DIRAYA_DATABASE_POOL_SIZE$/,
    });
  }
  assert.throws(() => databasePool({ DIRAYA_DATABASE_URL: url, DIRAYA_DATABASE_POOL_SIZE: "0" }, "runtime"));
  const pool = databasePool(
    { DIRAYA_DATABASE_URL: url + "?sslmode=verify-full", DIRAYA_DATABASE_POOL_SIZE: "3" },
    "runtime",
  );
  assert.equal(pool.options.max, 3);
  assert.equal(pool.options.port, 5544);
  assert.equal(pool.options.password, "private@password");
  assert.deepEqual(pool.options.ssl, { rejectUnauthorized: true, ca: undefined });
  await pool.end();
});

test("production entry points fail before loading a host without approved runtime settings", () => {
  for (const name of ["web-start", "worker-start"]) {
    const source =
      name === "web-start"
        ? "import {startApplication} from './src/web-start.ts'; await startApplication()"
        : "import './src/worker-start.ts'";
    for (const [input, stage] of [
      ["PRIVATE_PROFILE", "organisation profile"],
      [JSON.stringify(profile), "runtime credentials"],
    ] as const) {
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        env: { DIRAYA_ORGANISATION: input, DIRAYA_MIGRATION_DATABASE_URL: "PRIVATE_MIGRATION" },
        timeout: 10_000,
      });
      assert.equal(child.status, 1);
      assert.ok(child.stderr.includes("Diraya startup failed during " + stage));
      assert.doesNotMatch(child.stderr + child.stdout, /PRIVATE_/);
    }
  }
});

test("migration reuses preinstalled pgvector when the host forbids CREATE EXTENSION", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  // Managed hosts can deny the command before PostgreSQL checks IF NOT EXISTS.
  await db.exec(`
    CREATE EXTENSION vector;
    CREATE FUNCTION reject_extension_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'extension management requires an administrator' USING ERRCODE='42501';
    END $$;
    CREATE EVENT TRIGGER managed_extensions ON ddl_command_start
      WHEN TAG IN ('CREATE EXTENSION') EXECUTE FUNCTION reject_extension_ddl();
  `);
  await assert.rejects(db.exec("CREATE EXTENSION IF NOT EXISTS vector"), { code: "42501" });
  for (const script of ["schema.sql", "assignments.sql"])
    await db.exec(await readFile(new URL("../" + script, import.meta.url), "utf8"));
  await checkStorage(db);
});

test("configured Microsoft 365 host and workers with isolated database and controlled transports", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await assert.rejects(checkStorage(db));
  for (const script of ["schema.sql", "assignments.sql"])
    await db.exec(await readFile(new URL("../" + script, import.meta.url), "utf8"));
  await checkStorage(db);
  const yes = async () => true;
  let permitted = true,
    intake = 0,
    grants = 0,
    answers = 0;
  const fact = "The rank fusion constant is 60.",
    quote = "constant is 60";
  const activity = { type: "message", text: "What is the rank fusion constant?" } as const;
  const file = {
    id: "pdf",
    file: { mimeType: "application/pdf" },
    eTag: "v1",
    name: "Guide.pdf",
    webUrl: "https://" + host + "/Guide.pdf",
  };
  const callbacks: ProductionHost<string> = {
    tenant,
    brain: {
      authorize: async () => permitted,
      allowText: yes,
      orchestration: async () => ({
        ...profile.limits,
        revision: "live",
        tools: ["search", "review"],
        maxSteps: 5,
        objectiveVerification: "research",
      }),
      models: {
        dimensions: 2,
        space: "test",
        embed: async (texts) => texts.map(() => [1, 0]),
        interpret: async (text) => {
          intake++;
          return { intent: "question", parts: [{ role: "objective", text }] };
        },
        plan: async (brief, tools, count) => {
          assert.deepEqual(tools, ["search"]);
          assert.equal(count, 3);
          return [{ tool: "search", question: brief.objective, dependencies: [] }];
        },
        generate: async (_, evidence) => {
          answers++;
          return [{ evidence: evidence.find((e) => e.text.includes(fact))!.id, statement: fact, quote }];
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
      },
    },
    teams: {
      verify: async (activity) => ({
        tenant,
        actor: "reader",
        conversation: "private",
        activity,
        kind: "personal",
        locale: "en",
        current: yes,
      }),
      opening: async () => ({ purpose: "review", expiresAt: null }),
      memory: { authorize: yes, allowText: yes },
      authorizeBackground: yes,
    },
    admin: {
      verify: async (actor) => ({ tenant, actor, current: yes }),
      authorize: async (who) => who.actor === "admin",
      reconcile: async () => {},
      connectors: {
        sharepoint: {
          inspect: async () => ({
            state: "granted",
            options: [
              { id: drive, label: "Approved" },
              { id: "other", label: "Unregistered" },
            ],
          }),
        },
      },
    },
    sharePoint: {
      grant: async (access) => {
        grants++;
        return { ...access, token: access.actor ?? "service" };
      },
      request: async (url) => {
        const { origin, pathname } = new URL(String(url));
        if (pathname.endsWith("/root/delta"))
          return Response.json({ value: [file], "@odata.deltaLink": origin + pathname + "?token=next" });
        if (pathname.endsWith("/items/pdf")) return Response.json(file);
        if (pathname.endsWith("/items/pdf/content")) return new Response(new Uint8Array(pdf(fact)));
        throw new Error("Unexpected Graph request");
      },
    },
  };
  const start = (settings: unknown = profile, host = callbacks) => productionMicrosoft365(db, settings, host);
  await t.test("startup checks the host binding, model capabilities and explicit worker grants", async () => {
    await assert.rejects(start({ ...profile, tenant: "other" }), /host tenant/);
    await assert.rejects(
      start(profile, { ...callbacks, teams: { ...callbacks.teams, authorizeBackground: undefined } }),
      /background/,
    );
    const models = { ...callbacks.brain.models, interpret: undefined };
    await assert.rejects(start(profile, { ...callbacks, brain: { ...callbacks.brain, models } }), /intake/);
    const missingVerifier = { ...callbacks.brain.models, verifyObjective: undefined };
    await assert.rejects(
      start(profile, { ...callbacks, brain: { ...callbacks.brain, models: missingVerifier } }),
      /model callbacks/,
    );
    await assert.rejects(
      start(
        { ...profile, operations: [...profile.operations, "compare"] },
        { ...callbacks, brain: { ...callbacks.brain, conflictResolution: {} } },
      ),
      /comparison/,
    );
    const disabled = await start({ ...profile, workers: {} });
    await assert.rejects(
      disabled.runWorkers(AbortSignal.abort(), () => {}),
      /worker start/,
    );
    assert.equal(grants + intake, 0);
  });
  const api = await start(readProductionProfile(JSON.stringify(profile)));
  await t.test(
    "only an admin can select a registered library, and old embedding spaces block reuse",
    async () => {
      assert.equal((await api.personal("before", activity)).status, "unavailable");
      const save = { action: "save", source: "sharepoint", revision: "initial", resources: [drive] } as const;
      await assert.rejects(api.sources("reader", { ...save, resources: [drive] }));
      await assert.rejects(api.sources("admin", { ...save, resources: ["other"] }));
      await api.sources("admin", { ...save, resources: [drive] });
      const models = { ...callbacks.brain.models, space: "new" };
      await assert.rejects(
        start(profile, { ...callbacks, brain: { ...callbacks.brain, models } }),
        /Reindex/,
      );
      await start(
        { ...profile, tenant: "another" },
        { ...callbacks, tenant: "another", brain: { ...callbacks.brain, models } },
      );
      assert.equal(grants + intake, 0);
    },
  );
  await t.test(
    "the configured supervisors index, drain, reject duplicate starts and stop together on reporting failure",
    async () => {
      const controller = new AbortController();
      const seen: WorkerEvent[] = [];
      const loop = api.runWorkers(
        AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        async (event) => {
          seen.push(event);
          if (event.kind !== "library" || event.event !== "reconciled") controller.abort();
        },
      );
      await assert.rejects(
        api.runWorkers(AbortSignal.abort(), () => {}),
        /worker start/,
      );
      await loop;
      assert.deepEqual(
        seen,
        ["reconciled", "indexed"].map((event) => ({ tenant, drive, kind: "library", event })),
      );
      await assert.rejects(
        api.runWorkers(AbortSignal.timeout(5000), async () => {
          throw new Error("report failed");
        }),
        /SharePoint worker stopped/,
      );
      await api.runWorkers(AbortSignal.abort(), () => assert.fail());
    },
  );
  await t.test(
    "a permitted question survives service recreation and both live and configured denials stop intake",
    async () => {
      const first = await api.personal("start", activity);
      assert.equal(first.status, "verified");
      assert.match(JSON.stringify(first), /Guide\.pdf/);
      const replay = await (await start()).personal("start", activity);
      assert.ok("reference" in first && "reference" in replay);
      assert.deepEqual(first.reference, replay.reference);
      assert.equal(intake, 1);
      const before = answers;
      permitted = false;
      const denied = await api.personal("start", activity);
      assert.equal(denied.status, "blocked");
      assert.doesNotMatch(JSON.stringify(denied), /Guide\.pdf|constant is 60|sharepoint\.com/i);
      assert.equal((await api.personal("revoked", activity)).status, "unavailable");
      permitted = true;
      const blocked = await start({ ...profile, operations: ["read", "sync", "index"] });
      assert.equal((await blocked.personal("restricted", activity)).status, "unavailable");
      assert.equal(intake, 1);
      assert.equal(answers, before);
    },
  );
  await t.test(
    "independently configured workers refresh an explicit watch after an indexed version changes",
    async () => {
      const reply = await api.personal("watch-origin", activity);
      assert.ok(reply.status === "verified" && reply.planRevision);
      const watches = await api.watches("watch");
      const watch = await watches.watch({ reference: reply.reference, planRevision: reply.planRevision });
      file.eTag = "v2";
      const events: WorkerEvent[] = [];
      for (const workers of [{ librariesMs: 1000 }, { assignmentsMs: 1000 }]) {
        const service = await start({ ...profile, workers });
        const control = new AbortController();
        await service.runWorkers(AbortSignal.any([control.signal, AbortSignal.timeout(5000)]), (event) => {
          events.push(event);
          if (event.kind === "assignment" || event.event !== "reconciled") control.abort();
        });
      }
      assert.deepEqual(events, [
        { tenant, drive, kind: "library", event: "reconciled" },
        { tenant, drive, kind: "library", event: "indexed" },
        { tenant, kind: "assignment", status: "refreshed" },
      ]);
      await watches.stop(watch);
    },
  );

  await t.test(
    "a host-verified activity uses one assignment and an activity-bound receipt across delivery retries",
    async () => {
      const before = intake;
      const delivered = new Set<string>();
      let outcome: "lost" | "wrong" | "confirmed" = "lost";
      const web = application(
        db,
        api,
        {
          host: callbacks,
          receive: async (request) =>
            request.headers.has("x-test-verified") ? { session: "web", event: activity } : null,
          deliverOnce: async (session, result) => {
            assert.equal(session, result.target.activity);
            assert.equal(result.target.actor, "reader");
            delivered.add(JSON.stringify(result.target));
            if (outcome === "lost") throw new Error("private transport failure");
            return { activity: outcome === "wrong" ? "different" : session, messageId: "receipt" };
          },
        },
        async () => {},
      );
      const request = new Request("https://example.invalid", { headers: { "x-test-verified": "1" } });
      assert.equal(await web.api.ready(), true);
      assert.equal(await web.api.personal(new Request(request.url)), 401);
      assert.equal(intake, before);
      assert.equal(await web.api.personal(request), 503);
      outcome = "wrong";
      assert.equal(await web.api.personal(request), 503);
      outcome = "confirmed";
      assert.equal(await web.api.personal(request), 200);
      assert.equal(delivered.size, 1);
      assert.equal(intake, before + 1);
      await web.stop();
    },
  );

  await t.test("a policy denial during intake prevents storage and model use", async () => {
    const before = intake;
    for (const host of [
      { ...callbacks, brain: { ...callbacks.brain, allowText: async () => false } },
      {
        ...callbacks,
        teams: { ...callbacks.teams, memory: { ...callbacks.teams.memory, allowText: async () => false } },
      },
    ]) {
      const service = await start(profile, host);
      assert.equal((await service.personal("screened", activity)).status, "unavailable");
    }
    assert.equal(intake, before);
    assert.deepEqual((await db.query("SELECT 1 FROM assignments WHERE start_activity='screened'")).rows, []);
  });

  await t.test("delivery rejects changed identity, lost access, expiry and stale revisions", async () => {
    const result = await api.personal("delivery", activity);
    if (!("card" in result)) return assert.fail();
    const session = await callbacks.teams.verify("delivery");
    assert.ok(session);
    let verified = session;
    let permitted = true,
      sent = 0;
    const web = application(
      db,
      { ...api, personal: async () => result },
      {
        host: {
          ...callbacks,
          teams: {
            ...callbacks.teams,
            verify: async () => verified,
            memory: { ...callbacks.teams.memory, authorize: async () => permitted },
          },
        },
        receive: async () => ({ session: "delivery", event: activity }),
        deliverOnce: async () => {
          sent++;
          return null;
        },
      },
      async () => {},
    );
    const request = new Request("https://example.invalid");
    for (const change of [
      { actor: "other" },
      { conversation: "other" },
      { tenant: "other" },
      { kind: "group" as const },
      { activity: "changed" },
      { current: async () => false },
    ]) {
      verified = { ...session, ...change };
      assert.equal(await web.api.personal(request), 403);
    }
    verified = session;
    permitted = false;
    assert.equal(await web.api.personal(request), 403);
    permitted = true;
    const where = " WHERE tenant=$1 AND id=$2";
    const values = [tenant, result.reference.id];
    await db.query("UPDATE assignments SET expires_at=now()" + where, values);
    assert.equal(await web.api.personal(request), 403);
    await db.query("UPDATE assignments SET expires_at=NULL, revision=revision+1" + where, values);
    assert.equal(await web.api.personal(request), 403);
    assert.equal(sent, 0);
    await web.stop();
  });

  await t.test("only the same live administrator can submit a source page action", async () => {
    let allowed = true;
    let consulted = 0;
    let changes = 0;
    const host: ProductionHost<string> = {
      ...callbacks,
      admin: {
        ...callbacks.admin!,
        verify: async (actor) => ({
          tenant: actor === "outside" ? "another" : tenant,
          actor,
          current: async () => allowed,
        }),
        authorize: async ({ actor }) => actor === "admin" || actor === "second",
        reconcile: async () => {
          changes++;
        },
        connectors: {
          ...callbacks.admin!.connectors,
          teams: {
            inspect: async () => {
              consulted++;
              return { state: "granted", options: [{ id: "team", label: "Permitted channel" }] };
            },
          },
          outlook: {
            inspect: async () => ({ state: "pending_consent" }),
            begin: async () => "/consent/mail",
          },
        },
      },
    };
    const web = application(
      db,
      await start(profile, host),
      {
        host,
        receive: async () => null,
        deliverOnce: async () => null,
        adminSession: async (headers) => {
          const session = headers.get("x-test-session");
          return session ? { session, language: "ar" } : null;
        },
      },
      async () => {},
    );
    assert.throws(
      () =>
        application(
          db,
          api,
          {
            host: { ...host, admin: undefined },
            receive: async () => null,
            deliverOnce: async () => null,
            adminSession: async () => null,
          },
          async () => {},
        ),
      /administration bindings/,
    );
    const page = web.api.sources;
    const headers = (actor: string) => new Headers({ "x-test-session": actor });
    const admin = headers("admin");
    for (const missing of [new Headers(), headers("reader"), headers("outside")])
      assert.equal(await page(missing), null);
    assert.equal(consulted, 0);
    const opened = await page(admin);
    assert.ok(opened && opened.language === "ar" && opened.result.kind === "list");
    assert.equal(opened.result.rows.length, 9);
    assert.equal(opened.result.rows.find(r => r.source === "teamsChannels")?.status, "unavailable");
    assert.equal(opened.result.rows.find(r => r.source === "teamsMeetings")?.status, "unavailable");
    assert.deepEqual(opened.result.rows.find((r) => r.source === "sharepoint")?.options, [
      { id: drive, label: "Approved" },
    ]);
    const binding = opened.admin;
    const save = {
      action: "save" as const,
      source: "teams" as const,
      revision: "initial",
      resources: ["team"],
    };
    const change = { admin: binding, command: save };
    assert.equal(await page(headers("second"), change), null);
    assert.equal(await page(admin, { ...change, admin: { ...binding, tenant: "another" } }), null);
    allowed = false;
    assert.equal(await page(admin, change), null);
    allowed = true;
    for (const extra of [{ actor: "admin" }, { tenant }, { resources: ["unapproved"] }])
      assert.equal(await page(admin, { ...change, command: { ...save, ...extra } }), null);
    assert.equal(changes, 0);
    const connect = await page(admin, { admin: binding, command: { action: "connect", source: "outlook" } });
    assert.deepEqual(connect?.result, { kind: "authorize", path: "/consent/mail" });
    const saved = await page(admin, change);
    assert.ok(saved?.result.kind === "list");
    assert.equal(await page(admin, change), null);
    const row = saved.result.rows.find((r) => r.source === "teams");
    assert.ok(row?.active);
    const review = await page(admin, {
      admin: binding,
      command: { action: "disconnect", source: "teams", revision: row.revision },
    });
    assert.ok(review?.result.kind === "review");
    const confirm = {
      admin: binding,
      command: { action: "confirm" as const, source: "teams" as const, token: review.result.token },
    };
    assert.equal(await page(headers("second"), confirm), null);
    assert.equal(changes, 1);
    const done = await page(admin, confirm);
    assert.ok(done?.result.kind === "list" && !done.result.rows.find((r) => r.source === "teams")?.active);
    assert.equal(changes, 2);
    assert.equal(await page(admin, confirm), null);
    await web.stop();
    assert.equal(await page(admin), null);
  });

  await t.test("shutdown drains in-flight requests, refuses new work and closes only once", async () => {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closed = 0;
    const web = application(
      db,
      api,
      {
        host: callbacks,
        receive: async () => {
          await next;
          return null;
        },
        deliverOnce: async () => null,
      },
      async () => {
        closed++;
      },
    );
    const request = new Request("https://example.invalid");
    assert.equal(await web.api.sources(new Headers()), null);
    const active = web.api.personal(request);
    const stopping = web.stop();
    assert.equal(web.stop(), stopping);
    assert.equal(await web.api.ready(), false);
    assert.equal(await web.api.personal(request), 503);
    assert.equal(closed, 0);
    release();
    assert.equal(await active, 401);
    await stopping;
    assert.equal(closed, 1);
  });
});
