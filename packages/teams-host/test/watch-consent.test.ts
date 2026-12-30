import assert from "node:assert/strict";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { calculatePKCECodeChallenge } from "openid-client";
import { watchConsent } from "../src/watch-consent.ts";

const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const origin = "https://diraya.example";
const callback = origin + "/setup/watch";
const login = "https://login.microsoftonline.com/" + tenant;
const graph = "https://graph.microsoft.com";
const pair = await generateKeyPair("RS256");
const otherPair = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(pair.publicKey), kid: "one" };

function fixture(roster = false, lang: "ar" | "en" = "en") {
  const permissions = ["User.Read", "Files.Read.All", ...(roster ? ["Chat.ReadBasic"] : [])];
  const data = {
    claims: {} as Record<string, unknown>, signer: pair.privateKey, issuer: login + "/v2.0",
    scope: permissions.join(" "), refresh: "offline-secret", actor, type: "Member", allowed: true,
    status: 200, exchanges: 0, reads: 0, received: [] as string[],
  };
  let auth: URLSearchParams;
  const request: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init.cache, "no-store");
    const url = String(input);
    if (url === login + "/discovery/v2.0/keys") return Response.json({ keys: [{ ...publicKey, issuer: data.issuer }] });
    if (url === login + "/oauth2/v2.0/token") {
      data.exchanges++;
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("client_id"), appId);
      assert.equal(form.get("client_secret"), "client-secret");
      assert.equal(form.get("redirect_uri"), callback);
      assert.equal(form.get("code"), "private-code");
      assert.equal(form.get("grant_type"), "authorization_code");
      assert.equal(await calculatePKCECodeChallenge(form.get("code_verifier")!), auth.get("code_challenge"));
      const id = await new SignJWT({
        iss: login + "/v2.0", aud: appId, oid: actor, tid: tenant, sub: "subject",
        ver: "2.0", nonce: auth.get("nonce"), ...data.claims,
      }).setProtectedHeader({ alg: "RS256", kid: "one" }).setIssuedAt().setExpirationTime("30m").sign(data.signer);
      return Response.json({
        id_token: id, access_token: "user-secret", token_type: "Bearer", refresh_token: data.refresh,
        scope: data.scope, expires_in: 3600,
      });
    }
    assert.equal(url, graph + "/v1.0/me?$select=id,userType");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer user-secret");
    data.reads++;
    return Response.json({ id: data.actor, userType: data.type }, { status: data.status });
  };
  const app = watchConsent({ origin, appId, secret: "client-secret" }, request);
  const invitation = () => app.issue(tenant, actor, roster, async refresh => {
    data.received.push(refresh);
    return data.allowed;
  }, lang);
  async function begin() {
    const url = invitation();
    assert.equal(new URL(url).origin + new URL(url).pathname, callback);
    assert.ok(!url.includes(tenant) && !url.includes(actor) && !url.includes("secret"));
    const response = await app.handle(new Request(url));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(response.headers.get("cache-control")!, /no-store/);
    const destination = new URL(response.headers.get("location")!);
    assert.equal(destination.origin + destination.pathname, login + "/oauth2/v2.0/authorize");
    auth = destination.searchParams;
    assert.equal(auth.get("scope"), ["openid", "profile", "offline_access", ...permissions.map(x => graph + "/" + x)].join(" "));
    assert.equal(auth.get("redirect_uri"), callback);
    assert.equal(auth.get("response_mode"), "form_post");
    assert.equal(auth.get("response_type"), "code");
    assert.equal(auth.get("prompt"), "consent");
    assert.equal(auth.get("code_challenge_method"), "S256");
    const raw = response.headers.get("set-cookie")!;
    assert.match(raw, /^__Host-diraya-watch=.+; Path=\/; Secure; HttpOnly; SameSite=None; Max-Age=300$/);
    const cookie = raw.split(";")[0]!;
    const state = auth.get("state")!;
    assert.ok(state && auth.get("nonce") && !cookie.includes(state));
    return {
      url, cookie, state,
      submit: (body = new URLSearchParams({ state, code: "private-code" }), value = cookie) =>
        app.handle(new Request("http://internal:3000/setup/watch", { method: "POST", headers: { cookie: value }, body })),
    };
  }
  return { app, data, begin, invitation };
}

