// Local, staged interaction. No accounts, provider calls or customer messages.
import { chromium } from "@playwright/test";
import * as icons from "@phosphor-icons/react/dist/ssr";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import chapters from "./story.json" with { type: "json" };
const html = readFileSync("walkthrough/chat.html", "utf8").replace(
  /@([A-Z]\w+)/g,
  (_, name) =>
    renderToStaticMarkup(
      createElement(icons[name], {
        weight: name === "Cursor" ? "fill" : "regular",
      }),
    ),
);
const dir = mkdtempSync(tmpdir() + "/diraya-film-");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const size = { width: 1000, height: 720 };
const context = await browser.newContext({
  viewport: size,
  recordVideo: { dir, size },
});
await context.route("**/*", (r) =>
  r.request().url().endsWith("diraya.svg")
    ? r.fulfill({ path: "public/diraya.svg", contentType: "image/svg+xml" })
    : r.fulfill({ body: html, contentType: "text/html" }),
);
const open = async (n) => {
  const page = await context.newPage();
  await page.addInitScript((data) => (window.chapters = data), chapters);
  page.on("pageerror", console.error);
  await page.goto("http://localhost/" + n);
  return page;
};
const hold = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const type = async (page, text) => {
  await page.locator("input").pressSequentially(text, { delay: 40 });
  await hold(320);
  await page.keyboard.press("Enter");
};

for (const n of [1, 2, 3]) {
  const page = await open(n);
  const click = async (selector) => {
    const target = page.locator(selector);
    const box = await target.boundingBox({ timeout: 2500 });
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.6, {
      steps: 20,
    });
    await hold(350);
    await page.mouse.down();
    await hold(130);
    await page.mouse.up();
  };
  await hold(650);
  await type(page, chapters[n - 1].lines[0][1]);
  if (n === 3) {
    await hold(4500);
    await click("#save");
  }
  await hold(n===2 ? 7200 : 3800);
  await page.screenshot({ path: dir + "/" + n + ".png" });
  await page.close();
  const path = await page.video().path();
  const output = "public/diraya-chat-" + n;
  execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-ss",
    "0.38",
    "-i",
    path,
    "-an",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-crf",
    "16",
    "-movflags",
    "+faststart",
    output + ".mp4",
  ]);
  execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    dir + "/" + n + ".png",
    output + ".webp",
  ]);
  execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    output + ".mp4",
    "-c:v",
    "libvpx-vp9",
    "-row-mt",
    "1",
    "-threads",
    "4",
    "-speed",
    "4",
    "-crf",
    "24",
    "-b:v",
    "0",
    output + ".webm",
  ]);
  console.log(dir, n);
}
await browser.close();
