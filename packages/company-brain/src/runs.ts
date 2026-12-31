import { createHash } from "node:crypto";
import type { EvidenceKeys } from "./collaboration.ts";
import type { InputRecord, InputClaim } from "./clarifications.ts";
import type { Specialist } from "./specialists.ts";
import type { ObjectiveReceipt, ObjectiveReport } from "./completion.ts";
import { sourceLock, type Database, type SQL } from "./db.ts";
import type { Limits, Objective, Revision, Step } from "./planning.ts";
import type { Request, Scope } from "./types.ts";

export type Decide = (
  activity: string,
  instruction: string,
  accept: InputClaim,
) => Promise<{ id: string; revision: string; version?: string }>;
export type Turn = {
  decide?: Decide;
  interactive?: boolean;
  privateAccess?: { conversation: string; parallelMemoryChecks?: boolean; authorize: () => Promise<void> };
  request: Request;
  background?: {
    revision: string;
    group_version: string;
    continuity: string;
    beforeModel: () => Promise<void>;
  };
  brief: Objective;
  intakeCalls?: number;
  groupVersion: string;
  subject: string;
  group?: { destination: string; lead: string; context: string };
  check: () => Promise<void>;
  checkAudience: () => Promise<void>;
  allowed: (text: string) => Promise<boolean>;
};
type Status =
  | "needs_input"
  | "pending"
  | "verified"
  | "unavailable"
  | "conflict"
  | "insufficient_evidence"
  | "waiting"
  | "budget"
  | "interrupted"
  | "evidence_changed";
export type Checkpoint = Step & {
  status: Status;
  help?: "requested" | "added" | "reused" | "declined" | "limit";
  proof?: EvidenceKeys;
  needsEvidence?: true;
  specialist?: Specialist;
  running?: string;
  reused?: true;
  startedAt?: string;
  endedAt?: string;
};
export type Change = {
  reason: Revision["reason"] | "help";
  at: string;
  calls: number;
  retained: number;
  steps: number;
};
type StoredCheck = ObjectiveReceipt & {
  status: Exclude<ObjectiveReport["status"], "blocked">;
  planRevision: number;
};
type Saved = {
  attempt: string;
  steps: Checkpoint[];
  calls: number;
  plan_changes: Change[];
  objective_check?: StoredCheck | null;
  human_input?: InputRecord | null;
};
type Prior = Saved & {
  answered?: boolean;
  actor: string;
  policy_revision: string;
  revision: string;
  group_version: string;
  signature: string;
  continuity: string;
  basis: string;
};

export const stopped = "Orchestration unavailable";
export class Budget extends Error {}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Lock the predecessor while copying its allowance. An in-flight reservation
// either commits first or fails its assignment version check.
async function predecessor(tx: SQL, key: string[], continuity: string, humanInput: boolean) {
  const [tenant, id] = key;
  const {
    rows: [prior],
  } = await tx.query<Prior>(
    `
 SELECT revision,group_version,signature,continuity,basis,steps,calls,plan_changes,attempt,actor,policy_revision
 ${humanInput ? ",human_input ? 'answeredAt' AS answered" : ""}
 FROM assignment_runs
 WHERE tenant=$1 AND assignment=$2 AND subject=$5
 AND (($4::bigint=0 AND group_version=0 AND revision<$3) OR
      ($4::bigint>0 AND revision=$3 AND group_version>0 AND group_version<$4))
 ORDER BY revision DESC, group_version DESC, (policy_revision=$6) DESC LIMIT 1 FOR UPDATE`,
    key.slice(0, 6),
  );
  // An answer does not transfer execution to the responder or start a fresh allowance.
  if (
    prior?.answered &&
    prior.actor !== key[6] &&
    prior.policy_revision === key[5] &&
    (await canContinue(tx, key, prior))
  )
    throw new Error(stopped);
  if (!prior || prior.continuity !== continuity) return;
  if (!(await canContinue(tx, key, prior))) return;
  if (prior.attempt)
    await tx.query(
      `UPDATE assignment_runs SET attempt=NULL,lease_until=NULL
    WHERE tenant=$1 AND assignment=$2 AND attempt=$3`,
      [tenant, id, prior.attempt],
    );
  return prior;
}

