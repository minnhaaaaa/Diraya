import type {
  Database,
  Deployment,
  Models,
  PrivateEvent,
  ProcessRole,
  ProductionProfile,
  TeamsIdentity,
} from "@diraya/company-brain";
import { readActivity, type Activity, type Address } from "./activity.ts";
import { Forbidden, verifyCaller, type SigningKeys } from "./auth.ts";
import type { Send } from "./connector.ts";
import { deliveries } from "./deliveries.ts";
import { SignInRefused, type entra } from "./entra.ts";
import type { Eligible } from "./policy.ts";
import { access } from "./access.ts";
import { execution } from "./actions.ts";
import { purpose, type TeamsPolicy } from "./permissions.ts";
import { interactions, watchCard } from "./interactions.ts";
import { notice, signInCard, type Locale, type Notice } from "./replies.ts";
import { signIns } from "./signins.ts";

export type DeploymentEvent =
  | "rejected"
  | "ignored"
  | "not_enabled"
  | "sign_in_requested"
  | "signed_in"
  | "sign_in_refused"
  | "sign_in_failed"
  | "delivered"
  | "unconfirmed"
  | "delivery_failed";

// Only `receive` creates sessions, after checking the whole request.
export type Session = Readonly<{ to: Address; locale: Locale; timeZone?: string; purpose?: string }>;

export type Settings = {
  policy?: TeamsPolicy;
  // The production server tracks long turns while returning the connector acknowledgement.
  acknowledgeEarly?: boolean;
  libraries?: ProductionProfile["libraries"];
  backgroundGrants?: Readonly<Record<string, string>>;
  request?: typeof fetch;
  appId: string;
  tenant: string;
  drives: readonly string[];
  db: Database;
  keys: SigningKeys;
  accounts: ReturnType<typeof entra>;
  send: Send;
  models: Models;
  limits: ProductionProfile["limits"];
  // A live check that this employee may use Diraya.
  eligible: Eligible;
  allowText: (text: string) => Promise<boolean>;
  // From the organisation's retention policy. Null only if it sets no deadline.
  retentionDays: number | null;
  // Event names only. Never questions, answers, sources, identities or tokens.
  report?: (event: DeploymentEvent, error?: unknown) => void;
  close?: () => Promise<void>;
};

