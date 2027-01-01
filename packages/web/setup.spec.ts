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
  await expect(page.getByRole("heading", { name: "تسجيل الدخول إلى دراية" })).toBeVisible();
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
    await expect(page.locator("details, summary, select")).toHaveCount(0);
    await expect(page.getByText(/read all SharePoint sites/)).toHaveCount(0);
    const admin = {
      state: "admin", tenant: "00000000-0000-0000-0000-000000000001", organisation: "Test",
      version: 3, csrf: "test-csrf", consent: false, phase: "draft", appReady: false, workerReady: false,
      sites: [{ site: "https://test.sharepoint.com/sites/a", label: "A" }],
      defaults: { gemini: "gemini-test", openai: "openai-test" }, defaultDays: "30",
    } satisfies SetupView;
    await show(admin);
    await page.goto(setupUrl + "?result=saved");
    await expect(page.getByRole("button", { name: "Review permissions in Microsoft" })).toBeVisible();
    await expect(page.getByText(/read all SharePoint sites/)).toBeVisible();
    await expect(page.locator("[name=apiKey]")).toHaveCount(0);
    await show({ ...admin, consent: true });
    await page.goto(setupUrl);
    await expect(page.locator("[name=install],[name=approveFree],[value=cloudflare]")).toHaveCount(0);
    const key = page.getByLabel("API key");
    await page.getByLabel("AI provider").selectOption("gemini");
    await key.fill("test-token");
    await page.getByLabel("AI provider").selectOption("openai");
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("type", "password");
    await expect(page.locator("[name=model]")).toHaveValue("openai-test");
    await key.fill("second-test-token");
    await page.getByRole("button", { name: "A", exact: true }).click();
    const save = page.getByRole("button", { name: "Save and start setup" });
    const data = () => save.evaluate(el => Object.fromEntries(new FormData(el.closest("form")!)));
    await expect(page.locator("[name=audience]")).toHaveValue("all");
    expect(await data()).toEqual({
      csrf: "test-csrf", version: "3", lang: "en", action: "save", provider: "openai",
      apiKey: "second-test-token", site: admin.sites[0].site, audience: "all", model: "openai-test", retentionDays: "30",
    });
    await page.getByLabel("Start indexing").check();
    await page.getByLabel("Keep assignments").check();
    expect(await data()).toMatchObject({ audience: "all", retentionDays: "none", index: "yes" });
    const pending = { ...admin, consent: true, phase: "active", appReady: true, sourcesUrl: "/admin/sign-in" } satisfies SetupView;
    await show(pending);
    await page.clock.install();
    await page.goto(setupUrl);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("link", { name: "Refresh status" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage sources" })).toHaveCount(0);
    const active = { ...pending, workerReady: true, indexRequested: true, provider: "openai", site: admin.sites[0].site, model: "openai-test" } satisfies SetupView;
    await show(active);
    await page.clock.fastForward(1_000);
    await expect(page.getByText("Check source sync")).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage sources" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Install Diraya in Teams" })).toBeVisible();
    await expect(page.getByText(/background worker online/i)).toHaveCount(0);
    await page.getByRole("link", { name: "Organisation settings" }).click();
    await expect(key).toHaveValue("");
    await expect(page.locator("[name=site]")).toHaveAttribute("type", "hidden");
    await expect(page.locator("[name=index]")).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 800 });
    await show({ ...active, phase: "failed", reason: "capacity" });
    await page.goto(setupUrl + "?lang=ar");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("سعة");
    await expect(page.getByRole("button", { name: "حفظ وإعادة المحاولة" })).toBeVisible();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await show({ ...admin, consent: true, defaults: undefined, defaultDays: undefined });
    await page.goto(setupUrl + "?lang=en");
    await page.getByLabel("AI provider").selectOption("gemini");
    await key.fill("test-token");
    await page.getByLabel("SharePoint site URL").fill("https://test.sharepoint.com/sites/b");
    await page.getByLabel("Model ID").fill("gemini-custom");
    await page.getByLabel("Days before assignments expire").fill("90");
    expect(await data()).toMatchObject({ site: "https://test.sharepoint.com/sites/b", model: "gemini-custom", retentionDays: "90" });
    expect(await save.evaluate(el => el.closest("form")!.checkValidity())).toBe(true);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await page.route(setupUrl + "/settings", route => route.fulfill({ status: 204 }));
    const submitted = page.waitForRequest(setupUrl + "/settings");
    const beforeSaving = await data();
    await save.click();
    const request = await submitted;
    expect(request.method()).toBe("POST");
    expect(await request.headerValue("origin")).toBe(new URL(setupUrl).origin);
    expect(Object.fromEntries(new URLSearchParams(request.postData()!))).toEqual(beforeSaving);
    await expect(page.getByRole("button", { name: "Checking settings…" })).toBeDisabled();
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

