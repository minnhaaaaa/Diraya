import { isGroupChatId } from "./group-discovery.ts";
import { coalesceChecks } from "../../company-brain/src/db.ts";
import type { ProcessRole, ProductionHost } from "@diraya/company-brain";
import type { ExternalSource } from "../../company-brain/src/connected.ts";
import type { Session, Settings } from "./deployment.ts";
import { destination } from "./permissions.ts";
import { personalPermission, configuredSources, personalChoices, personalGrant } from "./personal.ts";

// Keep paths, query strings, response bodies and credentials out of timings.
// Only fixed endpoint classes and numbers leave this function.
export function timedMicrosoft(observe: NonNullable<Settings["graphTiming"]>, request: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const stage = path === "/v1.0/search/query" ? "search" :
      path.startsWith("/v1.0/users/") ? "directory" :
      path.startsWith("/v1.0/chats/") ? (path.endsWith("/messages") ? "chat_list" :
        path.includes("/messages/") ? "post" : "thread") :
      path.startsWith("/v1.0/me/calendar/") ? "calendar" :
      path.startsWith("/v1.0/me/onlineMeetings") ? "meeting" :
      path.startsWith("/v1.0/me/mailFolders/") || path.startsWith("/v1.0/me/messages") ? "mail" :
      path.startsWith("/v1.0/drives/") ? "file" : "other";
    const start = performance.now();
    let status = 0;
    try {
      const response = await request(input, init);
      status = response.status;
      return response;
    } finally {
      try {
        observe({ event: "graph_timing", stage, status, elapsedMs: Math.round(performance.now() - start) });
      } catch { /* telemetry cannot change the outcome of a read */ }
    }
  };
}