async function canContinue(tx: SQL, key: string[], prior: Pick<Prior, "revision" | "group_version">) {
  // Intervening pauses, changes of authority and new audience confirmations
  // break automatic continuation, even if the original members later return.
  const [tenant, id, revision, version] = key;
  if (version === "0") {
    const blocked = await tx.query(
      `SELECT 1 FROM assignment_revisions
    WHERE tenant=$1 AND assignment=$2 AND revision>$3 AND revision<=$4
    AND (waiting_for IS NOT NULL OR question IS NOT NULL OR source_withdrawn
      OR purpose IS DISTINCT FROM (SELECT purpose FROM assignment_revisions
        WHERE tenant=$1 AND assignment=$2 AND revision=$3)) LIMIT 1`,
      [tenant, id, prior.revision, revision],
    );
    return !blocked.rows.length;
  } else {
    const allowed = await tx.query(
      `SELECT 1 FROM assignment_group_events
    WHERE tenant=$1 AND assignment=$2 AND version>$3 AND version<=$4
    AND action IN ('add','update','correct','decide','dispute','redirect')
    HAVING count(*)=$4::bigint-$3::bigint`,
      [tenant, id, prior.group_version, version],
    );
    return !!allowed.rows.length;
  }
}

export function runIdentity(scope: Scope, turn: Turn, policy: Limits, sources: string) {
  const { request, groupVersion, subject, brief, group } = turn;
  const continuity = policy.maxReplans
    ? digest([
        scope,
        sources,
        request.actor,
        request.audience,
        request.purpose,
        group?.destination,
        group?.lead,
        policy,
      ])
    : null;
  const basis = continuity
    ? digest([
        brief.constraints,
        brief.completionCheck,
        group?.context,
        ...(brief.interpretation ? [brief.interpretation] : []),
      ])
    : null;
  const signature = digest(
    continuity ? [scope, request, brief, policy, continuity, basis] : [scope, request, brief, policy],
  );
  const key = [
    scope.tenant,
    request.assignment,
    request.assignmentRevision,
    groupVersion,
    subject,
    policy.revision,
    request.actor,
  ];
  const requirements = policy.objectiveVerification
    ? 1 + brief.constraints.length + Number(brief.completionCheck !== undefined)
    : 0;
  return { key, signature, continuity, basis, requirements, humanInput: !!policy.humanInput };
}

// Re-read the exact server checkpoint. A report supplied by the host cannot
// attest to the plan, the actor or the cited evidence.
export async function verifiedRun(
  sql: SQL,
  { key, signature, requirements, humanInput }: ReturnType<typeof runIdentity>,
  planRevision: number,
  lock = false,
) {
  const {
    rows: [run],
  } = await sql.query<Pick<Saved, "steps" | "objective_check">>(
    `SELECT steps${requirements ? ",objective_check" : ""} FROM assignment_runs WHERE tenant=$1 AND assignment=$2 AND revision=$3
     AND group_version=$4 AND subject=$5 AND policy_revision=$6 AND actor=$7 AND signature=$8
     AND jsonb_array_length(plan_changes)+1=$9 AND attempt IS NULL ${humanInput ? "AND human_input IS NULL" : ""} ${lock ? "FOR SHARE" : ""}`,
    [...key, signature, planRevision],
  );
  // Destination work can still proceed to its own approval and read-back.
  // A missing research requirement cannot be cleared by a caller's report.
  if (requirements) {
    const receipt = run?.objective_check;
    if (
      !receipt ||
      receipt.planRevision !== planRevision ||
      !Array.isArray(receipt.checks) ||
      receipt.checks.length !== requirements ||
      receipt.checks.some((c) => c.verdict !== "supported" && c.verdict !== "destination_required") ||
      (receipt.status !== "verified" && receipt.status !== "destination_required")
    )
      return;
  }
  if (run?.steps.length && run.steps.every((s) => s.status === "verified" && s.proof?.evidence.length))
    return run.steps;
}

