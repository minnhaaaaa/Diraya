import { setTimeout as delay } from "node:timers/promises";
import { GenerationUnavailable, VerificationUnavailable } from "./answers.ts";
import {
  applyDelta,
  current,
  key,
  loadPassages,
  rank,
  savePassages,
  savedCandidates,
  embeddingSpace,
  sourceLock,
} from "./db.ts";
import type { AssignmentMemory, AssignmentRef } from "./assignments.ts";
import type { Candidate, Database, FileRow, Hit } from "./db.ts";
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
export { sourceManagement, sourceNames, selectedResources } from "./sources.ts";
export type * from "./sources.ts";
export { assignmentMemory } from "./assignments.ts";
export type * from "./assignments.ts";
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
  if (!scope.tenant || !scope.drive) throw new Error("Invalid Company Brain configuration");
  const space = embeddingSpace(models);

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

  async function setup(action: "connect" | "disconnect") {
    await guard(action);
    await db.transaction(async (tx) => {
      await sourceLock(tx, scope.tenant);
      const managed = await tx.query(
        "SELECT 1 FROM brain_source_changes WHERE tenant=$1 AND source='sharepoint' LIMIT 1",
        [scope.tenant],
      );
      if (managed.rows.length) throw new Error("Manage this library through source settings");
      if (action === "disconnect") {
        await tx.query("DELETE FROM brain_sources WHERE tenant=$1 AND drive=$2", [scope.tenant, scope.drive]);
        return;
      }
      await tx.query(
        "INSERT INTO brain_sources(tenant,drive,space) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [scope.tenant, scope.drive, space],
      );
      await current(tx, scope, space);
    });
  }

  const connect = () => setup("connect");
  const disconnect = () => setup("disconnect");

  async function syncPage() {
    await guard("sync");
    const source = await current(db, scope, space);
    if (!source) throw new Error("Source disconnected");
    let delta;
    try {
      delta = await library.changes(source.cursor_url);
    } catch (error) {
      if (!(error instanceof ExpiredCursor) || !source.cursor_url) {
        await db.query(
          "UPDATE brain_sources SET scan_state='failed' WHERE generation=$1 AND sync_revision=$2",
          [source.generation, source.sync_revision],
        );
        throw error;
      }
      await guard("sync");
      // Lost the change history. Withdraw this generation and scan again from scratch.
      await db.transaction(async (tx) => {
        await sourceLock(tx, scope.tenant, true);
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

  function bindRequest(input: Request, confirm?: () => Promise<void>) {
    if (!Array.isArray(input?.audience)) throw new Error("Invalid question context");
    const { actor, assignment, assignmentRevision, purpose } = input;
    const audience: readonly string[] = Object.freeze([...input.audience]);
    if (
      [actor, assignment, assignmentRevision, purpose, ...audience].some(
        (value) => typeof value !== "string" || !value.trim(),
      )
    )
      throw new Error("Invalid question context");

    // A host may reuse its participant list. Never silently shrink or expand an in-flight request.
    const request = Object.freeze({ actor, assignment, assignmentRevision, purpose, audience });
    function assertUnchanged() {
      if (
        input.actor !== actor ||
        input.assignment !== assignment ||
        input.assignmentRevision !== assignmentRevision ||
        input.purpose !== purpose ||
        !Array.isArray(input.audience) ||
        input.audience.length !== audience.length ||
        audience.some((reader, i) => input.audience[i] !== reader)
      )
        throw new Error("Access denied");
    }
    async function check(action: "read" | "generate") {
      assertUnchanged();
      await guard(action, request);
      if (confirm) await confirm();
      assertUnchanged();
    }
    return { readers: new Set([actor, ...audience]), check };
  }

  async function visible(files: Candidate[], { readers, check }: ReturnType<typeof bindRequest>) {
    const permitted = new Map<string, Link>();
    const unique = [...new Map(files.map((file) => [file.revision, file])).values()];
    for (let start = 0; start < unique.length; start += 5) {
      await check("read");
      await Promise.all(
        unique.slice(start, start + 5).map(async (file) => {
          let link: Link | null = null;
          for (const reader of readers) {
            const current = await library.inspect(file, reader);
            if (!current || (link && (link.title !== current.title || link.url !== current.url))) return;
            link = { title: current.title, url: current.url };
          }
          if (link) permitted.set(file.revision, link);
        }),
      );
    }
    return permitted;
  }

  async function recheckLinks(
    passages: Hit[],
    context: ReturnType<typeof bindRequest>,
    generation: string,
    ids: string[],
  ) {
    const links = await visible(passages, context);
    if (passages.some((p) => !links.has(p.revision))) return null;
    return (await loadPassages(db, generation, ids)).length === ids.length ? links : null;
  }

  async function answer(
    request: Request,
    question: string,
    saved?: {
      check: () => Promise<void>;
      evidence: string[];
    },
  ): Promise<Answer> {
    if (typeof question !== "string" || !question.trim() || question.length > 2000)
      throw new Error("Invalid question context");
    const context = bindRequest(request, saved?.check);
    const { check } = context;
    await check("read");
    const source = await current(db, scope, space);
    // A missing connection can be restored. Leave a queued question pending.
    if (!source && saved) throw new Error("Source disconnected");
    if (!source || !(await permittedText(question, "question"))) return withhold("unavailable");
    const originalQuestion = question;
    question = readableText(question);
    // Consent and membership checks can take time. A reconnect at the same drive
    // must not authorise a previous generation's evidence, even on a retry.
    const stillConnected = async (action: "read" | "generate") => {
      await check(action);
      return (await current(db, scope, space))?.generation === source.generation;
    };
    if (!(await stillConnected("generate"))) return withhold("evidence_changed");
    const vectors = await models.embed([question], "query");
    validateVectors(vectors, models.dimensions, 1);
    const lists = await rank(db, source.generation, question, vectors[0]!);
    const allowed = await visible(lists.flat(), context);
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
    const currentLinks = () => recheckLinks(passages, context, source.generation, ids);
    if (!(await currentLinks())) return withhold("evidence_changed");
    // Repeat only the interrupted stage. A delay can invalidate both the evidence
    // and the authority to send it, even if the first call was authorised.
    async function runModel<T>(operation: () => Promise<T>, retryOn: (new () => Error) | undefined) {
      if (!(await stillConnected("generate"))) return { blocked: "evidence_changed" } as const;
      try {
        return { value: await operation() };
      } catch (error) {
        if (!retryOn || !(error instanceof retryOn)) throw error;
      }
      await delay(1000);
      if (!(await currentLinks())) return { blocked: "evidence_changed" } as const;
      if (!(await permittedText(originalQuestion, "question"))) return { blocked: "unavailable" } as const;
      for (const p of passages) {
        if (!(await permittedText(p.passage, "page"))) return { blocked: "unavailable" } as const;
      }
      if (!(await stillConnected("generate"))) return { blocked: "evidence_changed" } as const;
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
    if (!(await currentLinks())) return withhold("evidence_changed");
    await check("read");
    const cited: Array<{ statement: string; quote: string; passage: Hit }> = [];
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
      cited.push({ statement: claim.statement, quote: claim.quote, passage: p });
    }
    const review = await runModel(
      () =>
        models.verify(
          question,
          cited.map(({ statement, quote }) => ({ statement, quote })),
        ),
      retryVerification === true ? VerificationUnavailable : undefined,
    );
    if (review.blocked) return withhold(review.blocked);
    const checks = review.value;
    // Dropping just a disputed qualifier can invert the meaning of an answer.
    if (!Array.isArray(checks) || checks.length !== cited.length || !checks.every((value) => value === true))
      return withhold("unsupported");
    const links = await currentLinks();
    if (!links || !(await stillConnected("read"))) return withhold("evidence_changed");
    if (saved) saved.evidence.push(...new Set(cited.map(({ passage }) => key(passage))));
    return {
      status: "answered",
      claims: cited.map(({ statement, quote, passage }) => ({
        statement,
        citation: {
          ...links.get(passage.revision)!,
          page: passage.page,
          version: passage.etag,
          quote,
          partial: passage.partial,
        },
      })),
    };
  }

  function ask(request: Request, question: string) {
    return answer(request, question);
  }

  async function askAssignment(memory: AssignmentMemory, ref: AssignmentRef) {
    const turn = await memory.begin(scope, ref);
    try {
      const evidence: string[] = [];
      const result = await answer(turn.request, turn.question, { check: turn.check, evidence });
      await turn.finish(evidence);
      return result;
    } catch (error) {
      await turn.release();
      throw error;
    }
  }

  // A saved reference grants no access. Rebuild the links from the live source.
  async function assignmentCitations(memory: AssignmentMemory, ref: AssignmentRef) {
    const { request, keys, check } = await memory.references(scope, ref);
    const context = bindRequest(request, check);
    await context.check("read");
    const source = await current(db, scope, space);
    if (!source || !keys.length) return [];
    const candidates = await savedCandidates(db, source.generation, keys);
    if (candidates.length !== keys.length) return [];
    const allowed = await visible(candidates, context);
    if (candidates.some((file) => !allowed.has(file.revision))) return [];
    const passages = await loadPassages(db, source.generation, keys);
    if (passages.length !== keys.length) return [];
    for (const p of passages) if (!(await permittedText(p.passage, "page"))) return [];
    const links = await recheckLinks(passages, context, source.generation, keys);
    if (!links) return [];
    await context.check("read");
    if ((await current(db, scope, space))?.generation !== source.generation) return [];
    return passages.map((p) => ({
      ...links.get(p.revision)!,
      page: p.page,
      version: p.etag,
      partial: p.partial,
    }));
  }

  return { connect, disconnect, syncPage, indexNext, ask, askAssignment, assignmentCitations };
}