test("setup follows the saved revision to both service confirmations without resubmitting", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    const saved = { ...connected, version: 1, provider: "cloudflare", site: "https://test.sharepoint.com", sourcesUrl: "/admin/sources" } satisfies SetupView;
    await show({ ...saved, phase: "queued" });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.clock.install();
    await page.goto(setupUrl + "?lang=ar&result=saved");
    await page.waitForLoadState("networkidle");
    const main = page.getByRole("main");
    await expect(main).toHaveAttribute("dir", "rtl");
    await expect(main).toContainText("حُفظت الإعدادات");
    await expect(main).not.toContainText("قائمة الانتظار");
    await expect(main.getByText("جارٍ التحقق", { exact: true })).toHaveCount(2);
    const source = page.locator("a[href='/admin/sources']");
    await expect(source).toHaveCount(0);
    const requests: string[] = [];
    page.on("request", request => {
      if (request.url().startsWith(setupUrl)) requests.push(request.isNavigationRequest() ? "navigation" : request.method());
    });
    await expect(main.getByRole("status")).toHaveCount(0);
    await show({ ...saved, phase: "provisioning", reason: "delayed" });
    await page.clock.fastForward(1_000);
    await expect(main).toContainText("تجهيز مساحة تخزين");
    await expect(main.getByRole("status")).toContainText("سنواصل التحقق تلقائيًا");
    await expect(page.locator("input[name=action][value=save]")).toHaveCount(0);
    await expect(source).toHaveCount(0);
    await show({ ...saved, phase: "active", workerReady: true });
    await page.clock.fastForward(1_000);
    await expect(main.getByText("جاهزة", { exact: true })).toBeVisible();
    await expect(main.getByRole("status")).toHaveCount(0);
    await expect(main.getByText("جارٍ التحقق", { exact: true })).toHaveCount(1);
    await expect(source).toHaveCount(0);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await show({ ...saved, phase: "active", workerReady: true, appReady: true });
    await page.clock.fastForward(1_000);
    await expect(page.getByRole("link", { name: "إدارة المصادر" })).toBeVisible();
    await expect(main.getByRole("heading", { name: "النشر في المؤسسة" })).toBeVisible();
    const count = requests.length;
    expect(count).toBeGreaterThanOrEqual(3);
    expect(requests.every(method => method === "GET")).toBe(true);
    await page.clock.fastForward(30_000);
    expect(requests).toHaveLength(count);
  } finally {
    server.disconnect();
  }
});

