import assert from "node:assert/strict";
import { test } from "node:test";
import type { Registry } from "../../company-brain/src/enrolment.ts";
import { createSetup } from "../src/enrol.ts";
import type { EnrolSession } from "../src/enrol-auth.ts";

const origin = "https://diraya.example";
const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const employee = "44444444-4444-4444-8444-444444444444";
const upn = "member@company.example";
const login = "https://login.microsoftonline.com/" + tenant;
const host = "company.sharepoint.com";
const site = "https://" + host;
const id = [host, actor, employee].join(",");
const admin = { tenant, actor, csrf: "browser-token", access: "delegated-secret" };
const options = { origin, appId, secret: "app-secret", defaults: { gemini: "gemini-test" }, defaultDays: "7" };
type Row = NonNullable<Awaited<ReturnType<Registry["get"]>>>;
const draft = (): Row => ({
  installation: undefined,
  version: 0, organisation: "company.example", phase: "draft", app: false, worker: false, late: false, config: undefined,
});

function fixture(connected = true, extra: Partial<Parameters<typeof createSetup>[0]> = {}) {
  const rows = new Map<string, Row>();
  if (connected) rows.set(tenant, draft());
  const data = {
    current: { ...admin } as EnrolSession | null, grant: true, employeeActive: true,
    drive: "default", model: true, calls: 0, keys: [] as string[], expire: false, capacity: false,
  };
  const request: typeof fetch = async (input, init) => {
    data.calls++;
    const url = String(input);
    const headers = new Headers(init?.headers);
    assert.equal(init?.redirect, "error");
    if (url === login + "/oauth2/v2.0/token") {
      const body = new URLSearchParams(String(init.body));
      assert.equal(body.get("client_id"), appId);
      assert.equal(body.get("client_secret"), options.secret);
      assert.equal(body.get("grant_type"), "client_credentials");
      assert.equal(body.get("scope"), "https://graph.microsoft.com/.default");
      return Response.json({ access_token: "app-token", expires_in: 3600 }, { status: data.grant ? 200 : 403 });
    }
    if (url === "https://api.anthropic.com/v1/models/claude-test") {
      assert.equal(headers.get("anthropic-version"), "2023-06-01");
      data.keys.push(headers.get("x-api-key")!);
      return Response.json({ type: "model", id: "claude-test" });
    }
    if (url === "https://api.grok.com/v1/models/grok-test") {
      data.keys.push(headers.get("authorization")!);
      return Response.json({ object: "model", id: "grok-test" });
    }
    if (url === "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2") {
      data.keys.push(headers.get("x-goog-api-key")!);
      return Response.json({ name: "models/gemini-embedding-2", supportedGenerationMethods: ["embedContent"] });
    }
    if (url === "https://api.openai.com/v1/models/text-embedding-3-small") {
      data.keys.push(headers.get("authorization")!);
      return Response.json({ object: "model", id: "text-embedding-3-small" });
    }
    const google = url === "https://generativelanguage.googleapis.com/v1beta/models/gemini-test";
    if (google || url === "https://api.openai.com/v1/models/gpt-test") {
      data.keys.push(google ? headers.get("x-goog-api-key")! : headers.get("authorization")!);
      if (data.expire) data.current = null;
      return Response.json(google
        ? { name: "models/gemini-test", supportedGenerationMethods: ["generateContent"] }
        : { id: "gpt-test", object: "model" }, { status: data.model ? 200 : 403 });
    }
    assert.equal(new URL(url).origin, "https://graph.microsoft.com");
    const path = new URL(url).pathname.slice("/v1.0".length);
    const service = path.startsWith("/users/") || path === "/drives/" + data.drive + "/root"
      || url.endsWith("/sites/root?$select=webUrl");
    assert.equal(headers.get("authorization"), "Bearer " + (service ? "app-token" : admin.access));
    if (path.startsWith("/users/")) {
      const isAdmin = path === "/users/" + actor;
      if (!isAdmin) assert.equal(decodeURIComponent(path), "/users/" + upn);
      return Response.json({
        id: isAdmin ? actor : employee, userPrincipalName: isAdmin ? "admin@company.example" : upn,
        userType: "Member", accountEnabled: isAdmin || data.employeeActive,
      });
    }
    if (path === "/sites/root") return Response.json({ id, webUrl: site, displayName: "Root" });
    if (path === "/me/followedSites") return Response.json({ value: [] });
    if (path === "/drives/" + data.drive + "/root") return Response.json({ id: "folder", folder: {}, webUrl: site });
    assert.ok(path === "/sites/" + id + "/drive" || path === "/drives/" + data.drive);
    return Response.json({ id: data.drive, name: "Files", webUrl: site + "/Files", driveType: "documentLibrary" });
  };
  const setup = createSetup({ ...options, ...extra }, {
    async retry(id, version) { return id === tenant && version === 1; },
    async get(key) { return structuredClone(rows.get(key)); },
    async register(key, organisation) {
      if (!rows.has(key)) rows.set(key, { ...draft(), organisation });
    },
    async save(key, version, config) {
      const row = rows.get(key);
      if (!row || row.version !== version || row.phase === "queued") return "stale";
      if (data.capacity) return "capacity";
      rows.set(key, {
        ...row, version: version + 1, phase: version ? "active" : "queued", app: false, worker: false,
        config: { ...config, password: "database-secret", database: "database-name" },
      });
      return "saved";
    },
  }, request, (_config, _request, firstRun) => ({
    admin: { active: () => undefined, resolve: async () => null },
    session: async () => data.current,
    signOut: async () => new Response(null),
    signIn: async () => Response.redirect(await firstRun!(admin, "ar") ?? origin + "/setup", 303),
  }));
  function submit(overrides: Record<string, string> = {}, source = origin) {
    const body = new URLSearchParams({
      action: "save", version: "0", csrf: admin.csrf, audience: "all", site, provider: "gemini",
      retentionDays: "7", apiKey: "provider-secret", ...overrides,
    });
    if (overrides.provider === "cloudflare" && overrides.apiKey === undefined) body.delete("apiKey");
    return setup.settings(new Request(origin + "/setup/settings", { method: "POST", headers: { origin: source }, body }));
  }
  async function consentLink() {
    const signIn = await setup.signIn(new Request(origin + "/setup/microsoft"));
    const url = new URL(signIn.headers.get("location")!);
    assert.equal(url.origin + url.pathname, login + "/v2.0/adminconsent");
    assert.equal(url.searchParams.get("client_id"), appId);
    assert.equal(url.searchParams.get("scope"), "https://graph.microsoft.com/.default");
    return url.searchParams.get("redirect_uri") + "?admin_consent=True&tenant=" + tenant + "&state=" + url.searchParams.get("state");
  }
  const consent = (link: string) => setup.consent(new Request(link));
  const view = () => setup.view(new Headers());
  return { data, rows, submit, consentLink, consent, view, setup };
}

