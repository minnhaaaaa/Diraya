import { lstatSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { cloudflareModel, gemini, openAI, workersAI } from "../src/index.ts";
import { checkProvider } from "./provider-cases.ts";

const provider = process.argv[2];
if (provider !== "gemini" && provider !== "openai" && provider !== "cloudflare")
  throw new Error("Select a test provider");

const flag = process.argv[3];
const assignment = provider === "cloudflare" && (
  flag === "--ranking-assignment" || flag === "--access-assignment" ||
  flag === "--specialists" || flag === "--missing-assignment"
) ? flag : undefined;
if (process.argv.length > 4 || (flag !== undefined && !assignment && flag !== "--access" && flag !== "--arabic"))
  throw new Error("Unknown test option");
const scope = flag === "--access" ? "access" : flag === "--arabic" ? "arabic" : "all";
const limit = assignment === "--missing-assignment" ? 12 : { access: 8, arabic: 14, all: 20 }[scope];

// Read the confirmed Free account as one unit without exporting its token to PDF subprocesses.
function workersFree() {
  const file = ".env.cloudflare.local";
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) || stat.uid !== process.getuid?.())
    throw new Error("Use an owner-only Cloudflare settings file");
  const settings = parseEnv(readFileSync(file, "utf8"));
  const account = settings.DIRAYA_CLOUDFLARE_ACCOUNT_ID;
  const token = settings.DIRAYA_WORKERS_AI_TOKEN;
  if (settings.DIRAYA_WORKERS_FREE_CONFIRMED !== "true" ||
      !account || !/^[a-f0-9]{32}$/.test(account) || !token || !/^[\x21-\x7e]{1,2048}$/.test(token))
    throw new Error("Configure and confirm a dedicated Workers Free account first");
  return { account, token, base: "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/" };
}

const title = assignment ? "Cloudflare " + assignment :
  provider + " bilingual answers, citations and abstentions on public facts";
test(title, async (t) => {
  const free = provider === "cloudflare" ? workersFree() : undefined;
  const key = free?.token ?? process.env["DIRAYA_TEST_" + provider.toUpperCase() + "_KEY"]?.trim();
  const model = free ? cloudflareModel : process.env["DIRAYA_TEST_" + provider.toUpperCase() + "_MODEL"]?.trim();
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
    if (free && (init?.method !== "POST" || init.redirect !== "error" ||
        (url !== free.base + cloudflareModel && url !== free.base + "@cf/baai/bge-m3")))
      throw new Error("Unexpected Workers AI test destination");
    const start = performance.now();
    if (provider === "gemini") nextStart = start + 6200;
    const n = ++calls;
    const body = JSON.parse(String(init?.body));
    const schema = body.generationConfig?.responseJsonSchema ?? body.text?.format?.schema ??
      body.response_format?.json_schema;
    const action = !schema ? "embed" : schema.properties?.verdicts ? "verify" :
      schema.properties?.intent ? "intake" : schema.properties?.steps ? "plan" :
      schema.properties?.checks ? "objective" : "generate";
    try {
      const response = await fetch(url, init);
      if (free) {
        const data = await response.clone().json().catch(() => null);
        const neurons = data?.result?.usage?.neurons;
        const used = Number.isFinite(neurons) ? `, ${neurons.toFixed(2)} Neurons` : "";
        const ms = Math.round(performance.now() - start);
        t.diagnostic(`${n} ${action} HTTP ${response.status} body in ${ms} ms${used}`);
        if (action === "generate") {
          const id = data?.result?.response?.source_id;
          if (typeof id === "string" && /^\d{1,2}$/.test(id)) t.diagnostic("Selected source ID " + id);
        }
        return response;
      }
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
  const models = free ? workersAI(free.account, testKey, request) :
    (provider === "gemini" ? gemini : openAI)(testKey, model, request);
  await checkProvider(t, models, assignment ?? scope);
});