test("a slow setup check stays single-flight and ends on session expiry", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  const response = Promise.withResolvers<void>();
  try {
    await show({ ...connected, version: 1, phase: "queued", reason: "delayed" });
    await page.clock.install();
    let checks = 0;
    await page.route(setupUrl + "**", async route => {
      if (!route.request().isNavigationRequest()) {
        checks++;
        await response.promise;
      }
      await route.continue();
    });
    await page.goto(setupUrl);
    const main = page.getByRole("main");
    await expect(main.getByRole("status")).toContainText("Setup is taking longer than expected");
    await expect(page.locator("input[name=action][value=save]")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    await page.clock.fastForward(1_000);
    await expect.poll(() => checks).toBe(1);
    await page.clock.fastForward(30_000);
    await show({ state: "signed-out" });
    response.resolve();
    await expect(page.getByRole("link", { name: "Sign in with Microsoft" })).toBeVisible();
    await expect(main.getByRole("status")).toHaveCount(0);
    await page.clock.fastForward(30_000);
    expect(checks).toBe(1);
  } finally {
    response.resolve();
    server.disconnect();
  }
});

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
    await expect(page.getByLabel("AI provider")).toHaveValue("cloudflare");
    await expect(install).toHaveValue("yes");
    await expect(page.locator("[name=employees]")).toHaveCount(0);
    for (const provider of ["Claude", "Grok"]) {
      await page.getByLabel("AI provider").selectOption(provider.toLowerCase());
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
    await page.getByLabel("AI provider").selectOption("cloudflare");
    await expect(page.getByText(/shared daily limit/)).toBeVisible();
    await expect(page.getByText(/No API key needed.*never switches to a paid model automatically/)).toBeVisible();
    await expect(page.locator("[name=apiKey],[name=model],[name=embeddingProvider],[name=embeddingApiKey]")).toHaveCount(0);
    expect(await valid()).toBe(false);
    await page.getByLabel(/I approve sending/).check();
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
    await expect(page.getByRole("main")).toHaveCSS("color-scheme", "dark");
    await expect(page.locator(".setup-meter span")).toHaveCount(4);
    await expect(page.locator(".setup-meter span").first()).toHaveCSS("flex-grow", "2");
    await expect(page.getByRole("button", { name: "Retry installation" })).toHaveCount(0);
    const edit = page.getByRole("link", { name: "Organisation settings" });
    await edit.click();
    await expect(page.locator("[name=provider]")).toHaveAttribute("type", "hidden");
    await expect(page.locator("[name=embeddingProvider]")).toHaveValue("gemini");
    await expect(page.locator("[name=embeddingApiKey]")).toHaveValue("");
    await expect(page.locator("[name=embeddingApiKey]")).toHaveJSProperty("required", false);
    await expect(page.locator("[name=install]")).toHaveValue("yes");
    await expect(page.locator("[name=site]")).toBeHidden();
    await expect(page.getByPlaceholder("Leave blank to keep the saved key.")).toHaveCount(2);
    await page.locator("[name=apiKey]").fill("unsaved");
    await show(attention);
    await page.clock.fastForward(15_001);
    await expect(page.locator("details, summary, select")).toHaveCount(0);
    await expect(page.locator("[name=apiKey]")).toHaveValue("unsaved");
    await page.getByRole("link", { name: "Back to rollout" }).click();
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

const workFeatures = { outlook: true, chats: true, channels: true, teamsMeetings: true, gmail: true, slack: true, github: true, actions: true, background: true };
const savedWork = {
  outlook: true,
  groups: [{ id: "19:group@thread.v2", label: "Group", key: "team-one", backup: "two@example.test" }],
  chats: [{ id: "19:search@thread.v2", label: "Private search" }],
  shareMail: true,
  actions: [{
    key: "report", actors: ["one@example.test", "two@example.test"], minutes: 25,
    mail: { action: "outlook_send" as const, to: ["a@example.test"], cc: ["b@example.test"], bcc: ["c@example.test"] },
    documents: [{ folder: "ITEM1", name: "Report.docx", title: "التقرير" }],
  }],
  background: { actors: ["one@example.test"], until: "2098-06-14T08:00:00.000Z" },
};

test("the overview reports approved sources and links onward in English and Arabic", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    const ready = { ...connected, version: 2, phase: "active", appReady: true, workerReady: true, installRequested: true,
      provider: "grok", model: "grok-test", site: "https://test.sharepoint.com", sourcesUrl: "/admin/sources",
      installation: { state: "complete", verified: 4, pending: 0, skipped: 1, failed: 0, total: 5 },
      workFeatures: { ...workFeatures, github: false },
      work: { outlook: true, github: [{ id: "sample/handbook", label: "Handbook" }] } } satisfies SetupView;
    await show(ready);
    await page.goto(setupUrl + "?lang=en");
    await expect(page.getByRole("heading", { level: 1, name: "Diraya is running" })).toBeVisible();
    const state = (name: string) => page.locator(".overview-sources li").filter({ hasText: name });
    await expect(page.locator(".overview-sources li")).toHaveCount(6);
    for (const [name, label] of [["SharePoint", "Approved"], ["Outlook", "Approved"], ["GitHub", "Needs setup"], ["Teams", "Off"], ["Slack", "Off"], ["Gmail", "Off"]])
      await expect(state(name)).toContainText(label);
    await expect(page.locator(".overview-hero dd").nth(1)).toContainText("2");
    await expect(page.locator(".overview-steps [data-done=true]")).toHaveCount(3);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(setupUrl + "?lang=ar");
    await expect(page.getByRole("heading", { level: 1, name: "دراية تعمل الآن" })).toBeVisible();
    await expect(state("GitHub")).toContainText("يحتاج إلى إعداد");
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await page.getByRole("link", { name: "عرض الفريق" }).click();
    await expect(page).toHaveURL(/lang=ar&panel=team/);
  } finally {
    server.disconnect();
  }
});

