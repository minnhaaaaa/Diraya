import { createHash } from "node:crypto";
import type { AssignmentRef, PrivateChat } from "./assignments.ts";
import type { Answer, Citation } from "./index.ts";
import { evidenceDrives, sourceLock, type Database, type SQL } from "./db.ts";
import { isMessageKey, lockMessages } from "./messages.ts";
import { mailShortlist } from "./mail-search.ts";
import { readMessages } from "./connected.ts";
import { readableText } from "./ranking.ts";
import {
  canChange,
  isWorkChange,
  progress,
  saveWork,
  visibleWork,
  workChange,
  type WorkChange,
  type Activity,
} from "./progress.ts";
import type { Request } from "./types.ts";
import { consumeInput, type InputClaim, type InputService } from "./clarifications.ts";
import type { Decide } from "./runs.ts";
import type { Orchestrate } from "./orchestration.ts";
import type { Discover } from "./capabilities.ts";
import type { ActiveSpecialists } from "./specialists.ts";

type Chat = PrivateChat & { kind: "personal" | "group" };
export type Roster = (
  where: Readonly<{ tenant: string; actor: string; destination: string }>,
) => Promise<readonly string[]>;
export type SharedRef = Readonly<AssignmentRef & { version: string }>;
type Status = "active" | "paused" | "cancelled";
export type SharedChange =
  | WorkChange
  | { kind: "pause" | "resume" | "cancel" | "takeover" }
  | { kind: "handoff"; to: string }
  | { kind: "publish" | "withdraw"; finding: string };

type Audience = Readonly<{
  destination: string;
  audience: readonly string[];
}>;
type Access = SharedRef &
  Audience &
  Readonly<{
    chat: Chat;
    action: "invite" | "read" | "ask" | "propose" | "orchestrate" | SharedChange["kind"];
    lead: string;
    target?: string;
    report?: "working" | "blocked" | "done";
  }>;

type Mailbox = "outlook" | "gmail";
type MailSpan = { source: Mailbox; at: number; length: number };
export type CollaborationOptions = {
  // This authority is independent of membership. Check the original employee's
  // right to share this exact excerpt with every current reader, on every read.
  authorizeMailbox?: (
    access: Access,
    selection: Readonly<{
      contributor: string;
      source: Mailbox;
      phase: "search" | "reopen" | "disclose";
      message?: string;
      excerpt?: string;
    }>,
  ) => Promise<boolean>;
  chat: Chat;
  // Host resolves current eligibility, assignment and source disclosure policy.
  // Only an explicit internal check may use a cheaper enrolment lookup.
  // The default, including callers outside this module, is a live decision.
  authorize: (access: Access, phase?: "internal" | "live") => Promise<boolean>;
  allowText: (access: Access, text: string) => Promise<boolean>;
  members: Roster;
};

export type EvidenceKeys = {
  evidence: string[];
  origins: Record<string, string>;
  preferred: string[];
};
export type AnswerReceipt = EvidenceKeys & {
  audit?: import("./types.ts").QuestionAudit;
  // One private message may defer its post-model check to collection.
  // This in-memory passage must never become part of the saved proof.
  pendingConfirmation?: Passage;
  directSource?: "teams" | "teamsChannels" | "teamsMeetings" | "outlook" | "gmail";
  check: () => Promise<void>;
  checkAudience?: () => Promise<void>;
  reserveModel?: () => Promise<void>;
  beforeDisclosure?: () => Promise<void>;
  directPage?: {
    objective: string;
    checkAudience: () => Promise<void>;
    confirm: (id: string, page: Passage, phase: "model" | "delivery") => Promise<void>;
  };
  focus?: Map<string, Passage>;
  evidenceChanged?: boolean;
  needsEvidence?: boolean;
};
export type Passage = Citation & {
  quote: string;
  schedule?: { start: number; end: number };
};
export type Reader = {
  semantic?: (request: Request, question: string, texts: string[], check: () => Promise<void>) => Promise<number[]>;
  mailbox?: (
    request: Request,
    source: Mailbox,
    query: string,
    check: () => Promise<void>,
    recent?: boolean,
    before?: string,
  ) => Promise<Map<string, Passage>>;
  discover?: Discover;
  activeSpecialists?: ActiveSpecialists;
  orchestrate?: Orchestrate;
  input?: InputService;
  answer: (request: Request, question: string, receipt: AnswerReceipt) => Promise<Answer>;
  reopen: (
    request: Request,
    objective: string,
    proof: EvidenceKeys,
    check: () => Promise<void>,
  ) => Promise<Passage[]>;
};

type Group = SharedRef &
  Audience & { objective: string; purpose: string; lead: string; status: Status; updatedAt: Date };
type Proposal = Audience & SharedRef & { objective: string; lead: string; status: Status };
type Proof = {
  passage: string;
  origin: string | null;
  preferred: string[];
  actor?: string;
  mail_excerpt?: MailSpan | null;
};
type Finding = Proof & { id: string; actor: string; fingerprint: string; sharedAt: Date };
type SharedFinding = { id: string; actor: string; sharedAt: Date; citation: Passage };
const unavailable = "Collaboration unavailable";
const live = "(a.expires_at IS NULL OR a.expires_at>clock_timestamp())";
const assignment = `assignments a JOIN assignment_revisions r ON
  r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision`;
const currentGroup = `${assignment} JOIN assignment_groups g ON
  g.tenant=a.tenant AND g.assignment=a.id AND g.revision=a.revision`;

