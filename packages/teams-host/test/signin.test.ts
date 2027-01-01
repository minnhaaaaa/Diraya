import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { productionMicrosoft365, type Models, type ProductionProfile } from "@diraya/company-brain";
import { routeApplications } from "../src/routing.ts";
import { coalesceChecks } from "../../company-brain/src/db.ts";
import { application } from "../../company-brain/src/application-server.ts";
import { tenantPolicy } from "../../company-brain/src/runtime.ts";
import { pdf } from "../../company-brain/test/pdf.ts";
import { NotSent, type Send } from "../src/connector.ts";
import { teamsDeployment, type DeploymentEvent } from "../src/deployment.ts";
import { entra } from "../src/entra.ts";
import { withoutCredentials } from "../src/policy.ts";
import { personalChoices, personalSnapshot, type PersonalSource } from "../src/personal.ts";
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
const employeeClaims = (actor: string, directory = tenant) => ({
  iss: `https://login.microsoftonline.com/${directory}/v2.0`,
  aud: appId,
  tid: directory,
  oid: actor,
  scp: "access_as_user",
});

const room = "19:operations@thread.v2";
const defaults: { tenant: string; fact: string; firstUse?: boolean } = {tenant, fact};
async function world(policy?: import("../src/permissions.ts").TeamsPolicy, acknowledgeEarly = false,
  {tenant, fact, firstUse} = defaults, offline?: (role: "worker" | "application") => import("../../company-brain/src/runtime.ts").WatchAccess,
  useEnrolment = true, limits?: ProductionProfile["limits"]) {
  const config: ProductionProfile = policy ? {
    ...profile, tenant, limits:limits ?? {...profile.limits, tools:["search","review","teams","teamsChannels","teamsMeetings","outlook","gmail","slack","github"]},
    workers:{librariesMs:1000,...(policy.background ? {assignmentsMs:1000} : {})},
  } : {...profile, tenant};
  const db = new PGlite({ extensions: { vector } });
  after(() => db.close());
  for (const file of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
  // Most cases exercise a returning employee. First-use tests start
  // without this marker. Neither case grants access to any source.
  if (!firstUse) await db.query(
    "INSERT INTO teams_personal_choices (tenant,actor) VALUES ($1,$2),($1,$3)", [tenant, sara, omar],
  );
  const state = {
    enabled: new Set([sara, omar]),
    readers: new Set([sara]),
    destination: undefined as undefined | ((path: string, init?: RequestInit) => Response | undefined),
    drafts: [] as object[],
    members: [sara,omar],
    onRoster: undefined as undefined | (() => void),
    lastQuestion: "",
    statement: fact,
    workerId: sara,
    tool: "search" as "search" | PersonalSource,
    lifetime: 3600,
    cached: false,
    needsClick: false,
    rejection: false,
    liveChecks: 0,
    internalChecks: 0,
    revisionReads: 0,
    connected: new Map<string, PersonalSource[]>(),
    notify: undefined as ((provider: string) => Promise<void>) | undefined,
    unavailable: new Set<PersonalSource>(),
    beforeDelivery: undefined as ((sources: readonly PersonalSource[]) => Promise<void>) | undefined,
    revisionCurrent: true,
    exchangeHold: undefined as Promise<void> | undefined,
    lookupDown: false,
    graphDown: false,
    graphActor: "",
    userType: "Member",
    brokerDown: false,
    brokerExchanges: 0,
    lookups: 0,
    lookupSenders: [] as string[],
    codes: [] as string[],
    receipts: [] as object[],
    scope: policy ? "Files.Read.All Mail.Read Mail.ReadWrite Mail.Send Chat.Read Chat.ReadBasic User.Read Files.ReadWrite.All" :
      "https://graph.microsoft.com/Files.Read.All",
    refuse: null as { status: number; error: string; code: number } | null,
    sendError: null as Error | null,
    loseReceipt: false,
    blocked: false,
    interpretations: 0,
    hold: null as Promise<void> | null,
  };
  const exchanges: URLSearchParams[] = [];
  const graphCalls: { bearer: string; path: string }[] = [];
  const sent: { actor: string; activity: string; reply: Parameters<Send>[1] }[] = [];
  const events: DeploymentEvent[] = [];
  const modelInput: string[] = [];
  let closed = 0;

  const microsoft: typeof fetch = async (url, init) => {
    if (String(url) === "https://graph.microsoft.com/v1.0/me?$select=id,userType") {
      const bearer = new Headers(init?.headers).get("authorization");
      assert.ok(bearer && bearer.startsWith("Bearer graph-"));
      if (state.graphDown) return new Response(null, {status: 429});
      return Response.json({id: state.graphActor || bearer.slice(13), userType: state.userType});
    }
    if (String(url) === "https://graph.microsoft.com/v1.0/me?$select=id") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer delegated-worker");
      return Response.json({id:state.workerId});
    }
    assert.equal(String(url), `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`);
    const form = init?.body as URLSearchParams;
    exchanges.push(form);
    if (state.refuse) {
      const { status, error, code } = state.refuse;
      return Response.json({ error, error_codes: [code], error_description: "PRIVATE" }, { status });
    }
    if (form.get("grant_type") === "client_credentials")
      return Response.json({ access_token: "service", expires_in: 3600 });
    if (form.get("grant_type") === "refresh_token") {
      assert.equal(form.get("refresh_token"), "separate-worker-consent");
      return Response.json({access_token:"delegated-worker",expires_in:3600,scope:state.scope});
    }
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
    const root = "/v1.0/chats/" + encodeURIComponent(room);
    if (pathname === root) return Response.json({id:room,chatType:"group",tenantId:tenant,topic:"Delivery planning"});
    if (pathname === root + "/members") {
      const roster = Response.json({value:state.members.map(userId => ({
        "@odata.type":"#microsoft.graph.aadUserConversationMember",userId,tenantId:tenant,
        displayName: userId === sara ? "Sara" : userId === omar ? "Omar" : undefined,
      }))});
      state.onRoster?.();
      return roster;
    }
    const destination = state.destination?.(pathname, init);
    if (destination) return destination;
    const allowed = bearer === "service" || bearer === "delegated-worker" ||
      [...state.readers].some(id => bearer === "graph-" + id || bearer === "personal-" + id);
    if (!allowed) return new Response(null, { status: 403 });
    const date = "2026-12-01T00:00:00Z";
    const body = {contentType:"text",content:"Delivery. " + fact};
    if (pathname === "/v1.0/me") return Response.json({id:sara,mail:"sara@example.com"});
    if (pathname === "/v1.0/me/messages" && init?.method === "POST") {
      state.drafts.push(JSON.parse(String(init.body)));
      return Response.json({id:"draft"},{status:201});
    }
    if (pathname === "/v1.0/me/messages" && new URL(String(url)).searchParams.has("$filter"))
      return Response.json({value:state.drafts.map(() => ({id:"draft",changeKey:"v1"}))});
    if (pathname === "/v1.0/me/messages/draft/attachments") return Response.json({value:[]});
    if (pathname === "/v1.0/me/messages/draft") return Response.json({
      ...state.drafts[0],id:"draft",changeKey:"v1",ccRecipients:[],bccRecipients:[],replyTo:[],isDraft:true,hasAttachments:false,
    });
    if (pathname === "/v1.0/me/messages") return Response.json({value:[{id:"mail"}]});
    if (pathname === "/v1.0/me/messages/mail") return Response.json({id:"mail",subject:"Review",body,
      changeKey:"v1", isDraft:false, receivedDateTime:date,webLink:"https://outlook.office.com/mail/mail",hasAttachments:false});
    if (pathname === root + "/messages")
      return Response.json({value:[{id:"chat", chatId:room, messageType:"message", body}]});
    if (pathname === "/v1.0/search/query") return Response.json({value:[{hitsContainers:[{hits:[
      {resource:{id:"chat",chatId:room}},{resource:{id:"skip",chatId:"outside"}}
    ]}]}]});
    if (pathname === root + "/messages/chat") return Response.json({chatId:room,id:"chat",etag:"v1",
      messageType:"message",createdDateTime:date,body,attachments:[]});
    if (pathname.endsWith("/root/delta"))
      return Response.json({ value: [file], "@odata.deltaLink": origin + pathname + "?token=next" });
    if (pathname.endsWith("/content")) return new Response(new Uint8Array(pdf(fact)));
    return Response.json(file);
  };
  const models = {
    space: "simulated",
    dimensions: 2,
    embed: async (texts) => texts.map(() => [1, 0]),
    interpret: async (text) => {
      state.interpretations++;
      // Simulate the provider's intent result. No application phrase matching.
      if (text === "can my crew get in on this one pls")
        return { intent: "share_preview", parts: [], source: "auto", query: "", when: "recent", details: "schedule" };
      if (["privacy settings", "إعدادات الخصوصية", "show my privacy settings", "my personal sources", "my sources", "مصادري"].includes(text))
        return { intent: "sources", parts: [], source: "auto", query: "", when: "recent", details: "schedule" };
      return text === "How are you?" ? { intent: "conversation", parts: [] } :
        { intent: policy?.actions?.length ? "action" : "question", parts: [{ role: "objective", text }] };
    },
    planDraft: async (_,__,operation) => ({operation,subject:"Review",body:fact,citations:[{source:1,quote:fact}]}),
    plan: async (brief) => [{ tool: state.tool, question: brief.objective, dependencies: [],
      ...(state.tool !== "search" ? {query:"Delivery"} : {}) }],
    async generate(prompt, evidence) {
      state.lastQuestion = prompt;
      modelInput.push(...evidence.map((e) => e.text));
      await state.hold;
      const match = evidence.find((e) => e.text.includes(fact));
      return match ? [{ statement: state.statement, quote: fact, evidence: match.id }] : [];
    },
    verify: async (_, claims) => claims.map(() => true),
    verifyObjective: async (requirements) => ({
      checks: requirements.map((requirement, i) => policy?.actions?.length ?
        { requirement:i+1, verdict:"destination_required", gap:requirement.text,evidence:[] } : ({
        requirement: i + 1,
        verdict: "supported",
        gap: "",
        evidence: [{ source: 1, quote: fact }],
      })),
    }),
  } satisfies Models;
  const replacements:string[] = [];
  const send: Send = async (to, reply, updateId) => {
    if (updateId) replacements.push(updateId);
    if (state.sendError) throw state.sendError;
    sent.push({ actor: to.actor, activity: to.id, reply });
    if (state.loseReceipt) throw new Error("Teams delivery unconfirmed");
    return updateId ?? "message-" + sent.length;
  };
  // Model fleet.ts's same-tick registry check without caching any result.
  const current = coalesceChecks(async () => {
    state.revisionReads++;
    return state.revisionCurrent;
  });
  async function start(role: "application" | "worker") {
    const settings: import("../src/deployment.ts").Settings = {
      appId,
      tenant,
      drives: [drive],
      limits: config.limits, policy, request:graph, libraries:config.libraries, acknowledgeEarly,
      available: source => !state.unavailable.has(source),
      connectPersonal: async (actor, enabled, _locale, notify) => {
        state.notify = notify;
        state.connected.set(actor, enabled);
        return undefined;
      },
      personalToken: async (actor, source) => state.connected.get(actor)?.includes(source) ?
        { token: "personal-" + actor, subject: actor, mailActions: source === "outlook", ...(source === "slack" ? {workspace: "T1"} : {}) } : null,
      oauth: {
        connectionName: "Diraya",
        async resource() {
          if (state.brokerDown) throw new Error("PRIVATE");
          return {
            signInLink: "https://token.botframework.com/api/oauth/signin?state=once",
            tokenExchangeResource: { id: "ms-" + crypto.randomUUID(), uri: "api://botid-" + appId },
          };
        },
        async get(to, code) {
          state.lookups++;
          state.lookupSenders.push(to.from.id);
          if (state.lookupDown) throw new Error("PRIVATE");
          if (code) state.codes.push(code);
          if (!state.cached && code !== "verified") return null;
          return { token: "graph-" + to.actor, until: Date.now() + state.lifetime * 1000 };
        },
        async exchange(to) {
          state.brokerExchanges++;
          await state.exchangeHold;
          if (state.rejection) throw new Error("PRIVATE");
          if (state.needsClick) return null;
          return { token: "graph-" + to.actor, until: Date.now() + state.lifetime * 1000 };
        },
      },
      watches: offline?.(role),
      backgroundGrants: !offline && role === "worker" && policy?.background ? {[sara]:"separate-worker-consent"} : undefined,
      db,
      keys,
      accounts: entra({ appId, tenant, secret: async () => "simulated", keys, policy }, microsoft),
      send,
      models,
      eligible: async (t, actor) => {
        state.liveChecks++;
        return t === tenant && state.enabled.has(actor) && state.revisionCurrent;
      },
      enrolled: useEnrolment ? async (t, actor) => {
        state.internalChecks++;
        return t === tenant && await current();
      } : undefined,
      allowText: async (text) => !state.blocked && withoutCredentials(text),
      retentionDays: 30,
      report: (event) => events.push(event),
      close: async () => void closed++,
    };
    const deployment = teamsDeployment(role, settings);
    if (useEnrolment) {
      const { brain } = deployment.host;
      brain.authorize = tenantPolicy(role, current, brain.authorize);
    }
    const options = { ...deployment.host, sharePoint: { ...deployment.host.sharePoint, request: graph } };
    return { settings, deployment, service: await productionMicrosoft365(db, config, options) };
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
    const { settings, deployment, service } = await start("application");
    const deliver = deployment.deliverOnce!;
    deployment.deliverOnce = async (session, result) => {
      await state.beforeDelivery?.(result.personalSources ?? []);
      return deliver(session, result);
    };
    return { settings, deployment, ...application(db, service, deployment, deployment.close!) };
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
  let router: typeof app.api | undefined;
  async function post(body: object, bearer?: string) {
    const token =
      bearer ?? (await sign({ iss: "https://api.botframework.com", aud: appId, serviceurl: serviceUrl }));
    return (router ?? app.api).personal(
      new Request("https://host.example/api/teams", {
        method: "POST",
        headers: { Authorization: "Bearer " + token },
        body: JSON.stringify(body),
      }), body => state.receipts.push(body),
    );
  }
  const ask = (actor: string, id: string, text = question) =>
    post({ ...envelope(actor, id), type: "message", text });
  const answerCard = async (actor: string, id: string, token?: string, invoke = "invoke-" + id) =>
    post({
      ...envelope(actor, invoke),
      type: "invoke",
      name: "signin/tokenExchange",
      value: { id, connectionName: "Diraya", token: token ?? (await sign(employeeClaims(actor,tenant))) },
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
    start, file, replacements, db, state, exchanges, graphCalls, sent, events, models, modelInput, envelope, post, ask, answerCard, card, settle, text,
    app: () => app, route: (api: typeof app.api) => { router = api; },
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
  assert.ok("text" in w.sent[1]!.reply);
  assert.match(w.text(), /14 March/);
  assert.match(w.text(), /unit\.sharepoint\.com/);
  assert.equal(w.exchanges.length, 0);
  assert.equal(w.state.brokerExchanges, 1);
  assert.deepEqual(w.state.receipts, [{id: w.card(0).id, connectionName: "Diraya"}]);
  // Every SharePoint check for the answer used Sara's own access.
  assert.ok(w.graphCalls.length);
  assert.ok(w.graphCalls.every((call) => call.bearer === "graph-" + sara));

  // The next question needs no sign-in, and a redelivery does not post twice.
  assert.equal(await w.ask(sara, "q2"), 200);
  assert.equal(await w.ask(sara, "q2"), 200);
  assert.equal(w.sent.length, 3);
  assert.equal(w.state.brokerExchanges, 1);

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
  assert.equal(w.state.brokerExchanges, 1);
  assert.equal(await w.answerCard(sara, "not-an-id"), 412);

  await w.ask(omar, "late");
  await w.db.query("UPDATE teams_sign_ins SET expires_at=now()-interval '1 second'");
  assert.equal(await w.answerCard(omar, w.card().id), 412);
});

test("initial sign-in omits optional message scopes and handles Microsoft failures without searching", async () => {
  const w = await world({revision: "pilot", outlook: true, chats: [{id:"chat", label:"Team"}],
    actions:[{key:"docs",actors:[sara],minutes:15,documents:[{drive,folder:"root",name:"Report.docx",title:"Report"}]}]});
  const cases = [
    [{ status: 400, error: "invalid_grant", code: 65001 }, "sign_in_refused"],
    [{ status: 400, error: "interaction_required", code: 50079 }, "sign_in_refused"],
    [{ status: 401, error: "invalid_client", code: 7000222 }, "sign_in_failed"],
    [{ status: 503, error: "temporarily_unavailable", code: 0 }, "sign_in_failed"],
  ] as const;
  for (const [i, [refuse, event]] of cases.entries()) {
    w.state.refuse = refuse;
    await w.ask(sara, "q" + i);
    assert.equal(await w.answerCard(sara, w.card().id), event === "sign_in_refused" ? 412 : 503);
    assert.equal(w.events.at(-1), event);
    assert.doesNotMatch(w.text(), /PRIVATE/);
    await w.db.query("UPDATE teams_sign_ins SET expires_at=now()");
  }
  assert.equal(w.exchanges[0]!.get("requested_token_use"), "on_behalf_of");
  assert.equal(w.exchanges[0]!.get("scope"), "https://graph.microsoft.com/Files.Read.All https://graph.microsoft.com/Files.ReadWrite.All");
  w.state.refuse = null;
  w.state.scope = "User.Read";
  await w.ask(sara, "narrow");
  assert.equal(await w.answerCard(sara, w.card().id), 412);
  // Teams reports that it could not get a token at all.
  await w.db.query("UPDATE teams_sign_ins SET expires_at=now()");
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

test("only eligible, screened personal greetings get help without sign-in or research", async () => {
  const w = await world({ revision: "pilot", groups }, true);
  for (const [i, text] of ["hi", "HELLO!", "Hey...", "مرحبا", "مرحبًا؟", "السلام عليكم"].entries()) {
    assert.equal(await w.ask(sara, "greet-" + i, text), 200);
    assert.match(w.text(), i < 3 ? /What would you like me to find/ : /ما الذي تريد/);
    assert.equal(await w.ask(sara, "greet-" + i, text), 200);
    assert.equal(w.sent.length, i + 1);
  }
  w.state.enabled.delete(omar);
  await w.ask(omar, "disabled", "hi");
  assert.match(w.text(), /isn’t enabled/);
  w.state.blocked = true;
  await w.ask(sara, "blocked", "hello");
  assert.match(w.text(), /can’t process/);
  w.state.blocked = false;
  assert.equal((await w.db.query("SELECT 1 FROM teams_sign_ins")).rows.length, 0);
  assert.equal((await w.db.query("SELECT 1 FROM assignments")).rows.length, 0);

  for (const [i, text] of ["Hi, " + question, "مرحبا، أين العقد؟", "/do send Hello"].entries()) {
    await w.ask(sara, "work-" + i, text);
    assert.ok(w.card().id);
    await w.db.query("UPDATE teams_sign_ins SET expires_at=now()");
  }
  await w.post({ ...w.envelope(sara, "submit"), type: "message", value: { action: "hi" } });
  assert.ok(w.card().id);
  await w.post({ ...w.envelope(sara, "group"), type: "message", text: "hello",
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant } });
  assert.ok(w.card().id);
  assert.equal((await w.db.query("SELECT 1 FROM teams_sign_ins WHERE state='waiting'")).rows.length, 2);
  assert.equal(w.events.filter(e => e === "sign_in_requested").length, 5);
  assert.equal(w.state.interpretations + w.exchanges.length + w.graphCalls.length + w.modelInput.length, 0);
});

test("a lost sign-in receipt preserves the original card across restart and redelivery", async () => {
  const w = await world(undefined, true);
  w.state.loseReceipt = true;
  assert.equal(await w.ask(sara, "q1"), 200);
  const { id } = w.card();
  assert.deepEqual(w.events, ["unconfirmed"]);
  w.state.loseReceipt = false;
  await w.app().stop();
  await w.restart();
  assert.equal(await w.ask(sara, "q1"), 200);
  assert.equal(w.sent.length, 1);
  assert.equal(await w.answerCard(omar, id), 412);
  assert.equal(w.exchanges.length + w.graphCalls.length + w.modelInput.length, 0);

  assert.equal(await w.answerCard(sara, id), 200);
  assert.equal(await w.answerCard(sara, id), 200);
  await w.app().stop();
  assert.equal(w.state.brokerExchanges, 1);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1]!.activity, "q1");
  assert.match(w.text(), /14 March/);
  assert.deepEqual((await w.db.query("SELECT state, event FROM teams_sign_ins")).rows, [{ state: "done", event: null }]);
});

test("handles lost and refused deliveries, small talk, secrets and card buttons", async () => {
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

  assert.equal(await w.ask(sara, "small-talk", "How are you?"), 202);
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

type World = Awaited<ReturnType<typeof world>>;
async function signed(w: World, text = question) {
  assert.equal(await w.ask(sara, "open", text), 200);
  assert.equal(await w.answerCard(sara, w.card().id), 200);
  await w.settle(2);
}
function button(w: World, action: string) {
  const reply = w.sent.at(-1)!.reply;
  assert.ok("attachments" in reply, w.text());
  const content = reply.attachments[0]!.content as { actions?: { data?: { action: string } }[] };
  const result = content.actions?.find((x) => x.data?.action === action)?.data;
  assert.ok(result, w.text());
  return result;
}
async function select(w: World, source: string, resources: string[]) {
  await w.db.query("INSERT INTO brain_source_changes(tenant,actor,source,resources) VALUES ($1,$2,$3,$4)", [
    tenant,
    sara,
    source,
    resources,
  ]);
}
const groups = [{ id: room, key: "ops", label: "Operations" }];
test("autoGroups discovers a Teams chat from /work and shares an assignment and passage without aliases", async t => {
  const w = await world({ revision: "pilot", autoGroups: true });
  w.state.readers.add(omar);
  const chat = (actor: string, id: string) => ({
    ...w.envelope(actor, id),
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
  });
  const mention = "<at>Diraya</at>";
  const mentionBot = (actor: string, id: string, text = "/work") => w.post({
    ...chat(actor, id), type: "message", text: mention + " " + text,
    entities: [{ type: "mention", text: mention, mentioned: { id: "28:" + appId } }],
  });
  await signed(w);
  assert.match(w.text(), /14 March/);
  assert.ok(w.text().includes(w.file.webUrl + "#page=1"));
  await w.ask(sara, "unknown", "/share");
  assert.match(w.text(), /Mention Diraya/);
  assert.ok(!w.graphCalls.some(c => c.path.startsWith("/v1.0/chats/")));
  await mentionBot(sara, "discover");
  assert.match(w.text(), /I found this group/);
  assert.doesNotMatch(w.text(), /supplier agreement|14 March/i);
  await t.test("both private sharing requests preview the live audience before confirmation", async () => {
    for (const [id, request] of [["preview", "/share"], ["natural-preview", "can my crew get in on this one pls"]] as const) {
      await w.ask(sara, id, request);
      for (const label of ["Delivery planning", "Sara", "Omar", "Share assignment"])
        assert.ok(w.text().includes(label), w.text());
      assert.ok(button(w, "confirm"));
      assert.doesNotMatch(w.text(), /14 March/);
      assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 0);
    }
  });
  await w.post({ ...w.envelope(sara, "approve"), type: "message", value: button(w, "confirm") });
  assert.match(w.text(), /Shared/);

  function progress(language: "en" | "ar") {
    const { reply } = w.sent.at(-1)!;
    assert.ok("text" in reply, w.text());
    assert.ok(!("attachments" in reply));
    assert.equal(reply.textFormat, "plain");
    if (language === "en") assert.match(reply.text, /In progress/);
    assert.match(reply.text, language === "en" ? /No tasks yet/i : /لا توجد مهام/);
    assert.doesNotMatch(reply.text, /https?:|14 March|14 مارس|\.pdf|sharepoint/i);
    assert.equal(w.replacements.length, 0);
  }
  const before = w.sent.length;
  await mentionBot(omar, "join");
  const token = w.card().id;
  assert.equal(await w.post({
    ...chat(omar, "exchange"), type: "invoke", name: "signin/tokenExchange",
    value: { id: token, connectionName: "Diraya", token: await sign(employeeClaims(omar)) },
  }), 200);
  await w.settle(before + 2);
  progress("en");
  assert.equal(w.state.brokerExchanges, 2);
  const prompt = "Which delivery date appears in the supplier agreement?";
  await w.ask(omar, "propose", "/contribute " + prompt);
  assert.match(w.text(), /Share passage/);
  assert.ok(w.text().includes(w.file.webUrl + "#page=1"));
  assert.equal(w.state.lastQuestion, prompt);
  await w.post({ ...w.envelope(omar, "publish"), type: "message", value: button(w, "publish") });
  assert.match(w.text(), /Shared/);
  const beforeCommand = w.sent.length;
  await mentionBot(sara, "read");
  assert.equal(w.sent.length, beforeCommand + 1);
  progress("en");
  assert.ok(!w.text().includes(prompt));

  await t.test("everyday English and Arabic requests distinguish progress, a cited finding and open search", async t => {
    const embed = t.mock.method(w.models, "embed");
    const calls = w.modelInput.length;
    for (const [actor, language, request] of [
      [sara, "en", "hey raya can u show me where we’re at?"],
      [omar, "ar", "وريني آخر المستجدات"],
    ] as const) {
      const offset = w.sent.length;
      await mentionBot(actor, "progress-" + language, request);
      assert.equal(w.sent.length, offset + 1);
      progress(language);
    }
    assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 1);
    assert.equal((await w.db.query("SELECT 1 FROM teams_boards")).rows.length, 0);
    assert.equal(w.modelInput.length, calls);

    await mentionBot(sara, "source-en", "what does the first source say about the date?");
    assert.match(w.state.lastQuestion, /date/i);
    assert.match(w.text(), /14 March/);
    assert.ok(w.text().includes(w.file.webUrl + "#page=1"));
    w.state.statement = "تحدد اتفاقية المورد تاريخ التسليم في 14 مارس.";
    await mentionBot(omar, "source-ar", "حسب المصدر الأول، متى الموعد؟");
    assert.match(w.state.lastQuestion, /الموعد/);
    assert.match(w.text(), /14 مارس/);
    assert.ok(w.text().includes(w.file.webUrl + "#page=1"));
    assert.equal(w.modelInput.length, calls + 2);
    assert.equal(embed.mock.callCount(), 0);

    w.state.statement = fact;
    await mentionBot(sara, "ordinary", prompt);
    assert.equal(w.state.lastQuestion, prompt);
    assert.match(w.text(), /14 March/);
    assert.equal(embed.mock.callCount(), 1);
  });

  await t.test("a slow Arabic group question gets a plain status, then its own cited reply", async () => {
    const before = w.sent.length;
    let release!: () => void;
    w.state.hold = new Promise<void>(resolve => { release = resolve; });
    w.state.statement = "تحدد اتفاقية المورد تاريخ التسليم في 14 مارس.";
    const answer = mentionBot(omar, "slow-group", "حسب المصدر الأول، متى الموعد؟");
    try {
      await w.settle(before + 1);
      assert.deepEqual(w.sent.at(-1)?.reply, {
        textFormat: "plain", text: "أتحقق مما يمكنك الوصول إليه. سأرسل الإجابة هنا.",
      });
      assert.equal(w.sent.at(-1)?.activity, "slow-group");
    } finally { release(); }
    await answer;
    assert.equal(w.sent.length, before + 2);
    assert.match(w.text(), /14 مارس/);
    assert.match(w.text(), /#page=1/);
    w.state.statement = fact;
  });

  const roster = w.graphCalls.filter(c => c.path.endsWith("/members"));
  assert.deepEqual(new Set(roster.map(c => c.bearer)), new Set(["graph-" + sara, "graph-" + omar]));
  assert.ok(!w.graphCalls.some(c => c.path.includes("/messages")));

  w.state.members = [sara];
  const calls = w.modelInput.length;
  await w.ask(omar, "removed", "/contribute " + prompt);
  assert.match(w.text(), /Unable to confirm/);
  assert.doesNotMatch(w.text(), /14 March|Share passage/);
  assert.equal(w.modelInput.length, calls);

  await t.test("after restart a missing reader gets bilingual guidance without exposing shared work", async () => {
    w.state.members = [sara, omar];
    w.state.cached = true;
    await w.restart();
    const edits = w.replacements.length;
    for (const [id, request, hint] of [
      ["restart-ar", "وين وصلنا؟", /الجميع ذكر دراية/],
      ["restart-en", "where are we?", /everyone to mention Diraya/i],
    ] as const) {
      const offset = w.sent.length;
      await mentionBot(omar, id, request);
      assert.equal(w.sent.length, offset + 1);
      const { reply } = w.sent.at(-1)!;
      assert.ok("text" in reply);
      assert.match(reply.text, hint);
      assert.ok(!("attachments" in reply));
      assert.doesNotMatch(reply.text, /https?:|Sara|Omar|Delivery planning|supplier|14 March|14 مارس|agreement|\.pdf/i);
      assert.equal(w.replacements.length, edits);
      assert.equal(w.modelInput.length, calls);
    }
  });
});

test("numbered group answers keep checks bounded and stop on lost access", async t => {
  const w = await world({ revision: "pilot", autoGroups: true });
  w.state.readers.add(omar);
  w.state.cached = true;
  const message = (actor: string, id: string, text: string) => w.post({
    ...w.envelope(actor, id), type: "message",
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
    text: "<at>Diraya</at> " + text,
    entities: [{ type: "mention", text: "<at>Diraya</at>", mentioned: { id: "28:" + appId } }],
  });
  await w.ask(sara, "question");
  await message(sara, "discover", "/work");
  await w.ask(sara, "invite", "/share");
  await w.post({ ...w.envelope(sara, "approve"), type: "message", value: button(w, "confirm") });
  await message(omar, "join", "/work");
  await w.ask(omar, "propose", "/contribute " + question);
  await w.post({ ...w.envelope(omar, "publish"), type: "message", value: button(w, "publish") });
  await message(sara, "read", "/work");
  assert.match(w.text(), /Shared sources · 1/);
  assert.doesNotMatch(w.text(), /14 March/);

  const ask = (id: string) => message(sara, id, "/ask 1 " + question);
  let start = w.state.liveChecks;
  w.graphCalls.length = 0;
  const steps: string[] = [];
  let onModel = (step: string) => {
    t.diagnostic(JSON.stringify({ step, directory: w.state.liveChecks - start, delegated: w.graphCalls.length }));
  };
  const { models } = w;
  const modelMethods = ["embed", "interpret", "plan", "planDraft", "generate", "verify", "verifyObjective"] as const;
  for (const method of modelMethods) {
    const original = models[method];
    t.mock.method(models, method, (...args: unknown[]) => {
      steps.push(method);
      onModel(method);
      return Reflect.apply(original, models, args);
    });
  }
  function checkReads(maxDirectory: number, maxDelegated: number, maxFiles: number, maxRosters: number) {
    const directory = w.state.liveChecks - start;
    const delegated = w.graphCalls.length;
    const files = w.graphCalls.filter(c => c.path.startsWith("/v1.0/drives/"));
    const rosters = w.graphCalls.filter(c => c.path.endsWith("/members"));
    t.diagnostic(JSON.stringify({ directory, delegated, files: files.length, rosters: rosters.length, steps }));
    assert.ok(directory > 0 && directory <= maxDirectory);
    assert.ok(delegated <= maxDelegated);
    assert.ok(files.length <= maxFiles);
    // Both readers must check the file with their own grant. Only Sara asked to read the roster.
    assert.deepEqual(new Set(files.map(c => c.bearer)), new Set(["graph-" + sara, "graph-" + omar]));
    assert.ok(rosters.length > 0 && rosters.length <= maxRosters);
    assert.ok(rosters.every(c => c.bearer === "graph-" + sara));
  }
  await ask("baseline");
  assert.match(w.text(), /14 March/);
  assert.ok(w.text().includes(w.file.webUrl + "#page=1"));
  assert.deepEqual(steps, ["generate", "verify"]);
  checkReads(31, 20, 12, 4);

  // A plain question needs retrieval but no board summary or display-name lookup.
  start = w.state.liveChecks;
  w.graphCalls.length = 0;
  steps.length = 0;
  await message(sara, "plain", question);
  assert.match(w.text(), /14 March/);
  assert.deepEqual(steps, ["embed", "generate", "verify"]);
  checkReads(32, 18, 8, 5);

  for (const ordinal of [0, 2]) {
    w.graphCalls.length = 0;
    steps.length = 0;
    await message(sara, "missing-" + ordinal, "/ask " + ordinal + " " + question);
    assert.match(w.text(), /Unable to confirm/);
    assert.deepEqual(steps, []);
    if (ordinal === 0) assert.equal(w.graphCalls.length, 0);
  }

  async function withheld(id: string, expected: readonly string[], plain = false) {
    steps.length = 0;
    const before = w.sent.length;
    if (plain) await message(sara, id, question);
    else await ask(id);
    assert.deepEqual(steps, expected, id);
    assert.equal(w.sent.length, before + 1, id);
    assert.doesNotMatch(JSON.stringify(w.sent.slice(before)), /14 March|agreement\.pdf|unit\.sharepoint\.com/i, id);
  }

  // The initial roster is followed by checks before generation, verification and
  // delivery. File access can be lost while any of those checks is in flight.
  onModel = () => {};
  for (const [target, expected, plain] of [
    [2, [], false],
    [3, ["generate"], false],
    [4, ["generate", "verify"], false],
    // Plain questions check the roster once more before embedding.
    [3, ["embed"], true],
    [4, ["embed", "generate"], true],
    [5, ["embed", "generate", "verify"], true],
  ] as const) {
    let reads = 0;
    w.state.onRoster = () => {
      if (++reads === target) w.state.readers.delete(omar);
    };
    await withheld((plain ? "plain-roster-" : "during-roster-") + target, expected, plain);
    assert.ok(reads >= target);
    w.state.readers.add(omar);
  }
  w.state.onRoster = undefined;

  // A move changes the approved citation even when both readers still have access.
  // No later model or Teams reply may receive changed or revoked evidence.
  const originalUrl = w.file.webUrl;
  for (const loss of ["file", "roster", "employee", "moved"]) {
    const revoke = () => {
      if (loss === "file") w.state.readers.delete(omar);
      else if (loss === "roster") w.state.members = [sara];
      else if (loss === "moved") w.file.webUrl = `https://${host}/archive/agreement.pdf`;
      else w.state.enabled.delete(omar);
    };
    for (const [at, expected] of [
      ["start", []],
      ["generate", ["generate"]],
      ["verify", ["generate", "verify"]],
    ] as const) {
      if (at === "start") revoke();
      onModel = step => {
        if (at === step) revoke();
      };
      await withheld(loss + "-" + at, expected);
      w.state.readers.add(omar);
      w.state.members = [sara, omar];
      w.state.enabled.add(omar);
      w.file.webUrl = originalUrl;
    }
  }
});

test("a returning teammate can read a shared PDF after the other reader's 12-minute grant expires", async t => {
  const w = await world({ revision: "pilot", groups });
  w.state.readers.add(omar);
  w.state.lifetime = 12 * 60;
  await signed(w);
  w.state.cached = true;
  await w.ask(sara, "invite", "/share ops");
  await w.post({ ...w.envelope(sara, "approve"), type: "message", value: button(w, "confirm") });
  const grant = () => w.app().deployment.host.sharePoint.grant({ tenant, actor: omar, drive });
  w.state.lookupSenders.length = 0;
  assert.equal(await grant(), null);
  assert.deepEqual(w.state.lookupSenders, []);
  const message = (actor: string, id: string, text: string) => w.post({
    ...w.envelope(actor, id), type: "message",
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
    text: "<at>Diraya</at> " + text,
    entities: [{ type: "mention", text: "<at>Diraya</at>", mentioned: { id: "28:" + appId } }],
  });
  await message(sara, "first", "/work");
  assert.match(w.text(), /In progress/);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(8 * 60_000);
  w.state.lifetime = 3600;
  await w.ask(omar, "propose", "/contribute ops " + question);
  await w.post({ ...w.envelope(omar, "publish"), type: "message", value: button(w, "publish") });
  await message(omar, "read", "/work");
  assert.match(w.text(), /Shared sources · 1/);
  assert.doesNotMatch(w.text(), /14 March/);

  // Only the owner has gone idle. The active user still has a signed grant.
  t.mock.timers.tick(4 * 60_000 + 1);
  w.state.lifetime = 12 * 60;
  w.state.lookupSenders.length = 0;
  const before = w.modelInput.length;
  await message(omar, "follow", "/ask 1 " + question);
  assert.match(w.text(), /14 March/);
  assert.equal(w.modelInput.length, before + 1);
  assert.deepEqual(w.state.lookupSenders, ["29:" + sara]);
  assert.ok(!w.graphCalls.some(c => c.bearer === "service"));
  await message(omar, "refresh", "/work");
  assert.match(w.text(), /Shared sources · 1/);
  assert.doesNotMatch(w.text(), /14 March/);

  w.state.statement = "تحدد اتفاقية المورد تاريخ التسليم في 14 مارس.";
  await message(omar, "arabic", "/ask ١ ما تاريخ التسليم؟");
  assert.match(w.text(), /14 مارس/);
  w.state.statement = fact;
  assert.match(w.state.lastQuestion, /ما تاريخ التسليم/);

  // An absent grant must never let the other employee read on the owner's behalf.
  t.mock.timers.tick(12 * 60_000 + 1);
  w.state.cached = false;
  const calls = w.modelInput.length;
  w.state.lookupSenders.length = 0;
  await message(omar, "absent", "/ask 1 " + question);
  assert.match(w.text(), /Unable to confirm/);
  assert.doesNotMatch(w.text(), /14 March/);
  assert.deepEqual(w.state.lookupSenders, ["29:" + sara]);
  w.state.cached = true;
  w.state.graphActor = omar;
  await message(omar, "wrong-reader", "/ask 1 " + question);
  assert.match(w.text(), /Unable to confirm/);
  assert.doesNotMatch(w.text(), /14 March/);
  assert.equal(w.modelInput.length, calls);
  w.state.graphActor = "";
  w.state.readers.delete(sara);
  await message(omar, "lost-file", "/ask 1 " + question);
  assert.doesNotMatch(w.text(), /14 March/);
  assert.equal(w.modelInput.length, calls);
  assert.ok(!w.graphCalls.some(c => c.bearer === "service"));
});

test("same-name group choices stay distinct and revocation never silently picks a destination", async () => {
  const w = await world({ revision: "pilot", autoGroups: true });
  await signed(w);
  const other = "19:second@thread.v2";
  const root = "/v1.0/chats/" + encodeURIComponent(other);
  let revoked = false;
  w.state.destination = path => {
    if (path === root) return revoked ? new Response(null, { status: 403 }) :
      Response.json({ id: other, chatType: "group", tenantId: tenant, topic: "Delivery planning" });
    if (path === root + "/members") return Response.json({ value: w.state.members.map(userId => ({
      "@odata.type": "#microsoft.graph.aadUserConversationMember", userId, tenantId: tenant,
      displayName: userId === sara ? "Sara" : "Omar",
    })) });
  };
  async function discover(conversation: string, command: string) {
    const mention = "<at>Diraya</at>";
    await w.post({
      ...w.envelope(sara, conversation + command), type: "message", text: mention + " " + command,
      conversation: { id: conversation, conversationType: "groupChat", tenantId: tenant },
      entities: [{ type: "mention", text: mention, mentioned: { id: "28:" + appId } }],
    });
    const key = /(#[a-f0-9]{8})/.exec(w.text())?.[1];
    assert.ok(key);
    assert.doesNotMatch(w.text(), /supplier agreement|14 March/i);
    return key;
  }
  const a = await discover(room, "/work");
  const b = await discover(other, "/share");
  assert.notEqual(a, b);
  await w.ask(sara, "choose", "/share");
  for (const label of ["Choose a chat", "Delivery planning", "Sara", "Omar", a, b]) assert.ok(w.text().includes(label));
  assert.doesNotMatch(w.text(), /Share assignment/);
  revoked = true;
  await w.ask(sara, "choose-again", "/share");
  assert.ok(w.text().includes(a) && !w.text().includes(b));
  assert.match(w.text(), /Choose a chat/);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_invitations")).rows.length, 0);
  const choice = button(w, "open-share");
  assert.deepEqual(choice, {action: "open-share", choice: a});
  await w.post({ ...w.envelope(sara, "choose-explicit"), type: "message", value: choice });
  assert.ok(w.text().includes(a) && !w.text().includes(b));
  assert.match(w.text(), /Share assignment/);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 0);
});

test("integration with Teams group SSO, preview, second employee, updates, shared run and changed roster", async () => {
  const w = await world({
    revision: "pilot",
    groups,
    people: [
      { id: sara, label: "Sara" },
      { id: omar, label: "Omar" },
    ],
  });
  w.state.readers.add(omar);
  const chat = (id: string, actor = sara) => ({
    ...w.envelope(actor, id),
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
    type: "message",
  });
  await signed(w);
  await w.ask(sara, "share", "/share ops");
  assert.match(w.text(), /Review before sharing/);
  const confirm = button(w, "confirm");
  assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 0);
  await w.post({ ...w.envelope(sara, "accept"), type: "message", value: confirm });
  assert.match(w.text(), /Shared/);
  const mention = "<at>Diraya</at>";
  await w.post({
    ...chat("open-board", omar),
    text: mention + " /work",
    entities: [{ type: "mention", text: mention, mentioned: { id: "28:" + appId } }],
  });
  const token = w.card().id;
  assert.equal(await w.answerCard(omar, token), 412);
  assert.equal(
    await w.post({
      ...chat("exchange", omar),
      type: "invoke",
      name: "signin/tokenExchange",
      value: { id: token, connectionName: "Diraya", token: await sign(employeeClaims(omar)) },
    }),
    200,
  );
  await w.settle(6);
  assert.match(w.text(), /In progress/);
  assert.match(w.text(), /Lead · Sara/);
  await w.post({ ...chat("choose-action", omar), text: "update work" });
  assert.match(w.text(), /Add work/);
  assert.doesNotMatch(w.text(), /Refresh|Recent changes/);
  const {
    rows: [current],
  } = await w.db.query<{ id: string; version: string; revision: string }>(
    "SELECT assignment AS id,version::text,revision::text FROM assignment_groups",
  );
  assert.ok(current);
  const add = { ...chat("edit", omar), value: { action: "add", ...current, task: "Confirm dates" } };
  await w.post(add);
  assert.match(w.text(), /Confirm dates/);
  assert.ok("text" in w.sent.at(-1)!.reply);
  const posts = w.sent.length;
  await w.post(add);
  assert.equal(w.sent.length, posts);
  await w.post({ ...chat("chat-progress", omar), text: "where are we?" });
  assert.equal(w.sent.length, posts + 1);
  assert.match(w.text(), /0 of 1/);
  assert.match(w.text(), /Confirm dates/);
  await w.post({ ...chat("chat-progress-ar", omar), text: "وين وصلنا؟" });
  assert.match(w.text(), /0 من 1/);
  assert.deepEqual(w.replacements, []);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_work")).rows.length, 1);
  await w.post({ ...chat("run"), text: "/run" });
  assert.ok("text" in w.sent.at(-1)!.reply);
  assert.match(w.text(), /14 March/);
  const { rows: [task] } = await w.db.query<{ id: string }>("SELECT id FROM assignment_work");
  assert.ok(task);
  for (const operation of ["blocked", "done"]) {
    const { rows: [ref] } = await w.db.query<{ id: string; revision: string; version: string }>(
      "SELECT assignment AS id, version::text, revision::text FROM assignment_groups WHERE assignment=$1", [current.id]);
    assert.ok(ref);
    await w.post({ ...chat("progress-" + operation, omar), value: {
      ...ref, action: "progress", operation, item: task.id, detail: operation === "blocked" ? "Awaiting confirmation" : "Checked",
    } });
    assert.ok("text" in w.sent.at(-1)!.reply);
    assert.match(w.text(), operation === "blocked" ? /1 blocked/ : /1 of 1/);
  }
  const countAfterUpdate = w.sent.length;
  await w.post({ ...chat("check-again", omar), text: "hey raya, can you show me where we are at?" });
  assert.equal(w.sent.length, countAfterUpdate + 1);
  assert.match(w.text(), /1 of 1/);
  assert.doesNotMatch(w.text(), /AdaptiveCard|14 March|Awaiting confirmation/);
  await w.post({ ...chat("legacy-refresh", omar), value: { action: "refresh", id: current.id } });
  assert.equal(w.sent.length, countAfterUpdate + 2);
  assert.ok("text" in w.sent.at(-1)!.reply);
  assert.match(w.text(), /1 of 1/);
  assert.deepEqual(w.replacements, []);
  await w.post({ ...chat("forged"), value: { action: "approveSend", operation: "unknown" } });
  assert.doesNotMatch(w.text(), /14 March|Confirm dates/);
  const before = w.modelInput.length;
  w.state.enabled.delete(sara);
  await w.ask(omar, "disabled-reader", "/contribute ops " + question);
  assert.match(w.text(), /Unable to confirm/);
  assert.equal(w.modelInput.length, before);
  w.state.enabled.add(sara);
  await w.ask(omar, "propose", "/contribute ops " + question);
  const publish = button(w, "publish");
  const count = w.modelInput.length;
  w.state.members.push("new-user");
  await w.post({ ...w.envelope(omar, "publish"), type: "message", value: publish });
  assert.match(w.text(), /Unable to confirm/);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_findings WHERE shared_at IS NOT NULL")).rows.length, 0);
  await w.post({ ...chat("revoked"), text: "/run" });
  assert.match(w.text(), /Unable to confirm/);
  assert.equal(w.modelInput.length, count);
  assert.equal((await w.db.query("SELECT 1 FROM assignments")).rows.length, 1);
});

test("a Teams handoff keeps one assignment without lending the new lead the owner's SharePoint access", async () => {
  const w = await world({
    revision: "pilot",
    groups,
    people: [{ id: sara, label: "Sara" }, { id: omar, label: "Omar" }],
  });
  const chat = (actor: string, id: string) => ({
    ...w.envelope(actor, id),
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
  });
  const message = (actor: string, id: string, text: string) =>
    w.post({ ...chat(actor, id), type: "message", text: "<at>Diraya</at> " + text,
      entities: [{ type: "mention", text: "<at>Diraya</at>", mentioned: { id: "28:" + appId } }] });

  await signed(w);
  assert.match(w.text(), /14 March/);
  const privateEvidence = /14 March|Supplier agreement\.pdf|unit\.sharepoint\.com/i;
  await w.ask(sara, "share", "/share ops");
  assert.doesNotMatch(w.text(), privateEvidence);
  await w.post({ ...w.envelope(sara, "confirm"), type: "message", value: button(w, "confirm") });
  const firstShared = w.sent.length;
  await message(omar, "board", "/work");
  const token = w.card().id;
  assert.equal(await w.post({
    ...chat(omar, "exchange"), type: "invoke", name: "signin/tokenExchange",
    value: { id: token, connectionName: "Diraya", token: await sign(employeeClaims(omar)) },
  }), 200);
  await w.settle(firstShared + 2);
  assert.match(w.text(), /Lead · Sara/);
  const { rows: [before] } = await w.db.query<{ id: string }>(
    "SELECT assignment AS id FROM assignment_groups WHERE tenant=$1 AND destination=$2", [tenant, room]);
  assert.ok(before);
  assert.ok(before.id);

  const queries = w.modelInput.length;
  await message(sara, "handoff", "/handoff " + omar);
  assert.match(w.text(), /Lead · Omar/);
  assert.match(w.text(), /Handed off/);
  assert.ok("text" in w.sent.at(-1)!.reply);
  assert.deepEqual(w.replacements, []);
  const deliveries = w.sent.length;
  assert.equal(await message(sara, "handoff", "/handoff " + omar), 200);
  assert.equal(w.sent.length, deliveries);
  // A handoff can commit before Teams explicitly refuses the chat reply.
  await w.db.query(
    "UPDATE teams_deliveries SET state='failed',message_id=NULL WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND activity='handoff' AND kind='reply'",
    [tenant, sara, room],
  );
  assert.equal(await message(sara, "handoff", "/handoff " + omar), 200);
  assert.equal(w.sent.length, deliveries + 1);
  assert.match(w.text(), /Lead · Omar/);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_group_events WHERE action='handoff'")).rows.length, 1);
  await message(omar, "question", question);
  assert.equal(w.sent.at(-1)?.activity, "question");
  assert.match(w.text(), /enough evidence/i);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(firstShared)), privateEvidence);
  assert.equal(w.modelInput.length, queries);

  // The same shared question can be answered only while both readers have access.
  w.state.readers.add(omar);
  await message(omar, "allowed", question);
  assert.match(w.text(), /14 March/);
  const generated = w.modelInput.length;
  assert.ok(generated > queries);
  w.state.readers.delete(omar);
  await message(sara, "revoked", question);
  assert.equal(w.sent.at(-1)?.activity, "revoked");
  assert.match(w.text(), /enough evidence/i);
  assert.doesNotMatch(w.text(), privateEvidence);
  assert.equal(w.modelInput.length, generated);
  const { rows } = await w.db.query(
    "SELECT a.id, a.owner_id, g.lead FROM assignments a JOIN assignment_groups g " +
    "ON a.tenant=g.tenant AND a.id=g.assignment WHERE a.tenant=$1", [tenant],
  );
  assert.deepEqual(rows, [{ id: before.id, owner_id: sara, lead: omar }]);

  // A later share retires the old audience. Its delayed retry must never
  // switch to a different assignment that now occupies the original chat.
  await w.db.query("UPDATE assignment_groups SET destination='other' WHERE assignment=$1", [before.id]);
  await w.db.query("UPDATE assignment_group_events SET summary_action=NULL WHERE assignment=$1", [before.id]);
  await w.ask(sara, "new-goal", "Check the expected delivery date.");
  await w.ask(sara, "new-share", "/share ops");
  await w.post({ ...w.envelope(sara, "new-confirm"), type: "message", value: button(w, "confirm") });
  const count = w.sent.length;
  assert.equal(await message(sara, "handoff", "/handoff " + omar), 200);
  assert.equal(w.sent.length, count);
  const latest = await w.db.query("SELECT lead FROM assignment_groups WHERE destination=$1", [room]);
  assert.deepEqual(latest.rows, [{ lead: sara }]);
});

