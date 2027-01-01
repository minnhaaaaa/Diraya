// Ranks are one-based. Each retrieval channel gets at most one vote per chunk.
export function reciprocalRankFusion(
  lists: readonly (readonly string[])[],
  k = 60,
  ties: "id" | "input" = "id",
) {
  if (!Number.isFinite(k) || k < 0) throw new RangeError("Invalid RRF constant");
  const scores = new Map<string, number>();
  for (const list of lists) {
    let rank = 0;
    for (const key of new Set(list)) {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + ++rank));
    }
  }
  return Array.from(scores, ([id, score]) => ({ id, score })).sort(
    (a, b) => b.score - a.score || (ties === "input" ? 0 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

// Keep the RRF shortlist intact. Present each page’s best hit before repeat hits.
export function contextOrder<T extends { revision: string; page: number }>(hits: readonly T[]) {
  const seen = new Set<string>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const hit of hits) {
    const key = hit.revision + ":" + hit.page;
    if (seen.has(key)) rest.push(hit);
    else {
      seen.add(key);
      first.push(hit);
    }
  }
  return [...first, ...rest];
}

// Poppler may emit Arabic presentation forms and explicit bidi controls.
// Fold presentation glyphs only, keeping numbers, punctuation and other scripts intact.
export function readableText(text: string) {
  return text
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\uFB50-\uFDFF\uFE70-\uFEFC]+/gu, (part) => part.normalize("NFKC"));
}

