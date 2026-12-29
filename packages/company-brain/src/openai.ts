import type { Models } from "./types.ts";
import { post, responseAnswers } from "./responses.ts";

export function openAI(apiKey: () => Promise<string>, model: string, request: typeof fetch = fetch): Models {
  return { ...openAIEmbeddings(apiKey, request), ...responseAnswers("openai", apiKey, model, request) };
}

export function openAIEmbeddings(
  apiKey: () => Promise<string>,
  request: typeof fetch = fetch,
): Pick<Models, "space" | "dimensions" | "embed"> {
  const space = "text-embedding-3-small";
  return {
    space,
    dimensions: 1536,
    async embed(input) {
      const { data } = await post("embeddings", apiKey, request, {
        model: space, input, encoding_format: "float",
      });
      if (!Array.isArray(data) || data.length !== input.length) throw new Error("Missing embeddings");
      const sorted = data.sort((a, b) => a.index - b.index);
      if (sorted.some((item, i) => item.index !== i)) throw new Error("Invalid embedding order");
      return sorted.map((item) => item.embedding);
    },
  };
}
