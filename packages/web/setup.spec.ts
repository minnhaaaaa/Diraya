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

async function serveSetup() {
  // Serve the production UI with a test-only view, without calling Microsoft or a model provider.
  const server = fork("./test/setup-server.mjs");
  const show = async (view: SetupView) => {
    server.send(view);
    await once(server, "message");
  };
  const [setupUrl] = await once(server, "message");
  return { server, setupUrl, show };
}

test("admin setup uses server status, scoped defaults and explicit PDF consent", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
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
    await expect(page.locator("[name=install],[name=approveFree],[value=cloudflare]")).toHaveCount(0);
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

const connected = {
  state: "admin", tenant: "00000000-0000-0000-0000-000000000001", organisation: "Test",
  version: 0, csrf: "test-csrf", consent: true, phase: "draft", appReady: false, workerReady: false,
  canInstall: true, freeAvailable: true, defaultDays: "30",
  defaults: { claude: "claude-test", grok: "grok-test" },
} satisfies SetupView;

test("Claude and Grok need approved search keys, the free tier needs explicit permission and no keys", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    await show(connected);
    await page.goto(setupUrl);
    const save = page.getByRole("button", { name: "Save and start setup" });
    const valid = () => save.evaluate(el => el.closest("form")!.checkValidity());
    const data = () => save.evaluate(el => Object.fromEntries(new FormData(el.closest("form")!)));
    const key = page.getByLabel("API key", { exact: true });
    const searchKey = page.getByLabel("Search API key");
    const search = page.getByRole("group", { name: "Search provider" });
    const install = page.locator("[name=install]");
    await page.getByLabel("SharePoint site URL").fill("https://test.sharepoint.com/sites/a");
    await expect(install).not.toBeChecked();
    await install.check();
    await page.locator(".setup-advanced summary").click();
    await page.getByLabel("Selected employees").check();
    await expect(install).not.toBeChecked();
    await page.getByLabel("Microsoft work sign-in addresses").fill("one@example.test");
    await install.check();
    await page.getByLabel("All active members, excluding guests", { exact: true }).check();
    await expect(install).not.toBeChecked();
    for (const provider of ["Claude", "Grok"]) {
      await page.getByLabel(provider, { exact: true }).check();
      await expect(key).toHaveValue("");
      await expect(searchKey).toBeDisabled();
      await key.fill("answer-test");
      expect(await valid()).toBe(false);
      await search.getByLabel("Gemini").check();
      await searchKey.fill("search-test");
      await search.getByLabel("OpenAI").check();
      await expect(searchKey).toHaveValue("");
      await expect(key).toHaveValue("answer-test");
      await searchKey.fill("search-test");
      expect(await valid()).toBe(true);
      expect(await data()).toMatchObject({
        provider: provider.toLowerCase(), model: provider.toLowerCase() + "-test", apiKey: "answer-test",
        embeddingProvider: "openai", embeddingApiKey: "search-test",
      });
    }
    await page.getByLabel("Llama 3.3 · Free tier").check();
    await expect(page.getByText(/shared daily limit/)).toBeVisible();
    await expect(page.getByText(/No API key needed.*never switches to a paid model automatically/)).toBeVisible();
    await expect(page.locator("[name=apiKey],[name=model],[name=embeddingProvider],[name=embeddingApiKey]")).toHaveCount(0);
    expect(await valid()).toBe(false);
    await page.getByLabel(/I approve sending/).check();
    await install.check();
    expect(await valid()).toBe(true);
    expect(await data()).toEqual({
      csrf: connected.csrf, version: "0", lang: "en", action: "save", provider: "cloudflare",
      approveFree: "yes", install: "yes", audience: "all", retentionDays: "30", site: "https://test.sharepoint.com/sites/a",
    });
    await show({ ...connected, freeAvailable: false, provider: "cloudflare", phase: "failed", site: "https://test.sharepoint.com" });
    await page.goto(setupUrl + "?lang=ar&result=free");
    await expect(page.getByRole("alert").filter({ hasText: "الفئة المجانية" })).toBeVisible();
    await expect(page.locator("[name=provider]")).toHaveValue("cloudflare");
    await expect(page.locator("[name=approveFree],[name=apiKey],[name=model]")).toHaveCount(0);
  } finally {
    server.disconnect();
  }
});

test("Teams rollout tracks only verified counts, pauses while editing and retries the saved revision", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    const running = {
      ...connected, version: 2, phase: "active", appReady: true, workerReady: true, installRequested: true,
      provider: "grok", embeddingProvider: "gemini", model: "grok-test", site: "https://test.sharepoint.com",
      installation: { state: "running", verified: 2, pending: 2, skipped: 1, failed: 0, total: 5 },
    } satisfies SetupView;
    const attention = { ...running, installation: { ...running.installation, state: "attention", pending: 0, failed: 2 } } satisfies SetupView;
    await show(running);
    await page.clock.install();
    await page.goto(setupUrl);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("2 of 5")).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry installation" })).toHaveCount(0);
    const edit = page.getByText("Review or edit settings");
    await edit.click();
    await expect(page.locator("[name=provider]")).toHaveAttribute("type", "hidden");
    await expect(page.locator("[name=embeddingProvider]")).toHaveValue("gemini");
    await expect(page.locator("[name=embeddingApiKey]")).toHaveValue("");
    await expect(page.locator("[name=embeddingApiKey]")).toHaveJSProperty("required", false);
    await expect(page.locator("[name=install]")).toBeChecked();
    await page.locator("[name=install]").uncheck();
    await show(attention);
    await page.clock.fastForward(15_001);
    await expect(page.getByText(/Installing and checking/)).toBeVisible();
    await expect(page.locator("[name=install]")).not.toBeChecked();
    await edit.click();
    await page.clock.fastForward(15_001);
    const retry = page.getByRole("button", { name: "Retry installation" });
    await expect(retry).toBeVisible();
    await page.route(setupUrl + "/settings", route => route.fulfill({ status: 204 }));
    const submitted = page.waitForRequest(setupUrl + "/settings");
    await retry.click();
    const request = await submitted;
    expect(request.method()).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(request.postData()!))).toEqual({
      csrf: connected.csrf, version: "2", action: "retry", lang: "en",
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await show({ ...running, installation: { ...running.installation, verified: 4, pending: 0, state: "complete" } });
    await page.goto(setupUrl + "?lang=ar");
    await expect(page.getByText("4 من 5")).toBeVisible();
    await expect(page.getByText(/اكتمل التحقّق/)).toBeVisible();
    await expect(page.locator("[name=action][value=retry]")).toHaveCount(0);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
  } finally {
    server.disconnect();
  }
});
