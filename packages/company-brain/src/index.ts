import { setTimeout as delay } from "node:timers/promises";
import { GenerationUnavailable, VerificationUnavailable } from "./answers.ts";
import { applyDelta, current, key, loadPassages, rank, savePassages } from "./db.ts";
import type { Candidate, Database, FileRow } from "./db.ts";
import {
  answerProblem,
  contextOrder,
  chunkPages,
  readableText,
  reciprocalRankFusion,
  validateVectors,
} from "./ranking.ts";
import { extractPages } from "./pdf.ts";
import { ExpiredCursor } from "./sharepoint.ts";
import type { Library, Link, Models, Policy, Request, Scope } from "./types.ts";

export { postgres } from "./db.ts";
export { runWorker } from "./worker.ts";
export { sharePoint } from "./sharepoint.ts";
export { gemini } from "./gemini.ts";
export { claudeAnswers } from "./claude.ts";
export { openAI } from "./openai.ts";
export type { Database } from "./db.ts";
export type * from "./types.ts";

export type Abstention =
  | "unavailable"
  | "no_permitted_evidence"
  | "evidence_changed"
  | "no_answer"
  | "invalid_claim"
  | "invalid_citation"
  | "wrong_language"
  | "question_echo"
  | "unsupported";

type Configuration = {
  // Server-only counters. Never disclose a reason, question or source to the caller.
  onAbstention?: (reason: Abstention) => void;
  // The host must approve the cost of an additional call per stage. Both default to off.
  retryGeneration?: boolean;
  retryVerification?: boolean;
  db: Database;
  library: Library;
  models: Models;
  authorize: Policy;
  // The host applies its content policy before indexing or sending text off-platform.
  allowText: (scope: Scope, text: string, kind: "question" | "page") => Promise<boolean>;
};

export type Answer =
  | { status: "insufficient_evidence" }
  | {
      status: "answered";
      claims: Array<{
        statement: string;
        citation: Link & { page: number; version: string; quote: string; partial: boolean };
      }>;
    };

const insufficient = { status: "insufficient_evidence" } as const;

