import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudflareModel, workersAI } from "../src/cloudflare.ts";

test("the free model uses one account for multilingual retrieval, grounded answers and verification", async () => {
  const account = "e".repeat(32);
  const base = "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/";
  const text = "المشاركة تتطلب موافقة كل قارئ";
  const model = workersAI(account, async () => "dedicated-token", async (url, init) => {
    assert.equal(init?.redirect,"error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer dedicated-token");
    const body = JSON.parse(String(init?.body));
    if (url === base + "@cf/baai/bge-m3") {
      assert.deepEqual(body.text, [text]);
      return Response.json({ success:true, result:{ data:[Array(1024).fill(1)] } });
    }
    assert.equal(url,base + cloudflareModel);
    assert.equal(body.response_format.type, "json_schema");
    assert.ok(body.messages[1].content.includes(text));
    const verify = body.response_format.json_schema.properties.verdicts;
    return Response.json({ success:true, result:{ response:verify ? { verdicts:["supported"] } :
      JSON.stringify({ evidence: "كل قارئ", answer:text }) } });
  });
  assert.equal((await model.embed([text],"query"))[0]?.length,model.dimensions);
  const claims = await model.generate("من يجب أن يوافق؟", [{ id:5, text }]);
  assert.equal(claims[0]?.evidence,5);
  assert.deepEqual(await model.verify("من يجب أن يوافق؟",claims),[true]);
  assert.ok(model.interpret && model.plan && model.verifyObjective);
});

test("daily quota stops all clients on that account until UTC reset, with no paid fallback", async t => {
  t.mock.timers.enable({ apis:["Date"], now:Date.UTC(2026,11,29,23,59,58) });
  let calls = 0;
  const make = () => workersAI("f".repeat(32), async () => "one-key", async () => {
    calls++;
    return Response.json({ success:false, errors:[{ code:3036, message:"private" }] },{ status:429 });
  });
  const first = make();
  await assert.rejects(first.embed(["one"],"query"),/allowance exhausted/);
  assert.equal(first.pausedUntil?.(),Date.UTC(2026,11,30));
  await assert.rejects(make().verify("q",[{statement:"test",quote:"test"}]),/allowance exhausted/);
  assert.equal(calls,1);
  t.mock.timers.tick(2500);
  await assert.rejects(make().embed(["one"],"query"),/allowance exhausted/);
  assert.equal(calls,2);
  const malformed = workersAI("d".repeat(32),async () => "two-key",async () =>
    Response.json({ success:true,result:{data:[[1,2]]} }));
  await assert.rejects(malformed.embed(["x"],"passage"),/Invalid embeddings/);
  assert.throws(() => workersAI("../",async () => "bad"),/Invalid Workers/);
});
