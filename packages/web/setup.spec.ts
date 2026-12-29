import { once } from "node:events";
import { fork } from "node:child_process";
import { expect, test } from "@playwright/test";
import type { SetupView } from "./app/api/setup";

test("the public landing page opens setup without exposing a disconnected sign-in or form", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("diraya-motion", "reduced"));
  await page.goto("/");
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole("link", { name: "Set up Diraya" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
  await page.getByRole("link", { name: "Set up Diraya" }).press("Enter");
  await expect(page.getByRole("status")).toContainText("Microsoft sign-in");
  await expect(page.locator("form, a[href^='/setup/microsoft']")).toHaveCount(0);
  await page.getByRole("link", { name: "العربية" }).click();
  await expect(page.getByRole("main")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("main")).toHaveAttribute("lang", "ar");
  await expect(page.getByRole("heading", { name: "إعداد دراية لمؤسستك" })).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
});

test("admin setup uses server status, scoped defaults and explicit PDF consent", async ({ page }) => {
  // Serve the production UI with a test-only view, without calling Microsoft or a model provider.
  const server = fork("./test/setup-server.mjs");
  const show = async (view: SetupView) => {
    server.send(view);
    await once(server, "message");
  };
  try {
    const [setupUrl] = await once(server, "message");
    await show({ state: "signed-out" });
    await page.goto(setupUrl + "?lang=en&result=connected");
    await expect(page.getByRole("link", { name: "Sign in with Microsoft" })).toHaveAttribute("href", "/setup/microsoft?lang=en");
    await expect(page.getByText(/read all SharePoint sites/)).toBeVisible();
    const admin = {
      state: "admin", tenant: "00000000-0000-0000-0000-000000000001", organisation: "Test",
      version: 3, csrf: "test-csrf", consent: false, phase: "draft", appReady: false, workerReady: false,
      sites: [{ site: "https://test.sharepoint.com/sites/a", label: "A" }],
      defaults: { gemini: "gemini-test", openai: "openai-test" }, defaultDays: "30",
    } satisfies SetupView;
    await show(admin);
    await page.goto(setupUrl + "?result=saved");
    await expect(page.getByRole("button", { name: "Review permissions in Microsoft" })).toBeVisible();
    await expect(page.locator("[name=apiKey]")).toHaveCount(0);
    await show({ ...admin, consent: true });
    await page.goto(setupUrl);
    const key = page.getByLabel("API key");
    await page.getByLabel("Gemini").check();
    await key.fill("test-token");
    await page.getByLabel("OpenAI").check();
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("type", "password");
    await expect(page.locator("[name=model]")).toHaveValue("openai-test");
    await key.fill("second-test-token");
    await page.getByLabel("SharePoint site").selectOption(admin.sites[0].site);
    const save = page.getByRole("button", { name: "Save and start setup" });
    const data = () => save.evaluate(el => Object.fromEntries(new FormData(el.closest("form")!)));
    await expect(page.getByText(/All active members, excluding guests ·/)).toBeVisible();
    expect(await data()).toEqual({
      csrf: "test-csrf", version: "3", lang: "en", action: "save", provider: "openai",
      apiKey: "second-test-token", site: admin.sites[0].site, audience: "all", model: "openai-test", retentionDays: "30",
    });
    await page.getByLabel("Start indexing").check();
    await page.locator("summary").click();
    await page.getByLabel("Selected employees").check();
    await page.getByLabel("Microsoft work sign-in addresses").fill("one@example.test");
    await page.getByLabel("Keep assignments").check();
    expect(await data()).toMatchObject({ audience: "selected", employees: "one@example.test", retentionDays: "none", index: "yes" });
    const pending = { ...admin, consent: true, phase: "active", appReady: true, sourcesUrl: "/admin/sign-in" } satisfies SetupView;
    await show(pending);
    await page.clock.install();
    await page.goto(setupUrl);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("link", { name: "Refresh status" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage sources" })).toHaveCount(0);
    const active = { ...pending, workerReady: true, indexRequested: true, provider: "openai", site: admin.sites[0].site, model: "openai-test" } satisfies SetupView;
    await show(active);
    await page.clock.fastForward(15_001);
    await expect(page.getByRole("heading", { name: "Check source sync" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage sources" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Install Diraya in Teams" })).toBeVisible();
    const teams = page.getByRole("link", { name: "Open Teams admin centre" });
    await expect(teams).toHaveAttribute("href", "https://admin.teams.microsoft.com/policies/manage-apps/");
    await expect(teams).toHaveAttribute("target", "_blank");
    await page.getByText("Review or edit settings").click();
    await expect(key).toHaveValue("");
    await expect(page.locator("[name=site]")).not.toBeEditable();
    await expect(page.locator("[name=index]")).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 800 });
    await show({ ...active, phase: "failed", reason: "capacity" });
    await page.goto(setupUrl + "?lang=ar");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("سعة");
    await expect(page.getByRole("button", { name: "حفظ وإعادة المحاولة" })).toBeVisible();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await show({ ...admin, consent: true, defaults: undefined, defaultDays: undefined });
    await page.goto(setupUrl + "?lang=en");
    await page.getByLabel("Gemini").check();
    await key.fill("test-token");
    await page.getByLabel("SharePoint site").selectOption("custom");
    await page.getByLabel("SharePoint site URL").fill("https://test.sharepoint.com/sites/b");
    await page.getByLabel("Model ID").fill("gemini-custom");
    await page.getByLabel("Days before assignments expire").fill("90");
    expect(await data()).toMatchObject({ site: "https://test.sharepoint.com/sites/b", model: "gemini-custom", retentionDays: "90" });
    expect(await save.evaluate(el => el.closest("form")!.checkValidity())).toBe(true);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await page.route(setupUrl + "/settings", route => route.fulfill({ status: 204 }));
    const submitted = page.waitForRequest(setupUrl + "/settings");
    await save.click();
    const request = await submitted;
    expect(request.method()).toBe("POST");
    expect(await request.headerValue("origin")).toBe(new URL(setupUrl).origin);
    expect(Object.fromEntries(new URLSearchParams(request.postData()!))).toEqual(await data());
  } finally {
    server.disconnect();
  }
});
