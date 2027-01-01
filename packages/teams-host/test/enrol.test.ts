import assert from "node:assert/strict";
import { test } from "node:test";
import type { Registry } from "../../company-brain/src/enrolment.ts";
import { createSetup } from "../src/enrol.ts";
import type { EnrolSession } from "../src/enrol-auth.ts";
import type { SetupProfile } from "../src/enrol-work.ts";
import type { WorkOptions } from "../../company-brain/src/setup-contract.ts";
import { policyResources, scopes, teamsPolicy } from "../src/permissions.ts";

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
    folderAccess: true, folderChecks: 0, remote: false, folderDrive: "default", members: 0,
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
      if (!isAdmin) {
        data.members++;
        assert.equal(decodeURIComponent(path), "/users/" + upn);
      }
      return Response.json({
        id: isAdmin ? actor : employee, userPrincipalName: isAdmin ? "admin@company.example" : upn,
        userType: "Member", accountEnabled: isAdmin || data.employeeActive,
      });
    }
    if (path === "/sites/root") return Response.json({ id, webUrl: site, displayName: "Root" });
    if (path === "/me/followedSites") return Response.json({ value: [] });
    if (path === "/drives/" + data.drive + "/root") return Response.json({ id: "folder", folder: {}, webUrl: site });
    if (path === "/drives/default/items/folder") {
      data.folderChecks++;
      return Response.json({
        id: "folder", parentReference: { driveId: data.folderDrive }, folder: {}, webUrl: site + "/Files",
        remoteItem: data.remote ? { id: "shortcut" } : undefined,
      }, { status: data.folderAccess ? 200 : 403 });
    }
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

