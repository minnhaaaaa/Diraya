import type { Models } from "./types.ts";
import { groundedAnswers } from "./answers.ts";

export function openAI(apiKey: () => Promise<string>, model: string, request: typeof fetch = fetch): Models {
  const space = "text-embedding-3-small";
  async function post(endpoint: string, body: object) {
    const token = await apiKey();
    if (!token) throw new Error("Model connection unavailable");
    const result = await request("https://api.openai.com/v1/" + endpoint, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!result.ok) throw new Error("Model request failed: " + result.status);
    return result.json();
  }
  async function structured(prompt: string, input: object, name: string, schema: object) {
    const result = await post("responses", {
      model,
      instructions: prompt,
      input: JSON.stringify(input),
      store: false,
      max_output_tokens: 2000,
      text: { format: { type: "json_schema", name, strict: true, schema } },
    });
    if (result.status !== "completed") return null;
    for (const message of result.output) {
      if (message.type !== "message") continue;
      for (const part of message.content) {
        if (part.type === "refusal") return null;
        if (part.type === "output_text") return JSON.parse(part.text);
      }
    }
    return null;
  }
  return {
    space,
    dimensions: 1536,
    async embed(input) {
      const { data } = await post("embeddings", { model: space, input, encoding_format: "float" });
      if (!Array.isArray(data) || data.length !== input.length) throw new Error("Missing embeddings");
      const sorted = data.sort((a, b) => a.index - b.index);
      if (sorted.some((item, i) => item.index !== i)) throw new Error("Invalid embedding order");
      return sorted.map((item) => item.embedding);
    },
    ...groundedAnswers(structured),
  };
}
