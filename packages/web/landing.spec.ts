import { test, expect } from "@playwright/test";

test.use({
  launchOptions: {
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--autoplay-policy=no-user-gesture-required"],
  },
});
test("story plays through, with automatic sound", async ({ page }) => {
  test.setTimeout(60000);
  await page.goto("/draft-2");
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".opening")).toHaveCount(0, { timeout: 6500 });
  const audio = page.locator("audio").first();
  await expect(audio).toHaveJSProperty("paused", false);
  const sound = page.getByRole("button", { name: "Sound" });
  await page.getByLabel("Menu").click();
  await page.getByRole("button", { name: "Replay story" }).click();
  await expect(page.locator(".opening")).toBeVisible();
  await expect(sound).toHaveCount(0);
  await expect
    .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  await expect(page.getByText("Play story", { exact: true })).toHaveCount(0);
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
  await page.getByText("Explore FAQ").click();
  await expect(audio).toHaveJSProperty("paused", true);
});

test("touch layout, manual chapters, keyboard, enterprise and FAQ", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  await page.goto("/draft-1");
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Menu").click();
  await page.locator("nav").getByText("How it works").click();
  await expect(page.locator("h1")).toContainText("at risk.");
  await page.getByLabel("Next chapter").click();
  await expect(page.locator(".incoming")).toBeInViewport();
  await page.getByLabel("Next chapter").press("Enter");
  await expect(page.locator("h1")).toContainText("they leaving?");
  await expect(page.locator(".stage video")).toHaveCount(0);
  await expect(page.locator(".weave")).toHaveCSS("opacity", "1");
  await expect(page.locator(".cinema")).toHaveCSS("opacity", "0");
  await page.getByLabel("Previous chapter").click();
  await expect(page.locator(".incoming")).toBeInViewport();
  await page.getByLabel("Previous chapter").click();
  await expect(page.locator("h1")).toContainText("at risk.");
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
  await expect(page.locator(".stage")).toHaveAttribute("style", /travel/);
  await page.keyboard.press("Escape");
  await page.mouse.click(240, 300);

  const levels = () =>
    page.evaluate(() =>
      (window as unknown as { gains: GainNode[] }).gains.map(
        (g) => g.gain.value,
      ),
    );
  for (const step of [0, 1.5, 2, 3, 5, 6, 7, 8, 5, 0]) {
    await page.evaluate(
      (p) => scrollTo({ top: p * innerHeight, behavior: "instant" }),
      step,
    );
    await expect
      .poll(async () => {
        const v = await levels();
        if (step === 1.5) return v[0] > 0.31 && v[1] > 0.31;
        if (step === 2) return v[1] > 0.05 && v[1] < 0.12;
        if (step >= 7) return v[3] > 0.59;
        if (step >= 5) return v[2] > 0.44 && v[3] < 0.01;
        return v[step === 3 ? 1 : 0] > 0.48;
      })
      .toBe(true);
  }
  await expect(page.locator(".ink")).toHaveCSS("opacity", "1");
  const tracks = () =>
    page
      .locator(".sound audio")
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
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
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
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  await page.goto("/draft-2");
  await expect(page.locator(".paper")).toHaveAttribute("data-checkpoint", "0");
  await page.keyboard.press("Escape");
  await page.evaluate(() => scrollTo(0, 4 * innerHeight));
  await expect(page.locator(".paper")).toHaveAttribute("data-checkpoint", "4");
  await page.getByLabel("Menu").click();
  await page.getByRole("button", { name: "Replay story" }).click();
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
  const left = () => paper.evaluate((el) => el.getBoundingClientRect().x);
  const x = await left();
  await page.mouse.move(5, 90);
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
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  for (const [width, height] of [
    [320, 600],
    [390, 844],
    [768, 1024],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/#story");
    const chat = page.locator(".teams-demo");
    await expect(page.locator(".copy")).toContainText("AED 2 million");
    await expect(page.locator(".copy")).toContainText("Etisalat");
    await expect(page.locator(".copy")).toContainText("at risk.");
    await expect(page.locator(".stage video")).toHaveCount(0);
    await expect(page.locator(".weave")).toBeInViewport({ ratio: 0.99 });
    await page.getByText("Watch demo").click();
    for (const [i, text] of [
      "outages",
      "service report",
      "revised bill",
    ].entries()) {
      if (i)
        await chat
          .getByRole("button", {
            name: i === 1 ? "Bring in the team" : "Update the plan",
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
  await expect(page.locator(".copy")).toContainText("at risk.");
  await seek(2);
  await expect(page.locator(".incoming")).toBeInViewport();
  await expect(page.locator(".incoming")).toContainText(
    "The client just emailed",
  );
  await expect(page.locator(".title-frame > g")).toHaveAttribute(
    "transform",
    /scale\(8\)/,
  );
  await seek(0);
  await expect(ink).toHaveCSS("opacity", "1");
  await page.getByLabel("Menu").click();
  await page.getByText("Replay story").click();
  await expect(page.locator(".opening")).toBeVisible();
  await expect(page.locator(".sound audio").first()).toHaveJSProperty(
    "paused",
    false,
  );
});

test("blue title on black has a textured sand layer even with a previous palette link", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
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
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await expect(page.locator("h1")).toContainText("at risk.");
    await page.getByLabel("Menu").click();
    await page.locator("nav").getByText("Time savings").click();
    const savings = page.locator("#savings");
    await expect(savings.locator("h2")).toBeInViewport();
    await expect(savings.locator("h2")).toHaveText("16 hours saved");
    await expect(savings).toContainText("6 people");
    await expect(savings.locator("details, button, input")).toHaveCount(0);
    await expect(
      page.locator(".roi, .lookup, .threads, .handoff article"),
    ).toHaveCount(0);
    await page.getByLabel("Menu").click();
    await page.getByRole("link", { name: "Research" }).click();
    await expect(page.locator("#handoff dl")).toBeInViewport();
    await expect(page.locator("#handoff dt")).toHaveCount(3);
    await expect(page.locator("#handoff")).toContainText("62%");
    await expect(page.locator("#handoff")).toContainText("$14,000");
    await expect(page.locator("#handoff")).toContainText("95%+");
    await expect(page.locator("#handoff")).toContainText("YCInsight");
    await page.getByLabel("Menu").click();
    await page.getByText("Urgent calls", { exact: true }).click();
    await expect(page.locator(".incoming")).toContainText("urgent email");
    await expect(page.locator(".incoming")).toContainText(
      "cancelling their contract",
    );
    await expect(page.locator("#videos figure")).toHaveCount(2);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
});

test("hourglass leads into research and leaves before the videos", async ({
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
    await seek("handoff");
    await expect(page.locator("#handoff dt").first()).toBeInViewport();
    await seek("videos");
    await expect(grains).not.toBeInViewport();
    await seek("savings");
    await expect(grains).toBeInViewport();
  }
});

test("the story weaves the sources together before savings without chat footage", async ({
  page,
}) => {
  test.setTimeout(145000);
  await page.goto("/");
  for (const text of ["AED 2 million", "six months", "credit never appeared"]) {
    await expect(page.locator(".copy")).toContainText(text, { timeout: 43000 });
    await expect(page.locator(".weave")).toHaveCSS("opacity", "1", {
      timeout: 20000,
    });
    await expect(page.locator("video")).toHaveCount(0);
  }
  for (const text of ["One agent.", "credit came through", "3h 15m saved"]) {
    await expect(page.locator(".recovery-copy h2")).toContainText(text, {
      timeout: 16000,
    });
    await expect(page.locator(".recovery-copy")).toBeInViewport({
      timeout: 14000,
    });
  }
  await expect(page.locator("#savings h2")).toBeInViewport({ timeout: 14000 });
  await expect(page.locator(".sound audio").last()).toHaveJSProperty(
    "paused",
    false,
  );
  await page
    .locator("#videos")
    .evaluate((el) => el.scrollIntoView({ behavior: "instant" }));
  for (const track of await page.locator(".sound audio").all())
    await expect(track).toHaveJSProperty("paused", true);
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

test("one credit update reaches all three teams and the time estimate adds up", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  for (const [width, height] of [
    [320, 600],
    [390, 844],
    [768, 1024],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/#recovery");
    const recovery = page.locator("#recovery");
    await expect(recovery).toContainText("same chat");
    await expect(recovery).toContainText("Service restored");
    await recovery.getByText("See Sara’s update").click();
    await expect(recovery.locator(".case-person strong")).toHaveText([
      "Repair report attached",
      "Credit on revised bill",
      "Briefing ready to review",
    ]);
    await expect(recovery.locator(".shared-plan")).toBeInViewport({
      ratio: 0.99,
    });
    expect(
      await recovery.evaluate((el) => {
        const paper = el.querySelector(".shared-plan")!.getBoundingClientRect(),
          copy = el.querySelector(".recovery-copy")!.getBoundingClientRect(),
          nav = el.querySelector(".recovery-nav")!.getBoundingClientRect();
        return copy.bottom <= paper.top && paper.bottom <= nav.top;
      }),
    ).toBeTruthy();
    await recovery.getByLabel("Previous recovery scene").click();
    await expect(recovery).toContainText("Credit still pending");
    await recovery.getByText("See Sara’s update").click();
    await recovery.getByText("See time saved").click();
    await expect(recovery.locator("h2")).toHaveText("3h 15m saved");
    await expect(recovery).toContainText("45 minutes");
    await expect(recovery).toHaveCSS("background-color", "rgb(53, 86, 145)");
    await recovery.getByText("See monthly impact").click();
    await expect(page.locator("#savings h2")).toBeInViewport();
  }
});

test("the opening leads to a ring, speech and automatic playback", async ({
  page,
}) => {
  test.setTimeout(45000);
  await page.goto("/");
  await expect(page.locator(".opening")).toBeVisible();
  const call = page.locator(".incoming");
  const clip = page.locator(".stage audio");
  await expect(page.locator("h1")).toContainText("at risk.");
  await expect(clip).toHaveJSProperty("paused", true);
  await expect(call).toHaveAttribute("data-call", "ring", { timeout: 32000 });
  await expect(call).toHaveAttribute("data-call", "voice", { timeout: 6000 });
  await expect(call.locator(".spoken")).toContainText(
    "The client just emailed",
  );
  await expect(call.locator(".spoken")).toContainText("considering cancelling");
  await expect(call.locator(".spoken")).toContainText("previous commitments");
  await expect(call).toHaveAttribute("data-call", "done", { timeout: 6500 });
  await expect(call.locator("button, canvas, svg")).toHaveCount(0);
  await expect(call).not.toContainText("Your phone rings");
  await page.mouse.wheel(0, 850);
  await expect(clip).toHaveJSProperty("paused", true);
});

test("a blocked call retries on ordinary interaction and stops on exit", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    localStorage.setItem("diraya-motion", "reduced"),
  );
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    let blocked = false;
    HTMLMediaElement.prototype.play = function () {
      if (!blocked && this.src.endsWith("/diraya-alert.mp3")) {
        blocked = true;
        return Promise.reject(
          new DOMException("Autoplay blocked", "NotAllowedError"),
        );
      }
      return play.call(this);
    };
  });
  await page.goto("/");
  await expect(page.locator(".stage")).toHaveAttribute("style", /travel/);
  await page.evaluate(() =>
    scrollTo({ top: innerHeight * 2, behavior: "instant" }),
  );
  const clip = page.locator(".stage audio");
  await expect(page.locator(".incoming")).toBeInViewport();
  await expect(page.locator(".incoming button, button.sound")).toHaveCount(0);
  await expect(page.locator(".copy")).toHaveCSS("opacity", "1");
  await page.mouse.click(320, 280);
  await expect(clip).toHaveJSProperty("paused", false);
  await page.evaluate(() =>
    scrollTo({ top: innerHeight * 3, behavior: "instant" }),
  );
  await expect(clip).toHaveJSProperty("paused", true);
  await page.evaluate(() =>
    scrollTo({ top: document.body.scrollHeight, behavior: "instant" }),
  );
  await page.keyboard.press("Tab");
  for (const track of await page.locator(".sound audio").all())
    await expect(track).toHaveJSProperty("paused", true);
});

test("floating gallery and briefing typography scrub in both directions", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await page.keyboard.press("Escape");
  const seek = (n: number) =>
    page.evaluate(
      (pos) => scrollTo({ top: pos * innerHeight, behavior: "instant" }),
      n,
    );
  const prints = page.locator(".print");
  await expect(prints).toHaveCount(4);
  await seek(2);
  await expect(prints.first()).toHaveCSS("opacity", "1");
  const before = (await prints.first().boundingBox())!.x;
  await seek(2.2);
  await expect
    .poll(async () => (await prints.first().boundingBox())!.x)
    .toBeLessThan(before - 40);
  await seek(1.5);
  await expect(prints.first()).toHaveCSS("opacity", "0");
  await expect(page.locator(".verbs svg")).toHaveText([
    "CALL",
    "FIND",
    "TRACE",
  ]);
  for (const i of [0, 1, 2, 1, 0]) {
    await seek(5 + i);
    await expect(page.locator(".recovery-stage")).toHaveAttribute(
      "data-case",
      String(i),
    );
    await expect(
      page.locator(i === 2 ? ".sand-orb" : ".shared-plan"),
    ).toBeInViewport();
    if (i === 2) {
      const orb = page.locator(".sand-orb");
      await expect(page.locator(".recovery-stage")).toHaveCSS(
        "background-image",
        "none",
      );
      await expect
        .poll(() => orb.evaluate((el) => (el as HTMLCanvasElement).width))
        .toBeGreaterThan(300);
      const snapshot = () =>
        orb.evaluate((el) => (el as HTMLCanvasElement).toDataURL());
      const first = await snapshot();
      await expect.poll(snapshot).not.toBe(first);
    }
  }
  await seek(2);
  await expect(prints.first()).toHaveCSS("opacity", "1");
  await seek(0);
  await expect(prints.first()).toHaveCSS("opacity", "0");
  await expect(page.locator(".ink")).toHaveCSS("opacity", "1");
});

