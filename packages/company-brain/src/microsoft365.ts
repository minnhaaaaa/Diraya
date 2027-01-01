import { assignmentMemory, type AssignmentRef, type PrivateChat } from "./assignments.ts";
import { answerReceipt } from "./clarifications.ts";
import { collaborationCards, submitCollaboration } from "./cards.ts";
import type { CollaborationOptions } from "./collaboration.ts";
import { coalesceChecks, embeddingSpace, prioritizeFile, type Database } from "./db.ts";
import { parseDecision, type ExecutionOptions, type ExecutionResult } from "./execution.ts";
import { companyBrain } from "./index.ts";
import { isMessage, type MessageSource } from "./messages.ts";
import { executionLimits } from "./orchestration.ts";
import { requestedSource } from "./planning.ts";
import { permittedText } from "./reading.ts";
import { sharePoint } from "./sharepoint.ts";
import { selection, sourceManagement, type SourceCommand } from "./sources.ts";
import { teamsRoster } from "./teams.ts";
import type { Request, Scope } from "./types.ts";
import type { BackgroundOptions } from "./background.ts";
import { runBackgroundWorker, runWorker, validateInterval } from "./worker.ts";
import { setTimeout as wait } from "node:timers/promises";

type BrainSettings = Parameters<typeof companyBrain>[0];
type MemorySettings = Parameters<typeof assignmentMemory>[0];
type SourceSettings = Parameters<typeof sourceManagement>[0];
type Checked<T> = T & { current: () => Promise<boolean> };
export type TeamsIdentity = PrivateChat &
  Readonly<{
    activity: string;
    kind: "personal" | "group";
    locale: "en" | "ar";
    timeZone?: string;
  }>;
export type PrivateEvent =
  | { type: "message"; text: string }
  | { type: "resume"; opening: string }
  | { type: "submit"; data: unknown };

type DriveAccess = Readonly<Scope & { actor: string | null }>;
type SharePointOptions = {
  // Server-side library IDs and hostnames. Every drive also requires admin selection.
  hosts: ReadonlyMap<string, string>;
  primary: string;
  linked?: readonly string[];
  grant: (access: DriveAccess) => Promise<(DriveAccess & { token: string }) | null>;
  // Only return text the organisation permits sending to Graph as a query.
  lookup?: (scope: Readonly<Scope>, request: Request, objective: string) => Promise<string | null>;
  request?: typeof fetch;
};

export type Microsoft365Options<Session, AdminSession = Session> = {
  tenant: string;
  brain: Omit<BrainSettings, "library" | "linkedLibraries" | "orchestration"> &
    Required<Pick<BrainSettings, "orchestration">>;
  sharePoint: SharePointOptions;
  teams: {
    // Verify the activity with the Teams host. Recheck access for this exact
    // tenant, employee and conversation whenever current() is called.
    verify: (session: Session) => Promise<Checked<TeamsIdentity & { parallelMemoryChecks?: boolean }> | null>;
    memory: Pick<MemorySettings, "authorize" | "allowText">;
    opening: (
      identity: TeamsIdentity,
      session: Session,
    ) => Promise<{ purpose: string; expiresAt: Date | null; offerMail?: boolean } | null>;
    execution?: ExecutionOptions;
    authorizeBackground?: BackgroundOptions["authorize"];
    collaboration?: Omit<CollaborationOptions, "chat" | "members"> & {
      rosterGrant: (
        tenant: string,
        actor: string,
      ) => Promise<{ tenant: string; actor: string; token: string } | null>;
      request?: typeof fetch;
    };
  };
  admin?: Pick<SourceSettings, "connectors" | "reconcile" | "authorize"> & {
    verify: (session: AdminSession) => Promise<Checked<SourceSettings["admin"]> | null>;
  };
};

