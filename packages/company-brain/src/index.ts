import { privateBrief } from "./brief.ts";
import { rankRecentMail, type RecentRanker } from "./mail-search.ts";
import { semanticScores } from "./ranking.ts";
import { validatedPlan } from "./planning.ts";
import { directMessageClaim } from "./messages.ts";
import { attendanceClaim, scheduleClaim } from "./meetings.ts";
import { setTimeout as delay } from "node:timers/promises";
import { GenerationUnavailable, VerificationUnavailable } from "./answers.ts";
import {
  applyDelta,
  current,
  key,
  loadPassages,
  rank,
  recordMatches,
  savePassages,
  savedCandidates,
  embeddingSpace,
  sourceLock,
} from "./db.ts";
import {
  collaboration,
  type CollaborationOptions,
  type Reader,
  type AnswerReceipt,
  type EvidenceKeys,
} from "./collaboration.ts";
export type { CollaborationOptions, SharedChange, SharedRef, Roster } from "./collaboration.ts";
export { openProductionDatabase } from "./production-db.ts";
export type { Application } from "./application.ts";
export type { CreateHost, Deployment, Delivery, Handled, ProcessRole, Received } from "./runtime.ts";
export { productionMicrosoft365, readProductionProfile } from "./production.ts";
export type { ProductionProfile, ProductionHost, WorkerEvent } from "./production.ts";
export { microsoft365 } from "./microsoft365.ts";
export type {
  Microsoft365Options,
  TeamsIdentity,
  PrivateEvent,
  PrivateReply,
  LibraryEvent,
} from "./microsoft365.ts";
export { teamsRoster } from "./teams.ts";
export { answerLanguage } from "./ranking.ts";
export { citationUrl, collaborationCards, submitCollaboration } from "./cards.ts";
import { personalMessages, isMessageKey, type MicrosoftMessages, type MessageSource } from "./messages.ts";
import type { ConnectedMessages } from "./connected.ts";
export type { ConnectedMessages, ConnectedGrant } from "./connected.ts";
export type { MicrosoftMessages, MessageSource } from "./messages.ts";
export { outlookDraftConnector, outlookSendConnector } from "./microsoft.ts";
import type { AssignmentMemory, AssignmentRef } from "./assignments.ts";
import type { Candidate, Database, FileRow, Hit } from "./db.ts";
import {
  answerLanguage,
  answerProblem,
  contextOrder,
  chunkPages,
  readableText,
  reciprocalRankFusion,
  validateVectors,
} from "./ranking.ts";
import { extractPages } from "./pdf.ts";
import { indexGraph, findRelationships, type EntityLookup, type Relationship } from "./graph.ts";
import { ExpiredCursor } from "./sharepoint.ts";
import type { Library, Link, Models, Policy, Request } from "./types.ts";
import { permittedText as screen, sourceReader, type ContentPolicy, type ReadView } from "./reading.ts";
import { comparePlan, type AuthorityLookup } from "./conflicts.ts";
import { linkPeople, type Directory } from "./directory.ts";
import { executionLimits, orchestrator } from "./orchestration.ts";
import type { Opening } from "./intake.ts";
export type { DraftPlanner } from "./draft-planning.ts";
export type { Opening, Interpreter, Interpretation, IntakeResult } from "./intake.ts";
import { capabilityDiscovery } from "./capabilities.ts";
export type { CapabilityReport } from "./capabilities.ts";
import { backgroundService, type BackgroundOptions } from "./background.ts";
export type { BackgroundEvent, BackgroundOptions, BackgroundTarget } from "./background.ts";
import { executionService, type ExecutionOptions } from "./execution.ts";
export type { ExecutionOptions, ExecutionResult, AssignmentActions } from "./execution.ts";
export type { DocumentRequest, DocumentPreview, DocumentResult, DocumentOptions } from "./documents.ts";
export type { DocumentContent } from "./word.ts";
export { sharePointDocuments } from "./document-drive.ts";
export type {
  DocumentConnector,
  DocumentDestination,
  DocumentTarget,
  DocumentReceipt,
} from "./document-drive.ts";
import {
  draftService,
  type MailExecution,
  type DraftOptions,
  type SendOptions,
  type MailOptions,
} from "./drafts.ts";
export type * from "./drafts.ts";
export { replyAllRecipients } from "./mail.ts";
export type { MailSelection, MailFile, MailDetails, PreparedMail, MailReceipt } from "./mail.ts";
export type { UploadGuard } from "./upload.ts";
import type { OrchestrationPolicy } from "./planning.ts";
export type {
  MailAction,
  OrchestrationPolicy,
  Planner,
  Limits as OrchestrationLimits,
  Capability,
} from "./planning.ts";
export type { HumanInput, InputResult } from "./clarifications.ts";
export type { RunReport } from "./orchestration.ts";
export type { ObjectiveVerifier, ObjectiveReport } from "./completion.ts";
export type { Specialist, ActiveSpecialist } from "./specialists.ts";

