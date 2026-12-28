import { createHash, randomUUID } from "node:crypto";
import type { AssignmentRef } from "./assignments.ts";
import type { Passage } from "./collaboration.ts";
import type { ObjectiveReport } from "./completion.ts";
import type { Database, SQL } from "./db.ts";
import type { Citation } from "./index.ts";
import type { Capability, Limits } from "./planning.ts";
import { readableText } from "./ranking.ts";
import { runIdentity, stopped, type Checkpoint, type Decide, type Turn } from "./runs.ts";
import type { Scope } from "./types.ts";

type Route = NonNullable<Limits["humanInput"]>;
export type InputRecord = {
  id: string;
  planRevision: number;
  reason: "clarify" | "conflict" | "missing" | "capability";
  focus: string;
  assignee: string;
  maxLength: number;
  escalated: boolean;
  backup?: string;
};
export type HumanInput = InputRecord & { citations?: Citation[] };
export type InputResult =
  | { status: "answered"; reference: Awaited<ReturnType<Decide>> }
  | { status: "escalated"; humanInput: HumanInput };

export function route(value: Limits["humanInput"]) {
  if (value === undefined) return;
  const valid = (id: unknown) => typeof id === "string" && id.trim() && !id.includes("\0");
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).some((k) => k !== "responder" && k !== "escalateTo") ||
    !valid(value.responder) ||
    (value.escalateTo !== undefined && (!valid(value.escalateTo) || value.escalateTo === value.responder))
  )
    throw new Error(stopped);
  return { responder: value.responder, escalateTo: value.escalateTo };
}

function issue(
  steps: Checkpoint[],
  completion?: ObjectiveReport,
): Pick<InputRecord, "focus" | "reason"> | undefined {
  const choice = steps.find((s) => s.status === "needs_input");
  if (choice) return { reason: "clarify", focus: choice.question };
  const conflict = steps.find((s) => s.status === "conflict" && s.proof);
  if (conflict) return { reason: "conflict", focus: conflict.question };
  if (completion?.status === "incomplete") {
    const gap = completion.checks.find((c) => c.verdict === "missing")?.gap;
    if (gap) return { reason: "missing", focus: gap };
  }
  const unsupported = steps.find((s) => s.status === "unavailable" && s.tool === "unavailable");
  if (unsupported) return { reason: "capability", focus: unsupported.question };
  const missing = steps.find((s) => s.status === "insufficient_evidence" && s.needsEvidence);
  if (missing) return { reason: "missing", focus: missing.question };
}

export function question(
  turn: Turn,
  routing: Route,
  planRevision: number,
  steps: Checkpoint[],
  completion?: ObjectiveReport,
): InputRecord | undefined {
  const detail = issue(steps, completion);
  if (!detail) return;
  // Shared decisions and redirects must fit their normal edit limit, including prior instructions.
  const prior = turn.subject ? turn.brief.constraints : [turn.brief.objective];
  const maxLength = turn.group ? 2000 - [...prior, detail.focus, ""].join("\n").length : 2000;
  if (maxLength < 1) return;
  return {
    id: randomUUID(),
    planRevision,
    ...detail,
    maxLength,
    assignee: routing.responder,
    escalated: false,
    ...(routing.escalateTo ? { backup: routing.escalateTo } : {}),
  };
}

// Only a live view can supply links. Never persist them or source excerpts in a question.
export function present(record: InputRecord, pages?: Passage[]): HumanInput {
  if (record.reason !== "conflict") return { ...record };
  if (!pages?.length) throw new Error(stopped);
  return { ...record, citations: pages.map(({ quote: _, ...page }) => page) };
}

type Access = {
  approved: Limits;
  available: { tools: readonly Capability[]; checkSource: () => Promise<void> };
  screened: (text: string) => Promise<void>;
  guard: () => Promise<void>;
  reopenStep: (step: Checkpoint, check: () => Promise<void>) => Promise<Passage[]>;
};
type Row = { actor: string; signature: string; steps: Checkpoint[]; human_input: InputRecord };
const idle = `tenant=$1 AND assignment=$2 AND revision=$3 AND group_version=$4 AND subject=$5 AND policy_revision=$6
  AND human_input ? 'id' AND (attempt IS NULL OR lease_until<=clock_timestamp())`;
const matching = `${idle} AND signature=$7 AND human_input->>'id'=$8 AND human_input->>'assignee'=$9`;

export function answerReceipt(activity: string, request: string, answer: string) {
  return createHash("sha256")
    .update(JSON.stringify([activity, request, answer]))
    .digest("hex");
}

export type InputClaim = {
  receipt?: string;
  id: string;
  signature: string;
  policyRevision: string;
  recheck: () => Promise<void>;
};

// Called only inside the normal assignment edit transaction, using the authenticated
// chat and version being edited. A concurrent lease, answer or handoff rolls it back.
export async function consumeInput(
  tx: SQL,
  tenant: string,
  actor: string,
  ref: AssignmentRef & { version?: string },
  subject: string,
  claim: InputClaim,
) {
  const updated = await tx.query(
    `UPDATE assignment_runs
    SET human_input=jsonb_build_object('reason',human_input->'reason','assignee',human_input->'assignee',
      'escalated',human_input->'escalated','planRevision',human_input->'planRevision','answeredAt',clock_timestamp(),
      'receipt',$10::text)
    WHERE ${matching} RETURNING assignment`,
    [
      tenant,
      ref.id,
      ref.revision,
      ref.version ?? "0",
      subject,
      claim.policyRevision,
      claim.signature,
      claim.id,
      actor,
      claim.receipt ?? null,
    ],
  );
  if (!updated.rows.length) throw new Error(stopped);
}

