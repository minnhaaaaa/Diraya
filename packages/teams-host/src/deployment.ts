import type {
  Database,
  Deployment,
  Handled,
  Models,
  PrivateEvent,
  ProcessRole,
  ProductionProfile,
  TeamsIdentity,
} from "@diraya/company-brain";
import { activityBody, readActivity, type Activity, type Address } from "./activity.ts";
import { Forbidden, verifyCaller, type SigningKeys } from "./auth.ts";
import { NotSent, type Send } from "./connector.ts";
import { resultReply } from "./chat.ts";
import { deliveries } from "./deliveries.ts";
import { SignInRefused, VerificationUnavailable, type entra } from "./entra.ts";
import type { Eligible } from "./policy.ts";
import { access, researchPurpose } from "./access.ts";
import { execution } from "./actions.ts";
import { purpose, type TeamsPolicy } from "./permissions.ts";
import { personalPermission, configuredSources, personalGrant, personalSnapshot, type PersonalSource } from "./personal.ts";
import { personalSettingsRequest, welcome } from "./personal-settings.ts";
import { conversationIntent } from "./conversation.ts";
import { interactions, withWatch } from "./interactions.ts";
import { notice, signInCard, type Locale, type Notice, type Reply } from "./replies.ts";
import { signIns } from "./signins.ts";

export type DeploymentEvent =
  | "rejected"
  | "ignored"
  | "not_enabled"
  | "sign_in_requested"
  | "exchange_unconfirmed"
  | "verification_unavailable"
  | "signed_in"
  | "sign_in_refused"
  | "sign_in_failed"
  | "delivered"
  | "unconfirmed"
  | "delivery_failed";

// Only `receive` creates sessions, after checking the whole request.
export type Session = Readonly<{
  to: Address;
  locale: Locale;
  timeZone?: string;
  purpose?: string;
  privateQuestion?: boolean;
  intent?: string;
  greeting?: boolean;
  offerPersonal?: boolean;
  personalRevision?: string;
  personalSelections?: Readonly<Partial<Record<PersonalSource, string>>>;
}>;

export type Settings = {
  callPilot?: import("./call-pilot.ts").CallPilot;
  github?: import("@diraya/company-brain").GitHubConnection;
  policy?: TeamsPolicy;
  available?: (source: PersonalSource) => boolean;
  retainPersonal?: ReturnType<typeof import("./source-connections.ts").sourceConnections>["retainPersonal"];
  connectPersonal?: (actor: string, enabled: PersonalSource[], locale: Locale,
    notify?: (provider: string) => Promise<void>) => Promise<Reply | undefined>;
  personalToken?: (actor: string, source: PersonalSource, revision: string) => Promise<{
    token: string; subject: string; workspace?: string; privateChannels?: boolean; mailActions?: boolean;
  } | null>;
  // The production server tracks long turns while returning the connector acknowledgement.
  acknowledgeEarly?: boolean;
  libraries?: ProductionProfile["libraries"];
  backgroundGrants?: Readonly<Record<string, string>>;
  watches?: import("../../company-brain/src/runtime.ts").WatchAccess;
  request?: typeof fetch;
  appId: string;
  tenant: string;
  drives: readonly string[];
  db: Database;
  keys: SigningKeys;
  accounts: ReturnType<typeof entra>;
  oauth: import("./bot-oauth.ts").BotOAuth;
  send: Send;
  pdfLink?: import("./replies.ts").PdfLink;
  models: Models;
  limits: ProductionProfile["limits"];
  // A live check that this employee may use Diraya.
  eligible: Eligible;
  // Internal checks during a read-only turn still verify the tenant
  // revision, employee selection and session. External boundaries use eligible.
  enrolled?: Eligible;
  allowText: (text: string) => Promise<boolean>;
  // From the organisation's retention policy. Null only if it sets no deadline.
  retentionDays: number | null;
  // Event names only. Never questions, answers, sources, identities or tokens.
  timing?: Parameters<typeof deliveries>[3];
  graphTiming?: (entry: { event: "graph_timing"; stage: string; status: number; elapsedMs: number }) => void;
  report?: (event: DeploymentEvent, error?: unknown) => void;
  close?: () => Promise<void>;
};

