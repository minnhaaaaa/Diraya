import { intakeService, type Interpretation } from "./intake.ts";
import { consumeInput, type InputClaim } from "./clarifications.ts";
import type { Decide } from "./runs.ts";
import type { Database } from "./db.ts";
import { sourceLock, evidenceDrives } from "./db.ts";
import { readableText } from "./ranking.ts";
import type { Request, Scope } from "./types.ts";

export type PrivateChat = Readonly<{ tenant: string; actor: string; conversation: string }>;
export type AssignmentRef = Readonly<{ id: string; revision: string }>;
export type Brief = Readonly<{
  objective: string;
  constraints: readonly string[];
  completionCheck: string;
  purpose: string;
}>;
type Question = { drive: string; question: string };
export type AssignmentChange =
  | { kind: "revise"; brief: Brief }
  | { kind: "wait"; reason: string }
  | { kind: "continue" }
  | ({ kind: "ask" } & Question);

type Access = "start" | "read" | "change" | "answer" | "remove" | "orchestrate";
type Settings = {
  db: Database;
  chat: PrivateChat;
  current?: () => Promise<void>;
  parallelMemoryChecks?: boolean;
  authorize: (chat: PrivateChat, action: Access, id?: string) => Promise<boolean>;
  allowText: (chat: PrivateChat, text: string) => Promise<boolean>;
};

type Instruction = Brief & {
  interpretation?: Interpretation;
  waitingFor: string | null;
  drive: string | null;
  question: string | null;
};
export type Assignment = AssignmentRef & Instruction & { checkedAt: Date | null; sourceWithdrawn: boolean };
type RecordRow = Assignment & { activity: string; intakeCalls: number };
export type AssignmentMemory = ReturnType<typeof assignmentMemory>;

const owned = "a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3 AND a.id=$4";
const live = "AND (a.expires_at IS NULL OR a.expires_at > clock_timestamp())";
const latest = `FROM assignments a JOIN assignment_revisions r
  ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision`;
const fields = `a.id, a.revision::text, r.objective, r.constraints, r.completion_check AS "completionCheck",
  r.purpose, r.waiting_for AS "waitingFor", r.drive, r.question, r.checked_at AS "checkedAt",
  r.source_withdrawn AS "sourceWithdrawn", r.activity, r.interpretation,
  COALESCE((a.intake->>'calls')::int,0) AS "intakeCalls"`;
const unavailable = "Assignment unavailable";

function text(value: unknown): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw new Error("Invalid assignment input");
}

function instruction(brief: Brief, pending?: Question): Instruction {
  if (!Array.isArray(brief?.constraints)) throw new Error("Invalid assignment input");
  const { objective, completionCheck, purpose } = brief;
  const constraints: string[] = [...brief.constraints];
  for (const value of [objective, completionCheck, purpose, ...constraints]) text(value);
  if (pending) {
    text(pending.drive);
    text(pending.question);
    if (pending.question.length > 2000) throw new Error("Invalid assignment input");
  }
  return {
    objective,
    constraints,
    completionCheck,
    purpose,
    waitingFor: null,
    drive: pending?.drive ?? null,
    question: pending?.question ?? null,
  };
}

