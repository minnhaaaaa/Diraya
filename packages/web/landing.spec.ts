import { test, expect } from "@playwright/test";

test("story plays through, with independent opt-in sound", async ({ page }) => {
  test.setTimeout(50000);
  await page.goto("/");
  const audio = page.locator("audio").first();
  await expect(audio).toHaveJSProperty("paused", true);
  const sound = page.getByRole("button", { name: "Sound" });
  await sound.click();
  await expect
    .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  await page.getByText("Play story").click();
  for (const text of ["source.", "a colleague.", "result."]) {
    await expect(page.locator("h1")).toContainText(text, { timeout: 14000 });
  }
  await expect(page.getByText("Explore FAQ")).toBeVisible({ timeout: 14000 });
  await sound.click();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("touch layout, manual chapters, keyboard, enterprise and FAQ", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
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
  await page.goto("/");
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
