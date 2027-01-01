import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { calculatePKCECodeChallenge } from "openid-client";
import { routeApplications } from "../src/routing.ts";
import type { Application } from "@diraya/company-brain";
import { sourceAdmin } from "../src/admin.ts";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { productionMicrosoft365 } from "@diraya/company-brain";
import { application } from "../../company-brain/src/application-server.ts";
import { createHost, readSettings } from "../src/production.ts";

// No tenant, provider or database traffic. Exercise the actual code exchange and signature checks.
const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const origin = "https://diraya.example";
const callback = origin + "/admin/sign-in";
const issuer = "https://login.microsoftonline.com/" + tenant;
const host = "unit.sharepoint.com";
const keys = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(keys.publicKey), kid: "one" };

const env = {
  DIRAYA_TENANT_ID: tenant, DIRAYA_APP_ID: appId, DIRAYA_EMPLOYEES: actor,
  DIRAYA_APP_SECRET: "test-only", DIRAYA_RETENTION_DAYS: "7", DIRAYA_MODEL_PROVIDER: "gemini",
  DIRAYA_MODEL: "gemini-offline", DIRAYA_MODEL_API_KEY: "test-only",
};

function setup(directory = tenant, policy?: Parameters<typeof sourceAdmin>[0]["policy"],
  available?: Parameters<typeof sourceAdmin>[0]["available"]) {
  const issuer = "https://login.microsoftonline.com/" + directory;
  const state = {
    claims: {} as Record<string, unknown>, user: "subject", serviceStatus: 200,
    delegatedStatus: 200, host, exchanges: 0, serviceChecks: 0, verifiedPKCE: false,
  };
  let auth: URLSearchParams;
  const admins = new Set([actor]);
  const request: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    assert.equal(options?.redirect, "error");
    if (url.href === issuer + "/discovery/v2.0/keys") return Response.json({ keys: [publicKey] });
    if (url.href === issuer + "/oauth2/v2.0/token") {
      const form = new URLSearchParams(String(options.body));
      if (form.get("grant_type") === "client_credentials")
        return Response.json({ access_token: "service-access", expires_in: 600 });
      state.exchanges++;
      assert.equal(form.get("client_secret"), "test-only");
      assert.equal(form.get("redirect_uri"), callback);
      assert.equal(form.get("grant_type"), "authorization_code");
      state.verifiedPKCE = await calculatePKCECodeChallenge(form.get("code_verifier")!) === auth.get("code_challenge");
      const id = await new SignJWT({
        tid: directory, oid: actor, iss: issuer + "/v2.0", sub: "subject", aud: appId,
        nonce: auth.get("nonce"), ...state.claims,
      }).setProtectedHeader({ alg: "RS256", kid: "one" }).setIssuedAt().setExpirationTime("10m").sign(keys.privateKey);
      return Response.json({
        token_type: "Bearer", access_token: "admin-access", scope: "openid profile Files.Read.All",
        id_token: id, expires_in: 600,
      });
    }
    assert.equal(url.origin, "https://graph.microsoft.com");
    const authHeader = new Headers(options?.headers).get("authorization");
    if (url.pathname === "/oidc/userinfo") {
      assert.equal(authHeader, "Bearer admin-access");
      return Response.json({ sub: state.user });
    }
    if (url.pathname === "/v1.0/drives/approved") {
      assert.equal(authHeader, "Bearer admin-access");
      return Response.json({ id: "approved", name: "Library", webUrl: "https://" + state.host + "/docs",
        driveType: "documentLibrary" }, { status: state.delegatedStatus });
    }
    assert.equal(url.pathname, "/v1.0/drives/approved/root");
    assert.equal(authHeader, "Bearer service-access");
    state.serviceChecks++;
    return Response.json({ id: "root", folder: {}, webUrl: "https://" + host + "/docs" }, { status: state.serviceStatus });
  };
  const app = sourceAdmin({
    tenant:directory, appId, admins, origin, policy, available, secret: "test-only", libraries: [{ drive: "approved", host }],
    service: async () => "service-access",
  }, request);
  async function begin(signIn: NonNullable<Application["adminSignIn"]> = app.adminSignIn, query = "") {
    const response = await signIn(new Request("http://internal:3000/admin/sign-in"+query));
    const url = new URL(response.headers.get("location")!);
    assert.equal(url.origin + url.pathname, issuer + "/oauth2/v2.0/authorize");
    auth = url.searchParams;
    assert.equal(auth.get("redirect_uri"), callback);
    assert.equal(auth.get("response_mode"), "form_post");
    assert.equal(auth.get("code_challenge_method"), "S256");
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    return (value = auth.get("state")!) => signIn(new Request("http://internal:3000/admin/sign-in", {
      method: "POST", headers: { cookie }, body: new URLSearchParams({ code: "one-use", state: value }),
    }));
  }
  return { ...app, begin, state, admins, request };
}

