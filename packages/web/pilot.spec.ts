import { expect, test } from "@playwright/test";

for (const [name, other] of [["privacy", "terms"], ["terms", "privacy"]] as const) {
  test(`pilot ${name} is readable in both languages without sign-in or scripts`, async ({ browser }) => {
    const page = await browser.newPage({ javaScriptEnabled: false });
    const external: string[] = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "127.0.0.1") return route.continue();
      external.push(url.hostname);
      return route.abort();
    });
    const response = await page.goto(`/pilot/${name}`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()["set-cookie"]).toBeUndefined();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator("form")).toHaveCount(0);
    await expect(page.locator("article#en")).toContainText("trial administrator");
    await expect(page.locator("article#ar")).toContainText("مسؤول التجربة");
    await expect(page.locator("article#ar")).toHaveCSS("direction", "rtl");
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.setViewportSize({ width: 360, height: 700 });
    await page.getByRole("link", { name: "العربية" }).click();
    await expect(page.locator("#ar h1")).toBeInViewport();
    await page.locator("#ar a").click();
    await expect(page).toHaveURL(`/pilot/${other}#ar`);
    await expect(page.locator("#ar h1")).toBeInViewport();
    expect(external).toEqual([]);
    await page.close();
  });
}
