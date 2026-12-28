import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  expectedMail,
  needsUpload,
  lockMail,
  mailSelection,
  prepareMail,
  type MailSelection,
  type MailDetails,
  type MailReceipt,
  type MailSources,
  type PreparedMail,
} from "./mail.ts";
import { unavailable as noCapability, type CapabilityReport } from "./capabilities.ts";
import type { AssignmentMemory, AssignmentRef, PrivateChat } from "./assignments.ts";
import type { CollaborationOptions, Reader, collaboration } from "./collaboration.ts";
import { evidenceDrives, sourceLock, type Database, type SQL } from "./db.ts";
import { safeUrl } from "./microsoft.ts";
import { isMessageKey, lockMessages } from "./messages.ts";
import { plannedContent, type DraftPlanner } from "./draft-planning.ts";
import { executionLimits, verifiedPages, type RunReport } from "./orchestration.ts";
import { mailAction, mailIntent, type MailAction, type OrchestrationPolicy } from "./planning.ts";
import { runIdentity, verifiedRun, type Turn } from "./runs.ts";
import type { UploadGuard } from "./upload.ts";
import { selection } from "./sources.ts";
import type { Request, Scope } from "./types.ts";

export type MailRecipients = Readonly<{
  to: readonly string[];
  cc?: readonly string[];
  bcc?: readonly string[];
}>;
export type DraftContent = MailRecipients & Readonly<{ subject: string; body: string }>;
export type DraftTarget = Readonly<{ tenant: string; actor: string; mailbox: string; operation: string }>;
export type DraftSnapshot = DraftTarget & {
  messageId: string;
  webLink?: string;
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
export type SentSnapshot = DraftSnapshot & {
  from: string;
  sender: string;
  sentAt: string;
  receipt?: MailReceipt;
};
export type OutlookSendConnector = {
  send: (target: DraftTarget, content: DraftContent, expiresAt: Date) => Promise<void>;
  sendPrepared?: (
    target: DraftTarget,
    content: DraftContent,
    expiresAt: Date,
    prepared: PreparedMail,
  ) => Promise<void>;
  sendLarge?: (
    target: DraftTarget,
    content: DraftContent,
    expiresAt: Date,
    prepared: PreparedMail,
    guard: UploadGuard,
  ) => Promise<void>;
  readSentByOperation: (
    target: DraftTarget,
    attemptedAt: Date,
    messageId?: string,
    expected?: Readonly<MailReceipt>,
  ) => Promise<SentSnapshot | null>;
};
type Source = RunReport["reference"] & { planRevision: number; item?: string };
type Grant = Readonly<{ revision: string; resource: string; mailbox: string }>;
type Phase = "discover" | "compose" | "preview" | "approve" | "reject" | "create" | "verify";
type Authority<P> = (
  chat: PrivateChat,
  phase: P,
  source: Readonly<Source>,
  content: DraftContent | null,
  expiresAt: Date,
  details?: MailDetails,
) => Promise<Grant | null>;
export type DraftOptions = {
  group?: CollaborationOptions;
  outlook?: OutlookDraftConnector;
  authorize: Authority<Phase>;
};
export type SendOptions = {
  outlook: OutlookSendConnector;
  // Creating an intermediate Outlook draft requires its own write permission.
  authorizeUpload?: Authority<"upload">;
  authorizeSend: Authority<Exclude<Phase, "create"> | "send">;
  // Check the precise original, file references and allowed recipients before any read.
  authorizeDelivery?: (
    chat: PrivateChat,
    source: Readonly<Source>,
    mailbox: string,
    recipients: readonly string[],
    selected: MailSelection,
  ) => Promise<boolean>;
};
export type MailOptions =
  | (DraftOptions & { action: "outlook_draft" })
  | (SendOptions & { action: "outlook_send" });
export type DraftPreview = {
  details?: MailDetails;
  action: MailAction;
  operation: string;
  mailbox: string;
  content: DraftContent;
  expiresAt: Date;
};
export type DraftRequest = MailRecipients & {
  delivery?: MailSelection;
  activity: string;
  expiresAt: Date;
};
export type DraftPlan =
  | { state: "pending"; preview: DraftPreview; calls: number }
  | { state: "blocked"; report: RunReport }
  | { state: "budget" | "unavailable" };
type Reservation = { token: string; binding: string };
export type DraftProposal = {
  delivery?: MailSelection;
  intent: string;
  activity: string;
  source: Source;
  content: DraftContent;
  expiresAt: Date;
};
type State = "pending" | "approved" | "rejected" | "superseded" | "uncertain" | "verified" | "changed";
type Row = {
  mail_action: MailAction;
  mail_receipt: MailReceipt | null;
  mail_upload: { stage: "preparing" } | { stage: "draft" | "dispatch"; id: string } | null;
  attempted_at: Date | null;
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
  content: (DraftContent & { delivery?: MailDetails }) | null;
  state: State;
  expires_at: Date;
  message_id: string | null;
  message_version: string | null;
};
type Engine = {
  mailSources: MailSources;
  db: Database;
  scope: Scope;
  sources: string;
  orchestration?: OrchestrationPolicy;
  orchestrate: (memory: AssignmentMemory, ref: RunReport["reference"]) => Promise<RunReport>;
  planDraft?: DraftPlanner;
  generate: (request: Request) => Promise<void>;
  permit: (text: string, kind?: "question" | "page") => Promise<boolean>;
  reopen: Reader["reopen"];
  collaborate: (options: CollaborationOptions) => ReturnType<typeof collaboration>;
};

const unavailable = "Outlook action unavailable. Check permissions and review the current assignment.";
const columns = `mail_action,mail_receipt,mail_upload,attempted_at,operation,actor,conversation,assignment,intent,revision::text,group_version::text,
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
function allRecipients({ to, cc = [], bcc = [] }: MailRecipients) {
  return [...to, ...cc, ...bcc];
}
function recipients({ to, cc = [], bcc = [] }: MailRecipients): MailRecipients {
  requireDraft(Array.isArray(to) && to.length && Array.isArray(cc) && Array.isArray(bcc));
  const unique = new Set<string>();
  for (const address of allRecipients({ to, cc, bcc })) {
    text(address);
    requireDraft(/^[^\s<>@,;:"]+@[^\s<>@,;:"]+$/u.test(address));
    const normalized = address.toLowerCase();
    requireDraft(!unique.has(normalized));
    unique.add(normalized);
  }
  return Object.freeze({
    to: Object.freeze([...to]),
    ...(cc.length ? { cc: Object.freeze([...cc]) } : {}),
    ...(bcc.length ? { bcc: Object.freeze([...bcc]) } : {}),
  });
}

function plainDraft(input: DraftContent): DraftContent {
  requireDraft(
    input && Object.keys(input).every((key) => ["body", "subject", "to", "cc", "bcc"].includes(key)),
  );
  const { subject, body } = input;
  text(subject);
  requireDraft(typeof body === "string");
  const plain = body.replaceAll("\r\n", "\n");
  text(plain.replaceAll("\n", " "));
  return Object.freeze({ ...recipients(input), subject, body: plain });
}

function storedContent(row: Row) {
  requireDraft(row.content);
  const { delivery, ...content } = row.content;
  requireDraft(Boolean(delivery) === Boolean(row.mail_receipt));
  return plainDraft(content);
}

export function draftService(engine: Engine, memory: AssignmentMemory, options: MailOptions) {
  const { db, scope, sources, orchestration, reopen, collaborate } = engine;
  const { action, outlook } = options;
  const sending = action === "outlook_send";
  const approveAction = sending ? "approveSend" : "approveDraft";
  const rejectAction = sending ? "rejectSend" : "rejectDraft";
  const group = sending ? undefined : options.group;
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
    requireDraft(row && row.mail_action === action);
    await memory.resume(row.assignment);
    return row;
  }

  async function grant(
    phase: Phase,
    ref: Source,
    content: DraftContent | null,
    expiresAt: Date,
    row?: Row,
    details = row?.content?.delivery,
  ) {
    const source = Object.freeze({ ...ref });
    const result = sending
      ? await options.authorizeSend(
          chat,
          phase === "create" ? "send" : phase,
          source,
          content,
          new Date(expiresAt),
          details && structuredClone(details),
        )
      : await options.authorize(chat, phase, source, content, new Date(expiresAt));
    requireDraft(result);
    const { revision, mailbox, resource } = result;
    for (const field of [revision, mailbox, resource]) text(field);
    if (sending) recipients({ to: [mailbox] });
    if (row)
      requireDraft(row.policy_revision === revision && row.resource === resource && row.mailbox === mailbox);
    return { revision, mailbox, resource };
  }

  async function permitUpload(
    ref: Source,
    content: DraftContent,
    details: MailDetails,
    expiresAt: Date,
    auth: Grant,
  ) {
    requireDraft(sending && outlook.sendLarge && options.authorizeUpload);
    const grant = await options.authorizeUpload(
      chat,
      "upload",
      Object.freeze({ ...ref }),
      content,
      new Date(expiresAt),
      structuredClone(details),
    );
    requireDraft(
      grant &&
        grant.mailbox === auth.mailbox &&
        grant.resource === auth.resource &&
        grant.revision === auth.revision,
    );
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
      requireDraft(steps);
      return steps;
    }
    const steps = await snapshot(db);
    const fingerprint = digest([signature, ref.planRevision, steps]);
    const keys: string[] = [];
    const passages = new Set<string>();
    for (const step of steps) {
      requireDraft(await turn.allowed(step.question));
      for (const page of await verifiedPages({ reopen }, turn, step, turn.check)) passages.add(page.quote);
      const { evidence, origins, preferred } = step.proof!;
      keys.push(...evidence, ...Object.values(origins), ...preferred);
    }
    await personal.check();
    await turn.checkAudience();
    requireDraft(JSON.stringify(await policy()) === JSON.stringify(approved));
    return {
      fingerprint,
      objective: approved.objectiveVerification,
      identity,
      approved,
      passages: [...passages],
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
        await evidenceDrives(
          tx,
          tenant,
          keys.filter((k) => !isMessageKey(k)),
        );
        await lockMessages(tx, tenant, keys.filter(isMessageKey));
      },
    };
  }

  async function guarded<T>(
    phase: Exclude<Phase, "verify">,
    ref: Source,
    content: DraftContent | null,
    expiresAt: Date,
    row: Row | undefined,
    commit: (
      tx: SQL,
      checked: {
        auth: Grant;
        evidence: string;
        selection: string;
        proof: Awaited<ReturnType<typeof research>>;
        content: DraftContent | null;
        prepared?: PreparedMail;
      },
    ) => Promise<T>,
    delivery?: MailSelection,
  ) {
    requireDraft(
      outlook &&
        (sending
          ? typeof outlook.send === "function" && typeof outlook.readSentByOperation === "function"
          : typeof outlook.create === "function" && typeof outlook.readByOperation === "function"),
    );
    requireDraft(expiresAt instanceof Date && Number.isFinite(expiresAt.getTime()));
    requireDraft((phase === "discover" || phase === "compose") === (content === null));
    if (row) requireDraft(digest(content) === row.fingerprint);
    if (phase === "create") {
      await grant("verify", ref, null, expiresAt, row);
      await grant("approve", ref, content, expiresAt, row);
      await grant("create", ref, content, expiresAt, row);
    }
    const proof = await research(ref);
    if (row) requireDraft(row.evidence_digest === proof.fingerprint);
    if (sending || phase === "compose")
      requireDraft(
        !ref.version && typeof proof.objective === "object" && mailAction(proof.objective) === action,
      );
    if (sending) {
      if (row)
        requireDraft(typeof proof.objective === "object" && mailIntent(proof.objective) === row.intent);
      const intent = proof.personal.brief.interpretation?.intent;
      requireDraft(intent === undefined || intent === "action");
    }
    let prepared: PreparedMail | undefined;
    let access: Grant | undefined;
    const previous = row?.content?.delivery;
    const selected = mailSelection(delivery ?? previous?.selected);
    if (selected && phase !== "reject") {
      requireDraft(
        sending && content && typeof outlook.sendPrepared === "function" && options.authorizeDelivery,
      );
      const grantForRead = await grant("discover", ref, null, expiresAt, row);
      access = grantForRead;
      const addresses = Object.freeze(allRecipients(content));
      const authorise = options.authorizeDelivery;
      const result = await prepareMail(
        db,
        tenant,
        engine.mailSources,
        proof.personal,
        grantForRead.resource,
        grantForRead.mailbox,
        selected,
        content,
        () => authorise(chat, Object.freeze({ ...ref }), grantForRead.mailbox, addresses, selected),
        previous,
      );
      content = plainDraft(result.content);
      prepared = result.prepared;
      if (row)
        requireDraft(
          isDeepStrictEqual(row.mail_receipt, expectedMail(prepared.details)) &&
            digest(content) === row.fingerprint,
        );
    }
    if (content)
      for (const field of [content.subject, content.body, ...allRecipients(content)])
        requireDraft(await proof.personal.allowed(field));
    if (phase === "create") {
      await grant("verify", ref, null, expiresAt, row);
      await grant("approve", ref, content, expiresAt, row);
    }
    if (phase === "compose") {
      await grant("discover", ref, null, expiresAt);
      await grant("verify", ref, null, expiresAt);
      const { brief } = proof.personal;
      for (const passage of proof.passages) requireDraft(await engine.permit(passage, "page"));
      for (const value of [brief.objective, ...brief.constraints, brief.completionCheck]) {
        if (value !== undefined) requireDraft(await engine.permit(value));
      }
      await engine.generate(proof.personal.request);
    }
    const auth = await grant(phase, ref, content, expiresAt, row, prepared?.details);
    if (access) requireDraft(isDeepStrictEqual(auth, access));
    if (prepared && needsUpload(prepared.details)) {
      requireDraft(content);
      await permitUpload(ref, content, prepared.details, expiresAt, auth);
    }
    return db.transaction(async (tx) => {
      await sourceLock(tx, tenant, true);
      await proof.lock(tx);
      const selected = await selection(tx, tenant, "outlook");
      requireDraft(
        selected.resources.includes(auth.resource) && (!row || selected.revision === row.source_revision),
      );
      if (prepared) await lockMail(tx, tenant, prepared.details);
      return commit(tx, {
        auth,
        evidence: proof.fingerprint,
        selection: selected.revision,
        proof,
        content,
        prepared,
      });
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
            summary: sending
              ? "An Outlook email can be proposed for private send approval."
              : "An Outlook draft can be proposed for private approval.",
            next_actions: ["request_approval"],
            artifacts: { sources: ["outlook"], tools: [], procedures: [], actions: [action] },
          };
        },
      );
    } catch {
      return noCapability();
    }
  }

  // Keep the private action stage outside the evidence graph. A dependency,
  // helper or background refresh cannot turn a model proposal into a write.
  async function plan(reference: AssignmentRef, input: DraftRequest): Promise<DraftPlan> {
    const { id, revision } = reference;
    const { activity, to, cc, bcc, expiresAt, delivery: requested } = structuredClone(input);
    const planner = engine.planDraft;
    try {
      const delivery = mailSelection(requested);
      if (delivery) requireDraft(sending && options.authorizeDelivery && outlook?.sendPrepared);
      requireDraft(
        planner && outlook && !group && expiresAt instanceof Date && expiresAt.getTime() > Date.now(),
      );
      text(activity);
      const envelope = recipients({ to, cc, bcc });
      const personal = await memory.orchestration(scope, { id, revision });
      for (const address of allRecipients(envelope)) requireDraft(await personal.allowed(address));
      const report = await engine.orchestrate(memory, { id, revision });
      if (
        report.reference.id !== id ||
        report.reference.revision !== revision ||
        report.humanInput ||
        report.status !== "verified" ||
        report.completion?.status !== "destination_required"
      )
        return { state: "blocked", report };
      const source = { id, revision, planRevision: report.planRevision };
      const reserved = await guarded(
        "compose",
        source,
        null,
        expiresAt,
        undefined,
        async (tx, { auth, evidence, selection, proof }) => {
          requireDraft(typeof proof.objective === "object");
          const intent = mailIntent(proof.objective);
          const {
            rows: [previous],
          } = await tx.query<Row & { activity: string }>(
            `SELECT ${columns},activity FROM assignment_drafts WHERE tenant=$1 AND assignment=$2
            AND (activity=$3 OR intent=$4 AND state NOT IN ('rejected','superseded')) ORDER BY (activity=$3) DESC FOR UPDATE`,
            [tenant, id, activity, intent],
          );
          requireDraft(!previous || previous.mail_action === action);
          if (
            previous &&
            previous.activity !== activity &&
            (previous.state === "pending" || previous.state === "approved") &&
            previous.actor === actor &&
            previous.conversation === conversation &&
            previous.group_version === "0" &&
            (previous.revision !== revision ||
              previous.plan_revision !== source.planRevision ||
              previous.expires_at.getTime() <= Date.now())
          ) {
            // Corrections require a fresh private review. A started write always
            // retains the logical intent, even if its outcome is uncertain.
            await tx.query(
              "UPDATE assignment_drafts SET state='superseded',content=NULL WHERE tenant=$1 AND operation=$2",
              [tenant, previous.operation],
            );
          } else if (previous) {
            requireDraft(
              previous.state === "pending" &&
                previous.intent === intent &&
                previous.activity === activity &&
                previous.revision === revision &&
                previous.plan_revision === source.planRevision &&
                previous.evidence_digest === evidence &&
                previous.expires_at.getTime() === expiresAt.getTime() &&
                isDeepStrictEqual(previous.content?.delivery?.selected, delivery) &&
                previous.content &&
                isDeepStrictEqual(recipients(previous.content), envelope),
            );
            return { existing: previous.operation } as const;
          }
          const {
            rows: [lease],
          } = await tx.query<{ token: string; calls: number }>(
            `UPDATE assignment_runs SET calls=calls+1,draft_token=gen_random_uuid(),draft_until=least($6::timestamptz,clock_timestamp()+interval '5 minutes')
           WHERE tenant=$1 AND assignment=$2 AND signature=$3 AND actor=$4 AND calls<$5
            AND group_version=0 AND attempt IS NULL AND (draft_until IS NULL OR draft_until<=clock_timestamp())
            AND $6::timestamptz>clock_timestamp() RETURNING draft_token AS token,calls`,
            [tenant, id, proof.identity.signature, actor, proof.approved.maxModelCalls, expiresAt],
          );
          if (!lease)
            return {
              blocked: report.calls >= proof.approved.maxModelCalls ? "budget" : "unavailable",
            } as const;
          return { lease, intent, auth, binding: digest([auth, evidence, selection]), proof } as const;
        },
      );
      if (reserved.existing)
        return { state: "pending", preview: await preview(reserved.existing), calls: report.calls };
      if (!reserved.lease) return { state: reserved.blocked ?? "unavailable" };
      const { lease, intent, auth, proof, binding } = reserved;
      try {
        const recheck = async () => {
          await proof.personal.check();
          requireDraft(digest(await grant("compose", source, null, expiresAt)) === digest(auth));
          await engine.generate(proof.personal.request);
          requireDraft(expiresAt.getTime() > Date.now());
        };
        await recheck();
        const content = plannedContent(
          await planner(
            structuredClone(proof.personal.brief),
            [...proof.passages],
            action,
            delivery
              ? { kind: delivery.thread?.kind ?? "new", files: delivery.attachments?.length ?? 0 }
              : undefined,
          ),
          proof.passages,
          action,
        );
        requireDraft(
          content && (await engine.permit(content.subject)) && (await engine.permit(content.body)),
        );
        await recheck();
        const preview = await saveDraft(
          { activity, intent, source, expiresAt, content: { ...envelope, ...content }, delivery },
          { token: lease.token, binding },
        );
        return { state: "pending", preview, calls: lease.calls };
      } finally {
        await db.query(
          "UPDATE assignment_runs SET draft_token=NULL,draft_until=NULL WHERE tenant=$1 AND assignment=$2 AND draft_token=$3",
          [tenant, id, lease.token],
        );
      }
    } catch {
      return { state: "unavailable" };
    }
  }

  function propose(value: DraftProposal) {
    return saveDraft(value);
  }
  async function saveDraft(value: DraftProposal, reservation?: Reservation): Promise<DraftPreview> {
    const { source: ref, activity, intent, expiresAt, content: raw, delivery } = structuredClone(value);
    text(activity);
    text(intent);
    return guarded(
      "preview",
      ref,
      plainDraft(raw),
      expiresAt,
      undefined,
      async (tx, { auth, evidence, selection: source, proof, content, prepared }) => {
        requireDraft(content);
        const details = prepared?.details;
        const fingerprint = digest(content);
        if (sending)
          requireDraft(typeof proof.objective === "object" && mailIntent(proof.objective) === intent);
        if (reservation) {
          requireDraft(reservation.binding === digest([auth, evidence, source]));
          const { rows } = await tx.query(
            `UPDATE assignment_runs SET draft_token=NULL,draft_until=NULL
          WHERE tenant=$1 AND assignment=$2 AND signature=$3 AND draft_token=$4 AND draft_until>clock_timestamp()
          RETURNING assignment`,
            [tenant, ref.id, proof.identity.signature, reservation.token],
          );
          requireDraft(rows.length === 1);
        }
        const {
          rows: [existing],
        } = await tx.query<Row & { intent: string }>(
          `
        SELECT ${columns} FROM assignment_drafts WHERE tenant=$1 AND assignment=$2 AND activity=$3 FOR UPDATE`,
          [tenant, ref.id, activity],
        );
        if (existing) {
          requireDraft(
            existing.mail_action === action &&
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
              isDeepStrictEqual(existing.content?.delivery, details) &&
              existing.fingerprint === fingerprint &&
              existing.evidence_digest === evidence &&
              existing.mailbox === auth.mailbox &&
              existing.source_revision === source &&
              existing.resource === auth.resource &&
              existing.policy_revision === auth.revision,
          );
          return {
            action,
            ...(details ? { details } : {}),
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
        } = await tx.query<{ state: State; mail_action: MailAction }>(
          `SELECT state,mail_action FROM assignment_drafts
        WHERE tenant=$1 AND assignment=$2 AND intent=$3 AND state NOT IN ('rejected','superseded') FOR UPDATE`,
          key,
        );
        if (reservation) requireDraft(!previous);
        requireDraft(!previous || previous.mail_action === action);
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
         mailbox,content,fingerprint,expires_at,mail_action,mail_receipt)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20::jsonb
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
            JSON.stringify({ ...content, delivery: details }),
            fingerprint,
            expiresAt,
            action,
            details ? JSON.stringify(expectedMail(details)) : null,
          ],
        );
        requireDraft(saved);
        return {
          action,
          operation: saved.operation,
          mailbox: auth.mailbox,
          content,
          expiresAt,
          ...(details ? { details } : {}),
        };
      },
      delivery,
    );
  }

  async function preview(operation: string): Promise<DraftPreview> {
    const row = await load(operation);
    requireDraft(row.state === "pending" && row.content);
    const content = storedContent(row);
    const details = row.content.delivery;
    return guarded("preview", reference(row), content, row.expires_at, row, async (tx) => {
      const { rows } = await tx.query(
        `SELECT 1 FROM assignment_drafts WHERE tenant=$1 AND operation=$2
        AND state='pending' AND expires_at>clock_timestamp()`,
        [tenant, operation],
      );
      requireDraft(rows.length);
      return {
        action,
        operation,
        mailbox: row.mailbox,
        content,
        expiresAt: row.expires_at,
        ...(details ? { details } : {}),
      };
    });
  }

  async function submit(data: unknown) {
    requireDraft(
      data && typeof data === "object" && Object.keys(data).sort().join(",") === "action,operation",
    );
    const { action, operation } = data as Record<string, unknown>;
    requireDraft(action === approveAction || action === rejectAction);
    text(operation);
    const row = await load(operation);
    const accept = action === approveAction;
    const state = accept ? "approved" : "rejected";
    if (row.state === "rejected" && !accept) return { operation, state } as const;
    requireDraft((row.state === "pending" || (accept && row.state === "approved")) && row.content);
    return guarded(
      accept ? "approve" : "reject",
      reference(row),
      storedContent(row),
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

  function unresolved(operation: string, uploadPending = false) {
    return {
      status: "warning",
      state: "uncertain",
      action,
      ...(uploadPending ? { uploadPending: true } : {}),
      summary: uploadPending
        ? "Upload unconfirmed. Check Outlook Drafts before starting again."
        : sending
          ? "Sending is unconfirmed. Check Sent Items before taking any further action."
          : "The draft could not be confirmed.",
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
    const upload = row.mail_upload;
    if (upload && (upload.stage !== "dispatch" || !upload.id)) return unresolved(operation, true);
    let found: DraftSnapshot | null;
    try {
      if (sending) {
        requireDraft(row.attempted_at);
        const sent = await outlook.readSentByOperation(
          target(row),
          row.attempted_at,
          row.message_id ?? upload?.id,
          row.mail_receipt ? Object.freeze({ ...row.mail_receipt }) : undefined,
        );
        if (
          !sent ||
          (upload && sent.messageId !== upload.id) ||
          sent.from.toLowerCase() !== row.mailbox.toLowerCase() ||
          sent.sender.toLowerCase() !== row.mailbox.toLowerCase() ||
          !Number.isFinite(Date.parse(sent.sentAt))
        )
          return unresolved(operation);
        found = sent;
      } else found = await outlook.readByOperation(target(row));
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
        found.isDraft === !sending &&
        found.hasAttachments === Boolean(row.mail_receipt?.count) &&
        (!row.mail_receipt || isDeepStrictEqual((found as SentSnapshot).receipt, row.mail_receipt)) &&
        Array.isArray(found.cc) &&
        Array.isArray(found.bcc) &&
        digest(plainDraft({ ...found.content, cc: found.cc, bcc: found.bcc })) === row.fingerprint;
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
        action,
        summary: sending
          ? "The Sent Items copy differs from the approval. Review it in Outlook."
          : "The saved draft differs from the approval.",
        next_actions: ["review_in_outlook"],
        artifacts: { operation },
      } as const;
    // A historical receipt can resolve a lost response but cannot complete a
    // newer assignment or restore withdrawn evidence.
    let valid = false;
    let objectiveMatched = false;
    let webLink: string | undefined;
    try {
      const proof = await research(ref);
      valid = proof.fingerprint === row.evidence_digest;
      if (valid && found.webLink && (await proof.personal.allowed(found.webLink)) === true)
        webLink = safeUrl(found.webLink, "outlook");
      objectiveMatched =
        typeof proof.objective === "object" &&
        mailAction(proof.objective) === action &&
        mailIntent(proof.objective) === row.intent;
    } catch {
      valid = false;
    }
    if (!valid)
      return {
        status: "warning",
        state: "stale",
        action,
        summary: sending
          ? "The original email was found in Sent Items. Recheck the assignment."
          : "The original draft was found. Recheck the assignment.",
        next_actions: ["review_assignment"],
        artifacts: { operation },
      } as const;
    await allowed();
    return {
      status: "success",
      state: "verified",
      action,
      summary: sending
        ? "Outlook confirmed the approved email in Sent Items. Recipient delivery is unconfirmed."
        : "Outlook confirmed the approved draft.",
      ...(objectiveMatched
        ? { completion: { status: "verified", target: action, reference: ref } as const }
        : {}),
      next_actions: [],
      artifacts: {
        operation,
        messageId: found.messageId,
        version: found.version,
        ...(webLink ? { webLink } : {}),
      },
    } as const;
  }

  function uploadGuard(row: Row, content: DraftContent, details: MailDetails): UploadGuard {
    const ref = reference(row);
    const { operation, expires_at: expiresAt } = row;
    // Persist only an immutable Outlook ID and the phase. A duplicate approval
    // may inspect this operation but must never resume or repeat a write.
    return {
      async check() {
        requireDraft(sending && options.authorizeDelivery && expiresAt.getTime() > Date.now());
        const turn = await memory.orchestration(scope, ref);
        await turn.check();
        await grant("verify", ref, null, expiresAt, row);
        await grant("approve", ref, content, expiresAt, row);
        const auth = await grant("create", ref, content, expiresAt, row);
        await permitUpload(ref, content, details, expiresAt, auth);
        requireDraft(
          (await options.authorizeDelivery(
            chat,
            Object.freeze({ ...ref }),
            row.mailbox,
            Object.freeze(allRecipients(content)),
            details.selected,
          )) === true,
        );
        const selected = await selection(db, tenant, "outlook");
        requireDraft(selected.revision === row.source_revision && selected.resources.includes(row.resource));
        await lockMail(db, tenant, details);
      },
      async created(id) {
        text(id);
        const { rows } = await db.query(
          `UPDATE assignment_drafts SET mail_upload=$3::jsonb
          WHERE tenant=$1 AND operation=$2 AND state='uncertain' AND mail_upload->>'stage'='preparing'
          RETURNING operation`,
          [tenant, operation, JSON.stringify({ stage: "draft", id })],
        );
        requireDraft(rows.length === 1);
      },
      async dispatch(id) {
        // Re-fetch sources, bytes and permissions after the transfer. No
        // database transaction or lock stays open during Graph requests.
        await guarded("create", ref, content, expiresAt, row, async (tx) => {
          const { rows } = await tx.query(
            `UPDATE assignment_drafts SET mail_upload=$3::jsonb
            WHERE tenant=$1 AND operation=$2 AND state='uncertain' AND mail_upload->>'stage'='draft'
            AND mail_upload->>'id'=$4 AND expires_at>clock_timestamp() RETURNING operation`,
            [tenant, operation, JSON.stringify({ stage: "dispatch", id }), id],
          );
          requireDraft(rows.length === 1);
        });
      },
    };
  }

  async function execute(operation: string) {
    const row = await load(operation);
    if (row.state !== "approved") return inspect(row);
    requireDraft(row.content && outlook);
    const content = storedContent(row);
    const claimed = await guarded(
      "create",
      reference(row),
      content,
      row.expires_at,
      row,
      async (tx, { prepared }) => {
        const { rows } = await tx.query(
          `UPDATE assignment_drafts SET state='uncertain',content=NULL,mail_upload=$5::jsonb,
        attempted_at=clock_timestamp() WHERE tenant=$1 AND operation=$2 AND decided_by=$3
        AND state='approved' AND mail_action=$4 AND expires_at>clock_timestamp() RETURNING operation`,
          [
            tenant,
            operation,
            actor,
            action,
            prepared && needsUpload(prepared.details) ? JSON.stringify({ stage: "preparing" }) : null,
          ],
        );
        if (!rows.length) {
          const active = await tx.query(
            "SELECT 1 FROM assignment_drafts WHERE tenant=$1 AND operation=$2 AND attempted_at IS NOT NULL",
            [tenant, operation],
          );
          requireDraft(active.rows.length);
        }
        return rows.length === 1 ? { prepared } : null;
      },
    ).catch(async (error) => {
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
        if (sending && claimed.prepared && needsUpload(claimed.prepared.details))
          await outlook.sendLarge!(
            target(row),
            content,
            new Date(row.expires_at),
            claimed.prepared,
            uploadGuard(row, content, claimed.prepared.details),
          );
        else if (sending && claimed.prepared)
          await outlook.sendPrepared!(target(row), content, new Date(row.expires_at), claimed.prepared);
        else if (sending) await outlook.send(target(row), content, new Date(row.expires_at));
        else await outlook.create(target(row), content);
      } catch {
        /* The destination may already have accepted it. */
      }
    }
    return inspect(await load(operation));
  }

  async function reconcile(operation: string) {
    return inspect(await load(operation));
  }
  async function decide(data: unknown) {
    // A redelivered approval may only observe a previously attempted write.
    if (data && typeof data === "object" && Object.keys(data).sort().join(",") === "action,operation") {
      const { action, operation } = data as Record<string, unknown>;
      if (action === approveAction && typeof operation === "string") {
        const row = await load(operation);
        if (["uncertain", "verified", "changed"].includes(row.state)) return inspect(row);
      }
    }
    const decision = await submit(data);
    return decision.state === "approved"
      ? execute(decision.operation)
      : { state: "rejected" as const, operation: decision.operation };
  }

  return { discover, plan, propose, preview, submit, decide, execute, reconcile };
}

export type DraftResult = Awaited<ReturnType<ReturnType<typeof draftService>["execute"]>>;