function insert(
  tx: Pick<Database, "query">,
  tenant: string,
  ref: AssignmentRef,
  activity: string,
  input: Instruction,
) {
  return tx.query(
    `INSERT INTO assignment_revisions
      (tenant,assignment,revision,activity,objective,constraints,completion_check,purpose,waiting_for,drive,question,interpretation)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
    [
      tenant,
      ref.id,
      ref.revision,
      activity,
      input.objective,
      input.constraints,
      input.completionCheck,
      input.purpose,
      input.waitingFor,
      input.drive,
      input.question,
      input.interpretation ? JSON.stringify(input.interpretation) : null,
    ],
  );
}

// Construct per authenticated personal chat. The host checks current consent,
// eligibility, conversation membership and the organisation's retention policy.
export function assignmentMemory({ db, chat, current, authorize, allowText, parallelMemoryChecks }: Settings) {
  const { tenant, actor, conversation } = chat;
  for (const value of [tenant, actor, conversation]) text(value);
  const identity = Object.freeze({ tenant, actor, conversation });
  const owner = [tenant, actor, conversation];

  async function guard(actions: Access | Access[], id?: string) {
    // Only a host with independent, local checks may start these together.
    // All decisions must finish before reading or changing assignment data.
    const required = typeof actions === "string" ? [actions] : actions;
    const session = current?.();
    if (!parallelMemoryChecks) await session;
    const [, ...decisions] = await Promise.all([
      session, ...required.map(action => authorize(identity, action, id)),
    ]);
    if (!decisions.every(ok => ok === true)) throw new Error(unavailable);
  }

  async function screenText(value: string) {
    for (const version of new Set([value, readableText(value)])) {
      if (!version.trim() || (await allowText(identity, version)) !== true) throw new Error(unavailable);
    }
  }

  async function screen(input: Instruction) {
    for (const value of [
      input.objective,
      ...input.constraints,
      input.completionCheck,
      input.purpose,
      input.waitingFor,
      input.question,
    ]) {
      if (value !== null) await screenText(value);
    }
  }

  async function load(id: string): Promise<RecordRow> {
    text(id);
    await guard("read", id);
    const { rows } = await db.query<RecordRow>(`SELECT ${fields} ${latest} WHERE ${owned} ${live}`, [
      ...owner,
      id,
    ]);
    const row = rows[0];
    if (!row) throw new Error(unavailable);
    if (!row.interpretation) delete row.interpretation;
    await screen(row);
    await confirm(id, row.revision, row.sourceWithdrawn);
    return row;
  }

  async function resume(id: string): Promise<Assignment> {
    const { activity: _, intakeCalls: _calls, ...state } = await load(id);
    return state;
  }

  // A private chat can have several assignments. Only resolve the referenced opening message.
  async function fromActivity(activity: string) {
    text(activity);
    await guard("read");
    const result = await db.query<{ id: string }>(
      `SELECT id FROM assignments a WHERE a.tenant=$1 AND a.owner_id=$2
        AND a.conversation=$3 AND a.start_activity=$4 ${live}`,
      [...owner, activity],
    );
    if (!result.rows[0]) throw new Error(unavailable);
    return resume(result.rows[0].id);
  }

  // A redelivered Teams activity finds the same assignment, even after a restart.
  async function start(activity: string, brief: Brief, expiresAt: Date | null, firstQuestion?: Question) {
    text(activity);
    const input = instruction(brief, firstQuestion);
    const expiry = expiresAt === null ? null : expiresAt.toISOString();
    await guard("start");
    await screen(input);
    await guard("start");
    const id = await db.transaction(async (tx) => {
      if (input.drive) await sourceLock(tx, tenant, true);
      const result = await tx.query<AssignmentRef>(
        `INSERT INTO assignments (tenant,owner_id,conversation,start_activity,expires_at)
         SELECT $1,$2,$3,$4,$5::timestamptz WHERE $5::timestamptz IS NULL OR $5 > clock_timestamp()
         ON CONFLICT (tenant,owner_id,conversation,start_activity) DO NOTHING RETURNING id,revision::text`,
        [...owner, activity, expiry],
      );
      const created = result.rows[0];
      if (created) {
        await insert(tx, tenant, created, activity, input);
        return created.id;
      }
    });
    return id ? resume(id) : fromActivity(activity);
  }

  const intake = intakeService({
    db,
    chat: identity,
    resume,
    screen: screenText,
    guard: async (id) => {
      if (id && parallelMemoryChecks) {
        await Promise.all([guard("start"), guard(["read", "orchestrate", "answer"], id)]);
      } else {
        await guard("start");
        if (id) await guard(["read", "orchestrate", "answer"], id);
      }
    },
    save: async (tx, ref, activity, brief, interpretation) => {
      await insert(tx, tenant, ref, activity, { ...instruction(brief), interpretation });
    },
  });

  function change(ref: AssignmentRef, activity: string, edit: AssignmentChange) {
    return applyChange(ref, activity, edit);
  }
  async function applyChange(
    { id, revision }: AssignmentRef,
    activity: string,
    change: AssignmentChange,
    accept?: InputClaim,
  ) {
    text(activity);
    text(revision);
    const edit = structuredClone(change);
    const state = await load(id);
    await guard("change", id);
    if (state.activity === activity && !accept) return resume(id);
    if (state.revision !== revision) throw new Error("Assignment changed");
    const input = instruction(
      edit.kind === "revise" ? edit.brief : state,
      edit.kind === "ask" ? edit : undefined,
    );
    const carry = edit.kind === "wait" || edit.kind === "continue";
    // A full edit replaces the interpretation. A reply adds one new instruction.
    if (state.interpretation && (edit.kind !== "revise" || accept)) {
      input.interpretation = structuredClone(state.interpretation);
      if (accept) input.interpretation.constraintRoles.push("answer");
    }
    if (carry && !state.sourceWithdrawn) {
      input.question = state.question;
      input.drive = state.drive;
    }
    switch (edit.kind) {
      case "wait":
        text(edit.reason);
        input.waitingFor = edit.reason;
        break;
      case "ask":
      case "revise":
        break;
      case "continue":
        if (!state.waitingFor) throw new Error("Assignment is not waiting");
        break;
      default:
        throw new Error("Invalid assignment input");
    }
    await screen(input);
    await accept?.recheck();
    await guard("change", id);
    await db.transaction(async (tx) => {
      if (state.drive || input.drive) await sourceLock(tx, tenant, true);
      const head = await tx.query<AssignmentRef>(
        `UPDATE assignments a SET revision=a.revision+1 WHERE ${owned} AND a.revision=$5 ${live}
         AND NOT EXISTS (SELECT 1 FROM assignment_revisions r
           WHERE r.tenant=a.tenant AND r.assignment=a.id AND r.activity=$6)
         RETURNING id,revision::text`,
        [...owner, id, revision, activity],
      );
      if (head.rows[0]) {
        if (accept) await consumeInput(tx, tenant, actor, { id, revision }, "", accept);
        await insert(tx, tenant, head.rows[0], activity, input);
        // Pausing changes the revision, but preserves a confirmed check. Never copy a worker lease.
        if (carry && input.drive) {
          await tx.query(
            `UPDATE assignment_revisions r SET checked_at=prior.checked_at, evidence=prior.evidence,
               evidence_origins=prior.evidence_origins,
               evidence_drives=prior.evidence_drives,
               evidence_preferred=prior.evidence_preferred,
               source_withdrawn=prior.source_withdrawn
             FROM assignment_revisions prior
             WHERE r.tenant=$1 AND r.assignment=$2 AND r.revision=$3
               AND prior.tenant=r.tenant AND prior.assignment=r.assignment AND prior.revision=$4`,
            [tenant, id, head.rows[0].revision, revision],
          );
        }
        return;
      }
      if (accept) throw new Error(unavailable);
      const replay = await tx.query(`SELECT 1 ${latest} WHERE ${owned} ${live} AND r.activity=$5`, [
        ...owner,
        id,
        activity,
      ]);
      if (!replay.rows.length) throw new Error("Assignment changed");
    });
    const { activity: saved, intakeCalls: _calls, ...latestState } = await load(id);
    if (saved !== activity) throw new Error("Assignment changed");
    return latestState;
  }

  async function remove({ id, revision }: AssignmentRef) {
    text(id);
    text(revision);
    await guard("remove", id);
    const deleted = await db.query(
      `DELETE FROM assignments a WHERE ${owned} AND a.revision=$5 RETURNING id`,
      [...owner, id, revision],
    );
    if (!deleted.rows.length) throw new Error(unavailable);
  }

  // Internal Company Brain handoff. The caller supplies a reference, never a
  // participant list or an alternative question for an existing revision.
  async function question(scope: Scope, { id, revision }: AssignmentRef) {
    if (scope.tenant !== tenant) throw new Error(unavailable);
    const state = await resume(id);
    if (
      state.revision !== revision ||
      state.drive !== scope.drive ||
      !state.question ||
      state.sourceWithdrawn
    )
      throw new Error(unavailable);
    const request: Request = Object.freeze({
      actor,
      audience: Object.freeze([actor]),
      assignment: id,
      assignmentRevision: revision,
      purpose: state.purpose,
    });
    return {
      request,
      question: state.question,
      checkedAt: state.checkedAt,
      waiting: Boolean(state.waitingFor),
    };
  }

  const match = `${owned} ${live} AND a.revision=$5 AND r.tenant=a.tenant AND NOT r.source_withdrawn
    AND r.assignment=a.id AND r.revision=a.revision`;
  const leased = "AND r.attempt=$6 AND r.lease_until > clock_timestamp()";

  async function begin(scope: Scope, { id, revision }: AssignmentRef) {
    const turn = await question(scope, { id, revision });
    if (turn.waiting) throw new Error(unavailable);
    if (turn.checkedAt) throw new Error("Question already checked");
    await guard("answer", id);
    const claim = await db.query<{ attempt: string }>(
      `UPDATE assignment_revisions r SET attempt=gen_random_uuid(),lease_until=clock_timestamp()+interval '5 minutes'
        FROM assignments a WHERE ${match} AND r.checked_at IS NULL
        AND (r.lease_until IS NULL OR r.lease_until<=clock_timestamp()) RETURNING attempt`,
      [...owner, id, revision],
    );
    if (!claim.rows[0]) throw new Error(unavailable);
    const values = [...owner, id, revision, claim.rows[0].attempt];
    async function check() {
      await guard("read", id);
      await guard("answer", id);
      const found = await db.query(`SELECT 1 ${latest} WHERE ${match} ${leased}`, values);
      if (!found.rows.length) throw new Error(unavailable);
    }
    async function finish(keys: string[], origins: Record<string, string> = {}, preferred: string[] = []) {
      await guard("read", id);
      await guard("answer", id);
      const saved = await db.transaction(async (tx) => {
        // Serialise the final dependency check with the admin's removal preview/commit.
        await sourceLock(tx, tenant, true);
        const drives = await evidenceDrives(tx, tenant, [...keys, ...Object.values(origins), ...preferred]);
        return tx.query(
          `UPDATE assignment_revisions r SET checked_at=clock_timestamp(),evidence=$7,evidence_origins=$8,evidence_drives=$9,
          evidence_preferred=$10,attempt=NULL,lease_until=NULL
          FROM assignments a WHERE ${match} ${leased} RETURNING r.revision`,
          [...values, keys, JSON.stringify(origins), drives, preferred],
        );
      });
      if (!saved.rows.length) throw new Error(unavailable);
      await confirm(id, revision);
    }
    async function release() {
      await db.query(
        `UPDATE assignment_revisions SET attempt=NULL,lease_until=NULL
         WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND attempt=$4`,
        [tenant, id, revision, claim.rows[0]!.attempt],
      );
    }
    return { request: turn.request, question: turn.question, check, finish, release };
  }

  async function confirm(id: string, revision: string, withdrawn = false, actions: Access[] = ["read"]) {
    await guard(actions, id);
    const found = await db.query(
      `SELECT 1 ${latest} WHERE ${owned} ${live} AND a.revision=$5 AND r.source_withdrawn=$6`,
      [...owner, id, revision, withdrawn],
    );
    if (!found.rows.length) throw new Error(unavailable);
  }

  async function references(scope: Scope, { id, revision }: AssignmentRef) {
    const turn = await question(scope, { id, revision });
    const result = await db.query<{
      evidence: string[];
      origins: Record<string, string>;
      preferred: string[];
    }>(
      `SELECT r.evidence, r.evidence_origins AS origins,r.evidence_preferred AS preferred ${latest} WHERE ${match} AND r.checked_at IS NOT NULL`,
      [...owner, id, revision],
    );
    if (!result.rows[0]) throw new Error(unavailable);
    const { evidence: keys, origins, preferred } = result.rows[0];
    return {
      request: turn.request,
      question: turn.question,
      keys,
      origins,
      preferred,
      check: () => confirm(id, revision),
    };
  }

  async function orchestration(scope: Scope, { id, revision }: AssignmentRef) {
    if (scope.tenant !== tenant) throw new Error(unavailable);
    const state = await load(id);
    // A saved single question already has its own claim and recovery path.
    if (state.revision !== revision || state.waitingFor || state.sourceWithdrawn || state.question)
      throw new Error(unavailable);
    const { objective, constraints, completionCheck, purpose, interpretation } = state;
    const request: Request = Object.freeze({
      actor,
      audience: Object.freeze([actor]),
      assignment: id,
      assignmentRevision: revision,
      purpose,
    });
    const actions: Access[] = ["orchestrate", "answer", "read"];
    const check = () => confirm(id, revision, false, actions);
    await check();
    const decide: Decide = async (activity, instruction, accept) => {
      const next = await applyChange(
        { id, revision },
        activity,
        {
          kind: "revise",
          brief: { objective, constraints: [...constraints, instruction], completionCheck, purpose },
        },
        accept,
      );
      return { id: next.id, revision: next.revision };
    };
    return {
      request,
      decide,
      brief: {
        objective,
        constraints,
        ...(interpretation?.explicitCompletion === false ? {} : { completionCheck }),
        ...(interpretation ? { interpretation } : {}),
      },
      intakeCalls: state.intakeCalls,
      groupVersion: "0",
      subject: "",
      check,
      checkAudience: check,
      privateAccess: { conversation, parallelMemoryChecks, authorize: () => guard(actions, id) },
      allowed: (value: string) => allowText(identity, value),
    };
  }
  return { identity, start, intake, resume, fromActivity, change, remove, begin, references, orchestration };
}