async function optIn(w: World, choices: Partial<Record<PersonalSource, "true" | "false">>) {
  await signed(w, "privacy settings");
  assert.equal(await w.post({ ...w.envelope(sara, "choose"), type: "message",
    value: { ...button(w, "save-personal"), ...choices } }), 200);
}

test("integration with independently selected Outlook and Teams resources and live delegated readback", async () => {
  const w = await world({ revision: "pilot", outlook: true, chats: [{ id: room, label: "Ops" }] });
  await select(w, "outlook", ["me"]);
  await select(w, "teams", [room]);
  await optIn(w, { outlook: "true", teams: "true" });
  w.state.tool = "outlook";
  await w.ask(sara, "mail", "Check Delivery in my Outlook mail.");
  assert.match(w.text(), /outlook.office.com/);
  w.state.tool = "teams";
  await w.ask(sara, "chat", "Check Delivery in my Teams messages.");
  assert.match(w.text(), /teams.microsoft.com/);
  assert.ok(w.graphCalls.some((c) => c.path.endsWith("/messages/mail")));
  assert.ok(!w.graphCalls.some(c => c.path.endsWith("/search/query")));
  assert.ok(w.graphCalls.some((c) => c.path.endsWith("/messages/chat")));
  assert.ok(w.graphCalls.every((c) => c.bearer === (c.path.includes("/drives/") ? "graph-" : "personal-") + sara &&
    !c.path.includes("outside")));
  await select(w, "teams", []);
  w.graphCalls.length = 0;
  await w.ask(sara, "after", "Check Delivery in my Teams messages.");
  assert.ok(w.graphCalls.every((c) => !c.path.includes("/search/query") && !c.path.includes("/chats/")));
  assert.doesNotMatch(w.text(), /teams.microsoft.com/);
});

