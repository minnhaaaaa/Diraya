import { test } from "node:test";
import assert from "node:assert/strict";
import { replyTiming } from "../src/deliveries.ts";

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
