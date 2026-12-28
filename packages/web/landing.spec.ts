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
  await expect(page.locator("h1")).toContainText("Due tomorrow.");
  await page.getByLabel("Next chapter").press("Enter");
  await expect(page.locator("h1")).toContainText("did we send?");
  await expect(page.locator(".stage video")).toHaveCount(0);
  await expect(page.locator(".weave")).toHaveCSS("opacity", "1");
  await expect(page.locator(".cinema")).toHaveCSS("opacity", "0");
  await page.getByLabel("Previous chapter").click();
  await expect(page.locator("h1")).toContainText("Due tomorrow.");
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

test("recorded walkthrough controls, transcripts and mobile layout", async ({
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
    await page.goto("/#story");
    const chat = page.locator(".teams-demo");
    await expect(page.locator(".copy")).toContainText("150 pages.");
    await expect(page.locator(".copy")).toContainText("ADNOC");
    await expect(page.locator(".copy")).toContainText("Due tomorrow.");
    await expect(page.locator(".stage video")).toHaveCount(0);
    await expect(page.locator(".weave")).toBeInViewport({ ratio: 0.99 });
    await page.getByText("Watch demo").click();
    for (const [i, text] of [
      "Ruwais",
      "24 of our engineers",
      "written approval",
    ].entries()) {
      if (i)
        await chat
          .getByRole("button", {
            name: i === 1 ? "Work together" : "Update the bid",
          })
          .click();
      const video = chat.locator("video");
      await expect(video.locator("source").first()).toHaveAttribute(
        "src",
        "/diraya-chat-" + (i + 1) + ".mp4",
      );
      await expect(video).toHaveJSProperty("paused", true);
      await expect(chat).toBeInViewport({ ratio: 0.99 });
      await chat.getByLabel("Play clip").click();
      await expect
        .poll(() => video.evaluate((v) => (v as HTMLVideoElement).currentTime))
        .toBeGreaterThan(0);
      await chat.getByRole("button", { name: "Transcript" }).click();
      await expect(chat.getByRole("dialog")).toContainText(text);
      await expect(video).toHaveJSProperty("paused", true);
      await page.keyboard.press("Escape");
    }
    await chat.getByLabel("Close demo").click();
    await expect(page.locator("video")).toHaveCount(0);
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

test("estimated savings, survey and future guides", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator("h1")).toContainText("Diraya?");
    await page.getByLabel("Menu").click();
    await page.locator("nav").getByText("Time savings").click();
    const savings = page.locator("#savings");
    await expect(savings.locator("h2")).toBeInViewport();
    await expect(savings.locator("h2")).toHaveText("16 hours.");
    await expect(savings).toContainText(
      "How much time could six people save each month?",
    );
    await expect(savings).toContainText("six colleagues");
    await expect(savings.locator(".lookup b")).toHaveText(["12 min", "4 min"]);
    await expect(savings).toContainText("AED 96,000");
    await expect(savings).toContainText("800 hours");
    await expect(page.locator("body")).not.toContainText(/100% (return|ROI)/i);
    await savings.locator("summary").click();
    await expect(
      savings.locator("details").getByText(/assumed AED 120/),
    ).toBeVisible();
    await expect(savings.locator("input, output, button")).toHaveCount(0);
    await expect(page.locator('#results, [href="#results"]')).toHaveCount(0);
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Company Brain" }).click();
    await expect(page.locator("#handoff h2")).toBeInViewport();
    await expect(page.locator("#handoff article")).toHaveCount(3);
    await expect(page.locator("#handoff")).toContainText("62%");
    await expect(page.locator("#handoff")).toContainText("$14,000");
    await expect(page.locator("#handoff")).toContainText("95%+");
    await expect(page.locator("#handoff")).toContainText("YCInsight");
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

test("the story weaves the sources together before savings without chat footage", async ({
  page,
}) => {
  test.setTimeout(125000);
  await page.goto("/");
  for (const text of ["150 pages.", "Ruwais proposal", "Page 38"]) {
    await expect(page.locator(".copy")).toContainText(text, { timeout: 30000 });
    await expect(page.locator(".weave")).toHaveCSS("opacity", "1");
    await expect(page.locator("video")).toHaveCount(0);
  }
  for (const text of [
    "we reuse?",
    "to weigh in?",
    "One agent.",
    "Two engineers",
    "About 24 hours.",
  ]) {
    await expect(page.locator(".tender-copy h2")).toContainText(text, {
      timeout: 16000,
    });
    await expect(page.locator(".bid-paper")).toBeInViewport({ timeout: 14000 });
  }
  await expect(page.locator("#savings h2")).toBeInViewport({ timeout: 14000 });
});

test("gallery transitions keep words clear of art and copy in both directions", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Escape");
  await expect(page.locator(".chapter-number")).toHaveCount(0);
  await expect(page.locator(".counter")).toHaveText("");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    for (const step of [1, 2, 3, 2, 1]) {
      await page.evaluate(
        (n) =>
          window.scrollTo({
            top: innerHeight * (n + 0.5),
            behavior: "instant",
          }),
        step,
      );
      await expect(page.locator(".verbs svg").nth(step - 1)).toHaveCSS(
        "opacity",
        "1",
      );
      for (const selector of [".weave", ".copy", ".print"])
        await expect(page.locator(selector).first()).toHaveCSS("opacity", "0");
    }
  }
});

test("one staffing change reaches all three teams and the time estimate adds up", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [
    [320, 600],
    [390, 844],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/#tender");
    const tender = page.locator("#tender");
    await expect(tender.getByText("Check the requirements")).toBeInViewport();
    await tender.getByText("Check the requirements").click();
    await expect(tender).toContainText("47 requirements");
    await tender.getByText("Invite the team").click();
    await expect(tender).toContainText("same chat");
    await expect(tender).toContainText("24 staff engineers");
    await tender.getByText("Change the staffing plan").click();
    await expect(tender.locator(".bid-person strong")).toHaveText([
      "22 staff + 2 contractors",
      "Reprice two contractors",
      "Check written approval",
    ]);
    await expect(tender.locator(".bid-paper")).toBeInViewport({ ratio: 0.99 });
    expect(
      await tender.evaluate((el) => {
        const paper = el.querySelector(".bid-paper")!.getBoundingClientRect(),
          copy = el.querySelector(".tender-copy")!.getBoundingClientRect(),
          nav = el.querySelector(".tender-nav")!.getBoundingClientRect();
        return (
          (paper.bottom <= copy.top || paper.left >= copy.right) &&
          copy.bottom <= nav.top
        );
      }),
    ).toBeTruthy();
    await tender.getByLabel("Previous tender scene").click();
    await expect(tender).toContainText("Staff costs included");
    await tender.getByText("Change the staffing plan").click();
    await tender.getByText("See time saved").click();
    await tender.getByText("How did we estimate this?").click();
    await expect(tender.getByRole("dialog")).toContainText(
      "24 hours and 15 minutes",
    );
    await tender.getByLabel("Close estimate").click();
    await tender.getByText("See monthly impact").click();
    await expect(page.locator("#savings h2")).toBeInViewport();
  }
});
