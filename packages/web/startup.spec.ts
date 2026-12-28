import { expect, test } from "@playwright/test";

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