test("self-service watches require personal consent and disconnect stops an already cached grant", async () => {
  let connected = false;
  const w = await world({
    revision: "setup-1",
    background: { actors: [sara], until: new Date(Date.now()+3600000).toISOString() },
  }, false, defaults, role => role === "application" ? {
    role, connected: async actor => actor === sara && connected,
    link: async actor => actor === sara ? "https://example.test/setup/watch?ticket=test" : undefined,
    async disconnect(actor) { assert.equal(actor, sara); connected = false; return true; },
  } : {
    role, grant: async actor => connected && actor === sara ? {
      id: "approval", token: "separate-worker-consent", current: async () => connected, rotate: async () => true,
    } : undefined,
  });
  await signed(w);
  const watch = button(w, "watch");
  await w.post({ ...w.envelope(sara, "without"), type: "message", value: watch });
  assert.match(w.text(), /Action.OpenUrl/);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_watches")).rows.length, 0);
  connected = true;
  await w.post({ ...w.envelope(sara, "with"), type: "message", value: watch });
  assert.match(w.text(), /Watching this assignment/);
  const { deployment } = await w.start("worker");
  const grant = () => deployment.host.sharePoint.grant({ tenant, actor: sara, drive });
  assert.equal((await grant())?.token, "delegated-worker");
  await w.ask(sara, "disconnect", "/disconnect-watch");
  assert.match(w.text(), /removed your offline access/);
  assert.equal(await grant(), null);
  assert.equal(w.exchanges.filter((x) => x.get("grant_type") === "refresh_token").length, 1);
});