const maxQuestion = 2000;
const greeting = /^(?:hi|hello|hey|مرحبا|مرحبًا|مرحباً|أهلا|أهلًا|أهلاً|السلام عليكم)\s*[.!?؟،,…]*$/iu;
// A slow question can receive a plain status message. Do not imply that
// commands, approval cards, sign-in, or a settings request start research.
function question(session: Session, event: PrivateEvent) {
  if (event.type !== "message" || session.purpose || session.greeting || session.offerPersonal) return false;
  const text = session.intent ?? event.text;
  if (session.to.group && /^\/ask\s+[1-9١-٩۱-۹][0-9٠-٩۰-۹]*\s+\S/iu.test(text)) return true;
  if (session.intent || text.startsWith("/") || personalSettingsRequest(text) || greeting.test(text)) return false;
  return /[?؟]$/u.test(text) ||
    /^(?:who|what|when|where|why|which|how|ما|متى|أين|من|لماذا|كيف|هل|شو|وين)\s+\S/iu.test(text);
}

// Ask for a new sign-in early, so that access does not run out during an answer.
const answerTime = 10 * 60_000;

// Connects verified Teams chats and each employee's own Microsoft access to the Company Brain.
export function teamsDeployment<Admin = Session>(
  role: ProcessRole,
  settings: Settings,
): Deployment<Session, Admin> {
  const { appId, tenant, drives, db, keys, accounts, models, eligible, retentionDays } = settings;
  if (!appId || !tenant || !drives.length) throw new Error("Invalid Teams deployment");
  if (retentionDays !== null && !(retentionDays > 0)) throw new Error("Invalid retention period");
  const report = settings.report ?? (() => {});
  const { oauth } = settings;
  const { connectionName } = oauth;
  const waiting = signIns(db, tenant, connectionName);
  const deliver = deliveries(db, tenant, settings.send, settings.timing);
  const sessions = new WeakSet<Session>();
  const questions = new WeakSet<Session>();
  // Private operation submissions reach the core only after the interaction
  // handler checks live membership. This marks the kind of turn, never a grant.
  const privateOperations = new WeakSet<Session>();
  const enabled = async (actor: string) => (await eligible(tenant, actor)) === true;
  const allowText = async (text: string) => (await settings.allowText(text)) === true;
  const policy = settings.policy;
  const offersPersonal = role === "application" && configuredSources(settings).length > 0;
  // Personal searches recheck the employee at every delegated grant. Their
  // availability alone must not send every internal read to the directory.
  const readOnly = !policy?.actions?.length && !policy?.background;
  const enrolled = role === "application" ? settings.enrolled : undefined;
  const internal = enrolled
    ? async (actor: string) => !!accounts.employee(actor) && await enrolled(tenant, actor) === true
    : enabled;
  const permissions = access(role, settings, internal, enrolled);

  // Only a verified employee turn can establish this tenant-local Bot Service
  // identity. A chat roster or assignment alone must never supply a sender ID.
  const readers = new Map<string, { id: string }>();
  function rememberReader(to: Address) {
    if (role === "application" && (policy?.autoGroups || policy?.groups?.length) && accounts.usesBotGrant(to.actor))
      readers.set(to.actor, { id: to.from.id });
  }

  function forget(actor: string) {
    readers.delete(actor);
    accounts.forget(actor);
  }

  async function fileReader(actor: string) {
    const from = readers.get(actor);
    if (from && !accounts.employee(actor)) {
      if (!await enabled(actor)) {
        forget(actor);
        return null;
      }
      const grant = await oauth.get({ actor, from });
      if (!grant) return null;
      // An idle teammate must still have their own verified delegated access.
      await accounts.fromBot(actor, grant, () => readers.get(actor) === from);
    }
    return permissions.reader(actor);
  }

  async function tell(to: Address, kind: Notice, locale: Locale) {
    try {
      await deliver(to, "notice", notice(kind, locale));
    } catch (error) {
      report("delivery_failed", error);
    }
  }

  async function open({ to, event, locale, timeZone }: Extract<Activity, { kind: "event" }>, received = Date.now()) {
    const command = !to.group && event.type === "message" && /^\/do\s+(\S+)\s+([\s\S]+)$/i.exec(event.text);
    const route =
      command && policy?.actions?.find((a) => a.key === command[1] && a.actors.includes(to.actor));
    if (route && command) event = { type: "message", text: command[2]!.trim() };
    const intent = event.type === "message" && !route && (policy?.autoGroups || policy?.groups?.length)
      ? conversationIntent(event.text, !!to.group) : undefined;
    const session: Session = Object.freeze({
      to,
      locale,
      intent,
      greeting: !route && !to.group && event.type === "message" && greeting.test(event.text),
      ...(!to.group && (offersPersonal || event.type === "message") ? await personalSnapshot(db, tenant, to.actor) : {}),
      // A contribution starts in a private chat but still requires live group checks.
      privateQuestion: !route && !intent && !to.group && event.type === "message" && !event.text.startsWith("/"),
      ...(timeZone ? { timeZone } : {}),
      ...(policy && route ? { purpose: purpose(policy, route) } : {}),
    });
    sessions.add(session);
    if (question(session, event)) {
      questions.add(session);
      const actor = to.actor;
      deliver.whenSlow(to, locale, received, async () => await enabled(actor) && !!accounts.employee(actor));
    }
    return { session, event };
  }

  function problem(event: PrivateEvent): Notice | null {
    if (event.type !== "message") return null;
    return !event.text ? "no_text" : event.text.length > maxQuestion ? "too_long" : null;
  }

  async function begin(activity: Extract<Activity, { kind: "event" }>, received: number) {
    const { to, event, locale } = activity;
    const done = { status: 200 } as const;
    const refusal =
      problem(event) ??
      ((await allowText(event.type === "message" ? event.text : JSON.stringify(event))) ? null : "blocked");
    if (refusal) {
      await tell(to, refusal, locale);
      return done;
    }
    if (!to.group && event.type === "message") {
      const hello = greeting.test(event.text);
      // Introduce Diraya before a first sign-in, even if the employee opens
      // with a question. The original question continues through SSO below.
      if (hello || !accounts.employee(to.actor, answerTime)) {
        const intro = await welcome(settings, to, locale);
        if (intro) await deliver(to, "notice", intro).catch(error => report("delivery_failed", error));
        if (hello) {
          if (!intro) await tell(to, "no_assignment", locale);
          return done;
        }
      }
    }
    // Bot Service can still have the employee's grant after a host restart.
    if (!accounts.employee(to.actor, answerTime) && accounts.usesBotGrant(to.actor)) {
      try {
        const grant = await oauth.get(to);
        if (grant && grant.until > Date.now() + answerTime) {
          await accounts.fromBot(to.actor, grant);
          rememberReader(to);
        }
      } catch (error) {
        report("sign_in_failed", error);
        await tell(to, "sign_in_failed", locale);
        return done;
      }
    }
    if (accounts.employee(to.actor, answerTime)) {
      const verified = await open(activity, received);
      return settings.acknowledgeEarly ? ({ status: 200, resume: verified } as const) : verified;
    }
    const resource = await oauth.resource(to, locale).catch((error: unknown) => {
      report("sign_in_failed", error);
      return null;
    });
    if (!resource) {
      await tell(to, "sign_in_failed", locale);
      return done;
    }
    const held = await waiting.hold(activity, resource.tokenExchangeResource?.id);
    if (held === "duplicate") return done;
    if (held === "busy") {
      await tell(to, "sign_in_pending", locale);
      return done;
    }
    try {
      await settings.send(to, signInCard(connectionName, resource, locale));
    } catch (error) {
      if (!(error instanceof NotSent)) {
        // Teams may already show this card. Keep its exchange ID and deduplicate redelivery.
        report("unconfirmed", error);
        return done;
      }
      report("delivery_failed", error);
      await waiting.release(held.id);
      return { status: 503 } as const;
    }
    report("sign_in_requested");
    return done;
  }

  type Callback = Exclude<Activity, { kind: "event" }>;
  const exchanges = new Map<string, { id: string; pending: Promise<Handled<Session>> }>();

  async function complete(callback: Callback, priorExchange?: string): Promise<Handled<Session>> {
    const { to } = callback;
    const exchange = callback.kind === "exchange" ? callback : undefined;
    const fallback = exchange ? {
      status: 412 as const,
      body: { id: exchange.id, connectionName, failureDetail: "Unable to exchange token." },
    } : { status: 404 as const };
    const done: Handled<Session> = { status: 200, ...(exchange ? { body: { id: exchange.id, connectionName } } : {}) };
    if (callback.kind === "sign_in_failure") {
      const held = await waiting.interactive(to);
      if (!held) return done;
      report("sign_in_refused");
      const original = { ...to, id: held.activity };
      try {
        const { signInLink } = await oauth.resource(original, held.locale);
        await settings.send(original, signInCard(connectionName, { signInLink }, held.locale)).catch(error => {
          if (error instanceof NotSent) throw error;
          report("unconfirmed", error);
        });
      } catch (error) {
        report("sign_in_failed", error);
        await tell(original, "sign_in_failed", held.locale);
      }
      return done;
    }
    const claim = await waiting.claim(to, exchange?.id ?? priorExchange);
    if (claim === "duplicate") return done;
    if (claim === "unknown") return { status: fallback.status };
    const { id } = claim;
    try {
      if (callback.kind === "exchange") {
        await accounts.signIn(to.actor, callback.token, async () => {
          // Only reached after validating the Teams assertion. A lost response
          // can still leave a usable grant in Microsoft's token store.
          try {
            return await oauth.exchange(to, callback.token);
          } catch (error) {
            report("exchange_unconfirmed", error);
            // Graph must independently verify the employee before any search.
            // No grant means a 412 and the original question stays pending.
            return oauth.get(to).catch(() => null);
          }
        });
      } else {
        const grant = await oauth.get(to, callback.code).catch(() => { throw new VerificationUnavailable(); });
        if (!grant) {
          await waiting.retry(to, id);
          return fallback;
        }
        await accounts.fromBot(to.actor, grant);
      }
      if (!await enabled(to.actor)) throw new Forbidden("Employee no longer enabled");
      const activity = await waiting.finish(id, to);
      if (!activity) {
        forget(to.actor);
        return fallback;
      }
      rememberReader(to);
      report("signed_in");
      return { ...done, resume: await open(activity) };
    } catch (error) {
      forget(to.actor);
      if (error instanceof VerificationUnavailable) {
        report("verification_unavailable", error);
        await waiting.retry(to, id);
        return exchange ? fallback : { status: 503 as const };
      }
      const refused = error instanceof SignInRefused || error instanceof Forbidden;
      report(refused ? "sign_in_refused" : "sign_in_failed", error);
      if (exchange && error instanceof SignInRefused) {
        // A 412 displays the existing card's Microsoft button. Keep its question.
        await waiting.retry(to, id);
        return fallback;
      }
      const locale = await waiting.fail(to, id);
      if (locale) await tell(to, "sign_in_failed", locale);
      return refused ? fallback : { status: 503 as const };
    }
  }

  async function authenticate(callback: Callback) {
    if (callback.connectionName !== undefined && callback.connectionName !== connectionName)
      return { status: 412 } as const;
    const { to } = callback;
    const key = JSON.stringify([to.actor, to.from.id, to.bot.id, to.conversation, !!to.group]);
    const other = exchanges.get(key);
    if (callback.kind !== "exchange") {
      // Verification can arrive while the prompt is still claimed. Bind it
      // to that exchange so a later question cannot inherit this callback.
      if (other && callback.kind === "verify") {
        const { status } = await other.pending;
        if (status === 200) return { status: 200 as const };
        return complete(callback, other.id);
      }
      return complete(callback);
    }
    if (other) {
      if (other.id !== callback.id) return { status: 412 as const };
      const { status, body } = await other.pending;
      return { status, body };
    }
    const pending = complete(callback);
    exchanges.set(key, { id: callback.id, pending });
    try {
      return await pending;
    } finally {
      exchanges.delete(key);
    }
  }

  async function receive(request: Request) {
    const received = Date.now();
    let activity: Activity | null;
    try {
      const caller = await verifyCaller(request.headers.get("authorization"), appId, keys);
      const { body } = await activityBody(request);
      activity = readActivity(body, caller, tenant);
    } catch (error) {
      report("rejected", error);
      if (error instanceof Forbidden) return null;
      throw error;
    }
    if (!activity) {
      report("ignored");
      return { status: 200 } as const;
    }
    const { to } = activity;
    if (to.group && !permissions.group(to.conversation)) return { status: 200 } as const;
    if (!(await enabled(to.actor))) {
      forget(to.actor);
      report("not_enabled");
      if (activity.kind === "event") await tell(to, "not_enabled", activity.locale);
      return { status: 200 } as const;
    }
    if (activity.kind === "event") return begin(activity, received);
    return authenticate(activity);
  }

  const choicesCurrent = async ({ to, personalRevision }: Session) =>
    personalRevision === undefined || (await permissions.choicesFor(to.actor)).revision === personalRevision;

  const interact = interactions(settings, sessions, deliver);
  const application: Pick<
    Deployment<Session, Admin>,
    "receive" | "deliverOnce" | "undelivered" | "interact"
  > = {
    receive,
    async interact(turn, service) {
      const handled = await interact(turn, service);
      if (typeof handled === "number") deliver.cancel(turn.session.to);
      else if (enrolled && !turn.session.to.group && turn.event.type === "submit" &&
          turn.session.personalSelections?.outlook) {
        // A consumed mail choice resumes an assignment. A decision must still
        // match the actor's saved operation and revision in actionReference.
        // Keep clarification, sharing and other submissions on their own path.
        const { data } = turn.event;
        if (handled?.type === "resume") privateOperations.add(turn.session);
        else if (data && typeof data === "object" && "operation" in data && typeof data.operation === "string" &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.operation)) {
          const { actor, conversation } = turn.session.to;
          const { rows } = await db.query(
            `SELECT 1 FROM assignment_drafts WHERE tenant=$1 AND actor=$2 AND conversation=$3
             AND group_version=0 AND execution_digest IS NOT NULL AND operation=$4`,
            [tenant, actor, conversation, data.operation],
          );
          if (rows.length === 1) privateOperations.add(turn.session);
        }
      }
      return handled;
    },
    async deliverOnce(session, { status, card, reference, planRevision, privateEvidence, personalSources }) {
      try {
        const { to, locale, purpose } = session;
        if (!sessions.has(session) || to.group || to.tenant !== tenant) return null;
        deliver.cancel(to);
        const background = settings.policy?.background;
        const watch =
          !purpose &&
          !privateEvidence &&
          background &&
          Date.parse(background.until) > Date.now() &&
          background.actors.includes(to.actor) &&
          planRevision;
        const result = resultReply(card, settings.pdfLink);
        const reply = watch ? withWatch(result, locale, reference, watch) : result;
        // A worker or a fresh connection cannot stand in for the grants used
        // to render this answer. A changed selection invalidates the old links.
        async function canSend() {
          if ((enrolled || session.personalRevision !== undefined) && !await enabled(to.actor)) return false;
          const current = await Promise.all((personalSources ?? []).map(async source => {
            const expected = session.personalSelections?.[source];
            if (!expected) return false;
            // enabled() above already checked live membership for this delivery.
            return !!await (enrolled && (readOnly || session.privateQuestion)
              ? personalPermission(settings, to.actor, source, expected)
              : personalGrant(settings, to.actor, source, expected));
          }));
          return current.every(Boolean) && !!accounts.employee(to.actor) && await choicesCurrent(session);
        }
        const messageId = await deliver(to, "reply", reply,
          status === "verified" && !purpose && "text" in result ? "answer" : "other", undefined, canSend);
        report(messageId ? "delivered" : "unconfirmed");
        return messageId ? { activity: to.id, messageId } : null;
      } catch (error) {
        report("delivery_failed", error);
        return null;
      }
    },
    async undelivered(session, status) {
      const { to, locale } = session;
      const reason = status === "ignored" ? "no_assignment" : "interrupted";
      // A slow question may already have used its notice slot. Its terminal
      // failure must still reach the employee, once, in place of the answer.
      if (!questions.has(session)) return tell(to, reason, locale);
      await deliver(to, "reply", notice(reason, locale)).catch(error => report("delivery_failed", error));
    },
  };

  return {
    host: {
      tenant,
      brain: {
        models,
        allowText: async (_, text) => allowText(text),
        authorize: permissions.authorize,
        orchestration: permissions.orchestration,
        github: settings.github,
        microsoftMessages: permissions.microsoftMessages,
        gmail: permissions.gmail,
        slack: permissions.slack,
      },
      sharePoint: {
        request: settings.request,
        async grant(access) {
          if (access.tenant !== tenant || !drives.includes(access.drive)) return null;
          if (access.actor === null)
            return role === "worker" ? { ...access, token: await accounts.service() } : null;
          const token = await fileReader(access.actor);
          return token ? { ...access, token } : null;
        },
      },
      teams: {
        execution: role === "application" ? execution(settings) : undefined,
        collaboration: permissions.collaboration,
        authorizeBackground: permissions.authorizeBackground,
        async verify(session) {
          if (!sessions.has(session)) return null;
          const { to, locale, timeZone } = session;
          const identity: TeamsIdentity = {
            tenant,
            actor: to.actor,
            conversation: to.conversation,
            activity: to.id,
            kind: to.group ? "group" : "personal",
            locale,
            ...(timeZone ? { timeZone } : {}),
          };
          // The enrolment check and employee choices use separate databases.
          // Recheck both for each internal read. Generation, source access,
          // action authorisation and delivery each retain their live gate.
          if (enrolled && !to.group && (session.privateQuestion || privateOperations.has(session))) return {
            ...identity,
            parallelMemoryChecks: true,
            current: async () => {
              if (!accounts.employee(to.actor)) return false;
              const [allowed, unchanged] = await Promise.all([internal(to.actor), choicesCurrent(session)]);
              return allowed && unchanged && !!accounts.employee(to.actor);
            },
          };
          return {
            ...identity,
            current: async () => !!accounts.employee(to.actor) &&
              await choicesCurrent(session) &&
              (await (to.group && readOnly ? internal : enabled)(to.actor)),
          };
        },
        opening: async (_, session) => ({
          purpose: session.purpose ?? researchPurpose,
          offerMail: !!session.privateQuestion && !session.purpose && role === "application",
          expiresAt: retentionDays === null ? null : new Date(Date.now() + retentionDays * 86_400_000),
        }),
        memory: {
          // Assignment memory also calls this turn's current() on every guard.
          // For routed private turns these metadata checks can run in parallel.
          // They cannot grant access to a provider or approve an action.
          authorize: async (chat, action) =>
            action !== "remove" && chat.tenant === tenant && (await internal(chat.actor)),
          allowText: async (_, text) => allowText(text),
        },
      },
    },
    ...(role === "application" ? application : {}),
    ...(settings.close ? { close: settings.close } : {}),
  };
}
