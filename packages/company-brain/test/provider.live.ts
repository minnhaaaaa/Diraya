import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { gemini, openAI } from "../src/index.ts";
import { checkProvider } from "./provider-cases.ts";

const provider = process.argv[2];
if (provider !== "gemini" && provider !== "openai") throw new Error("Select a test provider");

const flag = process.argv[3];
if (process.argv.length > 4 || (flag !== undefined && flag !== "--access" && flag !== "--arabic"))
  throw new Error("Unknown test option");
const scope = flag === "--access" ? "access" : flag === "--arabic" ? "arabic" : "all";
const limit = { access: 8, arabic: 14, all: 20 }[scope];

test(provider + " bilingual answers, citations and abstentions on public facts", async (t) => {
  const key = process.env["DIRAYA_TEST_" + provider.toUpperCase() + "_KEY"]?.trim();
  const model = process.env["DIRAYA_TEST_" + provider.toUpperCase() + "_MODEL"]?.trim();
  if (!key || !model) throw new Error("Configure a dedicated test project and model first.");
  let calls = 0;
  let nextStart = 0;
  let pauseMs = 0;
  // Space the start of calls outside the adapter's timeout. Never replace its abort signal.
  async function testKey() {
    const pause = nextStart - performance.now();
    if (pause > 0) {
      pauseMs += pause;
      await delay(pause);
    }
    return key!;
  }
  const request: typeof fetch = async (url, init) => {
    if (calls >= limit) throw new Error("Provider test request limit reached");
    const start = performance.now();
    if (provider === "gemini") nextStart = start + 6200;
    const n = ++calls;
    const body = JSON.parse(String(init?.body));
    const schema = body.generationConfig?.responseJsonSchema ?? body.text?.format?.schema;
    const action = !schema ? "embed" : schema.properties?.verdicts ? "verify" : "generate";
    try {
      const response = await fetch(url, init);
      const elapsed = Math.round(performance.now() - start);
      t.diagnostic(`${n} ${action} HTTP ${response.status} headers in ${elapsed} ms`);
      return response;
    } catch (error) {
      t.diagnostic(n + " " + action + " no headers after " + Math.round(performance.now() - start) + " ms");
      throw error;
    }
  };
  t.after(() =>
    t.diagnostic("Provider requests attempted: " + calls + ", test pacing: " + Math.round(pauseMs) + " ms"),
  );
  const adapter = provider === "gemini" ? gemini : openAI;
  await checkProvider(t, adapter(testKey, model, request), scope);
});