test("integration with a restarted worker, stale lease, separate delegated identity and stop", async () => {
  const w = await world({
    revision: "pilot",
    background: { actors: [sara], until: new Date(Date.now() + 3600000).toISOString() },
  });
  await signed(w);
  const watch = button(w, "watch");
  await w.post({ ...w.envelope(sara, "watch"), type: "message", value: watch });
  assert.match(w.text(), /Watching this assignment/);
  const stop = button(w, "unwatch");
  const before = w.modelInput.length;
  await w.app().stop();
  await w.db.query(
    "UPDATE assignment_watches SET attempt=gen_random_uuid(),available_at=now()-interval '1 minute'",
  );
  w.file.eTag = "v2";
  const { service } = await w.start("worker");
  const controller = new AbortController();
  const events: string[] = [];
  await service.runWorkers(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), (event) => {
    if (event.kind === "assignment") {
      events.push(event.status);
      controller.abort();
    }
  });
  assert.deepEqual(events, ["refreshed"]);
  assert.ok(w.modelInput.length > before);
  assert.ok(w.graphCalls.some((c) => c.bearer === "delegated-worker"));
  assert.equal(w.exchanges.filter((x) => x.get("grant_type") === "refresh_token").length, 1);
  assert.deepEqual((await w.db.query("SELECT attempt FROM assignment_watches")).rows, [{ attempt: null }]);
  await w.restart();
  await w.ask(sara, "recover", "/resume");
  await w.answerCard(sara, w.card().id);
  await w.settle(5);
  assert.match(w.text(), /14 March/);
  await w.post({ ...w.envelope(sara, "stop"), type: "message", value: stop });
  assert.equal((await w.db.query("SELECT 1 FROM assignment_watches")).rows.length, 0);
  assert.equal((await w.db.query("SELECT 1 FROM assignments")).rows.length, 1);
});

test("integration with an approved Outlook draft route, exact recipients and one write after replay", async () => {
  const w = await world({
    revision: "pilot",
    outlook: true,
    actions: [
      {
        key: "review",
        actors: [sara],
        minutes: 10,
        mail: { action: "outlook_draft", to: ["buyer@example.com"] },
      },
    ],
  });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  await w.ask(sara, "draft", "/do review Check the supplier agreement and draft a delivery update.");
  const approval = button(w, "approveDraft");
  assert.match(w.text(), /buyer@example.com/);
  assert.equal(w.state.drafts.length, 0);
  const submit = { ...w.envelope(sara, "approve"), type: "message", value: approval };
  await w.post({ ...submit, id: "changed", value: { ...approval, to: ["forged@example.com"] } });
  assert.equal(w.state.drafts.length, 0);
  await w.post(submit);
  assert.match(w.text(), /Draft verified in Outlook/);
  await w.post(submit);
  assert.equal(w.state.drafts.length, 1);
  assert.match(JSON.stringify(w.state.drafts), /buyer@example.com/);
  assert.ok(w.graphCalls.every((c) => !c.path.endsWith("sendMail")));
  await w.ask(sara, "unapproved", "/do other a different destination");
  assert.match(w.text(), /Choose an approved action/);
});

test("integration with a private Outlook excerpt, an approved group, withdrawal and loss of consent", async () => {
  const w = await world({ revision: "pilot", outlook: true, shareMail: true, groups });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  await w.ask(sara, "start");
  await w.ask(sara, "preview", "/share ops");
  const submit = (id: string, action: string) =>
    w.post({ ...w.envelope(sara, id), type: "message", value: button(w, action) });
  await submit("confirm", "confirm");
  const request = (id: string, text = "show shared sources") =>
    w.post({
      ...w.envelope(sara, id),
      type: "message",
      conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
      text,
    });
  await w.ask(sara, "contribute", "/mail ops Delivery | 14 March");
  const approval = button(w, "publish");
  assert.match(w.text(), /14 March/);
  assert.doesNotMatch(w.text(), /outlook.office.com|Review|Delivery\. The supplier/);
  await request("not-yet");
  assert.doesNotMatch(w.text(), /14 March/);
  await w.post({ ...w.envelope(sara, "publish"), type: "message", value: approval });
  await request("shared");
  assert.match(w.text(), /14 March/);
  assert.doesNotMatch(w.text(), /outlook.office.com|Review|Delivery\. The supplier/);
  await request("withdraw", "/withdraw 1");
  assert.doesNotMatch(w.text(), /14 March/);
  await w.ask(sara, "again", "/mail ops Delivery | 14 March");
  await submit("again-confirm", "publish");
  await select(w, "outlook", []);
  await request("removed");
  assert.match(w.text(), /No shared sources/);
  assert.doesNotMatch(w.text(), /14 March/);
  assert.deepEqual(w.replacements, []);
});

test("integration with a mismatched offline identity never uses the service account to read for a user", async () => {
  const w = await world({
    revision: "pilot",
    background: { actors: [sara], until: new Date(Date.now() + 3600000).toISOString() },
  });
  const { deployment } = await w.start("worker");
  w.state.workerId = omar;
  const { grant } = deployment.host.sharePoint;
  await assert.rejects(grant({ tenant, drive, actor: sara }), /identity mismatch/);
  assert.equal(await grant({ tenant, drive, actor: omar }), null);
  assert.equal(w.exchanges.length, 1);
  assert.equal(w.exchanges[0]!.get("grant_type"), "refresh_token");
  assert.equal(deployment.host.brain.microsoftMessages, undefined);
  assert.equal(deployment.host.teams.execution, undefined);
  assert.equal(deployment.receive, undefined);
});

test("production policy rejects unregistered actors, ambiguous routes and missing background consent", async () => {
  const { teamsPolicy, scopes } = await import("../src/permissions.ts");
  const employees = new Set([sara, omar]);
  const a = {
    key: "ask",
    minutes: 10,
    actors: [sara],
    mail: { action: "outlook_send", to: ["buyer@example.com"] },
  };
  const input = { revision: "trial", outlook: true, groups, actions: [a] };
  const parse = (change: object) => teamsPolicy(JSON.stringify({ ...input, ...change }), profile, employees);
  const config = parse({});
  assert.ok(scopes(config, sara).includes("Mail.Send"));
  assert.ok(!scopes(config, omar).includes("Mail.Send"));
  assert.ok(!scopes(config, sara).includes("Chat.Read"));
  for (const change of [
    { actions: [a, a] },
    { actions: [{ ...a, actors: ["unregistered"] }] },
    { outlook: false },
    { actions: [{ ...a, mail: { ...a.mail, cc: ["BUYER@example.com"] } }] },
    { groups: [...groups, ...groups] },
    { groups: [{ ...groups[0], backup: "unknown" }] },
    { unknown: true },
  ])
    assert.throws(() => parse(change), /DIRAYA_TEAMS_POLICY/);
  assert.throws(
    () => teamsPolicy(undefined, { ...profile, workers: { assignmentsMs: 1000 } }, employees),
    /background/,
  );
});

test("a slow private answer posts one safe status after sign-in, then the cited answer", async () => {
  const w = await world(undefined, true);
  let release!: () => void;
  w.state.hold = new Promise<void>(resolve => { release = resolve; });
  await w.ask(sara, "slow");
  const token = w.card().id;
  assert.equal(w.sent.length, 1);
  try {
    assert.equal(await w.answerCard(sara, token), 200);
    await w.settle(2);
    assert.deepEqual(w.sent[1]?.reply, {
      textFormat: "plain", text: "I’m checking what you can access. I’ll post the answer here.",
    });
    assert.equal(w.sent[1]?.activity, "slow");
    await w.ask(sara, "slow");
  } finally { release(); }
  await w.app().stop();
  assert.equal(w.sent.length, 3);
  assert.match(w.text(), /14 March/);
  assert.match(w.text(), /#page=1/);
});

test("integration with early connector acknowledgement drains the active assignment on shutdown", async () => {
  const w = await world(undefined, true);
  await signed(w);
  let release!: () => void;
  w.state.hold = new Promise<void>((resolve) => { release = resolve; });
  const next = w.ask(sara, "long");
  const timer = setTimeout(() => release(), 8000);
  try {
    assert.equal(await next, 200);
    assert.equal(w.sent.length, 2);
    const drain = w.app().stop();
    assert.equal(w.closed(), 0);
    release();
    await drain;
    assert.equal(w.closed(), 1);
    assert.equal(w.sent.length, 3);
    assert.match(w.text(), /14 March/);
  } finally {
    clearTimeout(timer);
    release();
  }
});

test("integration with two private approvals, Word readback and a lost send response", async () => {
  const w = await world({
    revision: "pilot",
    outlook: true,
    actions: [
      {
        key: "deliver",
        actors: [sara],
        minutes: 10,
        documents: [{ drive, folder: "reports", name: "Review.docx", title: "Delivery report" }],
        mail: { action: "outlook_send", to: ["buyer@example.com"], cc: ["reviewer@example.com"] },
      },
    ],
  });
  await select(w, "outlook", ["me"]);
  const uploads: Uint8Array[] = [];
  const sent: object[] = [];
  const url = "https://" + host + "/Review.docx";
  const folder = "/v1.0/drives/" + drive + "/items/reports:/Review.docx";
  const sentItems = "/v1.0/me/mailFolders/sentitems/messages";
  w.state.destination = (path, init) => {
    if (path === folder)
      return uploads.length
        ? Response.json({
            id: "word",
            name: "Review.docx",
            parentReference: { id: "reports", driveId: drive },
            file: {},
            eTag: "v1",
            webUrl: url,
            size: uploads[0]!.length,
          })
        : new Response(null, { status: 404 });
    if (path === folder + ":/createUploadSession")
      return Response.json({
        uploadUrl: "https://" + host + "/upload",
        expirationDateTime: new Date(Date.now() + 600000).toISOString(),
      });
    if (path === "/upload") {
      assert.equal(init?.method, "PUT");
      assert.equal(new Headers(init.headers).has("authorization"), false);
      uploads.push(init.body as Uint8Array);
      return new Response(null, { status: 201 });
    }
    if (path.endsWith("/word/content")) return new Response(Uint8Array.from(uploads[0]!));
    if (path === "/v1.0/me/sendMail") {
      const { message } = JSON.parse(String(init?.body));
      const sender = { emailAddress: { address: "sara@example.com" } };
      sent.push({
        ...message,
        id: "sent",
        changeKey: "v1",
        isDraft: false,
        from: sender,
        sender,
        sentDateTime: new Date().toISOString(),
        replyTo: [],
        hasAttachments: false,
        bccRecipients: [],
      });
      throw new Error("Simulated connection loss after Microsoft accepted the message");
    }
    if (path === sentItems) return Response.json({ value: sent });
    if (path === sentItems + "/sent") return Response.json(sent[0]);
    if (path === "/v1.0/me/messages/sent/attachments") return Response.json({ value: [] });
  };
  await optIn(w, { outlook: "true" });
  await w.ask(sara, "deliver", "/do deliver Write a report on the delivery date and email the link.");
  const approve = (id: string, value: object) => w.post({ ...w.envelope(sara, id), type: "message", value });
  const document = button(w, "approveDocument");
  assert.equal(uploads.length, 0);
  await approve("document", document);
  assert.equal(uploads.length, 1);
  const mail = button(w, "approveSend");
  assert.ok(w.text().includes(url));
  assert.equal(sent.length, 0);
  await approve("mail", mail);
  if (!w.text().includes("Outlook confirmed")) await w.ask(sara, "recheck", "/resume");
  assert.match(w.text(), /Outlook confirmed/);
  await approve("repeated", mail);
  assert.equal(uploads.length, 1);
  assert.equal(sent.length, 1);
  assert.ok(JSON.stringify(sent).includes(url));
  assert.ok(w.graphCalls.some((c) => c.path.endsWith("/word/content")));
  assert.ok(w.graphCalls.some((c) => c.path.endsWith("/sentitems/messages/sent")));
});

test("multi-tenant Teams keeps identical actors, chats, files and message IDs separate through delivery", async () => {
  const other = "55555555-5555-4555-8555-555555555555";
  const left = await world();
  const right = await world(undefined, false, {tenant: other, fact: fact.replace("14 March", "29 August")});
  const router = routeApplications(new Map([[tenant, left.app().api], [other, right.app().api]]));
  left.route(router);
  right.route(router);
  const input = {...left.envelope(sara,"same"), type:"message", text:question};
  assert.equal(await left.post({...input, channelData:{tenant:{id:other}}}),401);
  assert.equal(await left.post({...input, conversation:{...input.conversation,tenantId:omar}, channelData:{}}),401);
  assert.equal(await left.post(input, "invalid"),401);
  assert.equal(await left.post({...input,text:"x".repeat(256*1024)}),401);
  assert.equal(left.sent.length + right.sent.length,0);
  assert.deepEqual(await Promise.all([left.ask(sara,"same"),right.ask(sara,"same")]),[200,200]);
  assert.notEqual(left.card().id, right.card().id);
  assert.deepEqual(await Promise.all([
    left.answerCard(sara,left.card().id),
    right.answerCard(sara,right.card().id)
  ]), [200,200]);
  await Promise.all([left.settle(2),right.settle(2)]);
  assert.match(left.text(),/14 March/);
  assert.match(right.text(),/29 August/);
  assert.doesNotMatch(JSON.stringify([left.modelInput,left.sent]),/29 August/);
  assert.doesNotMatch(JSON.stringify([right.modelInput,right.sent]),/14 March/);
  assert.equal(await left.ask(sara,"same"),200);
  assert.equal(left.sent.length,2);
  assert.equal(right.sent.length,2);
  const reduced = routeApplications(new Map([[tenant,left.app().api]]));
  right.route(reduced);
  assert.equal(await right.ask(sara,"removed"),401);
  assert.equal(left.sent.length,2);
});

test("a lost exchange or verification response preserves the first question for its sender", async () => {
  const w = await world(undefined, true);
  w.state.loseReceipt = true;
  await w.ask(sara, "original");
  w.state.loseReceipt = false;
  w.state.rejection = true;
  assert.equal(await w.answerCard(sara, w.card().id), 412);
  const verify = (actor: string) => w.post({
    ...w.envelope(actor, "verify"), type: "invoke", name: "signin/verifyState", value: {state: "verified"},
  });
  assert.equal(await verify(omar), 404);
  w.state.lookupDown = true;
  assert.equal(await verify(sara), 503);
  assert.deepEqual((await w.db.query("SELECT state, event IS NOT NULL AS saved FROM teams_sign_ins")).rows,
    [{state: "waiting", saved: true}]);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
  w.state.lookupDown = false;
  w.state.graphDown = true;
  assert.equal(await verify(sara), 503);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
  w.state.graphDown = false;
  assert.equal(await verify(sara), 200);
  await w.settle(2);
  assert.equal(w.sent.at(-1)?.activity, "original");
  assert.match(w.text(), /14 March/);
  assert.equal(await verify(sara), 404);
  assert.doesNotMatch(JSON.stringify(w.sent), /PRIVATE/);
});

test("an unconfirmed exchange can recover only a matching Microsoft grant", async () => {
  const w = await world();
  await w.ask(sara, "first");
  w.state.rejection = w.state.cached = true;
  w.state.graphActor = omar;
  assert.equal(await w.answerCard(sara, w.card().id), 412);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
  assert.deepEqual((await w.db.query("SELECT state FROM teams_sign_ins")).rows, [{state: "failed"}]);
  w.state.cached = false;
  w.state.graphActor = sara;
  await w.ask(sara, "second");
  w.state.cached = true;
  assert.equal(await w.answerCard(sara, w.card().id), 200);
  await w.settle(4);
  assert.equal(w.sent.at(-1)?.activity, "second");
  assert.match(w.text(), /14 March/);
  assert.ok(w.graphCalls.every(c => c.bearer === "graph-" + sara));
});

test("a verification racing a failed exchange resumes the original question once", async () => {
  const w = await world();
  let release = () => {};
  w.state.exchangeHold = new Promise(resolve => (release = resolve));
  w.state.needsClick = true;
  await w.ask(sara, "original");
  const exchanging = w.answerCard(sara, w.card().id);
  for (let i = 0; i < 200 && !w.state.brokerExchanges; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(w.state.brokerExchanges, 1);
  const verify = w.post({...w.envelope(sara, "verify"), type: "invoke", name: "signin/verifyState", value: {state: "verified"}});
  await new Promise(r => setTimeout(r, 25));
  release();
  assert.deepEqual(await Promise.all([exchanging, verify]), [412, 200]);
  await w.settle(2);
  assert.equal(w.sent[1]?.activity, "original");
  assert.match(w.text(), /14 March/);
});

test("private read fences share only a pre-I/O registry check, and recheck revocation before generation", async () => {
  let reads = 0, allowed = true, calls = 0;
  const current = coalesceChecks(async () => { reads++; return allowed; });
  const policy = tenantPolicy("application", current, async () => { calls++; return current(); });
  const scope = { tenant, drive };
  const request = { actor: sara, audience: [sara], assignment: "a", assignmentRevision: "1", purpose: "research" };
  assert.equal(await policy(scope, "read", request), true);
  assert.equal(reads, 1);
  allowed = false;
  assert.equal(await policy(scope, "read", request), false);
  assert.equal(reads, 2);
  assert.equal(await policy(scope, "generate", request), false);
  assert.equal(await policy(scope, "read", { ...request, audience: [sara, omar] }), false);
  assert.equal(await tenantPolicy("worker", current, async () => { calls++; return true; })(scope, "read", request), false);
  assert.equal(calls, 2);
  assert.equal(await tenantPolicy("application", current, async () => true)(scope, "read", request), false);
  allowed = true;
  assert.equal(await tenantPolicy("application", current, async () => false)(scope, "read", request), false);
});

test("new private lookups combine tenant reads and stop on a later revocation", async () => {
  const w = await world({ revision: "pilot", chats: [{ id: room, label: "Ops" }] });
  await select(w, "teams", [room]);
  await optIn(w, { teams: "true" });
  for (const tool of ["teams", "search"] as const) {
    w.state.tool = tool;
    w.state.revisionReads = w.graphCalls.length = 0;
    await w.ask(sara, "new-" + tool, tool === "search" ? question : "Check Delivery in my Teams messages.");
    assert.match(w.text(), /14 March/);
    assert.match(w.text(), tool === "search" ? /unit\.sharepoint\.com/ : /teams\.microsoft\.com/);
    assert.ok(w.state.revisionReads > 0 && w.state.revisionReads <= 250, String(w.state.revisionReads));
    assert.equal(w.graphCalls.length, tool === "search" ? 8 : 7);
  }

  const generate = w.models.generate;
  w.models.generate = async (...args) => {
    w.state.revisionCurrent = false;
    return generate(...args);
  };
  const sent = w.sent.length;
  await w.ask(sara, "revoked", question);
  assert.equal(w.state.revisionCurrent, false);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(sent)), /14 March|sharepoint\.com/);
});

