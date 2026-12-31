import { groundedAnswers } from "./answers.ts";
import type { Models } from "./types.ts";

export const cloudflareModel = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const embedding = "@cf/baai/bge-m3";
const exhausted = new Map<string, number>();

// A dedicated Workers Free account supplies both models. Never retry with
// another customer's key or route exhausted accounts to a paid service.
export function workersAI(account: string, key: () => Promise<string>, request: typeof fetch = fetch,
  timing?: (stage: string, elapsedMs: number) => void): Models {
  if (!/^[a-f0-9]{32}$/.test(account)) throw new Error("Invalid Workers AI account");
  const base = "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/run/";
  async function run(model: string, body: object, stage: string) {
    const started = performance.now();
    try {
      return await invoke(model, body);
    } finally {
      // Stage names are fixed internally. Never record inputs, account or responses.
      try { timing?.(stage, Math.round(performance.now() - started)); } catch { /* optional metric */ }
    }
  }
  async function invoke(model: string, body: object) {
    if ((exhausted.get(account) ?? 0) > Date.now()) throw new Error("Daily AI allowance exhausted");
    const token = await key();
    if (!/^[\x21-\x7e]+$/.test(token)) throw new Error("Model connection unavailable");
    const res = await request(base + model, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(60_000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (res.status === 429 && Array.isArray(data?.errors) &&
        data.errors.some((e: {code?: number}) => e?.code === 3036)) {
      const next = new Date();
      exhausted.set(account, next.setUTCHours(24, 0, 0, 0));
      throw new Error("Daily AI allowance exhausted");
    }
    if (!res.ok || data?.success !== true || !data.result) throw new Error("Workers AI request failed");
    return data.result;
  }
  return {
    space: embedding,
    dimensions: 1024,
    pausedUntil: () => exhausted.get(account),
    async embed(text) {
      if (!text.length) return [];
      const { data } = await run(embedding, { text }, "embedding");
      if (!Array.isArray(data) || data.length !== text.length ||
          data.some(v => !Array.isArray(v) || v.length !== 1024 || !v.every(Number.isFinite)))
        throw new Error("Invalid embeddings");
      return data;
    },
    ...groundedAnswers(async (prompt, input, name, schema) => {
      const result = await run(cloudflareModel, {
        messages: [{ role: "system", content: prompt }, { role: "user", content: JSON.stringify(input) }],
        ...(["interpret_assignment", "plan_evidence", "cited_answer", "check_evidence", "verify_objective", "plan_draft"].includes(name)
          ? { temperature: 0 }
          : {}),
        response_format: { type: "json_schema", json_schema: schema }, max_tokens: 2000,
      }, name);
      const output = result.response;
      if (typeof output === "string") {
        try { return JSON.parse(output); } catch { return null; }
      }
      return output && typeof output === "object" && !Array.isArray(output) ? output : null;
    }, { numberedSources: true }),
  };
}