// Set only by the host. An approved action has its own opaque purpose, even
// when the employee asks the same question that launched the action.
export const researchPurpose = "Answer an employee question from approved company sources";
type Host = ProductionHost<Session>;
export function access(
  role: ProcessRole,
  settings: Settings,
  internal?: (actor: string) => Promise<boolean>,
  enrolled?: Settings["enrolled"],
) {
  const { db, tenant, drives, accounts, policy, limits, request } = settings;
  const configured = role === "application" ? configuredSources(settings) : [];
  const enabled = coalesceChecks((actor: string) => settings.eligible(tenant, actor));
  // Readers can be idle. Their own delegated grants are refreshed by fileReader,
  // which checks directory membership again before every SharePoint request.
  const readOnly = !policy?.actions?.length && !policy?.background;
  // Recognise only the actor's exact server-issued mail purpose. The route
  // authorises metadata checks, never a source read, model call or a send.
  const privateMetadata = (q: { actor: string; purpose: string }) =>
    readOnly || q.purpose === researchPurpose ||
    (role === "application" && !!destination(policy, q.actor, q.purpose)?.mail);
  const selected = enrolled && readOnly ? (actor: string) => enrolled(tenant, actor) : enabled;
  const namedGroup = (id: string) => policy?.groups?.some((g) => g.id === id) === true;
  const group = (id: string) => namedGroup(id) || (policy?.autoGroups === true && isGroupChatId(id));
  const background = (actor: string) =>
    !!policy?.background &&
    policy.background.actors.includes(actor) &&
    Date.parse(policy.background.until) > Date.now();
  const pending = new Map<string, { id?: string; task: ReturnType<typeof accounts.background> }>();
  async function reader(actor: string) {
    if ((await enabled(actor)) !== true) return null;
    if (role === "application") return accounts.employee(actor);
    if (!background(actor)) return null;
    const delegated = settings.watches?.role === "worker" ? await settings.watches.grant(actor) : undefined;
    const grant = settings.watches ? delegated?.token : settings.backgroundGrants?.[actor];
    if (!grant) { pending.delete(actor); return null; }
    let cached = pending.get(actor);
    try {
      if (cached && cached.id === delegated?.id && (await cached.task).until <= Date.now() + 30_000) {
        if (pending.get(actor) === cached) pending.delete(actor);
        cached = pending.get(actor);
      }
      if (!cached || cached.id !== delegated?.id) {
        cached = { id: delegated?.id, task: accounts.background(actor, grant, !!(policy?.groups?.length || policy?.autoGroups), delegated?.rotate) };
        pending.set(actor, cached);
      }
      const result = await cached.task;
      if (result.until > Date.now() + 30_000 && background(actor) &&
          (!delegated || await delegated.current())) return result.token;
    } catch (error) {
      if (pending.get(actor) === cached) pending.delete(actor);
      throw error;
    }
    if (pending.get(actor) === cached) pending.delete(actor);
    return null;
  }
  const authorize: Host["brain"]["authorize"] = async (scope, action, q) => {
    if (scope.tenant !== tenant || !drives.includes(scope.drive)) return false;
    if (!q) return role === "worker" && ["connect", "sync", "index", "extract"].includes(action);
    if (!["read", "generate", "compare"].includes(action) || !q.audience.includes(q.actor)) return false;
    if (role === "worker" && !background(q.actor)) return false;
    if (!/^[0-9a-f-]{36}$/i.test(q.assignment) || !/^[1-9]\d*$/.test(q.assignmentRevision)) return false;
    const reading = action === "read" && q.audience.length === 1 && privateMetadata(q) && enrolled && internal;
    const owner = db.query<{ owner_id: string; destination: string; audience: string[] }>(
      `SELECT a.owner_id,g.destination,g.audience FROM assignments a LEFT JOIN assignment_groups g
       ON g.tenant=a.tenant AND g.assignment=a.id AND g.revision=a.revision AND g.status='active'
       WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3
       AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())`,
      [tenant, q.assignment, q.assignmentRevision],
    );
    // A preview may have only one reader. Keep its live directory check
    // unless the database also confirms an unshared, owner-only assignment.
    const [{ rows: [assignment] }, active] = await Promise.all([owner, reading && reading(q.actor)]);
    // A revoked enrolment must not fall through to a live directory lookup
    // when a contributor is previewing a shared assignment privately.
    if (!assignment || (reading && active !== true)) return false;
    const privateRead = action === "read" && q.audience.length === 1 &&
      assignment.owner_id === q.actor && !assignment.destination;
    if (privateRead && reading) return true;
    const sharedRead = action === "read" && q.audience.length > 1 && group(assignment.destination);
    const check = sharedRead ? selected : enabled;
    if (!(await Promise.all(q.audience.map(check))).every((v) => v === true)) return false;
    if (q.audience.length === 1 && assignment.owner_id === q.actor) return true;
    if (!group(assignment.destination) || !assignment.audience.includes(q.actor)) return false;
    // A single contributor may preview evidence privately. Shared reads require
    // the exact saved audience, independently rechecked against Graph by the core.
    return (
      q.audience.length === 1 ||
      JSON.stringify([...q.audience].sort()) === JSON.stringify([...assignment.audience].sort())
    );
  };
  const choicesFor = coalesceChecks((actor: string) => personalChoices(db, tenant, actor));
  const orchestration: Host["brain"]["orchestration"] = async (scope, q) => {
    const personal = q.audience.length === 1 && q.audience[0] === q.actor;
    if (scope.tenant !== tenant || !drives.includes(scope.drive) ||
        (role === "worker" && !background(q.actor))) return null;
    const metadata = personal && privateMetadata(q);
    const readChoices = personal && configured.length > 0;
    const [active, currentChoices] = await Promise.all([
      (metadata && internal ? internal : enabled)(q.actor),
      readChoices && metadata && enrolled ? choicesFor(q.actor) : undefined,
    ]);
    if (!active) return null;
    let backup: string | undefined;
    if (!personal && policy?.groups?.some((g) => g.backup)) {
      const {
        rows: [row],
      } = await db.query<{ destination: string }>(
        "SELECT destination FROM assignment_groups WHERE tenant=$1 AND assignment=$2 AND revision=$3 AND status='active'",
        [tenant, q.assignment, q.assignmentRevision],
      );
      const approved = policy.groups.find((g) => g.id === row?.destination)?.backup;
      if (approved && approved !== q.actor && q.audience.includes(approved)) backup = approved;
    }
    const route = personal ? destination(policy, q.actor, q.purpose) : undefined;
    if (personal && q.purpose.startsWith("Approved assignment ") && (!route || role !== "application"))
      return null;
    const choices = currentChoices ?? (readChoices ? await choicesFor(q.actor) : undefined);
    const enabledSources = configured.filter(source => choices?.enabled.includes(source));
    if (route?.mail && !enabledSources.includes("outlook")) return null;
    return {
      ...limits,
      revision: JSON.stringify([limits.revision, policy?.revision, ...(choices ? [choices.revision] : [])]),
      tools: limits.tools.filter((tool) => {
        return ["search", "procedure", "review", ...enabledSources].includes(tool);
      }),
      ...(limits.maxReplans
        ? { humanInput: { responder: q.actor, ...(backup ? { escalateTo: backup } : {}) } }
        : {}),
      objectiveVerification:
        route?.mail?.action === "outlook_send"
          ? { outlookSendIntent: route.key }
          : route?.mail
            ? { outlookDraftIntent: route.key }
            : route
              ? "destination"
              : "research",
      ...(route?.documents?.length
        ? { documentIntents: route.documents.map((_, i) => route.key + "-" + i) }
        : {}),
    };
  };
  const microsoftMessages: Host["brain"]["microsoftMessages"] =
    configured.some(source => source === "teams" || source === "teamsChannels" || source === "teamsMeetings" || source === "outlook")
      ? {
          request: settings.graphTiming ? timedMicrosoft(settings.graphTiming, request) : request,
          // Metadata has no credentials. Every Graph request still requires
          // a fresh delegated grant and live employee membership.
          ...(enrolled ? {
            permission: async (org, source, q) => tenant === org && q.audience.length === 1 &&
              q.audience[0] === q.actor && limits.tools.includes(source) &&
              (privateMetadata(q) || await enabled(q.actor))
              ? personalPermission(settings, q.actor, source) : null,
          } : {}),
          async delegated(org, source, q) {
            if (
              tenant !== org ||
              q.audience.length !== 1 ||
              q.audience[0] !== q.actor ||
              !limits.tools.includes(source)
            )
              return null;
            return personalGrant(settings, q.actor, source);
          },
        }
      : undefined;
  function connected(source: ExternalSource): Host["brain"]["gmail"] {
    if (!configured.includes(source)) return;
    return {
      request,
      ...(enrolled ? {
        permission: async (org, q) => tenant === org && q.audience.length === 1 &&
          q.audience[0] === q.actor && (privateMetadata(q) || await enabled(q.actor))
          ? personalPermission(settings, q.actor, source) : null,
      } : {}),
      async delegated(org, q) {
        if (org !== tenant || q.audience.length !== 1 || q.audience[0] !== q.actor) return null;
        return personalGrant(settings, q.actor, source);
      },
    };
  }
  const collaboration: Host["teams"]["collaboration"] = policy?.autoGroups || policy?.groups?.length
    ? {
        request,
        async rosterGrant(org, actor) {
          const token = org === tenant ? await reader(actor) : null;
          return token ? { tenant, actor, token } : null;
        },
        async authorize({ chat, destination, audience, action, lead }, phase) {
          if (
            chat.tenant !== tenant ||
            !group(destination) ||
            !audience.includes(chat.actor) ||
            (chat.kind === "group" && chat.conversation !== destination)
          )
            return false;
          if (["pause", "resume", "handoff", "cancel"].includes(action) && chat.actor !== lead) return false;
          const backup = policy.groups?.find((g) => g.id === destination)?.backup;
          if (action === "redirect" && chat.actor !== lead && chat.actor !== backup) return false;
          if (action === "takeover" && backup !== chat.actor) return false;
          const check = phase === "internal" && (action === "read" || action === "ask") ? selected : enabled;
          return (await Promise.all(audience.map(check))).every((v) => v === true);
        },
        allowText: (_, text) => settings.allowText(text),
        async authorizeMailbox({ chat, audience, destination }, { contributor, source, phase, excerpt }) {
          return (
            ((!!policy.shareMail && namedGroup(destination) && source === "outlook") ||
              (policy.autoGroups === true && isGroupChatId(destination) && audience.length === 2 &&
               policy.pairMail?.includes(source) === true)) &&
            audience.includes(contributor) &&
            (phase !== "search" || (chat.kind === "personal" && chat.actor === contributor)) &&
            role === "application" &&
            !!(await personalGrant(settings, contributor, source)) &&
            (excerpt === undefined || (await settings.allowText(excerpt)))
          );
        },
      }
    : undefined;
  const authorizeBackground: Host["teams"]["authorizeBackground"] = policy?.background
    ? async (target, action) => {
        if (target.tenant !== tenant || !drives.includes(target.drive) || !(await enabled(target.actor)))
          return false;
        if (action === "stop") return role === "application";
        if (settings.watches?.role === "application" && !await settings.watches.connected(target.actor))
          return false;
        if (
          (action === "resume") !== (role === "worker") ||
          !background(target.actor) ||
          (target.kind === "group" && !group(target.conversation))
        )
          return false;
        const { rows } = await db.query(
          `SELECT 1 FROM assignments a JOIN assignment_revisions r
         ON r.tenant=a.tenant AND r.assignment=a.id AND r.revision=a.revision
         LEFT JOIN assignment_groups g ON g.tenant=a.tenant AND g.assignment=a.id AND g.revision=a.revision
         WHERE a.tenant=$1 AND a.id=$2 AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
         AND r.purpose NOT LIKE 'Approved assignment %' AND
           (($5='personal' AND a.owner_id=$3 AND a.conversation=$4) OR
            ($5='group' AND g.destination=$4 AND $3=ANY(g.audience) AND g.status='active'))`,
          [tenant, target.assignment, target.actor, target.conversation, target.kind],
        );
        return rows.length === 1 && !!(await reader(target.actor));
      }
    : undefined;
  return { authorize, orchestration, choicesFor, microsoftMessages, gmail: connected("gmail"), slack: connected("slack"), github: connected("github"),
    collaboration, authorizeBackground, reader, group };
}