function result(response: Response, expected: string, lang = "en") {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), origin + "/setup?lang=" + lang + "&result=" + expected);
}

test("new admin connects once, saves selected employees, sees readiness and edits without re-entering secrets", async () => {
  const { consentLink, consent, submit, view, rows, data, setup } = fixture(false);
  result(await submit(), "consent");
  const link = await consentLink();
  result(await consent(link), "connected", "ar");
  result(await consent(link), "consent");
  assert.equal((await setup.signIn(new Request(origin + "/setup/microsoft"))).headers.get("location"), origin + "/setup");
  const draft = await view();
  assert.ok(draft?.state === "admin" && draft.consent);
  assert.deepEqual(draft.sites, [{ site, label: "Root" }]);
  result(await submit({ audience: "selected", employees: upn + ", " + upn.toUpperCase(), index: "yes" }), "saved");
  const row = rows.get(tenant)!;
  assert.equal(row.phase, "queued");
  assert.deepEqual(row.config?.employees, [{ id: employee, upn }]);
  assert.equal(row.config?.model, "gemini-test");
  assert.equal(row.config?.actor, actor);
  assert.equal(row.config?.indexRequested, true);
  row.phase = "active";
  row.app = true;
  row.late = true;
  const delayed = await view();
  assert.ok(delayed?.state === "admin" && delayed.phase === "failed" && delayed.reason === "start" && !delayed.sourcesUrl);
  row.worker = true;
  const ready = await view();
  assert.ok(ready?.state === "admin" && ready.employees === upn && ready.sourcesUrl === "/admin/sources");
  assert.doesNotMatch(JSON.stringify(ready), /secret|database-name|apiKey|password/);
  result(await submit(), "stale");
  result(await submit({ version: "1", provider: "openai" }), "invalid");
  result(await submit({ version: "1", index: "yes" }), "invalid");
  data.drive = "changed";
  result(await submit({ version: "1" }), "library");
  data.drive = "default";
  result(await submit({ version: "1", apiKey: "", retentionDays: "none" }), "saved");
  assert.deepEqual(data.keys, ["provider-secret", "provider-secret"]);
  const edited = rows.get(tenant)!.config!;
  assert.equal(edited.indexRequested, true);
  assert.deepEqual(edited.employees, []);
  assert.equal(edited.apiKey, "provider-secret");
  assert.equal(edited.retentionDays, "none");
  data.current = { ...admin, tenant: employee, csrf: "another-session" };
  const other = await view();
  assert.ok(other?.state === "admin" && !other.consent && !other.model && !other.site);
  result(await submit({ csrf: "another-session", version: "2" }), "consent");
  assert.equal(rows.size, 1);
});