function requireAccess(condition: unknown): asserts condition {
  if (!condition) throw new Error(unavailable);
}
function valid(id: unknown): asserts id is string {
  requireAccess(typeof id === "string" && id.trim() && !id.includes("\0"));
}
function sorted(values: readonly string[]) {
  requireAccess(Array.isArray(values));
  const ids = [...values].sort();
  for (const id of ids) valid(id);
  requireAccess(ids.length >= 2 && new Set(ids).size === ids.length);
  return Object.freeze(ids);
}
const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const refOf = ({ id, revision, version }: SharedRef): SharedRef => ({ id, revision, version });
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A new instance is bound to one authenticated Teams activity. A caller
// never supplies the audience of a question or the text of a finding.
export function collaboration(db: Database, tenant: string, reader: Reader, options: CollaborationOptions) {
  const { actor, conversation, kind } = options.chat;
  requireAccess(options.chat.tenant === tenant && (kind === "group" || kind === "personal"));
  valid(actor);
  valid(conversation);
  const chat = Object.freeze({ tenant, actor, conversation, kind });
  const { authorize, allowText, members } = options;

  function access(
    group: Proposal,
    action: Access["action"],
    target?: string,
    report?: Access["report"],
  ): Access {
    const { destination, audience, lead } = group;
    return Object.freeze({ ...refOf(group), chat, destination, audience, lead, action, target, report });
  }

  function readAccess(a: Access): Access {
    return Object.freeze({ ...a, action: "read", target: undefined, report: undefined });
  }

  async function guard(a: Access, phase: "internal" | "live" = "live") {
    if (a.action === "ask") {
      // Both policies must approve. They may share the same live directory
      // lookup without reusing either decision on the next check.
      const [read, ask] = await Promise.all([authorize(readAccess(a), phase), authorize(a, phase)]);
      requireAccess(read === true && ask === true);
      return;
    }
    if (a.action !== "invite" && a.action !== "read")
      requireAccess((await authorize(readAccess(a), phase)) === true);
    requireAccess((await authorize(a, phase)) === true);
  }

  async function screened(a: Access, value: string) {
    for (const text of new Set([value, readableText(value)])) {
      if (!text.trim() || (await allowText(a, text)) !== true) return false;
      // Permission to edit cannot unhide an item withheld from the summary.
      if (a.action !== "invite" && a.action !== "read" && (await allowText(readAccess(a), text)) !== true)
        return false;
    }
    return true;
  }

  async function verify(group: Proposal, a: Access) {
    // The roster grant independently checks the sender. Revalidate all
    // readers live after matching the exact roster, before releasing anything.
    await guard(a, "internal");
    const roster = sorted(await members({ tenant, actor, destination: a.destination }));
    requireAccess(same(roster, a.audience));
    requireAccess(await screened(a, group.objective));
    await guard(a);
  }

  // Only the owner in the original personal chat may propose an audience.
  // Deliberately omit the private question, constraints, waiting reason and history.
  async function proposal(
    ref: AssignmentRef,
    destination: string,
    people: readonly string[],
  ): Promise<Proposal> {
    requireAccess(kind === "personal" && destination !== conversation);
    valid(destination);
    const audience = sorted(people);
    requireAccess(audience.includes(actor));
    const { rows } = await db.query<{
      objective: string;
      version: string;
      lead: string | null;
      status: Status | null;
    }>(
      `SELECT coalesce(CASE WHEN g.revision=a.revision AND g.destination=$6 AND g.audience=$7::text[]
         THEN g.shared_objective END,r.objective) AS objective,coalesce(g.version,0)::text AS version,g.lead,g.status
        FROM ${assignment} LEFT JOIN assignment_groups g ON g.tenant=a.tenant AND g.assignment=a.id
        WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3 AND a.owner_id=$4 AND a.conversation=$5 AND ${live}`,
      [tenant, ref.id, ref.revision, actor, conversation, destination, audience],
    );
    const row = rows[0];
    requireAccess(row && row.status !== "cancelled");
    const result = {
      id: ref.id,
      revision: ref.revision,
      version: row.version,
      destination,
      audience,
      objective: row.objective,
      lead: row.lead && audience.includes(row.lead) ? row.lead : actor,
      status: row.status ?? ("active" as const),
    };
    await verify(result, access(result, "invite"));
    return result;
  }

  async function preview({ id, revision }: AssignmentRef, destination: string, people: readonly string[]) {
    const group = await proposal({ id, revision }, destination, people);
    const { rows } = await db.query<{ token: string; expiresAt: Date }>(
      `INSERT INTO assignment_invitations(tenant,assignment,revision,version,destination,audience)
       SELECT a.tenant,a.id,a.revision,$4,$5,$6 FROM assignments a
       WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3 AND ${live}
       ON CONFLICT (tenant,assignment) DO UPDATE SET token=excluded.token,revision=excluded.revision,
       version=excluded.version,destination=excluded.destination,audience=excluded.audience,expires_at=excluded.expires_at
       RETURNING token,expires_at AS "expiresAt"`,
      [tenant, id, revision, group.version, destination, group.audience],
    );
    requireAccess(rows[0]);
    return { ...group, ...rows[0] };
  }

  // Acquire the assignment row before any group write. No directory, source
  // or model request runs inside the transaction.
  async function lock(tx: SQL, ref: SharedRef) {
    const { rows } = await tx.query(
      `SELECT a.id FROM assignments a
      WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3 AND ${live} FOR UPDATE`,
      [tenant, ref.id, ref.revision],
    );
    requireAccess(rows.length);
  }

  async function confirm(token: string): Promise<SharedRef> {
    valid(token);
    requireAccess(kind === "personal");
    const { rows } = await db.query<SharedRef & Audience>(
      `SELECT assignment AS id,revision::text,version::text,destination,audience FROM assignment_invitations
        WHERE tenant=$1 AND token::text=$2 AND expires_at>clock_timestamp()`,
      [tenant, token],
    );
    const pending = rows[0];
    requireAccess(pending);
    const group = await proposal(pending, pending.destination, pending.audience);
    requireAccess(group.version === pending.version);
    return db.transaction(async (tx) => {
      await sourceLock(tx, tenant, true);
      await lock(tx, group);
      const consumed = await tx.query(
        `DELETE FROM assignment_invitations WHERE tenant=$1 AND token::text=$2
        AND expires_at>clock_timestamp() RETURNING assignment`,
        [tenant, token],
      );
      requireAccess(consumed.rows.length);
      const unchanged = await tx.query(
        `SELECT 1 FROM assignment_groups WHERE tenant=$1 AND assignment=$2 AND revision=$3
          AND version=$4 AND destination=$5 AND audience=$6`,
        [tenant, group.id, group.revision, group.version, group.destination, group.audience],
      );
      if (unchanged.rows.length) return refOf(group);
      const result = await tx.query<SharedRef>(
        `
        INSERT INTO assignment_groups(tenant,assignment,revision,version,destination,audience,lead,status)
        VALUES($1,$2,$3,1,$4,$5,$6,$7)
        ON CONFLICT (tenant,assignment) DO UPDATE SET revision=excluded.revision,
          destination=excluded.destination,audience=excluded.audience,lead=excluded.lead,
          shared_objective=NULL,status=excluded.status,version=assignment_groups.version+1,updated_at=clock_timestamp()
          WHERE assignment_groups.version=$8
        RETURNING assignment AS id,revision::text,version::text`,
        [
          tenant,
          group.id,
          group.revision,
          group.destination,
          group.audience,
          group.lead,
          group.status,
          group.version,
        ],
      );
      requireAccess(result.rows[0]);
      // An earlier audience's approval never travels to a new chat.
      await tx.query("DELETE FROM assignment_work WHERE tenant=$1 AND assignment=$2", [tenant, group.id]);
      await tx.query(
        `UPDATE assignment_group_events SET summary_action=NULL,work_id=NULL,history=NULL
        WHERE tenant=$1 AND assignment=$2 AND (summary_action IS NOT NULL OR history IS NOT NULL)`,
        [tenant, group.id],
      );
      await tx.query("DELETE FROM assignment_findings WHERE tenant=$1 AND assignment=$2", [tenant, group.id]);
      await tx.query(
        `INSERT INTO assignment_group_events(tenant,assignment,actor,activity,action,version,fingerprint,history)
         VALUES($1,$2,$3,$4,'start',$5,$6,$7)`,
        [tenant, group.id, actor, JSON.stringify(["start", token]), result.rows[0].version,
         fingerprint(group.objective), JSON.stringify({ text: group.objective })]);
      return result.rows[0];
    });
  }

  async function session(
    id: string,
    action: Access["action"],
    ref?: SharedRef,
    target?: string,
    report?: Access["report"],
  ) {
    valid(id);
    const { rows } = await db.query<Group>(
      `SELECT a.id,a.revision::text,g.version::text,g.destination,g.audience,g.lead,
        g.status,g.updated_at AS "updatedAt",coalesce(g.shared_objective,r.objective) AS objective,r.purpose
       FROM ${currentGroup} WHERE a.tenant=$1 AND a.id=$2 AND $3=ANY(g.audience)
          AND ($4 OR g.destination=$5) AND ${live}`,
      [tenant, id, actor, kind === "personal", conversation],
    );
    const group = rows[0];
    requireAccess(group);
    if (ref) requireAccess(group.revision === ref.revision && group.version === ref.version);
    Object.freeze(group.audience);
    const a = access(group, action, target, report);
    const check = async () => {
      await guard(a, "internal");
      if (action === "propose" || action === "orchestrate") await guard(access(group, "ask"));
      const current = await db.query(
        `SELECT 1 FROM ${currentGroup} WHERE a.tenant=$1 AND a.id=$2
        AND a.revision=$3 AND g.version=$4 AND ${live}`,
        [tenant, id, group.revision, group.version],
      );
      requireAccess(current.rows.length);
    };
    const checkAudience = async () => {
      await verify(group, a);
      await check();
    };
    await checkAudience();
    const makeRequest = (shared: boolean): Request =>
      Object.freeze({
        actor,
        assignment: id,
        assignmentRevision: group.revision,
        audience: shared ? group.audience : Object.freeze([actor]),
        purpose: group.purpose,
      });
    const personal = makeRequest(false);
    const request = (shared: boolean) => shared ? makeRequest(true) : personal;
    return { group, a, check, checkAudience, request };
  }

  type Session = Awaited<ReturnType<typeof session>>;

  async function mailboxAccess(
    s: Session,
    contributor: string,
    source: Mailbox,
    phase: "search" | "reopen" | "disclose",
    message?: string,
    excerpt?: string,
  ) {
    requireAccess(s.group.audience.includes(contributor) && (source === "gmail" || source === "outlook"));
    requireAccess(
      (await options.authorizeMailbox?.(
        s.a,
        Object.freeze({ contributor, source, phase, message, excerpt }),
      )) === true,
    );
  }
  async function discloseMail(s: Session, proof: Proof): Promise<Passage | undefined> {
    const span = proof.mail_excerpt,
      contributor = proof.actor;
    if (!span || !contributor || !isMessageKey(proof.passage)) return;
    const { source, at, length } = span;
    requireAccess(Number.isSafeInteger(at) && at >= 0 && Number.isSafeInteger(length) && length > 0);
    const check = async () => {
      await s.checkAudience();
      await mailboxAccess(s, contributor, source, "reopen", proof.passage);
    };
    const request = Object.freeze({
      ...s.request(false),
      actor: contributor,
      audience: Object.freeze([contributor]),
    });
    await check();
    const [page] = await reader.reopen(
      request,
      s.group.objective,
      { evidence: [proof.passage], origins: {}, preferred: [] },
      check,
    );
    if (!page || page.source !== source || page.attachment || at + length > page.quote.length) return;
    const quote = page.quote.slice(at, at + length);
    if (!(await screened(s.a, quote))) return;
    await mailboxAccess(s, contributor, source, "disclose", proof.passage, quote);
    await s.checkAudience();
    // Group views contain no private deep link, subject, message ID or sender.
    return { sharedExcerpt: true, title: "", url: "", version: "", quote, page: 1, partial: true };
  }
  async function disclose(s: Session, proof: Proof) {
    if (proof.mail_excerpt || isMessageKey(proof.passage))
      return discloseMail(s, proof).catch(() => undefined);
    const keys = {
      evidence: [proof.passage],
      origins: proof.origin ? { [proof.passage]: proof.origin } : {},
      preferred: proof.preferred,
    };
    const [page] = await reader.reopen(s.request(true), s.group.objective, keys, s.check);
    return page && screenPage(s, page);
  }

  async function screenPage(s: Session, page: Passage) {
    const fields = [page.quote, page.title, page.url];
    if (page.via) fields.push(page.via.source.title, page.via.source.url, page.via.recordId);
    for (const field of fields) if (!(await screened(s.a, field))) return;
    return page;
  }

  async function* visibleFindings(s: Session, ids?: string[]) {
    if (s.group.status === "cancelled") return;
    const { rows } = await db.query<Finding>(
      `SELECT id,actor,passage,origin,preferred,mail_excerpt,fingerprint,shared_at AS "sharedAt" FROM assignment_findings
       WHERE tenant=$1 AND assignment=$2 AND shared_at IS NOT NULL
         AND ($3::uuid[] IS NULL OR id=ANY($3)) ORDER BY shared_at,id`,
      [tenant, s.group.id, ids ?? null],
    );
    for (const finding of rows) {
      const citation = await disclose(s, finding);
      if (citation && fingerprint(citation) === finding.fingerprint) yield { finding, citation };
    }
  }

  async function sharedWork(s: Session) {
    const { group } = s;
    const findings: SharedFinding[] = [];
    for await (const { finding, citation } of visibleFindings(s))
      findings.push({ id: finding.id, actor: finding.actor, sharedAt: finding.sharedAt, citation });
    const available = new Set(findings.map((f) => f.id));
    const items = await visibleWork(db, tenant, group.id, available, (text) => screened(s.a, text));
    return { findings, available, items };
  }

  async function summary(id: string) {
    const s = await session(id, "read");
    const { findings, items } = await sharedWork(s);
    const changes = await progress(db, tenant, id, items);
    await s.checkAudience();
    const { purpose: _, ...shared } = s.group;
    return { ...shared, findings, ...changes };
  }

  // The authenticated host supplies only the Teams delivery IDs. Evidence
  // and text come from the completed turn, never from an adaptive card.
  type History = {
    text?: string;
    reply?: string;
    proof?: EvidenceKeys;
    findings?: string[];
    target?: string;
  };
  const pending = new WeakMap<Answer, { ref: SharedRef; history: History; accessForTurn: Access }>();
  function remember(s: Session, result: Answer, question: string, receipt?: AnswerReceipt, ids?: string[]) {
    if (kind !== "group") return;
    const history: History = { text: question };
    if (ids?.length) history.findings = ids;
    else if (receipt?.evidence.length && !receipt.evidence.some(isMessageKey)) {
      const { evidence, origins, preferred } = receipt;
      history.proof = { evidence, origins, preferred };
    } else if (result.status !== "insufficient_evidence") return;
    pending.set(result, { ref: refOf(s.group), history, accessForTurn: s.a });
  }

  async function delivered(result: Answer, activity: string, reply: string) {
    const turn = pending.get(result);
    if (!turn) return;
    valid(activity);
    valid(reply);
    const { ref, history, accessForTurn } = turn;
    if (!history.text || !await screened(accessForTurn, history.text)) return;
    await db.transaction(async tx => {
      await lock(tx, ref);
      await tx.query(
        `INSERT INTO assignment_group_events(tenant,assignment,actor,activity,action,version,fingerprint,history)
         SELECT tenant,assignment,$3,$4,'question',version,$5,$6 FROM assignment_groups
         WHERE tenant=$1 AND assignment=$2 AND version=$7 AND destination=$8 AND $3=ANY(audience)
         ON CONFLICT DO NOTHING`,
        [tenant, ref.id, actor, activity, fingerprint(history), JSON.stringify({ ...history, reply }),
         ref.version, conversation]);
    });
    pending.delete(result);
  }

  async function history(ref: SharedRef, cursor?: string) {
    const s = await session(ref.id, "read", refOf(ref));
    // Plain question pages need no access to unrelated contributors' mail.
    let work: Awaited<ReturnType<typeof sharedWork>> | undefined;
    const published = new Map<string, Passage>();
    const size = 4;
    type Row = { actor: string; stamp: string; cursor: string; item: string | null;
      label: Activity["action"] | "start" | "question" | "publish"; detail: History | null };
    const entries: { actor: string; at: string; label: Row["label"]; text?: string;
      reply?: string; target?: string; item?: string; evidence: Passage[] }[] = [];
    let after = cursor ?? null;
    let lastVisible: string | undefined;
    let next: string | undefined;
    // A revoked entry never appears as a count, placeholder, title or link.
    while (true) {
      const { rows } = await db.query<Row>(
        `SELECT actor,created_at::text AS stamp,timeline_id AS cursor,work_id AS item,
          coalesce(summary_action,action) AS label,history AS detail
         FROM assignment_group_events WHERE tenant=$1 AND assignment=$2
         AND (history IS NOT NULL OR summary_action IS NOT NULL)
         AND ($3::uuid IS NULL OR (created_at,actor,activity)>(
           SELECT created_at,actor,activity FROM assignment_group_events
            WHERE tenant=$1 AND assignment=$2 AND timeline_id=$3))
         ORDER BY created_at,actor,activity LIMIT $4`,
        [tenant,ref.id,after,size+1]);
      for (const row of rows) {
        after = row.cursor;
        const { text, reply, target, proof, findings: ids } = row.detail ?? {};
        if (row.item && !work) {
          work = await sharedWork(s);
          for (const f of work.findings) published.set(f.id, f.citation);
        }
        if (row.item && !work?.items.has(row.item)) continue;
        if (text && !await screened(s.a, text)) continue;
        let evidence: Passage[] = [];
        if (ids) {
          if (!work && ids.some(id => !published.has(id))) {
            for await (const { finding, citation } of visibleFindings(s, ids)) published.set(finding.id, citation);
          }
          if (!ids.every(id => published.has(id))) continue;
          evidence = ids.map(id => published.get(id)!);
        }
        if (proof) {
          evidence = await reader.reopen(s.request(true), text!, proof, s.check).catch(() => []);
          if (evidence.length !== proof.evidence.length ||
              !(await Promise.all(evidence.map(page => screenPage(s, page)))).every(Boolean)) continue;
        }
        if (entries.length === size) {
          next = lastVisible;
          break;
        }
        lastVisible = row.cursor;
        entries.push({ actor: row.actor, at: row.stamp, label: row.label, text, reply, target,
          item: row.item ? work?.items.get(row.item)?.title : undefined, evidence });
      }
      if (next || rows.length <= size) break;
    }
    await s.checkAudience();
    return { entries, next, destination: s.group.destination, objective: s.group.objective, audience: s.group.audience };
  }

  async function run(s: Session, question: string, finding?: Finding, selected?: Passage) {
    requireAccess(s.group.status === "active");
    // A single direct PDF can use the exact full page already revalidated
    // for this step. Linked sources, authority decisions and mail require
    // separate proof under the original sharing context.
    const direct = finding && !finding.mail_excerpt && !isMessageKey(finding.passage) &&
      !finding.origin && !finding.preferred.length;
    async function approved(page?: Passage) {
      if (!finding) return;
      const citation = direct && page ? await screenPage(s, page) : await disclose(s, finding);
      requireAccess(citation && fingerprint(citation) === finding.fingerprint);
      return new Map([[finding.passage, citation]]);
    }
    const checkAudience = async () => {
      await s.checkAudience();
      if (finding) await approved();
    };
    let checkedForDelivery = false;
    const receipt: AnswerReceipt = {
      evidence: [],
      origins: {},
      preferred: [],
      check: s.check,
      focus: await approved(selected),
      // For an ordinary group question only the reader knows which files
      // must be rechecked after the final roster lookup.
      beforeDisclosure: !finding && kind === "group" ? async () => {
        await s.checkAudience();
        checkedForDelivery = true;
      } : undefined,
      directPage: direct ? {
        objective: s.group.objective,
        checkAudience: s.checkAudience,
        async confirm(id, page, phase) {
          requireAccess(id === finding.passage);
          await approved(page);
          if (phase === "delivery") checkedForDelivery = true;
        },
      } : undefined,
      checkAudience,
    };
    const result = await reader.answer(s.request(kind === "group"), question, receipt);
    if (finding?.mail_excerpt && result.status === "answered")
      for (const claim of result.claims) requireAccess(await screened(s.a, claim.statement));
    // Mail, linked sources and authority decisions require separate proof.
    if (!checkedForDelivery) await checkAudience();
    remember(s, result, question, receipt, finding ? [finding.id] : undefined);
    return { result, receipt };
  }

  // Shared questions may draw on previously approved contributions from
  // either participant. Do not run a search against another user's inbox.
  async function askTogether(ref: SharedRef, question: string, sources: readonly Mailbox[]) {
    requireAccess(kind === "group");
    const s = await session(ref.id, "ask", refOf(ref));
    if (s.group.audience.length !== 2 || !sources.length || s.group.status !== "active")
      return (await run(s, question)).result;
    const { rows } = await db.query<Finding>(
      `SELECT id,actor,passage,origin,preferred,mail_excerpt,fingerprint FROM assignment_findings
       WHERE tenant=$1 AND assignment=$2 AND shared_at IS NOT NULL AND mail_excerpt IS NOT NULL
       ORDER BY shared_at DESC,id`, [tenant, ref.id]);
    const candidates = rows.filter(row => row.mail_excerpt && sources.includes(row.mail_excerpt.source));
    const rank = reader.semantic;
    const available = await readMessages(candidates, async row => {
      const page = await disclose(s, row);
      if (!page?.sharedExcerpt || fingerprint(page) !== row.fingerprint) return;
      return { row, page };
    });
    const visible = available.filter(c => c !== undefined);
    if (visible.length && rank) {
      const recheck = async (selected: typeof visible) => {
        await s.checkAudience();
        await readMessages(selected, async ({ row }) => {
          const page = await disclose(s, row);
          requireAccess(page && fingerprint(page) === row.fingerprint);
        });
        await s.check();
      };
      const scores = await rank(s.request(true), question, visible.map(v => v.page.quote), () => recheck(visible));
      const selected = visible.map((v, i) => ({ ...v, score: scores[i]! }))
        .filter(v => v.score > 0).sort((a, b) => b.score - a.score).slice(0, mailShortlist);
      if (!selected.length) return (await run(s, question)).result;
      const checkAudience = () => recheck(selected);
      const result = await reader.answer(s.request(true), question, {
        evidence: [], origins: {}, preferred: [], check: s.check, checkAudience,
        // Each range has a separate key even when two excerpts refer to one email.
        focus: new Map(selected.map(({row,page}) => ["message:" + row.id, page])),
      });
      if (result.status === "answered") {
        for (const claim of result.claims) requireAccess(await screened(s.a, claim.statement));
        await checkAudience();
        remember(s, result, question, undefined, selected.map(v => v.row.id));
        return result;
      }
    }
    return (await run(s, question)).result;
  }

  // Only the original owner can offer a citation from their earlier answer.
  // Reopen it for the entire group, then require the normal publication preview.
  async function previewEarlier(ref: SharedRef, offset = 0) {
    requireAccess(kind === "personal" && Number.isSafeInteger(offset) && offset >= 0);
    const s = await session(ref.id, "propose", refOf(ref));
    const { rows: [revision] } = await db.query<EvidenceKeys & { steps: import("./runs.ts").Checkpoint[] | null }>(
      `SELECT r.evidence,r.evidence_origins AS origins,r.evidence_preferred AS preferred,run.steps
       FROM ${currentGroup} LEFT JOIN assignment_runs run ON run.tenant=a.tenant AND run.assignment=a.id
         AND run.actor=a.owner_id AND run.revision=a.revision AND run.group_version=0 AND run.subject=''
       WHERE a.tenant=$1 AND a.id=$2 AND a.owner_id=$3 AND a.conversation=$4
       AND a.revision=$5 AND NOT r.source_withdrawn AND ${live}
       ORDER BY run.policy_revision LIMIT 1`,
      [tenant, ref.id, actor, conversation, ref.revision]);
    requireAccess(revision && s.group.status === "active");
    const saved: EvidenceKeys[] = [revision];
    for (const step of revision.steps ?? []) if (step.status === "verified" && step.proof) saved.push(step.proof);
    const { rows } = await db.query<{ passage: string }>(
      "SELECT passage FROM assignment_findings WHERE tenant=$1 AND assignment=$2 AND shared_at IS NOT NULL",
      [tenant, ref.id]);
    const seen = new Set(rows.map(row => row.passage));
    let position = 0;
    let current: { proof: Proof; citation: Passage } | undefined;
    for (const record of saved) for (const passage of record.evidence) {
      if (isMessageKey(passage) || seen.has(passage)) continue;
      seen.add(passage);
      const proof = { passage, origin: record.origins[passage] ?? null, preferred: record.preferred };
      const citation = await disclose(s, proof).catch(() => undefined);
      if (!citation || position++ < offset) continue;
      if (current) return { ...await saveFinding(s, current.proof, current.citation), next: offset + 1 };
      current = { proof, citation };
    }
    if (current) return { ...await saveFinding(s, current.proof, current.citation), next: undefined };
    throw new Error(unavailable);
  }

  async function ask(ref: SharedRef, question: string, findingId?: string | { index: number }) {
    const s = await session(ref.id, "ask", refOf(ref));
    if (findingId === undefined) return (await run(s, question)).result;
    if (typeof findingId === "object") {
      // Count only visible findings, exactly as on the board. Stop at the selected
      // one and re-authorize it for asking, which may be stricter than reading.
      let { index } = findingId;
      requireAccess(kind === "group" && Number.isSafeInteger(index) && index >= 0);
      for await (const { finding, citation } of visibleFindings({ ...s, a: readAccess(s.a) })) {
        if (index-- === 0) return (await run(s, question, finding, citation)).result;
      }
      throw new Error(unavailable);
    }
    valid(findingId);
    // An explicit follow-up sees the one shared passage, never its author's question.
    const { rows } = await db.query<Finding>(
      `SELECT id,actor,passage,origin,preferred,mail_excerpt,fingerprint
      FROM assignment_findings WHERE tenant=$1 AND assignment=$2 AND id::text=$3 AND shared_at IS NOT NULL`,
      [tenant, s.group.id, findingId],
    );
    requireAccess(rows[0]);
    return (await run(s, question, rows[0])).result;
  }

  // A participant may propose just a cited passage. Their question and the
  // model's private reply never enter the shared record or the shared prompt.
  async function previewFinding(ref: SharedRef, question: string, claim = 0) {
    requireAccess(kind === "personal" && Number.isSafeInteger(claim) && claim >= 0);
    const s = await session(ref.id, "propose", refOf(ref));
    const { group } = s;
    const { result, receipt } = await run(s, question);
    requireAccess(result.status === "answered");
    const passage = receipt.evidence[claim];
    requireAccess(passage);
    const proof = { passage, origin: receipt.origins[passage] ?? null, preferred: receipt.preferred };
    const citation = await disclose(s, proof);
    requireAccess(
      citation &&
        result.claims[claim] &&
        fingerprint(citation) === fingerprint(result.claims[claim]!.citation),
    );
    return saveFinding(s, proof, citation);
  }

  async function lookupMail(s: Session, source: Mailbox, query: string, recent = false, before?: string) {
    requireAccess(kind === "personal" && reader.mailbox && s.group.status === "active");
    requireAccess(
      recent || typeof query === "string" &&
        query.length <= 160 &&
        /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .'_@-]*$/u.test(query) &&
        !/\b(?:AND|OR|NOT|NEAR)\b/u.test(query),
    );
    const check = async () => {
      await s.checkAudience();
      await mailboxAccess(s, actor, source, "search");
    };
    await check();
    const hits = await reader.mailbox(s.request(false), source, query, check, recent, before);
    await check();
    return [...hits]
      .filter(([, page]) => page.source === source && !page.attachment)
      .map(([passage, page]) => ({
        choice: fingerprint([tenant, actor, conversation, refOf(s.group), source, query, passage]),
        passage,
        page,
      }));
  }
  // No provider phrase filter. Only a signed private review can open this
  // bounded recent window. Reopen the exact versions before inference.
  async function suggestMailbox(ref: SharedRef, sources: readonly Mailbox[], through?: string) {
    let before: string | undefined;
    if (through !== undefined && through !== "") {
      requireAccess(typeof through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(through));
      const day = new Date(through + "T00:00:00Z");
      requireAccess(Number.isFinite(day.getTime()) && day.toISOString().startsWith(through));
      day.setUTCDate(day.getUTCDate() + 1);
      before = day.toISOString();
    }
    const s = await session(ref.id, "propose", refOf(ref));
    requireAccess(kind === "personal" && reader.semantic && s.group.status === "active");
    const results = await Promise.allSettled([...new Set(sources)].map(async source => {
      const hits = await lookupMail(s, source, s.group.objective, true, before);
      return hits.map(hit => ({ ...hit, source }));
    }));
    const hits = results.flatMap(r => r.status === "fulfilled" ? r.value : []);
    const segments = new Intl.Segmenter(undefined, { granularity: "sentence" });
    const candidates = hits.flatMap(hit => {
      // Both connectors place the subject immediately before the body. Gmail
      // may omit the date. Keep offsets in the original screened message.
      const { quote, title } = hit.page;
      const header = title + "\n";
      const position = quote.startsWith(header) ? 0 : quote.indexOf("\n" + header) + 1;
      if (!quote.startsWith(header, position)) return [];
      const start = position + header.length;
      return Array.from(segments.segment(quote.slice(start)), part => ({
        hit, quote: part.segment.trim(), at: start + part.index + part.segment.length - part.segment.trimStart().length,
      })).filter(c => c.quote && c.quote.length <= 500);
    });
    if (!candidates.length) return;
    const check = async () => {
      await s.checkAudience();
      for (const source of new Set(hits.map(hit => hit.source))) await mailboxAccess(s, actor, source, "search");
    };
    const scores = await reader.semantic(s.request(false), s.group.objective, candidates.map(c => c.quote), async () => {
      await check();
      const pages = await reader.reopen(s.request(false), s.group.objective,
        { evidence: hits.map(h => h.passage), origins: {}, preferred: [] }, check);
      requireAccess(pages.length === hits.length && pages.every((p,i) => p.quote === hits[i]!.page.quote));
    });
    const [best] = candidates.map((c,i) => ({ ...c, score: scores[i]! })).filter(c => c.score > 0)
      .sort((a,b) => b.score - a.score);
    if (!best) return;
    const { hit, quote } = best;
    const proof: Proof = { actor, passage: hit.passage, origin: null, preferred: [],
      mail_excerpt: { source: hit.source, at: best.at, length: quote.length } };
    const citation = await disclose(s, proof);
    requireAccess(citation && citation.quote === quote);
    return { source: hit.source, draft: await saveFinding(s, proof, citation) };
  }

  async function searchMailbox(ref: SharedRef, source: Mailbox, query: string) {
    const s = await session(ref.id, "propose", refOf(ref));
    return (await lookupMail(s, source, query)).map(({ choice, page }) => ({ choice, page }));
  }
  async function previewMailbox(
    ref: SharedRef,
    selection: { source: Mailbox; query: string; choice: string; quote: string },
  ) {
    const { source, query, choice, quote } = selection;
    valid(quote);
    const s = await session(ref.id, "propose", refOf(ref));
    const hit = (await lookupMail(s, source, query)).find((h) => h.choice === choice);
    requireAccess(hit);
    const at = hit.page.quote.indexOf(quote);
    requireAccess(at >= 0);
    const proof: Proof = {
      actor,
      passage: hit.passage,
      origin: null,
      preferred: [],
      mail_excerpt: { source, at, length: quote.length },
    };
    const citation = await disclose(s, proof);
    requireAccess(citation && citation.quote === quote);
    return saveFinding(s, proof, citation);
  }

  async function saveFinding(s: Session, proof: Proof, citation: Passage) {
    const { group } = s;
    const { passage } = proof;
    await s.checkAudience();
    const { rows } = await db.transaction(async (tx) => {
      await sourceLock(tx, tenant, true);
      await lock(tx, group);
      if (proof.mail_excerpt) await lockMessages(tx, tenant, [passage]);
      const drives = proof.mail_excerpt
        ? []
        : await evidenceDrives(tx, tenant, [
            passage,
            ...(proof.origin ? [proof.origin] : []),
            ...proof.preferred,
          ]);
      return tx.query<{ id: string; expiresAt: Date }>(
        `
      INSERT INTO assignment_findings(tenant,assignment,version,actor,personal_chat,passage,origin,preferred,fingerprint,drives,mail_excerpt)
      SELECT g.tenant,g.assignment,g.version,$5,$6,$7,$8,$9,$10,$11,$12::jsonb FROM ${currentGroup}
      WHERE g.tenant=$1 AND g.assignment=$2 AND g.revision=$3 AND g.version=$4 AND ${live}
      RETURNING id,expires_at AS "expiresAt"`,
        [
          tenant,
          group.id,
          group.revision,
          group.version,
          actor,
          conversation,
          passage,
          proof.origin,
          proof.preferred,
          fingerprint(citation),
          drives,
          proof.mail_excerpt ? JSON.stringify(proof.mail_excerpt) : null,
        ],
      );
    });
    requireAccess(rows[0]);
    return {
      ...rows[0],
      assignment: refOf(group),
      actor,
      destination: group.destination,
      audience: group.audience,
      citation,
    };
  }

  // The token is bound to the proposing employee's private chat, the group
  // revision and the exact evidence the full audience is still allowed to see.
  async function verifyProposal(s: Session, id: string) {
    const { rows } = await db.query<Finding>(
      `
      SELECT actor,passage,origin,preferred,mail_excerpt,fingerprint FROM assignment_findings
      WHERE tenant=$1 AND assignment=$2 AND id::text=$3 AND actor=$4 AND personal_chat=$5
      AND version=$6 AND shared_at IS NULL AND expires_at>clock_timestamp()`,
      [tenant, s.group.id, id, actor, conversation, s.group.version],
    );
    const proof = rows[0];
    requireAccess(proof);
    const citation = await disclose(s, proof);
    requireAccess(citation && fingerprint(citation) === proof.fingerprint);
  }

  function change(ref: SharedRef, activity: string, command: SharedChange) {
    return applyChange(ref, activity, command);
  }
  async function applyChange(
    input: SharedRef,
    activity: string,
    command: SharedChange,
    accept?: InputClaim,
  ): Promise<SharedRef> {
    const ref = refOf(input);
    valid(activity);
    const work = isWorkChange(command) ? workChange(command) : undefined;
    const edit = work ?? structuredClone(command);
    const action = edit.kind;
    requireAccess(
      work
        ? kind === "group"
        : ["pause", "resume", "cancel", "takeover", "handoff", "publish", "withdraw"].includes(action),
    );
    const target = action === "handoff" ? edit.to : action === "takeover" ? actor : undefined;
    if (action === "handoff") valid(target);
    if (action === "publish" || action === "withdraw") valid(edit.finding);
    if (action === "publish") requireAccess(kind === "personal");
    const signature = fingerprint([
      conversation,
      kind,
      ref,
      action,
      target,
      work ?? ("finding" in edit ? edit.finding : null),
    ]);
    const subject = work && "item" in work ? work.item : work?.kind === "add" ? work.dependsOn : target;
    const s = await session(
      ref.id,
      action,
      undefined,
      subject,
      edit.kind === "update" ? edit.state : undefined,
    );
    const g = s.group;
    if (g.version !== ref.version || g.revision !== ref.revision) {
      requireAccess(!accept);
      // A redelivered activity can recover the last result, never replay it.
      const prior = await db.query(
        `SELECT 1 FROM assignment_group_events WHERE tenant=$1 AND assignment=$2
        AND actor=$3 AND activity=$4 AND action=$5 AND version=$6 AND fingerprint=$7`,
        [tenant, g.id, actor, activity, action, g.version, signature],
      );
      requireAccess(g.revision === ref.revision && prior.rows.length);
      return refOf(g);
    }
    requireAccess(g.status !== "cancelled");
    if (action === "resume") requireAccess(g.status === "paused");
    if (action === "publish" || action === "pause") requireAccess(g.status === "active");
    if (target) requireAccess(g.audience.includes(target) && target !== g.lead);
    if (action === "publish") await verifyProposal(s, edit.finding);
    if (work) {
      requireAccess(g.status === "active" || ["correct", "decide", "redirect"].includes(work.kind));
      if (work.text !== undefined) requireAccess(await screened(s.a, work.text));
      if (work.kind === "redirect") requireAccess(work.text !== g.objective);
      else if (work.kind !== "add" || work.dependsOn || work.finding) {
        const { items, available } = await sharedWork(s);
        requireAccess(canChange(work, items, available));
      }
    }
    await accept?.recheck();
    await s.checkAudience();
    const status =
      action === "cancel"
        ? "cancelled"
        : action === "pause"
          ? "paused"
          : action === "resume"
            ? "active"
            : g.status;
    return db.transaction(async (tx) => {
      await sourceLock(tx, tenant, true);
      await lock(tx, ref);
      const { rows } = await tx.query<SharedRef>(
        `
        UPDATE assignment_groups SET status=$5,lead=$6,version=version+1,updated_at=clock_timestamp(),
          shared_objective=coalesce($7,shared_objective)
        WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND version=$4
        RETURNING assignment AS id,revision::text,version::text`,
        [
          tenant,
          g.id,
          ref.revision,
          ref.version,
          status,
          target ?? g.lead,
          action === "redirect" ? edit.text : null,
        ],
      );
      const updated = rows[0];
      requireAccess(updated);
      if (accept) await consumeInput(tx, tenant, actor, ref, subject ?? "", accept);
      const item = work ? await saveWork(tx, tenant, updated, work) : null;
      // Findings have their own live disclosure checks. Even their existence
      // must stay out of the activity feed when access changes.
      const label =
        action === "publish" || action === "withdraw" ? null : action === "update" ? edit.state : action;
      const event = await tx.query(
        `INSERT INTO assignment_group_events(tenant,assignment,actor,activity,action,version,fingerprint,summary_action,work_id,history)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING version`,
        [tenant, g.id, actor, activity, action, updated.version, signature, label, item,
          action === "withdraw" ? null : JSON.stringify({ text: work?.text, target,
            findings: action === "publish" ? [edit.finding] : undefined })],
      );
      requireAccess(event.rows.length);
      if (action === "cancel")
        await tx.query("DELETE FROM assignment_work WHERE tenant=$1 AND assignment=$2", [tenant, g.id]);
      if (action === "publish") {
        const saved = await tx.query<Proof>(
          `UPDATE assignment_findings SET shared_at=clock_timestamp()
          WHERE tenant=$1 AND assignment=$2 AND id::text=$3 AND actor=$4 AND personal_chat=$5
          AND version=$6 AND shared_at IS NULL AND expires_at>clock_timestamp() RETURNING passage,origin,preferred`,
          [tenant, g.id, edit.finding, actor, conversation, g.version],
        );
        const proof = saved.rows[0];
        requireAccess(proof);
        if (isMessageKey(proof.passage)) await lockMessages(tx, tenant, [proof.passage]);
        else
          await evidenceDrives(tx, tenant, [
            proof.passage,
            ...(proof.origin ? [proof.origin] : []),
            ...proof.preferred,
          ]);
      }
      if (action === "withdraw") {
        const removed = await tx.query(
          `DELETE FROM assignment_findings
          WHERE tenant=$1 AND assignment=$2 AND id::text=$3 AND actor=$4 AND shared_at IS NOT NULL RETURNING id`,
          [tenant, g.id, edit.finding, actor],
        );
        requireAccess(removed.rows.length);
      }
      // All unconfirmed previews were made for the previous version.
      await tx.query(
        `DELETE FROM assignment_findings WHERE tenant=$1 AND assignment=$2
        AND (shared_at IS NULL OR $3)`,
        [tenant, g.id, action === "cancel"],
      );
      return updated;
    });
  }

  async function orchestrationTurn(id: string, item?: string, expected?: SharedRef) {
    requireAccess(kind === "group");
    if (item !== undefined) valid(item);
    const s = await session(id, "orchestrate", expected, item);
    requireAccess(s.group.status === "active");
    const { destination, lead, objective } = s.group;
    async function readWork() {
      await s.checkAudience();
      if (item === undefined) {
        // The general goal cannot bypass an outstanding decision or dependency.
        const { rows } = await db.query(
          "SELECT 1 FROM assignment_work WHERE tenant=$1 AND assignment=$2 LIMIT 1",
          [tenant, s.group.id],
        );
        requireAccess(!rows.length);
        return { brief: { objective, constraints: [] }, context: "" };
      }
      const { items } = await sharedWork(s);
      const work = items.get(item);
      requireAccess(work && !work.waiting && (work.state === "open" || work.state === "working"));
      const ancestors = [];
      for (let parent = work.dependsOn; parent; ) {
        const prerequisite = items.get(parent)!;
        ancestors.push(prerequisite);
        parent = prerequisite.dependsOn;
      }
      // A changed prerequisite invalidates reuse without sending its notes to the planner.
      return {
        brief: { objective: work.title, constraints: work.decision ? [work.decision] : [] },
        context: fingerprint([objective, ancestors]),
      };
    }
    const { brief, context } = await readWork();
    const decide: Decide = (activity, instruction, accept) =>
      applyChange(
        refOf(s.group),
        activity,
        item
          ? { kind: "decide", item, text: [...brief.constraints, instruction].join("\n") }
          : { kind: "redirect", text: objective + "\n" + instruction },
        accept,
      );
    return {
      request: s.request(true),
      decide,
      brief,
      group: { destination, lead, context },
      groupVersion: s.group.version,
      subject: item ?? "",
      check: s.check,
      checkAudience: async () => {
        await readWork();
      },
      allowed: (value: string) => screened(s.a, value),
    };
  }
  async function orchestrate(ref: SharedRef, item?: string) {
    requireAccess(reader.orchestrate);
    const id = ref.id;
    return reader.orchestrate(await orchestrationTurn(id, item, refOf(ref)), () =>
      orchestrationTurn(id, item),
    );
  }
  async function discover(ref: SharedRef, item?: string) {
    requireAccess(reader.discover);
    return reader.discover(await orchestrationTurn(ref.id, item, refOf(ref)));
  }
  async function pendingInput(ref: SharedRef, item?: string) {
    requireAccess(reader.input);
    return reader.input.pending(await orchestrationTurn(ref.id, item, refOf(ref)));
  }
  async function submitInput(ref: SharedRef, activity: string, data: unknown, item?: string) {
    requireAccess(reader.input);
    const result = await reader.input.submit(
      await orchestrationTurn(ref.id, item, refOf(ref)),
      activity,
      data,
    );
    if (result.status === "escalated") return result;
    const { version } = result.reference;
    requireAccess(version);
    return { ...result, reference: { ...result.reference, version } };
  }
  async function activeSpecialists(ref: SharedRef, item?: string) {
    requireAccess(reader.activeSpecialists);
    return reader.activeSpecialists(await orchestrationTurn(ref.id, item, refOf(ref)));
  }
  return {
    preview,
    confirm,
    summary,
    history,
    delivered,
    ask,
    askTogether,
    previewEarlier,
    previewFinding,
    suggestMailbox,
    searchMailbox,
    previewMailbox,
    change,
    discover,
    activeSpecialists,
    pendingInput,
    submitInput,
    orchestrate,
    orchestrationTurn,
  };
}
