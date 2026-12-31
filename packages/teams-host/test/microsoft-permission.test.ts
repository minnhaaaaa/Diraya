import assert from "node:assert/strict";
import { test } from "node:test";
import { coalesceChecks } from "../../company-brain/src/db.ts";
import { personalMessages } from "../../company-brain/src/messages.ts";
import { employeeChats } from "../../company-brain/src/source-contract.ts";
import { access, timedMicrosoft } from "../src/access.ts";
import { execution } from "../src/actions.ts";
import { purpose, type Destination } from "../src/permissions.ts";
import type { Settings } from "../src/deployment.ts";

test("read-only Microsoft source metadata never authorises a Graph call", async () => {
  const tenant = "org", actor = "reader";
  const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
  const channels = "11111111-1111-1111-1111-111111111111:19:ops@thread.tacv2";
  const resources = { teams: employeeChats, teamsChannels: channels, teamsMeetings: "me", outlook: "me" };
  const enabled = Object.keys(resources) as (keyof typeof resources)[];
  let eligible = true, enrolled = true, directory = 0, graph = 0;
  const timings: Record<string, unknown>[] = [];
  const settings = {
    graphTiming: (entry: Record<string, unknown>) => timings.push(entry),
    tenant, limits: { tools: enabled }, policy: {
      revision: "1", personalChats: true, teamsMeetings: true, outlook: true,
      channels: [{ id: channels, label: "Operations" }],
    },
    accounts: { employee: (id: string) => id === actor }, available: () => true,
    eligible: async () => { directory++; return eligible; },
    enrolled: async () => enrolled,
    personalToken: async () => ({ token: "delegated", subject: actor }),
    db: { query: async (sql: string, [, source]: [string, keyof typeof resources]) => ({
      rows: [sql.includes("brain_source_changes") ? { revision: "1", resources: [resources[source]] } :
        { revision: "2", enabled }],
    }) },
    request: async (url: string, init: RequestInit) => {
      graph++;
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer delegated");
      assert.equal(new URL(url).pathname, "/v1.0/me/calendar/calendarView");
      return Response.json({ value: [] });
    },
  } as unknown as Settings;
  const bindings = access("application", settings, undefined, settings.enrolled).microsoftMessages!;
  const reader = personalMessages(settings.db, tenant, bindings, async () => true);
  const check = async () => {};
  for (const source of enabled) {
    const grant = await bindings.permission!(tenant, source, q);
    assert.ok(grant && !("token" in grant));
    assert.deepEqual(grant.resources, [resources[source]]);
    assert.ok(await reader.available(source, q, check));
  }
  const stamp = await reader.available("teamsMeetings", q, check);
  assert.ok(stamp);
  assert.equal(directory, 0);
  const search = () => reader.search("teamsMeetings", q, check, "planning", stamp);
  assert.equal((await search()).size, 0);
  assert.deepEqual(timings, [{ event: "graph_timing", stage: "calendar", status: 200, elapsedMs: timings[0]?.elapsedMs }]);
  assert.equal(directory, 1);
  assert.equal(graph, 1);
  eligible = false;
  await assert.rejects(search());
  assert.equal(directory, 2);
  assert.equal(graph, 1);
  enrolled = false;
  assert.equal(await reader.available("teamsMeetings", q, check), undefined);
  assert.equal(directory, 2);
  assert.equal(access("application", settings).microsoftMessages?.permission, undefined);
});

test("parallel personal reads can share a pending directory check but never a stale grant", async () => {
  const tenant = "org", actor = "reader";
  const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
  let checks = 0, tokens = 0;
  const member = coalesceChecks(async (id: string) => ++checks === 1 && id === actor);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const settings = {
    tenant, limits: { tools: ["outlook", "teamsMeetings"] },
    policy: { revision: "1", teamsMeetings: true, outlook: true },
    accounts: { employee: (id: string) => id === actor }, available: () => true,
    eligible: (_: string, id: string) => member(id),
    personalToken: async () => { tokens++; return { token: "delegated", subject: actor }; },
    db: { query: async (sql: string) => {
      await pending;
      return { rows: [sql.includes("brain_source_changes") ? { revision: "1", resources: ["me"] } :
        { revision: "2", enabled: ["outlook"] }] };
    } },
  } as unknown as Settings;
  const bindings = access("application", settings).microsoftMessages!;
  const mail = bindings.delegated(tenant, "outlook", q);
  const disabled = bindings.delegated(tenant, "teamsMeetings", q);
  await Promise.resolve();
  assert.equal(checks, 1);
  assert.equal(tokens, 0);
  release();
  assert.ok(await mail);
  assert.equal(await disabled, null);
  assert.equal(await bindings.delegated(tenant, "outlook", q), null);
  assert.equal(checks, 2);
  assert.equal(tokens, 1);
});