type Target = Readonly<Pick<TeamsIdentity, "tenant" | "actor" | "conversation" | "activity">>;
export type PrivateReply =
  | { status: "unavailable" | "ignored" | "sources" | "share_preview" | "mail_choice" | "in_progress" }
  | {
      status: ExecutionResult["status"];
      target: Target;
      reference: AssignmentRef;
      planRevision?: number;
      privateEvidence?: true;
      personalSources?: MessageSource[];
      card: ReturnType<ReturnType<typeof collaborationCards>["execution"]>;
    };
type Check = () => Promise<void>;
type Selection = Awaited<ReturnType<typeof selection>>;
type WorkerReport = Parameters<typeof runWorker>[3];
export type LibraryEvent = Scope & { event: Parameters<WorkerReport>[0] };

const denied = "Microsoft 365 integration unavailable";
function requireAccess(value: unknown): asserts value {
  if (!value) throw new Error(denied);
}
function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f]/u.test(value);
}
function exact(input: object, keys: string) {
  return Object.keys(input).sort().join(",") === keys;
}

// Resolve card submissions from server records. A client-supplied assignment,
// revision, identity, address or destination is never used for routing.
async function actionReference(db: Database, chat: TeamsIdentity, data: unknown) {
  requireAccess(data && typeof data === "object" && !Array.isArray(data));
  const { action, request, answer } = data as Record<string, unknown>;
  const input = action === "answer" || action === "escalate";
  const id = input ? request : parseDecision(data).operation;
  requireAccess(valid(id) && typeof action === "string");
  if (input) requireAccess(exact(data, action === "answer" ? "action,answer,request" : "action,request"));
  if (action === "answer") {
    requireAccess(typeof answer === "string" && answer.length <= 2000);
    // The original request was consumed atomically with this exact revision.
    // A changed answer, activity or conversation cannot replay the receipt.
    const { rows } = await db.query<AssignmentRef>(
      `SELECT a.id,a.revision::text FROM assignments a JOIN assignment_runs r
       ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision+1=a.revision
       WHERE a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3 AND r.actor=$2
       AND r.group_version=0 AND r.subject='' AND r.human_input->>'receipt'=$4
       AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) LIMIT 2`,
      [chat.tenant, chat.actor, chat.conversation, answerReceipt(chat.activity, id, answer)],
    );
    if (rows.length === 1) return { ref: rows[0]!, input, replay: true };
  }
  const match = input
    ? "SELECT tenant,assignment,revision FROM assignment_runs WHERE tenant=$1 AND actor=$2 AND group_version=0 AND subject='' AND human_input->>'assignee'=$2 AND human_input->>'id'=$4"
    : action.endsWith("Document")
      ? "SELECT tenant,assignment,revision FROM assignment_documents WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND operation=$4"
      : "SELECT tenant,assignment,revision FROM assignment_drafts WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND group_version=0 AND execution_digest IS NOT NULL AND operation=$4 AND mail_action=$5";
  const { rows } = await db.query<AssignmentRef>(
    `SELECT a.id,a.revision::text FROM assignments a JOIN (${match}) item
       ON a.tenant=item.tenant AND a.id=item.assignment AND a.revision=item.revision
     WHERE a.tenant=$1 AND a.owner_id=$2 AND a.conversation=$3 AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp()) LIMIT 2`,
    [
      chat.tenant,
      chat.actor,
      chat.conversation,
      id,
      ...(input || action.endsWith("Document")
        ? []
        : [action.endsWith("Send") ? "outlook_send" : "outlook_draft"]),
    ],
  );
  requireAccess(rows.length === 1);
  return { input, ref: rows[0]!, replay: false };
}

