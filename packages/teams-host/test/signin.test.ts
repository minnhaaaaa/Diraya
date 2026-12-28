import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { productionMicrosoft365, type Models, type ProductionProfile } from "@diraya/company-brain";
import { application } from "../../company-brain/src/application-server.ts";
import { pdf } from "../../company-brain/test/pdf.ts";
import { NotSent, type Send } from "../src/connector.ts";
import { teamsDeployment, type DeploymentEvent } from "../src/deployment.ts";
import { entra } from "../src/entra.ts";
import { withoutCredentials } from "../src/policy.ts";
import { checkTables, readSettings } from "../src/production.ts";

// Everything outside this process is simulated: Entra, Graph, Teams and the model.
const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const sara = "33333333-3333-4333-8333-333333333333";
const omar = "44444444-4444-4444-8444-444444444444";
const drive = "contracts";
const host = "unit.sharepoint.com";
const serviceUrl = "https://teams.example/simulated/";
const fact = "The supplier agreement sets the delivery date as 14 March.";
const question = "What delivery date does the supplier agreement set?";
const profile = {
  tenant,
  primary: drive,
  libraries: [{ drive, host }],
  operations: ["sync", "index", "read", "generate"],
  limits: {
    revision: "org-1",
    tools: ["search"],
    maxSteps: 4,
    parallelism: 2,
    maxModelCalls: 16,
    maxReplans: 1,
    allowIntake: true,
  },
  workers: { librariesMs: 1000 },
} as const satisfies ProductionProfile;

const { publicKey, privateKey } = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k", alg: "RS256", endorsements: ["msteams"] };
const keys = createLocalJWKSet({ keys: [jwk] });
const sign = (claims: object, lifetime = 3600, key = privateKey) => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ exp: now + lifetime, ...claims }).setProtectedHeader({ alg: "RS256", kid: "k" }).sign(key);
};
const employeeClaims = (actor: string) => ({
  iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
  aud: appId,
  tid: tenant,
  oid: actor,
  scp: "access_as_user",
});

