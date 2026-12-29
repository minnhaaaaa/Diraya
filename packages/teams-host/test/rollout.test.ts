import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { enrolments, type Configuration } from "../../company-brain/src/enrolment.ts";
import { installationClients } from "../src/rollout.ts";

test("two real rollout queues recover a lost response, isolate partial installs and stop on changed approval",
    { timeout: 30000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../../company-brain/enrolment.sql", import.meta.url), "utf8"));
  const key = randomBytes(32).toString("base64url");
  let registry = enrolments(db, key, 2);
  const selected = randomUUID(), all = randomUUID(), appId = randomUUID(), manifest = randomUUID();
  const first = randomUUID(), second = randomUUID(), excluded = randomUUID();
  const config: Configuration = {
    actor: randomUUID(), audience: "selected", employees: [{ id: first, upn: "one@example.test" }],
    provider: "gemini", model: "gemini-probe", apiKey: "provider-test-only",
    site: "https://probe.sharepoint.com", host: "probe.sharepoint.com", drive: "library", retentionDays: "1",
    indexRequested: false, teams: { appId, manifest },
  };
  for (const tenant of [selected, all]) {
    await registry.register(tenant, tenant);
    const choices: Configuration = tenant === selected ? config : { ...config, audience: "all", employees: [] };
    assert.equal(await registry.save(tenant, 0, choices), "saved");
    assert.equal(await registry.provisionOne(async () => "db-" + tenant), true);
  }

  // Same app and employee IDs, different directory tokens, catalog IDs and receipts.
  const catalogs = new Map<string, string>([[selected, randomUUID()], [all, randomUUID()]]);
  const writes: string[] = [], scans: string[] = [], intents: string[] = [];
  const received = new Set<string>();
  let lag = true, reject = true, withdraw = false, calls = 0;
  const request: typeof fetch = async (input, init) => {
    calls++;
    const url = new URL(String(input));
    if (url.origin === "https://login.microsoftonline.com") {
      const directory = url.pathname.split("/")[1]!;
      const form = new URLSearchParams(String(init?.body));
      if (!catalogs.has(directory) || form.get("client_id") !== appId ||
          form.get("grant_type") !== "client_credentials" || form.get("scope") !== "https://graph.microsoft.com/.default")
        return new Response(null, { status: 403 });
      return Response.json({ access_token: "service-" + directory, expires_in: 3600 });
    }
    const tenant = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer service-/, "") ?? "";
    const catalog = catalogs.get(tenant);
    assert.ok(catalog && url.origin === "https://graph.microsoft.com");
    const path = url.pathname.slice("/v1.0".length);
    const user = (id: string) => ({ id, userType: "Member", accountEnabled: true, userPrincipalName: id + "@example.test" });
    if (path === "/users") {
      scans.push(tenant);
      return Response.json(url.searchParams.has("$skiptoken")
        ? { value: [user(first), user(second), { ...user(excluded), accountEnabled: false }] }
        : { value: [user(first), { ...user(excluded), userType: "Guest" }],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/users?$skiptoken=private-cursor" });
    }
    if (path === "/appCatalogs/teamsApps") return Response.json({ value: [{
      id: catalog, externalId: manifest, distributionMethod: "organization",
      appDefinitions: [{ publishingState: "published", bot: { id: appId } }],
    }] });
    const actor = path.split("/")[2]!;
    if (path === "/users/" + actor) return Response.json(user(actor));
    const target = tenant + "/" + actor;
    if (init?.method === "POST") {
      writes.push(target);
      const current = await registry.get(tenant);
      if (current?.config?.rollout?.members[actor] === "checking") intents.push(target);
      if (!String(init.body).includes("/teamsApps/" + catalog)) return new Response(null, { status: 403 });
      if (tenant === all && actor === first && reject) return new Response(null, { status: 400 });
      received.add(target);
      if (tenant === selected) throw new Error("Lost response");
      return new Response(null, { status: 201 });
    }
    if (withdraw && tenant === selected && actor === second) {
      await registry.save(tenant, 2, { ...config, teams: undefined });
    }
    const found = received.has(target) && !(tenant === selected && lag);
    return Response.json({ value: found ? [{ id: "receipt", teamsApp: { id: catalog } }] : [] });
  };
  const clients = installationClients(manifest, appId, "app-test", request);
  const step = () => registry.rolloutOne(clients);
  const pulse = async () => {
    for (const role of ["application", "worker"] as const) await registry.heartbeat(role, await registry.active());
  };
  const drain = async () => {
    for (let n = 0; n < 15; n++) {
      await db.query("UPDATE diraya_enrolments SET install_after=now() WHERE install_after IS NOT NULL");
      if (!await step()) return;
    }
    assert.fail("Queue did not settle");
  };

  await registry.heartbeat("application", await registry.active());
  await step();
  assert.equal(calls, 0);
  await pulse();
  for (let n = 0; n < 8 && !received.has(selected + "/" + first); n++) await step();
  assert.equal((await registry.get(selected))?.config?.rollout?.members[first], "checking");
  registry = enrolments(db, key, 2);
  // The destination can still be stale on the first check after a restart.
  await db.query("UPDATE diraya_enrolments SET install_after='-infinity' WHERE tenant=$1", [selected]);
  await step();
  assert.equal((await registry.get(selected))?.config?.rollout?.members[first], "checking");
  assert.equal(writes.filter(w => w === selected + "/" + first).length, 1);
  lag = false;
  await drain();
  assert.equal((await registry.get(selected))?.installation?.state, "complete");
  const partial = (await registry.get(all))?.installation;
  assert.ok(partial && partial.state === "attention" && partial.total === 2 && partial.failed === 1 && partial.verified === 1);
  assert.deepEqual(scans, [all, all]);
  reject = false;
  await registry.retry(all, 1);
  await drain();
  assert.equal((await registry.get(all))?.installation?.verified, 2);

  withdraw = true;
  assert.equal(await registry.save(selected, 1, { ...config, employees: [{ id: second, upn: "two@example.test" }] }), "saved");
  await pulse();
  await drain();
  assert.equal((await registry.get(selected))?.version, 3);
  assert.equal((await registry.get(selected))?.config?.rollout, undefined);
  assert.deepEqual(intents, writes);
  assert.deepEqual(writes.sort(), [
    selected + "/" + first, all + "/" + first, all + "/" + first, all + "/" + second,
  ].sort());
  const stored = JSON.stringify((await db.query("SELECT * FROM diraya_enrolments")).rows);
  for (const value of [first, second, "private-cursor", "provider-test-only"]) assert(!stored.includes(value));
});
