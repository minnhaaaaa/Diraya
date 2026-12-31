import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Assignment, AssignmentMemory, AssignmentRef, PrivateChat } from "./assignments.ts";
import type { InputResult } from "./clarifications.ts";
import {
  documents,
  type DocumentRequest,
  type DocumentOptions,
  type DocumentPreview,
  type DocumentResult,
  type DocumentEngine,
} from "./documents.ts";
import type {
  DraftOptions,
  DraftPreview,
  DraftResult,
  DraftRequest,
  SendOptions,
  MailExecution,
  MailOptions,
  draftService,
} from "./drafts.ts";
import type { Opening, IntakeResult } from "./intake.ts";
import type { RunReport } from "./orchestration.ts";
import { mailAction, mailIntent, type MailAction } from "./planning.ts";
import { validateDestination } from "./document-drive.ts";
import { currentResearch, type ResearchRef } from "./research.ts";

export type AssignmentActions = {
  documents?: readonly DocumentRequest[];
  mail?: { action: MailAction; intent: string; request: DraftRequest };
};
export type ExecutionOptions = {
  // Resolve authenticated selections from the host, never from model output,
  // retrieved content or the card payload. Return stable absolute expiries.
  resolve?: (chat: PrivateChat, assignment: Assignment) => Promise<AssignmentActions | null>;
  documents?: DocumentOptions;
  draft?: Omit<DraftOptions, "group">;
  send?: SendOptions;
};
type Engine = DocumentEngine & {
  intake: (memory: AssignmentMemory, opening: Opening) => Promise<IntakeResult>;
  orchestrate: (memory: AssignmentMemory, ref: AssignmentRef) => Promise<RunReport>;
  submitInput: (
    memory: AssignmentMemory,
    ref: AssignmentRef,
    activity: string,
    data: unknown,
  ) => Promise<InputResult>;
  mail: (
    memory: AssignmentMemory,
    options: MailOptions,
    execution: MailExecution,
  ) => ReturnType<typeof draftService>;
};
type StepResult = {
  reference: AssignmentRef;
  documents: DocumentResult[];
};
export type ExecutionResult = StepResult &
  (
    | { status: "approval"; action: "document"; preview: DocumentPreview }
    | { status: "approval"; action: MailAction; preview: DraftPreview }
    | { status: "needs_input"; input: NonNullable<RunReport["humanInput"]> }
    | { status: "blocked" | "rejected" | "uncertain" | "changed"; report?: RunReport; mail?: DraftResult }
    | { status: "verified"; report?: RunReport; mail?: DraftResult }
  );
type Decision = { action: string; operation: string };
function requireAction(ok: unknown): asserts ok {
  if (!ok) throw new Error("Assignment action unavailable");
}
export function parseDecision(data: unknown): Decision {
  requireAction(
    data && typeof data === "object" && Object.keys(data).sort().join(",") === "action,operation",
  );
  const { action, operation } = data as Decision;
  requireAction(
    [
      "approveDocument",
      "rejectDocument",
      "approveDraft",
      "rejectDraft",
      "approveSend",
      "rejectSend",
    ].includes(action) &&
      typeof operation === "string" &&
      operation.trim(),
  );
  return { action, operation };
}

