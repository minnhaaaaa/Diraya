import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "../src/activity.ts";
import { botOAuth } from "../src/bot-oauth.ts";

const app = "22222222-2222-4222-8222-222222222222";
const connection = "Diraya trial";
const origin = "https://token.botframework.com";
const to: Address = {
  tenant: "directory", id: "activity", actor: "employee",
  from: { id: "29:user+&/=", name: "موظف" }, bot: { id: "28:" + app },
  conversation: "personal-chat", serviceUrl: "https://teams.example/test/",
};
const signInLink = origin + "/api/oauth/signin?state=private";
const tokenExchangeResource = { id: "opaque+/=id", uri: "api://botid-" + app, providerId: "AAD" };
const tokenPostResource = { sasUrl: origin + "/api/token?sig=private" };
const resource = { signInLink, tokenExchangeResource, tokenPostResource };
const grant = { token: "employee-access", channelId: "msteams", connectionName: connection };

function client(reply: () => Response) {
  const requests: { url: URL; init: RequestInit }[] = [];
  const api = botOAuth(app, connection, async () => "bot-bearer", async (input, init) => {
    requests.push({ url: new URL(String(input)), init: init! });
    return reply();
  });
  return { api, requests };
}

test("resource binds the exact Teams account, conversation and locale through standard base64 state", async () => {
  const { api, requests } = client(() => Response.json({ ...resource, ignore: "private" }));
  assert.equal(api.connectionName, connection);
  for (const group of [false, true]) {
    const address = group ? { ...to, conversation: "group-chat", group: true as const } : to;
    assert.deepEqual(await api.resource(address, "ar"), resource);
    const { url, init } = requests.at(-1)!;
    assert.equal(url.origin + url.pathname, origin + "/api/botsignin/GetSignInResource");
    assert.equal(init.method, "GET");
    assert.deepEqual([...url.searchParams.keys()], ["state"]);
    const state = url.searchParams.get("state")!;
    const raw = Buffer.from(state, "base64");
    assert.equal(raw.toString("base64"), state);
    assert.deepEqual(JSON.parse(raw.toString()), {
      msAppId: app, connectionName: connection, conversation: {
        activityId: to.id, bot: to.bot, channelId: "msteams",
        conversation: { id: address.conversation, tenantId: to.tenant, conversationType: group ? "groupChat" : "personal" },
        locale: "ar", serviceUrl: to.serviceUrl, user: { ...to.from, aadObjectId: to.actor },
      },
    });
  }
});

test("only valid sign-in resources for this bot and Microsoft origin are returned", async () => {
  for (const link of ["http://token.botframework.com/x", origin + ".example/x", origin + ":8443/x",
    "https://user@token.botframework.com/x", "blob:" + origin + "/x", "not-a-link"]) {
    for (const bad of [{ signInLink: link }, { tokenPostResource: { sasUrl: link } }])
      await assert.rejects(client(() => Response.json({ ...resource, ...bad })).api.resource(to, "en"), /Invalid Teams sign-in link/);
  }
  for (const bad of [{ id: "" }, { id: "bad\nid" }, { id: "a".repeat(513) }, { uri: "api://botid-other" }, { providerId: {} }])
    await assert.rejects(client(() => Response.json({
      signInLink, tokenExchangeResource: { ...tokenExchangeResource, ...bad },
    })).api.resource(to, "en"), /exchange resource/);
  const minimal = { signInLink, tokenExchangeResource: { id: "a".repeat(512), uri: tokenExchangeResource.uri } };
  assert.deepEqual(await client(() => Response.json(minimal)).api.resource(to, "en"), minimal);
});

test("get and exchange use the Teams user ID and keep assertions out of URLs", async () => {
  const until = Date.now() + 90_000;
  const { api, requests } = client(() => Response.json({ ...grant, expiration: new Date(until).toISOString() }));
  const expected = { token: grant.token, until };
  assert.deepEqual(await api.get(to), expected);
  assert.deepEqual(await api.get(to, "012345"), expected);
  assert.deepEqual(await api.exchange(to, "employee-assertion"), expected);
  assert.equal(requests.length, 3);
  for (const [i, { url, init }] of requests.entries()) {
    assert.equal(url.origin + url.pathname, origin + (i === 2 ? "/api/usertoken/exchange" : "/api/usertoken/GetToken"));
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      userId: to.from.id, connectionName: connection, channelId: "msteams", ...(i === 1 ? { code: "012345" } : {}),
    });
    assert.equal(init.method, i === 2 ? "POST" : "GET");
    assert.equal(init.body, i === 2 ? JSON.stringify({ token: "employee-assertion" }) : undefined);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer bot-bearer");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("missing expiry is bounded and mismatched or expired grants are rejected", async () => {
  const start = Date.now();
  const saved = await client(() => Response.json(grant)).api.get(to);
  assert.ok(saved && saved.until >= start + 720_000 && saved.until <= Date.now() + 720_000);
  for (const bad of [{ channelId: "other" }, { connectionName: "other" }, { token: "" }, { token: "bad\nvalue" },
    { expiration: null }, { expiration: "9999" }, { expiration: "2999-02-31T00:00:00Z" }, { expiration: "invalid" }, { expiration: "2020-12-09T12:00:00Z" }])
    await assert.rejects(client(() => Response.json({ ...grant, ...bad })).api.get(to), /Invalid Teams/);
});

test("missing grants allow sign-in, outages and malformed responses reveal no secrets", async () => {
  for (const status of [204, 404])
    assert.equal(await client(() => new Response(null, { status })).api.get(to), null);
  for (const status of [400, 404, 412])
    assert.equal(await client(() => new Response(null, { status })).api.exchange(to, "assertion"), null);
  for (const reply of [
    () => { throw new Error("private network detail"); },
    () => new Response("private body", { status: 503 }),
    () => new Response("private body"),
  ]) {
    const { api } = client(reply);
    for (const attempt of [() => api.get(to, "private-code"), () => api.exchange(to, "private-assertion"), () => api.resource(to, "en")])
      await assert.rejects(attempt, (error: Error) => !error.message.includes("private") && error.cause === undefined);
  }
});

test("a real Microsoft sign-in link can be used when the connection offers no silent exchange", async () => {
  assert.deepEqual(await client(() => Response.json({ signInLink })).api.resource(to, "en"), { signInLink });
  assert.equal(await client(() => new Response(null, { status: 400 })).api.get(to, "expired"), null);
});
