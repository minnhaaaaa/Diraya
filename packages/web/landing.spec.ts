import { test, expect } from "@playwright/test";

test("story plays through, with independent opt-in sound", async ({ page }) => {
  test.setTimeout(60000);
  await page.goto("/");
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".opening")).toHaveCount(0, { timeout: 6500 });
  const audio = page.locator("audio").first();
  await expect(audio).toHaveJSProperty("paused", true);
  const sound = page.getByRole("button", { name: "Sound" });
  await page.getByLabel("Menu").click();
  await page.getByRole("button", { name: "Replay with sound" }).click();
  await expect(page.locator(".opening")).toBeVisible();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  await expect(page.getByText("Play story")).toHaveCount(0);
  const plane = page.locator(".aircraft");
  await expect(plane).toHaveAttribute("data-checkpoint", "1", {
    timeout: 17000,
  });
  for (const [i, text] of ["source.", "a colleague.", "result."].entries()) {
    await expect(plane).toHaveAttribute("data-checkpoint", String(i + 2), {
      timeout: 12000,
    });
    await expect(page.locator("h1")).toContainText(text, { timeout: 17000 });
  }
  await expect(page.getByText("Explore FAQ")).toBeVisible({ timeout: 17000 });
  await sound.click();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("touch layout, manual chapters, keyboard, enterprise and FAQ", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/draft-1");
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Menu").click();
  await page.locator("nav").getByText("How it works").click();
  await expect(page.locator("h1")).toContainText("source.");
  await page.getByLabel("Next chapter").press("Enter");
  await expect(page.locator("h1")).toContainText("a colleague.");
  await expect(page.locator(".colleague").first()).toHaveCSS("opacity", "1");
  await expect(page.locator(".colleague").first()).toHaveCSS(
    "background-image",
    /colleagues.webp/,
  );
  await expect(page.locator(".print").first()).toHaveCSS("opacity", "0");
  await page.getByLabel("Previous chapter").click();
  await expect(page.locator("h1")).toContainText("source.");
  await page.getByText("Enterprise", { exact: true }).click();
  await expect(page.locator("details[open]")).toContainText("subscription");
  await page.locator("summary").first().click();
  await expect(page.locator("details[open]")).toContainText("in development");
});
test("scroll reverses the camera and mixes the corresponding score", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const make = AudioContext.prototype.createGain;
    const gains: GainNode[] = [];
    Object.assign(window, { gains });
    AudioContext.prototype.createGain = function () {
      const gain = make.call(this);
      gains.push(gain);
      return gain;
    };
  });
  await page.goto("/draft-1");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Sound" }).click();
  const levels = () =>
    page.evaluate(() =>
      (window as unknown as { gains: GainNode[] }).gains.map(
        (g) => g.gain.value,
      ),
    );
  for (const step of [0, 1.5, 2, 3, 4, 2, 0]) {
    await page.evaluate(
      (p) => scrollTo({ top: p * innerHeight, behavior: "instant" }),
      step,
    );
    await expect
      .poll(async () => {
        const v = await levels();
        if (step === 1.5) return v[0] > 0.31 && v[1] > 0.31;
        return v[Math.max(0, step - 1)] > 0.48;
      })
      .toBe(true);
  }
  const row = page.locator(".poster svg").first();
  const before = await row.getAttribute("style");
  await expect.poll(() => row.getAttribute("style")).not.toEqual(before);
});

test("the first wheel gesture takes over from autoplay", async ({ page }) => {
  await page.goto("/draft-1");
  const offset = () => page.evaluate(() => window.scrollY);
  await expect.poll(offset, { timeout: 11000 }).toBeGreaterThan(10);
  const start = await offset();
  await page.mouse.wheel(0, 260);
  await expect.poll(offset, { timeout: 1400 }).toBeGreaterThan(start + 220);
  const stopped = await offset();
  await page.waitForTimeout(500);
  expect(await offset()).toBe(stopped);
});

test("folio opening, menu, story and first draft link", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".masthead")).toBeVisible();
  await expect(page.locator(".print")).toHaveCount(0);
  await page.getByRole("button", { name: /Scroll for/ }).click();
  await expect(page.locator(".architecture")).toHaveCSS("opacity", "1");
  await page.getByLabel("Menu").click();
  await page.locator("nav").getByText("How it works").click();
  await expect(page.locator("h1")).toContainText("source.");
  await page.getByLabel("Menu").click();
  await page.getByText("Draft 1").click();
  await expect(page.locator(".poster")).toBeVisible();
});
