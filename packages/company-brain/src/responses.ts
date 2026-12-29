import { groundedAnswers } from "./answers.ts";

const endpoints = {
  openai: "https://api.openai.com/v1/responses",
  grok: "https://api.grok.com/v1/responses",
  embeddings: "https://api.openai.com/v1/embeddings",
};

export async function post(
  endpoint: keyof typeof endpoints,
  apiKey: () => Promise<string>,
  request: typeof fetch,
  body: object,
) {
  const token = (await apiKey()).trim();
  if (!token || /[^\x21-\x7e]/u.test(token)) throw new Error("Model connection unavailable");
  const result = await request(endpoints[endpoint], {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(60_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw new Error("Model request failed: " + result.status);
  return result.json().catch(() => { throw new Error("Invalid model response"); });
}

export function responseAnswers(
  provider: "openai" | "grok",
  apiKey: () => Promise<string>,
  model: string,
  request: typeof fetch,
) {
  return groundedAnswers(async (prompt, input, name, schema) => {
    const content = JSON.stringify(input);
    const messages = provider === "grok"
      ? { input: [{ role: "system", content: prompt }, { role: "user", content }] }
      : { instructions: prompt, input: content };
    const result = await post(provider, apiKey, request, {
      model,
      ...messages,
      store: false,
      max_output_tokens: 2000,
      text: { format: { type: "json_schema", name, strict: true, schema } },
    });
    if (result?.status !== "completed" || result.error || !Array.isArray(result.output)) return null;
    let text: string | undefined;
    for (const message of result.output) {
      if (message?.type === "reasoning") continue;
      if (message?.type !== "message" || (message.status && message.status !== "completed") ||
          !Array.isArray(message.content) || message.content.length !== 1 || text !== undefined) return null;
      const part = message.content[0];
      if (part?.type !== "output_text" || typeof part.text !== "string") return null;
      text = part.text;
    }
    if (text === undefined) return null;
    try {
      return JSON.parse(text);
    } catch {
      // A parser error could include the customer's text.
      throw new Error("Invalid model response");
    }
  });
}

export function grokAnswers(apiKey: () => Promise<string>, model: string, request: typeof fetch = fetch) {
  if (!/^grok-[a-z0-9._-]+$/i.test(model)) throw new Error("Invalid Grok model");
  return responseAnswers("grok", apiKey, model, request);
}