// Normalise only the keyword index. Preserve original spelling in evidence.
export function terms(text: string) {
  return (
    readableText(text)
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

// Keep exact Arabic matches and add a search form without the definite article.
export function keywords(text: string) {
  return terms(text).flatMap((word) => {
    const bare = word.replace(/^[وفبكل]?ال(?=\p{Script=Arabic}{3})/u, "");
    return bare === word ? [word] : [word, bare];
  });
}

export type Passage = { page: number; text: string };

// Preserve paragraph boundaries, keeping short headings and lists with their context.
// Fall back to overlapping windows for long, unbroken blocks.
export function chunkPages(pages: readonly string[]): Passage[] {
  const chunks: Passage[] = [];
  for (const [i, raw] of pages.entries()) {
    const emit = (text: string) => chunks.push({ page: i + 1, text });
    let pending = "";
    const paragraphs = raw
      .replaceAll("\0", "")
      .split(/\n[ \t\r]*\n/u)
      .map((block) => block.replace(/\s+/gu, " ").trim())
      .filter(Boolean);
    for (const [j, text] of paragraphs.entries()) {
      const heading =
        (paragraphs[j - 1]?.length ?? 0) >= 160 &&
        text.length < 100 &&
        !/[.?!؟]$/u.test(text) &&
        (paragraphs[j + 1]?.length ?? 0) >= 160;
      if (
        pending &&
        (pending.length + text.length >= 900 || (pending.length >= 300 && (heading || text.length >= 160)))
      ) {
        emit(pending);
        pending = "";
      }
      pending = pending ? pending + " " + text : text;
      while (pending.length > 900) {
        const edge = pending.slice(0, 900);
        const sentence = Math.max(...[". ", "? ", "؟ ", "! "].map((mark) => edge.lastIndexOf(mark)));
        const end = sentence > 450 ? sentence + 1 : edge.lastIndexOf(" ");
        // Avoid splitting a supplementary Unicode character in an unbroken token.
        const cut = end > 450 ? end : /[\uD800-\uDBFF]$/.test(edge) ? 899 : 900;
        emit(pending.slice(0, cut));
        const overlap = pending.lastIndexOf(" ", cut - 95);
        pending = pending.slice(overlap > cut - 180 ? overlap + 1 : cut).trimStart();
      }
    }
    if (pending) emit(pending);
  }
  return chunks;
}

// The provider may use different encoders for queries and passages. Compare
// only validated vectors from the same configured model, never across tenants.
export async function semanticScores(models: Pick<import("./types.ts").Models, "embed" | "dimensions">,
  question: string, texts: string[], check: () => Promise<void>, reserve: () => Promise<void>,
  queries?: Map<string, number[]>) {
  if (!texts.length) return [];
  await check();
  let query = queries?.get(question);
  if (!query) {
    await reserve();
    const vectors = await models.embed([question], "query");
    validateVectors(vectors, models.dimensions, 1);
    query = vectors[0]!;
    queries?.set(question, query);
  }
  const norm = (v: number[]) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  const length = norm(query);
  const scores: number[] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const batch = texts.slice(i, i + 32);
    await check();
    await reserve();
    const vectors = await models.embed(batch, "passage");
    validateVectors(vectors, models.dimensions, batch.length);
    for (const vector of vectors)
      scores.push(vector.reduce((sum, x, j) => sum + x * query[j]!, 0) / (length * norm(vector)));
  }
  await check();
  return scores;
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

function script(text: string) {
  const words = terms(text).filter((word) => /\p{L}/u.test(word));
  const arabic = words.filter((word) => /\p{Script=Arabic}/u.test(word)).length;
  const latin = words.filter((word) => /\p{Script=Latin}/u.test(word)).length;
  if (arabic && arabic >= latin) return "Arabic";
  if (latin) return "English";
}

// Titles and quoted source passages can be much longer than the surrounding
// sentence. Preserve the original text for retrieval, generation and auditing.
function prose(text: string) {
  const visible = readableText(text);
  const outside = visible.replace(/"[^"]*"|“[^”]*”|«[^»]*»/gu, " ");
  return /\p{L}/u.test(outside) ? outside : visible;
}

function questionLanguage(question: string) {
  // The Arabic question mark can disambiguate an unquoted title at
  // the start. Otherwise prefer the opening script over a longer title.
  const text = prose(question).replace(/^\s*(?:@[\p{L}\p{M}\p{N}_.-]+[,،:]?|[\p{L}\p{M}]+[,،:])\s+/u, "");
  if (/\p{Script=Arabic}/u.test(text) && /؟\s*$/u.test(text)) return "Arabic";
  return script(text.match(/\p{L}+/u)?.[0] ?? "");
}

export function answerLanguage(question: string) {
  return questionLanguage(question) ?? "English";
}

function universal(text: string) {
  return terms(text).some((term) =>
    /^(?:each|every|everyone|everybody|all|[وفبلك]?(?:كل|جميع|كافة|الجميع))$/u.test(term),
  );
}

export function needsTranslation(question: string, statement: string, quote?: string) {
  const expected = questionLanguage(question);
  if (!expected || !/\p{L}/u.test(statement)) return false;
  const text = prose(statement);
  if (script(text) === expected) return false;
  if (!quote) return true;

  // A copied list of names can outweigh a short translated sentence. Ignore
  // only intact spans present in the evidence when checking the prose language.
  const names = expected === "Arabic"
    ? /\p{Lu}[\p{Script=Latin}\p{M}'’-]*(?: +\p{Lu}[\p{Script=Latin}\p{M}'’-]*)*/gu
    : /\p{Script=Arabic}[\p{Script=Arabic}\p{M}]*(?: +[\p{Script=Arabic}\p{M}]+)*/gu;
  const originals = new Set(readableText(quote).match(names));
  const remaining = text.replace(names, name => originals.has(name) ? " " : name);
  return script(remaining) !== expected;
}

export function answerProblem(question: string, statement: string, quote: string) {
  if (needsTranslation(question, statement, quote)) return "wrong_language";
  // Catch corrupted translations while allowing standalone product names, acronyms and identifiers.
  if (questionLanguage(question) === "Arabic") {
    for (const token of statement.match(/[\p{L}\p{M}]+/gu) ?? []) {
      const mixed = /\p{Script=Arabic}/u.test(token) && /\p{Script=Latin}/u.test(token);
      const foreign = /[^\p{Script=Arabic}\p{Script=Latin}\p{M}]/u.test(token);
      if ((mixed || foreign) && !question.includes(token) && !quote.includes(token)) return "wrong_language";
    }
  }
  if (/[?؟]\s*$/u.test(statement) || terms(question).join(" ") === terms(statement).join(" "))
    return "question_echo";

  // A generic singular can silently narrow a rule. Restrict this check to direct
  // questions about people and one sentence so an unrelated rule cannot veto an answer.
  const who =
    /\bwho(?:m|se)?\b/iu.test(question) ||
    readableText(question)
      .split(/[،,:؟]/u)
      .some((part) => terms(part)[0] === "من");
  if (who && !/[.!?؟]\s+\S/u.test(quote) && universal(quote) && !universal(statement)) return "unsupported";
}