test("a consent query alone cannot register another tenant or replace the browser, actor or app grant", async () => {
  const { data, rows, consentLink, consent } = fixture(false);
  for (const change of [{ actor: employee }, { tenant: employee }, { csrf: "another-session" }]) {
    const link = await consentLink();
    data.current = { ...admin, ...change };
    result(await consent(link), "consent", "ar");
  }
  data.current = admin;
  result(await consent((await consentLink()).replace(tenant, employee)), "consent", "ar");
  result(await consent(await consentLink() + "&tenant=" + employee), "consent", "ar");
  assert.equal(data.calls, 0);
  data.grant = false;
  result(await consent(await consentLink()), "consent", "ar");
  assert.equal(rows.size, 0);
});

test("settings reject cross-origin, forged tenant, stale, invalid and unsigned requests before Graph", async () => {
  const { data, submit, view, rows } = fixture();
  assert.equal((await submit({}, "https://other.example")).status, 403);
  assert.equal((await submit({ tenant: employee })).status, 400);
  assert.equal((await submit({ apiKey: "x".repeat(16384) })).status, 400);
  result(await submit({ csrf: "wrong" }), "auth");
  result(await submit({ version: "1" }), "stale");
  result(await submit({ retentionDays: "0" }), "invalid");
  result(await submit({ audience: "selected" }), "employees");
  result(await submit({ employees: upn }), "employees");
  data.current = null;
  result(await submit(), "auth");
  assert.deepEqual(await view(), { state: "signed-out" });
  assert.equal(data.calls, 0);
  assert.deepEqual(rows.get(tenant), draft());
});

test("source, employee, credential, capacity and final session checks all block activation", async () => {
  const { data, submit, rows } = fixture();
  result(await submit({ site: "https://other.sharepoint.com" }), "library");
  data.employeeActive = false;
  result(await submit({ audience: "selected", employees: upn }), "employees");
  result(await submit({ model: "../models/other" }), "provider");
  assert.deepEqual(data.keys, []);
  data.model = false;
  result(await submit(), "provider");
  data.model = true;
  data.capacity = true;
  result(await submit(), "capacity");
  data.capacity = false;
  data.expire = true;
  result(await submit(), "auth");
  assert.deepEqual(rows.get(tenant), draft());
});