export { entraDirectory } from "./directory.ts";
export type { Directory, DirectoryPerson } from "./directory.ts";
export type { Authority, AuthorityLookup, Comparison } from "./conflicts.ts";

export { postgres } from "./db.ts";
export { sourceManagement, sourceNames, selectedResources } from "./sources.ts";
export type * from "./sources.ts";
export { assignmentMemory } from "./assignments.ts";
export type * from "./assignments.ts";
export { outlookAlerts, type AlertHost } from "./inbox-alerts.ts";
export { twilioVoice, type Voice } from "./voice.ts";
export { runWorker, runBackgroundWorker } from "./worker.ts";
export { sharePoint } from "./sharepoint.ts";
export { gemini, geminiEmbeddings } from "./gemini.ts";
export { claudeAnswers } from "./claude.ts";
export { cloudflareModel, workersAI } from "./cloudflare.ts";
export { grokAnswers } from "./responses.ts";
export { openAI, openAIEmbeddings } from "./openai.ts";
export type { Database } from "./db.ts";
export type * from "./types.ts";
export type { EntityLookup, Relationship, GraphModel } from "./graph.ts";

export type Abstention =
  | "unavailable"
  | "no_permitted_evidence"
  | "evidence_changed"
  | "no_answer"
  | "invalid_claim"
  | "invalid_citation"
  | "wrong_language"
  | "question_echo"
  | "comparison_unavailable"
  | "unsupported";

type Configuration = {
  // Only set by a host with independent read-only policy and session checks.
  independentReads?: boolean;
  orchestration?: OrchestrationPolicy;
  microsoftMessages?: MicrosoftMessages;
  gmail?: ConnectedMessages;
  slack?: ConnectedMessages;
  github?: ConnectedMessages;
  // Server-only counters. Never disclose a reason, question or source to the caller.
  onAbstention?: (reason: Abstention) => void;
  // The host must approve the cost of an additional call per stage. Both default to off.
  retryGeneration?: boolean;
  retryVerification?: boolean;
  // Enable only after the organisation approves background extraction and its cost.
  knowledgeGraph?: boolean;
  db: Database;
  library: Library;
  // Explicitly linked libraries share a tenant and the same record code namespace.
  linkedLibraries?: readonly Library[];
  directory?: Directory;
  // Linking libraries also enables comparison. A single library can opt in.
  conflictResolution?: { authority?: AuthorityLookup };
  models: Models;
  authorize: Policy;
  // The host applies its content policy before indexing or sending text off-platform.
  allowText: ContentPolicy;
};

type Page = Link & { page: number; version: string; partial: boolean };
export type Citation = Page & {
  source?: MessageSource;
  meetingChat?: true;
  attachment?: boolean;
  sharedExcerpt?: true;
  via?: { recordId: string; source: Page };
};

function citation(hit: Hit, links: Map<string, Link>, origin?: Hit): Citation {
  const page = (p: Hit) => ({
    ...links.get(p.revision)!,
    page: p.page,
    version: p.etag,
    partial: p.partial,
  });
  if (!origin) return page(hit);
  const recordId = origin.recordIds.find((id) => hit.recordIds.includes(id));
  if (!recordId || hit.revision === origin.revision) throw new Error("Invalid evidence relationship");
  return { ...page(hit), via: { recordId, source: page(origin) } };
}

export type Answer =
  | { status: "insufficient_evidence" }
  | { status: "conflict"; message: string; citations: Array<Citation & { quote: string }> }
  | {
      status: "answered";
      resolution?: { reason: "authoritative_source"; preferred: Citation[] };
      claims: Array<{
        statement: string;
        citation: Citation & { quote: string };
      }>;
    };

const insufficient = { status: "insufficient_evidence" } as const;
const passageLimit = 6;
const relatedLimit = 2;

