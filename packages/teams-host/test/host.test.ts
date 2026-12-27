import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { replyText, simulate } from "../dev/world.ts";

const world = await simulate();
const { state, sent, events, seenByModel, db } = world;
after(() => db.close());
beforeEach(() => {
  for (const list of [sent, events, seenByModel]) list.length = 0;
  Object.assign(state, {
    enabled: new Set(["sara", "omar"]),
    failModel: false,
    failSend: false,
    onGenerate: () => {},
  });
});

const question = "What delivery date is in the supplier agreement?";
async function ask(actor: string, id: string, text = question) {
  const { status } = await world.post(world.activity(actor, id, text));
  await world.settle();
  return status;
}
const receipts = async (activity: string) =>
  (await db.query<{ reply: string | null }>("SELECT reply FROM teams_replies WHERE activity=$1", [activity])).rows;

test("answer in the employee's own chat with the cited page and record delivery", async () => {
  assert.equal(await ask("sara", "answer"), 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.to, "sara");
  assert.equal(sent[0]!.conversation, "chat-sara");
  const text = replyText(sent[0]!.reply);
  assert.match(text, /14 March/);
  assert.match(text, /Supplier agreement\.pdf · Page 1/);
  assert.match(text, /https:\/\/sharepoint\.example\/agreement/);
  assert.deepEqual(await receipts("answer"), [{ reply: "reply-1" }]);
});

test("a colleague without access learns nothing about the restricted file", async () => {
  assert.equal(await ask("omar", "restricted"), 200);
  const restricted = replyText(sent[0]!.reply);
  assert.doesNotMatch(restricted, /14 March|agreement|delivery|restricted|permission|access/i);
  assert.ok(!seenByModel.some((text) => text.includes("14 March")));
  // The wording must match a question about something that does not exist.
  await ask("omar", "missing", "What parking spaces does the warehouse provide?");
  assert.equal(replyText(sent[1]!.reply), restricted);
});

test("answer a redelivered message once", async () => {
  const body = world.activity("sara", "twice", question);
  const statuses = await Promise.all([world.post(body), world.post(body), world.post(body)]);
  await world.settle();
  await world.post(body);
  await world.settle();
  assert.deepEqual(statuses.map((r) => r.status), [200, 200, 200]);
  assert.equal(sent.length, 1);
  assert.equal(events.filter((e) => e === "duplicate").length, 3);
});

test("save nothing and call no model for an employee who is not enabled", async () => {
  assert.equal(await ask("stranger", "stranger"), 200);
  assert.match(replyText(sent[0]!.reply), /isn’t enabled/);
  assert.equal((await receipts("stranger")).length, 0);
  assert.equal(seenByModel.length, 0);
});

test("send nothing if the employee is disabled while the model is running", async () => {
  state.onGenerate = () => state.enabled.delete("sara");
  await ask("sara", "disabled");
  assert.equal(sent.length, 0);
  assert.ok(events.includes("withheld"));
  assert.deepEqual(await receipts("disabled"), [{ reply: null }]);
});

test("report a model outage honestly and keep the question", async () => {
  state.failModel = true;
  await ask("sara", "outage");
  assert.match(replyText(sent[0]!.reply), /couldn’t finish/);
  const saved = await db.query(
    `SELECT r.checked_at FROM assignments a JOIN assignment_revisions r ON r.assignment=a.id
      WHERE a.start_activity='outage' AND r.question=$1`,
    [question],
  );
  assert.deepEqual(saved.rows, [{ checked_at: null }]);
});

test("never record a failed delivery as delivered", async () => {
  state.failSend = true;
  assert.equal(await ask("sara", "undelivered"), 200);
  assert.ok(events.includes("delivery_failed") && !events.includes("delivered"));
  assert.deepEqual(await receipts("undelivered"), [{ reply: null }]);
});

test("reject credentials, empty messages and long questions before storage", async () => {
  await ask("sara", "secret", "Is password: hunter2-hunter2 still valid?");
  await ask("sara", "empty", "  ");
  await ask("sara", "long", "x".repeat(2001));
  assert.match(replyText(sent[0]!.reply), /can’t process/);
  assert.match(replyText(sent[1]!.reply), /as text/);
  assert.match(replyText(sent[2]!.reply), /too long/);
  const saved = await db.query("SELECT 1 FROM assignments WHERE start_activity IN ('secret','empty','long')");
  assert.equal(saved.rows.length, 0);
});

test("reply to an Arabic question in Arabic", async () => {
  await ask("omar", "arabic", "ما موعد التسليم في الاتفاقية؟");
  assert.match(replyText(sent[0]!.reply), /لم أجد أدلة كافية/);
});

test("stay silent in group chats until they are supported", async () => {
  const body = world.activity("sara", "group", question);
  body.conversation.conversationType = "groupChat";
  assert.equal((await world.post(body)).status, 200);
  await world.settle();
  assert.equal(sent.length, 0);
  assert.deepEqual(events, ["ignored"]);
});
