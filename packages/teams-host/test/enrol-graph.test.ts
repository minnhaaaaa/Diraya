import assert from "node:assert/strict";
import { test } from "node:test";
import { member, siteLibrary, suggestedSites } from "../src/enrol-graph.ts";

const graph = "https://graph.microsoft.com/v1.0";
const actor = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const upn = "employee@company.example";
const host = "company.sharepoint.com";
const root = "https://" + host;
const site = root + "/sites/Operations";
const siteId = [host, actor, other].join(",");

test("resolve by exact object ID or UPN only for active members", async () => {
  const user = { id: actor, userType: "Member", userPrincipalName: upn, accountEnabled: true };
  let expected = actor;
  const request: typeof fetch = async (input, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer app-token");
    assert.equal(init?.redirect, "error");
    assert.equal(input, graph + "/users/" + encodeURIComponent(expected) + "?$select=id,userPrincipalName,userType,accountEnabled");
    return Response.json(user);
  };
  const verify = () => member("app-token", expected.toUpperCase(), request);
  assert.deepEqual(await verify(), { id: actor, upn });
  expected = other;
  await assert.rejects(verify, /active organisation/);
  expected = upn;
  assert.deepEqual(await verify(), { id: actor, upn });
  user.userType = "Guest";
  await assert.rejects(verify, /active organisation/);
  user.userType = "Member";
  user.accountEnabled = false;
  await assert.rejects(verify, /active organisation/);
  user.accountEnabled = true;
  user.userPrincipalName = "different@company.example";
  await assert.rejects(verify, /active organisation/);
  await assert.rejects(member("app-token", "../me", request), /ID or UPN/);
});

function fixture(url = site) {
  const path = new URL(url).pathname;
  const webUrl = url + "/Shared%20Documents";
  const info = { id: "b!drive", name: "Documents", driveType: "documentLibrary", webUrl };
  const data = {
    root, source: { id: siteId, webUrl: url }, info,
    rootFolder: { id: "one", folder: {}, webUrl }, denied: -1, calls: 0,
  };
  const request: typeof fetch = async (input, init) => {
    const routes = [
      ["/sites/root?$select=webUrl", "app", { webUrl: data.root }],
      ["/sites/" + (path === "/" ? "root" : host + ":" + path) + "?$select=id,webUrl", "admin", data.source],
      ["/sites/" + siteId + "/drive?$select=id,webUrl,driveType", "admin", data.info],
      ["/drives/b!drive?$select=id,name,webUrl,driveType", "admin", data.info],
      ["/drives/b!drive/root?$select=id,webUrl,folder", "app", data.rootFolder],
    ] as const;
    const index = data.calls++;
    const [route, token, body] = routes[index]!;
    assert.equal(input, graph + route);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + token);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    return Response.json(body, { status: data.denied === index ? 403 : 200 });
  };
  return { data, verify: () => siteLibrary(url + "/", "admin", "app", request) };
}

test("resolve the default library on root, team or named sites with delegated and app checks", async () => {
  for (const url of [site, root, root + "/teams/" + encodeURIComponent("الموارد البشرية")]) {
    const { data, verify } = fixture(url);
    assert.deepEqual(await verify(), { drive: "b!drive", host, site: url });
    assert.equal(data.calls, 5);
  }
  for (let i = 0; i < 5; i++) {
    const { data, verify } = fixture();
    data.denied = i;
    await assert.rejects(verify);
    assert.equal(data.calls, i + 1);
  }
});

test("reject traversal or external site URLs before any Graph lookup", async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json({}); };
  for (const value of [
    site + "/../..", site + "/library", site + "?name=foo", site + "#fragment", "https://example.com",
    "http://" + host, "https://user@" + host, root + "/sites/%2e%2e", root + "/sites/%2Fadmin",
  ]) await assert.rejects(siteLibrary(value, "admin", "app", request));
  assert.equal(calls, 0);
});

test("reject foreign tenant roots and substitutions of site, drive or root folder", async () => {
  const mismatch = fixture();
  mismatch.data.root = "https://other.sharepoint.com";
  await assert.rejects(mismatch.verify, /tenant mismatch/);
  assert.equal(mismatch.data.calls, 1);
  const foreign = fixture();
  foreign.data.source.id = siteId.replace(host, "other.sharepoint.com");
  await assert.rejects(foreign.verify, /site mismatch/);
  const wrong = fixture();
  wrong.data.info.webUrl = root + "/sites/Other/Documents";
  await assert.rejects(wrong.verify, /unavailable/);
  const folder = fixture();
  folder.data.rootFolder.webUrl = "https://other.sharepoint.com/Documents";
  await assert.rejects(folder.verify, /origin/);
});

test("delegated suggestions are bounded to the root host and optional on missing or failed Graph results", async () => {
  const list = [
    { webUrl: site, displayName: "Operations" }, { webUrl: site.toLowerCase() },
    { webUrl: "https://other.sharepoint.com" }, { webUrl: "invalid" },
  ];
  const request: typeof fetch = async (input, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer admin");
    assert.equal(init?.redirect, "error");
    if (input === graph + "/sites/root?$select=webUrl,displayName") return Response.json({ webUrl: root });
    assert.equal(input, graph + "/me/followedSites?$select=webUrl,displayName&$top=10");
    return Response.json({ value: list });
  };
  assert.deepEqual(await suggestedSites("admin", request), [
    { site: root, label: root }, { site, label: "Operations" },
  ]);
  list.splice(0, list.length, ...Array.from({ length: 20 }, (_, i) => ({ webUrl: site + i })));
  assert.equal((await suggestedSites("admin", request)).length, 10);
  assert.deepEqual(await suggestedSites("admin", async () => new Response(null, { status: 403 })), []);
});
