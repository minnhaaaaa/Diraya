import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { calculatePKCECodeChallenge } from "openid-client";
import { enrolAuth } from "../src/enrol-auth.ts";

const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const admin = "62e90394-69f5-4237-9190-012177145e10";
const origin = "https://diraya.example";
const callback = origin + "/setup/microsoft";
const login = "https://login.microsoftonline.com/organizations";
const issuer = "https://login.microsoftonline.com/{tenantid}/v2.0";
const graph = "https://graph.microsoft.com";
const settings = { origin, appId, secret: "test-only" };
const key = await generateKeyPair("RS256");
const unknown = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(key.publicKey), kid: "one", issuer };

// Only HTTP is simulated. Exercise discovery, PKCE, the token exchange, JWT
// verification and Entra's per-key issuer rules with fresh ephemeral signing keys.
function setup(firstRun?: Parameters<typeof enrolAuth>[2], setupTenant?: string) {
  const login = "https://login.microsoftonline.com/" + (setupTenant ?? "organizations");
  const data = {
    claims: {} as Record<string, unknown>, key: { ...publicKey }, signer: key.privateKey,
    user: actor, userType: "Member", status: 200, exchanges: 0, reads: 0, pkce: false,
    scope: "openid profile User.Read Sites.Read.All Files.Read.All",
    endpoint: login + "/oauth2/v2.0/token",
  };
  let auth: URLSearchParams;
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    assert.equal(init?.redirect, "error");
    if (url === login + "/v2.0/.well-known/openid-configuration")
      return Response.json({
        issuer: setupTenant ? issuer.replace("{tenantid}", setupTenant) : issuer, authorization_endpoint: login + "/oauth2/v2.0/authorize",
        token_endpoint: data.endpoint, jwks_uri: login + "/discovery/v2.0/keys",
      });
    if (url === login + "/discovery/v2.0/keys") return Response.json({ keys: [data.key] });
    if (url === login + "/oauth2/v2.0/token") {
      data.exchanges++;
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("client_secret"), settings.secret);
      assert.equal(form.get("redirect_uri"), callback);
      assert.equal(form.get("grant_type"), "authorization_code");
      data.pkce = await calculatePKCECodeChallenge(form.get("code_verifier")!) === auth.get("code_challenge");
      const id = await new SignJWT({
        iss: issuer.replace("{tenantid}", tenant), ver: "2.0", aud: appId, sub: "subject",
        tid: tenant, oid: actor, wids: [admin], nonce: auth.get("nonce"), ...data.claims,
      }).setProtectedHeader({ alg: "RS256", kid: "one" }).setIssuedAt().setExpirationTime("30m").sign(data.signer);
      return Response.json({
        token_type: "Bearer", id_token: id, scope: data.scope, access_token: "admin-access", expires_in: 3600,
      });
    }
    assert.equal(url, graph + "/v1.0/me?$select=id,userType");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer admin-access");
    data.reads++;
    return Response.json({ id: data.user, userType: data.userType }, { status: data.status });
  };
  const app = enrolAuth({ ...settings, setupTenant }, request, firstRun);
  async function begin(query = "") {
    const response = await app.signIn(new Request("http://internal:3000/setup/microsoft" + query));
    const url = new URL(response.headers.get("location")!);
    assert.equal(url.origin + url.pathname, login + "/oauth2/v2.0/authorize");
    auth = url.searchParams;
    assert.equal(auth.get("redirect_uri"), callback);
    assert.equal(auth.get("response_mode"), "form_post");
    assert.equal(auth.get("code_challenge_method"), "S256");
    assert.equal(auth.get("scope"), "openid profile " + graph + "/User.Read " + graph + "/Sites.Read.All " + graph + "/Files.Read.All");
    const raw = response.headers.get("set-cookie")!;
    assert.match(raw, /Secure; HttpOnly; Path=\/; SameSite=None; Max-Age=300/);
    const cookie = raw.split(";")[0]!;
    const state = auth.get("state")!;
    assert.ok(state && auth.get("nonce") && !cookie.includes(state));
    return (secret = cookie, form = new URLSearchParams({ state, code: "test-code" })) =>
      app.signIn(new Request(callback, { method: "POST", headers: { cookie: secret }, body: form }));
  }
  async function signIn(query = "") {
    const response = await (await begin(query))();
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), origin + "/setup" + query);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const raw = response.headers.getSetCookie().find((v) => v.startsWith("__Host-diraya-admin="))!;
    assert.match(raw, /Secure; HttpOnly; Path=\/; SameSite=Lax; Max-Age=600/);
    assert.doesNotMatch(raw, /admin-access|test-code|test-only/);
    return new Headers({ cookie: raw.split(";")[0]! });
  }
  return { app, data, begin, signIn };
}

function denied(response: Response) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), origin + "/setup?result=auth");
  assert.doesNotMatch(JSON.stringify([...response.headers]), /__Host-diraya-admin=|admin-access|test-code|test-only/);
}

test("a single-directory pilot uses its own sign-in endpoint and refuses another organisation", async () => {
  const { app, data, begin, signIn } = setup(undefined, tenant);
  assert.equal((await app.session(await signIn()))?.tenant, tenant);
  data.claims = { tid: other, iss: issuer.replace("{tenantid}", other) };
  denied(await (await begin())());
  assert.throws(() => setup(undefined, "organizations"));
});

