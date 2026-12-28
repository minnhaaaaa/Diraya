import { expect, test } from "@playwright/test";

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