async function world() {
  const db = new PGlite({ extensions: { vector } });
  after(() => db.close());
  for (const file of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
  const state = {
    enabled: new Set([sara, omar]),
    readers: new Set([sara]),
    lifetime: 3600,
    scope: "https://graph.microsoft.com/Files.Read.All",
    refuse: null as { status: number; error: string; code: number } | null,
    sendError: null as Error | null,
    hold: null as Promise<void> | null,
  };
  const exchanges: URLSearchParams[] = [];
  const graphCalls: { bearer: string; path: string }[] = [];
  const sent: { actor: string; activity: string; reply: Parameters<Send>[1] }[] = [];
  const events: DeploymentEvent[] = [];
  const modelInput: string[] = [];
  let closed = 0;

  const microsoft: typeof fetch = async (url, init) => {
    assert.equal(String(url), `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`);
    const form = init?.body as URLSearchParams;
    exchanges.push(form);
    if (state.refuse) {
      const { status, error, code } = state.refuse;
      return Response.json({ error, error_codes: [code], error_description: "PRIVATE" }, { status });
    }
    if (form.get("grant_type") === "client_credentials")
      return Response.json({ access_token: "service", expires_in: 3600 });
    const oid = JSON.parse(Buffer.from(form.get("assertion")!.split(".")[1]!, "base64url").toString()).oid;
    return Response.json({ access_token: "graph-" + oid, expires_in: state.lifetime, scope: state.scope });
  };
  const file = {
    id: "agreement",
    file: { mimeType: "application/pdf" },
    parentReference: { driveId: drive },
    eTag: "v1",
    name: "Supplier agreement.pdf",
    webUrl: `https://${host}/agreement.pdf`,
  };
  const graph: typeof fetch = async (url, init) => {
    const { origin, pathname } = new URL(String(url));
    const bearer = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    graphCalls.push({ bearer, path: pathname });
    const allowed = bearer === "service" || [...state.readers].some((id) => bearer === "graph-" + id);
    if (!allowed) return new Response(null, { status: 403 });
    if (pathname.endsWith("/root/delta"))
      return Response.json({ value: [file], "@odata.deltaLink": origin + pathname + "?token=next" });
    if (pathname.endsWith("/content")) return new Response(new Uint8Array(pdf(fact)));
    return Response.json(file);
  };
  const models: Models = {
    space: "simulated",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    interpret: async (text) =>
      text === "Hello" ? { intent: "conversation", parts: [] } : { intent: "question", parts: [{ role: "objective", text }] },
    plan: async (brief) => [{ tool: "search", question: brief.objective, dependencies: [] }],
    async generate(_, evidence) {
      modelInput.push(...evidence.map((e) => e.text));
      await state.hold;
      const match = evidence.find((e) => e.text.includes(fact));
      return match ? [{ statement: fact, quote: fact, evidence: match.id }] : [];
    },
    verify: async (_, claims) => claims.map(() => true),
    verifyObjective: async (requirements) => ({
      checks: requirements.map((_, i) => ({
        requirement: i + 1,
        verdict: "supported",
        gap: "",
        evidence: [{ source: 1, quote: fact }],
      })),
    }),
  };
  const send: Send = async (to, reply) => {
    if (state.sendError) throw state.sendError;
    sent.push({ actor: to.actor, activity: to.id, reply });
    return "message-" + sent.length;
  };
  async function start(role: "application" | "worker") {
    const deployment = teamsDeployment(role, {
      appId,
      tenant,
      drives: [drive],
      limits: profile.limits,
      db,
      keys,
      accounts: entra({ appId, tenant, secret: async () => "simulated", keys }, microsoft),
      send,
      models,
      eligible: async (t, actor) => t === tenant && state.enabled.has(actor),
      allowText: async (text) => withoutCredentials(text),
      retentionDays: 30,
      report: (event) => events.push(event),
      close: async () => void closed++,
    });
    const options = { ...deployment.host, sharePoint: { ...deployment.host.sharePoint, request: graph } };
    return { deployment, service: await productionMicrosoft365(db, profile, options) };
  }

  // An administrator's saved library choice, then one real pass of the sync worker.
  const worker = await start("worker");
  await db.query(
    "INSERT INTO brain_sources (tenant,drive,space) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [tenant, drive, (await import("../../company-brain/src/db.ts")).embeddingSpace(models)],
  );
  const stop = new AbortController();
  const running = worker.service.runWorkers(stop.signal, () => {});
  for (let i = 0; i < 200; i++) {
    const { rows } = await db.query("SELECT 1 FROM brain_chunks LIMIT 1");
    if (rows.length) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  stop.abort();
  await running;
  assert.ok(graphCalls.length && graphCalls.every((call) => call.bearer === "service"));
  graphCalls.length = 0;
  exchanges.length = 0;

  async function launch() {
    const { deployment, service } = await start("application");
    return { deployment, ...application(db, service, deployment, deployment.close!) };
  }
  let app = await launch();

  const envelope = (actor: string, id: string) => ({
    id,
    channelId: "msteams",
    serviceUrl,
    from: { id: "29:" + actor, aadObjectId: actor },
    recipient: { id: "28:" + appId },
    conversation: { id: "chat-" + actor, conversationType: "personal", tenantId: tenant },
    channelData: { tenant: { id: tenant } },
  });
  async function post(body: object, bearer?: string) {
    const token =
      bearer ?? (await sign({ iss: "https://api.botframework.com", aud: appId, serviceurl: serviceUrl }));
    return app.api.personal(
      new Request("https://host.example/api/teams", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      }),
    );
  }
  const ask = (actor: string, id: string, text = question) =>
    post({ ...envelope(actor, id), type: "message", text });
  const answerCard = async (actor: string, id: string, token?: string, invoke = "invoke-" + id) =>
    post({
      ...envelope(actor, invoke),
      type: "invoke",
      name: "signin/tokenExchange",
      value: { id, connectionName: "", token: token ?? (await sign(employeeClaims(actor))) },
    });
  // The sign-in card that Teams would answer by itself.
  function card(index = -1) {
    const reply = sent.at(index)?.reply;
    assert.ok(reply && "attachments" in reply);
    const { contentType, content } = reply.attachments[0]!;
    assert.equal(contentType, "application/vnd.microsoft.card.oauth");
    return (content as { tokenExchangeResource: { id: string; uri: string } }).tokenExchangeResource;
  }
  async function settle(count: number) {
    for (let i = 0; i < 400 && sent.length < count; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, count);
  }
  const text = (index = -1) => JSON.stringify(sent.at(index)?.reply);
  return {
    db, state, exchanges, graphCalls, sent, events, modelInput, envelope, post, ask, answerCard, card, settle, text,
    app: () => app,
    restart: async () => void (app = await launch()),
    closed: () => closed,
  };
}

test("signs an employee in silently and answers the question that was waiting", async () => {
  const w = await world();
  assert.equal(await w.ask(sara, "q1"), 200);
  assert.equal(w.sent.length, 1);
  assert.equal(w.card().uri, "api://botid-" + appId);
  assert.equal(w.graphCalls.length + w.modelInput.length + w.exchanges.length, 0);
  // Teams redelivers the question before the sign-in finishes.
  assert.equal(await w.ask(sara, "q1"), 200);
  assert.equal(w.sent.length, 1);

  assert.equal(await w.answerCard(sara, w.card().id), 200);
  await w.settle(2);
  assert.equal(w.sent[1]!.activity, "q1");
  assert.match(w.text(), /14 March/);
  assert.match(w.text(), /unit\.sharepoint\.com/);
  const [form] = w.exchanges;
  assert.equal(form!.get("requested_token_use"), "on_behalf_of");
  assert.equal(form!.get("scope"), "https://graph.microsoft.com/Files.Read.All");
  // Every SharePoint check for the answer used Sara's own access.
  assert.ok(w.graphCalls.length);
  assert.ok(w.graphCalls.every((call) => call.bearer === "graph-" + sara));

  // The next question needs no sign-in, and a redelivery does not post twice.
  assert.equal(await w.ask(sara, "q2"), 200);
  assert.equal(await w.ask(sara, "q2"), 200);
  assert.equal(w.sent.length, 3);
  assert.equal(w.exchanges.length, 1);

  // Neither the question nor any token stays in the sign-in or delivery records.
  const { rows } = await w.db.query("SELECT s.*, d.* FROM teams_sign_ins s, teams_deliveries d");
  assert.ok(rows.length);
  assert.doesNotMatch(JSON.stringify(rows), /supplier|graph-|eyJ/i);
});

test("each employee gets only what their own Microsoft access allows", async () => {
  const w = await world();
  await w.ask(sara, "q1");
  await w.answerCard(sara, w.card().id);
  await w.settle(2);
  const seen = w.modelInput.length;
  await w.ask(omar, "q1");
  await w.answerCard(omar, w.card().id);
  await w.settle(4);
  assert.equal(w.sent[3]!.actor, omar);
  assert.doesNotMatch(w.text(), /14 March|Supplier agreement\.pdf|sharepoint\.com/);
  assert.equal(w.modelInput.length, seen);
  // Losing SharePoint access applies to the very next question.
  w.state.readers.delete(sara);
  await w.ask(sara, "q2");
  assert.equal(w.sent.length, 5);
  assert.doesNotMatch(w.text(), /14 March|sharepoint\.com/);
});

test("refuses tokens for another person, organisation, app or purpose", async () => {
  const w = await world();
  const good = employeeClaims(sara);
  const bad = [
    await sign({ ...good, oid: omar }),
    await sign({ ...good, tid: "other" }),
    await sign({ ...good, iss: "https://login.microsoftonline.com/other/v2.0" }),
    await sign({ ...good, aud: "https://graph.microsoft.com" }),
    await sign({ ...good, scp: "User.Read" }),
    await sign(good, -3600),
    await sign(good, 3600, stranger.privateKey),
    "not-a-token",
  ];
  for (const [i, token] of bad.entries()) {
    await w.ask(sara, "q" + i);
    const { id } = w.card();
    assert.equal(await w.answerCard(sara, id, token), 412);
    assert.match(w.text(), /confirm your Microsoft account/);
    // A failed sign-in cannot be reopened, even with a good token.
    assert.equal(await w.answerCard(sara, id), 412);
  }
  assert.equal(w.exchanges.length + w.graphCalls.length + w.modelInput.length, 0);
  assert.equal(await w.post({ ...w.envelope(sara, "x"), type: "message", text: question }, "forged"), 401);
});

test("one card signs in one employee once, whichever Teams client answers", async () => {
  const w = await world();
  await w.ask(sara, "q1");
  const { id } = w.card();
  // Another employee cannot use it, with either person's token.
  assert.equal(await w.answerCard(omar, id), 412);
  assert.equal(await w.answerCard(omar, id, await sign(employeeClaims(sara))), 412);
  const results = await Promise.all([1, 2, 3].map((n) => w.answerCard(sara, id, undefined, "client-" + n)));
  assert.deepEqual(results, [200, 200, 200]);
  await w.settle(2);
  assert.equal(w.exchanges.length, 1);
  assert.equal(await w.answerCard(sara, "not-an-id"), 412);

  await w.ask(omar, "late");
  await w.db.query("UPDATE teams_sign_ins SET expires_at=now()-interval '1 second'");
  assert.equal(await w.answerCard(omar, w.card().id), 412);
});

test("explains a refused or unavailable Microsoft sign-in without searching", async () => {
  const w = await world();
  const cases = [
    [{ status: 400, error: "invalid_grant", code: 65001 }, "sign_in_refused"],
    [{ status: 400, error: "interaction_required", code: 50079 }, "sign_in_refused"],
    [{ status: 401, error: "invalid_client", code: 7000222 }, "sign_in_failed"],
    [{ status: 503, error: "temporarily_unavailable", code: 0 }, "sign_in_failed"],
  ] as const;
  for (const [i, [refuse, event]] of cases.entries()) {
    w.state.refuse = refuse;
    await w.ask(sara, "q" + i);
    assert.equal(await w.answerCard(sara, w.card().id), 412);
    assert.equal(w.events.at(-1), event);
    assert.doesNotMatch(w.text(), /PRIVATE/);
  }
  w.state.refuse = null;
  w.state.scope = "User.Read";
  await w.ask(sara, "narrow");
  assert.equal(await w.answerCard(sara, w.card().id), 412);
  // Teams reports that it could not get a token at all.
  await w.ask(sara, "client");
  const failure = { ...w.envelope(sara, "f"), type: "invoke", name: "signin/failure", value: { code: "tokenmissing" } };
  const before = w.sent.length;
  assert.equal(await w.post(failure), 200);
  assert.equal(await w.post(failure), 200);
  assert.equal(w.sent.length, before + 1);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
});

test("asks for a new sign-in after expiry or a restart, and stops for a removed employee", async () => {
  const w = await world();
  // Too short to cover an answer, so the next question signs in again.
  w.state.lifetime = 300;
  await w.ask(sara, "q1");
  await w.answerCard(sara, w.card().id);
  await w.settle(2);
  w.state.lifetime = 3600;
  await w.ask(sara, "q2");
  await w.answerCard(sara, w.card().id);
  await w.settle(4);
  await w.restart();
  await w.ask(sara, "q3");
  await w.answerCard(sara, w.card().id);
  await w.settle(6);
  assert.match(w.text(), /14 March/);

  w.state.enabled.delete(sara);
  const calls = w.graphCalls.length;
  assert.equal(await w.ask(sara, "q4"), 200);
  assert.match(w.text(), /isn’t enabled/);
  assert.equal(w.graphCalls.length, calls);
  // Removal also forgets the saved access.
  w.state.enabled.add(sara);
  await w.ask(sara, "q5");
  assert.ok(w.card().id);
  w.state.enabled.delete(sara);
  assert.equal(await w.answerCard(sara, w.card().id), 200);
  assert.equal(w.graphCalls.length, calls);
});

test("access removed while the answer is being written is not disclosed", async () => {
  const w = await world();
  let release = () => {};
  w.state.hold = new Promise((resolve) => (release = resolve));
  await w.ask(sara, "q1");
  assert.equal(await w.answerCard(sara, w.card().id), 200);
  for (let i = 0; i < 400 && !w.modelInput.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(w.modelInput.length);
  w.state.enabled.delete(sara);
  // Shutdown waits for the answer that continues after the sign-in response.
  const stopping = w.app().stop();
  assert.equal(w.closed(), 0);
  release();
  await stopping;
  assert.equal(w.closed(), 1);
  assert.doesNotMatch(JSON.stringify(w.sent), /14 March/);
});

test("handles lost and refused deliveries, greetings, secrets and card buttons", async () => {
  const w = await world();
  // Teams refused the sign-in card, so a redelivery may ask again.
  w.state.sendError = new NotSent("Teams delivery refused: 429", true);
  assert.equal(await w.ask(sara, "q1"), 503);
  w.state.sendError = null;
  assert.equal(await w.ask(sara, "q1"), 200);
  await w.answerCard(sara, w.card().id);
  await w.settle(2);

  w.state.sendError = new NotSent("Teams delivery refused: 429", true);
  assert.equal(await w.ask(sara, "q2"), 503);
  w.state.sendError = null;
  assert.equal(await w.ask(sara, "q2"), 200);
  assert.equal(w.sent.length, 3);
  // The response was lost, so Teams may already show this answer.
  w.state.sendError = new Error("socket closed");
  assert.equal(await w.ask(sara, "q3"), 503);
  w.state.sendError = null;
  assert.equal(await w.ask(sara, "q3"), 503);
  assert.equal(w.sent.length, 3);

  assert.equal(await w.ask(sara, "hi", "Hello"), 202);
  assert.match(w.text(), /What would you like me to find/);
  const calls = w.modelInput.length;
  assert.equal(await w.ask(sara, "secret", "password: hunter2hunter2"), 200);
  assert.match(w.text(), /can’t process that message/);
  // A made-up button cannot reach another person's work.
  const submit = { ...w.envelope(sara, "b"), type: "message", value: { action: "answer", request: "x", answer: "y" } };
  assert.equal(await w.post(submit), 503);
  assert.match(w.text(), /couldn’t finish checking/);
  assert.equal(w.modelInput.length, calls);
});

test("only the worker gets the app's own SharePoint access, and only for registered libraries", async () => {
  const w = await world();
  await w.ask(sara, "q1");
  await w.answerCard(sara, w.card().id);
  await w.settle(2);
  const { host: bound } = w.app().deployment;
  const { grant } = bound.sharePoint;
  assert.equal(await grant({ tenant, drive, actor: null }), null);
  assert.equal(await grant({ tenant, drive, actor: omar }), null);
  assert.equal(await grant({ tenant, drive: "other", actor: sara }), null);
  assert.equal((await grant({ tenant, drive, actor: sara }))?.token, "graph-" + sara);
  // A session that did not come from a verified request is nobody.
  const forged = { to: { actor: sara, conversation: "chat-" + sara, id: "q1" } } as never;
  assert.equal(await bound.teams.verify(forged), null);
});

test("settings are checked without printing their values", async () => {
  const good = {
    DIRAYA_TENANT_ID: tenant,
    DIRAYA_APP_ID: appId,
    DIRAYA_APP_SECRET: "PRIVATE",
    DIRAYA_EMPLOYEES: `${sara}, ${omar.toUpperCase()}`,
    DIRAYA_RETENTION_DAYS: "30",
    DIRAYA_MODEL_PROVIDER: "gemini",
    DIRAYA_MODEL: "gemini-example",
    DIRAYA_MODEL_API_KEY: "PRIVATE",
  };
  const settings = readSettings(good);
  assert.deepEqual([...settings.employees], [sara, omar]);
  assert.equal(readSettings({ ...good, DIRAYA_RETENTION_DAYS: "none" }).retentionDays, null);
  for (const name of Object.keys(good))
    assert.throws(() => readSettings({ ...good, [name]: "" }), { message: "Check " + name });
  assert.throws(() => readSettings({ ...good, DIRAYA_EMPLOYEES: "PRIVATE" }), { message: "Check DIRAYA_EMPLOYEES" });
  const w = await world();
  await checkTables(w.db);
  const { createHost } = await import("../../company-brain/host.mjs" as string);
  assert.equal(typeof createHost, "function");
});
