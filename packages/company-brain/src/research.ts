import { createHash } from "node:crypto";
import type { AssignmentMemory } from "./assignments.ts";
import type { CollaborationOptions, Reader, collaboration, Passage } from "./collaboration.ts";
import { evidenceDrives, type Database, type SQL } from "./db.ts";
import { isMessageKey, lockMessages } from "./messages.ts";
import { executionLimits, verifiedPages, type RunReport } from "./orchestration.ts";
import type { OrchestrationPolicy } from "./planning.ts";
import { runIdentity, verifiedRun, type Turn } from "./runs.ts";
import type { Scope } from "./types.ts";

export type ResearchRef = RunReport["reference"] & { planRevision: number; item?: string };
export type ResearchEngine = {
  db: Database;
  scope: Scope;
  sources: string;
  orchestration?: OrchestrationPolicy;
  reopen: Reader["reopen"];
  collaborate: (options: CollaborationOptions) => ReturnType<typeof collaboration>;
};
function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new Error("Assignment evidence unavailable");
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Derive the actual graph and its inputs from the database. Neither card
// data nor a caller's copy of a report can attest to verified evidence.
export async function currentResearch(
  engine: ResearchEngine,
  memory: AssignmentMemory,
  ref: ResearchRef,
  group?: CollaborationOptions,
) {
  const { db, scope, sources, orchestration, reopen, collaborate } = engine;
  const { tenant, actor, conversation } = memory.identity;
  const owner = [tenant, actor, conversation];
  requireProof(tenant === scope.tenant);
  requireProof(orchestration && Number.isSafeInteger(ref.planRevision) && ref.planRevision > 0);
  const personal = await memory.orchestration(scope, ref);
  let turn: Turn = personal;
  if (ref.version !== undefined) {
    requireProof(
      group && group.chat.tenant === tenant && group.chat.actor === actor && group.chat.kind === "group",
    );
    turn = await collaborate(group).orchestrationTurn(ref.id, ref.item, {
      id: ref.id,
      revision: ref.revision,
      version: ref.version,
    });
  } else requireProof(ref.item === undefined);
  const policy = async () =>
    executionLimits(
      await orchestration(Object.freeze({ ...scope }), turn.request),
      turn.request,
      !!turn.brief.interpretation,
    );
  const approved = await policy();
  const identity = runIdentity(scope, turn, approved, sources);
  const { signature } = identity;
  async function snapshot(sql: SQL, lock = false) {
    const steps = await verifiedRun(sql, identity, ref.planRevision, lock);
    requireProof(steps);
    return steps;
  }
  const steps = await snapshot(db);
  const fingerprint = digest([signature, ref.planRevision, steps]);
  const keys: string[] = [];
  const passages = new Set<string>();
  const citations: Passage[] = [];
  for (const step of steps) {
    requireProof(await turn.allowed(step.question));
    for (const page of await verifiedPages({ reopen }, turn, step, turn.check)) {
      if (!passages.has(page.quote)) citations.push(page);
      passages.add(page.quote);
    }
    const { evidence, origins, preferred } = step.proof!;
    keys.push(...evidence, ...Object.values(origins), ...preferred);
  }
  await personal.check();
  await turn.checkAudience();
  requireProof(JSON.stringify(await policy()) === JSON.stringify(approved));
  return {
    fingerprint,
    objective: approved.objectiveVerification,
    identity,
    approved,
    passages: [...passages],
    citations,
    personal,
    async lock(tx: SQL) {
      const { rows } = await tx.query(
        `SELECT 1 FROM assignments a WHERE tenant=$1 AND owner_id=$2
        AND conversation=$3 AND id=$4 AND revision=$5 AND (expires_at IS NULL OR expires_at>clock_timestamp())
        FOR UPDATE`,
        [...owner, ref.id, ref.revision],
      );
      requireProof(rows.length);
      if (ref.version !== undefined) {
        const group = await tx.query(
          `SELECT 1 FROM assignment_groups WHERE tenant=$1 AND assignment=$2
            AND revision=$3 AND version=$4 AND status='active' FOR SHARE`,
          [tenant, ref.id, ref.revision, ref.version],
        );
        requireProof(group.rows.length);
      }
      requireProof(digest([signature, ref.planRevision, await snapshot(tx, true)]) === fingerprint);
      await evidenceDrives(
        tx,
        tenant,
        keys.filter((k) => !isMessageKey(k)),
      );
      await lockMessages(tx, tenant, keys.filter(isMessageKey));
    },
  };
}
