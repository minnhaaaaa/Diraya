import { defineConfig } from "@playwright/test";

export default defineConfig({
  use: {
    baseURL: "http://127.0.0.1:3299",
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: {
    command: "pnpm start --hostname 127.0.0.1 -p 3299",
    url: "http://127.0.0.1:3299",
  },
});