// Construct server-side from one organisation's approved library and model configuration.
export function companyBrain({
  independentReads = false,
  orchestration,
  microsoftMessages,
  gmail,
  slack,
  github,
  db,
  library,
  models,
  authorize,
  allowText,
  onAbstention,
  retryGeneration,
  retryVerification,
  knowledgeGraph,
  linkedLibraries = [],
  conflictResolution,
  directory,
}: Configuration) {
  const scope = { tenant: library.tenant, drive: library.drive };
  if (!scope.tenant || !scope.drive) throw new Error("Invalid Company Brain configuration");
  const space = embeddingSpace(models);
  const open = sourceReader(
    db,
    space,
    library,
    linkedLibraries,
    authorize,
    allowText,
    conflictResolution?.authority,
  );
  if (directory && directory.tenant !== scope.tenant) throw new Error("Invalid directory scope");
  const compare = linkedLibraries.length > 0 || conflictResolution !== undefined;
  const graph = knowledgeGraph === true ? models.graph : undefined;
  if (knowledgeGraph === true && !graph) throw new Error("Relationship model unavailable");

  const permittedText = (text: string, kind: "page" | "question") => screen(allowText, scope, text, kind);

  const messages =
    microsoftMessages || gmail || slack || github
      ? personalMessages(db, scope.tenant, microsoftMessages, (value) => permittedText(value, "page"), {
          gmail,
          slack,
          github,
        })
      : undefined;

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

  async function syncPage(seen = new Set<string>()) {
    await guard("sync");
    const source = await current(db, scope, space);
    if (!source) throw new Error("Source disconnected");
    let delta;
    try {
      if (source.cursor_url) seen.add(source.cursor_url);
      delta = await library.changes(source.cursor_url);
      if (delta.more && seen.has(delta.cursor)) throw new Error("Repeated delta page");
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
      seen.clear();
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

  async function indexNext(revision?: string) {
    await guard("index");
    const source = await current(db, scope, space);
    if (!source) throw new Error("Source disconnected");
    if ((models.pausedUntil?.() ?? 0) > Date.now()) return "idle" as const;
    // Lease a revision without holding a database transaction across external calls.
    const { rows } = await db.query<FileRow & { attempts: number }>(
      `
      UPDATE brain_files SET attempts=attempts+1, retry_at=now()+interval '5 minutes'
      WHERE revision=(SELECT revision FROM brain_files
        WHERE generation=$1 AND status='pending' AND retry_at<=now() AND attempts<3
          AND ($2::uuid IS NULL OR revision=$2)
        ORDER BY retry_at,item LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING item,etag,revision,attempts`,
      [source.generation, revision ?? null],
    );
    const file = rows[0];
    if (!file) {
      if (revision !== undefined) return "idle" as const;
      // Pausing extraction (e.g. a budget hold) must not exhaust pending work.
      if (!graph || (await authorize(scope, "extract")) !== true) return "idle" as const;
      return indexGraph(db, source.generation, graph, async (hit) => {
        await guard("index");
        await guard("extract");
        return (
          (await permittedText(hit.passage, "page")) &&
          (await library.isCurrent({ item: hit.item, etag: hit.etag }))
        );
      });
    }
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
      const result = await models.embed(batch, "passage").catch(async error => {
        const reset = models.pausedUntil?.();
        if (!reset || reset <= Date.now()) throw error;
        // A quota pause isn't a failed PDF. Release only this attempt's lease.
        await db.query(`UPDATE brain_files SET attempts=attempts-1, retry_at=$3
          WHERE revision=$1 AND attempts=$2 AND status='pending'`, [file.revision, file.attempts, new Date(reset)]);
        return null;
      });
      if (!result) return "idle" as const;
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

  // A mention can find a supporting page, never establish a claim. Follow
  // one hop from the best permitted passage and keep the six-passage budget.
  async function expand(view: ReadView, vector: number[], direct: Hit[]) {
    const origin = direct[0]!;
    const candidates = await recordMatches(db, view.generations, vector, origin);
    const allowed = await view.visible(candidates);
    const ids = candidates.filter((row) => allowed.has(row.revision)).map(key);
    const related: Hit[] = [];
    for (const match of ids.length ? await loadPassages(db, view.generations, ids) : []) {
      if ((await view.permitted(match)) && (await view.active(match))) related.push(match);
      if (related.length === relatedLimit) break;
    }
    const combined = [...direct];
    combined.splice(passageLimit - relatedLimit, 0, ...related);
    const hits = [...new Map(combined.map((p) => [key(p), p])).values()].slice(0, passageLimit);
    return { hits, origins: new Map(related.map((p) => [key(p), origin])) };
  }

  async function answer(request: Request, question: string, saved?: AnswerReceipt): Promise<Answer> {
    function withhold(reason: Abstention) {
      if (saved && reason === "evidence_changed") saved.evidenceChanged = true;
      onAbstention?.(reason);
      return insufficient;
    }
    if (typeof question !== "string" || !question.trim() || question.length > 2000)
      throw new Error("Invalid question context");
    if (saved?.focus && [...saved.focus.keys()].some(isMessageKey))
      return answerMessages(request, question, saved);
    const view = await open(request, question, saved?.check);
    if (!view && saved) throw new Error("Source disconnected");
    if (!view || !(await permittedText(question, "question"))) return withhold("unavailable");
    const originalQuestion = question;
    question = readableText(question);
    const { generations, check, connected: stillConnected, recheck } = view;
    const focus = saved?.focus;
    let ids: string[], recordIds: string[];
    let queryVector: number[] | undefined;
    if (focus) {
      ids = [...focus.keys()];
      const matches = await savedCandidates(db, generations, ids);
      const visible = await view.visible(matches);
      if (!ids.length || matches.length !== ids.length || matches.some((file) => !visible.has(file.revision)))
        return withhold("evidence_changed");
      recordIds = (await db.query<{ ids: string[] }>("SELECT brain_record_ids($1) AS ids", [question]))
        .rows[0]!.ids;
    } else {
      if (!(await stillConnected("generate"))) return withhold("evidence_changed");
      await saved?.checkAudience?.();
      await saved?.reserveModel?.();
      const vectors = await models.embed([question], "query");
      validateVectors(vectors, models.dimensions, 1);
      queryVector = vectors[0]!;
      const { lists, recordIds: requested } = await rank(db, generations, question, queryVector, !!graph);
      const allowed = await view.visible(lists.flat());
      const ranked = reciprocalRankFusion(
        lists.map((list) => list.filter((row) => allowed.has(row.revision)).map(key)),
        // On a tie preserve the incoming order (keyword match first).
        // Random revision UUIDs must never decide which reference we follow.
        60,
        "input",
      );
      if (!ranked.length) return withhold("no_permitted_evidence");

      recordIds = requested;
      ids = ranked.slice(0, passageLimit).map((r) => r.id);
    }
    const initial = await loadPassages(db, generations, ids);
    if (initial.length !== ids.length) return withhold("evidence_changed");
    const direct: Hit[] = [];
    for (const p of initial) {
      if (!(await view.permitted(p))) return withhold("unavailable");
      const active = await view.active(p);
      if (saved?.preferred.includes(key(p)) && !view.governs(p)) return withhold("evidence_changed");
      if (active) direct.push(p);
    }
    if (!direct.length) return withhold("no_permitted_evidence");
    if (recordIds.some((id) => !direct.some((p) => p.recordIds.includes(id)))) {
      if (saved?.focus) saved.needsEvidence = true;
      return withhold("no_permitted_evidence");
    }
    // An explicit ID in the question needs no document to act as a bridge.
    const { hits, origins } =
      !queryVector || recordIds.length || !direct[0]!.recordIds.length
        ? { hits: direct, origins: new Map<string, Hit>() }
        : await expand(view, queryVector, direct);
    const evidence = contextOrder(hits);
    let passages = evidence;
    let preferred: Hit[] = [];
    async function verifiedLinks(phase: "model" | "delivery") {
      // A reader can lose file access while Graph is resolving membership.
      // Check the roster first, then reopen files under each reader's grant.
      const direct = !compare && evidence.length === 1 && saved?.directPage;
      if (direct) await direct.checkAudience();
      else if (phase === "delivery") await saved?.beforeDisclosure?.();
      else if (request.audience.length > 1) await saved?.checkAudience?.();
      const links = await recheck(evidence);
      if (!links) return null;
      // For a single direct page this live check can also verify the exact
      // passage and metadata originally approved for sharing.
      if (direct) {
        const page = evidence[0]!;
        if (!(await permittedText(direct.objective, "question"))) return null;
        await direct.confirm(key(page), { ...citation(page, links), quote: page.passage }, phase);
      } else if (phase === "model" && request.audience.length === 1) await saved?.checkAudience?.();
      // A shared file may have been withdrawn during the roster lookup.
      // Reserve a specialist's allowance only once both checks have passed.
      if (phase === "model") await saved?.reserveModel?.();
      return links;
    }
    if (compare) {
      const plan = comparePlan(evidence, view.governs);
      let verdicts: unknown = [];
      if (plan.pairs.length) {
        if (!models.compare) return withhold("comparison_unavailable");
        await check("generate");
        if (!(await stillConnected("compare")) || !(await verifiedLinks("model")))
          return withhold("evidence_changed");
        verdicts = await models.compare(question, plan.sources, structuredClone(plan.pairs));
      }
      const resolution = plan.resolve(verdicts);
      if (!resolution) return withhold("comparison_unavailable");
      if (resolution.disputed.length) {
        const links = await verifiedLinks("delivery");
        if (!links) return withhold("evidence_changed");
        if (saved) {
          for (const hit of resolution.disputed) {
            const id = key(hit),
              origin = origins.get(id);
            saved.evidence.push(id);
            if (origin) saved.origins[id] = key(origin);
          }
        }
        return {
          status: "conflict",
          message:
            answerLanguage(question) === "Arabic"
              ? "تختلف المصادر. أيّها ينبغي اعتماده لهذه المهمة؟"
              : "The sources disagree. Which should apply to this assignment?",
          citations: resolution.disputed.map((p) => ({ ...citation(p, links), quote: p.passage })),
        };
      }
      preferred = resolution.preferred;
      passages = resolution.pages;
      if (!passages.length || recordIds.some((id) => !passages.some((p) => p.recordIds.includes(id))))
        return withhold("no_permitted_evidence");
      // A discarded page can no longer be used as a bridge to another record.
      for (const [id, origin] of origins) if (!passages.includes(origin)) origins.delete(id);
    }
    async function modelReady() {
      return await stillConnected("generate") && !!(await verifiedLinks("model"));
    }

    // Repeat only the interrupted stage. A delay can invalidate both the evidence
    // and the authority to send it, even if the first call was authorised.
    async function runModel<T>(operation: () => Promise<T>, retryOn: (new () => Error) | undefined) {
      if (!(await modelReady())) return { blocked: "evidence_changed" } as const;
      try {
        return { value: await operation() };
      } catch (error) {
        if (!retryOn || !(error instanceof retryOn)) throw error;
      }
      await delay(1000);
      if (!(await permittedText(originalQuestion, "question"))) return { blocked: "unavailable" } as const;
      if (!(await modelReady())) return { blocked: "evidence_changed" } as const;
      return { value: await operation() };
    }

    let missing = false;
    const draft = await runModel(
      () =>
        models.generate(
          question,
          passages.map((p, i) => ({ id: i + 1, text: p.passage })),
          () => {
            missing = true;
          },
        ),
      retryGeneration === true ? GenerationUnavailable : undefined,
    );
    if (draft.blocked) return withhold(draft.blocked);
    const claims = draft.value;
    if (!Array.isArray(claims) || claims.length > 8) return withhold("invalid_claim");
    if (!claims.length) {
      if (saved && missing) saved.needsEvidence = true;
      return withhold("no_answer");
    }

    // A membership or source change while the model is running invalidates the full response.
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
          ...(saved?.audit ? [saved.audit] : []),
        ),
      retryVerification === true ? VerificationUnavailable : undefined,
    );
    if (review.blocked) return withhold(review.blocked);
    const checks = review.value;
    // Dropping just a disputed qualifier can invert the meaning of an answer.
    if (!Array.isArray(checks) || checks.length !== cited.length || !checks.every((value) => value === true))
      return withhold("unsupported");
    if (!(await stillConnected("read"))) return withhold("evidence_changed");
    const links = await verifiedLinks("delivery");
    if (!links) return withhold("evidence_changed");
    if (saved) {
      for (const id of preferred.map(key)) if (!saved.preferred.includes(id)) saved.preferred.push(id);
      saved.evidence.push(...new Set(cited.map(({ passage }) => key(passage))));
      for (const id of saved.evidence) {
        const origin = origins.get(id);
        if (origin) saved.origins[id] = key(origin);
      }
    }
    return {
      status: "answered",
      ...(preferred.length
        ? {
            resolution: {
              reason: "authoritative_source" as const,
              preferred: preferred.map((p) => citation(p, links)),
            },
          }
        : {}),
      claims: cited.map(({ statement, quote, passage }) => ({
        statement,
        citation: {
          ...(focus?.get(key(passage)) ?? citation(passage, links, origins.get(key(passage)))),
          quote,
        },
      })),
    };
  }

  function ask(request: Request, question: string) {
    return answer(request, question);
  }

  async function relationships(request: Request, lookup: EntityLookup): Promise<Relationship[]> {
    const find = structuredClone(lookup);
    if (!find || typeof find !== "object") throw new Error("Invalid graph lookup");
    const value = "id" in find ? find.id : find.label;
    if (typeof value !== "string" || value.length > 160) return [];
    const view = await open(request, value);
    if (!graph || !view || !(await permittedText(value, "question"))) return [];
    const { rows, resolve } = await findRelationships(db, view.generations, find);
    const permitted = await view.visible(rows);
    const selected = rows.filter((row) => permitted.has(row.revision)).map(key);
    if (!selected.length) return [];
    const hits: Hit[] = [];
    for (const hit of await loadPassages(db, view.generations, selected)) {
      if ((await view.permitted(hit)) && (await view.active(hit))) hits.push(hit);
    }
    if (!hits.length) return [];
    const edges = await resolve(hits, () => view.recheck(hits));
    return directory ? linkPeople(db, directory, view, hits, edges) : edges;
  }

  async function askAssignment(memory: AssignmentMemory, ref: AssignmentRef) {
    const turn = await memory.begin(scope, ref);
    try {
      const evidence: string[] = [];
      const origins: Record<string, string> = {};
      const preferred: string[] = [];
      const result = await answer(turn.request, turn.question, {
        check: turn.check,
        evidence,
        origins,
        preferred,
      });
      if (result.status === "conflict") await turn.release();
      else await turn.finish(evidence, origins, preferred);
      return result;
    } catch (error) {
      await turn.release();
      throw error;
    }
  }

  // A saved reference grants no access. Rebuild the links from the live source.
  async function assignmentCitations(memory: AssignmentMemory, ref: AssignmentRef) {
    const { request, question, keys, origins, preferred, check } = await memory.references(scope, ref);
    const pages = await reopen(request, question, { evidence: keys, origins, preferred }, check);
    return pages.map(({ quote: _, ...citation }) => citation);
  }

  const reopen: Reader["reopen"] = async (request, question, proof, check) => {
    const privateKeys = proof.evidence.filter(isMessageKey);
    if (!privateKeys.length) return reopenDocuments(request, question, proof, check);
    if (!messages || !orchestration || !(await permittedText(question, "question"))) return [];
    async function allowed() {
      // Both checks are read-only. Neither may start a message read alone.
      await Promise.all([check(), guard("read", request)]);
    }
    const source = Object.freeze({ ...scope });
    if (!independentReads) await allowed();
    const [limits] = await Promise.all([orchestration(source, request), independentReads && allowed()]);
    const policy = executionLimits(limits, request);
    const items = await messages.reopen(request, privateKeys, allowed, policy.tools).catch(() => null);
    if (!items) return [];
    const evidence = proof.evidence.filter((k) => !isMessageKey(k));
    if (evidence.length) {
      const pages = await reopenDocuments(request, question, { ...proof, evidence }, check);
      if (pages.length !== evidence.length) return [];
      pages.forEach((page, i) => items.set(evidence[i]!, page));
    }
    await allowed();
    return proof.evidence.map((k) => items.get(k)!);
  };

  async function reopenDocuments(
    request: Request,
    question: string,
    { evidence: cited, origins, preferred }: EvidenceKeys,
    check: () => Promise<void>,
  ) {
    const keys = [...new Set([...cited, ...Object.values(origins), ...preferred])];
    const view = await open(request, question, check);
    if (!view || !keys.length) return [];
    const candidates = await savedCandidates(db, view.generations, keys);
    if (candidates.length !== keys.length) return [];
    const allowed = await view.visible(candidates);
    if (candidates.some((file) => !allowed.has(file.revision))) return [];
    const passages = await loadPassages(db, view.generations, keys);
    if (passages.length !== keys.length) return [];
    for (const hit of passages) {
      if (!(await view.active(hit)) || (preferred.includes(key(hit)) && !view.governs(hit))) return [];
    }
    const links = await view.recheck(passages);
    if (!links) return [];
    const byKey = new Map(passages.map((p) => [key(p), p]));
    return cited.map((id) => ({
      ...citation(byKey.get(id)!, links, origins[id] ? byKey.get(origins[id]) : undefined),
      quote: byKey.get(id)!.passage,
    }));
  }

  // Private mail and chats stay out of the document index. A review can
  // combine them with authorised pages, always reopening the original records.
  async function answerMessages(request: Request, question: string, saved: AnswerReceipt): Promise<Answer> {
    const focus = saved.focus!;
    const keys = [...focus.keys()];
    const proof = { evidence: keys, origins: {}, preferred: [] };
    async function currentPages() {
      // Only approved excerpts. Reopen each under the contributor's
      // grant through checkAudience, never under the questioner's grant.
      if (keys.length && keys.every(key => focus.get(key)?.sharedExcerpt)) {
        await saved.checkAudience!();
        await guard("read", request);
        await guard("generate", request);
        return [...focus.values()];
      }
      const pages = await reopen(request, question, proof, saved.check);
      if (pages.length !== keys.length || pages.some((p, i) => p.quote !== focus.get(keys[i]!)?.quote)) {
        saved.evidenceChanged = true;
        return;
      }
      return pages;
    }
    if (!(await permittedText(question, "question"))) return insufficient;
    const pages = await currentPages();
    if (!pages) return insufficient;
    // A complete chat message or a single calendar event can supply the
    // draft. Both must pass language, support, coverage and disclosure checks.
    const direct = saved.directSource && saved.audit && pages.length === 1
      ? (saved.directSource === "teamsMeetings" ? scheduleClaim(question, pages[0]!) ?? attendanceClaim(question, pages[0]!)
        : directMessageClaim(question, pages[0]!)) : undefined;
    const claims = direct ? [direct] : await generate();
    async function generate() {
      await saved.checkAudience!();
      await saved.reserveModel?.();
      return models.generate(
        readableText(question),
        pages!.map((p, i) => ({ id: i + 1, text: p.quote })),
        () => { saved.needsEvidence = true; },
      );
    }
    if (!Array.isArray(claims) || !claims.length || claims.length > 8) return insufficient;
    for (const claim of claims) {
      if (
        !claim ||
        !Number.isSafeInteger(claim.evidence) ||
        typeof claim.quote !== "string" ||
        !claim.quote.trim() ||
        typeof claim.statement !== "string" ||
        !claim.statement.trim() ||
        !pages[claim.evidence - 1]?.quote.includes(claim.quote) ||
        answerProblem(question, claim.statement, claim.quote) ||
        !(await permittedText(claim.statement, "question"))
      )
        return insufficient;
    }
    // Only a generated draft has crossed an inference boundary since
    // currentPages(). Always reopen after verification before disclosure.
    if (!direct && !(await currentPages())) return insufficient;
    await saved.checkAudience!();
    await saved.reserveModel?.();
    const checks = await models.verify(
      question,
      claims.map(({ statement, quote }) => ({ statement, quote })),
      ...(saved.audit ? [saved.audit] : []),
    );
    if (!Array.isArray(checks) || checks.length !== claims.length || !checks.every((x) => x === true))
      return insufficient;
    if (direct && saved.directSource !== "teams" &&
        (saved.audit?.supported?.question !== question || saved.audit.supported.quote !== direct.quote))
      return insufficient;
    // Only the sole direct lookup has no intervening work before collection.
    // Its collector checks this exact passage before committing any result.
    if (saved.directSource && pages.length === 1 && saved.audit?.supported?.question === question)
      saved.pendingConfirmation = pages[0]!;
    const confirmed = saved.pendingConfirmation ? pages : await currentPages();
    if (!confirmed) return insufficient;
    saved.evidence.push(...new Set(claims.map((c) => keys[c.evidence - 1]!)));
    return {
      status: "answered",
      claims: claims.map((c) => ({
        statement: c.statement,
        citation: { ...confirmed[c.evidence - 1]!, quote: c.quote },
      })),
    };
  }

  const sources = JSON.stringify([space, linkedLibraries.map((link) => link.drive), !!graph, compare]);
  const {
    execute,
    discover: inspectTurn,
    activeSpecialists: activeForTurn,
    input,
  } = orchestrator(
    db,
    scope,
    { answer, reopen },
    {
      plan: models.plan,
      verifyObjective: models.verifyObjective,
      requestHelp: !compare || models.compare ? models.requestHelp : undefined,
      compare,
    },
    orchestration,
    (text) => permittedText(text, "question"),
    guard,
    sources,
    capabilityDiscovery(db, open, models, !!graph && !!conflictResolution?.authority, messages),
  );
  const collaborate = (options: CollaborationOptions) => {
    // A new private review gets a new request identity, even on the same assignment.
    // Reuse the objective vector across envelope and body ranking only.
    const queries = new WeakMap<Request, Map<string, number[]>>();
    let embeddingCalls = 0;
    const semantic: NonNullable<Reader["semantic"]> = async (request, question, texts, check) => {
      if (!orchestration || !(await permittedText(question, "question"))) throw new Error("Invalid search");
      for (const text of texts) if (!(await permittedText(text, "page"))) throw new Error("Invalid excerpt");
      const cache = queries.get(request) ?? new Map<string, number[]>();
      queries.set(request, cache);
      return semanticScores(models, question, texts, async () => {
        await check();
        await guard("read", request);
        await guard("generate", request);
      }, async () => {
        const policy = executionLimits(await orchestration(Object.freeze({ ...scope }), request), request);
        if (++embeddingCalls > policy.maxModelCalls) throw new Error("Search allowance exhausted");
      }, cache);
    };
    return collaboration(
      db,
      scope.tenant,
      {
        answer,
        reopen,
        semantic,
        mailbox: async (request, source, query, check, recent, before) => {
          if (!messages || !orchestration || !(await permittedText(query, "question")))
            throw new Error("Mailbox unavailable");
          const allowed = async () => {
            await check();
            await guard("read", request);
            const policy = executionLimits(
              await orchestration(Object.freeze({ ...scope }), request),
              request,
            );
            if (!policy.tools.includes(source)) throw new Error("Mailbox unavailable");
          };
          const stamp = await messages.available(source, request, allowed);
          if (!stamp) throw new Error("Mailbox unavailable");
          const shortlist: RecentRanker | undefined = recent ? rows =>
            rankRecentMail(rows, text => permittedText(text, "page"), texts => semantic(request, query, texts, async () => {
              if (await messages.available(source, request, allowed) !== stamp) throw new Error("Mailbox unavailable");
            })) : undefined;
          const pages = await messages.search(source, request, allowed, recent ? "" : query, stamp, false,
            undefined, false, "", shortlist, before);
          if ((await messages.available(source, request, allowed)) !== stamp)
            throw new Error("Mailbox unavailable");
          return pages;
        },
        orchestrate: execute,
        discover: inspectTurn,
        activeSpecialists: activeForTurn,
        input,
      },
      options,
    );
  };
  const background = (options: BackgroundOptions) =>
    backgroundService(
      {
        db,
        scope,
        sources,
        drives: [scope.drive, ...linkedLibraries.map((l) => l.drive)],
        orchestration,
        collaborate,
        execute,
        reopen,
        open,
      },
      options,
    );
  const mail = (memory: AssignmentMemory, options: MailOptions, execution?: MailExecution) =>
    draftService(
      {
        db,
        scope,
        sources,
        orchestration,
        reopen,
        collaborate,
        orchestrate,
        execution,
        planDraft: models.planDraft,
        mailSources: { messages, libraries: [library, ...linkedLibraries], authorize },
        generate: (request) => guard("generate", request),
        permit: (text, kind = "question") => permittedText(text, kind),
      },
      memory,
      options,
    );
  async function discover(memory: AssignmentMemory, ref: AssignmentRef) {
    return inspectTurn(await memory.orchestration(scope, ref));
  }
  async function pendingInput(memory: AssignmentMemory, ref: AssignmentRef) {
    return input.pending(await memory.orchestration(scope, ref));
  }
  async function submitInput(memory: AssignmentMemory, ref: AssignmentRef, activity: string, data: unknown) {
    return input.submit(await memory.orchestration(scope, ref), activity, data);
  }
  async function activeSpecialists(memory: AssignmentMemory, ref: AssignmentRef) {
    return activeForTurn(await memory.orchestration(scope, ref));
  }
  // Called only for a verified personal opening. Replies and card submissions
  // carry references and must continue through their existing handlers.
  async function intake(memory: AssignmentMemory, opening: Opening) {
    if (!orchestration || !models.interpret) throw new Error("Assignment intake unavailable");
    const source = Object.freeze({ ...scope });
    return memory.intake(source, opening, {
      interpret: models.interpret,
      allow: (text) => permittedText(text, "question"),
      approve: async (request, phase) => {
        // Reserving the intake allowance sends nothing to a model. An independent
        // host checks generation immediately before interpretation and again
        // before accepting the output, alongside its read-only policy checks.
        if (independentReads) {
          const [limits] = await Promise.all([
            orchestration(source, request),
            guard("read", request),
            phase === "use" && guard("generate", request),
          ]);
          return executionLimits(limits, request, true);
        }
        const approved = executionLimits(await orchestration(source, request), request, true);
        await guard("read", request);
        await guard("generate", request);
        return approved;
      },
    });
  }
  async function orchestrate(memory: AssignmentMemory, ref: AssignmentRef, interactive = false) {
    const id = ref.id;
    const load = async (current: AssignmentRef) => ({
      ...(await memory.orchestration(scope, current)),
      interactive,
    });
    return execute(await load(ref), async () => load(await memory.resume(id)));
  }
  return {
    connect,
    disconnect,
    syncPage,
    indexNext,
    ask,
    async brief(request: Request, question: string, link: string, selected: readonly ("outlook" | "teams")[], current?: () => Promise<void>) {
      if (!github || !messages || !orchestration) throw new Error("Private briefing unavailable");
      const channels = Object.freeze([...selected]);
      const owner = Object.freeze({ ...request, audience: Object.freeze([...request.audience]) });
      const check = async () => {
        await current?.();
        await guard("read",owner);
        await guard("generate",owner);
        const limits = executionLimits(await orchestration(scope,owner),owner);
        if (limits.maxSteps < channels.length + 1 || limits.maxModelCalls < 1 + 2 * (channels.length + 1) ||
            !limits.tools.includes("github") || !channels.every(c=>limits.tools.includes(c))) throw new Error("Private briefing unavailable");
        return limits.parallelism;
      };
      return privateBrief(scope.tenant,owner,question,link,channels,github,messages,models,check,permittedText);
    },
    async askMessages(request: Request, source: MessageSource, question: string): Promise<Answer> {
      if (!messages || !orchestration || !question.trim() || question.length > 2000 ||
          !(await permittedText(question, "question"))) return insufficient;
      const check = async () => {
        await guard("read", request);
        const policy = executionLimits(await orchestration(scope, request), request);
        if (!policy.tools.includes(source)) throw new Error("Unavailable source");
      };
      const stamp = await messages.available(source, request, check);
      if (!stamp) throw new Error("Missing grant");
      if (!models.plan) throw new Error("Planner unavailable");
      await guard("generate", request);
      const [step] = validatedPlan(await models.plan({ objective: question, constraints: [] }, [source], 1), 1);
      if (step?.tool !== source || !step.query || !(await permittedText(step.query, "question")))
        return insufficient;
      const focus = await messages.search(source, request, check, step.query, stamp, false,
        undefined, false, source === "github" ? question : "");
      if (!focus.size) return insufficient;
      const checkAudience = async () => {
        await guard("generate", request);
        if (await messages.available(source, request, check) !== stamp) throw new Error("Grant changed");
      };
      return answerMessages(request, question, {
        focus, check, checkAudience, evidence: [], origins: {}, preferred: [],
      });
    },
    askAssignment,
    assignmentCitations,
    relationships,
    collaborate,
    background,
    execution: (memory: AssignmentMemory, options: ExecutionOptions = {}) =>
      executionService(
        {
          db,
          scope,
          sources,
          orchestration,
          reopen,
          collaborate,
          models,
          intake,
          orchestrate: (memory, ref) => orchestrate(memory, ref, true),
          submitInput,
          mail,
          generate: (request) => guard("generate", request),
          permit: (text, kind = "question") => permittedText(text, kind),
        },
        memory,
        options,
      ),
    drafts: (memory: AssignmentMemory, options: DraftOptions) =>
      mail(memory, { ...options, action: "outlook_draft" }),
    outbox: (memory: AssignmentMemory, options: SendOptions) =>
      mail(memory, { ...options, action: "outlook_send" }),
    discover,
    activeSpecialists,
    pendingInput,
    submitInput,
    intake,
    orchestrate,
  };
}
