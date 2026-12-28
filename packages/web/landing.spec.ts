import { test, expect } from "@playwright/test";

test("story plays through, with independent opt-in sound", async ({ page }) => {
  test.setTimeout(60000);
  await page.goto("/draft-2");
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
  const fan = page.locator(".paper");
  await expect(fan.locator(".leaf")).toHaveCount(9);
  await expect(fan).toHaveAttribute("data-checkpoint", "1", {
    timeout: 17000,
  });
  for (const [i, text] of ["source.", "a colleague.", "result."].entries()) {
    await expect(fan).toHaveAttribute("data-checkpoint", String(i + 2), {
      timeout: 12000,
    });
    await expect(fan).toBeInViewport({ ratio: 0.95 });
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
  await expect(page.locator("h1")).toContainText("already work.");
  await page.getByLabel("Next chapter").press("Enter");
  await expect(page.locator("h1")).toContainText("One agent.");
  await expect(page.locator(".teams-demo")).toContainText("Noor joined");
  await expect(page.locator(".cinema")).toHaveCSS("opacity", "0");
  await page.getByLabel("Previous chapter").click();
  await expect(page.locator("h1")).toContainText("already work.");
  await page.getByLabel("Menu").click();
  await page.getByRole("link", { name: "Enterprise", exact: true }).click();
  await expect(page.locator("#faq details[open]")).toContainText(
    "subscription",
  );
  await page.locator("#faq summary").first().click();
  await expect(page.locator("#faq details[open]")).toContainText(
    "in development",
  );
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
  await expect(page.locator(".ink")).toHaveCSS("opacity", "1");
  const tracks = () =>
    page
      .locator("audio")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("src")));
  const mainScore = await tracks();
  await page.goto("/draft-2");
  expect(await tracks()).toEqual(mainScore);
});

test("the first wheel gesture takes over from autoplay", async ({ page }) => {
  await page.goto("/");
  const offset = () => page.evaluate(() => window.scrollY);
  await expect.poll(offset, { timeout: 14000 }).toBeGreaterThan(10);
  const start = await offset();
  await page.mouse.wheel(0, 260);
  await expect.poll(offset, { timeout: 1400 }).toBeGreaterThan(start + 220);
  const stopped = await offset();
  await page.waitForTimeout(500);
  expect(await offset()).toBe(stopped);
});

test("folio opening, menu, story and first draft link", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/draft-2");
  await expect(page.locator(".masthead")).toBeVisible();
  await expect(page.locator(".print")).toHaveCount(0);
  await page.getByRole("button", { name: /Scroll for/ }).click();
  await expect(page.locator(".architecture")).toHaveCSS("opacity", "1");
  await page.getByLabel("Menu").click();
  await page.locator("nav").getByText("How it works").click();
  await expect(page.locator("h1")).toContainText("source.");
  await page.getByLabel("Menu").click();
  await page.getByText("Draft 1").click();
  await expect(page).toHaveURL("/");
  await expect(page.locator(".title-frame")).toBeVisible();
  await expect(page.locator(".orbit,.paper,.seal")).toHaveCount(0);
  await expect(page.locator(".ink")).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "Scroll to explore" }).click();
  await expect(page.locator(".ink")).toHaveCSS("opacity", "0");
  await expect(page.locator(".copy")).toHaveCSS("opacity", "1");
});

test("replay explicitly starts the intro from the final chapter even with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/draft-2");
  await expect(page.locator(".paper")).toHaveAttribute("data-checkpoint", "0");
  await page.keyboard.press("Escape");
  await page.evaluate(() => scrollTo(0, 4 * innerHeight));
  await expect(page.locator(".paper")).toHaveAttribute("data-checkpoint", "4");
  await page.getByLabel("Menu").click();
  await page.getByRole("button", { name: "Replay with sound" }).click();
  await expect(page.locator(".opening")).toHaveCSS(
    "animation-name",
    "open-stage",
  );
  await expect(page.locator(".mark img")).toHaveCSS("animation-name", "unfurl");
  await expect(page.locator(".paper")).toHaveAttribute(
    "data-checkpoint",
    "flight",
    { timeout: 12000 },
  );
  await expect(page.locator(".paper")).toHaveAttribute("data-checkpoint", "1", {
    timeout: 6500,
  });
});

