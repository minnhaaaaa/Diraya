import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { enrolments, type Configuration } from "../src/enrolment.ts";
import { firstLibrary } from "../src/fleet.ts";
import { selection, sourceManagement } from "../src/sources.ts";
import { selfService } from "../src/control.ts";
import type { Deployment } from "../src/runtime.ts";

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
  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()] as const;
  for (const tenant of [one,two,three]) await registry.register(tenant, tenant);
  await registry.register(one, "different");
  assert.equal((await registry.get(one))?.organisation, one);
  assert.deepEqual(await Promise.all([registry.save(one, 0, config), registry.save(one, 0, config)]), ["saved","stale"]);
  assert.equal(await registry.save(two, 0, config), "saved");
  assert.equal(await registry.save(three, 0, config), "capacity");
  assert.equal(await registry.save(two, 1, config), "stale");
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
  assert.equal(await registry.save(one,2,{ ...config, retentionDays:"7" }),"saved");
  await registry.heartbeat("worker",revisions);
  assert.equal((await registry.get(one))?.app,false);
  assert.equal((await registry.get(one))?.worker,false);
  assert.equal((await registry.get(two))?.worker,true);
  assert.equal(await registry.current({ tenant: one,version:2 }),false);
  assert.equal(await registry.current({ tenant: one,version:3 }),true);
  await db.exec("UPDATE diraya_enrolments SET worker_seen=now()-interval '5 minutes'");
  assert.equal((await registry.get(two))?.worker,false);
  const data = await db.query("SELECT * FROM diraya_enrolments");
  assert.doesNotMatch(JSON.stringify(data.rows), /test-secret|verified-database|private-error|test.sharepoint/);
  await assert.rejects(enrolments(db, randomBytes(32).toString("base64url"),2).get(two));
  await db.query("UPDATE diraya_enrolments SET envelope=(SELECT envelope FROM diraya_enrolments WHERE tenant=$1),version=1 WHERE tenant=$2",[two,one]);
  await assert.rejects(registry.get(one));
  assert.equal((await registry.get(two))?.config?.apiKey,config.apiKey);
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