test("two simultaneous saves of the same revision produce only one new configuration", async () => {
  const { submit, rows, data } = fixture();
  const save = () => submit({ provider: "openai", model: "gpt-test" });
  const responses = await Promise.all([save(), save()]);
  assert.deepEqual(responses.map(r => new URL(r.headers.get("location")!).searchParams.get("result")).sort(), ["saved", "stale"]);
  assert.deepEqual(data.keys, ["Bearer provider-secret", "Bearer provider-secret"]);
  assert.equal(rows.get(tenant)?.version, 1);
});

test("Claude and Grok require distinct approved search credentials and never return them to the page", async () => {
  for (const provider of ["claude", "grok"]) {
    const { submit, view, data, rows } = fixture();
    const embeddingProvider = provider === "claude" ? "openai" : "gemini";
    const choices = { provider, model: provider + "-test", embeddingProvider };
    result(await submit(choices), "embedding");
    result(await submit({ ...choices, embeddingApiKey: "provider-secret" }), "embedding");
    assert.deepEqual(data.keys, []);
    result(await submit({ ...choices, embeddingApiKey: "vector-secret" }), "saved");
    const saved = rows.get(tenant)!;
    assert.equal(saved.config?.embeddingProvider, embeddingProvider);
    const expected = provider === "claude" ? ["provider-secret","Bearer vector-secret"] : ["Bearer provider-secret","vector-secret"];
    assert.deepEqual(data.keys, expected);
    saved.phase = "active";
    const change = { ...choices, version: "1", apiKey: "", embeddingApiKey: "" };
    result(await submit({ ...change, embeddingProvider: provider === "claude" ? "gemini" : "openai" }), "embedding");
    result(await submit(change), "saved");
    assert.deepEqual(data.keys, [...expected, ...expected]);
    assert.doesNotMatch(JSON.stringify(await view()), /secret|apiKey|embeddingApiKey/);
  }
});

test("free option requires an enabled connection and explicit first approval, with no customer keys", async () => {
  const choice = { provider: "cloudflare", approveFree: "yes" };
  result(await fixture().submit(choice), "free");
  const { submit, rows, data, view } = fixture(true, { freeAvailable: true });
  result(await submit({ provider: "cloudflare" }), "free");
  result(await submit({ ...choice, apiKey: "unexpected" }), "free");
  result(await submit({ ...choice, model: "other" }), "free");
  result(await submit(choice), "saved");
  const row = rows.get(tenant)!;
  assert.equal(row.config?.apiKey, "");
  assert.equal(row.config?.provider, "cloudflare");
  row.phase = "active";
  result(await submit({ provider: "cloudflare", version: "1" }), "saved");
  assert.deepEqual(data.keys, []);
  assert.doesNotMatch(JSON.stringify(await view()), /secret|apiKey/);
});

test("installation approval and retry bind to the saved organisation, audience, package and revision", async () => {
  const manifest = "55555555-5555-4555-8555-555555555555";
  result(await fixture().submit({ install:"yes" }), "install");
  const { submit, rows, view } = fixture(true,{ manifest });
  assert.equal((await submit({ manifest })).status, 400);
  result(await submit({ install:"yes", audience:"selected", employees:upn }), "saved");
  const row = rows.get(tenant)!;
  assert.deepEqual(row.config?.teams,{ manifest,appId });
  assert.equal(row.config?.employees[0]?.id,employee);
  assert.doesNotMatch(JSON.stringify(await view()), new RegExp(manifest));
  result(await submit({ action:"retry",version:"0" }), "stale");
  result(await submit({ action:"retry",version:"1" }), "saved");
  row.phase = "active";
  result(await submit({ version:"1" }),"saved");
  assert.equal(rows.get(tenant)?.config?.teams,undefined);
});
