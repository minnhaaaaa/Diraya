import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { enrolments, type Configuration } from "../src/enrolment.ts";
import { firstLibrary, organisationSettings, workerReady } from "../src/fleet.ts";
import { coalesceChecks } from "../src/db.ts";
import { selection, sourceManagement } from "../src/sources.ts";
import { selfService, supervise } from "../src/control.ts";
import { setImmediate as nextTurn } from "node:timers/promises";
import { getEventListeners } from "node:events";
import type { Deployment } from "../src/runtime.ts";

test("coalesced checks never share a stale, failed or other reader's decision", async () => {
  let finish!: (ok: boolean) => void;
  const first = new Promise<boolean>(resolve => { finish = resolve; });
  const calls: string[] = [];
  const current = coalesceChecks(async (reader: string) => {
    calls.push(reader);
    if (calls.length === 1) return first;
    if (calls.length === 4) throw new Error("unavailable");
    return false;
  });
  const waiting = current("owner");
  assert.equal(current("owner"), waiting);
  assert.equal(await current("peer"), false);
  // The first read is still in flight, but a revocation has taken effect.
  assert.equal(await current("owner"), false);
  finish(true);
  assert.equal(await waiting, true);
  await assert.rejects(current("owner"), /unavailable/);
  assert.equal(await current("owner"), false);
  assert.deepEqual(calls, ["owner", "peer", "owner", "owner", "owner"]);
});

const config: Configuration = {
  actor: randomUUID(), audience: "all", employees: [], provider: "gemini", model: "gemini-test",
  apiKey: "test-secret", site: "https://test.sharepoint.com", drive: "drive", host: "test.sharepoint.com",
  retentionDays: "30", indexRequested: false,
};

test("enrolment reservations, encrypted profiles and fenced provisioning survive a restart", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../enrolment.sql", import.meta.url), "utf8"));
  const key = randomBytes(32).toString("base64url");
  const registry = enrolments(db, key, 2);
  const hints: string[] = [];
  await db.listen("diraya_provision", payload => { hints.push("provision:" + payload); });
  await db.listen("diraya_refresh", payload => { hints.push("refresh:" + payload); });
  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()] as const;
  for (const tenant of [one,two,three]) await registry.register(tenant, tenant);
  await registry.register(one, "different");
  assert.equal((await registry.get(one))?.organisation, one);
  assert.deepEqual(await Promise.all([registry.save(one, 0, config), registry.save(one, 0, config)]), ["saved","stale"]);
  assert.equal(await registry.save(two, 0, config), "saved");
  assert.equal(await registry.save(three, 0, config), "capacity");
  assert.deepEqual(hints.splice(0), ["provision:", "provision:"]);
  assert.equal(await registry.save(two, 1, config), "stale");
  assert.equal(await registry.provisionOne(async () => "unexpected", three), false);
  const passwords = new Map<string,string>();
  await registry.provisionOne(async (id,password) => {
    passwords.set(id, password);
    throw new Error("private-error");
  });
  assert.equal((await registry.get(one))?.phase, "failed");
  assert.equal(await registry.save(one, 1, config), "saved");
  const restarted = enrolments(db, key, 2);
  await restarted.provisionOne(async (id, password) => {
    assert.equal(id, two);
    assert.equal(await registry.save(two, 1, config), "stale");
    await db.exec("UPDATE diraya_enrolments SET until_at=now()-interval '1 minute' WHERE phase='provisioning'");
    await db.exec("UPDATE diraya_enrolments SET changed_at=now()-interval '1 day' WHERE phase='provisioning'");
    assert.equal(await registry.provisionOne(async (reclaimed,again) => {
      assert.equal(reclaimed, id);
      assert.equal(again, password);
      return "verified-database";
    }), true);
    return "late-database";
  });
  assert.equal((await registry.get(two))?.config?.database, "verified-database");
  // A worker that lost its lease cannot trigger another refresh.
  assert.deepEqual(hints.splice(0), ["refresh:", "provision:", "refresh:"]);
  await restarted.provisionOne(async (id,password) => {
    assert.equal(passwords.get(id),password);
    return "verified-database";
  });
  assert.equal(await restarted.provisionOne(async () => "unexpected"),false);
  const revisions = await registry.active();
  assert.equal(revisions.length,2);
  await registry.heartbeat("application",revisions);
  assert.equal((await registry.get(one))?.worker,false);
  assert.equal(await registry.save(one,2,{ ...config, drive:"other" }),"invalid");
  assert.equal(await registry.save(one,2,{ ...config, provider:"openai" }),"invalid");
  const sourceVersion = (await registry.get(one))!.config!.sourceVersion!;
  assert.ok(sourceVersion);
  const credential = registry.sourceVault({tenant: one, version: sourceVersion}).seal("employee", "proof");
  assert.equal(await registry.save(one,2,{ ...config, retentionDays:"7" }),"saved");
  const same = (await restarted.get(one))!.config!.sourceVersion!;
  assert.equal(restarted.sourceVault({tenant:one,version:same}).open("employee",credential),"proof");
  assert.throws(() => restarted.sourceVault({tenant:two,version:same}).open("employee",credential));
  assert.deepEqual(hints, ["refresh:", "refresh:"]);
  await registry.heartbeat("worker",revisions);
  assert.equal((await registry.get(one))?.app,false);
  assert.equal((await registry.get(one))?.worker,false);
  assert.equal((await registry.get(two))?.worker,true);
  assert.equal(await registry.current({ tenant: one,version:2 }),false);
  assert.equal(await registry.current({ tenant: one,version:3 }),true);
  await db.exec("UPDATE diraya_enrolments SET worker_seen=now()-interval '5 minutes'");
  assert.equal((await registry.get(two))?.worker,false);
  const limited = { ...config, audience: "selected" as const, employees: [{ id: randomUUID(), upn: "unit@example.org" }] };
  assert.equal(await registry.save(one,3,limited),"saved");
  assert.equal(await registry.save(one,4,config),"saved");
  const replaced = (await restarted.get(one))!.config!.sourceVersion!;
  assert.throws(() => restarted.sourceVault({tenant:one,version:replaced}).open("employee",credential));
  const data = await db.query("SELECT * FROM diraya_enrolments");
  assert.doesNotMatch(JSON.stringify(data.rows), /test-secret|verified-database|private-error|test.sharepoint/);
  await assert.rejects(enrolments(db, randomBytes(32).toString("base64url"),2).get(two));
  await db.query("UPDATE diraya_enrolments SET envelope=(SELECT envelope FROM diraya_enrolments WHERE tenant=$1),version=1 WHERE tenant=$2",[two,one]);
  await assert.rejects(registry.get(one));
  assert.equal((await registry.get(two))?.config?.apiKey,config.apiKey);
});