export async function claim(
  db: Database,
  scope: Scope,
  turn: Turn,
  policy: Limits,
  sources: string,
  continuing: boolean,
) {
  const { key, signature, continuity, basis } = runIdentity(scope, turn, policy, sources);
  const { saved, prior } = await db.transaction(async (tx) => {
    const watch = turn.background;
    const advanced = watch && (watch.revision !== key[2] || watch.group_version !== key[3]);
    if (watch && watch.continuity !== continuity) throw new Error(stopped);
    if (advanced) {
      if (watch.group_version !== "0" && watch.revision !== key[2]) throw new Error(stopped);
      if (!(await canContinue(tx, key, watch))) throw new Error(stopped);
    }
    const prior = continuity ? await predecessor(tx, key, continuity, !!policy.humanInput) : undefined;
    if ((continuing || advanced) && !prior) throw new Error(stopped);
    const {
      rows: [saved],
    } = await tx.query<Saved>(
      `
 INSERT INTO assignment_runs AS p (tenant,assignment,revision,group_version,subject,policy_revision,actor,signature,attempt,lease_until,continuity,basis,calls,plan_changes)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,gen_random_uuid(),clock_timestamp()+interval '5 minutes',$9,$10,$11,$12::jsonb)
 ON CONFLICT(tenant,assignment,revision,group_version,subject,policy_revision)
 DO UPDATE SET attempt=excluded.attempt,lease_until=excluded.lease_until
 WHERE p.signature=excluded.signature AND p.actor=excluded.actor
 AND (p.draft_until IS NULL OR p.draft_until<=clock_timestamp()) AND (p.attempt IS NULL OR p.lease_until<=clock_timestamp())
 RETURNING attempt,steps,calls,plan_changes${policy.objectiveVerification ? ",objective_check" : ""}${policy.humanInput ? ",human_input" : ""}`,
      [
        ...key,
        signature,
        continuity,
        basis,
        prior?.calls ?? turn.intakeCalls ?? 0,
        JSON.stringify(prior?.plan_changes ?? []),
      ],
    );
    if (!saved) throw new Error(stopped);
    if (
      watch &&
      saved.steps.some((s) => !["verified", "pending", "evidence_changed", "waiting"].includes(s.status))
    )
      throw new Error(stopped);
    // A previous attempt may have exited during a provider call. The job
    // and its spent allowance survive, but its lease cannot transfer.
    for (const run of [saved, prior]) if (run) for (const step of run.steps) delete step.running;
    return { saved, prior };
  });
  const params = [...key, saved.attempt];
  const owned = `tenant=$1 AND assignment=$2 AND revision=$3 AND group_version=$4 AND subject=$5
 AND policy_revision=$6 AND actor=$7 AND attempt=$8`;
  const current = `${owned} AND lease_until>clock_timestamp() AND EXISTS(
 SELECT 1 FROM assignments a WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3
 AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
 AND (($4::bigint=0 AND a.owner_id=$7) OR EXISTS (
 SELECT 1 FROM assignment_groups g WHERE g.tenant=a.tenant AND g.assignment=a.id
 AND g.revision=a.revision AND g.version=$4 AND g.status='active' AND $7=ANY(g.audience))))`;
  async function check(also?: () => Promise<void>) {
    // A private run already verifies owner, revision, expiry and lease.
    // Check the conversation and withdrawal in that same database snapshot.
    // Watches and groups have their own additional live audience checks.
    const chat =
      !turn.background && !turn.group && turn.groupVersion === "0" ? turn.privateAccess : undefined;
    // Start independent read-only checks together. The lease query must
    // still follow all of them, including any slower policy lookup.
    if (chat?.parallelMemoryChecks && also) await Promise.all([chat.authorize(), also()]);
    else {
      if (chat) await chat.authorize();
      else await turn.check();
      await also?.();
    }
    const personal = chat
      ? ` AND EXISTS (
      SELECT 1 FROM assignments a JOIN assignment_revisions r
      ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision
      WHERE a.tenant=$1 AND a.id=$2 AND a.conversation=$9 AND NOT r.source_withdrawn)`
      : "";
    const live = await db.query(
      `SELECT 1 FROM assignment_runs WHERE ${current}${personal}`,
      chat ? [...params, chat.conversation] : params,
    );
    if (!live.rows.length) throw new Error(stopped);
  }
  async function spend(index?: number) {
    const worker = index === undefined ? undefined : saved.steps[index]?.specialist;
    if (index !== undefined && !worker) throw new Error(stopped);
    if (worker && worker.calls >= worker.maxModelCalls) throw new Budget("Specialist allowance reached");
    // Charge both limits in the same row update. Compare the entire worker
    // receipt, including its previous count, to reject duplicate reservations.
    const charge = worker
      ? `,steps=jsonb_set(steps,ARRAY[$10::text,'specialist','calls'],to_jsonb($12::integer),false)`
      : "";
    const active = worker
      ? `AND steps #>> ARRAY[$10::text,'running']=attempt::text
         AND steps #> ARRAY[$10::text,'specialist']=$11::jsonb`
      : "";
    const extra = worker ? [String(index), JSON.stringify(worker), worker.calls + 1] : [];
    const { rows } = await db.query<{ calls: number }>(
      `UPDATE assignment_runs SET calls=calls+1,lease_until=clock_timestamp()+interval '5 minutes'${charge}
    WHERE ${current} AND calls<$9 ${active} RETURNING calls`,
      [...params, policy.maxModelCalls, ...extra],
    );
    if (!rows[0]) {
      await check();
      throw new Budget("Plan budget exhausted");
    }
    saved.calls = Math.max(saved.calls, rows[0].calls);
    if (worker) worker.calls++;
  }
  async function save(index?: number) {
    const invalidate =
      (policy.objectiveVerification ? ",objective_check=NULL" : "") +
      (policy.humanInput ? ",human_input=NULL" : "");
    // Calculate from the row being updated, so parallel specialist saves
    // cannot discard a sibling's dependencies. Serialize with admin removal.
    const steps = index === undefined ? "$9::jsonb" : "jsonb_set(steps,ARRAY[$10::text],$9::jsonb,false)";
    const whole = index === undefined;
    const fence = whole
      ? ""
      : `AND COALESCE((steps #>> ARRAY[$10::text,'specialist','calls'])::integer,0)
          <= COALESCE(($9::jsonb #>> '{specialist,calls}')::integer,0)`;
    const args =
      index === undefined
        ? [JSON.stringify(saved.steps), JSON.stringify(saved.plan_changes)]
        : [JSON.stringify(saved.steps[index]), String(index)];
    await db.transaction(async (tx) => {
      await sourceLock(tx, scope.tenant, true);
      const result = await tx.query(
        `UPDATE assignment_runs SET steps=${steps},evidence_drives=brain_run_drives(tenant,${steps})
         ${whole ? ",plan_changes=$10::jsonb" : ""}${invalidate}
         WHERE ${current} ${fence} RETURNING attempt`,
        [...params, ...args],
      );
      if (!result.rows.length) throw new Error(stopped);
    });
    saved.objective_check = null;
    saved.human_input = null;
  }
  async function saveObjective(receipt: ObjectiveReceipt, status: StoredCheck["status"]) {
    const record = { ...receipt, status, planRevision: saved.plan_changes.length + 1 };
    const result = await db.query(
      `UPDATE assignment_runs SET objective_check=$9::jsonb WHERE ${current}
       AND jsonb_array_length(plan_changes)=$10 AND steps=$11::jsonb RETURNING attempt`,
      [...params, JSON.stringify(record), saved.plan_changes.length, JSON.stringify(saved.steps)],
    );
    if (!result.rows.length) throw new Error(stopped);
    saved.objective_check = record;
  }
  async function saveInput(input: InputRecord) {
    const result = await db.query(
      `UPDATE assignment_runs SET human_input=$9::jsonb WHERE ${current}
       AND human_input IS NULL AND jsonb_array_length(plan_changes)+1=$10 AND steps=$11::jsonb RETURNING attempt`,
      [...params, JSON.stringify(input), input.planRevision, JSON.stringify(saved.steps)],
    );
    if (!result.rows.length) throw new Error(stopped);
    saved.human_input = input;
  }
  async function release() {
    await db.query(`UPDATE assignment_runs SET attempt=NULL,lease_until=NULL WHERE ${owned}`, params);
  }
  async function superseded() {
    const result = await db.query(
      `SELECT 1 FROM assignments a WHERE a.tenant=$1 AND a.id=$2
   AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) AND
   (($4::bigint=0 AND a.revision>$3) OR ($4::bigint>0 AND a.revision=$3 AND EXISTS (
   SELECT 1 FROM assignment_groups g WHERE g.tenant=a.tenant AND g.assignment=a.id
     AND g.revision=a.revision AND g.version>$4 AND g.status='active')))`,
      key.slice(0, 4),
    );
    return result.rows.length > 0;
  }
  return {
    saved,
    check,
    spend,
    save,
    saveObjective,
    saveInput,
    release,
    superseded,
    prior,
    unchanged: prior?.signature === signature,
    compatible: prior?.basis === basis,
  };
}