test("new setups allow group collaboration without entering a chat, and saved settings reopen in Arabic", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    await show({ ...connected, workFeatures });
    await page.goto(setupUrl);
    await expect(page.getByLabel("Allow collaboration in all eligible Teams group chats")).toBeChecked();
    await expect(page.getByText(/delegated Chat.ReadBasic/)).toBeVisible();
    await expect(page.getByLabel("Teams chat link or ID")).toHaveCount(0);
    await page.getByLabel(/I approve sending/).check();
    await page.getByLabel("SharePoint site URL").fill("https://test.sharepoint.com");
    await page.route(setupUrl + "/settings", route => route.fulfill({ status: 204 }));
    const submitted = page.waitForRequest(setupUrl + "/settings");
    await page.getByRole("button", { name: "Save and start setup" }).click();
    const form = new URLSearchParams((await submitted).postData()!);
    expect(JSON.parse(form.get("work")!)).toEqual({ autoGroups: true });

    await show({ ...connected, workFeatures, work: { autoGroups: true }, provider: "cloudflare", version: 1,
      site: "https://test.sharepoint.com", phase: "active", appReady: true, workerReady: true });
    await page.setViewportSize({ width: 320, height: 852 });
    await page.goto(setupUrl + "?lang=ar&panel=team");
    await expect(page.getByText("كل المحادثات الجماعية المؤهلة")).toBeVisible();
    await page.getByRole("link", { name: "إدارة إعدادات العمل" }).click();
    const collaboration = page.getByLabel("السماح بالتعاون في كل محادثات Teams الجماعية المؤهلة");
    await expect(collaboration).toBeChecked();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await collaboration.uncheck();
    expect(JSON.parse(await page.locator("input[name=work]").inputValue())).toEqual({});
  } finally {
    server.disconnect();
  }
});