test("fresh Draft 2 shows the intro before the moving fan and continuous ink", async ({
  page,
}) => {
  await page.goto("/draft-2");
  await expect(page.locator(".curtain")).toHaveCSS(
    "animation-play-state",
    "running",
  );
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".opening")).toHaveCount(0, { timeout: 6500 });
  const paper = page.locator(".paper");
  await expect(paper).toBeInViewport({ ratio: 0.95 });
  const line = page.locator(".currents path").first();
  const start = await line.getAttribute("d");
  await expect.poll(() => line.getAttribute("d")).not.toBe(start);
  await page.mouse.move(5, 90);
  const left = () => paper.evaluate((el) => el.getBoundingClientRect().x);
  const x = await left();
  await expect.poll(left).toBeLessThan(x - 20);
  await page.mouse.move(1250, 600);
  await expect.poll(left).toBeGreaterThan(x + 20);
  await expect(paper).toHaveAttribute("data-checkpoint", "flight", {
    timeout: 8000,
  });
});

test("shared chat and source previews work at phone and desktop widths", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [
    [320, 600],
    [390, 844],
    [768, 1024],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.getByLabel("Menu").click();
    await page.locator("nav").getByText("How it works").click();
    await expect(page.locator(".copy")).toContainText(
      "nothing extra to install",
    );
    const chat = page.locator(".teams-demo");
    await expect(chat).toBeInViewport({ ratio: 0.99 });
    await expect(chat).toContainText("Mussafah");
    await expect(chat).toContainText("Dubai");
    const invite = chat.getByRole("button", { name: "Invite colleague" });
    await invite.press("Enter");
    await expect(page.locator("h1")).toContainText("One agent.");
    await expect(chat).toContainText("Noor joined");
    await chat.getByRole("button", { name: "Try the invitation" }).click();
    await invite.click();
    await expect(chat).toContainText("approved email excerpts");
    await page.getByLabel("Next chapter").click();
    await expect(page.locator("h1")).toContainText("One decision.");
    await expect(chat).toContainText("10 minutes to spare");
    for (const [name, text] of [
      ["Site policy", "in writing"],
      ["Your email", "Jebel Ali"],
      ["Noor’s email", "Late entry approved"],
    ]) {
      await chat.getByRole("button", { name }).click();
      await expect(chat.locator(".excerpt")).toContainText(text);
    }
    expect(
      await chat.evaluate((el) => {
        const box = el.getBoundingClientRect(),
          text = document.querySelector(".copy")!.getBoundingClientRect();
        const messages = el.querySelector(".messages")!;
        return (
          (box.bottom <= text.top || box.left >= text.right) &&
          messages.scrollHeight <= messages.clientHeight + 1
        );
      }),
    ).toBe(true);
  }
});

test("title opens through the I and rewinds on scroll", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".signature span")).toHaveCSS(
    "color",
    "rgb(255, 255, 255)",
  );
  await page.keyboard.press("Escape");
  const seek = async (p: number) =>
    page.evaluate(
      (position) =>
        window.scrollTo({ top: innerHeight * position, behavior: "instant" }),
      p,
    );
  const ink = page.locator(".ink");
  await expect(ink).toHaveCSS("opacity", "1");
  await seek(0.3);
  await expect(ink).toHaveCSS("opacity", "0");
  await expect(page.locator(".copy")).toHaveCSS("opacity", "0");
  await seek(0.75);
  const skyline = page.locator(".skyline");
  await expect(skyline).toHaveJSProperty("naturalWidth", 6000);
  await expect(skyline).toHaveJSProperty("naturalHeight", 4000);
  await expect(skyline).toHaveCSS("object-fit", "cover");
  await expect(page.locator(".panorama")).toHaveCSS("transform", "none");
  await expect(page.locator(".cinema canvas")).toHaveCount(0);
  await seek(1);
  await expect(page.locator(".copy")).toHaveCSS("opacity", "1");
  await expect(page.locator(".print")).toHaveCount(4);
  await expect(page.locator(".print").first()).toHaveCSS("opacity", "1");
  await expect(page.locator(".title-frame > g")).toHaveAttribute(
    "transform",
    /scale\(8\)/,
  );
  await seek(0);
  await expect(ink).toHaveCSS("opacity", "1");
  await page.getByLabel("Menu").click();
  await page.getByText("Replay with sound").click();
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.getByLabel("Sound", { exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("blue title on black has a textured sand layer even with a previous palette link", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/?palette=ocean");
  await expect(page.locator(".gallery")).toHaveCSS(
    "background-color",
    "rgb(0, 0, 0)",
  );
  await expect(
    page.getByRole("group", { name: "Preview palette" }),
  ).toHaveCount(0);
  await expect(page.locator(".ink")).toHaveCSS("fill", "rgb(53, 86, 145)");
  const sand = page.locator(".sand");
  await expect(sand).toBeVisible();
  await expect(page.locator(".gallery .world")).toHaveCSS(
    "isolation",
    "isolate",
  );
  await expect(sand).toHaveCSS("opacity", "0.66");
  const contrast = await sand.evaluate((node: HTMLCanvasElement) => {
    const pixels = node
      .getContext("2d")!
      .getImageData(0, 0, node.width, node.height).data;
    let dark = 0,
      light = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 40) {
        if (pixels[i]) light++;
        else dark++;
      }
    }
    return Math.min(light, dark) / (pixels.length / 4);
  });
  expect(contrast).toBeGreaterThan(0.04);
  await expect(page.locator(".title-frame > g > path:not(.ink)")).toHaveCSS(
    "fill",
    "rgb(0, 0, 0)",
  );
});

