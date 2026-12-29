import { GenerationUnavailable, groundedAnswers, VerificationUnavailable } from "./answers.ts";
import type { Models } from "./types.ts";

const embedding = "gemini-embedding-2";
const dimensions = 1536;

function transport(apiKey: () => Promise<string>, request: typeof fetch) {
  return async function post(
    endpoint: string,
    body: object,
    operation: "embedding" | "generation" | "verification",
  ) {
    const token = (await apiKey()).trim();
    if (!token || /[^\x21-\x7e]/u.test(token)) throw new Error("Model connection unavailable");
    const Interrupted =
      operation === "verification"
        ? VerificationUnavailable
        : operation === "generation"
          ? GenerationUnavailable
          : null;
    const signal = AbortSignal.timeout(operation === "embedding" ? 60_000 : 10_000);
    try {
      const response = await request("https://generativelanguage.googleapis.com/v1beta/models/" + endpoint, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal,
        headers: { "x-goog-api-key": token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (Interrupted && response.status === 503)
        throw new Interrupted("Gemini " + operation + " unavailable (503)");
      if (!response.ok) throw new Error("Gemini request failed: " + response.status);
      return await response.json().catch(() => {
        signal.throwIfAborted();
        throw new Error("Invalid Gemini response");
      });
    } catch (error) {
      if (Interrupted && error instanceof DOMException && error.name === "TimeoutError")
        throw new Interrupted("Gemini " + operation + " timed out");
      throw error;
    }
  };
}

export function geminiEmbeddings(
  apiKey: () => Promise<string>,
  request: typeof fetch = fetch,
): Pick<Models, "space" | "dimensions" | "embed"> {
  const post = transport(apiKey, request);
  return {
    // Prefixes affect the embedding space. A change requires rebuilding the index.
    space: embedding + ":qa-v1",
    dimensions,
    async embed(texts, kind) {
      if (!texts.length) return [];
      const prefix = kind === "query" ? "task: question answering | query: " : "title: none | text: ";
      const { embeddings } = await post(
        embedding + ":batchEmbedContents",
        {
          requests: texts.map((text) => ({
            model: "models/" + embedding,
            content: { parts: [{ text: prefix + text }] },
            outputDimensionality: dimensions,
          })),
        },
        "embedding",
      );
      if (!Array.isArray(embeddings) || embeddings.length !== texts.length)
        throw new Error("Missing embeddings");
      // Company Brain validates every vector before storage or search.
      return embeddings.map((item) => item?.values);
    },
  };
}

export function gemini(apiKey: () => Promise<string>, model: string, request: typeof fetch = fetch): Models {
  if (!/^gemini-[a-z0-9._-]+$/i.test(model)) throw new Error("Invalid Gemini model");

  const post = transport(apiKey, request);
  return {
    ...geminiEmbeddings(apiKey, request),
    ...groundedAnswers(async (prompt, input, name, schema) => {
      const verifying = name === "check_evidence" || name === "check_relationships";
      const { candidates } = await post(
        model + ":generateContent",
        {
          systemInstruction: { parts: [{ text: prompt }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(input) }] }],
          generationConfig: {
            // Verification returns at most eight short enum values.
            maxOutputTokens: verifying
              ? 128
              : name === "extract_relationships" ||
                  name === "plan_evidence" ||
                  name === "plan_draft" ||
                  name === "interpret_assignment" ||
                  name === "verify_objective"
                ? 1536
                : 512,
            responseMimeType: "application/json",
            responseJsonSchema: schema,
          },
        },
        verifying ? "verification" : "generation",
      );
      const candidate = candidates?.[0];
      const parts = candidate?.content?.parts;
      if (candidate?.finishReason !== "STOP" || !Array.isArray(parts))
        throw new Error("Gemini did not complete the response");
      const text = parts
        .filter((part) => !part.thought && typeof part.text === "string")
        .map((part) => part.text)
        .join("");
      try {
        return JSON.parse(text);
      } catch {
        // Parser errors may include source text.
        throw new Error("Invalid Gemini response");
      }
    }),
  };
}
