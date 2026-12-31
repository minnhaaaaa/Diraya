import {
  inputService,
  present,
  question,
  route,
  type HumanInput,
  type InputRecord,
} from "./clarifications.ts";
import { isMessage } from "./messages.ts";
import { GraphForbidden } from "./microsoft.ts";
import { Budget, claim, runIdentity, stopped, type Change, type Checkpoint, type Turn } from "./runs.ts";
import { helpOptions, linkHelp, lookup as specialistLookup, addsEvidence, type RequestHelp } from "./coordination.ts";
import {
  objectiveInput,
  objectiveReport,
  validatedReceipt,
  type ObjectiveReport,
  type ObjectiveVerifier,
} from "./completion.ts";
import type { capabilityDiscovery, Discover } from "./capabilities.ts";
import { activeWorkers, assign, needsSpecialists, research, type ActiveSpecialists } from "./specialists.ts";
import type { Passage, Reader } from "./collaboration.ts";
import type { Database } from "./db.ts";
import type { Answer } from "./index.ts";
import {
  isCapability,
  mailAction,
  mailIntent,
  validatedPlan,
  needsChoice,
  requestedSource,
  type Limits,
  type Revision,
  type OrchestrationPolicy,
  type Planner,
  type Step,
} from "./planning.ts";
import { needsTranslation, readableText } from "./ranking.ts";
import type { Request, Scope } from "./types.ts";

type Claims = Extract<Answer, { status: "answered" }>["claims"];
type Result = Omit<Checkpoint, "proof" | "running"> & { citations: Passage[]; claims?: Claims };
export type RunReport = {
  mode: "direct" | "delegated";
  status: "verified" | "partial" | "blocked";
  completion?: ObjectiveReport;
  humanInput?: HumanInput;
  lookupFailure?: { source: "attendance" | "calendar" | "chat" | "mail"; reason: "denied" | "empty" | "unavailable" | "unverified" };
  calls: number;
  reference: { id: string; revision: string; version?: string };
  planRevision: number;
  change?: Change["reason"];
  limit?: "budget" | "replans" | "capabilities";
  steps: Result[];
};
export type Orchestrate = (turn: Turn, reload: () => Promise<Turn>) => Promise<RunReport>;
class EvidenceChanged extends Error {}

export async function verifiedPages(
  reader: Pick<Reader, "reopen">,
  turn: Turn,
  step: Checkpoint,
  check: () => Promise<void>,
) {
  const { request } = turn;
  if (!step.proof) throw new EvidenceChanged();
  const pages = await reader.reopen(request, step.question, step.proof, check);
  if (!pages.length || pages.length !== step.proof.evidence.length) throw new EvidenceChanged();
  for (const page of pages) {
    for (const text of [
      page.title,
      page.url,
      page.quote,
      page.via?.source.title,
      page.via?.source.url,
      page.via?.recordId,
    ]) {
      if (text !== undefined && (await turn.allowed(text)) !== true) throw new EvidenceChanged();
    }
  }
  return pages;
}

// Preserve the original model call shape when a run has no external target.
function destinationArguments(
  target: Limits["objectiveVerification"],
  documents?: number,
): [action?: ReturnType<typeof mailAction>, documents?: number] {
  const action = typeof target === "object" ? mailAction(target) : undefined;
  if (documents) return [action, documents];
  return action ? [action] : [];
}

