import assert from "node:assert/strict";
import { test } from "node:test";
import { teamsInstallation, InstallationError } from "../src/installation.ts";

const graph = "https://graph.microsoft.com/v1.0";
const actor = "00110011-aaaa-4444-8888-555500005555";
const manifest = "10110011-aaaa-4444-8888-555500005555";
const appId = "20110011-aaaa-4444-8888-555500005555";
const catalog = "30110011-aaaa-4444-8888-555500005555";
const user = { id: actor, userPrincipalName: "u@example.test", accountEnabled: true, userType: "Member" };
const published = { publishingState: "published", bot: { id: appId }, authorization: { clientAppId: appId } };
const item = { id: catalog, externalId: manifest, distributionMethod: "Organization", appDefinitions: [published] };
const installed = (id = catalog) => ({ id: "installation-id", teamsApp: { id } });
const grant = async () => "test-only";
const page = (...value: unknown[]) => Response.json({ value });
const refused = (status: number) => new Response("confidential", { status, headers: { "Retry-After": "25" } });

function fixture(...steps: (Response | Error)[]) {
  const calls: { url: URL; method: string; body: unknown; options?: RequestInit }[] = [];
  let approvals = 0;
  const client = teamsInstallation(manifest, grant, appId, async (input, init) => {
    calls.push({ url: new URL(String(input)), method: init?.method ?? "GET", body: init?.body, options: init });
    const next = steps.shift();
    if (!next || next instanceof Error) throw next ?? new Error("Unexpected Graph request");
    return next;
  });
  return { calls, members: client.members, count: () => approvals,
    install: (approve = true, id = actor) => client.install(id, async () => { approvals++; return approve; }) };
}

test("personal Teams install binds the tenant's catalog ID and verifies the expanded destination", async () => {
  const f = fixture(Response.json(user), page(item), page(), new Response(null, { status: 201 }), page(installed()));
  assert.equal(await f.install(), "verified");
  assert.equal(f.count(), 1);
  assert.deepEqual(f.calls.map(c => c.method), ["GET", "GET", "GET", "POST", "GET"]);
  for (const { url, options } of f.calls) {
    assert.equal(url.origin, "https://graph.microsoft.com");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.cache, "no-store");
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-only");
    assert.ok(options?.signal);
  }
  assert.equal(f.calls[0]!.url.pathname, "/v1.0/users/" + actor);
  const lookup = f.calls[1]!.url;
  assert.equal(lookup.pathname, "/v1.0/appCatalogs/teamsApps");
  assert.equal(lookup.searchParams.get("$filter"), "externalId eq '" + manifest + "' or id eq '" + manifest + "'");
  assert.equal(lookup.searchParams.get("$expand"), "appDefinitions($expand=bot)");
  const target = graph + "/users/" + actor + "/teamwork/installedApps";
  assert.equal(f.calls[2]!.url.searchParams.get("$filter"), "teamsApp/id eq '" + catalog + "'");
  assert.equal(f.calls[2]!.url.searchParams.get("$expand"), "teamsApp");
  assert.equal(f.calls[2]!.url.href, f.calls[4]!.url.href);
  assert.equal(f.calls[3]!.url.href, target);
  assert.deepEqual(JSON.parse(String(f.calls[3]!.body)), { "teamsApp@odata.bind": graph + "/appCatalogs/teamsApps/" + catalog });
});

test("the store uses its manifest ID and an existing installation needs no write", async () => {
  const store = { ...item, id: manifest, externalId: null, distributionMethod: "store" };
  const f = fixture(Response.json(user), page(store), page(installed(manifest)));
  assert.equal(await f.install(), "verified");
  assert.equal(f.count(), 0);
  assert.equal(f.calls.length, 3);
  assert.throws(() => teamsInstallation("unchecked", grant, appId), InstallationError);
  assert.throws(() => teamsInstallation(manifest, grant, "unchecked"), InstallationError);
});

test("a missing, ambiguous, unpublished or misbound package never reaches the employee", async () => {
  for (const response of [
    page(), page(item, item), page({ ...item, externalId: actor }), page({ ...item, distributionMethod: "sideloaded" }),
    page({ ...item, distributionMethod: "store", externalId: null }),
    page({ ...item, appDefinitions: [{ ...published, publishingState: "submitted" }] }),
    page({ ...item, appDefinitions: [{ ...published, bot: { id: actor } }] }),
    page({ ...item, appDefinitions: [{ ...published, authorization: { clientAppId: actor } }] }),
  ]) {
    const f = fixture(Response.json(user), response);
    await assert.rejects(f.install(), { reason: "catalog", attempted: false });
    assert.equal(f.calls.length, 2);
    assert.equal(f.count(), 0);
  }
});