test("private sources start off and can be removed independently in English and Arabic", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    await show({ ...connected, workFeatures });
    await page.goto(setupUrl);
    const work = async () => JSON.parse(await page.locator("input[name=work]").inputValue());
    expect(await work()).toEqual({ autoGroups: true });
    const personalChats = page.getByLabel("Allow employees to search their own Teams chats");
    const meetings = page.getByLabel(/search their Teams meetings/);
    await expect(meetings).not.toBeChecked();
    await meetings.check();
    expect(await work()).toEqual({ autoGroups: true, teamsMeetings: true });
    await expect(page.getByText(/Each employee must opt in to both/)).toBeVisible();
    await meetings.uncheck();
    await personalChats.check();
    expect(await work()).toEqual({ autoGroups: true, personalChats: true });
    await expect(page.getByRole("button", { name: "Add chat for search" })).toHaveCount(0);
    await personalChats.uncheck();
    await page.getByLabel(/own Gmail mailbox/).check();
    await expect(page.getByLabel("Google Workspace domain")).toHaveAttribute("required", "");
    await page.getByLabel("Google Workspace domain").fill("work.example");
    await page.getByRole("button", { name: "Add Teams channel" }).click();
    const channel = page.getByRole("group", { name: "Teams channel 1" });
    await channel.getByLabel("Display name").fill("التحديثات");
    await channel.getByLabel(/Teams channel link/).fill("11111111-1111-4111-8111-111111111111:19:abc@thread.tacv2");
    await page.getByRole("button", { name: "Add public Slack channel" }).click();
    const slack = page.getByRole("group", { name: "Public Slack channel 1" });
    await slack.getByLabel("Display name").fill("Finance");
    await slack.getByLabel(/Slack browser URL/).fill("T12:C12");
    await page.getByRole("button", { name: "Add GitHub repository" }).click();
    const github = page.getByRole("group", { name: "GitHub repository 1" });
    await github.getByLabel("Display name").fill("Handbook");
    await github.getByLabel(/GitHub repository link/).fill("https://github.com/sample/handbook");
    await expect(page.getByText(/can’t change anything in GitHub/)).toBeVisible();
    const saved = await work();
    expect(saved).toEqual({ autoGroups: true, gmail: true, gmailDomain: "work.example",
      channels: [{ label: "التحديثات", id: "11111111-1111-4111-8111-111111111111:19:abc@thread.tacv2" }],
      slack: [{ label: "Finance", id: "T12:C12" }],
      github: [{ label: "Handbook", id: "https://github.com/sample/handbook" }] });
    await show({ ...connected, workFeatures: { ...workFeatures, gmail: false, slack: false, github: false }, work: saved });
    await page.setViewportSize({ width: 320, height: 852 });
    await page.goto(setupUrl + "?lang=ar");
    const meetingsArabic = page.getByLabel(/في اجتماعاته في Teams/);
    await meetingsArabic.check();
    expect(await work()).toEqual({ ...saved, teamsMeetings: true });
    await meetingsArabic.uncheck();
    await expect(page.getByLabel("نطاق Google Workspace")).toHaveValue("work.example");
    await expect(page.getByLabel("نطاق Google Workspace")).not.toBeEditable();
    await expect(page.getByLabel(/رابط Slack من المتصفح/)).not.toBeEditable();
    await expect(page.getByLabel(/رابط مستودع GitHub/)).not.toBeEditable();
    await expect(page.getByText(/أحد الاتصالات المحفوظة غير متاح/)).toBeVisible();
    expect(await work()).toEqual(saved);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
    await page.getByRole("button", { name: "إزالة قناة Teams" }).click();
    await page.getByRole("button", { name: "إزالة قناة Slack" }).click();
    await page.getByRole("button", { name: "إزالة مستودع GitHub" }).click();
    await page.getByLabel(/الخاص في Gmail/).click();
    await expect(page.getByLabel(/الخاص في Gmail/)).toHaveCount(0);
    expect(await work()).toEqual({ autoGroups: true });
  } finally {
    server.disconnect();
  }
});

