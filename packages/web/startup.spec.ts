import { fork } from "node:child_process";
import { once } from "node:events";
import { expect, test } from "@playwright/test";

test("the standalone web preview cannot authorise background access", async ({ request }) => {
  for (const method of ["GET", "POST"]) {
    const response = await request.fetch("/setup/watch", { method, maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response.headers()["set-cookie"]).toBeUndefined();
  }
});

test("the public preview cannot open the production source panel", async ({ request }) => {
  for (const method of ["GET", "POST"]) {
    const signIn = await request.fetch("/admin/sign-in", { method, maxRedirects: 0 });
    expect(signIn.status()).toBe(404);
    expect(signIn.headers()["cache-control"]).toContain("no-store");
    expect(signIn.headers()["set-cookie"]).toBeUndefined();
  }
  const response = await request.get("/admin/sources");
  expect(response.status()).toBe(404);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.text()).not.toContain("diraya-sources");
});

test("the public preview cannot claim readiness or accept a Teams activity", async ({ request }) => {
  for (const response of [
    await request.get("/api/ready"),
    await request.post("/api/teams", { data: {} }),
  ]) {
    expect(response.status()).toBe(503);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(await response.text()).toBe("");
  }
});

test("Teams receives only the exchange receipt through the routed application", async ({ request }) => {
  const server = fork("./test/teams-server.mjs");
  try {
    const [url] = await once(server, "message");
    const send = (type: string, tenantId = "trial") => request.post(url, {
      headers: { Authorization: "Bearer offline" },
      data: { type, conversation: { tenantId }, value: { token: "private" } },
    });
    const receipt = { id: "exchange", connectionName: "diraya" };
    const [ok, fallback, message, wrongTenant, noToken, unavailable] = await Promise.all([
      send("success"), send("fallback"), send("message"), send("success", "other"), send("no-token"), send("outage"),
    ]);
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual(receipt);
    expect(fallback.status()).toBe(412);
    expect(await fallback.json()).toEqual({ ...receipt, failureDetail: "Sign in" });
    for (const response of [ok, fallback, message, wrongTenant, noToken, unavailable])
      expect(response.headers()["cache-control"]).toContain("no-store");
    expect(message.status()).toBe(200);
    expect(wrongTenant.status()).toBe(401);
    expect(noToken.status()).toBe(404);
    expect(unavailable.status()).toBe(503);
    for (const response of [message, wrongTenant, noToken, unavailable]) expect(await response.text()).toBe("");
  } finally {
    server.kill();
  }
});

test("the standalone web preview cannot link employee accounts", async ({ request }) => {
  for (const provider of ["start", "microsoft", "google", "slack"]) {
    const response = await request.get("/setup/sources/" + provider + "?ticket=not-issued", { maxRedirects: 0 });
    expect(response.status()).toBe(404);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response.headers()["set-cookie"]).toBeUndefined();
  }
});