test("local preview plays the opening and scroll transitions with the embedded browser motion setting", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".curtain")).toHaveCSS(
    "animation-name",
    "aperture",
  );
  await expect(page.locator(".mark img")).toHaveCSS("animation-name", "unfurl");
  await expect(page.locator(".opening")).toHaveCount(0, { timeout: 7000 });
  await expect(page.locator(".ink")).toHaveCSS("opacity", "0", {
    timeout: 8500,
  });
  await expect(page.locator(".copy")).toHaveCSS("opacity", "1", {
    timeout: 6000,
  });
  await page.mouse.wheel(0, 30);
  for (const step of [1, 2, 3]) {
    await page.evaluate((n) => {
      scrollTo({ top: innerHeight * (n + 0.5), behavior: "instant" });
    }, step);
    await expect(page.locator(".verbs svg").nth(step - 1)).toHaveCSS(
      "opacity",
      "1",
    );
  }
  await page.evaluate(() => {
    scrollTo({ top: 4 * innerHeight, behavior: "instant" });
  });
  await expect(page.locator(".copy")).toContainText("credit never appeared");
  await page.getByLabel("Menu").click();
  await page.getByText("Reduce motion", { exact: true }).click();
  await page.reload();
  await expect(page.locator(".motion-reduced")).toHaveCount(1);
  await expect(page.locator(".opening")).toHaveCount(0);
});