test("work settings post one optional policy and preserve independent scopes, explicit actions and expiry", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  const { actions: [action], groups: [group], chats: [chat], background } = savedWork;
  try {
    await show({ ...connected, workFeatures: { ...workFeatures, invitations: true } });
    await page.goto(setupUrl);
    const save = page.getByRole("button", { name: "Save and start setup" });
    const work = async () => JSON.parse(await page.locator("input[name=work]").inputValue());
    const valid = () => page.locator("input[name=work]").evaluate(el => el.closest("form")!.checkValidity());
    await expect(page.getByText("Shared assignments")).toBeVisible();
    const invitations = page.getByLabel(/create a Teams chat with one colleague/);
    await expect(invitations).not.toBeChecked();
    await invitations.check();
    await page.getByLabel(/search their own Outlook/).check();
    await page.getByLabel(/approve excerpts from their own Outlook/).check();
    expect(await work()).toEqual({ autoGroups: true, directInvitations: true, outlook: true, pairMail: ["outlook"] });
    await page.getByLabel(/search their own Outlook/).uncheck();
    expect(await work()).not.toHaveProperty("pairMail");
    await page.getByLabel("Allow collaboration in all eligible Teams group chats").uncheck();
    expect(await work()).toEqual({});
    await page.getByLabel("AI provider").selectOption("cloudflare");
    await page.getByLabel(/I approve sending/).check();
    await page.getByLabel("SharePoint site URL").fill("https://test.sharepoint.com/sites/a");
    await page.getByRole("button", { name: "Add Teams group" }).click();
    expect(await valid()).toBe(false);
    await page.getByLabel("Display name").fill(group.label);
    await page.getByLabel("Teams chat link or ID").fill(group.id);
    await page.getByLabel("Group key").fill(group.key);
    await page.getByLabel("Backup sign-in").fill(group.backup);
    expect(await work()).toEqual({ groups: [group] });
    await page.getByRole("button", { name: "Add chat for search" }).click();
    const search = page.getByRole("group", { name: "Searchable chat 1" });
    await search.getByLabel("Display name").fill(chat.label);
    await search.getByLabel("Teams chat link or ID").fill(chat.id);
    await expect(page.getByText("Add email action")).toHaveCount(0);
    const outlook = page.getByLabel(/search their own Outlook/);
    await outlook.check();
    await page.getByLabel(/share a mail excerpt/).check();
    await page.getByText("Add email action").click();
    await expect(outlook).toBeDisabled();
    await page.getByLabel("Action key").fill(action.key);
    await page.getByLabel("Approval window").fill("25");
    await page.getByLabel("Allowed employee sign-ins").fill(action.actors.join(", "));
    await expect(page.getByRole("button", { name: "Save a draft" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Send email after approval" }).click();
    await page.getByLabel("To", { exact: true }).fill(action.mail.to[0]);
    await page.getByLabel("Cc (optional)", { exact: true }).fill(action.mail.cc[0]);
    await page.getByLabel("Bcc (optional)").fill(action.mail.bcc[0]);
    await page.getByText("Add Word document").click();
    await page.getByLabel("SharePoint folder item ID").fill(action.documents[0].folder);
    await page.getByLabel("Document title").fill(action.documents[0].title);
    await page.getByLabel("File name").fill("Report.pdf");
    expect(await valid()).toBe(false);
    await page.getByLabel("File name").fill(action.documents[0].name);
    await page.getByLabel(/watch assignments/).check();
    await page.getByLabel("Participant sign-ins").fill(background.actors[0]);
    await page.getByLabel("Access expires").fill("2098-06-14T08:00");
    expect(await work()).toEqual(savedWork);
    expect(await valid()).toBe(true);
    await page.route(setupUrl + "/settings", route => route.fulfill({ status: 204 }));
    const submitted = page.waitForRequest(setupUrl + "/settings");
    await save.click();
    const params = new URLSearchParams((await submitted).postData()!);
    expect(params.getAll("work")).toHaveLength(1);
    expect(JSON.parse(params.get("work")!)).toEqual(savedWork);
    expect([...params.keys()].sort()).toEqual(["action","approveFree","audience","csrf","install","lang","provider","retentionDays","site","version","work"]);
    await page.getByText("Remove group").click();
    expect(await work()).not.toHaveProperty("shareMail");
    await page.getByText("Remove action").click();
    await outlook.uncheck();
    await page.getByText("Remove chat").click();
    await page.getByLabel(/watch assignments/).uncheck();
    expect(await work()).toEqual({});
    expect(await valid()).toBe(true);
  } finally {
    server.disconnect();
  }
});

test("adding a group keeps the existing employees, manual installation and retention", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    await show({ ...connected, version: 2, phase: "active", appReady: true, workerReady: true,
      provider: "cloudflare", site: "https://test.sharepoint.com", retentionDays: "7", workFeatures,
      audience: "selected", employees: "one@example.com\ntwo@example.com", installRequested: false });
    await page.goto(setupUrl);
    await page.getByRole("link", { name: "Organisation settings" }).click();
    await expect(page.getByText("Access stays limited to the selected employees.")).toBeVisible();
    await expect(page.getByLabel("Allow collaboration in all eligible Teams group chats")).not.toBeChecked();
    await page.getByRole("button", { name: "Add Teams group" }).click();
    const { id, key, label } = savedWork.groups[0];
    await page.getByLabel("Display name").fill(label);
    await page.getByLabel("Teams chat link or ID").fill(id);
    await page.getByLabel("Group key").fill(key);
    const form = await page.getByRole("button", { name: "Save changes" })
      .evaluate(el => Object.fromEntries(new FormData(el.closest("form")!)));
    expect(form).toMatchObject({ audience: "selected", employees: "one@example.com,two@example.com", retentionDays: "7" });
    expect(form).not.toHaveProperty("install");
    expect(JSON.parse(String(form.work))).toEqual({ groups: [{ id, key, label }] });
  } finally {
    server.disconnect();
  }
});