test("delayed initial setup stays in progress and recovers without a second save", async () => {
  const { submit, view, rows } = fixture();
  result(await submit(), "saved");
  const row = rows.get(tenant)!;
  for (const phase of ["queued", "provisioning"] as const) {
    row.phase = phase;
    for (const late of [false, true]) {
      row.late = late;
      const progress = await view();
      assert.ok(progress?.state === "admin" && progress.phase === phase && !progress.sourcesUrl);
      assert.equal(progress.reason, late ? "delayed" : undefined);
    }
  }
  row.phase = "active";
  row.app = row.worker = true;
  const ready = await view();
  assert.ok(ready?.state === "admin" && ready.phase === "active" && !ready.reason && ready.sourcesUrl);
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

const profile: SetupProfile = {
  operations: ["read", "generate", "sync", "index"],
  workers: { librariesMs: 30000, assignmentsMs: 30000 },
  limits: {
    revision: "1", tools: ["search", "teams", "outlook"], maxSteps: 3, maxReplans: 1,
    maxModelCalls: 20, parallelism: 1, allowIntake: true,
  },
};
const group = { key: "team", id: "19:team@thread.v2", label: "الفريق", backup: upn };
const chat = { id: "19:work@unq.gbl.spaces", label: "History" };
const file = { folder: "folder", name: "report.docx", title: "التقرير" };
const action = {
  key: "report", actors: [upn], minutes: 15,
  documents: [file, { ...file, name: "review.docx" }],
  mail: { action: "outlook_draft" as const, to: [upn], cc: ["cc@company.example"], bcc: ["bcc@company.example"] },
};
const background = { actors: [upn], until: new Date(Date.now() + 3600000).toISOString() };
const assignment: WorkOptions = {
  outlook: true, shareMail: true, groups: [group], chats: [chat], actions: [action], background,
};

test("setup verifies named actors and folders, returning only editable fields in the admin's directory", async () => {
  for (const audience of ["all", "selected"]) {
    const { view, rows, submit, data } = fixture(true, { profile });
    const options = {
      ...assignment,
      groups: [{ ...group, id: "https://teams.microsoft.com/l/chat/" + encodeURIComponent(group.id) + "/conversations",
        backup: upn.toUpperCase() }],
      chats: [{ ...chat, id: "https://teams.microsoft.com/l/message/" + encodeURIComponent(chat.id) + "/123?tenantId=" + tenant }],
    };
    const scope = { audience, employees: audience === "selected" ? upn : "" };
    result(await submit({ ...scope, work: JSON.stringify(options) }), "saved");
    assert.equal(data.members, 1);
    assert.equal(data.folderChecks, 1);
    const saved = rows.get(tenant)!;
    const work = saved.config!.work!;
    assert.deepEqual(work.members, audience === "all" ? [employee] : []);
    assert.deepEqual(work.options, assignment);
    const policy = teamsPolicy(JSON.stringify(work.policy),
      { ...profile, tenant, primary: "default", libraries: [{ drive: "default", host }] }, new Set([employee]))!;
    assert.equal(policy.revision, "setup-1");
    assert.equal(policy.groups?.[0]?.backup, employee);
    assert.equal(policy.groups?.[0]?.id, group.id);
    assert.deepEqual(policy.background?.actors, [employee]);
    assert.deepEqual(policy.actions?.[0]?.actors, [employee]);
    assert.deepEqual(policy.actions?.[0]?.documents, action.documents.map(doc => ({ ...doc, drive: "default" })));
    assert.deepEqual(scopes(policy, employee), ["Files.Read.All", "Chat.Read", "Files.ReadWrite.All", "Mail.ReadWrite", "User.Read"]);
    assert.deepEqual(scopes(policy, actor), ["Files.Read.All", "Chat.Read", "Mail.Read"]);
    const adminView = await view();
    assert.ok(adminView?.state === "admin");
    assert.deepEqual(adminView.workFeatures, { outlook: true, chats: true, channels: false, teamsMeetings: false, gmail: false, slack: false, github: false, actions: true, background: true });
    assert.deepEqual(adminView.work, assignment);
    assert.doesNotMatch(JSON.stringify(adminView), /secret|apiKey|database|policy|setup-1|default"|"members"/);
    assert.ok(!JSON.stringify(adminView).includes(employee));
    data.current = { ...admin, tenant: employee };
    const other = await view();
    assert.ok(other?.state === "admin" && !other.work);
    data.current = admin;
    saved.phase = "active";
    result(await submit({ ...scope, version: "1" }), "work");
    result(await submit({ ...scope, version: "1", work: JSON.stringify({ groups: [group] }) }), "saved");
    const edited = rows.get(tenant)?.config?.work;
    assert.equal(edited?.policy.revision, "setup-2");
    assert.equal(edited?.policy.background, undefined);
    const groupOnly = teamsPolicy(JSON.stringify(edited?.policy),
      { ...profile, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }] },
      new Set([employee]));
    assert.deepEqual(scopes(groupOnly, employee), ["Files.Read.All", "Chat.ReadBasic"]);
    result(await submit({ ...scope, version: "2", work: "{}" }), "saved");
    assert.equal(rows.get(tenant)?.config?.work, undefined);
  }
});

test("organisation collaboration needs no group list and requests membership without message search", async () => {
  const { rows, view, submit, data } = fixture(true, { profile });
  const savedPolicy = () => teamsPolicy(JSON.stringify(rows.get(tenant)?.config?.work?.policy),
    { ...profile, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }] },
    new Set([employee]))!;
  result(await submit({ work: JSON.stringify({ autoGroups: true }) }), "saved");
  const row = rows.get(tenant)!;
  assert.deepEqual(row.config?.work, {
    options: { autoGroups: true }, policy: { autoGroups: true, revision: "setup-1" }, members: [],
  });
  assert.equal(data.members, 0);
  const settings = await view();
  assert.ok(settings?.state === "admin");
  assert.deepEqual(settings.work, { autoGroups: true });
  const policy = savedPolicy();
  assert.deepEqual(scopes(policy, employee), ["Files.Read.All", "Chat.ReadBasic"]);
  assert.deepEqual(scopes({ ...policy, chats: [chat] }, employee), ["Files.Read.All", "Chat.Read"]);
  assert.deepEqual(scopes({ ...policy, autoGroups: false }, employee), ["Files.Read.All"]);
  row.phase = "active";
  const link = "https://teams.cloud.microsoft/l/chat/" + encodeURIComponent(group.id) + "/conversations?tenantId=" + tenant;
  result(await submit({ version: "1", work: JSON.stringify({ autoGroups: true, groups: [{ ...group, id: link }] }) }), "saved");
  const named = savedPolicy();
  assert.equal(named.autoGroups, true);
  assert.equal(named.groups?.[0]?.id, group.id);
  assert.equal(named.groups?.[0]?.backup, employee);
  assert.deepEqual(scopes(named, employee), ["Files.Read.All", "Chat.ReadBasic"]);
  result(await submit({ version: "2", work: "{}" }), "saved");
  assert.equal(rows.get(tenant)?.config?.work, undefined);
});