// Construct server-side from one organisation's approved library and model configuration.
export function companyBrain({
  db,
  library,
  models,
  authorize,
  allowText,
  onAbstention,
  retryGeneration,
  retryVerification,
}: Configuration) {
  const scope = { tenant: library.tenant, drive: library.drive };
  if (
    !scope.tenant ||
    !scope.drive ||
    !models.space ||
    !Number.isInteger(models.dimensions) ||
    models.dimensions < 1 ||
    models.dimensions > 16000
  ) {
    throw new Error("Invalid Company Brain configuration");
  }
  const space = JSON.stringify([models.space, models.dimensions, "paragraph-v2"]);

  function withhold(reason: Abstention) {
    onAbstention?.(reason);
    return insufficient;
  }

  async function permittedText(text: string, kind: "question" | "page") {
    if ((await allowText(scope, text, kind)) !== true) return false;
    const readable = readableText(text);
    return readable === text || (await allowText(scope, readable, kind)) === true;
  }

  async function guard(action: Parameters<Policy>[1], request?: Request) {
    if ((await authorize(scope, action, request)) !== true) throw new Error("Access denied");
  }

  async function connect() {
    await guard("connect");
    await db.query("INSERT INTO brain_sources(tenant,drive,space) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [
      scope.tenant,
      scope.drive,
      space,
    ]);
    await current(db, scope, space);
  }

  async function disconnect() {
    await guard("disconnect");
    await db.query("DELETE FROM brain_sources WHERE tenant=$1 AND drive=$2", [scope.tenant, scope.drive]);
  }

  async function syncPage() {
    await guard("sync");
    const source = await current(db, scope, space);
    if (!source) throw new Error("Source disconnected");
    let delta;
    try {
      delta = await library.changes(source.cursor_url);
    } catch (error) {
      if (!(error instanceof ExpiredCursor) || !source.cursor_url) throw error;
      // Lost the change history. Withdraw this generation and scan again from scratch.
      await db.transaction(async (tx) => {
        const result = await tx.query(
          `DELETE FROM brain_sources
          WHERE generation=$1 AND sync_revision=$2 RETURNING generation`,
          [source.generation, source.sync_revision],
        );
        if (result.rows.length)
          await tx.query("INSERT INTO brain_sources(tenant,drive,space) VALUES($1,$2,$3)", [
            scope.tenant,
            scope.drive,
            space,
          ]);
      });
      return { more: true, reset: true };
    }
    await guard("sync");
    await applyDelta(db, source, delta);
    return { more: delta.more, reset: false };
  }

  async function pending(file: FileRow) {
    return (
      (await db.query("SELECT 1 FROM brain_files WHERE revision=$1 AND status='pending'", [file.revision]))
        .rows.length > 0
    );
  }

  async function indexNext() {
    await guard("index");
    const source = await current(db, scope, space);
    if (!source) throw new Error("Source disconnected");
    // Lease a revision without holding a database transaction across external calls.
    const { rows } = await db.query<FileRow>(
      `
      UPDATE brain_files SET attempts=attempts+1, retry_at=now()+interval '5 minutes'
      WHERE revision=(SELECT revision FROM brain_files
        WHERE generation=$1 AND status='pending' AND retry_at<=now() AND attempts<3
        ORDER BY retry_at,item LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING item,etag,revision`,
      [source.generation],
    );
    const file = rows[0];
    if (!file) return "idle" as const;
    const bytes = await library.download(file);
    if (!bytes) {
      await db.query("DELETE FROM brain_files WHERE revision=$1", [file.revision]);
      return "stale" as const;
    }
    const pages = await extractPages(bytes);
    for (let i = 0; i < pages.length; i++) {
      if (!(await permittedText(pages[i]!, "page"))) pages[i] = "";
    }
    const chunks = chunkPages(pages);
    const vectors: number[][] = [];
    for (let i = 0; i < chunks.length; i += 32) {
      await guard("index");
      if (!(await library.isCurrent(file)) || !(await pending(file))) return "stale" as const;
      const batch = chunks.slice(i, i + 32).map((chunk) => readableText(chunk.text));
      const result = await models.embed(batch, "passage");
      validateVectors(result, models.dimensions, batch.length);
      vectors.push(...result);
    }
    await guard("index");
    if (!(await library.isCurrent(file))) return "stale" as const;
    return savePassages(
      db,
      file.revision,
      chunks,
      vectors,
      pages.some((p) => !p.trim()),
    );
  }

  async function visible(files: Candidate[], request: Request) {
    const readers = new Set([request.actor, ...request.audience]);
    const permitted = new Map<string, Link>();
    const unique = [...new Map(files.map((file) => [file.revision, file])).values()];
    for (let start = 0; start < unique.length; start += 5) {
      await guard("read", request);
      await Promise.all(
        unique.slice(start, start + 5).map(async (file) => {
          let link: Link | null = null;
          for (const reader of readers) {
            link = await library.inspect(file, reader);
            if (!link) return;
          }
          if (link) permitted.set(file.revision, link);
        }),
      );
    }
    return permitted;
  }

  async function ask(request: Request, question: string): Promise<Answer> {
    if (
      !request.actor ||
      !request.assignment ||
      !request.purpose ||
      !request.audience.every(Boolean) ||
      !question.trim() ||
      question.length > 2000
    )
      throw new Error("Invalid question context");
    await guard("read", request);
    const source = await current(db, scope, space);
    if (!source || !(await permittedText(question, "question"))) return withhold("unavailable");
    const originalQuestion = question;
    question = readableText(question);
    await guard("generate", request);
    const vectors = await models.embed([question], "query");
    validateVectors(vectors, models.dimensions, 1);
    const lists = await rank(db, source.generation, question, vectors[0]!);
    const allowed = await visible(lists.flat(), request);
    const ranked = reciprocalRankFusion(
      lists.map((list) => list.filter((row) => allowed.has(row.revision)).map(key)),
    );
    if (!ranked.length) return withhold("no_permitted_evidence");

    const ids = ranked.slice(0, 6).map((r) => r.id);
    const passages = contextOrder(await loadPassages(db, source.generation, ids));
    if (passages.length !== ids.length) return withhold("evidence_changed");
    for (const p of passages) {
      if (!(await permittedText(p.passage, "page"))) return withhold("unavailable");
    }
    const stillVisible = async () => {
      const links = await visible(passages, request);
      if (passages.some((p) => !links.has(p.revision))) return false;
      return (await loadPassages(db, source.generation, ids)).length === ids.length;
    };
    if (!(await stillVisible())) return withhold("evidence_changed");
    // Repeat only the interrupted stage. A delay can invalidate both the evidence
    // and the authority to send it, even if the first call was authorised.
    async function runModel<T>(operation: () => Promise<T>, retryOn: (new () => Error) | undefined) {
      await guard("generate", request);
      try {
        return { value: await operation() };
      } catch (error) {
        if (!retryOn || !(error instanceof retryOn)) throw error;
      }
      await delay(1000);
      if (!(await stillVisible())) return { blocked: "evidence_changed" } as const;
      if (!(await permittedText(originalQuestion, "question"))) return { blocked: "unavailable" } as const;
      for (const p of passages) {
        if (!(await permittedText(p.passage, "page"))) return { blocked: "unavailable" } as const;
      }
      await guard("generate", request);
      return { value: await operation() };
    }

    const draft = await runModel(
      () =>
        models.generate(
          question,
          passages.map((p, i) => ({ id: i + 1, text: p.passage })),
        ),
      retryGeneration === true ? GenerationUnavailable : undefined,
    );
    if (draft.blocked) return withhold(draft.blocked);
    const claims = draft.value;
    if (!Array.isArray(claims) || claims.length > 8) return withhold("invalid_claim");
    if (!claims.length) return withhold("no_answer");

    // A membership or source change while the model is running invalidates the full response.
    if (!(await stillVisible())) return withhold("evidence_changed");
    await guard("read", request);
    const cited = [];
    for (const claim of claims) {
      if (
        !claim ||
        !Number.isInteger(claim.evidence) ||
        typeof claim.quote !== "string" ||
        !claim.quote.trim() ||
        typeof claim.statement !== "string" ||
        !claim.statement.trim()
      )
        return withhold("invalid_claim");
      const p = passages[claim.evidence - 1];
      if (!p || !p.passage.includes(claim.quote)) return withhold("invalid_citation");
      const problem = answerProblem(question, claim.statement, claim.quote);
      if (problem) return withhold(problem);
      cited.push({
        statement: claim.statement,
        citation: {
          ...allowed.get(p.revision)!,
          page: p.page,
          version: p.etag,
          quote: claim.quote,
          partial: p.partial,
        },
      });
    }
    const review = await runModel(
      () =>
        models.verify(
          question,
          claims.map(({ statement, quote }) => ({ statement, quote })),
        ),
      retryVerification === true ? VerificationUnavailable : undefined,
    );
    if (review.blocked) return withhold(review.blocked);
    const checks = review.value;
    // Dropping just a disputed qualifier can invert the meaning of an answer.
    if (!Array.isArray(checks) || checks.length !== cited.length || !checks.every((value) => value === true))
      return withhold("unsupported");
    if (!(await stillVisible())) return withhold("evidence_changed");
    await guard("read", request);
    return { status: "answered", claims: cited };
  }

  return { connect, disconnect, syncPage, indexNext, ask };
}