test("private read-only turns avoid repeated directory requests and keep delegated checks", async t => {
  const optional = { revision: "pilot", groups, outlook: true, shareMail: true, chats: [{id: room, label: "Ops"}] };
  for (const [fast, policy] of [[false, undefined], [true, undefined], [true, { revision: "pilot", groups }], [true, optional]] as const) {
    const w = await world(policy, true, defaults, undefined, fast);
    w.state.cached = true;
    await w.ask(sara, "original");
    await w.settle(1);
    assert.match(w.text(), /14 March/);
    const { liveChecks, internalChecks } = w.state;
    t.diagnostic(JSON.stringify({fast, groups: !!policy, optional: policy === optional, liveChecks, internalChecks, delegated: w.graphCalls.length}));
    assert.ok(fast ? liveChecks <= 32 && internalChecks > 0 : liveChecks > 300 && internalChecks === 0);
    assert.ok(liveChecks > w.graphCalls.length);
    assert.equal(w.graphCalls.length, 8);
    assert.ok(w.graphCalls.every(c => c.bearer === "graph-" + sara));
    await w.app().stop();
  }
});

test("Microsoft button preserves the first question through a failed exchange, restart and repeated callbacks", async () => {
  const w = await world();
  w.state.needsClick = true;
  await w.ask(sara, "original");
  const { id } = w.card();
  assert.match(w.text(), /Sign in with Microsoft/);
  assert.doesNotMatch(w.text(), /myapps|supplier/);
  assert.deepEqual(await Promise.all([w.answerCard(sara, id), w.answerCard(sara, id)]), [412, 412]);
  assert.deepEqual(w.state.receipts.at(-1), {id, connectionName: "Diraya", failureDetail: "Unable to exchange token."});
  assert.equal(w.sent.length, 1);
  const failure = { ...w.envelope(sara, "failure"), type: "invoke", name: "signin/failure" };
  assert.equal(await w.post(failure), 200);
  assert.equal(await w.post(failure), 200);
  assert.equal(w.sent.length, 2);
  assert.match(w.text(), /Sign in with Microsoft/);
  assert.doesNotMatch(w.text(), /tokenExchangeResource/);
  await w.ask(sara, "second");
  assert.match(w.text(), /finish the Microsoft sign-in/);
  await w.app().stop();
  await w.restart();
  const verify = { ...w.envelope(sara,"verify"), type: "invoke", name: "signin/verifyState", value: {state:"verified"} };
  assert.equal(await w.post({...verify, value: {state:"wrong"}}), 404);
  assert.equal(await w.post({...verify, from: { ...verify.from, id:"somebody-else" }}), 404);
  assert.equal(await w.post({...verify, conversation: {...verify.conversation, id:"other"}}), 404);
  assert.equal(await w.post({...verify, value: {state: "verified", connectionName: "other"}}), 412);
  assert.equal(w.modelInput.length + w.graphCalls.length, 0);
  assert.equal(await w.post(verify), 200);
  await w.settle(4);
  assert.equal(w.sent.at(-1)?.activity, "original");
  assert.match(w.text(), /14 March/);
  assert.equal(await w.post(verify), 404);
  assert.equal(w.sent.length, 4);
  assert.deepEqual(w.state.codes, ["wrong", "verified"]);
  const result = await w.db.query("SELECT state,event FROM teams_sign_ins");
  assert.deepEqual(result.rows, [{state: "done", event: null}]);
});

test("token notifications are hints only, and existing Microsoft grants avoid a second prompt", async () => {
  const w = await world();
  await w.ask(sara, "first");
  const event = { ...w.envelope(sara, "event"), type: "event", name: "tokens/response",
    value: { connectionName: "Diraya", token: "forged" } };
  assert.equal(await w.post(event), 404);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
  w.state.cached = true;
  assert.equal(await w.post(event), 200);
  await w.settle(2);
  assert.match(w.text(), /14 March/);
  await w.app().stop();
  await w.restart();
  assert.equal(await w.ask(sara, "again"), 200);
  assert.match(w.text(), /14 March/);
  assert.equal(w.sent.length, 3);
  assert.ok(w.graphCalls.every(c => c.bearer === "graph-" + sara));
  assert.equal(w.state.brokerExchanges, 0);
});

test("the bot rejects a different Graph member, guests, expired prompts and a missing connection", async () => {
  const w = await world();
  const verify = { ...w.envelope(sara, "verify"), type: "invoke", name: "signin/verifyState", value: {state:"verified"} };
  await w.ask(sara, "q1");
  w.state.graphActor = omar;
  assert.equal(await w.post(verify), 404);
  w.state.graphActor = "";
  w.state.userType = "Guest";
  await w.ask(sara, "q2");
  assert.equal(await w.answerCard(sara,w.card().id), 412);
  w.state.userType = "Member";
  await w.ask(sara, "expired");
  await w.db.query("UPDATE teams_sign_ins SET expires_at=now()");
  assert.equal(await w.post(verify), 404);
  w.state.brokerDown = true;
  await w.ask(sara, "missing");
  assert.match(w.text(), /confirm your Microsoft account/);
  assert.doesNotMatch(w.text(), /PRIVATE/);
  assert.equal(w.graphCalls.length + w.modelInput.length, 0);
  assert.equal((await w.db.query("SELECT 1 FROM assignments")).rows.length, 0);
});

test("first private greetings introduce Diraya once in either language, even without personal sources", async () => {
  const w = await world(undefined, false, { ...defaults, firstUse: true });
  await w.ask(sara, "first", "hi");
  assert.match(w.text(), /Hi, this is Deraya\./);
  assert.match(w.text(), /Connecting personal sources is optional/);
  assert.match(w.text(), /Connect sources/);
  const open = button(w, "open-personal");
  assert.deepEqual(open, { action: "open-personal" });
  await w.ask(sara, "first", "hi");
  assert.equal(w.sent.length, 1);
  await w.app().stop();
  await w.restart();
  await w.ask(sara, "again", "hello");
  assert.doesNotMatch(w.text(), /open-personal/);
  await w.ask(omar, "omar", "مرحبا");
  assert.match(w.text(), /أنا دراية/);
  assert.match(w.text(), /ربط المصادر/);
  assert.match(w.text(), /"rtl":true/);
  assert.equal(w.graphCalls.length + w.exchanges.length + w.state.interpretations, 0);
  assert.equal((await w.db.query("SELECT 1 FROM assignments")).rows.length, 0);
  await w.post({ ...w.envelope(sara, "open"), type: "message", value: open });
  await w.answerCard(sara, w.card().id);
  await w.settle(5);
  assert.match(w.text(), /No personal sources are available/);
  assert.equal(w.state.connected.size, 0);
});

test("Connect sources opens only current private choices after sign-in and never grants access", async () => {
  const w = await world({ revision: "pilot", groups, outlook: true, gmail: true, gmailDomain: "example.com" },
    false, { ...defaults, firstUse: true });
  await w.ask(sara, "first", "hi");
  const value = button(w, "open-personal");
  assert.doesNotMatch(w.text(), /Gmail|Outlook|prompt|save-personal/);
  await select(w, "outlook", ["me"]);
  const submit = { ...w.envelope(sara, "open"), type: "message", value };
  assert.equal(await w.post(submit, "invalid"), 401);
  assert.equal(w.sent.length, 1);
  await w.post(submit);
  await w.answerCard(sara, w.card().id);
  await w.settle(3);
  assert.match(w.text(), /Outlook email/);
  assert.match(w.text(), /"value":"false"/);
  assert.match(w.text(), /AI may use relevant excerpts.*approval.*Disconnect anytime/);
  assert.doesNotMatch(w.text(), /Gmail/);
  const stale = button(w, "save-personal");
  await w.post({ ...submit, id: "other", conversation: { id: room, conversationType: "groupChat", tenantId: tenant } });
  assert.match(w.text(), /private chat/);
  assert.doesNotMatch(w.text(), /Outlook|Gmail|prompt|save-personal/);
  await select(w, "gmail", ["me"]);
  await w.post({ ...submit, id: "again" });
  assert.match(w.text(), /Gmail/);
  assert.notDeepEqual(button(w, "save-personal"), stale);
  await w.post({ ...submit, id: "stale", value: { ...stale, outlook: "true" } });
  assert.deepEqual(await personalChoices(w.db, tenant, sara), { revision: "0", enabled: [] });
  assert.equal(w.state.connected.size, 0);
  assert.equal(w.graphCalls.length + w.state.interpretations, 0);
});

test("the first private question still gets a company answer and an invitation only once", async () => {
  const w = await world({ revision: "pilot", outlook: true }, false, { ...defaults, firstUse: true });
  await select(w, "outlook", ["me"]);
  await w.ask(sara, "first");
  assert.match(w.text(0), /Hi, this is Deraya\./);
  assert.match(w.text(0), /Connect sources/);
  assert.doesNotMatch(w.text(0), /Input.Toggle|save-personal|Outlook/);
  await w.answerCard(sara, w.card().id);
  await w.settle(3);
  assert.match(w.text(2), /14 March/);
  assert.deepEqual(await personalChoices(w.db, tenant, sara), { revision: "0", enabled: [] });
  assert.equal(w.graphCalls.some(c => c.path.includes("/messages")), false);
  assert.equal((await w.db.query("SELECT 1 FROM teams_personal_choices WHERE prompt IS NOT NULL")).rows.length, 0);
  await w.ask(sara, "next");
  assert.equal(w.sent.length, 4);
  assert.match(w.text(), /14 March/);
  await w.ask(sara, "review", "إعدادات الخصوصية");
  assert.match(w.text(), /مصادرك الشخصية/);
  assert.match(w.text(), /"rtl":true/);
  const reject = button(w, "disable-personal");
  await w.post({ ...w.envelope(sara, "decline"), type: "message", value: { ...reject, outlook: "true" } });
  const declined = await personalChoices(w.db, tenant, sara);
  assert.notEqual(declined.revision, "0");
  assert.deepEqual(declined.enabled, []);
  assert.deepEqual(w.state.connected.get(sara), []);
  await w.ask(sara, "next-help", "hello");
  assert.doesNotMatch(w.text(), /save-personal/);
  assert.deepEqual(await personalChoices(w.db, omar, sara), { revision: "0", enabled: [] });
});

test("confirmed connections notify only the original private chat and identical saves keep the verified grant", async () => {
  const w = await world({ revision: "pilot", outlook: true });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  const notify = w.state.notify!;
  assert.doesNotMatch(w.text(), /Connected/);
  await notify("Microsoft");
  assert.equal(w.sent.at(-1)?.actor, sara);
  assert.equal(w.sent.at(-1)?.activity, "choose");
  assert.match(w.text(), /Connected to Microsoft.*Ask me anything about your work/);
  assert.doesNotMatch(w.text(), /attachments|personal-|graph-|https:/);
  const original = await personalChoices(w.db, tenant, sara);
  await w.db.query("UPDATE teams_personal_choices SET connections=$3 WHERE tenant=$1 AND actor=$2",
    [tenant, sara, JSON.stringify({ microsoft: "sealed" })]);
  const connections = async () => (await w.db.query<{ connections: object }>(
    "SELECT connections FROM teams_personal_choices WHERE tenant=$1 AND actor=$2",
    [tenant, sara])).rows[0]?.connections;
  await w.ask(sara, "review", "privacy settings");
  const same = { ...button(w, "save-personal"), outlook: "true" };
  await w.post({ ...w.envelope(sara, "same"), type: "message", value: same });
  assert.deepEqual(await personalChoices(w.db, tenant, sara), original);
  assert.deepEqual(await connections(), { microsoft: "sealed" });
  assert.match(w.text(), /Connected/);
  await w.post({ ...w.envelope(sara, "stale"), type: "message", value: same });
  assert.match(w.text(), /couldn’t save/);
  assert.deepEqual(await connections(), { microsoft: "sealed" });
  await w.ask(sara, "disable", "privacy settings");
  await w.post({ ...w.envelope(sara, "off"), type: "message", value: button(w, "disable-personal") });
  assert.match(w.text(), /All personal sources are off/);
  assert.deepEqual(await connections(), {});
  assert.notEqual((await personalChoices(w.db, tenant, sara)).revision, original.revision);
  const count = w.sent.length;
  await notify("Microsoft");
  assert.equal(w.sent.length, count);
  await w.ask(sara, "review-ar", "مصادري");
  await w.post({ ...w.envelope(sara, "again"), locale: "ar-AE", type: "message",
    value: { ...button(w, "save-personal"), outlook: "true" } });
  assert.notEqual((await personalChoices(w.db, tenant, sara)).revision, original.revision);
  assert.doesNotMatch(w.text(), /تم ربط/);
  const confirmed = w.state.notify!;
  const before = w.sent.length;
  w.state.enabled.delete(sara);
  await confirmed("Microsoft");
  assert.equal(w.sent.length, before);
  w.state.enabled.add(sara);
  await confirmed("Microsoft");
  assert.match(w.text(), /تم ربط Microsoft.*اسألني/);
});

test("personal choices require a private verified button, bind the employee and conversation and expire", async () => {
  const w = await world({ revision: "pilot", outlook: true, groups });
  await select(w, "outlook", ["me"]);
  await signed(w, "privacy settings");
  const pending = { ...button(w, "save-personal"), outlook: "true" };
  assert.match(w.text(), /"value":"false"/);
  const submit = (id: string, value: object = pending) => ({ ...w.envelope(sara, id), type: "message", value });
  assert.equal(await w.post(submit("unverified"), "invalid"), 401);
  await w.post({ ...submit("group"), conversation: { id: room, conversationType: "groupChat", tenantId: tenant } });
  assert.match(w.text(), /private chat/);
  await w.post({ ...submit("different-conversation"), conversation: { ...w.envelope(sara, "x").conversation, id: "other" } });
  await w.post(submit("forged-id", { ...pending, actor: omar }));
  await w.post(submit("malformed", { ...pending, outlook: true }));
  await w.post(submit("not-offered", { ...pending, gmail: "true" }));
  w.state.cached = true;
  await w.post({ ...submit("different-employee"), from: w.envelope(omar, "x").from });
  await w.db.query("UPDATE teams_personal_choices SET prompt_until=now() WHERE actor=$1", [sara]);
  await w.post(submit("expired"));
  assert.equal((await personalChoices(w.db, tenant, sara)).revision, "0");
  assert.equal((await personalChoices(w.db, tenant, omar)).revision, "0");
  assert.equal(w.state.connected.size, 0);
  await w.ask(sara, "new", "show my privacy settings");
  const save = { ...button(w, "save-personal"), outlook: "true" };
  await w.post(submit("save", save));
  assert.deepEqual((await personalChoices(w.db, tenant, sara)).enabled, ["outlook"]);
  w.state.unavailable.add("outlook");
  await w.ask(sara, "disable", "my personal sources");
  assert.doesNotMatch(w.text(), /save-personal/);
  await w.post(submit("revoke", button(w, "disable-personal")));
  const revoked = await personalChoices(w.db, tenant, sara);
  assert.deepEqual(revoked.enabled, []);
  w.state.unavailable.clear();
  await w.post(submit("stale", save));
  assert.deepEqual(await personalChoices(w.db, tenant, sara), revoked);
});

test("chats, channels, Outlook, Gmail, Slack and GitHub need independent choices and current single-user grants", async () => {
  const channel = tenant + ":19:ops@thread.tacv2";
  const w = await world({ revision: "pilot", outlook: true, gmail: true, gmailDomain: "example.com",
    chats: [{ id: room, label: "Ops" }], channels: [{ id: channel, label: "Ops" }],
    slack: [{ id: "T1:C1", label: "Ops" }], github: [{ id: "sample/handbook", label: "Handbook" }] });
  for (const [source, id] of Object.entries({
    teams: room, teamsChannels: channel, outlook: "me", gmail: "me", slack: "T1:C1", github: "sample/handbook",
  })) await select(w, source, [id]);
  await optIn(w, { teams: "false", teamsChannels: "true", gmail: "true", slack: "true", github: "true", outlook: "false" });
  const { brain } = w.app().deployment.host;
  const q = { actor: sara, audience: [sara], assignment: "a", assignmentRevision: "1", purpose: "question" };
  const group = { ...q, audience: [sara, omar] };
  const microsoft = brain.microsoftMessages!;
  assert.equal(await microsoft.delegated(tenant, "outlook", q), null);
  assert.equal(await microsoft.delegated(tenant, "teams", q), null);
  assert.equal(await microsoft.delegated(tenant, "teamsChannels", group), null);
  assert.deepEqual((await microsoft.delegated(tenant, "teamsChannels", q))?.resources, [channel]);
  assert.equal(await brain.gmail!.delegated(tenant, group), null);
  assert.equal(await brain.slack!.delegated(omar, q), null);
  assert.deepEqual((await brain.gmail!.delegated(tenant, q))?.resources, ["me"]);
  assert.deepEqual((await brain.slack!.delegated(tenant, q))?.resources, ["T1:C1"]);
  assert.deepEqual((await brain.github!.delegated(tenant, q))?.resources, ["sample/handbook"]);
  assert.equal(await brain.github!.delegated(tenant, group), null);
  await select(w, "github", []);
  assert.equal(await brain.github!.delegated(tenant, q), null);
  await select(w, "slack", ["T1:C2"]);
  assert.equal(await brain.slack!.delegated(tenant, q), null);
  w.state.connected.clear();
  assert.equal(await microsoft.delegated(tenant, "teamsChannels", q), null);
  assert.equal(await brain.gmail!.delegated(tenant, q), null);
  await w.ask(sara, "reconnect", "my sources");
  assert.match(w.text(), /Teams channels \(check connection\)/);
  assert.match(w.text(), /Gmail \(check connection\)/);
  assert.doesNotMatch(w.text(), /"id":"slack"/);
  await w.post({ ...w.envelope(sara, "revoke"), type: "message", value: button(w, "disable-personal") });
  w.state.connected.set(sara, ["teamsChannels", "gmail"]);
  assert.equal(await microsoft.delegated(tenant, "teamsChannels", q), null);
  assert.equal(await brain.gmail!.delegated(tenant, q), null);
});