test("work settings show only available options, keep oversized submissions local and reopen safely in Arabic", async ({ page }) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    const ready = { ...connected, version: 2, phase: "active", appReady: true, workerReady: true,
      provider: "cloudflare", site: "https://test.sharepoint.com", retentionDays: "30" } satisfies SetupView;
    await show({ ...ready, workFeatures: { outlook: false, chats: false, channels: false, teamsMeetings: false, gmail: false, slack: false, github: false, actions: false, background: false } });
    await page.goto(setupUrl);
    await page.getByRole("link", { name: "Organisation settings" }).click();
    await expect(page.getByText("Add Teams group")).toBeVisible();
    await expect(page.getByRole("group", { name: /Private search|Approved actions|Background work/ })).toHaveCount(0);
    await page.getByText("Add Teams group").click();
    await page.getByLabel("Display name").fill("Group");
    await page.getByLabel("Teams chat link or ID").fill("x".repeat(17000));
    await page.getByLabel("Group key").fill("group");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("too large");
    await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await expect(page.getByLabel("Group key")).toHaveValue("group");

    await page.setViewportSize({ width: 320, height: 852 });
    await show({ ...ready, workFeatures, work: savedWork });
    await page.goto(setupUrl + "?lang=ar&result=work");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("راجع إعدادات العمل");
    await expect(page.getByText("/connect-watch", { exact: true })).toBeVisible();
    await expect(page.getByText("/disconnect-watch", { exact: true })).toBeVisible();
    await expect(page.getByText(/إزالة أذونات العمل في الخلفية/)).toBeVisible();
    await expect(page.getByLabel("حسابات المشاركين")).toBeVisible();
    expect(JSON.parse(await page.locator("input[name=work]").inputValue())).toEqual(savedWork);
    const autoGroups = page.getByLabel("السماح بالتعاون في كل محادثات Teams الجماعية المؤهلة");
    await expect(autoGroups).not.toBeChecked();
    await autoGroups.check();
    expect(JSON.parse(await page.locator("input[name=work]").inputValue())).toEqual({ ...savedWork, autoGroups: true });
    await page.getByLabel("عنوان المستند").fill("قرار");
    await page.getByText("إزالة البريد", { exact: true }).click();
    const revised = JSON.parse(await page.locator("input[name=work]").inputValue());
    expect(revised.actions[0].documents[0].title).toBe("قرار");
    expect(revised.actions[0]).not.toHaveProperty("mail");
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
  } finally {
    server.disconnect();
  }
});

