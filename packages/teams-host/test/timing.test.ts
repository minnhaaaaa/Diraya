import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { deliveries, replyTiming } from "../src/deliveries.ts";

test("count the actual Teams receipt against five seconds, with no user or message identifiers", () => {
  const first = "1700000059899";
  assert.deepEqual(replyTiming(first,"1700000064899",false,"answer"),
    {event:"reply_timing",kind:"answer",chat:"private",elapsedMs:5000,timing:"within_target"});
  assert.deepEqual(replyTiming(first,"1700000064900",true,"answer"),
    {event:"reply_timing",kind:"answer",chat:"group",elapsedMs:5001,timing:"late"});
  for (const last of ["opaque-id","1700000059898","", "00000"]) {
    assert.deepEqual(replyTiming(first,last,true,"other"),
      {event:"reply_timing",kind:"other",chat:"group",timing:"unknown"});
  }
});

test("a status has its own timing and cannot follow a fast, retried or already delivered reply", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE TABLE assignments(tenant text,id uuid,PRIMARY KEY(tenant,id));");
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  const to = { id: "1700000059899", actor: "employee", tenant: "tenant", conversation: "chat",
    serviceUrl: "https://teams.example", from: { id: "employee" }, bot: { id: "bot" } };
  const sent: string[] = [];
  const timings: string[] = [];
  const host = () => deliveries(db, to.tenant, async (address, reply) => {
    assert.ok("text" in reply);
    sent.push(reply.text);
    return String(Number(address.id) + (reply.text === "final" ? 6000 : 1900));
  }, entry => timings.push(entry.kind + ":" + entry.timing));
  const deliver = host();
  const final = { textFormat: "plain", text: "final" } as const;
  const allowed = t.mock.fn(async () => true);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });

  // Eligibility already took 500 ms. The delay is measured from receipt.
  deliver.whenSlow(to, "en", Date.now() - 500, allowed);
  deliver.whenSlow(to, "en", Date.now(), allowed);
  t.mock.timers.tick(1299);
  assert.equal(allowed.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(allowed.mock.callCount(), 1);
  await setImmediate();
  await deliver(to, "reply", final, "answer");
  await deliver(to, "reply", final, "answer");
  assert.deepEqual(timings, ["checking:within_target", "answer:late"]);
  assert.deepEqual(sent, ["I’m checking what you can access. I’ll post the answer here.", "final"]);

  const fast = { ...to, id: "1700000067000" };
  deliver.whenSlow(fast, "ar", Date.now(), allowed);
  await deliver(fast, "reply", final, "answer");
  t.mock.timers.tick(1800);
  assert.equal(allowed.mock.callCount(), 1);
  // A replay on a different process has no access to the original timer.
  host().whenSlow(fast, "ar", Date.now(), allowed);
  t.mock.timers.tick(1800);
  await setImmediate();
  assert.equal(allowed.mock.callCount(), 2);
  assert.equal(sent.length, 3);

  // A slow directory check must neither hold up the answer nor post afterwards.
  const race = { ...to, id: "1700000071000" };
  let release!: (ok: boolean) => void;
  deliver.whenSlow(race, "ar", Date.now(), () => new Promise(resolve => { release = resolve; }));
  t.mock.timers.tick(1800);
  await deliver(race, "reply", final, "answer");
  release(true);
  deliver.whenSlow({ ...to, id: "denied" }, "ar", Date.now(), async () => false);
  deliver.whenSlow({ ...to, id: "late" }, "en", Date.now() - 5000, allowed);
  t.mock.timers.tick(1800);
  await setImmediate();
  assert.equal(allowed.mock.callCount(), 2);
  assert.equal(sent.length, 4);
});
