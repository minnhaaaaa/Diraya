// Ranks are one-based. Each retrieval channel gets at most one vote per chunk.
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k = 60) {
  if (!Number.isFinite(k) || k < 0) throw new RangeError("Invalid RRF constant");
  const scores = new Map<string, number>();
  for (const list of lists) {
    let rank = 0;
    for (const key of new Set(list)) {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + ++rank));
    }
  }
  return Array.from(scores, ([id, score]) => ({ id, score })).sort(
    (a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

// Normalise only the keyword index. Preserve original spelling in evidence.
export function terms(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\u0640\u064B-\u065F\u0670]/gu, "")
      .replace(/[أإآٱ]/gu, "ا")
      .replace(/ى/gu, "ي")
      .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x660))
      .match(/[\p{L}\p{N}]+/gu)
      ?.filter((term) => term.length <= 100) ?? []
  );
}

export type Passage = { page: number; text: string };

// Paragraphs can cross lines, but a citation must never cross pages.
export function chunkPages(pages: readonly string[]): Passage[] {
  const chunks: Passage[] = [];
  for (const [i, raw] of pages.entries()) {
    const words = raw.replaceAll("\0", "").match(/\S{1,256}/gu) ?? [];
    for (let start = 0; start < words.length; ) {
      let end = start;
      let length = 0;
      while (end < words.length && length + words[end]!.length < 1200) {
        length += words[end++]!.length + 1;
      }
      chunks.push({ page: i + 1, text: words.slice(start, end).join(" ") });
      if (end === words.length) break;
      start = end - Math.min(24, Math.floor((end - start) / 5));
    }
  }
  return chunks;
}

export function validateVectors(vectors: number[][], size: number, count: number) {
  if (
    vectors.length !== count ||
    vectors.some(
      (v) =>
        !Array.isArray(v) ||
        v.length !== size ||
        v.some((n) => typeof n !== "number" || !Number.isFinite(Math.fround(n))) ||
        !v.some((n) => Math.fround(n) !== 0),
    )
  )
    throw new Error("Invalid embedding batch");
}