test("Google sign-in works independently and never grants Microsoft administration", async ({ page }) => {
  const server = fork("./test/google-server.mjs");
  try {
    const [origin] = await once(server, "message");
    const start = async () => {
      const response = await page.request.get(origin + "/setup/google", { maxRedirects: 0 });
      const target = new URL(response.headers().location);
      expect(target.origin).toBe("https://accounts.google.com");
      expect(target.searchParams.get("scope")).toBe("openid email");
      expect(target.searchParams.get("code_challenge_method")).toBe("S256");
      return target.searchParams;
    };
    await page.goto(origin + "/setup");
    await expect(page.getByRole("link", { name: "Sign in with Google" })).toBeVisible();
    const callback = origin + "/setup/google/callback?";
    const first = await start();
    await page.goto(callback + "state=wrong&code=" + first.get("nonce"));
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    const second = await start();
    await page.goto(callback + "state=" + second.get("state") + "&code=wrong");
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    const last = await start();
    await page.goto(callback + "state=" + last.get("state") + "&code=" + last.get("nonce"));
    await expect(page.getByText("person@example.test")).toBeVisible();
    await expect(page.locator("form[action='/setup/settings']")).toHaveCount(0);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("link", { name: "Sign in with Google" })).toBeVisible();
  } finally {
    server.disconnect();
  }
});

test("playground types and sends its own demo and returns to chat", async ({page}) => {
  await page.goto("/setup?lang=en");
  await page.getByRole("link", {name:"Try the Playground"}).click();
  await page.getByRole("button", {name:"Play demo"}).click();
  await expect(page.locator(".chat-question")).toHaveCount(1);
  await expect(page.getByRole("log")).toContainText("AED 500");
  await page.getByRole("button", {name:"Stop demo"}).click();
  await expect(page.locator(".chat-question")).toHaveCount(0);
  await page.getByRole("button", {name:"Play demo"}).click();
  await expect(page.getByRole("button", {name:"Back to chat"})).toBeVisible({timeout:20000});
  await expect(page.locator(".chat-question")).toHaveCount(3);
  await expect(page.getByRole("log")).toContainText("AED 1,500");
  await page.getByRole("button", {name:"Back to chat"}).click();
  await expect(page.getByRole("log")).not.toContainText("AED 1,500");
  await page.goto("/setup?panel=security&lang=en");
  await expect(page.getByRole("heading", { name: "Sign in to Diraya" })).toBeVisible();
});

test("playground uses the active organisation and isolates demo messages", async ({page}) => {
  const { server, setupUrl, show } = await serveSetup();
  try {
    await show(connected);
    const url = setupUrl + "?lang=en&panel=playground";
    await page.goto(url);
    await expect(page.getByLabel("Your question")).not.toBeEditable();
    await show({...connected, phase:"active", version:4, appReady:true, workerReady:true,
      provider:"gemini", model:"gemini-test", sourcesUrl:"/admin/sources"});
    await page.goto(url);
    await expect(page.locator(".composer")).toContainText("gemini-test");
    const requests: unknown[] = [];
    page.on("request", req => {
      if (req.url().endsWith("/api/playground")) requests.push(req.postDataJSON());
    });
    const question = "What is the constant?";
    await page.getByLabel("Your question").fill(question);
    await page.getByLabel("Your question").press("Enter");
    await expect(page.locator(".reply").first()).toContainText("No context.");
    await expect(page.locator(".reply").last()).toContainText("The constant is 60.");
    await expect(page.getByRole("link",{name:/Guide.pdf · p. 2 · v3/})).toHaveAttribute("href","https://example.test/Guide.pdf");
    await page.getByRole("button",{name:"Play demo"}).click();
    await expect(page.getByRole("log")).toContainText("AED 500");
    await page.getByRole("button",{name:"Stop demo"}).click();
    await expect(page.getByRole("log")).toContainText(question);
    await expect(page.getByRole("log")).not.toContainText("AED 500");
    const data = {question, source:"sharepoint", version:4};
    expect(requests).toEqual([data]);
    const origin = new URL(setupUrl).origin;
    const forged = await page.request.post(origin+"/api/playground",{
      headers:{origin,"x-csrf-token":connected.csrf},data:{...data,model:"other"}});
    expect(forged.status()).toBe(400);
  } finally { server.disconnect(); }
});