test("turning Outlook off during model generation withholds the private result", async () => {
  const w = await world({ revision: "pilot", outlook: true });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  await w.ask(sara, "settings", "privacy settings");
  const revoke = button(w, "disable-personal");
  w.state.tool = "outlook";
  let release!: () => void;
  w.state.hold = new Promise<void>(resolve => { release = resolve; });
  const answer = w.ask(sara, "private", "Check Delivery in my Outlook mail.");
  try {
    for (let i = 0; i < 400 && !w.modelInput.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(w.modelInput.length);
    await w.post({ ...w.envelope(sara, "revoke"), type: "message", value: revoke });
    assert.deepEqual((await personalChoices(w.db, tenant, sara)).enabled, []);
  } finally {
    release();
    await answer;
  }
  assert.doesNotMatch(JSON.stringify(w.sent), /14 March|outlook\.office\.com/);
});

test("a changed selection, expired connection or fresh opt-in invalidates an already rendered result", async () => {
  const w = await world({ revision: "pilot", outlook: true });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  w.state.tool = "outlook";
  const checked: string[] = [];
  for (const id of ["selection", "expired", "reconnected"]) {
    w.state.connected.set(sara, ["outlook"]);
    w.state.beforeDelivery = async sources => {
      assert.deepEqual(sources, ["outlook"]);
      checked.push(id);
      if (id === "selection") {
        // Even a reselected admin resource must not validate the old evidence.
        await select(w, "outlook", []);
        await select(w, "outlook", ["me"]);
      } else if (id === "expired") {
        w.state.connected.clear();
      } else {
        // This grant disappeared. Restoring it must fence evidence from the old connection.
        w.state.connected.clear();
        await w.ask(sara, "my-settings", "مصادري");
        assert.match(w.text(), /مصادرك الشخصية/);
        await w.post({ ...w.envelope(sara, "re-authorise"), type: "message",
          value: { ...button(w, "save-personal"), outlook: "true" } });
      }
    };
    await w.ask(sara, id, "Check Delivery in my Outlook mail.");
    assert.doesNotMatch(JSON.stringify(w.sent), /14 March|outlook\.office\.com/);
  }
  assert.deepEqual(checked, ["selection", "expired", "reconnected"]);
});

test("a Teams message withdrawn during the final objective check never reaches chat", async () => {
  const w = await world({ revision: "pilot", personalChats: true });
  await select(w, "teams", ["employee-chats"]);
  await optIn(w, { teams: "true" });
  w.state.tool = "teams";
  let verified = false, checkedAfter = false;
  const verify = w.models.verifyObjective;
  w.models.verifyObjective = async requirements => {
    verified = true;
    w.state.destination = path => {
      if (path.endsWith("/messages/chat")) {
        checkedAfter = true;
        return new Response(null, { status: 404 });
      }
    };
    return verify(requirements);
  };
  await w.ask(sara, "disappeared", "Check Delivery in my Teams messages.");
  assert.ok(verified && checkedAfter);
  assert.doesNotMatch(JSON.stringify(w.sent), /14 March|teams\.microsoft\.com/);
});

test("private answers cite the selected source with all six personal connections enabled", async t => {
  const channelIdentity = { teamId: tenant, channelId: "19:ops@thread.tacv2" };
  const channel = tenant + ":" + channelIdentity.channelId;
  const w = await world({ revision: "pilot", outlook: true, gmail: true, gmailDomain: "example.com",
    personalChats: true, channels: [{ id: channel, label: "Ops" }], slack: [{ id: "T1:C1", label: "Ops" }],
    github: [{ id: "sample/handbook", label: "Handbook" }] });
  for (const [source, id] of Object.entries({
    teams: "employee-chats", teamsChannels: channel, outlook: "me", gmail: "me", slack: "T1:C1", github: "sample/handbook",
  })) await select(w, source, [id]);
  await optIn(w, { teams: "true", teamsChannels: "true", outlook: "true", gmail: "true", slack: "true", github: "true" });
  let statements = 0;
  const snapshot = await personalSnapshot({
    query(sql, values) { statements++; return w.db.query(sql, values); },
  }, tenant, sara);
  assert.equal(statements, 1);
  assert.equal(snapshot.offerPersonal, false);
  assert.deepEqual(Object.keys(snapshot.personalSelections).sort(), ["github", "gmail", "outlook", "slack", "teams", "teamsChannels"]);
  assert.ok(Object.values(snapshot.personalSelections).every(revision => revision !== "initial"));
  const channelPath = "/v1.0/teams/" + tenant + "/channels/" + encodeURIComponent(channelIdentity.channelId) + "/messages/100";
  const channelLink = "https://teams.microsoft.com/l/message/" + encodeURIComponent(channelIdentity.channelId) + "/100";
  w.state.destination = (path, init) => {
    if (path === "/v1.0/search/query" && JSON.parse(String(init?.body)).requests[0].fields?.includes("channelIdentity"))
      return Response.json({value:[{hitsContainers:[{hits:[{resource:{id:"100", channelIdentity, webUrl:channelLink}}]}]}]});
    if (path === channelPath) return Response.json({id:"100", channelIdentity, etag:"v1", messageType:"message",
      createdDateTime:"2026-12-01T00:00:00Z", body:{contentType:"text",content:fact}});
    if (path === "/gmail/v1/users/me/messages") return Response.json({messages:[{id:"mail1"}]});
    if (path === "/gmail/v1/users/me/messages/mail1") return Response.json({id:"mail1",historyId:"1",labelIds:["INBOX"],
      payload:{mimeType:"text/plain",body:{data:Buffer.from(fact).toString("base64url")}}});
    if (path === "/api/assistant.search.context") return Response.json({ok:true,results:{messages:[{
      team_id:"T1",channel_id:"C1",message_ts:"1704220800.123456",content:fact,
      permalink:"https://unit.slack.com/archives/C1/p1704220800123456",
    }]}});
    const commit = { sha: "a".repeat(40), commit: { message: fact, author: { name: "Noor", date: "2026-12-01T00:00:00Z" } } };
    if (path === "/repos/sample/handbook") return Response.json({ full_name: "sample/handbook" });
    if (path === "/repos/sample/handbook/commits") return Response.json([commit]);
    if (path === "/repos/sample/handbook/commits/" + commit.sha) return Response.json(commit);
    if (path.startsWith("/search/")) return Response.json({ items: [] });
  };
  for (const [source, link] of [
    ["search", "unit.sharepoint.com"], ["teams", "teams.microsoft.com/l/message/19%3Aoperations"],
    ["teamsChannels", "teams.microsoft.com/l/message/19%3Aops"], ["outlook", "outlook.office.com"],
    ["gmail", "mail.google.com"], ["slack", "unit.slack.com"],
    ["github", "github.com/sample/handbook/commit/"],
  ] as const) {
    await t.test(source, async () => {
      w.state.tool = source;
      w.graphCalls.length = w.state.liveChecks = w.state.internalChecks = 0;
      const before = w.sent.length;
      const start = performance.now();
      assert.equal(await w.ask(sara, "cited-" + source, "Check the delivery date in " + source + "."), 200);
      t.diagnostic(JSON.stringify({ source, elapsedMs: Math.round(performance.now() - start),
        directory: w.state.liveChecks, internal: w.state.internalChecks, requests: w.graphCalls.length }));
      assert.equal(w.sent.length, before + 1);
      assert.match(w.text(), /14 March/);
      assert.ok(w.text().includes(link), w.text());
      // One result, including the final read after objective verification.
      // Personal chats also check thread ownership before each message read.
      const ceiling = source === "search" ? 8 : source === "teams" ? 13 : source === "slack" ? 6 : source === "github" ? 11 : 7;
      assert.ok(w.graphCalls.length <= ceiling && w.graphCalls.length > 0);
      assert.ok(w.graphCalls.every(c => c.bearer === (c.path.includes("/drives/") ? "graph-" : "personal-") + sara));
    });
  }
});

test("a named Teams fact uses only the selected chat and rechecks the original", async t => {
  const fact = "We moved the delivery date to 14 March.";
  const w = await world({ revision: "pilot", chats: [{ id: room, label: "Ops" }], outlook: true }, false, { tenant, fact });
  await select(w, "teams", [room]);
  await select(w, "outlook", ["me"]);
  await optIn(w, { teams: "true", outlook: "true" });
  const root = "/v1.0/chats/" + encodeURIComponent(room) + "/messages";
  const row = { chatId:room, id:"chat", etag:"v1", messageType:"message",
    createdDateTime:"2026-12-01T00:00:00Z", body:{contentType:"text",content:fact}, attachments:[] };
  w.state.destination = path => {
    if (path === root) return Response.json({ value: [row] });
    if (path === root + "/chat") return Response.json(row);
  };
  w.state.tool = "teams";
  w.state.liveChecks = w.state.revisionReads = w.state.internalChecks = w.graphCalls.length = 0;
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let attempted = false;
  let revoke = false;
  const numbered = groundedAnswers(async (_, __, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return {
      intent: "question", source: "teams", query: "delivery date", when: "recent", details: "schedule", parts: [],
    };
    if (stage !== "check_evidence") throw new Error("Unexpected inference");
    attempted = true;
    if (revoke) w.state.enabled.delete(sara);
    return { language: "valid", support: "yes", coverage: "complete" };
  }, { numberedSources: true });
  Object.assign(w.models, numbered);
  const query = "hey raya that delivery date we chatted abt somewhere in teams pls";
  const before = w.sent.length;
  await w.ask(sara, "direct-teams", query);
  const { liveChecks, revisionReads, internalChecks } = w.state;
  t.diagnostic(JSON.stringify({ liveChecks, revisionReads, internalChecks, graph: w.graphCalls.length }));
  assert.equal(w.sent.length, before + 1);
  assert.match(w.text(), /14 March/);
  assert.match(w.text(), /teams\.microsoft\.com/);
  assert.equal(w.graphCalls[0]?.path, root);
  assert.ok(w.graphCalls.length >= 3 && w.graphCalls.every((c,i) =>
    c.path === (i ? root + "/chat" : root) && c.bearer === "personal-" + sara));
  t.diagnostic(stages.join(" "));
  assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
  // One list request, one read before inference, one before disclosure.
  assert.equal(w.graphCalls.length, 3);
  assert.ok(liveChecks <= 8 && revisionReads <= 70);
  let changed = false;
  w.state.destination = path => {
    if (path === root) return Response.json({ value: [row] });
    if (path === root + "/chat") return Response.json(changed ? { ...row, etag: "v2" } : row);
  };
  const verified = w.models.verify;
  w.models.verify = async (...args) => {
    const decision = await verified(...args);
    changed = true;
    return decision;
  };
  const prior = w.sent.length;
  await w.ask(sara, "changed-before-collection", query);
  assert.ok(changed);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(prior)), /14 March|teams\.microsoft\.com/);
  const stopped = await w.db.query(
    `SELECT r.steps->0->>'status' AS status, r.objective_check IS NULL AS unconfirmed
       FROM assignment_runs r JOIN assignments a ON a.tenant=r.tenant AND a.id=r.assignment
       WHERE a.tenant=$1 AND a.owner_id=$2 AND a.start_activity=$3`,
    [tenant, sara, "changed-before-collection"],
  );
  assert.deepEqual(stopped.rows, [{ status: "evidence_changed", unconfirmed: true }]);
  changed = false;
  w.models.verify = verified;
  attempted = false;
  revoke = true;
  const sent = w.sent.length;
  await w.ask(sara, "no-longer-eligible", query);
  assert.equal(attempted, true);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(sent)), /14 March|teams\.microsoft\.com/);
});

test("ordinary requests open private settings and unavailable sources never trigger another search", async () => {
  const w = await world({ revision: "pilot", personalChats: true });
  const { employeeChats } = await import("../../company-brain/src/source-contract.ts");
  await select(w, "teams", [employeeChats]);
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let intent = "sources";
  Object.assign(w.models, groundedAnswers(async (_, __, stage) => {
    stages.push(stage);
    return { intent, source: "teams", query: "delivery", when: "recent", details: "schedule", parts: [] };
  }, { numberedSources: true }));
  await signed(w, "can u see me teams chats");
  assert.match(w.text(), /Teams chats \(off\)/);
  intent = "question";
  await w.ask(sara, "off", "when did they mention delivery in our chat");
  assert.match(w.text(), /Teams chats \(off\)/);
  assert.deepEqual(stages, ["interpret_assignment", "interpret_assignment"]);
  assert.deepEqual(await personalChoices(w.db, tenant, sara), { revision: "0", enabled: [] });
  assert.equal(w.graphCalls.length + w.state.connected.size, 0);
});

test("an informal next-call question reaches the calendar and cites the event without asking for attendance", async t => {
  const w = await world({ revision: "pilot", teamsMeetings: true }, false, { tenant, fact: "Release planning" });
  await select(w, "teamsMeetings", ["me"]);
  await optIn(w, { teamsMeetings: "true" });
  await w.ask(sara, "meeting-settings", "privacy settings");
  const disable = button(w, "disable-personal");
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const start = day + "T08:05:00.000Z", end = day + "T08:35:00.000Z";
  const row = { id: "event-A", isCancelled: false, isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness",
    changeKey: "v1", subject: "Release planning", start: { timeZone: "UTC", dateTime: start },
    end: { timeZone: "UTC", dateTime: end } };
  const calendar = "/v1.0/me/calendar/";
  let events = [row];
  w.state.destination = path => {
    if (path === calendar + "calendarView") return Response.json({ value: events });
    const original = events.find(e => path === calendar + "events/" + e.id);
    if (original) return Response.json(original);
  };
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let subject = "", coverage = "complete", revoke = false, replaced = false;
  let audit: unknown;
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return {
      intent: "question", source: "teamsMeetings", when: events.length > 1 ? "recent" : "next",
      details: "schedule", query: subject, parts: [],
    };
    if (stage === "cited_answer") return { source_id: "1", answer: "The latest session was scheduled for 08:05 UTC." };
    if (stage !== "check_evidence") throw new Error("Unexpected inference");
    audit = input;
    if (replaced) w.state.revisionCurrent = false;
    if (revoke) await w.post({ ...w.envelope(sara, "disconnect"), type: "message", value: disable });
    return { language: "valid", support: "yes", coverage };
  }, { numberedSources: true }));
  for (const [id, question, language] of [
    ["next-call", "raya whens my nxt call pls", "English"],
    ["next-named", "متى موعد اجتماع Release planning القادم؟", "Arabic"],
  ] as const) {
    subject = id === "next-call" ? "" : row.subject;
    w.state.liveChecks = w.state.revisionReads = w.graphCalls.length = stages.length = 0;
    await w.ask(sara, id, question);
    t.diagnostic(JSON.stringify({ language, stages, directory: w.state.liveChecks,
      revisions: w.state.revisionReads, graph: w.graphCalls.length }));
    assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
    const checked = audit as { question: string; answer_language: string; answer: string; source: string };
    assert.equal(checked.question, question);
    assert.equal(checked.answer_language, language);
    assert.ok(checked.source.includes(start) && checked.source.includes(end));
    assert.match(checked.answer, /Release planning.*08:05.*08:35/);
    if (language === "Arabic") assert.match(checked.answer, /\p{Script=Arabic}/u);
    assert.ok(w.text().includes(checked.answer));
    assert.match(w.text(), /outlook\.office365\.com\/calendar\/item\/event-A/);
    assert.equal(w.graphCalls.length, 3);
    // Previously 145 tenant reads per single-event answer. Keep the same
    // access boundaries while combining independent checks within each.
    assert.ok(w.state.revisionReads > 0 && w.state.revisionReads <= 75);
    assert.ok(w.graphCalls.every(c => c.path.startsWith(calendar) && c.bearer === "personal-" + sara));
  }
  // A recurring subject alone cannot select a single calendar record.
  events = [1, 2].map(days => {
    const past = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    return { ...row, id: "past-" + days, start: { ...row.start, dateTime: start.replace(day, past) },
      end: { ...row.end, dateTime: end.replace(day, past) } };
  });
  stages.length = 0;
  await w.ask(sara, "recent-calls", "when did we schedule Release planning recently");
  assert.deepEqual(stages, ["interpret_assignment", "cited_answer", "check_evidence"]);
  assert.match(w.text(), /calendar\/item\/past-1/);

  events = [row];
  subject = "";
  for (const id of ["partial-answer", "tenant-replaced", "lost-access"]) {
    coverage = id === "partial-answer" ? "missing" : "complete";
    revoke = id === "lost-access";
    replaced = id === "tenant-replaced";
    const count = w.sent.length;
    stages.length = 0;
    await w.ask(sara, id, "raya whens my nxt call pls");
    w.state.revisionCurrent = true;
    assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
    assert.doesNotMatch(JSON.stringify(w.sent.slice(count)), /08:05|08:35|Release planning|calendar\/item/);
    if (id === "partial-answer") {
      assert.equal(w.sent.length, count + 1);
      assert.match(w.text(), /couldn’t verify the full answer/);
      assert.doesNotMatch(w.text(), /attachments|Evidence verified|0 of 1/);
    }
    if (revoke) assert.deepEqual((await personalChoices(w.db, tenant, sara)).enabled, []);
  }
});

