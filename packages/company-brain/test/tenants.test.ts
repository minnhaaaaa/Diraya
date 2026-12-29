import { test } from "node:test";
import assert from "node:assert/strict";
import { tenantSettings } from "../src/tenants.ts";
import { openRuntime, runTenantWorkers } from "../src/runtime.ts";

const a = { slot: "A", tenant: "11111111-1111-4111-8111-111111111111" };
const b = { slot: "B", tenant: "22222222-2222-4222-8222-222222222222" };
const settings = {
  DIRAYA_TENANTS: JSON.stringify([a, b]),
  DIRAYA_DATABASE_POOL_SIZE: "7",
  DIRAYA_A_DATABASE_URL: "private-a",
  DIRAYA_B_DATABASE_URL: "private-b",
  DIRAYA_A_ORGANISATION: JSON.stringify({ tenant: a.tenant }),
  DIRAYA_B_ORGANISATION: JSON.stringify({ tenant: b.tenant }),
  DIRAYA_A_MODEL_API_KEY: "private-model",
  DIRAYA_B_BACKGROUND_GRANTS: "private-worker",
};
test("multi-tenant settings separate credentials, enforce a total pool cap and preserve the pilot", () => {
  const [left, right] = tenantSettings(settings);
  assert.equal(left!.DIRAYA_DATABASE_POOL_SIZE, "3");
  assert.equal(right!.DIRAYA_DATABASE_POOL_SIZE, "3");
  assert.equal(left!.DIRAYA_TENANT_ID, a.tenant);
  assert.equal(right!.DIRAYA_TENANT_ID, b.tenant);
  assert.equal(left!.DIRAYA_MODEL_API_KEY, "private-model");
  assert.equal(right!.DIRAYA_BACKGROUND_GRANTS, "private-worker");
  assert.doesNotMatch(JSON.stringify(left), /private-b|private-worker|DIRAYA_B_DATABASE_URL/);
  assert.doesNotMatch(JSON.stringify(right), /private-a|private-model|DIRAYA_A_DATABASE_URL/);
  const single = { DIRAYA_ORGANISATION: "original" };
  assert.deepEqual(tenantSettings(single), [single]);
});
test("multi-tenant directory rejects duplicate, malformed, mixed and undersized pool configurations safely", async () => {
  for (const invalid of [
    ...[
      null,
      [],
      [a, a],
      [a, { ...b, slot: a.slot }],
      [a, { ...b, tenant: a.tenant }],
      [{ ...a, slot: "A_B" }],
      [{ ...b, secret: "private" }],
      [{ ...a, tenant: "not-a-guid" }],
    ].map((value) => ({ DIRAYA_TENANTS: JSON.stringify(value) })),
    { DIRAYA_TENANTS: "private" },
    { DIRAYA_MODEL_API_KEY: "private" },
    { DIRAYA_TENANT_ID: a.tenant },
    { DIRAYA_MIGRATION_DATABASE_URL: "private" },
    { DIRAYA_B_MIGRATION_DATABASE_URL: "private" },
    { DIRAYA_DATABASE_POOL_SIZE: "3" },
    { DIRAYA_B_DATABASE_URL: "" },
    { DIRAYA_A_ORGANISATION: "" },
  ]) {
    assert.throws(() => tenantSettings({ ...settings, ...invalid }), {
      message: /^Check DIRAYA_TENANTS, scoped settings and the database pool budget$/,
    });
  }
  assert.throws(() => tenantSettings({ ...settings, DIRAYA_TENANTS: undefined }), /Missing DIRAYA_TENANTS/);
  await assert.rejects(openRuntime("application", settings), {
    message: "Diraya startup failed during organisation profile",
  });
});
test("multi-tenant worker drains peers on fatal failure and on shutdown", async () => {
  for (const fatal of [true, false]) {
    const seen: string[] = [];
    const controller = new AbortController();
    const services = ["a", "b"].map((name) => ({
      deployment: {
        report: () => {
          seen.push(name);
        },
      },
      service: {
        async runWorkers(
          signal: AbortSignal,
          report: (event: { kind: "assignment"; tenant: string; status: "worker_error" }) => void,
        ) {
          report({ kind: "assignment", tenant: name, status: "worker_error" });
          if (name === "b" && fatal) throw new Error("stopped");
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          await new Promise((resolve) => setImmediate(resolve));
          seen.push(name + "-closed");
        },
      },
    }));
    const running = runTenantWorkers(services, controller.signal);
    if (fatal) await assert.rejects(running, /stopped/);
    else {
      controller.abort();
      await running;
    }
    assert.deepEqual(seen, fatal ? ["a", "b", "a-closed"] : ["a", "b", "a-closed", "b-closed"]);
  }
});