export function microsoft365<Session, AdminSession = Session>(
  options: Microsoft365Options<Session, AdminSession>,
) {
  const { tenant, teams, brain: settings, sharePoint: drives } = options;
  const { db, models } = settings;
  const hosts = new Map(drives.hosts);
  const { primary } = drives;
  const linked = [...(drives.linked ?? [])];
  requireAccess(
    valid(tenant) &&
      hosts.has(primary) &&
      linked.every((d) => hosts.has(d)) &&
      new Set([primary, ...linked]).size === linked.length + 1,
  );
  const space = embeddingSpace(models);
  const configured = [primary, ...linked];
  function selectedDrive(selected: Selection) {
    const active = configured.find((id) => selected.resources.includes(id));
    // A separately registered library can serve on its own. Never use it
    // as an implicit link to another record namespace.
    if (active) return active;
    const [only] = selected.resources;
    if (only && selected.resources.length === 1 && hosts.has(only)) return only;
  }

  async function identify(session: Session) {
    const verified = await teams.verify(session);
    requireAccess(
      verified &&
        verified.tenant === tenant &&
        [verified.actor, verified.conversation, verified.activity].every(valid) &&
        ["personal", "group"].includes(verified.kind) &&
        ["en", "ar"].includes(verified.locale),
    );
    const { actor, conversation, activity, kind, locale, timeZone } = verified;
    const identity: TeamsIdentity = Object.freeze({
      tenant,
      actor,
      conversation,
      activity,
      kind,
      locale,
      timeZone,
    });
    const check = async () => requireAccess((await verified.current()) === true);
    await check();
    return { identity, check, parallelMemoryChecks: verified.parallelMemoryChecks === true };
  }

  // A disconnected and reconnected drive has a new selection revision even
  // when it uses the same Graph ID. An old worker or turn loses its authority.
  function library(drive: string, selection: Selection, check: Check, shutdown?: AbortSignal) {
    const hostname = hosts.get(drive);
    requireAccess(hostname);
    const scope = Object.freeze({ tenant, drive });
    // Concurrent metadata reads for the exact same drive and employee may
    // share a grant request. Never cache a token or access decision after it settles.
    const pending = new Map<string | null, Promise<string>>();
    function token(actor: string | null) {
      const inflight = pending.get(actor);
      if (inflight) return inflight;
      const grant = acquire(actor).finally(() => pending.delete(actor));
      pending.set(actor, grant);
      return grant;
    }
    async function acquire(actor: string | null) {
      requireAccess(selection.resources.includes(drive));
      await check();
      const grant = await drives.grant(Object.freeze({ ...scope, actor }));
      requireAccess(
        grant &&
          grant.actor === actor &&
          grant.drive === drive &&
          grant.tenant === tenant &&
          valid(grant.token),
      );
      await check();
      return grant.token;
    }
    return sharePoint(
      scope,
      hostname,
      { service: () => token(null), delegated: (_, reader) => token(reader) },
      drives.request,
      shutdown,
    );
  }

  function build(
    drive: string,
    selected: Selection,
    guard: Check,
    others: string[] = [],
    shutdown?: AbortSignal,
    independentReads = false,
  ) {
    const check = coalesceChecks(async () => {
      await guard();
      const live = await selection(db, tenant, "sharepoint");
      requireAccess(
        live.revision === selected.revision &&
          (live.revision !== "initial" ||
            JSON.stringify(live.resources) === JSON.stringify(selected.resources)),
      );
    });
    const source = library(drive, selected, check, shutdown);
    const brain = companyBrain({
      ...settings,
      independentReads,
      library: source,
      linkedLibraries: others
        .filter((id) => selected.resources.includes(id))
        .map((id) => library(id, selected, check)),
      authorize: async (scope, action, request) => {
        if (scope.tenant !== tenant) return false;
        // On an authenticated read-only turn these start together so the
        // session and assignment see one tenant check. No decision is cached.
        if (independentReads && action === "read" && request?.audience.length === 1) {
          const [allowed] = await Promise.all([settings.authorize(scope, action, request), guard()]);
          return allowed === true;
        }
        const allowed = await settings.authorize(scope, action, request);
        // Ordinary reads also check the source generation. Recheck the full
        // selection before model use, Graph grants, mutations and disclosure.
        if (action === "read") await guard();
        else await check();
        return allowed === true;
      },
    });
    return { brain, source, check, drive };
  }

  async function turn(session: Session, needsSource = true) {
    const { identity, check: employee, parallelMemoryChecks } = await identify(session);
    const selected = await selection(db, tenant, "sharepoint");
    const active = selectedDrive(selected);
    if (needsSource && !active) {
      // Independent mailbox search can still work without an indexed drive.
      const sources = [
        ...(settings.microsoftMessages ? (["outlook", "teams", "teamsChannels", "teamsMeetings"] as const) : []),
        ...(settings.gmail ? (["gmail"] as const) : []),
        ...(settings.slack ? (["slack"] as const) : []),
        ...(settings.github ? (["github"] as const) : []),
      ];
      const configured = await Promise.all(sources.map((source) => selection(db, tenant, source)));
      requireAccess(configured.some((value) => value.resources.length));
    }
    const drive = active ?? primary;
    return {
      identity,
      active,
      selected,
      employee,
      parallelMemoryChecks,
      ...build(
        drive,
        selected,
        employee,
        configured.filter((id) => id !== drive),
        undefined,
        parallelMemoryChecks && identity.kind === "personal",
      ),
    };
  }

  // One permitted PDF may enter the ordinary index ahead of the worker. Keep
  // the same extraction, embedding, RRF, version and citation checks everywhere.
  async function findNow(
    context: Awaited<ReturnType<typeof turn>>,
    memory: ReturnType<typeof assignmentMemory>,
    ref: AssignmentRef,
  ) {
    if (!drives.lookup || !context.active) return;
    const scope = Object.freeze({ tenant, drive: context.drive });
    const personal = await memory.orchestration(scope, ref);
    const { request, brief } = personal;
    const target = requestedSource(brief);
    if (target && target.source !== "search") return;
    async function approved() {
      await context.check();
      await personal.check();
      const limits = executionLimits(
        await settings.orchestration(scope, request),
        request,
        !!brief.interpretation,
      );
      return (
        limits.tools.includes("search") &&
        (await settings.authorize(scope, "read", request)) === true &&
        (await settings.authorize(scope, "sync")) === true &&
        (await settings.authorize(scope, "index")) === true
      );
    }
    if (!(await approved())) return;
    const phrase = await drives.lookup(scope, request, brief.objective);
    if (!phrase) return;
    requireAccess(
      brief.objective.includes(phrase) &&
        (await personal.allowed(phrase)) &&
        (await permittedText(settings.allowText, scope, phrase, "question")) &&
        (await approved()),
    );
    const { source, brain } = context;
    for (const file of await source.searchPDFs(request.actor, phrase)) {
      const revision = await prioritizeFile(db, scope, space, file, async () => {
        if (
          !(await approved()) ||
          !(await source.inspect(file, request.actor)) ||
          !(await source.isCurrent(file))
        )
          return false;
        return approved();
      });
      if (revision) {
        requireAccess(await approved());
        await brain.indexNext(revision);
        break;
      }
    }
  }

  function privateMemory({ actor, conversation }: PrivateChat, check: Check, parallelMemoryChecks = false) {
    return assignmentMemory({
      db,
      chat: { tenant, actor, conversation },
      allowText: teams.memory.allowText,
      current: check,
      parallelMemoryChecks,
      authorize: (chat, action, id) => teams.memory.authorize(chat, action, id),
    });
  }

  async function personal(session: Session, raw: PrivateEvent): Promise<PrivateReply> {
    try {
      const event = structuredClone(raw);
      const context = await turn(session);
      const { identity, check, brain } = context;
      const { actor, conversation, activity, kind, locale, timeZone } = identity;
      requireAccess(kind === "personal");
      const target = Object.freeze({ tenant, actor, conversation, activity });
      const memory = privateMemory(identity, context.employee, context.parallelMemoryChecks);
      const cards = collaborationCards(locale, new Map([[actor, locale === "ar" ? "أنت" : "you"]]), timeZone);
      const execution = brain.execution(memory, teams.execution);
      let ref: AssignmentRef;
      let action: Awaited<ReturnType<typeof actionReference>> | undefined;
      let lookup = false;
      let personalOnly = false;
      if (event.type === "submit") {
        requireAccess(exact(event, "data,type"));
        action = await actionReference(db, identity, event.data);
        ref = action.ref;
      } else if (event.type === "message") {
        requireAccess(exact(event, "text,type") && typeof event.text === "string" && event.text.trim());
        const metadata = await teams.opening(identity, session);
        requireAccess(metadata);
        const intake = await brain.intake(memory, {
          activity,
          message: event.text,
          purpose: metadata.purpose,
          expiresAt: metadata.expiresAt,
        });
        if (intake.status !== "ready") return intake;
        // The host can only offer its own destinations for this saved intake.
        // No execution or discovery occurs until the employee makes a choice.
        if (metadata.offerMail && intake.assignment.interpretation?.mailChoice)
          return { status: "mail_choice" };
        ref = intake.assignment;
        // Do not reload a private assignment just to rule out the PDF accelerator.
        lookup = !intake.replayed;
        personalOnly = isMessage(intake.assignment.interpretation?.lookup?.source);
      } else {
        requireAccess(event.type === "resume" && exact(event, "opening,type") && valid(event.opening));
        ref = await memory.fromActivity(event.opening);
        lookup = true;
      }
      // The intake and run leases end at different points. Fence the whole
      // private delivery, including the gap before a run and after a write.
      const owner = [tenant, actor, conversation, ref.id];
      const {
        rows: [lease],
      } = await db.query<{ token: string; fresh: boolean }>(
        `UPDATE assignments a SET turn_token=gen_random_uuid(),turn_until=clock_timestamp()+interval '5 minutes'
         WHERE tenant=$1 AND owner_id=$2 AND conversation=$3 AND id=$4 AND revision=$5
         AND (expires_at IS NULL OR expires_at>clock_timestamp())
         AND (turn_until IS NULL OR turn_until<=clock_timestamp())
         RETURNING turn_token AS token, NOT EXISTS(SELECT 1 FROM assignment_runs r
           WHERE r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision) AS fresh`,
        [...owner, ref.revision],
      );
      if (!lease) return { status: "in_progress" };
      let result: ExecutionResult;
      let released;
      try {
        await check();
        if (event.type === "submit" && action && !action.replay) {
          result = action.input
            ? await execution.answer(ref, activity, event.data)
            : await execution.decide(ref, event.data);
        } else {
          if (!personalOnly && (lookup || (event.type === "message" && lease.fresh))) {
            try {
              await findNow(context, memory, ref);
            } catch {
              // Optional accelerator. Existing evidence still requires live checks.
              await check();
            }
          }
          result = await execution.resume(ref);
        }
      } finally {
        released = await db.query(
          `UPDATE assignments SET turn_token=NULL,turn_until=NULL
           WHERE tenant=$1 AND owner_id=$2 AND conversation=$3 AND id=$4 AND turn_token=$5 RETURNING id`,
          [...owner, lease.token],
        );
      }
      if (!released.rows.length) return { status: "in_progress" };
      const live = await memory.resume(result.reference.id);
      requireAccess(live.revision === result.reference.revision);
      if (event.type === "message" && result.status === "blocked" && result.report?.limit === "capabilities" &&
          isMessage(live.interpretation?.lookup?.source)) {
        await check();
        return { status: "sources" };
      }
      const card = cards.execution(result);
      const steps = "report" in result ? result.report?.steps : undefined;
      const personalSources = [...new Set<MessageSource>(steps?.flatMap(step =>
        isMessage(step.tool) && step.citations.length ? [step.tool] : []) ?? [])];
      if (steps?.some(step => step.citations.some(c => c.meetingChat)) && !personalSources.includes("teamsMeetings"))
        personalSources.push("teamsMeetings");
      await check();
      return {
        status: result.status,
        target,
        reference: result.reference,
        card,
        ...(personalSources.length ? { personalSources, privateEvidence: true as const } : {}),
        ...(result.status === "verified" && result.report ? {
          planRevision: result.report.planRevision,
          ...(result.report.steps.some(step => isMessage(step.tool)) ? { privateEvidence: true as const } : {}),
        } : {}),
      };
    } catch {
      // Never forward raw Graph, model, permission or database errors to Teams.
      return { status: "unavailable" };
    }
  }

  function groupOptions(
    { actor, conversation, kind }: Pick<TeamsIdentity, "actor" | "conversation" | "kind">,
    check: Check,
    employee: Check = check,
  ): CollaborationOptions {
    const options = teams.collaboration;
    requireAccess(options);
    return {
      ...options,
      chat: { tenant, actor, conversation, kind },
      authorize: async (access, phase) => {
        // Internal reads still verify identity and assignment. Refresh the
        // source selection at every live decision and delegated grant.
        if (phase === "internal" && (access.action === "read" || access.action === "ask")) await employee();
        else await check();
        return options.authorize(access, phase);
      },
      members: teamsRoster(async (org, reader) => {
        await check();
        requireAccess(org === tenant && reader === actor);
        const grant = await options.rosterGrant(org, reader);
        requireAccess(grant && grant.tenant === tenant && grant.actor === actor && valid(grant.token));
        await check();
        return grant.token;
      }, options.request),
    };
  }

  async function collaboration(session: Session) {
    const { identity, check, employee, brain } = await turn(session, false);
    const group = brain.collaborate(groupOptions(identity, check, employee));
    return {
      identity,
      session: group,
      submit: (data: unknown) => submitCollaboration(group, identity.activity, data),
    };
  }

  // Reconstruct each private or shared context under a separate background
  // grant. Never keep a foreground Teams token alive for an idle assignment.
  function queue({ brain, check, drive }: ReturnType<typeof build>, identity?: TeamsIdentity) {
    const grant = teams.authorizeBackground;
    requireAccess(grant);
    const authorize: BackgroundOptions["authorize"] = async (target, action) => {
      await check();
      if (target.tenant !== tenant || target.drive !== drive) return false;
      if (
        identity &&
        (identity.actor !== target.actor ||
          identity.conversation !== target.conversation ||
          identity.kind !== target.kind)
      )
        return false;
      return (await grant(target, action)) === true;
    };
    return brain.background({
      authorize,
      resolve: async (target) => {
        const current = async () => requireAccess(await authorize(target, identity ? "watch" : "resume"));
        await current();
        return target.kind === "personal" ? privateMemory(target, current) : groupOptions(target, current);
      },
    });
  }

  async function watches(session: Session) {
    const context = await turn(session, false);
    const { identity } = context;
    const jobs = queue(context, identity);
    const { kind, actor, conversation } = identity;
    return {
      watch: (report: Parameters<typeof jobs.watch>[1], item?: string) => {
        requireAccess(kind === "group" || item === undefined);
        return jobs.watch(
          kind === "group" ? { kind, actor, conversation, item } : { kind, actor, conversation },
          structuredClone(report),
        );
      },
      stop: async (id: string) => {
        for (const drive of hosts.keys()) {
          if (drive === context.drive) await jobs.stop(id);
          else await queue(build(drive, context.selected, context.employee), identity).stop(id);
        }
      },
    };
  }

  async function runAssignments(
    signal: AbortSignal,
    intervalMs: number,
    report: Parameters<typeof runBackgroundWorker>[3],
  ) {
    requireAccess(teams.authorizeBackground);
    await runBackgroundWorker(
      {
        next: async () => {
          const selected = await selection(db, tenant, "sharepoint");
          // Drain stale watches too when an administrator changes the primary.
          for (const drive of hosts.keys()) {
            const context = build(
              drive,
              selected,
              async () => {},
              configured.includes(drive) ? configured.filter((id) => id !== drive) : [],
            );
            const result = await queue(context).next();
            if (result.status !== "idle") return result;
          }
          return { status: "idle" as const };
        },
      },
      signal,
      intervalMs,
      report,
    );
  }

  async function sourceRequest(
    session: AdminSession,
    command: SourceCommand,
    expected?: SourceSettings["admin"],
  ) {
    const admin = options.admin;
    requireAccess(admin);
    const verified = await admin.verify(session);
    requireAccess(
      verified && verified.tenant === tenant && valid(verified.actor) && (await verified.current()) === true,
    );
    // A different administrator must reopen the page, even in the same organisation.
    if (expected) requireAccess(expected.tenant === tenant && expected.actor === verified.actor);
    const connectors = { ...admin.connectors };
    const share = connectors.sharepoint;
    if (share)
      connectors.sharepoint = {
        ...share,
        inspect: async (who) => {
          const grant = await share.inspect(who);
          return grant.state === "granted"
            ? { state: grant.state, options: grant.options.filter((option) => hosts.has(option.id)) }
            : grant;
        },
      };
    const identity = { tenant, actor: verified.actor };
    const result = await sourceManagement({
      db,
      models,
      admin: identity,
      connectors,
      reconcile: admin.reconcile,
      authorize: async (who) => (await verified.current()) === true && (await admin.authorize(who)) === true,
    }).run(command);
    return { admin: identity, result };
  }

  async function sources(session: AdminSession, command: SourceCommand) {
    return (await sourceRequest(session, command)).result;
  }

  async function runLibraries(
    shutdown: AbortSignal,
    intervalMs: number,
    report: (event: LibraryEvent) => void,
  ) {
    const failed = new AbortController();
    const signal = AbortSignal.any([shutdown, failed.signal]);
    validateInterval(intervalMs);
    const running = new Map<string, { stop: AbortController; done: Promise<void> }>();
    let revision: string | undefined;
    const stop = async () => {
      for (const job of running.values()) job.stop.abort();
      await Promise.allSettled([...running.values()].map((job) => job.done));
      running.clear();
    };
    try {
      while (!signal.aborted) {
        const selected = await selection(db, tenant, "sharepoint");
        if (selected.revision !== revision) {
          await stop();
          revision = selected.revision;
        }
        for (const drive of selected.resources) {
          if (signal.aborted || running.has(drive) || !hosts.has(drive)) continue;
          const control = new AbortController();
          const current = AbortSignal.any([control.signal, signal]);
          const { brain } = build(drive, selected, async () => requireAccess(!current.aborted), [], current);
          const done = runWorker(brain, current, intervalMs, (event) => {
            if (!current.aborted) return report({ tenant, drive, event });
          }).catch(() => failed.abort());
          running.set(drive, { stop: control, done });
        }
        await wait(intervalMs, undefined, { signal }).catch((error) => {
          if (!signal.aborted) throw error;
        });
      }
    } finally {
      await stop();
    }
    if (failed.signal.aborted) throw new Error("SharePoint worker stopped");
  }
  async function briefing(session: Session, ref: AssignmentRef, link: string, sources: readonly ("outlook"|"teams")[]) {
    const context = await turn(session);
    const { identity, brain } = context;
    requireAccess(identity.kind === "personal");
    const memory = privateMemory(identity, context.employee, context.parallelMemoryChecks);
    const { request, brief, check } = await memory.orchestration({ tenant, drive: context.drive }, ref);
    requireAccess(!brief.constraints.length && !brief.interpretation?.lookup);
    await check();
    const findings = await brain.brief(request, brief.objective, link, sources, check);
    await check();
    await context.check();
    return { target: { tenant, actor: identity.actor, conversation: identity.conversation, activity: identity.activity }, findings };
  }
  return { personal, briefing, collaboration, sources, sourceRequest, watches, runLibraries, runAssignments };
}