test("setup scopes private search by source, directory, workspace and named resource without reading messages", async () => {
  const configured: SetupProfile = { ...profile, limits: { ...profile.limits,
    tools: ["outlook", "teams", "teamsChannels", "gmail", "slack", "github"] } };
  const connections = { gmail: true, slack: true, github: true };
  const { rows, view, submit, data } = fixture(true, { profile: configured, connections });
  const channelId = "19:allowed@thread.tacv2";
  const link = "https://teams.cloud.microsoft/l/channel/" + encodeURIComponent(channelId) +
    "/Updates?groupId=" + appId + "&tenantId=" + tenant;
  const channels = (id: string) => [{ id, label: "التحديثات" }];
  const slack = (id: string) => [{ id, label: "General" }];
  const github = (...ids: string[]) => ids.map((id, i) => ({ id, label: "Repository " + i }));
  const offline = fixture(true, { profile: configured });
  const masked = await offline.view();
  assert.ok(masked?.state === "admin" && masked.workFeatures?.channels && !masked.workFeatures.gmail && !masked.workFeatures.slack && !masked.workFeatures.github);
  for (const disabled of [{ gmail: true, gmailDomain: "work.example" }, { slack: slack("T12:C12") }, { github: github("sample/handbook") }])
    result(await offline.submit({ work: JSON.stringify(disabled) }), "work");
  const initial = await view();
  assert.ok(initial?.state === "admin" && initial.workFeatures?.channels && initial.workFeatures.gmail &&
    initial.workFeatures.slack && initial.workFeatures.github && !initial.work);
  for (const invalid of [
    { personalChats: "true" }, { personalChats: true, chats: [chat] },
    { chats: [{ id: "employee-chats", label: "Unexpected" }] },
    { gmail: true }, { gmailDomain: "work.example" }, { gmail: true, gmailDomain: "*.work.example" },
    { gmail: true, gmailDomain: "employee@work.example" }, { gmail: true, gmailDomain: "example..com" },
    { channels: channels(link.replace(tenant, employee)) }, { channels: channels(chat.id) },
    { channels: channels(link.replace("teams.cloud.microsoft", "teams.cloud.microsoft.invalid")) },
    { channels: channels(link + "&groupId=" + actor) }, { channels: channels(link.replace(appId, "*")) },
    { slack: slack("T12:G12") }, { slack: slack("T12:D12") }, { slack: slack("T12:*") },
    { slack: slack("https://app.slack.com.invalid/client/T12/C12") },
    { github: github("sample") }, { github: github("sample/*") }, { github: github("https://github.com/sample") },
    { github: github("https://github.com.invalid/sample/handbook") }, { github: github("http://github.com/sample/handbook") },
    { github: github("https://github.com/sample/handbook/tree/main") },
    { github: github("sample/handbook", "https://github.com/Sample/Handbook") },
    { github: github("s/a", "s/b", "s/c", "s/d", "s/e", "s/f") },
    { slack: [...slack("T12:C12"), { id: "T13:C14", label: "Other" }] },
  ]) result(await submit({ work: JSON.stringify(invalid) }), "work");

  result(await submit({ work: JSON.stringify({
    outlook: true, gmail: true, gmailDomain: "WORK.Example ", channels: channels(link),
    chats: [{ ...chat, id: "https://teams.cloud.microsoft/l/chat/" + encodeURIComponent(chat.id) }],
    slack: slack("https://app.slack.com/client/T12/C12"),
    github: github("https://github.com/Sample/Handbook.git", "sample/website"),
  }) }), "saved");
  const saved = rows.get(tenant)!;
  const work = saved.config!.work!;
  assert.equal(data.members, 0);
  assert.deepEqual(work.members, []);
  assert.deepEqual(work.options, { outlook: true, gmail: true, gmailDomain: "work.example",
    channels: channels(appId + ":" + channelId), chats: [chat], slack: slack("T12:C12"), github: github("sample/handbook", "sample/website") });
  const options = teamsPolicy(JSON.stringify(work.policy), {
    ...configured, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }],
  }, new Set());
  assert.deepEqual(policyResources(options, "outlook"), ["me"]);
  assert.deepEqual(policyResources(options, "gmail"), ["me"]);
  assert.deepEqual(policyResources(options, "teams"), [chat.id]);
  assert.deepEqual(policyResources(options, "teamsChannels"), [appId + ":" + channelId]);
  assert.deepEqual(policyResources(options, "slack"), ["T12:C12"]);
  assert.deepEqual(policyResources(options, "github"), ["sample/handbook", "sample/website"]);
  saved.phase = "active";
  connections.gmail = connections.slack = connections.github = false;
  result(await submit({ version: "1", work: JSON.stringify({ ...work.options, gmailDomain: "other.example" }) }), "work");
  result(await submit({ version: "1", work: JSON.stringify({ ...work.options, slack: slack("T12:C13") }) }), "work");
  result(await submit({ version: "1", work: JSON.stringify({ ...work.options, github: github("sample/other") }) }), "work");
  result(await submit({ version: "1", work: JSON.stringify(work.options) }), "saved");
  assert.deepEqual(rows.get(tenant)?.config?.work?.options, work.options);
  result(await submit({ version: "2", work: "{}" }), "saved");
  assert.equal(rows.get(tenant)?.config?.work, undefined);
  assert.deepEqual(policyResources(undefined, "slack"), []);
});