async function result(response: Response, status = 403) {
  assert.equal(response.status, status);
  const text = await response.text();
  assert.doesNotMatch(JSON.stringify([...response.headers]) + text, /secret|private-code|Bearer|refresh_token/);
  assert.match(response.headers.get("cache-control")!, /no-store/);
  assert.match(response.headers.get("set-cookie")!, /Max-Age=0/);
  return text;
}

test("one private consent link binds one employee, browser and grant, with roster access only when needed", async () => {
  for (const roster of [false, true]) {
    const { begin, app, data } = fixture(roster, roster ? "ar" : "en");
    const { url, submit } = await begin();
    await result(await app.handle(new Request(url)));
    if (roster) {
      data.scope = "User.Read Files.Read.All " + graph + "/Chat.ReadBasic";
      data.issuer = login.replace(tenant, "{tenantid}") + "/v2.0";
    }
    const responses = await Promise.all([submit(), submit()]);
    assert.deepEqual(responses.map(r => r.status), [200, 403]);
    assert.match(await result(responses[0]!, 200), roster ? /متابعة التغييرات/ : /Watch changes/);
    await result(responses[1]!);
    assert.deepEqual(data.received, ["offline-secret"]);
    assert.equal(data.exchanges, 1);
    assert.equal(data.reads, 1);
  }
});

test("invalid or expired browser handoffs cannot be exchanged", async t => {
  const { app, data, invitation, begin } = fixture();
  const first = await begin();
  await result(await first.submit(undefined, ""));
  await result(await first.submit(new URLSearchParams({ state: "wrong", code: "private-code" })));
  await result(await first.submit());
  const second = await begin();
  const repeated = new URLSearchParams({ state: second.state, code: "private-code" });
  repeated.append("state", second.state);
  await result(await second.submit(repeated));
  const cancelled = await begin();
  await result(await cancelled.submit(new URLSearchParams({ state: cancelled.state, error: "access_denied" })));
  const oversized = await begin();
  await result(await oversized.submit(new URLSearchParams({ state: oversized.state, code: "x".repeat(16385) })));
  const old = await begin();
  const unclaimed = invitation();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 301000 });
  await result(await app.handle(new Request(unclaimed)));
  await result(await old.submit());
  assert.equal(data.exchanges, 0);
  assert.deepEqual(data.received, []);
});

test("wrong employee, directory, app, nonce, signature, missing scope or refresh credential stops consent", async () => {
  for (const claims of [
    { tid: other }, { oid: other }, { aud: other }, { azp: other }, { iss: "https://other.example" },
    { nonce: "different" }, { acct: 1 }, { idp: "live.com" },
  ]) {
    const { begin, data } = fixture();
    data.claims = claims;
    await result(await (await begin()).submit());
    assert.equal(data.reads, 0);
    assert.deepEqual(data.received, []);
  }
  for (const change of [
    { scope: "Files.Read.All Chat.ReadBasic" }, { scope: "User.Read Chat.ReadBasic" },
    { scope: "User.Read Files.Read.All" }, { refresh: "" }, { signer: otherPair.privateKey },
    { issuer: login.replace(tenant, other) + "/v2.0" },
  ]) {
    const { begin, data } = fixture(true);
    Object.assign(data, change);
    await result(await (await begin()).submit());
    assert.equal(data.reads, 0);
    assert.deepEqual(data.received, []);
  }
});

test("both the current Graph identity and the application's current policy must confirm consent", async () => {
  for (const change of [{ type: "Guest" }, { actor: other }, { status: 403 }, { allowed: false }]) {
    const { begin, data } = fixture(false, "ar");
    Object.assign(data, change);
    const { submit } = await begin();
    assert.match(await result(await submit()), /تعذّر/);
    await result(await submit());
    assert.equal(data.exchanges, 1);
    assert.equal(data.reads, 1);
    assert.equal(data.received.length, "allowed" in change ? 1 : 0);
  }
});