export function limits(value: Limits | null) {
  const raw = value?.objectiveVerification;
  const target = raw && typeof raw === "object" ? { ...raw } : raw;
  const intents = value?.documentIntents;
  if (
    intents !== undefined &&
    (!Array.isArray(intents) ||
      !intents.length ||
      intents.length > (value?.maxSteps ?? 0) ||
      new Set(intents).size !== intents.length ||
      intents.some((v) => typeof v !== "string" || !v.trim() || v.includes("\0")) ||
      !target ||
      target === "research" ||
      (typeof target === "object" && intents.includes(mailIntent(target))))
  )
    throw new Error(stopped);
  if (
    target !== undefined &&
    target !== "research" &&
    target !== "destination" &&
    (!target ||
      typeof target !== "object" ||
      !["outlookDraftIntent", "outlookSendIntent"].includes(Object.keys(target).join(",")) ||
      typeof mailIntent(target) !== "string" ||
      !mailIntent(target).trim() ||
      mailIntent(target).includes("\0"))
  )
    throw new Error(stopped);
  if (
    !value ||
    typeof value.revision !== "string" ||
    !value.revision.trim() ||
    !Array.isArray(value.tools) ||
    value.tools.some((t) => !isCapability(t)) ||
    new Set(value.tools).size !== value.tools.length ||
    (value.allowIntake !== undefined && typeof value.allowIntake !== "boolean") ||
    (value.allowSpecialistHelp !== undefined && typeof value.allowSpecialistHelp !== "boolean") ||
    (value.maxCallsPerSpecialist !== undefined &&
      (!Number.isSafeInteger(value.maxCallsPerSpecialist) || value.maxCallsPerSpecialist < 1)) ||
    (value.maxReplans !== undefined && (!Number.isSafeInteger(value.maxReplans) || value.maxReplans < 0)) ||
    ![value.parallelism, value.maxSteps, value.maxModelCalls].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    throw new Error(stopped);
  return {
    revision: value.revision,
    humanInput: route(value.humanInput),
    tools: [...value.tools].sort(),
    parallelism: value.parallelism,
    maxSteps: value.maxSteps,
    maxModelCalls: value.maxModelCalls,
    maxReplans: value.maxReplans,
    maxCallsPerSpecialist: value.maxCallsPerSpecialist,
    allowSpecialistHelp: value.allowSpecialistHelp,
    allowIntake: value.allowIntake,
    objectiveVerification: target,
    ...(intents ? { documentIntents: [...intents] } : {}),
  };
}

export function executionLimits(value: Limits | null, request: Request, interpreted = false) {
  const approved = limits(value);
  if (interpreted && !approved.allowIntake) throw new Error(stopped);
  const routing = approved.humanInput;
  if (
    routing &&
    (!approved.maxReplans ||
      !request.audience.includes(routing.responder) ||
      (routing.escalateTo && !request.audience.includes(routing.escalateTo)))
  )
    throw new Error(stopped);
  return approved;
}

// Remap dependencies by identity, not by position. Even an unchanged review
// must be repeated when any of its inputs was replaced.
async function reconcile(
  previous: Checkpoint[],
  proposed: Step[],
  reopen: (step: Checkpoint) => Promise<Passage[]>,
  deferred?: Set<Checkpoint>,
) {
  const retained = new Map<number, number>();
  const next: Checkpoint[] = [];
  for (const step of proposed) {
    const parents = step.dependencies.map((n) => retained.get(n));
    const index = previous.findIndex(
      (old) =>
        old.tool === step.tool &&
        old.question === step.question &&
        old.query === step.query &&
        old.dependencies.length === parents.length &&
        old.dependencies.every((n) => parents.includes(n)),
    );
    const match = previous[index];
    if (match?.status === "verified") {
      try {
        await reopen(match);
        retained.set(next.length + 1, index + 1);
        next.push({ ...match, ...step, reused: true });
        continue;
      } catch (error) {
        if (!(error instanceof EvidenceChanged)) throw error;
      }
    }
    // A source event is not consent to retry an unrelated failed operation.
    if (deferred && match && ["interrupted", "conflict", "insufficient_evidence"].includes(match.status)) {
      const waiting = { ...match, ...step };
      deferred.add(waiting);
      next.push(waiting);
      continue;
    }
    // Reordering the same interrupted task cannot refresh its budget.
    const resume =
      match && ["interrupted", "budget", "pending"].includes(match.status) ? match.specialist : undefined;
    next.push({ ...step, status: "pending", ...(resume ? { specialist: resume } : {}) });
  }
  return next;
}

function changedEvidence(steps: Checkpoint[]): Revision {
  const affected = new Set<number>();
  return {
    reason: "evidence",
    steps: steps.map(({ tool, question, query, dependencies, status }, i) => {
      if (status === "evidence_changed" || dependencies.some((n) => affected.has(n))) affected.add(i + 1);
      return { tool, question, ...(query ? { query } : {}), dependencies, affected: affected.has(i + 1) };
    }),
  };
}

export function orchestrator(
  db: Database,
  scope: Scope,
  reader: Reader,
  {
    plan,
    requestHelp,
    compare,
    verifyObjective,
  }: { plan?: Planner; requestHelp?: RequestHelp; compare: boolean; verifyObjective?: ObjectiveVerifier },
  policy: OrchestrationPolicy | undefined,
  allow: (text: string) => Promise<boolean>,
  authorize: (action: "read" | "generate", request: Request) => Promise<void>,
  sources: string,
  resolve: ReturnType<typeof capabilityDiscovery>,
) {
  async function prepare(turn: Turn, execution = false) {
    if (!policy) throw new Error(stopped);
    await turn.checkAudience();
    const { request, brief } = turn;
    const source = Object.freeze({ ...scope });
    const currentPolicy = async () =>
      executionLimits(await policy(source, request), request, !!brief.interpretation);
    const approved = await currentPolicy();
    async function screened(text: string) {
      for (const part of new Set([text, readableText(text)]))
        if (!part.trim() || !(await allow(part)) || (await turn.allowed(part)) !== true)
          throw new Error(stopped);
    }
    const privateResearch = !turn.background && !turn.group && turn.groupVersion === "0" &&
      request.audience.length === 1 && request.audience[0] === request.actor &&
      approved.objectiveVerification === "research" && !approved.documentIntents?.length;
    async function checkReadPolicy() {
      const [, live] = await Promise.all([authorize("read", request), currentPolicy()]);
      if (JSON.stringify(live) !== JSON.stringify(approved)) throw new Error(stopped);
    }
    async function guard(checkRun?: (also?: () => Promise<void>) => Promise<void>) {
      // The read-only host checks policy and access independently. The current
      // private run verifies the same audience, revision and withdrawal plus
      // the live lease, so use that stronger check once at the end.
      if (privateResearch && turn.privateAccess?.parallelMemoryChecks) {
        if (checkRun) return checkRun(checkReadPolicy);
        await checkReadPolicy();
        return turn.checkAudience();
      }
      await turn.checkAudience();
      await authorize("read", request);
      if (JSON.stringify(await currentPolicy()) !== JSON.stringify(approved)) throw new Error(stopped);
      await checkRun?.();
    }
    await guard();
    for (const field of [brief.objective, ...brief.constraints, brief.completionCheck])
      if (field !== undefined) await screened(field);
    const lookup = privateResearch ? requestedSource(brief) : undefined;
    const available = await resolve(turn, approved, execution ? lookup?.source : undefined);
    await guard();
    async function checkProcedure(keys: readonly string[]) {
      const current = await available.procedures();
      if (!keys.length || keys.length !== current.size || keys.some((id) => !current.has(id)))
        throw new EvidenceChanged();
    }
    async function reopenStep(step: Checkpoint, check: () => Promise<void>) {
      if (step.tool === "procedure") await checkProcedure(step.proof?.preferred ?? []);
      return verifiedPages(reader, turn, step, check);
    }
    return { source, approved, available, screened, guard, reopenStep, checkProcedure, privateResearch, lookup };
  }

  const discover: Discover = async (turn) => {
    const { available, guard } = await prepare(turn);
    if (available.tools.some(isMessage)) await authorize("generate", turn.request);
    const report = await available.report();
    await guard();
    return report;
  };

  const activeSpecialists: ActiveSpecialists = async (turn) => {
    const { source, approved, available, screened, guard } = await prepare(turn);
    const identity = runIdentity(source, turn, approved, sources);
    const workers = await activeWorkers(db, identity);
    const visible = workers.filter((w) => available.tools.includes(w.tool));
    for (const worker of visible) await screened(worker.objective);
    if (visible.length) await available.checkSource();
    await guard();
    if (!visible.length) return [];
    // Identity and content checks may outlive the job. Do not show a
    // completed task or substitute an unscreened replacement during a poll.
    const screenedJobs = new Map(visible.map((w) => [w.id, w]));
    return (await activeWorkers(db, identity)).filter((w) => {
      const prior = screenedJobs.get(w.id);
      return prior?.planRevision === w.planRevision && prior.startedAt === w.startedAt;
    });
  };

  async function attempt(turn: Turn, hops: number): Promise<RunReport | undefined> {
    const { request, brief } = turn;
    const { source, approved, available, screened, guard, reopenStep, checkProcedure, privateResearch, lookup } = await prepare(turn, true);
    const { parallelism, maxSteps } = approved;
    // An unavailable source cannot fall back to another account or library.
    let tools = lookup ? available.tools.filter(tool => tool === lookup.source && !lookup.unsupported) : available.tools;
    const run = await claim(db, source, turn, approved, sources, hops > 0);
    const { steps, plan_changes: history } = run.saved;
    const maxReplans = approved.maxReplans ?? 0;
    const reference = {
      id: request.assignment,
      revision: request.assignmentRevision,
      ...(turn.groupVersion === "0" ? {} : { version: turn.groupVersion }),
    };
    function limit() {
      if (run.saved.calls >= approved.maxModelCalls) return "budget" as const;
      if (history.length >= maxReplans) return "replans" as const;
    }
    const answers = new Map<Checkpoint, Claims>();
    let confirming: { step: Checkpoint; original: Passage } | undefined;
    // Only this attempt may explain a failed read. Never persist the refusal
    // or infer a reason from the employee's wording or a previous attempt.
    let lookupFailure: RunReport["lookupFailure"];
    let audited: { step: Checkpoint; question: string; quote: string } | undefined;
    const deferred = new Set<Checkpoint>();
    const check = run.check;
    async function prepareModel() {
      await guard();
      await turn.background?.beforeModel();
      // For a private question over one library, recheck the source revision
      // under read access. The live generation grant below covers that same
      // library. Linked libraries must each retain their own generation check.
      const privateSearch = !compare && privateResearch &&
        brief.interpretation?.intent === "question" && available.tools.includes("search") &&
        available.tools.every(tool => tool === "search" || tool === "review" || isMessage(tool));
      await available.checkSource(privateSearch ? "read" : "generate");
      await authorize("generate", request);
      await check();
    }
    async function beforeModel() {
      await prepareModel();
      await run.spend();
    }
    const reopen = (step: Checkpoint) => reopenStep(step, check);
    // Workers receive only live source passages. Never feed an earlier model
    // reply into a later model as evidence.
    async function inputs(step: Step) {
      const focus = new Map<string, Passage>();
      const verified = new Map<number, Passage[]>();
      async function visit(n: number) {
        const prior = steps[n - 1]!;
        if (prior.status !== "verified" || !prior.proof) throw new EvidenceChanged();
        if (!verified.has(n)) {
          for (const parent of prior.dependencies) await visit(parent);
          verified.set(n, await reopen(prior));
        }
        return prior.proof;
      }
      for (const n of step.dependencies) {
        const proof = await visit(n);
        verified.get(n)!.forEach((page, i) => focus.set(proof.evidence[i]!, page));
      }
      return focus;
    }
    // Reopen the original cited pages only. The coordinator can answer a
    // cross-language question again within the existing allowance. No prose
    // is persisted, and a worker poll or approval cannot trigger this path.
    async function localize(step: Checkpoint, pages: Passage[]) {
      if (
        !turn.interactive ||
        turn.background ||
        turn.group ||
        step.tool !== "search" ||
        approved.objectiveVerification !== "research" ||
        brief.interpretation?.intent === "action" ||
        run.saved.calls + 2 > approved.maxModelCalls ||
        !pages.some((p) => needsTranslation(step.question, p.quote))
      )
        return;
      const proof = step.proof!;
      try {
        const result = await reader.answer(request, step.question, {
          evidence: [],
          origins: {},
          preferred: [...proof.preferred],
          focus: new Map(proof.evidence.map((id, i) => [id, pages[i]!])),
          check,
          checkAudience: async () => {
            await inputs(step);
            await reopen(step);
            await beforeModel();
          },
        });
        if (result.status === "answered") {
          for (const claim of result.claims) await screened(claim.statement);
          answers.set(step, result.claims);
        }
      } catch {
        // A failed translation may fall back to a labelled excerpt only
        // after the ordinary final evidence and permission checks.
        await guard(check);
      }
    }
    async function execute(i: number, delegate: boolean) {
      const step = steps[i]!;
      if (deferred.has(step)) return;
      if (maxReplans && step.status === "evidence_changed" && limit()) return;
      delete step.needsEvidence;
      if (step.tool === "clarify") step.status = "needs_input";
      else if (step.tool === "unavailable" || !tools.includes(step.tool)) step.status = "unavailable";
      else if (step.dependencies.some((n) => steps[n - 1]!.status !== "verified")) step.status = "waiting";
      else
        try {
          await guard(check);
          await screened(step.question);
          if (step.query) await screened(step.query);
          if (step.help === "requested" && step.status === "insufficient_evidence") {
            await inputs(step);
            return;
          }
          if (step.status === "verified") {
            await inputs(step);
            await localize(step, await reopen(step));
            return;
          }
          if (isMessage(step.tool) && run.saved.calls >= approved.maxModelCalls)
            throw new Budget("Plan budget exhausted");
          const direct = privateResearch && lookup?.semantic && lookup.source === step.tool &&
            brief.interpretation?.intent === "question" && !brief.interpretation.explicitCompletion &&
            !brief.constraints.length && !brief.completionCheck && !history.length &&
            steps.length === 1 && !step.specialist && step.question === brief.objective;
          const lookupSource = !direct ? undefined : step.tool === "teams" ? "chat" :
            step.tool === "outlook" || step.tool === "gmail" ? "mail" :
            step.tool !== "teamsMeetings" ? undefined :
            brief.interpretation?.lookup?.details === "attendance" ? "attendance" : "calendar";
          const focus = isMessage(step.tool)
            ? await available.searchMessages(step.tool, step.query!).catch(error => {
                if (lookupSource)
                  lookupFailure = { source: lookupSource, reason: error instanceof GraphForbidden ? "denied" : "unavailable" };
                throw error;
              })
            : step.tool === "review"
              ? await inputs(step)
              : step.tool === "procedure"
                ? await available.procedures()
                : undefined;
          if (isMessage(step.tool) && !focus?.size) {
            step.status = "insufficient_evidence";
            if (lookupSource) lookupFailure = { source: lookupSource, reason: "empty" };
            else if (approved.humanInput) step.needsEvidence = true;
            await run.save(i);
            return;
          }
          if (focus && !focus.size) throw new EvidenceChanged();
          if ((step.help === "added" || step.help === "reused") && !addsEvidence(steps, step)) {
            step.status = "insufficient_evidence";
            await run.save(i);
            return;
          }
          if (delegate || step.specialist) assign(step, approved, approved.maxModelCalls - run.saved.calls);
          step.status = "pending";
          step.startedAt = new Date().toISOString();
          delete step.endedAt;
          if (step.specialist) {
            step.running = run.saved.attempt;
            await run.save(i);
          }
          const { result, receipt } = await research(
            step,
            focus,
            (objective, receipt) => {
              // Only the unchanged, sole employee question can be audited at
              // the same time as its claim. No plans, actions or replay data.
              if (verifyObjective && approved.objectiveVerification === "research" &&
                  !turn.group && !turn.background && !approved.documentIntents?.length &&
                  !history.length && steps.length === 1 && !step.specialist &&
                  (step.tool === "search" || isMessage(step.tool)) &&
                  brief.interpretation?.intent === "question" && !brief.interpretation.explicitCompletion &&
                  !brief.constraints.length && !brief.completionCheck && objective === brief.objective)
                receipt.audit = { verifier: verifyObjective };
              if (privateResearch && receipt.audit && plan?.directQuestion && lookup?.semantic && lookup.query &&
                  step.tool === lookup.source && step.query === lookup.query && !step.dependencies.length &&
                  (step.tool === "teams" || step.tool === "teamsChannels" || step.tool === "outlook" || step.tool === "gmail" ||
                    (step.tool === "teamsMeetings" && brief.interpretation?.lookup?.details)))
                receipt.directSource = step.tool;
              return reader.answer(request, objective, receipt);
            },
            check,
            async () => {
              if (step.dependencies.length) await inputs(step);
              if (step.tool === "procedure") await checkProcedure([...focus!.keys()]);
              await screened(step.question);
              await prepareModel();
            },
            () => run.spend(step.specialist ? i : undefined),
          );
          await guard(check);
          const dispute = result.status === "conflict" && approved.humanInput;
          if (result.status === "answered" || dispute) {
            if (!receipt.evidence.length) throw new EvidenceChanged();
            if (result.status === "answered")
              for (const claim of result.claims) await screened(claim.statement);
            const { evidence, origins, preferred } = receipt;
            for (const n of step.dependencies) {
              const prior = steps[n - 1]!.proof!;
              for (const key of evidence) if (prior.origins[key]) origins[key] = prior.origins[key];
            }
            step.proof = { evidence, origins, preferred };
            // The sole audited private lookup needs one live post-model read.
            // Keep the checkpoint pending until the collector completes it.
            if (receipt.pendingConfirmation && result.status === "answered") {
              if (!receipt.directSource || !receipt.audit?.supported || steps.length !== 1 || step.dependencies.length)
                throw new EvidenceChanged();
              confirming = { step, original: receipt.pendingConfirmation };
              answers.set(step, result.claims);
              audited = { step, ...receipt.audit.supported };
              return;
            }
            const directMessage = isMessage(step.tool) && steps.length === 1 &&
              !turn.group && !turn.background && !step.specialist;
            if ((step.tool !== "search" && !directMessage) || result.status !== "answered" || step.dependencies.length)
              await reopen(step);
            if (result.status === "answered") {
              step.status = "verified";
              answers.set(step, result.claims);
              if (receipt.audit?.supported) audited = { step, ...receipt.audit.supported };
            } else step.status = "conflict";
          } else {
            step.status = receipt.evidenceChanged ? "evidence_changed" : result.status;
            if (step.status === "insufficient_evidence") {
              if (lookupSource) lookupFailure = { source: lookupSource, reason: "unverified" };
              else if (approved.humanInput && receipt.needsEvidence) step.needsEvidence = true;
            }
            if (
              step.status === "insufficient_evidence" &&
              receipt.needsEvidence &&
              step.tool === "review" &&
              step.specialist &&
              !step.help &&
              approved.allowSpecialistHelp &&
              requestHelp
            )
              step.help = "requested";
          }
        } catch (error) {
          // Authority loss stops the run. Transient provider failures stop only
          // one branch and consume their reservation even on a lost response.
          await guard(check);
          if (error instanceof EvidenceChanged) step.status = "evidence_changed";
          else if (error instanceof Budget) step.status = "budget";
          else step.status = "interrupted";
        }
      if (
        step.tool === "procedure" &&
        step.status === "evidence_changed" &&
        !(await available.procedures()).size
      )
        step.status = "unavailable";
      if (step.status !== "verified" && step.status !== "conflict") {
        delete step.proof;
        delete step.reused;
      }
      delete step.running;
      if (step.startedAt && !step.endedAt) step.endedAt = new Date().toISOString();
      await run.save(i);
    }
    async function propose(change?: Revision) {
      if (change?.reason === "evidence") {
        for (const step of change.steps) {
          await screened(step.question);
          if (step.query) await screened(step.query);
        }
      }
      if (!plan) throw new Error(stopped);
      if (tools.includes("procedure") && !(await available.procedures()).size) {
        tools = tools.some((t) => t === "search" || isMessage(t))
          ? tools.filter((name) => name !== "procedure")
          : [];
      }
      if (!tools.length) return;
      // Evidence revisions must retain every earlier requirement. Do not
      // ask the model to propose a tool that has just lost its authority.
      if (
        change?.reason === "evidence" &&
        change.steps.some((s) => isCapability(s.tool) && !tools.includes(s.tool))
      )
        return;
      const canAsk =
        !!approved.humanInput &&
        (history.length + Number(!!change) < maxReplans ||
          (change?.reason === "evidence" && change.steps.some((s) => s.tool === "clarify")));
      if (needsChoice(brief.interpretation) && !canAsk) return;
      // Preserve custom planners, revisions, actions and multi-source workflows.
      // Normal retrieval, model guards, evidence and objective checks still run.
      if (!change && privateResearch && (plan.directQuestion || lookup?.semantic)) {
        // Reuse the model's source selection only for a single uncomplicated
        // question. A qualifier, instruction or correction still needs a plan.
        const simple = brief.interpretation?.intent === "question" && !brief.constraints.length && !brief.completionCheck &&
          !brief.interpretation?.constraintRoles.length && tools.length === 1;
        const direct: Step | undefined = simple && lookup?.semantic && lookup.source === "search"
          ? { tool: "search", question: brief.objective, dependencies: [] }
          : simple && lookup?.query && isMessage(lookup.source) && (lookup.semantic || available.singleChat)
          ? { tool: lookup.source, query: lookup.query, question: brief.objective, dependencies: [] }
          : plan.directQuestion?.(structuredClone(brief), [...tools]);
        if (direct) {
          if (direct.query) await screened(direct.query);
          await guard(check);
          return validatedPlan([direct], maxSteps);
        }
      }
      await beforeModel();
      const raw = await plan(
        structuredClone(brief),
        [...tools],
        maxSteps,
        structuredClone(change),
        canAsk,
        ...destinationArguments(
          !turn.background && !turn.group ? approved.objectiveVerification : undefined,
          !turn.background && !turn.group ? approved.documentIntents?.length : undefined,
        ),
      ).catch(() => {
        throw new Error("Planning unavailable");
      });
      await guard(check);
      const proposed = validatedPlan(raw, maxSteps, change, canAsk);
      if (needsChoice(brief.interpretation) && (proposed.length !== 1 || proposed[0]?.tool !== "clarify"))
        throw new Error("Invalid orchestration plan");
      for (const step of proposed) {
        await screened(step.question);
        if (isMessage(step.tool)) {
          if (!tools.includes(step.tool)) throw new Error("Invalid orchestration plan");
          await screened(step.query!);
        }
      }
      return proposed;
    }

    async function install(proposed: Step[], previous: Checkpoint[], reason?: Revision["reason"]) {
      deferred.clear();
      const next = await reconcile(previous, proposed, reopen, reason === "evidence" ? deferred : undefined);
      await guard(check);
      if (reason)
        history.push({
          reason,
          at: new Date().toISOString(),
          calls: run.saved.calls,
          retained: next.filter((s) => s.reused).length,
          steps: next.length,
        });
      answers.clear();
      steps.splice(0, steps.length, ...next);
      await run.save();
    }

    // Only the coordinator may extend a plan. Wait until every sibling has
    // checkpointed before changing the indices used for call reservations.
    async function coordinate(requests: Checkpoint[], remaining: Set<Checkpoint>) {
      if (!requests.length) return;
      await guard(check);
      // Persist the one-shot decision before contacting the provider. Losing
      // a reply cannot cause repeated requests on a later lease.
      for (const step of requests) step.help = "declined";
      await run.save();
      let changed = false;
      for (const step of requests) {
        if (
          !requestHelp ||
          !approved.allowSpecialistHelp ||
          step.tool !== "review" ||
          step.status !== "insufficient_evidence" ||
          !tools.includes("review")
        )
          continue;
        const capacity = helpOptions(steps, step, remaining, tools, approved, run.saved.calls, compare);
        if (limit() || !capacity) {
          step.help = "limit";
          continue;
        }
        try {
          const { options } = capacity;
          if (options.includes("procedure") && !(await available.procedures()).size)
            options.splice(options.indexOf("procedure"), 1);
          if (!options.length) continue;
          const prerequisites = step.dependencies.map((n) => steps[n - 1]!.question);
          for (const field of [
            brief.objective,
            ...brief.constraints,
            brief.completionCheck,
            step.question,
            ...prerequisites,
          ])
            if (field !== undefined) await screened(field);
          await inputs(step);
          await beforeModel();
          const raw = await requestHelp(structuredClone(brief), step.question, prerequisites, [...options]);
          await guard(check);
          const suggestion = specialistLookup(raw, options);
          if (!suggestion) continue;
          await screened(suggestion.question);
          await inputs(step);
          if (suggestion.tool === "procedure" && !(await available.procedures()).size) continue;
          const match = capacity.find(suggestion);
          if (match?.status === "verified") await reopen(match);
          if (!match && !capacity.canAdd(suggestion.tool)) {
            step.help = "limit";
            continue;
          }
          const helper = linkHelp(steps, step, match ?? { ...suggestion, status: "pending" }, maxSteps);
          if (!helper) continue;
          if (helper.status === "pending") remaining.add(helper);
          remaining.add(step);
          changed = true;
        } catch (error) {
          await guard(check);
          if (error instanceof EvidenceChanged) step.status = "evidence_changed";
          if (error instanceof Budget) step.help = "limit";
        }
      }
      await guard(check);
      if (changed)
        history.push({
          reason: "help",
          at: new Date().toISOString(),
          calls: run.saved.calls,
          retained: steps.filter((s) => s.status === "verified").length,
          steps: steps.length,
        });
      await run.save();
    }

    async function executePlan() {
      // Only ready work can start. Settle active workers before releasing
      // the lease, even when a concurrent correction stops the plan.
      const delegate = needsSpecialists(steps, tools);
      const remaining = new Set(steps);
      while (remaining.size) {
        const ready = [...remaining]
          .filter((s) => s.dependencies.every((n) => !remaining.has(steps[n - 1]!)))
          .slice(0, parallelism);
        if (!ready.length) throw new Error(stopped);
        const settled = await Promise.allSettled(ready.map((s) => execute(steps.indexOf(s), delegate)));
        const failed = settled.find((v) => v.status === "rejected");
        if (failed) throw failed.reason;
        for (const step of ready) remaining.delete(step);
        await coordinate(
          ready.filter((s) => s.help === "requested"),
          remaining,
        );
      }
      return collectResults();
    }

    async function collectResults() {
      await guard();
      const results: Result[] = [];
      for (const [index, step] of steps.entries()) {
        await screened(step.question);
        let citations: Passage[] = [];
        if (confirming?.step === step || step.status === "verified" || (step.status === "conflict" && step.proof)) {
          try {
            await inputs(step);
            citations = await reopen(step);
            if (confirming?.step === step) {
              const { original } = confirming;
              const [live] = citations;
              if (citations.length !== 1 || !live || live.quote !== original.quote ||
                  live.title !== original.title || live.url !== original.url || live.version !== original.version ||
                  live.page !== original.page) throw new EvidenceChanged();
              step.status = "verified";
              step.endedAt = new Date().toISOString();
              await run.save(index);
              confirming = undefined;
            }
          } catch (error) {
            if (!(error instanceof EvidenceChanged)) throw error;
            if (confirming?.step === step) {
              confirming = undefined;
              answers.delete(step);
              audited = undefined;
              citations = [];
              step.endedAt = new Date().toISOString();
            }
            const waiting = step.dependencies.some((n) => steps[n - 1]?.status !== "verified");
            step.status = waiting
              ? "waiting"
              : step.tool === "procedure" && !(await available.procedures()).size
                ? "unavailable"
                : "evidence_changed";
            delete step.proof;
            delete step.reused;
            await run.save(index);
          }
        }
        const claims = answers.get(step);
        // A renamed file must never disclose a stale title or link.
        const current = claims?.every((c) =>
          citations.some(
            (p) =>
              p.url === c.citation.url &&
              p.title === c.citation.title &&
              p.page === c.citation.page &&
              p.version === c.citation.version &&
              JSON.stringify(p.via) === JSON.stringify(c.citation.via),
          ),
        );
        if (current) for (const c of claims!) await screened(c.statement);
        const { proof: _, running: __, query: _query, ...result } = step;
        results.push({ ...result, citations, ...(current ? { claims } : {}) });
      }
      await guard(check);
      return results;
    }

    async function assess(
      results: Result[],
      cachedOnly = false,
    ): Promise<{ results: Result[]; completion?: ObjectiveReport }> {
      const target =
        brief.interpretation?.intent === "action" && approved.objectiveVerification === "research"
          ? "destination"
          : approved.objectiveVerification;
      if (!target || !results.length || results.some((r) => r.status !== "verified")) return { results };
      const unavailable: ObjectiveReport = { status: "blocked", reason: "unavailable" };
      const input = objectiveInput(brief, target, history.length + 1, steps, results);
      for (const requirement of input.requirements) await screened(requirement.text);
      const cached = run.saved.objective_check;
      let receipt =
        cached?.fingerprint === input.fingerprint &&
        cached.planRevision === history.length + 1 &&
        Array.isArray(cached.checks) &&
        cached.checks.length === input.requirements.length
          ? { fingerprint: cached.fingerprint, checks: cached.checks }
          : undefined;
      const reused = !!receipt;
      // collectResults has already reopened the evidence under current permissions.
      // Require the identical complete source and still-current claim. Otherwise
      // keep the independent objective check, including its budget and recheck.
      if (!receipt && !cachedOnly && audited && steps.length === 1 && steps[0] === audited.step &&
          results[0]?.claims?.length === 1 && input.requirements.length === 1 &&
          input.requirements[0]!.text === audited.question && input.sources.length === 1 &&
          !input.sources[0]!.partial && input.sources[0]!.text === audited.quote)
        receipt = await validatedReceipt(db, { checks: [{
          requirement: 1, verdict: "supported", gap: "", evidence: [{ source: 1, quote: audited.quote }],
        }] }, input);
      if (!receipt) {
        if (!verifyObjective || cachedOnly) return { results, completion: unavailable };
        if (run.saved.calls >= approved.maxModelCalls)
          return { results, completion: { status: "blocked", reason: "budget" } };
        await beforeModel();
        const raw = await verifyObjective(
          structuredClone(input.requirements),
          structuredClone(input.sources),
          ...destinationArguments(
            target,
            !turn.background && !turn.group ? approved.documentIntents?.length : undefined,
          ),
        ).catch(() => null);
        // A source, policy, member or instruction may have changed while
        // the provider was working. Discard the original disclosure too.
        results = await collectResults();
        if (results.some((r) => r.status !== "verified")) return { results };
        if (
          objectiveInput(brief, target, history.length + 1, steps, results).fingerprint !== input.fingerprint
        )
          return { results, completion: unavailable };
        receipt = await validatedReceipt(db, raw, input);
        if (!receipt) return { results, completion: unavailable };
      }
      const completion = objectiveReport(input, receipt);
      for (const item of completion.checks) {
        if (item.gap) await screened(item.gap);
        for (const ref of item.evidence)
          if ((await turn.allowed(ref.quote)) !== true) throw new Error(stopped);
      }
      await guard(check);
      if (!reused) await run.saveObjective(receipt, completion.status);
      return { results, completion };
    }

    function report(
      results: Result[],
      stoppedBy?: RunReport["limit"],
      completion?: ObjectiveReport,
    ): RunReport {
      const verified = results.filter((r) => r.status === "verified").length;
      return {
        reference,
        planRevision: 1 + history.length,
        change: history.at(-1)?.reason,
        limit: stoppedBy,
        mode: results.some((s) => s.specialist) ? "delegated" : "direct",
        ...(lookupFailure ? { lookupFailure } : {}),
        status: verified === 0 ? "blocked" : verified === steps.length ? "verified" : "partial",
        ...(approved.objectiveVerification
          ? { completion: completion ?? { status: "blocked" as const, reason: "steps" as const } }
          : {}),
        calls: run.saved.calls,
        steps: results,
      };
    }

    function waiting(record: InputRecord, results: Result[], completion?: ObjectiveReport) {
      const conflict = results.find((s) => s.status === "conflict" && s.question === record.focus);
      return { ...report(results, undefined, completion), humanInput: present(record, conflict?.citations) };
    }
    async function finish(results: Result[], completion?: ObjectiveReport) {
      if (approved.humanInput && !results.some((s) => s.status === "evidence_changed")) {
        const record = question(turn, approved.humanInput, history.length + 1, steps, completion);
        if (record) {
          if (limit()) return report(results, limit(), completion);
          await screened(record.focus);
          await available.checkSource();
          await guard();
          await run.saveInput(record);
          return waiting(record, results, completion);
        }
      }
      return report(results, undefined, completion);
    }
    try {
      await check();
      if (!tools.length || !plan || (lookup && steps.some(step => isCapability(step.tool) && !tools.includes(step.tool))))
        return report([], "capabilities");
      if (run.saved.human_input) {
        // A poll reopens evidence without retrying unrelated work or asking the provider again.
        const { results, completion } = await assess(await collectResults(), true);
        if (run.saved.human_input) {
          if (run.saved.objective_check && completion?.status !== "incomplete") throw new Error(stopped);
          await screened(run.saved.human_input.focus);
          await available.checkSource();
          await guard(check);
          return waiting(run.saved.human_input, results, completion);
        }
      }
      if (!steps.length) {
        const { prior } = run;
        if (!prior && run.saved.calls >= approved.maxModelCalls) return report([], "budget");
        if (prior && limit() && !(run.unchanged && prior.steps.length)) return report([], limit());
        if (prior && run.unchanged && prior.steps.length) {
          // An unrelated group edit advanced the version. Keep the graph and
          // check the saved sources as usual before any disclosure.
          for (const old of prior.steps) {
            await screened(old.question);
            if (old.status === "verified") old.reused = true;
            steps.push(old);
          }
          await run.save();
        } else {
          const change = prior ? { reason: "instructions" as const } : undefined;
          const proposed = await propose(change);
          if (!proposed) return report([], "capabilities");
          await install(proposed, prior && run.compatible ? prior.steps : [], change?.reason);
        }
      }
      for (;;) {
        // A crash may leave a durable invalidation before its replacement plan.
        let heldForCapability = false;
        if (maxReplans && !limit() && steps.some((s) => s.status === "evidence_changed")) {
          const change = changedEvidence(steps);
          const proposed = await propose(change);
          if (proposed) await install(proposed, steps, change.reason);
          else heldForCapability = true;
        }
        const { results, completion } = await assess(await executePlan());
        if (heldForCapability || !maxReplans || !steps.some((s) => s.status === "evidence_changed"))
          return await finish(results, completion);
        if (limit()) return report(results, limit());
      }
    } catch (error) {
      // Never upgrade a stale initial reference. Only a run that acquired its
      // lease can follow a concurrent edit, after every sibling has settled.
      if (hops >= maxReplans || !(await run.superseded())) throw error;
    } finally {
      await run.release();
    }
  }
  const execute: Orchestrate = async (turn, reload) => {
    for (let hops = 0; ; hops++) {
      const result = await attempt(turn, hops);
      if (result) return result;
      turn = await reload();
    }
  };
  return { execute, discover, activeSpecialists, input: inputService(db, scope, sources, prepare) };
}