test("Teams meetings are independent from chats, Outlook and bot sign-in", async () => {
  const enabled: SetupProfile = { ...profile, limits: { ...profile.limits, tools: ["teamsMeetings"] } };
  const { rows, submit, view, data } = fixture(true, { profile: enabled });
  const admin = await view();
  assert.ok(admin?.state === "admin" && admin.workFeatures?.teamsMeetings && !admin.workFeatures.chats);
  result(await submit({ work: '{"teamsMeetings":"true"}' }), "work");
  result(await submit({ work: '{"teamsMeetings":true}' }), "saved");
  const work = rows.get(tenant)!.config!.work!;
  assert.deepEqual(work.options, { teamsMeetings: true });
  const tested = teamsPolicy(JSON.stringify(work.policy), {
    ...enabled, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }],
  }, new Set());
  assert.deepEqual(policyResources(tested, "teamsMeetings"), ["me"]);
  for (const source of ["teams", "teamsChannels", "outlook"] as const)
    assert.deepEqual(policyResources(tested, source), []);
  assert.deepEqual(scopes(tested, actor), ["Files.Read.All"]);
  assert.equal(data.members, 0);
  assert.throws(() => teamsPolicy(JSON.stringify(work.policy), {
    ...profile, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }],
  }, new Set()));
});

test("all employee chats need an explicit switch and cannot be forged as a named chat", async () => {
  const { submit, rows } = fixture(true, { profile });
  result(await submit({ work: JSON.stringify({ personalChats: true }) }), "saved");
  const config = rows.get(tenant)!.config!;
  const read = (policy: WorkOptions) => teamsPolicy(JSON.stringify({ ...policy, revision: "1" }),
    { ...profile, tenant, primary: "default", workers: { librariesMs: 30000 }, libraries: [{ drive: "default", host }] },
    new Set());
  assert.deepEqual(config.work?.options, { personalChats: true });
  assert.deepEqual(policyResources(read(config.work!.policy), "teams"), ["employee-chats"]);
  assert.deepEqual(policyResources(read({ autoGroups: true }), "teams"), []);
  assert.throws(() => read({ chats: [{ id: "employee-chats", label: "Spoof" }] }));
  assert.throws(() => read({ chats: [chat], personalChats: true }));
});

test("setup keeps personal search, sharing, writes and background work inside the host profile", async () => {
  const limited = fixture(true, { profile: {
    ...profile, limits: { ...profile.limits, tools: ["search"], allowIntake: false }, workers: { librariesMs: 1000 },
  } });
  const settings = await limited.view();
  assert.ok(settings?.state === "admin");
  assert.deepEqual(settings.workFeatures, { outlook: false, chats: false, channels: false, teamsMeetings: false, gmail: false, slack: false, github: false, actions: false, background: false });
  for (const work of [{ outlook: true }, { teamsMeetings: true }, { personalChats: true }, { chats: [chat] }, { gmail: true, gmailDomain: "work.example" },
    { channels: [{ label: "Ops", id: employee + ":19:ops@thread.tacv2" }] },
    { slack: [{ label: "Ops", id: "T123:C321" }] }, { github: [{ label: "Ops", id: "sample/ops" }] }, { actions: [action] }, { background }])
    result(await limited.submit({ work: JSON.stringify(work) }), "work");
  result(await limited.submit({ work: JSON.stringify({ groups: [group] }) }), "saved");
  result(await fixture().submit({ work: JSON.stringify({ groups: [group] }) }), "work");
});