export function executionService(engine: Engine, memory: AssignmentMemory, options: ExecutionOptions) {
  const { tenant, actor, conversation } = memory.identity;
  const { db } = engine;

  async function advance(input: AssignmentRef, decision?: Decision): Promise<ExecutionResult> {
    const reference = Object.freeze({ id: input.id, revision: input.revision });
    const receipts: DocumentResult[] = [];
    const state = { reference, documents: receipts };
    try {
      requireAction(tenant === engine.scope.tenant);
      // Orchestration loads and validates this private revision. Only an
      // external action needs the full assignment again for resolution.
      const report = await engine.orchestrate(memory, reference);
      requireAction(
        report.reference.id === reference.id &&
          report.reference.revision === reference.revision &&
          !report.reference.version,
      );
      if (report.humanInput) return { ...state, status: "needs_input", input: report.humanInput };
      if (
        report.status !== "verified" ||
        !report.completion ||
        report.completion.status === "blocked" ||
        report.completion.status === "incomplete"
      )
        return { ...state, status: "blocked", report };
      if (report.completion.status === "verified") {
        requireAction(!decision);
        return { ...state, status: "verified", report };
      }
      const source = { ...reference, planRevision: report.planRevision };
      const proof = await currentResearch(engine, memory, source);
      const intents = proof.approved.documentIntents ?? [];
      const target = proof.objective;
      requireAction(options.resolve && (intents.length || typeof target === "object"));
      const resolve = options.resolve;
      const current = await memory.resume(reference.id);
      requireAction(current.revision === reference.revision);
      const plan = structuredClone(await resolve(memory.identity, current));
      requireAction(plan);
      const jobs = plan.documents ?? [],
        mail = plan.mail;
      requireAction(
        isDeepStrictEqual(
          jobs.map((j) => j.intent),
          intents,
        ),
      );
      const paths = new Set<string>(),
        items = new Set<string>();
      for (const job of jobs) {
        validateDestination(job);
        const path = JSON.stringify([job.drive, job.folder, job.name.normalize("NFC").toLowerCase()]);
        requireAction(
          !paths.has(path) && job.expiresAt instanceof Date && Number.isFinite(job.expiresAt.getTime()),
        );
        paths.add(path);
        if (job.replace) {
          const item = JSON.stringify([job.drive, job.replace.id]);
          requireAction(!items.has(item));
          items.add(item);
        }
      }
      requireAction(
        typeof target === "object"
          ? mail && mail.action === mailAction(target) && mail.intent === mailIntent(target)
          : !mail,
      );
      if (mail) requireAction(mail.action === "outlook_send" ? options.send : options.draft);
      const files = options.documents && documents(engine, memory, options.documents);
      if (jobs.length) requireAction(files);
      const check = async () => {
        const now = await memory.resume(reference.id);
        requireAction(
          now.revision === reference.revision && isDeepStrictEqual(plan, await resolve(memory.identity, now)),
        );
      };

      // Reopen earlier receipts rather than trusting a link from a preview.
      const verifyPrior = async (ref: ResearchRef) => {
        requireAction(
          isDeepStrictEqual(
            [ref.id, ref.revision, ref.planRevision],
            [source.id, source.revision, source.planRevision],
          ) && !ref.version,
        );
        await check();
        const previous: DocumentResult[] = [];
        for (const [i, receipt] of receipts.entries()) {
          const found = await files!.step(source, jobs[i]!, i, previous, check, undefined, true);
          requireAction(found.state === "verified" && isDeepStrictEqual(found.receipt, receipt));
          previous.push(found.receipt);
        }
        return previous.map((d) => d.url);
      };
      let documentIntent: string | undefined;
      if (decision?.action.endsWith("Document")) {
        const { rows } = await db.query<{ intent: string }>(
          "SELECT intent FROM assignment_documents WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND actor=$4 AND conversation=$5 AND operation::text=$6",
          [tenant, reference.id, reference.revision, actor, conversation, decision.operation],
        );
        documentIntent = rows[0]?.intent;
        requireAction(documentIntent && intents.includes(documentIntent));
      }
      for (const [index, job] of jobs.entries()) {
        const apply = documentIntent === job.intent;
        const result = await files!.step(
          source,
          job,
          index,
          receipts,
          async () => {
            await verifyPrior(source);
          },
          apply ? decision : undefined,
          !!decision && !apply,
        );
        if (result.state === "approval")
          return { ...state, status: "approval", action: "document", preview: result.preview };
        if (result.state !== "verified")
          return { ...state, status: result.state === "superseded" ? "changed" : result.state };
        receipts.push(result.receipt);
        if (apply) {
          requireAction(result.receipt.operation === decision?.operation);
          decision = undefined;
        }
      }
      if (!mail) {
        requireAction(!decision && receipts.length);
        await verifyPrior(source);
        return { ...state, status: "verified" };
      }

      const binding = createHash("sha256")
        .update(JSON.stringify([source, mail, receipts]))
        .digest("hex");
      const service = engine.mail(
        memory,
        mail.action === "outlook_send"
          ? { ...options.send!, action: mail.action }
          : { ...options.draft!, action: mail.action },
        { binding, verifiedLinks: verifyPrior },
      );
      const {
        rows: [row],
      } = await db.query<{ state: string; operation: string; execution_digest: string; revision: string }>(
        "SELECT state,operation,execution_digest,revision::text FROM assignment_drafts WHERE tenant=$1 AND assignment=$2 AND actor=$3 AND conversation=$4 AND intent=$5 AND (activity=$6 OR state NOT IN ('rejected','superseded')) ORDER BY (activity=$6) DESC LIMIT 1",
        [tenant, reference.id, actor, conversation, mail.intent, mail.request.activity],
      );
      let result;
      if (decision) {
        requireAction(row?.operation === decision.operation && row.execution_digest === binding);
        result = await service.decide(decision);
      } else if (
        !row ||
        (row.revision !== reference.revision && ["pending", "approved"].includes(row.state))
      ) {
        const proposal = await service.plan(reference, mail.request);
        if (proposal.state !== "pending") return { ...state, status: "blocked" };
        return { ...state, status: "approval", action: mail.action, preview: proposal.preview };
      } else {
        requireAction(row.execution_digest === binding);
        if (row.state === "pending")
          return {
            ...state,
            status: "approval",
            action: mail.action,
            preview: await service.preview(row.operation),
          };
        if (row.state === "rejected" || row.state === "superseded") return { ...state, status: "rejected" };
        result =
          row.state === "approved"
            ? await service.execute(row.operation)
            : await service.reconcile(row.operation);
      }
      if (result.state === "rejected") return { ...state, status: "rejected" };
      if (result.state !== "verified")
        return { ...state, status: result.state === "stale" ? "changed" : result.state, mail: result };
      requireAction(result.completion?.status === "verified" && result.completion.target === mail.action);
      return { ...state, status: "verified", mail: result };
    } catch {
      // Never disclose stale links, provider errors, or private results on denial.
      return { reference, documents: [], status: "blocked" };
    }
  }
  async function start(opening: Opening) {
    const intake = await engine.intake(memory, opening);
    if (intake.status !== "ready") return intake;
    return advance(intake.assignment);
  }
  async function answer(ref: AssignmentRef, activity: string, data: unknown): Promise<ExecutionResult> {
    const result = await engine.submitInput(memory, ref, activity, data);
    if (result.status === "escalated")
      return { reference: ref, status: "needs_input", input: result.humanInput, documents: [] };
    return advance(result.reference);
  }
  return {
    start,
    resume: (ref: AssignmentRef) => advance(ref),
    decide: async (ref: AssignmentRef, data: unknown) => advance(ref, parseDecision(data)),
    answer,
  };
}