test("verified member Global Administrators in distinct tenants get separate setup sessions", async () => {
  const { app, data, signIn } = setup();
  const first = await signIn("?lang=ar");
  assert.ok(data.pkce);
  data.claims = { tid: other, iss: issuer.replace("{tenantid}", other), acct: "0" };
  const second = await signIn();
  const session = await app.session(first);
  assert.ok(session?.csrf);
  assert.deepEqual(session, { actor, tenant, access: "admin-access", csrf: session.csrf });
  const next = await app.session(second);
  assert.equal(next?.tenant, other);
  assert.notEqual(session.csrf, next.csrf);
  assert.equal(await app.session(new Headers({ "x-admin": actor, "x-tenant": tenant })), null);
  assert.equal(await app.session(new Headers({ cookie: first.get("cookie")!, origin: "https://other.example" })), null);
  data.userType = "Guest";
  assert.equal(await app.session(first), null);
  data.userType = "Member";
  data.user = other;
  assert.equal(await app.session(first), null);
  data.user = actor;
  data.status = 401;
  assert.equal(await app.session(first), null);
});

test("reject wrong scope, wrong signature, tenant-mismatched keys or claims, personal accounts and non-admins", async () => {
  const personal = "9188040d-6c67-4c5b-b112-36a304b66dad";
  for (const claims of [
    { tid: other }, { tid: personal, iss: issuer.replace("{tenantid}", personal) }, { idp: "live.com" },
    { iss: "https://other.example" }, { aud: other }, { nonce: "bad" }, { azp: other }, { acct: "1" },
    { oid: "not-a-guid" }, { wids: [] }, { wids: admin }, { roles: [admin], wids: undefined },
  ]) {
    const { begin, data } = setup();
    data.claims = claims;
    denied(await (await begin())());
    assert.equal(data.reads, 0);
  }
  const mismatched = setup();
  mismatched.data.key.issuer = issuer.replace("{tenantid}", other);
  denied(await (await mismatched.begin())());
  const badSignature = setup();
  badSignature.data.signer = unknown.privateKey;
  denied(await (await badSignature.begin())());
  const missingScope = setup();
  missingScope.data.scope = "openid profile User.Read";
  denied(await (await missingScope.begin())());
});

test("even signed role claims require a live Graph member matching this user", async () => {
  const { data, begin } = setup();
  data.userType = "Guest";
  denied(await (await begin())());
  data.userType = "Member";
  data.user = other;
  denied(await (await begin())());
  data.user = actor;
  data.status = 403;
  denied(await (await begin())());
  assert.equal(data.reads, 3);
});

test("reject spoofed discovery endpoints and bind a one-time callback to this browser and state", async () => {
  const { app, data, begin } = setup();
  data.endpoint = "https://other.example/token";
  denied(await app.signIn(new Request(callback)));
  data.endpoint = login + "/oauth2/v2.0/token";
  const first = await begin();
  denied(await first(""));
  denied(await first(undefined, new URLSearchParams({ state: "bad", code: "test-code" })));
  denied(await first());
  assert.equal(data.exchanges, 0);
  const finish = await begin();
  assert.equal((await finish()).headers.get("location"), origin + "/setup");
  denied(await finish());
  assert.equal(data.exchanges, 1);
});

test("sign out only with valid CSRF and origin, reject replaced sessions", async () => {
  const { app, signIn } = setup();
  const old = await signIn();
  const headers = await signIn();
  assert.equal(await app.session(old), null);
  const { csrf } = (await app.session(headers))!;
  function signOut(source: string, token: string) {
    return app.signOut(new Request(origin + "/setup/logout", {
      method: "POST", headers: { origin: source, cookie: headers.get("cookie")! },
      body: new URLSearchParams({ csrf: token }),
    }));
  }
  assert.equal((await signOut("https://other.example", csrf)).status, 403);
  assert.equal((await signOut(origin, "bad")).status, 403);
  assert.equal((await signOut(origin, csrf)).status, 303);
  assert.equal(await app.session(headers), null);
});

test("first sign-in can continue only to consent for the verified tenant, with setup session intact", async () => {
  const destination = "https://login.microsoftonline.com/" + tenant + "/v2.0/adminconsent?state=one";
  let csrf = "";
  const { app, begin } = setup(async (session, lang) => {
    assert.equal(lang, "ar");
    assert.equal(session.tenant, tenant);
    csrf = session.csrf;
    return destination;
  });
  const response = await (await begin("?lang=ar"))();
  assert.equal(response.headers.get("location"), destination);
  const cookie = response.headers.getSetCookie().find((v) => v.startsWith("__Host-diraya-admin="))!.split(";")[0]!;
  assert.equal((await app.session(new Headers({ cookie })))?.csrf, csrf);
  const mismatched = setup(async () => destination.replace(tenant, other));
  denied(await (await mismatched.begin())());
});


test("the setup login opens only that directory's source panel and sign-out closes both", async () => {
  const { sourceAdmin } = await import("../src/admin.ts");
  const { app, signIn } = setup();
  const headers = await signIn();
  let member = true;
  const panel = (tenant: string) => sourceAdmin({
    ...settings, tenant, directory: app.admin, directoryAdmin: async () => member,
    admins: new Set(), libraries: [], service: async () => { throw new Error("Unexpected service request"); },
  });
  const source = panel(tenant);
  const opened = await source.adminSession(headers);
  assert.ok(opened);
  assert.equal(await panel(other).adminSession(headers), null);
  const verified = await source.admin.verify(opened.session);
  assert.ok(verified && await verified.current());
  assert.equal(await source.admin.authorize({tenant,actor}), true);
  member = false;
  assert.equal(await source.admin.authorize({tenant,actor}), false);
  const { csrf } = (await app.session(headers))!;
  headers.set("origin", origin);
  await app.signOut(new Request(origin + "/setup/settings", {
    method: "POST", headers, body: new URLSearchParams({ csrf }),
  }));
  assert.equal(await verified.current(), false);
  assert.equal(await source.adminSession(headers), null);
});