test("unsupported destinations, identity overrides and malformed policies fail before new Graph lookups", async () => {
  const { rows, data, submit } = fixture(true, { profile });
  const badMail = { ...action, mail: { ...action.mail, bcc: [upn] } };
  for (const invalid of [
    null, 0, [], { revision: "trusted" }, { members: [employee] }, { shareMail: true, outlook: true },
    { autoGroups: "true" }, { autoGroups: null }, { autoGroups: true, outlook: true, shareMail: true },
    { groups: [{ ...group, id: chat.id }] }, { groups: [group, group] }, { chats: [chat, chat] },
    { groups: [{ ...group, backup: employee }] }, { groups: [{ ...group, key: "a/b" }] },
    { groups: [{ ...group, id: "https://teams.cloud.microsoft.example/l/chat/" + group.id }] },
    { groups: [{ ...group, id: "https://teams.cloud.microsoft/l/chat/" + group.id + "?tenantId=" + tenant + "&tenantid=" + employee }] },
    { groups: [{ ...group, id: "https://teams.cloud.microsoft/l/chat/" + group.id + "/other" }] },
    { chats: [{ ...chat, id: "https://example.org/l/chat/" + chat.id }] },
    { chats: [{ ...chat, id: "https://teams.microsoft.com/l/chat/" + chat.id + "?tenantId=" + employee }] },
    { background: { ...background, until: "2000-02-03T00:00:00Z" } },
    { background: { ...background, until: "2100-02-31T00:00:00Z" } },
    { background: { ...background, token: "no" } }, { background: { ...background, actors: [employee] } },
    { actions: [action] }, { outlook: true, actions: [badMail] }, { outlook: true, actions: [{ ...action, minutes: 0 }] },
    { outlook: true, actions: [{ ...action, actors: [upn, upn.toUpperCase()] }] },
    { outlook: true, actions: [{ ...action, documents: [{ ...file, drive: "other" }] }] },
    { outlook: true, actions: [{ ...action, documents: [{ ...file, replace: {} }] }] },
    { outlook: true, actions: [{ ...action, documents: [{ ...file, name: "../secret.docx" }] }] },
    { outlook: true, actions: [{ ...action, documents: [{ ...file, folder: ".." }] }] },
    { outlook: true, actions: [{ ...action, mail: { ...action.mail, action: "reply" } }] },
    { outlook: true, actions: [{ ...action, mail: { ...action.mail, cc: null } }] },
    { groups: [{ ...group, token: "no" }] }, { employees: [upn] },
  ]) result(await submit({ work: JSON.stringify(invalid) }), "work");
  result(await submit({ work: "broken" }), "work");
  assert.equal(data.members, 0);
  assert.equal(data.folderChecks, 0);
  assert.deepEqual(data.keys, []);
  assert.deepEqual(rows.get(tenant), draft());
});

test("setup prevents audience changes from retaining excluded actors and refuses inaccessible or remote folders", async () => {
  const { submit, rows, data } = fixture(true, { profile });
  const work = JSON.stringify(assignment);
  result(await submit({ work: JSON.stringify({ ...assignment, groups: [{ ...group, backup: "other@company.example" }] }),
    audience: "selected", employees: upn }), "work");
  data.employeeActive = false;
  result(await submit({ work }), "work");
  assert.equal(data.folderChecks, 0);
  data.employeeActive = true;
  data.folderAccess = false;
  result(await submit({ work }), "work");
  data.folderAccess = true;
  data.remote = true;
  result(await submit({ work }), "work");
  data.remote = false;
  data.folderDrive = "different";
  result(await submit({ work }), "work");
  assert.deepEqual(rows.get(tenant), draft());
});