test("cold load hides all chapter content until hydration", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*.js*", async (route) => {
    await wait;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator(".gallery .copy")).toHaveCSS("opacity", "0");
    await expect(page.locator(".gallery main")).toHaveCSS(
      "visibility",
      "hidden",
    );
  } finally {
    release();
  }
  await expect(page.locator(".curtain")).toHaveCSS(
    "animation-play-state",
    "running",
  );
  await expect(page.locator(".opening")).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator(".copy")).toHaveCSS("opacity", "0");
});

test("returning from browser permissions retries the score and active call", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("diraya-motion", "reduced");
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && !document.body.dataset.allowed) {
        this.dataset.blocked = "yes";
        return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
  });
  await page.goto("/#calls");
  const clip = page.locator(".stage audio");
  const music = page.locator(".sound audio").first();
  for (const track of [clip, music])
    await expect(track).toHaveAttribute("data-blocked", "yes");
  await page.evaluate(() => {
    document.body.dataset.allowed = "yes";
    window.dispatchEvent(new Event("focus"));
  });
  for (const track of [clip, music])
    await expect
      .poll(() => track.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThan(0);
  await page
    .locator("#videos")
    .evaluate((el) => el.scrollIntoView({ behavior: "instant" }));
  await expect(music).toHaveJSProperty("paused", true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  for (const track of [clip, music])
    await expect(track).toHaveJSProperty("paused", true);
});