test("notifications during a refresh coalesce and wake only their own idle loop", async () => {
  const changes = new EventTarget(), stop = new AbortController();
  const refresh = () => changes.dispatchEvent(new Event("diraya_refresh"));
  let calls = 0, running = 0, simultaneous = 0;
  const loop = supervise(changes, "diraya_refresh", stop.signal, async () => {
    calls++;
    simultaneous = Math.max(simultaneous, ++running);
    if (calls === 1) { refresh(); refresh(); }
    await Promise.resolve();
    running--;
    return calls === 3; // A claimed job drains immediately.
  });
  try {
    await nextTurn();
    assert.equal(calls, 2);
    changes.dispatchEvent(new Event("diraya_rollout"));
    await nextTurn();
    assert.equal(calls, 2);
    refresh();
    await nextTurn();
    assert.equal(calls, 4);
    assert.equal(simultaneous, 1);
  } finally {
    stop.abort();
    await loop;
  }
  assert.equal(getEventListeners(changes, "diraya_refresh").length, 0);
});

test("organisation selection keeps actor and worker permissions scoped to the enrolled revision", () => {
  const actor = randomUUID(), other = randomUUID(), tenant = randomUUID();
  const template = { operations: ["sync","index","read","generate"] as const,
    limits: { revision: "1", tools: ["search" as const], parallelism: 1, maxSteps: 2, maxModelCalls: 8, maxReplans: 1 },
    workers: { librariesMs: 15000, assignmentsMs: 30000 } };
  const base = organisationSettings(config, tenant, template);
  assert.equal(base.DIRAYA_TEAMS_POLICY, undefined);
  assert.deepEqual(JSON.parse(base.DIRAYA_ORGANISATION).workers, { librariesMs: 15000 });
  const policy = { revision: "setup-1", background: { actors: [actor], until: new Date(Date.now()+360000).toISOString() } };
  const work = { options: {}, policy, members: [actor] };
  const all = organisationSettings({ ...config, work }, tenant, template);
  assert.deepEqual(JSON.parse(all.DIRAYA_TEAMS_POLICY!), policy);
  assert.equal(all.DIRAYA_EMPLOYEES, config.actor + "," + actor);
  assert.deepEqual(JSON.parse(all.DIRAYA_ORGANISATION).workers, template.workers);
  const selected = organisationSettings({ ...config, work, audience: "selected",
    employees: [{ id: other, upn: "selected@example.test" }] }, tenant, template);
  assert.equal(selected.DIRAYA_EMPLOYEES, other);
});