const maxBody = 256 * 1024;
const maxQuestion = 2000;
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
  const waiting = signIns(db, tenant);
  const deliver = deliveries(db, tenant, settings.send);
  const sessions = new WeakSet<Session>();
  const enabled = async (actor: string) => (await eligible(tenant, actor)) === true;
  const allowText = async (text: string) => (await settings.allowText(text)) === true;
  const permissions = access(role, settings);

  async function tell(to: Address, kind: Notice, locale: Locale) {
    try {
      await deliver(to, "notice", notice(kind, locale));
    } catch (error) {
      report("delivery_failed", error);
    }
  }

  function open({ to, event, locale, timeZone }: Extract<Activity, { kind: "event" }>) {
    const command = !to.group && event.type === "message" && /^\/do\s+(\S+)\s+([\s\S]+)$/i.exec(event.text);
    const policy = settings.policy;
    const route =
      command && policy?.actions?.find((a) => a.key === command[1] && a.actors.includes(to.actor));
    if (route && command) event = { type: "message", text: command[2]!.trim() };
    const session: Session = Object.freeze({
      to,
      locale,
      ...(timeZone ? { timeZone } : {}),
      ...(policy && route ? { purpose: purpose(policy, route) } : {}),
    });
    sessions.add(session);
    return { session, event };
  }

  function problem(event: PrivateEvent): Notice | null {
    if (event.type !== "message") return null;
    return !event.text ? "no_text" : event.text.length > maxQuestion ? "too_long" : null;
  }

  async function begin(activity: Extract<Activity, { kind: "event" }>) {
    const { to, event, locale } = activity;
    const done = { status: 200 } as const;
    const refusal =
      problem(event) ??
      ((await allowText(event.type === "message" ? event.text : JSON.stringify(event))) ? null : "blocked");
    if (refusal) {
      await tell(to, refusal, locale);
      return done;
    }
    if (accounts.employee(to.actor, answerTime)) {
      const verified = open(activity);
      return settings.acknowledgeEarly ? ({ status: 200, resume: verified } as const) : verified;
    }
    // Save the question before asking Teams to sign the employee in.
    const id = await waiting.hold(activity);
    if (!id) return done;
    try {
      const link = "https://myapps.microsoft.com/?tenantId=" + encodeURIComponent(tenant);
      await settings.send(to, signInCard(id, "api://botid-" + appId, link, locale));
    } catch (error) {
      report("delivery_failed", error);
      await waiting.release(id);
      return { status: 503 } as const;
    }
    report("sign_in_requested");
    return done;
  }

  async function exchange({ to, id, token }: Extract<Activity, { kind: "exchange" }>) {
    const claim = await waiting.claim(id, to);
    // Status 412 tells Teams that the silent sign-in did not work.
    if (claim !== "claimed") return { status: claim === "duplicate" ? 200 : 412 } as const;
    try {
      await accounts.signIn(to.actor, token);
      const activity = await waiting.finish(id, to);
      report("signed_in");
      return { status: 200, ...(activity ? { resume: open(activity) } : {}) } as const;
    } catch (error) {
      const refused = error instanceof SignInRefused || error instanceof Forbidden;
      report(refused ? "sign_in_refused" : "sign_in_failed", error);
      const locale = await waiting.fail(to, id);
      if (locale) await tell(to, "sign_in_failed", locale);
      return { status: 412 } as const;
    }
  }

  async function receive(request: Request) {
    let activity: Activity | null;
    try {
      const caller = await verifyCaller(request.headers.get("authorization"), appId, keys);
      if (Number(request.headers.get("content-length")) > maxBody) throw new Forbidden("Oversized activity");
      const raw = await request.text();
      if (raw.length > maxBody) throw new Forbidden("Oversized activity");
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new Forbidden("Invalid activity");
      }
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
      accounts.forget(to.actor);
      report("not_enabled");
      if (activity.kind === "event") await tell(to, "not_enabled", activity.locale);
      return { status: 200 } as const;
    }
    if (activity.kind === "event") return begin(activity);
    if (activity.kind === "exchange") return exchange(activity);
    report("sign_in_refused");
    const locale = await waiting.fail(to);
    if (locale) await tell(to, "sign_in_failed", locale);
    return { status: 200 } as const;
  }

  const application: Pick<
    Deployment<Session, Admin>,
    "receive" | "deliverOnce" | "undelivered" | "interact"
  > = {
    receive,
    interact: interactions(settings, sessions, deliver),
    async deliverOnce({ to, locale, purpose }, { card, reference, planRevision, privateEvidence }) {
      try {
        const background = settings.policy?.background;
        const watch =
          !purpose &&
          !privateEvidence &&
          background &&
          Date.parse(background.until) > Date.now() &&
          background.actors.includes(to.actor) &&
          planRevision;
        const reply = watch ? watchCard(card, locale, reference, watch) : card;
        const messageId = await deliver(to, "reply", { attachments: [reply] });
        report(messageId ? "delivered" : "unconfirmed");
        return messageId ? { activity: to.id, messageId } : null;
      } catch (error) {
        report("delivery_failed", error);
        return null;
      }
    },
    undelivered: ({ to, locale }, status) =>
      tell(to, status === "ignored" ? "no_assignment" : "interrupted", locale),
  };

  return {
    host: {
      tenant,
      brain: {
        models,
        allowText: async (_, text) => allowText(text),
        authorize: permissions.authorize,
        orchestration: permissions.orchestration,
        microsoftMessages: permissions.microsoftMessages,
      },
      sharePoint: {
        request: settings.request,
        async grant(access) {
          if (access.tenant !== tenant || !drives.includes(access.drive)) return null;
          if (access.actor === null)
            return role === "worker" ? { ...access, token: await accounts.service() } : null;
          const token = await permissions.reader(access.actor);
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
          return {
            ...identity,
            current: async () => !!accounts.employee(to.actor) && (await enabled(to.actor)),
          };
        },
        opening: async (_, session) => ({
          purpose: session.purpose ?? "Answer an employee question from approved company sources",
          expiresAt: retentionDays === null ? null : new Date(Date.now() + retentionDays * 86_400_000),
        }),
        memory: {
          authorize: async (chat, action) =>
            action !== "remove" && chat.tenant === tenant && (await enabled(chat.actor)),
          allowText: async (_, text) => allowText(text),
        },
      },
    },
    ...(role === "application" ? application : {}),
    ...(settings.close ? { close: settings.close } : {}),
  };
}
