import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, begin, progress, retry, type Installer, type Rollout } from "../src/rollout.ts";
import type { Configuration } from "../src/enrolment.ts";

test("throttling respects Retry-After and an uncertain write is never repeated by retry", async () => {
  const plan: Rollout = { state:"pending", scanning:false, retries:0, members:{ one:"waiting" } };
  let attempts = 0;
  const client: Installer = {
    async members() { throw new Error("A selected rollout must not enumerate users"); },
    async install(_actor,before) {
      if (await before()) {
        attempts++;
        if (attempts === 1) throw { reason:"retry", attempted:false, retryAfter:70 };
      }
      return "pending";
    },
  };
  const step = () => advance(plan,client,async () => plan.members.one === "checking");
  assert.equal(await step(),70);
  assert.equal(plan.members.one,"waiting");
  for (let n=0;n<5;n++) await step();
  assert.equal(plan.state,"attention");
  assert.equal(progress(plan).failed,1);
  assert.equal(attempts,2);
  retry(plan);
  await step();
  assert.equal(attempts,2);
  assert.equal(plan.members.one,"checking");
});

test("changing the audience retains uncertain writes only for remaining recipients", () => {
  const config: Configuration = {
    actor:"admin", audience:"selected", employees:[{id:"one",upn:"one@example.test"}],
    teams:{ appId:"application",manifest:"manifest" }, provider:"gemini", model:"gemini-test",apiKey:"testing",
    site:"https://test.sharepoint.com",drive:"drive",host:"test.sharepoint.com",retentionDays:"5",indexRequested:false,
  };
  const old = begin(config)!;
  old.members.one = "uncertain";
  const other = { id:"two",upn:"two@example.test" };
  const changed = begin({ ...config, employees:[...config.employees,other] }, { ...config, rollout:old });
  assert.deepEqual(changed?.members,{ one:"checking",two:"waiting" });
  assert.deepEqual(begin({ ...config,employees:[other] },{ ...config,rollout:old })?.members,{ two:"waiting" });
  assert.equal(begin({ ...config,teams:undefined },{ ...config,rollout:old }),undefined);
});