test("admin login binds the browser, tenant, application, nonce and administrator before granting a session", async () => {
  const app = setup();
  const first = await app.begin();
  assert.equal((await first("mismatched")).status, 403);
  assert.equal((await first()).status, 403);
  assert.equal(app.state.exchanges, 0);
  for (const claims of [{ tid: appId }, { aud: actor }, { oid: tenant }, { nonce: "wrong" }, { iss: origin }]) {
    app.state.claims = claims;
    assert.equal((await (await app.begin())()).status, 403);
  }
  assert.equal(app.state.verifiedPKCE, true);
  assert.equal(await app.adminSession(new Headers({ "x-ms-client-principal-id": actor })), null);
});

test("admin source options expose approved units only, without employee access or directory lookups", async () => {
  const chats = [{ id: "19:group@thread.v2", label: "Chat" }];
  const channels = [{ id: appId + ":19:updates@thread.tacv2", label: "Updates" }];
  const slack = [{ id: "T12:C12", label: "Public" }];
  const github = [{ id: "sample/handbook", label: "Handbook" }];
  const policy = { revision: "1", teamsMeetings: true, gmail: true, gmailDomain: "work.example", chats, channels, slack, github };
  const unavailable = setup(tenant, policy, source => source === "teamsChannels");
  assert.equal(unavailable.admin.connectors.teamsMeetings, undefined);
  assert.equal(unavailable.admin.connectors.gmail, undefined);
  assert.equal(unavailable.admin.connectors.slack, undefined);
  assert.equal(unavailable.admin.connectors.github, undefined);
  assert.ok(unavailable.admin.connectors.teamsChannels);
  const personal = setup(tenant, { revision: "2", personalChats: true });
  assert.equal((await (await personal.begin())()).status, 303);
  assert.equal(personal.admin.connectors.teamsMeetings, undefined);
  assert.deepEqual(await personal.admin.connectors.teams!.inspect({ tenant, actor }), {
    state: "granted", options: [{ id: "employee-chats", label: "Each employee’s own Teams chats, including meeting chats when both sources are enabled" }],
  });
  const app = setup(tenant, policy);
  const { connectors } = app.admin;
  assert.equal(connectors.outlook, undefined);
  assert.deepEqual(await connectors.gmail!.inspect({ tenant, actor }), { state: "restricted" });
  assert.equal((await (await app.begin())()).status, 303);
  for (const [source, options] of [["teams", chats], ["teamsChannels", channels], ["slack", slack], ["github", github],
    ["teamsMeetings", [{ id: "me", label: "Each employee’s Teams meetings and available attendance reports" }]],
    ["gmail", [{ id: "me", label: "Each employee’s own mailbox" }]]] as const) {
    assert.deepEqual(await connectors[source]!.inspect({ tenant: actor, actor }), { state: "restricted" });
    assert.deepEqual(await connectors[source]!.inspect({ tenant, actor }), { state: "granted", options });
  }
  app.admins.clear();
  assert.deepEqual(await connectors.teamsChannels!.inspect({ tenant, actor }), { state: "restricted" });
  assert.equal(app.state.serviceChecks, 0);
});

test("admin sessions expose only registered libraries visible to both identities and stop on revocation", async () => {
  const app = setup();
  const finish = await app.begin();
  const result = await finish();
  assert.equal(result.status, 303);
  assert.equal(result.headers.get("location"), origin + "/admin/sources");
  assert.equal((await finish()).status, 403);
  const cookie = result.headers.getSetCookie().find((line) => line.startsWith("__Host-diraya-admin="))!;
  assert.match(cookie, /Secure; HttpOnly; Path=\/; SameSite=Lax/);
  assert.doesNotMatch(cookie, /admin-access|test-only/);
  const headers = new Headers({ cookie: cookie.split(";")[0]!, "accept-language": "ar-AE" });
  const session = await app.adminSession(headers);
  assert.equal(session?.language, "ar");
  const who = await app.admin.verify(session!.session);
  assert.ok(who && await who.current());
  const inspect = () => app.admin.connectors.sharepoint!.inspect(who);
  assert.deepEqual(await inspect(), { state: "granted", options: [{ id: "approved", label: "Library · /docs" }] });
  app.state.delegatedStatus = 403;
  assert.deepEqual(await inspect(), { state: "granted", options: [] });
  assert.equal(app.state.serviceChecks, 1);
  app.state.delegatedStatus = 200;
  app.state.serviceStatus = 404;
  assert.deepEqual(await inspect(), { state: "granted", options: [] });
  app.state.host = "wrong.sharepoint.com";
  await assert.rejects(inspect(), /origin/);
  headers.set("origin", "https://other.example");
  assert.equal(await app.adminSession(headers), null);
  headers.delete("origin");
  app.state.user = "different-subject";
  await assert.rejects(app.adminSession(headers));
  app.admins.clear();
  assert.equal(await who.current(), false);
  assert.equal(await app.adminSession(headers), null);
});