test("private attendance and chat failures give one safe reply without a decision form or unrelated search", async () => {
  const w = await world({ revision: "pilot", personalChats: true, teamsMeetings: true });
  const { employeeChats } = await import("../../company-brain/src/source-contract.ts");
  await select(w, "teamsMeetings", ["me"]);
  await select(w, "teams", [employeeChats]);
  await optIn(w, { teams: "true", teamsMeetings: "true" });
  const calendar = "/v1.0/me/calendar/calendarView", meetings = "/v1.0/me/onlineMeetings";
  const reports = meetings + "/meeting/attendanceReports", search = "/v1.0/search/query";
  const joinUrl = "https://teams.microsoft.com/meet/12345?p=private";
  const time = (offset: number) => ({ timeZone: "UTC", dateTime: new Date(Date.now() - offset).toISOString() });
  let status = 403;
  let organizer = true, calendarOnly = false;
  w.state.destination = path => {
    if (path === calendar && calendarOnly) return Response.json({ value: [] });
    if (path === calendar) return Response.json({ value: [{ id: "event", subject: "Release", changeKey: "v1", isOrganizer: organizer,
      isOnlineMeeting: true, isCancelled: false, onlineMeetingProvider: "teamsForBusiness",
      onlineMeeting: { joinUrl }, start: time(3_600_000), end: time(900_000) }] });
    if (path === meetings) return Response.json({ value: [{ id: "meeting", joinWebUrl: joinUrl }] });
    if (path !== reports && path !== search) return;
    if (status !== 200) return new Response("private upstream error", { status });
    return Response.json({ value: path === reports ? [] : [{ hitsContainers: [{ total: 0 }] }] });
  };
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let attendance = true;
  Object.assign(w.models, groundedAnswers(async (_, __, stage) => {
    stages.push(stage);
    return { intent: "question", source: attendance || calendarOnly ? "teamsMeetings" : "teams", query: "Release",
      when: "recent", details: calendarOnly ? "schedule" : attendance ? "attendance" : "meetingChat", parts: [] };
  }, { numberedSources: true }));
  for (const [id, code, prompt, expected] of [
    ["calendar-empty", 200, "what time was Release meant to start", /matching Teams meeting/],
    ["report-attendee", 200, "who joined Release", /Microsoft.*attendance/],
    ["report-denied", 403, "who joined Release", /Microsoft.*attendance/],
    ["report-mixed", 403, "من حضر اجتماع International Release Planning؟", /Microsoft.*الحضور/],
    ["report-missing", 200, "من حضر اجتماع Release؟", /تقرير حضور/],
    ["report-offline", 503, "who joined the Release call", /couldn’t check attendance/],
    ["chat-denied", 403, "what was in the Release call chat", /Microsoft.*Teams chat/],
    ["chat-empty", 200, "anything in the Release meeting chat", /matching Teams message/],
    ["chat-offline", 503, "ماذا ورد في محادثة اجتماع Release؟", /تعذّر.*محادثات/],
  ] as const) {
    status = code;
    attendance = id.startsWith("report");
    calendarOnly = id === "calendar-empty";
    organizer = id !== "report-attendee";
    w.graphCalls.length = stages.length = 0;
    const before = w.sent.length;
    await w.ask(sara, id, prompt);
    assert.equal(w.sent.length, before + 1);
    assert.match(w.text(), expected);
    assert.doesNotMatch(w.text(), /attachments|private|https|Evidence verified|0 of 1|Microsoft Graph|403|503/);
    assert.deepEqual(w.graphCalls.map(c => c.path), calendarOnly || !organizer ? [calendar] :
      attendance ? [calendar, meetings, reports] : [search]);
    assert.deepEqual(stages, ["interpret_assignment"]);
  }
});

test("private attendance reopens the organizer report before sharing verified names in either language", async t => {
  const w = await world({ revision: "pilot", teamsMeetings: true });
  await select(w, "teamsMeetings", ["me"]);
  await optIn(w, { teamsMeetings: "true" });
  const event = "/v1.0/me/calendar/", meetings = "/v1.0/me/onlineMeetings";
  const reports = meetings + "/meeting/attendanceReports";
  const joinUrl = "https://teams.microsoft.com/meet/12345?p=private";
  const prior = Date.now() - 3_600_000;
  const at = (minutes: number) => new Date(prior + minutes * 60_000).toISOString();
  const row = { id: "event", subject: "Monthly review", changeKey: "v1", isOrganizer: true,
    isOnlineMeeting: true, isCancelled: false, onlineMeetingProvider: "teamsForBusiness",
    onlineMeeting: { joinUrl }, start: { dateTime: at(0), timeZone: "UTC" },
    end: { dateTime: at(30), timeZone: "UTC" }, attendees: [{ name: "Invitee only" }] };
  const report = { id: "record", meetingStartDateTime: at(1), meetingEndDateTime: at(25) };
  let name = "Employee B";
  w.state.destination = path => {
    if (path === event + "calendarView") return Response.json({ value: [row] });
    if (path === event + "events/event") return Response.json(row);
    if (path === meetings) return Response.json({ value: [{ id: "meeting", joinWebUrl: joinUrl }] });
    if (path === reports) return Response.json({ value: [report] });
    if (path === reports + "/record") return Response.json({ ...report, totalParticipantCount: 2,
      attendanceRecords: [{ identity: { displayName: "Employee A" } }, { identity: { displayName: name } }] });
  };
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let audit: unknown, change = false, coverage = "complete";
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return { intent: "question", source: "teamsMeetings",
      when: "latest", details: "attendance", query: row.subject, parts: [] };
    if (stage !== "check_evidence") throw new Error("Unexpected inference");
    audit = input;
    if (change) name = "Amended record";
    return { language: "valid", support: "yes", coverage };
  }, { numberedSources: true }));

  for (const [id, question, language] of [
    ["who", "who made it to the monthly review", "English"],
    ["attendance", "من حضر اجتماع Monthly review؟", "Arabic"],
  ] as const) {
    w.state.liveChecks = w.state.revisionReads = w.graphCalls.length = stages.length = 0;
    await w.ask(sara, id, question);
    const checked = audit as { question: string; answer_language: string; answer: string; source: string };
    t.diagnostic(JSON.stringify({ language, stages, directory: w.state.liveChecks,
      revisions: w.state.revisionReads, graph: w.graphCalls.length }));
    assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
    assert.equal(checked.question, question);
    assert.equal(checked.answer_language, language);
    assert.match(checked.source, /Recorded attendees Employee A, Employee B/);
    assert.doesNotMatch(JSON.stringify(checked), /Invitee only|private/);
    if (language === "Arabic") assert.match(checked.answer, /\p{Script=Arabic}/u);
    assert.match(checked.answer, /Employee A.*Employee B.*2/);
    assert.ok(w.text().includes(checked.answer.replace(/\s+/gu, " ")));
    assert.match(w.text(), /calendar\/item\/event/);
    assert.ok(w.graphCalls.every(c => c.bearer === "personal-" + sara));
    assert.ok(w.graphCalls.length <= 10);
    assert.ok(w.state.revisionReads > 0 && w.state.revisionReads <= 85);
  }
  for (const id of ["incomplete", "updated"]) {
    change = id === "updated";
    coverage = change ? "complete" : "missing";
    const sent = w.sent.length;
    stages.length = 0;
    await w.ask(sara, id, "who made it to the monthly review");
    // A corrected report can trigger a replan. The old names must stay private.
    assert.deepEqual(stages.slice(0, 2), ["interpret_assignment", "check_evidence"]);
    assert.doesNotMatch(JSON.stringify(w.sent.slice(sent)), /Employee A|Employee B|Amended record|calendar\/item/);
  }
});

test("a named meeting chat answers directly with verified original evidence even without global Search", async t => {
  const w = await world({ revision: "pilot", personalChats: true, teamsMeetings: true });
  const { employeeChats } = await import("../../company-brain/src/source-contract.ts");
  await select(w, "teams", [employeeChats]);
  await select(w, "teamsMeetings", ["me"]);
  await optIn(w, { teams: "true", teamsMeetings: "true" });
  const topic = "Quarterly planning", chatId = "19:meeting_planning@thread.v2";
  const directory = "/v1.0/me/chats", chat = "/v1.0/chats/" + encodeURIComponent(chatId);
  const thread = { id: chatId, topic, chatType: "meeting", tenantId: tenant };
  const body = "Delivery is scheduled for 14 March.";
  const translated = "من المقرر التسليم يوم 14 مارس.";
  const row = { chatId, id: "334", etag: "v1", messageType: "message", attachments: [],
    createdDateTime: "2026-12-01T00:00:00Z", body: { contentType: "text", content: body } };
  const reply = { ...row, id: "335", body: { contentType: "text", content: "Thanks." } };
  w.state.destination = path => {
    if (path === directory) return Response.json({ value: [thread] });
    if (path === chat) return Response.json(thread);
    if (path === chat + "/messages") return Response.json({ value: [reply, row] });
    if (path === chat + "/messages/335") return Response.json(reply);
    if (path === chat + "/messages/334") return Response.json(row);
    return new Response(null, { status: 403 });
  };
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let change = false;
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return { intent: "question", source: "teams",
      when: "recent", details: "meetingThread", query: topic, parts: [] };
    if (stage === "cited_answer") {
      const data = input as { language: string; sources: { id: string; text: string }[] };
      assert.equal(data.language, "Arabic");
      return { source_id: data.sources.find(s => s.text.includes(body))!.id, answer: translated };
    }
    assert.equal(stage, "check_evidence");
    const audit = input as { source: string; answer_language: string; answer: string };
    if (audit.answer_language === "Arabic") assert.equal(audit.answer, translated);
    assert.ok(audit.source.includes(body) && audit.source.includes(topic));
    if (change) row.etag = "edited";
    return { language: "valid", support: "yes", coverage: "complete" };
  }, { numberedSources: true }));
  const prompt = "hey what did they say about delivery in the Quarterly planning call chat";
  w.state.liveChecks = w.state.revisionReads = w.graphCalls.length = 0;
  await w.ask(sara, "meeting-post", prompt);
  t.diagnostic(JSON.stringify({ stages, graph: w.graphCalls.length,
    revisions: w.state.revisionReads, directory: w.state.liveChecks }));
  assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
  assert.ok(w.text().includes(body));
  assert.match(w.text(), /teams\.microsoft\.com.*334/);
  assert.ok(w.graphCalls.every(c => c.bearer === "personal-" + sara));
  assert.deepEqual(w.graphCalls.slice(0, 2).map(c => c.path), [directory, chat + "/messages"]);
  assert.ok(w.graphCalls.length > 2 && w.graphCalls.length <= 8);
  assert.ok(w.graphCalls.slice(2).every(c => c.path === chat || c.path === chat + "/messages/334"));
  assert.ok(w.state.revisionReads > 0 && w.state.revisionReads <= 110);
  stages.length = w.graphCalls.length = 0;
  await w.ask(sara, "translated-post", "حسب محادثة اجتماع Quarterly planning، متى موعد التسليم؟");
  assert.deepEqual(stages, ["interpret_assignment", "cited_answer", "check_evidence"]);
  assert.ok(w.text().includes(translated));
  assert.match(w.text(), /teams\.microsoft\.com.*334/);
  assert.doesNotMatch(w.text(), /Thanks|335|Delivery is/);
  assert.ok(w.graphCalls.every(c => c.path === directory || c.path.startsWith(chat)));
  change = true;
  stages.length = 0;
  const before = w.sent.length;
  await w.ask(sara, "edited-post", prompt);
  // A changed record can trigger replanning. The old post stays private.
  assert.deepEqual(stages.slice(0, 2), ["interpret_assignment", "check_evidence"]);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(before)), /14 March|teams\.microsoft\.com/);
});

test("approved Outlook send is reopened by a later natural-language question, with no second write", async t => {
  const w = await world({
    revision: "pilot", outlook: true,
    actions: [
      { key: "staff", actors: [sara], minutes: 10, mail: { action: "outlook_send", to: ["staff@example.com"] } },
      { key: "notify", actors: [sara], minutes: 10, mail: { action: "outlook_send", to: ["buyer@example.com"] } },
      { key: "boss", actors: [omar], minutes: 10, mail: { action: "outlook_send", to: ["boss@example.com"] } },
      { key: "draft", actors: [sara], minutes: 10, mail: { action: "outlook_draft", to: ["draft@example.com"] } },
    ],
  }, false, defaults, undefined, true, {
    ...profile.limits, tools: ["search", "teams", "outlook"], maxSteps: 3, maxModelCalls: 7,
  });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  let checks = 0;
  const sent = "/v1.0/me/mailFolders/sentitems/messages";
  const link = "https://outlook.office.com/mail/sent/review";
  const stored: Record<string, unknown>[] = [];
  w.state.destination = (path, init) => {
    if (path === "/v1.0/me/sendMail") {
      const { message } = JSON.parse(String(init?.body));
      const sender = { emailAddress: { address: "sara@example.com" } };
      stored.push({ ...message, id: "confirmed", changeKey: "v1", isDraft: false, from: sender, sender,
        sentDateTime: new Date().toISOString(), webLink: link, replyTo: [], hasAttachments: false,
        ccRecipients: message.ccRecipients ?? [], bccRecipients: message.bccRecipients ?? [] });
      return new Response(null, { status: 202 });
    }
    if (path === sent) return Response.json({ value: ++checks === 1 ? [] : stored });
    if (path === sent + "/confirmed") return Response.json(stored[0]);
    if (path === "/v1.0/me/messages/confirmed/attachments") return Response.json({ value: [] });
  };
  const request = "Can u email the buyer the answer to this question from our agreement? " + question;
  const incomplete = request + " Include the cancellation fee as well.";
  const submit = (id: string, value: object) => w.post({ ...w.envelope(sara, id), type: "message", value });
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const preparation: string[] = [];
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    preparation.push(stage);
    assert.doesNotMatch(JSON.stringify(input), /@example\.com/);
    if (stage === "interpret_assignment")
      return { intent: "outlook_send", source: "auto", query: "agreement", when: "recent", details: "general", parts: [] };
    if (stage === "plan_evidence")
      return { steps: [{ tool: "search", topic: "agreement", question }] };
    if (stage === "cited_answer") {
      assert.ok(JSON.stringify(input).includes(fact));
      return { source_id: "1", answer: fact };
    }
    if (stage === "check_evidence") return { verdicts: ["supported"] };
    if (stage === "verify_objective") {
      // The picker must preserve one complete request without a duplicate
      // completion condition. The verifier receives the live cited passage.
      const { request: original } = input as { request: string };
      assert.ok(original === request || original === incomplete);
      assert.deepEqual(input, { request: original, sources: [{ text: fact, partial: false }] });
      return { operation: "outlook_send", coverage: original === incomplete ? "missing" : "complete" };
    }
    assert.equal(stage, "plan_draft");
    return { operation: "outlook_send", subject: "Review", body: fact, citations: [{ source: 1, quote: fact }] };
  }, { numberedSources: true }));
  // A valid research answer alone cannot authorise composing an email if
  // another fact requested for that email is missing from the evidence.
  await w.ask(sara, "incomplete", incomplete);
  await submit("missing-fact", { ...button(w, "choose-mail"), destination: "1" });
  assert.deepEqual(preparation, ["interpret_assignment", "plan_evidence", "cited_answer", "check_evidence",
    "verify_objective"]);
  assert.doesNotMatch(w.text(), /approveSend|Outlook confirmed/);
  assert.equal(stored.length, 0);
  preparation.length = 0;
  await w.ask(sara, "prepare", request);
  const selection = button(w, "choose-mail");
  assert.deepEqual(Object.keys(selection).sort(), ["action", "ticket"]);
  assert.match(w.text(), /staff@example.com.*buyer@example.com/);
  assert.doesNotMatch(w.text(), /boss@example.com|draft@example.com|approveSend/);
  assert.deepEqual(preparation, ["interpret_assignment"]);
  await submit("two", { ...selection, destination: "0,1" });
  await submit("forged", { ...selection, destination: "1", to: ["bad@example.com"] });
  await submit("missing", { ...selection, destination: "2" });
  assert.deepEqual(preparation, ["interpret_assignment"]);
  const beforePreview = w.state.liveChecks;
  await submit("choose-buyer", { ...selection, destination: "1" });
  const previewDirectory = w.state.liveChecks - beforePreview;
  const approval = button(w, "approveSend");
  // One query embedding plus six structured calls. The draft is still private.
  assert.deepEqual(preparation, ["interpret_assignment", "plan_evidence", "cited_answer", "check_evidence",
    "verify_objective", "plan_draft"]);
  assert.match(w.text(), /buyer@example.com/);
  assert.doesNotMatch(w.text(), /staff@example.com|approveDraft/);
  await submit("again", { ...selection, destination: "0" });
  assert.doesNotMatch(w.text(), /approveSend|staff@example.com/);
  assert.equal(stored.length, 0);
  await submit("changed", { ...approval, to: ["changed@example.com"] });
  w.state.enabled.delete(sara);
  await submit("ineligible", approval);
  assert.equal(stored.length, 0);
  w.state.enabled.add(sara);
  w.state.cached = true;
  const beforeApproval = w.state.liveChecks;
  await submit("approved", approval);
  const approvalDirectory = w.state.liveChecks - beforeApproval;
  t.diagnostic(JSON.stringify({ previewDirectory, approvalDirectory }));
  assert.ok(previewDirectory > 0 && previewDirectory <= 55);
  assert.ok(approvalDirectory > 0 && approvalDirectory <= 40);
  assert.match(w.text(), /Outlook confirmed/);
  assert.equal(checks, 2);
  assert.ok(w.graphCalls.some(c => c.path === sent + "/confirmed"));
  await submit("repeat", approval);
  assert.equal(stored.length, 1);
  const record = stored[0]!;
  assert.deepEqual(record.toRecipients, [{ emailAddress: { address: "buyer@example.com" } }]);
  const body = (record.body as { content: string }).content;
  assert.ok(body.includes(fact));
  // A text response can include trailing CRLFs even for a single sentence.
  // Keep the original evidence intact but skip a separate generation call.
  (record.body as { content: string }).content = body + "\r\n\r\n";
  const stages: string[] = [];
  let edited = false;
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return { intent: "question", source: "outlook", query: "Review",
      when: "latest", details: "sentMail", parts: [] };
    assert.equal(stage, "check_evidence");
    const { source, answer } = input as { source: string; answer: string };
    assert.ok(source.includes("buyer@example.com") && source.endsWith(body + "\r\n\r\n"));
    assert.equal(answer, body);
    if (edited) record.changeKey = "v2";
    return { language: "valid", support: "yes", coverage: "complete" };
  }, { numberedSources: true }));
  w.graphCalls.length = w.state.liveChecks = w.state.revisionReads = 0;
  const prompt = "remind me what date I gave the buyer in my Review email sent from Outlook";
  await w.ask(sara, "recall", prompt);
  t.diagnostic(JSON.stringify({ stages, graph: w.graphCalls.length, directory: w.state.liveChecks,
    revisions: w.state.revisionReads }));
  assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
  assert.ok(w.text().includes(fact) && w.text().includes(link));
  assert.ok(w.graphCalls.every(c => (c.path === sent || c.path === sent + "/confirmed") && c.bearer === "personal-" + sara));
  assert.ok(w.state.liveChecks > w.graphCalls.length && w.state.liveChecks <= 14);
  assert.ok(w.graphCalls.length >= 3 && w.graphCalls.length <= 5);
  edited = true;
  const before = w.sent.length;
  await w.ask(sara, "recall-changed", prompt);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(before)), /14 March|outlook.office.com/);
  assert.equal(stored.length, 1);
  edited = false;
  let withheld = false;
  w.state.beforeDelivery = async sources => {
    if (sources.includes("outlook")) {
      withheld = true;
      w.state.enabled.delete(sara);
    }
  };
  await w.ask(sara, "withdrawn", prompt);
  assert.ok(withheld);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(before)), /14 March|outlook.office.com/);
});

