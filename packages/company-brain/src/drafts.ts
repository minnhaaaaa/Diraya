import { createHash } from "node:crypto";
import { unavailable as noCapability, type CapabilityReport } from "./capabilities.ts";
import type { AssignmentMemory, PrivateChat } from "./assignments.ts";
import type { CollaborationOptions, Reader, collaboration } from "./collaboration.ts";
import { evidenceDrives, sourceLock, type Database, type SQL } from "./db.ts";
import { limits, verifiedPages, type RunReport } from "./orchestration.ts";
import type { OrchestrationPolicy } from "./planning.ts";
import { runIdentity, verifiedRun, type Turn } from "./runs.ts";
import { selection } from "./sources.ts";
import type { Scope } from "./types.ts";

export type DraftContent = Readonly<{ to: readonly string[]; subject: string; body: string }>;
export type DraftTarget = Readonly<{ tenant: string; actor: string; mailbox: string; operation: string }>;
export type DraftSnapshot = DraftTarget & {
  messageId: string;
  version: string;
  isDraft: boolean;
  content: DraftContent;
  cc: readonly string[];
  bcc: readonly string[];
  hasAttachments: boolean;
};
// The connector must bind the operation to the saved draft, and look it up
// independently even when the create response was lost.
export type OutlookDraftConnector = {
  create: (target: DraftTarget, content: DraftContent) => Promise<void>;
  readByOperation: (target: DraftTarget) => Promise<DraftSnapshot | null>;
};
type Source = RunReport["reference"] & { planRevision: number; item?: string };
type Grant = Readonly<{ revision: string; resource: string; mailbox: string }>;
type Phase = "discover" | "preview" | "approve" | "reject" | "create" | "verify";
export type DraftOptions = {
  group?: CollaborationOptions;
  outlook?: OutlookDraftConnector;
  authorize: (
    chat: PrivateChat,
    phase: Phase,
    source: Readonly<Source>,
    content: DraftContent | null,
    expiresAt: Date,
  ) => Promise<Grant | null>;
};
export type DraftPreview = {
  operation: string;
  mailbox: string;
  content: DraftContent;
  expiresAt: Date;
};
export type DraftProposal = {
  intent: string;
  activity: string;
  source: Source;
  content: DraftContent;
  expiresAt: Date;
};
type State = "pending" | "approved" | "rejected" | "superseded" | "uncertain" | "verified" | "changed";
type Row = {
  actor: string;
  intent: string;
  conversation: string;
  operation: string;
  assignment: string;
  revision: string;
  group_version: string;
  work_item: string;
  plan_revision: number;
  evidence_digest: string;
  policy_revision: string;
  source_revision: string;
  resource: string;
  mailbox: string;
  fingerprint: string;
  content: DraftContent | null;
  state: State;
  expires_at: Date;
  message_id: string | null;
  message_version: string | null;
};
type Engine = {
  db: Database;
  scope: Scope;
  sources: string;
  orchestration?: OrchestrationPolicy;
  reopen: Reader["reopen"];
  collaborate: (options: CollaborationOptions) => ReturnType<typeof collaboration>;
};

const unavailable = "Draft unavailable. Check permissions and review the current assignment.";
const columns = `operation,actor,conversation,assignment,intent,revision::text,group_version::text,
  work_item,plan_revision,evidence_digest,policy_revision,source_revision,resource,mailbox,
  fingerprint,content,state,expires_at,message_id,message_version`;
