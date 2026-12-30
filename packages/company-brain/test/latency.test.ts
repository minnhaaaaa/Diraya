import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedMessages, readMessages } from "../src/connected.ts";
import { workersAI } from "../src/cloudflare.ts";

test("read up to three messages at a time, retain order, and stop on a failed batch", async () => {
  let active = 0, peak = 0;
  const calls: number[] = [];
  const read = async (n: number) => {
    ++active;
    peak = Math.max(peak, active);
    calls.push(n);
    await new Promise<void>(resolve => setImmediate(resolve));
    --active;
    if (n === 0) throw new Error("Access changed");
    return n;
  };
  const ids = [5,4,3,2,1];
  assert.deepEqual(await readMessages(ids,read),ids);
  assert.equal(peak,3);
  calls.length = 0;
  await assert.rejects(readMessages([1,0,3,4],read),/Access changed/);
  assert.deepEqual(calls,[1,0,3]);
  assert.equal(active,0);
});

test("single document question keeps the employee wording and needs no additional planning inference", () => {
  const model = workersAI("a".repeat(32), async () => "test", async () => {
    throw new Error("No inference expected");
  });
  const direct = model.plan!.directQuestion!;
  for (const objective of ["Which page covers access?", "مين يقدر يفتح الملف؟"]) {
    const brief = {objective, constraints:[], interpretation: {
      intent:"question" as const, explicitCompletion:false, constraintRoles:[],
    }};
    assert.deepEqual(direct(brief,["search"]),{tool:"search",question:objective,dependencies:[]});
    assert.equal(direct({...brief,objective:objective+" "+objective},["search"]),undefined);
    assert.equal(direct({...brief,constraints:["Only current"]},["search"]),undefined);
    assert.equal(direct({...brief,interpretation:{...brief.interpretation,intent:"action"}},["search"]),undefined);
    assert.equal(direct(brief,["outlook"]),undefined);
    assert.equal(direct(brief,["search","gmail"]),undefined);
    assert.equal(direct(brief,[]),undefined);
  }
});

for (const source of ["gmail", "slack"] as const) {
  test(source + " checks the active grant at each request and rejects a late withdrawal", async () => {
    const actor = "reader", tenant = "org";
    const request = {actor, audience:[actor], assignment:"a", assignmentRevision:"1", purpose:"question"};
    let checks = 0, revoked = false, withdraw = false;
    const before: number[] = [];
    const grant = { actor, tenant, revision:"1", selectionRevision:"2", resources:["T1:C1"],
      subject:actor, token:"scoped", workspace:"T1" };
    const messages = connectedMessages({source, tenant, request, access: async () => {
      checks++;
      if (revoked) throw new Error("Access changed");
      return grant;
    }, config: {
      delegated: async () => grant,
      request: async (_, init) => {
        before.push(checks);
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer scoped");
        revoked = withdraw;
        return Response.json(source === "slack" ? {ok:true,results:{messages:[]}} : {messages:[]});
      },
    }});
    assert.deepEqual(await messages.search("question"), {hits:[], revision:"2"});
    // Slack additionally needs the employee's current channel list.
    assert.deepEqual(before, [source === "gmail" ? 1 : 2]);
    assert.equal(checks, before[0]! + 1);
    withdraw = true;
    await assert.rejects(messages.search("question"), /Access changed/);
    assert.equal(before.length, 2);
    await assert.rejects(messages.search("question"), /Access changed/);
    assert.equal(before.length, 2);
  });
}