test("estimated savings, delivery example and future guides", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator("h1")).toContainText("company’s AI agent.");
    await page.getByLabel("Menu").click();
    await page.locator("nav").getByText("Time savings").click();
    const savings = page.locator("#savings");
    await expect(savings.locator("h2")).toBeInViewport();
    await expect(savings.locator("h2")).toHaveText("16 hours.");
    await expect(savings).toContainText("Estimated monthly time savings");
    await expect(savings).toContainText("six colleagues");
    await expect(savings).toContainText("AED 96,000");
    await expect(savings).toContainText("800 hours");
    await expect(page.locator("body")).not.toContainText(
      /telecom|100% (return|ROI)/i,
    );
    await savings.locator("summary").click();
    await expect(
      savings.locator("details").getByText(/assumed AED 120/),
    ).toBeVisible();
    await expect(savings.locator("input, output, button")).toHaveCount(0);
    await expect(page.locator('#results, [href="#results"]')).toHaveCount(0);
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Delivery example" }).click();
    await expect(page.locator("#handoff h2")).toBeInViewport();
    await expect(page.locator("#handoff article")).toHaveCount(3);
    await expect(page.locator("#handoff")).toContainText("Example scenario");
    await expect(page.locator("#calls")).toContainText("Opt-in");
    await expect(page.locator("#videos figure")).toHaveCount(2);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
});

test("sand stays in frame while handoff pages stack and leaves before the videos", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/#savings");
    const grains = page.locator(".grains canvas");
    await expect(grains).toBeInViewport();
    await expect
      .poll(() => grains.evaluate((el) => (el as HTMLCanvasElement).width))
      .toBeGreaterThan(300);
    const seek = async (id: string, offset = 0) =>
      page.evaluate(
        ({ id, offset }) => {
          const y =
            document.getElementById(id)!.getBoundingClientRect().top +
            scrollY +
            offset;
          window.scrollTo({ top: y, behavior: "instant" });
        },
        { id, offset },
      );
    await expect
      .poll(async () => (await page.locator("#savings").boundingBox())!.y)
      .toBeCloseTo(0, 0);
    const start = (await grains.boundingBox())!.y;
    await seek("handoff", 840);
    await expect
      .poll(() =>
        page
          .locator(".handoff article")
          .first()
          .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a),
      )
      .toBeLessThan(0.99);
    expect((await grains.boundingBox())!.y).toBeCloseTo(start, 0);
    await seek("calls");
    await expect(grains).toBeInViewport();
    await seek("videos");
    await expect(grains).not.toBeInViewport();
    await seek("savings");
    await expect(grains).toBeInViewport();
  }
});

test("the Teams walkthrough types, invites Noor and reaches the time estimate automatically", async ({
  page,
}) => {
  test.setTimeout(85000);
  await page.goto("/");
  await expect(page.locator(".copy h1")).toContainText("company’s AI agent.");
  const chat = page.locator(".teams-demo");
  await expect(chat.locator(".typing")).toContainText("fibre", {
    timeout: 30000,
  });
  await expect(chat.getByText(/20 minutes after closing/)).toBeVisible({
    timeout: 9000,
  });
  await expect(chat.locator(".demo-pointer")).toBeVisible({ timeout: 13000 });
  await expect(chat.getByText(/Noor joined/)).toBeVisible();
  await expect(chat.getByText(/approved email excerpts/)).toBeVisible({
    timeout: 8000,
  });
  await expect(chat.getByText("10 minutes to spare.")).toBeVisible({
    timeout: 14000,
  });
  await expect(chat.locator(".excerpt")).toContainText("Late entry approved", {
    timeout: 11000,
  });
  await expect(page.locator("#savings h2")).toBeInViewport({ timeout: 13000 });
});