function requireDraft(value: unknown): asserts value {
  if (!value) throw new Error(unavailable);
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function text(value: unknown): asserts value is string {
  requireDraft(
    typeof value === "string" && value.trim() && !/[\p{Bidi_Control}\x00-\x1f\x7f\u2028\u2029]/u.test(value),
  );
}
function plainDraft(input: DraftContent): DraftContent {
  requireDraft(input && Object.keys(input).sort().join(",") === "body,subject,to");
  const { to, subject, body } = input;
  requireDraft(Array.isArray(to) && to.length);
  for (const address of to) {
    text(address);
    requireDraft(/^[^\s<>@,;:"]+@[^\s<>@,;:"]+$/u.test(address));
  }
  text(subject);
  requireDraft(typeof body === "string");
  const plain = body.replaceAll("\r\n", "\n");
  text(plain.replaceAll("\n", " "));
  return Object.freeze({ to: Object.freeze([...to]), subject, body: plain });
}

export function draftService(engine: Engine, memory: AssignmentMemory, options: DraftOptions) {
  const { db, scope, sources, orchestration, reopen, collaborate } = engine;
  const { authorize, group, outlook } = options;
  const chat = memory.identity;
  const { tenant, actor, conversation } = chat;
  requireDraft(tenant === scope.tenant);
  const owner = [tenant, actor, conversation];
  const target = (row: Row): DraftTarget =>
    Object.freeze({ tenant, actor, mailbox: row.mailbox, operation: row.operation });
  const reference = (row: Row): Source => ({
    id: row.assignment,
    revision: row.revision,
    planRevision: row.plan_revision,
    ...(row.group_version !== "0" ? { version: row.group_version } : {}),
    ...(row.work_item ? { item: row.work_item } : {}),
  });

  async function load(operation: string) {
    text(operation);
    const {
      rows: [row],
    } = await db.query<Row>(
      `SELECT ${columns} FROM assignment_drafts
      WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND operation::text=$4`,
      [...owner, operation],
    );
    requireDraft(row);
    await memory.resume(row.assignment);
    return row;
  }

  async function grant(phase: Phase, ref: Source, content: DraftContent | null, expiresAt: Date, row?: Row) {
    const result = await authorize(chat, phase, Object.freeze({ ...ref }), content, new Date(expiresAt));
    requireDraft(result);
    const { revision, mailbox, resource } = result;
    for (const field of [revision, mailbox, resource]) text(field);
    if (row)
      requireDraft(row.policy_revision === revision && row.resource === resource && row.mailbox === mailbox);
    return { revision, mailbox, resource };
  }

  // Derive the actual graph and its inputs from the database. Neither card
  // data nor a caller's copy of a report can attest to verified evidence.
  async function research(ref: Source) {
    requireDraft(orchestration && Number.isSafeInteger(ref.planRevision) && ref.planRevision > 0);
    const personal = await memory.orchestration(scope, ref);
    let turn: Turn = personal;
    if (ref.version !== undefined) {
      requireDraft(
        group && group.chat.tenant === tenant && group.chat.actor === actor && group.chat.kind === "group",
      );
      turn = await collaborate(group).orchestrationTurn(ref.id, ref.item, {
        id: ref.id,
        revision: ref.revision,
        version: ref.version,
      });
    } else requireDraft(ref.item === undefined);
    const policy = async () => limits(await orchestration(Object.freeze({ ...scope }), turn.request));
    const approved = await policy();
    const identity = runIdentity(scope, turn, approved, sources);
    const { signature } = identity;
    async function snapshot(sql: SQL, lock = false) {
      const steps = await verifiedRun(sql, identity, ref.planRevision, lock);
      requireDraft(steps);
      return steps;
    }
    const steps = await snapshot(db);
    const fingerprint = digest([signature, ref.planRevision, steps]);
    const keys: string[] = [];
    for (const step of steps) {
      requireDraft(await turn.allowed(step.question));
      await verifiedPages({ reopen }, turn, step, turn.check);
      const { evidence, origins, preferred } = step.proof!;
      keys.push(...evidence, ...Object.values(origins), ...preferred);
    }
    await personal.check();
    await turn.checkAudience();
    requireDraft(JSON.stringify(await policy()) === JSON.stringify(approved));
    return {
      fingerprint,
      objective: approved.objectiveVerification,
      personal,
      async lock(tx: SQL) {
        const { rows } = await tx.query(
          `SELECT 1 FROM assignments a WHERE tenant=$1 AND owner_id=$2
        AND conversation=$3 AND id=$4 AND revision=$5 AND (expires_at IS NULL OR expires_at>clock_timestamp())
        FOR UPDATE`,
          [...owner, ref.id, ref.revision],
        );
        requireDraft(rows.length);
        if (ref.version !== undefined) {
          const group = await tx.query(
            `SELECT 1 FROM assignment_groups WHERE tenant=$1 AND assignment=$2
            AND revision=$3 AND version=$4 AND status='active' FOR SHARE`,
            [tenant, ref.id, ref.revision, ref.version],
          );
          requireDraft(group.rows.length);
        }
        requireDraft(digest([signature, ref.planRevision, await snapshot(tx, true)]) === fingerprint);
        await evidenceDrives(tx, tenant, keys);
      },
    };
  }

  async function guarded<T>(
    phase: Exclude<Phase, "verify">,
    ref: Source,
    content: DraftContent | null,
    expiresAt: Date,
    row: Row | undefined,
    commit: (tx: SQL, auth: Grant, evidence: string, source: string) => Promise<T>,
  ) {
    requireDraft(
      outlook && typeof outlook.create === "function" && typeof outlook.readByOperation === "function",
    );
    requireDraft(expiresAt instanceof Date && Number.isFinite(expiresAt.getTime()));
    requireDraft((phase === "discover") === (content === null));
    if (row) requireDraft(digest(content) === row.fingerprint);
    if (phase === "create") {
      await grant("verify", ref, null, expiresAt, row);
      await grant("approve", ref, content, expiresAt, row);
      await grant("create", ref, content, expiresAt, row);
    }
    const proof = await research(ref);
    if (row) requireDraft(row.evidence_digest === proof.fingerprint);
    if (content)
      for (const field of [content.subject, content.body, ...content.to])
        requireDraft(await proof.personal.allowed(field));
    if (phase === "create") {
      await grant("verify", ref, null, expiresAt, row);
      await grant("approve", ref, content, expiresAt, row);
    }
    const auth = await grant(phase, ref, content, expiresAt, row);
    return db.transaction(async (tx) => {
      await sourceLock(tx, tenant, true);
      await proof.lock(tx);
      const selected = await selection(tx, tenant, "outlook");
      requireDraft(
        selected.resources.includes(auth.resource) && (!row || selected.revision === row.source_revision),
      );
      return commit(tx, auth, proof.fingerprint, selected.revision);
    });
  }

  // A private preflight never supplies draft contents, approves an operation
  // or calls Outlook. All later phases still require their own live grants.
  async function discover(source: Source, deadline: Date): Promise<CapabilityReport> {
    const { id, revision, version, item, planRevision } = source;
    const expiresAt = new Date(deadline);
    try {
      return await guarded<CapabilityReport>(
        "discover",
        { id, revision, version, item, planRevision },
        null,
        expiresAt,
        undefined,
        async (tx) => {
          const live = await tx.query("SELECT 1 WHERE $1::timestamptz>clock_timestamp()", [expiresAt]);
          requireDraft(live.rows.length);
          return {
            status: "success",
            summary: "An Outlook draft can be proposed for private approval.",
            next_actions: ["request_approval"],
            artifacts: { sources: ["outlook"], tools: [], procedures: [], actions: ["outlook_draft"] },
          };
        },
      );
    } catch {
      return noCapability();
    }
  }

  async function propose(value: DraftProposal): Promise<DraftPreview> {
    const { source: ref, activity, intent, expiresAt, content: raw } = structuredClone(value);
    text(activity);
    text(intent);
    const content = plainDraft(raw);
    const fingerprint = digest(content);
    return guarded("preview", ref, content, expiresAt, undefined, async (tx, auth, evidence, source) => {
      const {
        rows: [existing],
      } = await tx.query<Row & { intent: string }>(
        `
        SELECT ${columns} FROM assignment_drafts WHERE tenant=$1 AND assignment=$2 AND activity=$3 FOR UPDATE`,
        [tenant, ref.id, activity],
      );
      if (existing) {
        requireDraft(
          existing.actor === actor &&
            existing.conversation === conversation &&
            existing.state === "pending" &&
            existing.expires_at.getTime() === expiresAt.getTime() &&
            existing.expires_at.getTime() > Date.now() &&
            existing.intent === intent &&
            existing.revision === ref.revision &&
            existing.group_version === (ref.version ?? "0") &&
            existing.work_item === (ref.item ?? "") &&
            existing.plan_revision === ref.planRevision &&
            existing.fingerprint === fingerprint &&
            existing.evidence_digest === evidence &&
            existing.mailbox === auth.mailbox &&
            existing.source_revision === source &&
            existing.resource === auth.resource &&
            existing.policy_revision === auth.revision,
        );
        return {
          operation: existing.operation,
          mailbox: existing.mailbox,
          content,
          expiresAt: existing.expires_at,
        };
      }
      // A replacement invalidates even an already approved preview. Once an
      // attempt starts the unique intent stays reserved, including on timeout.
      const key = [tenant, ref.id, intent];
      const {
        rows: [previous],
      } = await tx.query<{ state: State }>(
        `SELECT state FROM assignment_drafts
        WHERE tenant=$1 AND assignment=$2 AND intent=$3 AND state NOT IN ('rejected','superseded') FOR UPDATE`,
        key,
      );
      requireDraft(!previous || previous.state === "pending" || previous.state === "approved");
      if (previous)
        await tx.query(
          `UPDATE assignment_drafts SET state='superseded',content=NULL
        WHERE tenant=$1 AND assignment=$2 AND intent=$3 AND state IN ('pending','approved')`,
          key,
        );
      const {
        rows: [saved],
      } = await tx.query<{ operation: string }>(
        `
        INSERT INTO assignment_drafts(tenant,assignment,intent,activity,actor,conversation,revision,
         group_version,work_item,plan_revision,evidence_digest,policy_revision,source_revision,resource,
         mailbox,content,fingerprint,expires_at)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18
        WHERE $18::timestamptz>clock_timestamp() RETURNING operation`,
        [
          ...key,
          activity,
          actor,
          conversation,
          ref.revision,
          ref.version ?? "0",
          ref.item ?? "",
          ref.planRevision,
          evidence,
          auth.revision,
          source,
          auth.resource,
          auth.mailbox,
          JSON.stringify(content),
          fingerprint,
          expiresAt,
        ],
      );
      requireDraft(saved);
      return { operation: saved.operation, mailbox: auth.mailbox, content, expiresAt };
    });
  }

  async function preview(operation: string): Promise<DraftPreview> {
    const row = await load(operation);
    requireDraft(row.state === "pending" && row.content);
    const content = plainDraft(row.content);
    return guarded("preview", reference(row), content, row.expires_at, row, async (tx) => {
      const { rows } = await tx.query(
        `SELECT 1 FROM assignment_drafts WHERE tenant=$1 AND operation=$2
        AND state='pending' AND expires_at>clock_timestamp()`,
        [tenant, operation],
      );
      requireDraft(rows.length);
      return { operation, mailbox: row.mailbox, content, expiresAt: row.expires_at };
    });
  }

  async function submit(data: unknown) {
    requireDraft(
      data && typeof data === "object" && Object.keys(data).sort().join(",") === "action,operation",
    );
    const { action, operation } = data as Record<string, unknown>;
    requireDraft(action === "approveDraft" || action === "rejectDraft");
    text(operation);
    const row = await load(operation);
    const accept = action === "approveDraft";
    const state = accept ? "approved" : "rejected";
    if (row.state === "rejected" && !accept) return { operation, state } as const;
    requireDraft((row.state === "pending" || (accept && row.state === "approved")) && row.content);
    return guarded(
      accept ? "approve" : "reject",
      reference(row),
      plainDraft(row.content),
      row.expires_at,
      row,
      async (tx) => {
        const { rows } = await tx.query(
          `UPDATE assignment_drafts SET state=$3,decided_by=$4,
        decided_at=coalesce(decided_at,clock_timestamp()),content=CASE WHEN $3='approved' THEN content END
        WHERE tenant=$1 AND operation=$2 AND (state='pending' OR (state='approved' AND $3='approved'))
        AND expires_at>clock_timestamp()
        RETURNING operation`,
          [tenant, operation, state, actor],
        );
        requireDraft(rows.length);
        return { operation, state } as const;
      },
    );
  }

  function unresolved(operation: string) {
    return {
      status: "warning",
      state: "uncertain",
      summary: "The draft could not be confirmed.",
      next_actions: ["reconcile"],
      artifacts: { operation },
    } as const;
  }

  async function inspect(row: Row) {
    requireDraft(
      outlook && (row.state === "uncertain" || row.state === "verified" || row.state === "changed"),
    );
    const ref = reference(row);
    const { operation } = row;
    async function allowed() {
      await memory.resume(row.assignment);
      await grant("verify", ref, null, row.expires_at, row);
      const selected = await selection(db, tenant, "outlook");
      requireDraft(selected.revision === row.source_revision && selected.resources.includes(row.resource));
    }
    await allowed();
    let found: DraftSnapshot | null;
    try {
      found = await outlook.readByOperation(target(row));
    } catch {
      return unresolved(operation);
    }
    if (
      !found ||
      found.operation !== operation ||
      found.mailbox !== row.mailbox ||
      found.actor !== actor ||
      found.tenant !== tenant
    )
      return unresolved(operation);
    text(found.messageId);
    text(found.version);
    let matches = false;
    try {
      matches =
        found.isDraft === true &&
        found.hasAttachments === false &&
        Array.isArray(found.cc) &&
        !found.cc.length &&
        Array.isArray(found.bcc) &&
        !found.bcc.length &&
        digest(plainDraft(found.content)) === row.fingerprint;
    } catch {
      /* An invalid destination shape cannot attest to the approved change. */
    }
    await allowed();
    const current =
      matches &&
      (!row.message_id || (row.message_id === found.messageId && row.message_version === found.version));
    const {
      rows: [saved],
    } = await db.query<{ state: State }>(
      `
      UPDATE assignment_drafts SET state=CASE
        WHEN state='changed' OR NOT $3::boolean OR (message_id IS NOT NULL AND (message_id<>$4 OR message_version<>$5))
        THEN 'changed' ELSE 'verified' END, message_id=coalesce(message_id,$4),
        message_version=coalesce(message_version,$5),checked_at=clock_timestamp()
      WHERE tenant=$1 AND operation=$2 AND state IN ('uncertain','verified','changed') RETURNING state`,
      [tenant, operation, current, found.messageId, found.version],
    );
    requireDraft(saved);
    if (saved.state === "changed")
      return {
        status: "warning",
        state: "changed",
        summary: "The saved draft differs from the approval.",
        next_actions: ["review_in_outlook"],
        artifacts: { operation },
      } as const;
    // A historical receipt can resolve a lost response but cannot complete a
    // newer assignment or restore withdrawn evidence.
    let valid = false;
    let objectiveMatched = false;
    try {
      const proof = await research(ref);
      valid = proof.fingerprint === row.evidence_digest;
      objectiveMatched =
        typeof proof.objective === "object" && proof.objective.outlookDraftIntent === row.intent;
    } catch {
      /* stale or unavailable */
    }
    if (!valid)
      return {
        status: "warning",
        state: "stale",
        summary: "The original draft was found. Recheck the assignment.",
        next_actions: ["review_assignment"],
        artifacts: { operation },
      } as const;
    await allowed();
    return {
      status: "success",
      state: "verified",
      summary: "Outlook confirmed the approved draft.",
      ...(objectiveMatched
        ? { completion: { status: "verified", target: "outlook_draft", reference: ref } as const }
        : {}),
      next_actions: [],
      artifacts: { operation, messageId: found.messageId, version: found.version },
    } as const;
  }

  async function execute(operation: string) {
    const row = await load(operation);
    if (row.state !== "approved") return inspect(row);
    requireDraft(row.content && outlook);
    const content = plainDraft(row.content);
    const claimed = await guarded("create", reference(row), content, row.expires_at, row, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE assignment_drafts SET state='uncertain',content=NULL,
        attempted_at=clock_timestamp() WHERE tenant=$1 AND operation=$2 AND decided_by=$3
        AND state='approved' AND expires_at>clock_timestamp() RETURNING operation`,
        [tenant, operation, actor],
      );
      if (!rows.length) {
        const active = await tx.query(
          "SELECT 1 FROM assignment_drafts WHERE tenant=$1 AND operation=$2 AND attempted_at IS NOT NULL",
          [tenant, operation],
        );
        requireDraft(active.rows.length);
      }
      return rows.length === 1;
    }).catch(async (error) => {
      // A previously denied approval must not revive when access returns.
      // A concurrent claim already marked uncertain must remain reconcilable.
      await db.query(
        `UPDATE assignment_drafts SET state='superseded',content=NULL
        WHERE tenant=$1 AND operation=$2 AND state='approved' AND actor=$3`,
        [tenant, operation, actor],
      );
      throw error;
    });
    if (claimed) {
      try {
        await outlook.create(target(row), content);
      } catch {
        /* The destination may already have accepted it. */
      }
    }
    return inspect(await load(operation));
  }

  async function reconcile(operation: string) {
    return inspect(await load(operation));
  }
  return { discover, propose, preview, submit, execute, reconcile };
}

export type DraftResult = Awaited<ReturnType<ReturnType<typeof draftService>["execute"]>>;