export function inputService(
  db: Database,
  scope: Scope,
  sources: string,
  prepare: (turn: Turn) => Promise<Access>,
) {
  async function current(turn: Turn, answer?: string) {
    const { request } = turn;
    const { approved, available, screened, guard, reopenStep } = await prepare(turn);
    const routing = approved.humanInput;
    if (!routing) return;
    const key = runIdentity(scope, turn, approved, sources).key.slice(0, 6);
    const {
      rows: [row],
    } = await db.query<Row>(
      `SELECT actor,signature,steps,human_input FROM assignment_runs WHERE ${idle}
      AND jsonb_array_length(plan_changes)+1=(human_input->>'planRevision')::integer`,
      key,
    );
    if (!row) return;
    const record = row.human_input;
    // Compare the original run identity. All live reads and edits still use the actual responder.
    const original = { ...turn, request: { ...request, actor: row.actor } };
    if (
      !request.audience.includes(row.actor) ||
      row.signature !== runIdentity(scope, original, approved, sources).signature ||
      record.assignee !== (record.escalated ? routing.escalateTo : routing.responder) ||
      request.actor !== record.assignee
    )
      throw new Error(stopped);
    await screened(record.focus);
    if (answer !== undefined) {
      if (answer.length > record.maxLength) throw new Error(stopped);
      await screened(answer);
      await screened(record.focus + "\n" + answer);
    }
    let disputed: Passage[] | undefined;
    const recheck = async () => {
      if (!available.tools.length) throw new Error(stopped);
      for (const step of row.steps) {
        if (step.status !== "verified" && step.status !== "conflict") continue;
        if (step.tool === "clarify" || step.tool === "unavailable" || !available.tools.includes(step.tool))
          throw new Error(stopped);
        await screened(step.question);
        const pages = await reopenStep(step, turn.check);
        if (step.status === "conflict" && step.question === record.focus) disputed ??= pages;
      }
      await available.checkSource();
      await guard();
    };
    // An answer is checked just before the normal edit transaction, after
    // the complete, merged instruction has passed the host content policy.
    if (answer === undefined) await recheck();
    const params = [...key, row.signature, record.id, request.actor];
    const live = await db.query(`SELECT 1 FROM assignment_runs WHERE ${matching}`, params);
    if (!live.rows.length) throw new Error(stopped);
    const claim: InputClaim = {
      id: record.id,
      signature: row.signature,
      policyRevision: approved.revision,
      recheck,
    };
    return { record, params, routing, disputed, claim };
  }
  async function pending(turn: Turn) {
    const state = await current(turn);
    return state && present(state.record, state.disputed);
  }
  async function submit(turn: Turn, activity: string, data: unknown): Promise<InputResult> {
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      typeof activity !== "string" ||
      !activity.trim() ||
      activity.includes("\0")
    )
      throw new Error(stopped);
    const { action, request, answer } = data as Record<string, unknown>;
    const keys = Object.keys(data).sort().join(",");
    if (
      typeof request !== "string" ||
      !(
        (action === "escalate" && keys === "action,request") ||
        (action === "answer" &&
          keys === "action,answer,request" &&
          typeof answer === "string" &&
          answer.length <= 2000 &&
          !answer.includes("\0") &&
          readableText(answer).trim())
      )
    )
      throw new Error(stopped);
    const state = await current(turn, action === "answer" && typeof answer === "string" ? answer : undefined);
    if (!state || state.record.id !== request) throw new Error(stopped);
    const { record, params, routing, disputed } = state;
    if (action === "escalate") {
      const { backup, ...prior } = record;
      if (!backup || record.escalated || routing.escalateTo !== backup || !turn.group)
        throw new Error(stopped);
      const next = {
        ...prior,
        id: randomUUID(),
        assignee: backup,
        escalated: true,
      };
      const result = await db.query(
        `UPDATE assignment_runs SET human_input=$10::jsonb WHERE ${matching}
        AND EXISTS (SELECT 1 FROM assignments a JOIN assignment_groups g ON g.tenant=a.tenant AND g.assignment=a.id
         WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3 AND g.revision=a.revision AND g.version=$4 AND g.status='active'
           AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) AND $9=ANY(g.audience) AND $11=ANY(g.audience))
        RETURNING assignment`,
        [...params, JSON.stringify(next), next.assignee],
      );
      if (!result.rows.length) throw new Error(stopped);
      return { status: "escalated", humanInput: present(next, disputed) };
    }
    if (!turn.decide || typeof answer !== "string") throw new Error(stopped);
    if (!turn.group) state.claim.receipt = answerReceipt(activity, request, answer);
    const reference = await turn.decide(activity, record.focus + "\n" + answer, state.claim);
    return { status: "answered", reference };
  }
  return { pending, submit };
}
export type InputService = ReturnType<typeof inputService>;