test("worker consent survives restart and fences concurrent renewal, disconnect and policy replacement", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../enrolment.sql", import.meta.url), "utf8"));
  const key = randomBytes(32).toString("base64url");
  const registry = enrolments(db, key, 2);
  const actor = randomUUID(), other = randomUUID(), tenant = randomUUID();
  const r = { tenant, version: 1 };
  const approval = { actors: [actor, other], until: new Date(Date.now()+360000).toISOString() };
  const work = { options: {}, policy: { revision: "setup-1", background: approval }, members: [actor,other] };
  await registry.register(tenant, tenant);
  await registry.save(tenant, 0, { ...config, work });
  await registry.provisionOne(async () => "runtime");
  const app = registry.watches(r, approval);
  const invitation = await app.status(actor);
  assert.ok(invitation && !invitation.connected);
  assert.equal(await app.status(randomUUID()), undefined);
  assert.ok(await invitation.accept("employee-secret"));
  assert.equal(await invitation.accept("different"), false);
  const worker = enrolments(db, key, 2).watches(r, approval);
  const grant = await worker.grant(actor);
  assert.equal(grant?.token, "employee-secret");
  assert.ok(grant && await grant.rotate("rotated-secret"));
  assert.equal(await grant.current(), true);
  assert.equal((await worker.grant(actor))?.token, "rotated-secret");
  assert.equal(await worker.grant(other), undefined);
  assert.doesNotMatch(JSON.stringify((await db.query("SELECT * FROM diraya_enrolments")).rows), /rotated-secret|employee-secret/);
  assert.doesNotMatch(JSON.stringify(await registry.get(tenant)), /rotated-secret/);
  await db.query("UPDATE diraya_enrolments SET watch_grants=jsonb_set(watch_grants,ARRAY[$1::text],watch_grants->$2::text)", [other,actor]);
  await assert.rejects(worker.grant(other));
  const late = await app.status(actor);
  const stale = await worker.grant(actor);
  assert.ok(await app.disconnect(actor));
  assert.equal(await late?.accept("late"), false);
  assert.equal(await stale?.rotate("stale"), false);
  assert.equal(await grant.current(), false);
  assert.equal(await worker.grant(actor), undefined);
  assert.ok(await (await app.status(actor))?.accept("fresh"));
  assert.equal(await registry.save(tenant, 1, config), "saved");
  assert.equal(await worker.grant(actor), undefined);
  assert.equal(await registry.watches({tenant,version:2}, approval).grant(actor), undefined);
});

test("self-service cannot expose a provisioner credential in the web or library runtime", () => {
  assert.equal(selfService({}), false);
  assert.equal(selfService({ DIRAYA_CONTROL_URL:"" }), true);
  assert.throws(() => selfService({ DIRAYA_PROVISION_URL:"sensitive" }), /private provisioner/);
});

test("first-run indexing needs opt-in, a current approval and live drive access, never overrides withdrawal", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const file of ["schema.sql","assignments.sql"])
    await db.exec(await readFile(new URL("../" + file, import.meta.url), "utf8"));
  const tenant = randomUUID();
  const models = { space:"test",dimensions:2 };
  let grant = false, requests = 0;
  const instance = { db, tenant, deployment: { host: {
    brain: { models }, sharePoint: {
      grant: async () => grant ? { token: "grant" } : null,
      request: async (url: string) => {
        assert.ok(url.startsWith("https://graph.microsoft.com/v1.0/drives/drive/root?"));
        requests++;
        return Response.json({ id: "root", webUrl: config.site + "/library", folder: {} });
      },
    },
  } } as unknown as Deployment<unknown> };
  const approve = { ...config,indexRequested:true };
  const current = async () => true;
  await firstLibrary(instance,config,current);
  await assert.rejects(firstLibrary(instance,approve,current));
  grant = true;
  await assert.rejects(firstLibrary(instance,approve,async () => false));
  assert.equal(requests,0);
  await firstLibrary(instance,approve,current);
  const saved = await selection(db,tenant,"sharepoint");
  assert.deepEqual(saved.resources,[config.drive]);
  const admin = sourceManagement({ db,models,admin:{tenant,actor:config.actor},
    authorize: current,connectors:{},reconcile:async () => {} });
  const result = await admin.run({ action:"disconnect",source:"sharepoint",revision:saved.revision });
  assert.equal(result.kind, "review");
  await admin.run({ action:"confirm",source:"sharepoint",token: result.token });
  const before = requests;
  await firstLibrary(instance,approve,current);
  assert.deepEqual((await selection(db,tenant,"sharepoint")).resources,[]);
  assert.equal(requests,before);
});

test("worker readiness rechecks shutdown after the database probe", async () => {
  const stop = new AbortController();
  const db = { query: async () => ({ rows: [] }) };
  assert.equal(await workerReady(db, stop.signal), true);
  assert.equal(await workerReady({ query: async () => { throw new Error("offline"); } }, stop.signal), false);
  const pending = workerReady(db, stop.signal);
  stop.abort();
  assert.equal(await pending, false);
  assert.equal(await workerReady(db, stop.signal), false);
});

test("pilot settings are private to the named directory",async()=>{
  const {scopedPilot}=await import("../src/fleet.ts");
  const raw=JSON.stringify({tenant:"one"});
  assert.equal(scopedPilot(raw,"one"),raw);
  assert.equal(scopedPilot(raw,"two"),undefined);
  assert.equal(scopedPilot("{","one"),undefined);
  assert.equal(scopedPilot(undefined,"one"),undefined);
});
