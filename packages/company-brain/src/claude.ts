import { groundedAnswers } from "./answers.ts";

// The host supplies a separately approved embedding service. No credentials,
// passages or questions are forwarded to an embedding provider by this adapter.
export function claudeAnswers(apiKey: () => Promise<string>, model: string, request: typeof fetch = fetch) {
  if (!/^claude-[a-z0-9.-]+$/i.test(model)) throw new Error("Invalid Claude model");
  return groundedAnswers(
    async (prompt, input, name, schema) => {
      const token = (await apiKey()).trim();
      if (!token || /[^\x21-\x7e]/u.test(token)) throw new Error("Model connection unavailable");
      const response = await request("https://api.anthropic.com/v1/messages", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "x-api-key": token,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          system: prompt,
          // Haiku 5.5 defaults to adaptive thinking. Reserve the short output budget for the JSON.
          thinking: model === "claude-haiku-5-5" ? { type: "disabled" } : undefined,
          max_tokens:
            name === "extract_relationships" ||
            name === "plan_evidence" ||
            name === "plan_draft" ||
            name === "interpret_assignment" ||
            name === "verify_objective"
              ? 1536
              : name === "check_evidence"
                ? 128
                : 512,
          messages: [{ role: "user", content: JSON.stringify(input) }],
          output_config: { format: { type: "json_schema", schema } },
        }),
      });
      if (!response.ok) throw new Error("Claude request failed: " + response.status);
      try {
        const result = await response.json();
        const blocks = result.content;
        if (
          result.stop_reason !== "end_turn" ||
          !Array.isArray(blocks) ||
          blocks.length !== 1 ||
          blocks[0]?.type !== "text" ||
          typeof blocks[0].text !== "string"
        )
          return null;
        return JSON.parse(blocks[0].text);
      } catch {
        throw new Error("Invalid Claude response");
      }
    },
    // Claude supports minItems of 0 or 1. Check the exact verdict count on the server.
    { fixedLengthArrays: false },
  );
}