test("admin configuration requires both an exact HTTPS origin and separate administrator IDs", () => {
  assert.equal(readSettings(env).administration, null);
  assert.throws(() => readSettings({ ...env, DIRAYA_ADMIN_ORIGIN: origin }), /DIRAYA_SOURCE_ADMINS/);
  const admin = { ...env, DIRAYA_SOURCE_ADMINS: actor };
  for (const value of ["", "http://bad.example", origin + "/elsewhere", origin + "?code=test"]) {
    assert.throws(() => readSettings({ ...admin, DIRAYA_ADMIN_ORIGIN: value }), /DIRAYA_ADMIN_ORIGIN/);
  }
  assert.ok(readSettings({ ...admin, DIRAYA_ADMIN_ORIGIN: origin }).administration?.admins.has(actor));
});

test("upgrading the employee allowlist preserves old selections and never opts an employee in", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE assignments(tenant text,id uuid,PRIMARY KEY(tenant,id));
    CREATE TABLE teams_personal_choices(
      enabled text[] CHECK (enabled <@ ARRAY['teams','teamsChannels','outlook','gmail','slack']),
      offered text[] CHECK (offered <@ ARRAY['teams','teamsChannels','outlook','gmail','slack'])
    );
    INSERT INTO teams_personal_choices VALUES ('{teams}', '{teams,outlook}');`);
  const sql = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await db.exec(sql);
  await db.exec(sql);
  assert.deepEqual((await db.query("SELECT * FROM teams_personal_choices")).rows,
    [{ enabled: ["teams"], offered: ["teams", "outlook"], connections: {} }]);
  await assert.rejects(db.exec("UPDATE teams_personal_choices SET connections='[]'"), { code: "23514" });
  await db.exec("UPDATE teams_personal_choices SET offered='{teamsMeetings,github}', enabled='{teamsMeetings,github}'");
  for (const column of ["offered", "enabled"])
    await assert.rejects(db.exec("UPDATE teams_personal_choices SET " + column + "='{unknown}'"), { code: "23514" });
});

test("the production host persists a permitted selection, hides credentials and rejects a revoked session", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
  const profile = {
    tenant, primary: "approved", libraries: [{ drive: "approved", host }],
    operations: ["sync", "index", "read", "generate"],
    limits: { revision: "trial", tools: ["search"], maxSteps: 3, parallelism: 1, maxModelCalls: 12, allowIntake: true },
    workers: { librariesMs: 1000 },
  };
  const app = setup();
  t.mock.method(globalThis, "fetch", app.request);
  const settings = {
    ...env, DIRAYA_ORGANISATION: JSON.stringify(profile),
    DIRAYA_ADMIN_ORIGIN: origin, DIRAYA_SOURCE_ADMINS: actor,
  };
  const deployment = await createHost("application", db, settings);
  const service = await productionMicrosoft365(db, profile, deployment.host);
  const web = application(db, service, deployment, async () => {});
  t.after(() => web.stop());
  const login = await (await app.begin(web.api.adminSignIn!))();
  assert.equal(login.status, 303);
  const cookie = login.headers.getSetCookie().find((line) => line.startsWith("__Host-diraya-admin="))!;
  const headers = new Headers({ cookie: cookie.split(";")[0]!, origin, "accept-language": "ar" });
  const panel = await web.api.sources(headers);
  assert.ok(panel && panel.result.kind === "list");
  assert.equal(panel.language, "ar");
  assert.doesNotMatch(JSON.stringify(panel), /admin-access|service-access|test-only/);
  const sharepoint = panel.result.rows.find((row) => row.source === "sharepoint")!;
  assert.deepEqual(sharepoint.options.map((row) => row.id), ["approved"]);
  assert.ok(panel.result.rows.filter((r) => r.source !== "sharepoint").every((r) => r.status === "unavailable"));
  const save = (drive: string) => web.api.sources(headers, {
    admin: panel.admin,
    command: { action: "save", source: "sharepoint", resources: [drive], revision: sharepoint.revision },
  });
  assert.equal(await save("outside"), null);
  app.state.serviceStatus = 403;
  assert.equal(await save("approved"), null);
  app.state.serviceStatus = 200;
  const result = await save("approved");
  assert.ok(result && result.result.kind === "list");
  const row = result.result.rows.find((r) => r.source === "sharepoint")!;
  assert.equal(row.status, "syncing");
  assert.deepEqual(row.selected, ["approved"]);
  app.state.user = "another-subject";
  assert.equal(await web.api.sources(headers), null);
  assert.equal(await web.api.sources(headers, {
    admin: panel.admin, command: { action: "disconnect", source: "sharepoint", revision: row.revision },
  }), null);
  assert.deepEqual((await db.query("SELECT drive FROM brain_sources")).rows, [{ drive: "approved" }]);
  const policy = {revision:"pilot",outlook:true,chats:[{id:"room",label:"Permitted chat"}]};
  const configured = await createHost("application", db, {...settings,DIRAYA_TEAMS_POLICY:JSON.stringify(policy)});
  const connectors = configured.host.admin!.connectors;
  const admin = {tenant,actor};
  assert.deepEqual(await connectors.teams!.inspect(admin),{state:"restricted"});
  app.state.user = "subject";
  const second = await (await app.begin(configured.adminSignIn!))();
  assert.equal(second.status,303);
  assert.deepEqual(await connectors.teams!.inspect(admin), {state:"granted",options:policy.chats});
  assert.deepEqual(await connectors.outlook!.inspect(admin), {state:"granted",
    options:[{id:"me",label:"Each employee’s own mailbox"}]});
  const offline = {...settings,DIRAYA_ORGANISATION:JSON.stringify({...profile,
    limits:{...profile.limits,maxReplans:1},workers:{assignmentsMs:1000}}),
    DIRAYA_TEAMS_POLICY:JSON.stringify({...policy,background:{actors:[actor],until:"2027-01-20T10:00:00Z"}})};
  await assert.rejects(createHost("worker",db,offline),/DIRAYA_BACKGROUND_GRANTS/);
  const granted = {...offline,DIRAYA_BACKGROUND_GRANTS:JSON.stringify({[actor]:"offline"})};
  await assert.rejects(createHost("application",db,granted),/Unexpected worker credentials/);
  assert.ok((await createHost("worker",db,granted)).host.teams.authorizeBackground);
  const worker = await createHost("worker", db, settings);
  assert.equal(worker.adminSession, undefined);
  assert.equal(worker.host.admin, undefined);
  assert.equal(worker.receive, undefined);
});

test("multi-tenant admin uses the signed-in directory for every source action and rejects swapped cookies", async () => {
  const other = "55555555-5555-4555-8555-555555555555";
  const left = setup(), right = setup(other);
  const visits: string[] = [];
  function route(app: ReturnType<typeof setup>, healthy: boolean): Application {
    return {
      ready: async () => healthy,
      personal: async () => 401,
      adminSignIn: app.adminSignIn,
      async sources(headers) {
        const current = await app.adminSession(headers);
        if (!current) return null;
        const who = await app.admin.verify(current.session);
        if (!who) return null;
        visits.push(who.tenant);
        return {admin:who,language:current.language,result:{kind:"list",rows:[]}};
      }
    };
  }
  const router = routeApplications(new Map([[tenant,route(left,false)],[other,route(right,true)]]));
  assert.equal(await router.ready(),true);
  const signIn = router.adminSignIn!;
  for (const q of ["", "?tenant="+actor, "?tenant="+other+"&tenant="+tenant]) {
    assert.equal((await signIn(new Request(callback+q))).status,403);
  }
  const login = async (app: ReturnType<typeof setup>, id:string) => {
    const response = await (await app.begin(signIn,"?tenant="+id))();
    assert.equal(response.status,303);
    return response.headers.getSetCookie().find(c=>c.startsWith("__Host-diraya-admin="))!.split(";")[0]!;
  };
  const first = await login(left, tenant);
  const second = await login(right, other);
  const headers = (cookie:string)=>new Headers({cookie,"x-tenant-id":other});
  assert.equal((await router.sources(headers(first)))?.admin.tenant,tenant);
  assert.equal((await router.sources(headers(second)))?.admin.tenant,other);
  assert.equal(await router.sources(headers(first),{admin:{actor,tenant:other},command:{action:"list"}}),null);
  assert.equal(await router.sources(headers(first.replace(tenant,other))),null);
  assert.equal(await router.sources(headers(first+"; "+second)),null);
  left.admins.clear();
  assert.equal(await router.sources(headers(first)),null);
  assert.equal((await router.sources(headers(second)))?.admin.tenant,other);
  assert.deepEqual(visits,[tenant,other,other]);
});

test("self-service meeting selection survives startup and never connects the employee", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await db.exec(await readFile(new URL(file, import.meta.url), "utf8"));
  const app = setup();
  t.mock.method(globalThis, "fetch", async (input: string, options: RequestInit) => {
    if (String(input).startsWith("https://graph.microsoft.com/v1.0/users/" + actor + "?"))
      return Response.json({ id: actor, userType: "Member", accountEnabled: true, userPrincipalName: "admin@example.org" });
    return app.request(input, options);
  });
  const { organisationSettings } = await import("../../company-brain/src/fleet.ts");
  const { enrolWork } = await import("../src/enrol-work.ts");
  const template: Parameters<typeof organisationSettings>[2] = {
    operations: ["sync", "index", "read", "generate"],
    limits: { revision: "test", tools: ["search","teamsMeetings"], maxSteps: 2, parallelism: 1, maxModelCalls: 12, allowIntake: true },
    workers: { librariesMs: 1000 },
  };
  const directory = { tenant, actor, subject: "user", access: "admin-access", csrf: "csrf", until: Date.now() + 30000 };
  const config: Parameters<typeof organisationSettings>[0] = {
    drive: "approved", host, employees: [{id: actor, upn: "admin@example.org"}], audience: "selected", actor,
    retentionDays: "7", model: "gemini-offline", provider: "gemini", apiKey: "test-only",
    site: "https://" + host, indexRequested: false,
  };
  const context = { ...config, tenant, version: 1, access: directory.access, service: "service-access" };
  const direct = JSON.stringify({ autoGroups: true, directInvitations: true });
  await assert.rejects(enrolWork(direct, template, context, app.request));
  await assert.rejects(enrolWork(JSON.stringify({ autoGroups: true, invitationAppId: tenant }), template, context, app.request));
  await assert.rejects(enrolWork(JSON.stringify({ autoGroups: true, pairMail: ["gmail"] }), template, context, app.request));
  const approved = await enrolWork(direct, template, { ...context, catalog: async () => tenant }, app.request);
  assert.equal(approved?.options.directInvitations, true);
  assert.equal(Reflect.get(approved!.policy, "invitationAppId"), tenant);
  config.work = await enrolWork('{"teamsMeetings":true}', template, {
    ...config, tenant, version: 1, access: directory.access, service: "service-access",
  }, app.request);
  const settings = {
    ...env, ...organisationSettings(config, tenant, template),
    DIRAYA_ADMIN_ORIGIN: origin, DIRAYA_SOURCE_ADMINS: actor,
  };
  const deployment = await createHost("application", db, settings, async () => true, {
    resolve: async () => directory, active: () => directory,
  });
  const service = await productionMicrosoft365(db, JSON.parse(settings.DIRAYA_ORGANISATION), deployment.host);
  const web = application(db, service, deployment, async () => {});
  t.after(() => web.stop());
  const headers = new Headers({ origin });
  const panel = await web.api.sources(headers);
  assert.ok(panel && panel.result.kind === "list");
  const meetings = panel.result.rows.find(r => r.source === "teamsMeetings")!;
  assert.deepEqual(meetings.options.map(o => o.id), ["me"]);
  assert.equal(meetings.active, false);
  const save = (id: string) => web.api.sources(headers, {
    admin: panel.admin, command: { action: "save", source: "teamsMeetings", revision: meetings.revision, resources: [id] },
  });
  assert.equal(await save("another-user"), null);
  const saved = await save("me");
  assert.ok(saved && saved.result.kind === "list");
  assert.deepEqual(saved.result.rows.find(r => r.source === "teamsMeetings")?.selected, ["me"]);
  assert.equal(saved.result.rows.find(r => r.source === "teams")?.status, "unavailable");
  assert.equal((await db.query("SELECT 1 FROM teams_personal_choices")).rows.length, 0);
});