test("only active members can be targeted and a denied final approval never posts", async () => {
  const bad = fixture();
  assert.equal(await bad.install(true, "../me"), "ineligible");
  assert.equal(bad.calls.length, 0);
  for (const response of [refused(404), Response.json({ ...user, id: manifest }),
    Response.json({ ...user, userType: "Guest" }), Response.json({ ...user, accountEnabled: false })]) {
    const f = fixture(response);
    assert.equal(await f.install(), "ineligible");
    assert.equal(f.calls.length, 1);
  }
  const stopped = fixture(Response.json(user), page(item), page());
  assert.equal(await stopped.install(false), "pending");
  assert.equal(stopped.calls.length, 3);
});

test("failed, partial or mismatched installed-app reads are never interpreted as absence", async () => {
  for (const r of [refused(403), refused(500), Response.json({}), page(installed(appId)),
    Response.json({ value: [], "@odata.nextLink": graph + "/me" }), page({ teamsApp: { id: catalog } })]) {
    const f = fixture(Response.json(user), page(item), r);
    await assert.rejects(f.install(), { attempted: false });
    assert.equal(f.calls.length, 3);
    assert.equal(f.count(), 0);
  }
});

test("an accepted, conflicting or lost write needs readback and later verification never resends", async () => {
  for (const written of [new Response(null, { status: 201 }), refused(409), new Error("confidential")]) {
    const f = fixture(Response.json(user), page(item), page(), written, page(),
      Response.json(user), page(item), page(), Response.json(user), page(item), page(installed()));
    assert.equal(await f.install(), "pending");
    assert.equal(await f.install(false), "pending");
    assert.equal(await f.install(false), "verified");
    assert.equal(f.calls.filter(c => c.method === "POST").length, 1);
  }
  const lost = fixture(Response.json(user), page(item), page(), new Error("lost"), page(installed()));
  assert.equal(await lost.install(), "verified");
});

test("throttling before dispatch, after a rejected write and during readback preserves intent correctly", async () => {
  const pre = fixture(refused(429));
  await assert.rejects(pre.install(), { reason: "retry", retryAfter: 25, attempted: false });
  for (const [status, reason, attempted] of [[429, "retry", false], [403, "consent", false],
      [400, "policy", false], [503, "retry", true]] as const) {
    const f = fixture(Response.json(user), page(item), page(), refused(status));
    await assert.rejects(f.install(), { reason, attempted, retryAfter: 25 });
    assert.equal(f.calls.length, 4);
  }
  const post = fixture(Response.json(user), page(item), page(), refused(409), refused(429));
  await assert.rejects(post.install(), { reason: "retry", retryAfter: 25, attempted: true });
  const timeout = fixture(Response.json(user), page(item), page(), new Error("secret"), new Error("secret"));
  await assert.rejects(timeout.install(), { message: "Teams installation retry", attempted: true });
});

test("the directory walk returns only active members, deduplicates and confines continuations to Graph users", async () => {
  const next = graph + "/users?$select=id,accountEnabled,userType&$top=100&$skiptoken=opaque%2Bcursor";
  const f = fixture(Response.json({
    value: [user, user, { ...user, id: appId, accountEnabled: false }, { ...user, id: manifest, userType: "Guest" }],
    "@odata.nextLink": next,
  }), page({ ...user, id: catalog }));
  assert.deepEqual(await f.members(), { ids: [actor], next });
  assert.deepEqual(await f.members(next), { ids: [catalog], next: undefined });
  assert.equal(f.calls[1]!.url.href, next);
  for (const cursor of [next.replace("graph.microsoft.com", "outside.example"), graph + "/me?$skiptoken=x",
      graph + "/users?$expand=manager", next + "#fragment", ""]) {
    await assert.rejects(f.members(cursor), InstallationError);
  }
  assert.equal(f.calls.length, 2);
  await assert.rejects(fixture(Response.json({ value: [], "@odata.nextLink": next })).members(next), InstallationError);
  await assert.rejects(fixture(page(...Array(101).fill(user))).members(), InstallationError);
});
