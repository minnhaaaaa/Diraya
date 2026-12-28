import assert from "node:assert/strict";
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
});