test("Gmail Inbox answers Arabic questions with a fresh citation and withholds moved messages", async t => {
  const w = await world({ revision: "pilot", gmail: true, gmailDomain: "example.com" });
  await select(w, "gmail", ["me"]);
  await optIn(w, { gmail: "true" });
  const root = "/gmail/v1/users/me/messages";
  const subject = "موعد التسليم";
  const body = "تم تأكيد التسليم يوم الأحد.";
  const prompt = "ماذا قالت نور عن موعد التسليم في البريد الوارد بجيميل؟";
  const record = { id: "delivery", historyId: "1", labelIds: ["INBOX"], payload: {
    mimeType: "text/plain", body: { data: Buffer.from(body).toString("base64url") },
    headers: [{ name: "Subject", value: subject }, { name: "From", value: "نور" }],
  } };
  w.state.destination = path => {
    if (path === root) return Response.json({ messages: [{ id: record.id }] });
    if (path === root + "/" + record.id) return Response.json(record);
    return new Response(null, { status: 403 });
  };
  const { groundedAnswers } = await import("../../company-brain/src/answers.ts");
  const stages: string[] = [];
  let archive = false;
  Object.assign(w.models, groundedAnswers(async (_, input, stage) => {
    stages.push(stage);
    if (stage === "interpret_assignment") return { intent: "question", source: "gmail", query: subject,
      when: "recent", details: "inboxMail", parts: [] };
    assert.equal(stage, "check_evidence");
    const audit = input as { answer: string; answer_language: string; source: string };
    assert.equal(audit.answer_language, "Arabic");
    assert.equal(audit.answer, body);
    assert.ok(audit.source.includes("نور") && audit.source.includes(body));
    if (archive) record.labelIds = ["IMPORTANT"];
    return { language: "valid", support: "yes", coverage: "complete" };
  }, { numberedSources: true }));
  w.graphCalls.length = w.state.liveChecks = w.state.revisionReads = 0;
  await w.ask(sara, "inbox", prompt);
  t.diagnostic(JSON.stringify({ stages, requests: w.graphCalls.length, directory: w.state.liveChecks,
    revisions: w.state.revisionReads }));
  assert.deepEqual(stages, ["interpret_assignment", "check_evidence"]);
  assert.ok(w.text().includes(body));
  assert.match(w.text(), /mail\.google\.com.*delivery/);
  assert.ok(w.graphCalls.every(c => c.path.startsWith(root) && c.bearer === "personal-" + sara));
  // Gmail checks the delegated account again at the end of each search and
  // reopen. Those live checks are separate from permission-only comparisons.
  assert.ok(w.state.liveChecks > w.graphCalls.length && w.state.liveChecks <= 16);
  archive = true;
  const before = w.sent.length;
  await w.ask(sara, "archived", prompt);
  assert.deepEqual(record.labelIds, ["IMPORTANT"]);
  assert.doesNotMatch(JSON.stringify(w.sent.slice(before)), /الأحد|mail\.google\.com/);
});

test("Outlook destination cards bind private intake, grant, policy, owner, expiry and action type", async () => {
  const policy: import("../src/permissions.ts").TeamsPolicy = {
    revision: "mail-v1", outlook: true,
    actions: [
      { key: "save", actors: [sara], minutes: 10, mail: { action: "outlook_draft", to: ["draft@example.com"] } },
      { key: "send", actors: [sara], minutes: 10, mail: { action: "outlook_send", to: ["send@example.com"] } },
    ],
  };
  const w = await world(policy);
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  const ask = "Please save a draft in Outlook giving the buyer the delivery date from the agreement";
  Object.assign(w.models, { interpret: async (text: string) => ({
    intent: "action", source: "outlook", query: "", when: "recent", details: "saveDraft",
    parts: [{ role: "objective", text }],
  }) });
  const offer = async (activity: string, text = ask) => {
    await w.ask(sara, activity, text);
    const value = button(w, "choose-mail");
    assert.match(w.text(), /draft@example.com/);
    assert.doesNotMatch(w.text(), /send@example.com|approveSend|approveDraft/);
    return { ...value, destination: "0" };
  };
  const submit = (id: string, value: object, changes: object = {}) =>
    w.post({ ...w.envelope(sara, id), type: "message", value, ...changes });
  const stale = await offer("first", "احفظ مسودة في أوتلوك تتضمن تاريخ التسليم المذكور في الاتفاقية");
  assert.match(w.text(), /المستلمون المعتمدون/);
  await submit("different-chat", stale, { conversation: { ...w.envelope(sara, "").conversation, id: "another" } });
  policy.actions![0]!.mail!.to = ["replacement@example.com"];
  await submit("changed-route", stale);
  assert.doesNotMatch(w.text(), /replacement@example.com|approveDraft/);
  policy.actions![0]!.mail!.to = ["draft@example.com"];
  policy.revision = "mail-v2";
  await submit("changed-policy", stale);
  const changedGrant = await offer("grant");
  await select(w, "outlook", ["me"]);
  await submit("changed-grant", changedGrant);
  const expired = await offer("expire");
  await w.db.query("UPDATE assignments SET created_at=now()-interval '6 minutes' WHERE start_activity='expire'");
  await submit("expired", expired);
  const disabled = await offer("disconnect");
  w.state.connected.delete(sara);
  await submit("revoked", disabled);
  assert.equal(w.modelInput.length, 0);
  assert.equal((await w.db.query("SELECT 1 FROM assignments WHERE revision>1")).rows.length, 0);
  w.state.connected.set(sara, ["outlook"]);
  const valid = await offer("last");
  await submit("accepted", valid);
  const confirm = button(w, "approveDraft");
  assert.doesNotMatch(w.text(), /approveSend|send@example.com/);
  assert.equal(w.state.drafts.length, 0);
  await submit("save", confirm);
  assert.equal(w.state.drafts.length, 1);
  assert.ok(w.graphCalls.every(c => !c.path.endsWith("sendMail")));
});

test("an employee invites one colleague and privately reviews mail on shared work", async () => {
  const w = await world({ revision: "pilot", autoGroups: true, invitationAppId: appId,
    outlook: true, pairMail: ["outlook"] });
  await select(w, "outlook", ["me"]);
  await optIn(w, { outlook: "true" });
  await w.ask(sara, "assignment");
  w.state.readers.add(omar);
  await w.ask(omar, "join");
  await w.answerCard(omar, w.card().id);
  await w.settle(6);
  const creates: string[] = [];
  w.state.destination = (path, init) => {
    if (path !== "/v1.0/chats") return;
    creates.push(String(init?.body));
    return Response.json({ id: room }, { status: 201 });
  };
  const submit = (id: string, value: object) => w.post({ ...w.envelope(sara, id), type: "message", value });
  await w.ask(sara, "invite", "can my crew get in on this one pls");
  assert.match(w.text(), /graph.microsoft.com\/users/);
  const invite = { ...button(w, "invite-one"), colleague: omar };
  await submit("self", { ...invite, colleague: sara });
  assert.equal(creates.length, 0);
  await submit("create", invite);
  assert.match(w.text(), /Omar/);
  const approval = button(w, "confirm");
  assert.equal(creates.length, 1);
  assert.ok(creates[0]!.includes(sara) && creates[0]!.includes(omar));
  assert.doesNotMatch(creates[0]!, /supplier|14 March/i);
  await submit("duplicate", invite);
  assert.equal(creates.length, 1);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 0);
  w.state.members.push(appId);
  await submit("changed", approval);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_groups")).rows.length, 0);
  w.state.members.pop();
  await submit("confirmed", approval);
  assert.match(w.text(), /Shared/);
  await w.ask(sara, "shared-work", "/share");
  const nested = (action: string) => {
    const reply = w.sent.at(-1)!.reply;
    assert.ok("attachments" in reply, w.text());
    const content = reply.attachments[0]!.content as { body: {actions?: {data: {action: string}}[]}[] };
    const value = content.body.flatMap(item => item.actions ?? []).find(b => b.data.action === action)?.data;
    assert.ok(value, w.text());
    return value;
  };
  const earlier = nested("review-earlier");
  const review = nested("review-mail");
  await submit("history", nested("shared-history"));
  assert.match(w.text(), /supplier/i);
  assert.doesNotMatch(w.text(), /14 March/);
  await submit("earlier", earlier);
  assert.match(w.text(), /14 March/);
  assert.ok(button(w, "publish"));
  const meaning = "سيصل الطلب يوم الخميس.";
  const decoy = "The supplier agreement delivery date is a column title.";
  w.state.destination = path => path === "/v1.0/me/messages/mail" ? Response.json({
    id: "mail", subject: "Review", body: { contentType: "text", content: decoy + "\n" + meaning },
    changeKey: "v2", isDraft: false, receivedDateTime: "2026-12-01T00:00:00Z",
    webLink: "https://outlook.office.com/mail/mail", hasAttachments: false,
  }) : undefined;
  const batches: string[][] = [];
  const model: Models = w.models;
  model.embed = async (texts, kind) => {
    batches.push(texts);
    return texts.map(text => kind === "query" || text === meaning ? [1, 0] : [0, 1]);
  };
  await submit("mail", review);
  assert.ok(w.text().includes(meaning), w.text());
  assert.ok(!w.text().includes(decoy));
  assert.ok(batches.flat().includes(meaning) && batches.flat().includes(decoy));
  assert.doesNotMatch(JSON.stringify(batches), /Review|T00:00/);
  const publish = button(w, "publish");
  assert.equal((await w.db.query("SELECT 1 FROM assignment_findings WHERE shared_at IS NOT NULL")).rows.length, 0);
  await submit("publish", publish);
  assert.equal((await w.db.query("SELECT 1 FROM assignment_findings WHERE shared_at IS NOT NULL")).rows.length, 1);
  await submit("stale", review);
  assert.ok(!w.text().includes(meaning));
  const message = (id: string, text: string) => w.post({
    ...w.envelope(omar, id), type: "message", text: "<at>Diraya</at> " + text,
    conversation: { id: room, conversationType: "groupChat", tenantId: tenant },
    entities: [{ type: "mention", text: "<at>Diraya</at>", mentioned: { id: "28:" + appId } }],
  });
  await message("arrival", "When can we expect it?");
  assert.ok(w.modelInput.includes(meaning));
  await w.ask(sara, "history-menu", "/share");
  await submit("joined-history", nested("shared-history"));
  assert.ok(w.text().includes(meaning), w.text());
  assert.match(w.text(), /When can we expect it/);
  assert.match(w.text(), /teams.microsoft.com.+message-/);
  await select(w, "outlook", []);
  await w.ask(sara, "revoke-menu", "/share");
  await submit("revoked", nested("shared-history"));
  assert.ok(!w.text().includes(meaning));
  assert.doesNotMatch(w.text(), /outlook.office.com|Review/);
});

test("urgent Outlook alerts stay in the opted-in private chat and respect a refused reservation", async () => {
  const {teamsAlerts} = await import("../src/teams-alerts.ts");
  const w = await world({revision:"pilot",outlook:true});
  await select(w,"outlook",["me"]);
  await optIn(w,{outlook:"true"});
  const {settings} = w.app();
  const to = {actor:sara,tenant,conversation:"private",id:"alert",serviceUrl:"https://example.com/",
    from:{id:sara},bot:{id:appId}};
  settings.models.assessMail = async ({preview})=>({level:"high",evidence:preview});
  const activation = crypto.randomUUID();
  let reservations=0, calls=0;
  const consent = {
    current:async()=>({tenant,actor:sara,mailbox:sara,activation,conversation:to.conversation,
      revision:"one",language:"en" as const,monitoring:true,calls:true,optedIn:true,verifiedPhone:"+15555550101",priorities:[]}),
    reserve:async()=>{ reservations++; return false; },
  };
  const voice = {dial:async()=>{ calls++;return "bad"; },status:async()=>"unknown" as const};
  assert.throws(()=>teamsAlerts(settings,{...to,group:true},activation,consent,voice));
  const monitor=teamsAlerts(settings,to,activation,consent,voice);
  await monitor.activate();
  w.state.destination=(path)=>Response.json({value:[{id:"1",receivedDateTime:new Date(Date.now()+1000).toISOString(),
    bodyPreview:"Please decide today.",webLink:"https://outlook.office.com/mail/1",isDraft:false}],
    "@odata.deltaLink":"https://graph.microsoft.com"+path+"?$deltatoken=next"});
  await monitor.checkPage();
  assert.equal(w.sent.at(-1)?.actor,sara);
  assert.match(w.text(),/Please decide today/);
  assert.equal(reservations,1);
  assert.equal(calls,0);
  w.state.connected.delete(sara);
  await assert.rejects(monitor.checkPage());
});

test("a private Teams question can cite a connected GitHub item alongside Outlook and Teams", async () => {
  const link="https://github.com/team/app/issues/7";
  const w=await world({revision:"pilot",autoGroups:true,invitationAppId:appId,outlook:true,
    github:[{id:"team/app",label:"Application"}],chats:[{id:room,label:"Ops"}]});
  w.state.destination=path=>path==="/repos/team/app/issues/7" ?
    Response.json({html_url:link,number:7,title:"Delivery",body:fact,updated_at:"2026-01-01",state:"open"}) : undefined;
  await select(w,"outlook",["me"]);
  await select(w,"teams",[room]);
  await select(w,"github",["team/app"]);
  await optIn(w,{outlook:"true",teams:"true",github:"true"});
  await w.ask(sara,"assignment");
  await w.ask(sara,"options","can my crew get in on this one pls");
  assert.match(w.text(),/private-brief/);
  await w.ask(sara,"sources-again","show my privacy settings");
  const content=JSON.parse(w.text()).attachments?.[0]?.content;
  const data=content?.body.flatMap((item:any)=>item.actions??[]).find((a:any)=>a.data?.action==="private-brief")?.data;
  assert.ok(data,w.text());
  w.app().settings.models.plan=async brief=>(["outlook","teams"] as const).map(tool=>({
    tool,question:brief.objective,dependencies:[],query:"Delivery"}));
  w.app().settings.models.generate=async (_,pages)=>[{statement:w.state.statement,evidence:1,quote:pages[0]!.text}];
  const submit=(id:string)=>w.post({...w.envelope(sara,id),type:"message",
    value:{...data,repositoryLink:link.replace("team/app","Team/App"),"brief-teams":"true","brief-outlook":"true"}});
  await submit("brief");
  assert.match(w.text(),/github.com/);
  assert.match(w.text(),/outlook.office.com/);
  assert.match(w.text(),/teams.microsoft.com/);
  await select(w,"github",[]);
  await submit("changed");
  assert.doesNotMatch(w.text(),/github.com|outlook.office.com|teams.microsoft.com/);
});

test("private phone pilot uses a fresh choice, caps two high messages at one call and honours stop", async () => {
  const w=await world({revision:"pilot",outlook:true});
  await select(w,"outlook",["me"]);
  await optIn(w,{outlook:"true"});
  const {settings}=w.app();
  const activation=crypto.randomUUID();
  let calls=0, gaps=0;
  settings.models.assessMail=async({preview})=>({level:"high",evidence:preview});
  settings.callPilot={actor:sara,activation,until:Date.now()+8000,verifiedPhone:"+15555550101",
    gap:()=>{gaps++;},voice:{dial:async()=>{calls++;return "test";},status:async()=>"completed"}};
  w.state.destination=path=>path.endsWith("/delta") ? Response.json({
    value:["a","b"].map(id=>({id,receivedDateTime:new Date(Date.now()+500).toISOString(),
      bodyPreview:"Review this now.",webLink:"https://outlook.office.com/mail/"+id,isDraft:false})),
    "@odata.deltaLink":"https://graph.microsoft.com"+path+"?$deltatoken=next"}) : undefined;
  const control=async(id:string,action:string)=>{
    await w.ask(sara,id,"my sources");
    const content=JSON.parse(w.text()).attachments[0].content;
    const controls=content.body.flatMap((item:{actions?:object[]})=>item.actions??[]);
    return controls.find((a:{data:{action:string}})=>a.data.action===action).data;
  };
  const submit=(id:string,value:object)=>w.post({...w.envelope(sara,id),type:"message",value});
  const start=await control("options","start-alerts");
  assert.equal(calls,0);
  await submit("start",start);
  for(let i=0;i<120;i++){
    if((await w.db.query("SELECT 1 FROM inbox_alerts WHERE outcome IN ('review','completed')")).rows.length===2) break;
    await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(calls,1,w.text());
  assert.equal(gaps,0);
  assert.equal((await w.db.query("SELECT 1 FROM inbox_alerts")).rows.length,2);
  await submit("again",start);
  assert.match(w.text(),/starts once/);
  await submit("end",await control("options2","stop-alerts"));
  assert.match(w.text(),/Alerts stopped/);
  assert.deepEqual((await w.db.query("SELECT stopped FROM inbox_call_pilots")).rows,[{stopped:true}]);
});