test("the closing invitation leads to setup and the Playground", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diraya-motion", "reduced"));
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const closing = page.getByRole("region", { name: "Ask once. See the source." });
    await closing.scrollIntoViewIfNeeded();
    await expect(closing.getByRole("link", { name: "Get started" })).toHaveAttribute("href", "/setup");
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    await closing.getByRole("link", { name: "Try the Playground" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Playground" })).toBeVisible();
  }
});

test("light and dark modes follow the device and remember the visitor’s choice", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diraya-motion", "reduced"));
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  const home = page.locator(".gallery");
  await expect(home).toHaveCSS("background-color", "rgb(228, 207, 163)");
  await expect(page.locator(".ink")).toHaveCSS("fill", "rgb(29, 23, 12)");
  await expect(page.locator(".stage")).toHaveCSS("background-image", /dunes\.webp/);
  await expect(page.locator("#dunes image")).toHaveAttribute("href", "/dunes.webp");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(home).toHaveCSS("background-color", "rgb(0, 0, 0)");
  await expect(page.locator(".stage")).toHaveCSS("background-image", "none");
  // Dark mode has no beige.
  await expect(page.locator("header .setup-link")).toHaveCSS("background-color", "rgb(168, 199, 255)");
  await expect(page.locator(".closing")).toHaveCSS("background-color", "rgb(53, 86, 145)");

  await page.getByRole("button", { name: "Use light mode" }).click();
  await expect(home).toHaveCSS("background-color", "rgb(228, 207, 163)");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await expect(home).toHaveCSS("background-color", "rgb(228, 207, 163)");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);

  // The same choice applies to setup and the notices.
  await page.goto("/setup?lang=ar&panel=playground");
  await expect(page.getByRole("main")).toHaveCSS("color-scheme", "light");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
  await page.goto("/pilot/privacy");
  await expect(page.getByRole("main")).toHaveCSS("color-scheme", "light");
  await page.goto("/setup?lang=ar&panel=playground");
  await page.getByRole("button", { name: "الوضع الداكن" }).click();
  await expect(page.getByRole("main")).toHaveCSS("color-scheme", "dark");
  expect(
    await page.getByRole("main").evaluate((main) => getComputedStyle(main).getPropertyValue("--accent")),
  ).toBe("#a8c7ff");
  await page.goto("/");
  await expect(home).toHaveCSS("background-color", "rgb(0, 0, 0)");
});
