import { createHash } from "node:crypto";
import type { EvidenceKeys } from "./collaboration.ts";
import type { Database, SQL } from "./db.ts";
import type { Limits, Objective, Revision, Step } from "./planning.ts";
import type { Request, Scope } from "./types.ts";

export type Turn = {
  request: Request;
  brief: Objective;
  groupVersion: string;
  subject: string;
  group?: { destination: string; lead: string; context: string };
  check: () => Promise<void>;
  checkAudience: () => Promise<void>;
  allowed: (text: string) => Promise<boolean>;
};
type Status =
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
  proof?: EvidenceKeys;
  reused?: true;
  startedAt?: string;
  endedAt?: string;
};
type Change = { reason: Revision["reason"]; at: string; calls: number; retained: number; steps: number };
type Saved = { attempt: string; steps: Checkpoint[]; calls: number; plan_changes: Change[] };
type Prior = Saved & {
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
async function predecessor(tx: SQL, key: string[], continuity: string) {
  const [tenant, id, revision, version] = key;
  const {
    rows: [prior],
  } = await tx.query<Prior>(
    `
 SELECT revision,group_version,signature,continuity,basis,steps,calls,plan_changes,attempt
 FROM assignment_runs
 WHERE tenant=$1 AND assignment=$2 AND subject=$5
 AND (($4::bigint=0 AND group_version=0 AND revision<$3) OR
      ($4::bigint>0 AND revision=$3 AND group_version>0 AND group_version<$4))
 ORDER BY revision DESC, group_version DESC, (policy_revision=$6) DESC LIMIT 1 FOR UPDATE`,
    key.slice(0, 6),
  );
  if (!prior || prior.continuity !== continuity) return;
  // Intervening pauses, changes of authority and new audience confirmations
  // break automatic continuation, even if the original members later return.
  if (version === "0") {
    const blocked = await tx.query(
      `SELECT 1 FROM assignment_revisions
    WHERE tenant=$1 AND assignment=$2 AND revision>$3 AND revision<=$4
    AND (waiting_for IS NOT NULL OR question IS NOT NULL OR source_withdrawn) LIMIT 1`,
      [tenant, id, prior.revision, revision],
    );
    if (blocked.rows.length) return;
  } else {
    const allowed = await tx.query(
      `SELECT 1 FROM assignment_group_events
    WHERE tenant=$1 AND assignment=$2 AND version>$3 AND version<=$4
    AND action IN ('add','update','correct','decide','dispute','redirect')
    HAVING count(*)=$4::bigint-$3::bigint`,
      [tenant, id, prior.group_version, version],
    );
    if (!allowed.rows.length) return;
  }
  if (prior.attempt)
    await tx.query(
      `UPDATE assignment_runs SET attempt=NULL,lease_until=NULL
    WHERE tenant=$1 AND assignment=$2 AND attempt=$3`,
      [tenant, id, prior.attempt],
    );
  return prior;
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
  const basis = continuity ? digest([brief.constraints, brief.completionCheck, group?.context]) : null;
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
  return { key, signature, continuity, basis };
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
    const prior = continuity ? await predecessor(tx, key, continuity) : undefined;
    if (continuing && !prior) throw new Error(stopped);
    const {
      rows: [saved],
    } = await tx.query<Saved>(
      `
 INSERT INTO assignment_runs AS p (tenant,assignment,revision,group_version,subject,policy_revision,actor,signature,attempt,lease_until,continuity,basis,calls,plan_changes)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,gen_random_uuid(),clock_timestamp()+interval '5 minutes',$9,$10,$11,$12::jsonb)
 ON CONFLICT(tenant,assignment,revision,group_version,subject,policy_revision)
 DO UPDATE SET attempt=excluded.attempt,lease_until=excluded.lease_until
 WHERE p.signature=excluded.signature AND p.actor=excluded.actor AND (p.attempt IS NULL OR p.lease_until<=clock_timestamp())
 RETURNING attempt,steps,calls,plan_changes`,
      [...key, signature, continuity, basis, prior?.calls ?? 0, JSON.stringify(prior?.plan_changes ?? [])],
    );
    if (!saved) throw new Error(stopped);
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
  async function check() {
    const live = await db.query(`SELECT 1 FROM assignment_runs WHERE ${current}`, params);
    if (!live.rows.length) throw new Error(stopped);
  }
  async function spend() {
    const { rows } = await db.query<{ calls: number }>(
      `UPDATE assignment_runs SET calls=calls+1,lease_until=clock_timestamp()+interval '5 minutes'
    WHERE ${current} AND calls<$9 RETURNING calls`,
      [...params, policy.maxModelCalls],
    );
    if (!rows[0]) {
      await check();
      throw new Budget("Plan budget exhausted");
    }
    saved.calls = Math.max(saved.calls, rows[0].calls);
  }
  async function save(index?: number) {
    const result =
      index === undefined
        ? await db.query(
            `UPDATE assignment_runs SET steps=$9::jsonb,plan_changes=$10::jsonb WHERE ${current} RETURNING attempt`,
            [...params, JSON.stringify(saved.steps), JSON.stringify(saved.plan_changes)],
          )
        : await db.query(
            `UPDATE assignment_runs SET steps=jsonb_set(steps,ARRAY[$10::text],$9::jsonb,false)
       WHERE ${current} RETURNING attempt`,
            [...params, JSON.stringify(saved.steps[index]), String(index)],
          );
    if (!result.rows.length) throw new Error(stopped);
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
    release,
    superseded,
    prior,
    unchanged: prior?.signature === signature,
    compatible: prior?.basis === basis,
  };
}
