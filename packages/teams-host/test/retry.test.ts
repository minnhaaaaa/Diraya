import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { NotSent, runRetries } from "../src/index.ts";
import { replyText, simulate } from "../dev/world.ts";

const world = await simulate();
const { db, state, sent, events, seenByModel, retry, later } = world;
after(() => db.close());
beforeEach(async () => {
  await db.query("DELETE FROM assignments");
  for (const list of [sent, events, seenByModel]) list.length = 0;
  Object.assign(state, {
    enabled: new Set(["sara", "omar"]),
    failModel: false,
    sendError: null,
    onGenerate: () => {},
  });
});

const question = "What delivery date is in the supplier agreement?";
async function ask(actor = "sara") {
  assert.equal((await world.post(world.activity(actor, "message", question))).status, 200);
  await world.settle();
}
const texts = () => sent.map(({ reply }) => replyText(reply));
async function saved() {
  const { rows } = await db.query<{ state: string; attempts: number }>("SELECT state,attempts FROM teams_replies");
  assert.equal(rows.length, 1);
  return rows[0]!;
}
// Put the stored row back to how a crash at that moment would leave it.
const crashed = (at: "pending" | "sending") =>
  db.query("UPDATE teams_replies SET state=$1,reply=NULL,delivered_at=NULL", [at]);

test("tell the employee about a delay once, then answer when the model is back", async () => {
  state.failModel = true;
  await ask();
  assert.match(texts()[0]!, /longer than usual/);
  assert.equal(await retry(), 0, "wait before trying again");
  state.failModel = false;
  await later();
  assert.equal(await retry(), 1);
  assert.equal(sent.length, 2);
  assert.match(texts()[1]!, /14 March/);
  assert.equal(sent[1]!.conversation, "chat-sara");
  assert.deepEqual(await saved(), { state: "delivered", attempts: 2 });
  await later();
  assert.equal(await retry(), 0);
});

test("stop after three attempts and say so once", async () => {
  state.failModel = true;
  await ask();
  for (let i = 0; i < 5; i++) {
    await later();
    await retry();
  }
  assert.equal(events.filter((e) => e === "answer_failed").length, 3);
  assert.equal(sent.length, 2);
  assert.match(texts()[1]!, /couldn’t finish/);
  assert.equal((await saved()).state, "failed");
});

test("recover a question after a crash before or after the evidence was checked", async () => {
  await ask();
  await crashed("pending");
  await later();
  await retry();
  assert.equal(sent.length, 2);
  assert.match(texts()[1]!, /14 March/);
  assert.equal((await saved()).state, "delivered");

  // Crash on the last allowed attempt.
  await crashed("pending");
  await db.query("UPDATE teams_replies SET attempts=3");
  await later();
  seenByModel.length = 0;
  await retry();
  assert.equal(seenByModel.length, 0);
  assert.match(texts()[2]!, /couldn’t finish/);
});

test("never send again when a crash or lost response leaves the outcome unknown", async () => {
  await ask();
  await crashed("sending");
  await later();
  assert.equal(await retry(), 0);
  assert.equal(sent.length, 1);
  assert.equal((await saved()).state, "unconfirmed");

  await db.query("DELETE FROM assignments");
  state.sendError = new Error("connection reset");
  await ask();
  state.sendError = null;
  await later();
  assert.equal(await retry(), 0);
  assert.equal(sent.length, 1);
  assert.equal((await saved()).state, "unconfirmed");
});

test("retry a reply that Teams postponed, but not one it refused", async () => {
  state.sendError = new NotSent("busy", true);
  await ask();
  assert.equal((await saved()).state, "pending");
  state.sendError = null;
  await later();
  await retry();
  assert.equal(sent.length, 1);
  assert.match(texts()[0]!, /14 March/);

  await db.query("DELETE FROM assignments");
  state.sendError = new NotSent("blocked", false);
  await ask();
  state.sendError = null;
  await later();
  assert.equal(await retry(), 0);
  assert.equal((await saved()).state, "failed");
  assert.equal(sent.length, 1);
});

test("use current access on a retry", async () => {
  state.failModel = true;
  await ask();
  state.failModel = false;
  state.enabled.delete("sara");
  await later();
  seenByModel.length = 0;
  await retry();
  assert.equal(seenByModel.length, 0);
  assert.equal(sent.length, 1);
  assert.equal((await saved()).state, "withheld");
});

test("do not repeat a question whose source was withdrawn", async () => {
  state.failModel = true;
  await ask();
  state.failModel = false;
  await db.query("UPDATE assignment_revisions SET source_withdrawn=true");
  await later();
  seenByModel.length = 0;
  await retry();
  assert.equal(seenByModel.length, 0);
  assert.match(texts()[1]!, /couldn’t finish/);
});

test("do not answer a question more than a day late", async () => {
  state.failModel = true;
  await ask();
  state.failModel = false;
  await db.query("UPDATE teams_replies SET accepted_at=now()-interval '25 hours'");
  await later();
  await retry();
  assert.match(texts()[1]!, /couldn’t finish/);
  assert.equal((await saved()).state, "failed");
});

test("concurrent workers and a slow earlier attempt produce one reply", async () => {
  state.failModel = true;
  await ask();
  state.failModel = false;
  await later();
  await Promise.all([retry(), retry(), retry()]);
  assert.equal(texts().filter((t) => t.includes("14 March")).length, 1);

  await db.query("DELETE FROM assignments");
  sent.length = 0;
  // Another worker claims the question while this one is still waiting for the model.
  const work: Promise<unknown>[] = [];
  state.onGenerate = () => {
    state.onGenerate = () => {};
    work.push(db.query("UPDATE teams_replies SET attempts=attempts+1"));
  };
  await ask();
  await Promise.all(work);
  assert.equal(sent.length, 0);
  assert.ok(events.includes("superseded"));
});

test("the timer survives a failed pass and stops on request", async () => {
  const stop = new AbortController();
  const errors: unknown[] = [];
  let passes = 0;
  const pass = async () => {
    if (++passes === 1) throw new Error("database restarting");
    stop.abort();
    return 0;
  };
  await runRetries(pass, stop.signal, 1, (e) => errors.push(e));
  assert.equal(passes, 2);
  assert.equal(errors.length, 1);
});