test("mail bookkeeping never carries directory authority into a model, file, provider or shared read", async () => {
  const actor = "employee", scope = { tenant: "org", drive: "docs" };
  const route: Destination = { key: "notify", actors: [actor], minutes: 5,
    mail: { action: "outlook_send", to: ["recipient@example.com"] } };
  const policy = { revision: "current", outlook: true, actions: [route] };
  const request = { actor, audience: [actor], assignment: crypto.randomUUID(),
    assignmentRevision: "2", purpose: purpose(policy, route) };
  const created = new Date();
  let directory = 0, internal = 0, tokens = 0;
  let active = true, shared = false;
  const settings = {
    tenant: scope.tenant, drives: [scope.drive], policy, limits: { tools: ["outlook"] },
    available: () => true, accounts: { employee: () => "employee-session" },
    eligible: async () => { directory++; return false; },
    enrolled: async () => { internal++; return active; },
    personalToken: async () => { tokens++; return { token: "private", subject: actor }; },
    db: { query: async (sql: string) => ({ rows: [sql.includes("teams_personal_choices")
      ? { enabled: ["outlook"], revision: "2" }
      : { owner_id: actor, destination: shared ? "room" : null,
          purpose: request.purpose, created_at: created, start_activity: "original" }] }) },
  } as unknown as Settings;
  const host = access("application", settings, id => settings.enrolled!(scope.tenant, id), settings.enrolled);
  assert.ok(await host.authorize(scope, "read", request));
  assert.ok(await host.orchestration!(scope, request));
  assert.equal(internal, 2);
  assert.equal(directory, 0);
  assert.equal(await host.authorize(scope, "generate", request), false);
  assert.equal(await host.reader(actor), null);
  assert.equal(await host.microsoftMessages!.delegated(scope.tenant, "outlook", request), null);
  assert.equal(tokens, 0);
  assert.equal(await host.authorize(scope, "read", { ...request, purpose: "unrecognised" }), false);
  shared = true;
  assert.equal(await host.authorize(scope, "read", request), false);
  assert.equal(directory, 5);
  const verify = () => execution(settings)!.send!.authorizeSend(
    { tenant: scope.tenant, actor, conversation: "private" }, "verify",
    { id: request.assignment, revision: request.assignmentRevision, planRevision: 1 },
    null, new Date(created.getTime() + route.minutes * 60_000),
  );
  assert.equal(await verify(), null);
  assert.equal(directory, 6);
  assert.equal(tokens, 0);
  active = false;
  assert.equal(await host.authorize(scope, "read", request), false);
  assert.equal(await host.orchestration!(scope, request), null);
  assert.equal(await verify(), null);
  assert.equal(directory, 6);
});

test("Microsoft timing distinguishes directory, list, post and mail without recording personal data", async () => {
  const events: Record<string, unknown>[] = [];
  const request = timedMicrosoft(entry => events.push(entry), async () => new Response("private", { status: 200 }));
  for (const path of ["users/private", "chats/private/messages", "chats/private/messages/private", "me/mailFolders/private/messages"])
    await request("https://graph.microsoft.com/v1.0/" + path + "?q=private", { headers: {Authorization: "private"} });
  assert.deepEqual(events.map(e => e.stage), ["directory", "chat_list", "post", "mail"]);
  for (const e of events) assert.deepEqual(Object.keys(e).sort(), ["elapsedMs", "event", "stage", "status"]);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  const broken = timedMicrosoft(e => { events.push(e); throw Error("observer"); }, async () => { throw Error("transport"); });
  await assert.rejects(broken("https://graph.microsoft.com/v1.0/users/private"), /transport/);
  assert.equal(events.at(-1)?.status, 0);
});
