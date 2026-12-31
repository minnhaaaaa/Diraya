import * as oidc from "openid-client";
import { decodeProtectedHeader } from "jose";
import { selectedResources, type Database } from "@diraya/company-brain";
import { cookie } from "./admin.ts";
import { policyResources, scopes, type TeamsPolicy } from "./permissions.ts";
import { personalChoices, type PersonalSource } from "./personal.ts";
import type { Locale, Reply } from "./replies.ts";

type Provider = "microsoft" | "google" | "slack";
type Grant = { token: string; until: number; subject: string; mailActions?: boolean; workspace?: string };
type Config = {
  tenant: string; appId: string; secret: string; db: Database; policy?: TeamsPolicy;
  env: Readonly<Record<string, string | undefined>>;
  active(actor: string): Promise<boolean>;
};
type Profile = {
  origin: string; tenant: string; actor: string; provider: Provider; locale: Locale;
  permissions: string[]; workspace?: string; domain?: string;
  microsoft: { id: string; secret: string };
  external?: { id: string; secret: string };
  current(): Promise<boolean>;
  save(grant: Grant): void;
  request: typeof fetch;
};
type Attempt = {
  ticket: Profile; until: number; provider: Provider;
  expectedNonce: string; pkceCodeVerifier: string; key: string;
};

const graph = "https://graph.microsoft.com";
const googleMail = "https://www.googleapis.com/auth/gmail.readonly";
const slackScope = "search:read.public";
const path = "/setup/sources/";
const correlation = "__Host-diraya-sources";
const flags = "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=";
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" };
const lifetime = 300_000;
const pending = new Map<string, Attempt>();

// One-use, short-lived handoffs. A link alone cannot link an account. Every
// provider flow first verifies the original Teams employee through Entra.
function remember(ticket: Profile, provider: Provider, until: number) {
  if (pending.size >= 512 || Date.now() >= until) throw new Error("Connection unavailable");
  const state = oidc.randomState();
  pending.set(state, { ticket, until, provider, expectedNonce: oidc.randomNonce(),
    pkceCodeVerifier: oidc.randomPKCECodeVerifier(), key: oidc.randomState() });
  setTimeout(() => pending.delete(state), until - Date.now()).unref();
  return state;
}

function finish(lang: Locale, success = false) {
  const text = lang === "ar"
    ? success ? "تم الربط. ارجع إلى محادثتك الخاصة مع دراية." : "تعذّر الربط. استخدم زر «ربط المصادر» في محادثتك الخاصة مع دراية للمحاولة مجددًا."
    : success ? "Connected. You can return to your private Diraya chat." :
      "Couldn’t connect. Use the “Connect sources” button in your private Diraya chat to try again.";
  return new Response(text, { status: success ? 200 : 403, headers: {
    ...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Language": lang,
    "Set-Cookie": correlation + "=" + flags + "0",
  } });
}

function client(a: Attempt) {
  const { tenant, microsoft, external, request } = a.ticket;
  const ms = a.provider === "microsoft";
  const credential = ms ? microsoft : external!;
  const login = "https://login.microsoftonline.com/" + tenant;
  const config = new oidc.Configuration(ms ? {
    issuer: login + "/v2.0", authorization_endpoint: login + "/oauth2/v2.0/authorize",
    token_endpoint: login + "/oauth2/v2.0/token", jwks_uri: login + "/discovery/v2.0/keys",
  } : {
    issuer: "https://accounts.google.com", authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    token_endpoint: "https://oauth2.googleapis.com/token", jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
  }, credential.id, { client_secret: credential.secret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost());
  config.timeout = 10;
  config[oidc.customFetch] = (url, init) => request(url, { ...init, redirect: "error", cache: "no-store",
    body: init.body instanceof Uint8Array ? new Uint8Array(init.body) : init.body });
  oidc.enableNonRepudiationChecks(config);
  return config;
}

async function authorize(ticket: Profile, provider: Provider, until: number) {
  const state = remember(ticket, provider, until);
  const a = pending.get(state)!;
  const redirect_uri = ticket.origin + path + provider;
  let url: URL;
  if (provider === "slack") {
    url = new URL("https://slack.com/oauth/v2/authorize");
    url.search = new URLSearchParams({ state, redirect_uri, user_scope: slackScope,
      client_id: ticket.external!.id, team: ticket.workspace! }).toString();
  } else {
    url = oidc.buildAuthorizationUrl(client(a), {
      state, redirect_uri, nonce: a.expectedNonce, code_challenge_method: "S256",
      code_challenge: await oidc.calculatePKCECodeChallenge(a.pkceCodeVerifier),
      ...(provider === "google"
        ? { scope: "openid email " + googleMail, hd: ticket.domain!, access_type: "online" }
        : { scope: ["openid", "profile", ...ticket.permissions.map(s => graph + "/" + s)].join(" ") }),
    });
  }
  return new Response(null, { status: 303, headers: {
    ...headers, Location: url.href, "Set-Cookie": correlation + "=" + a.key + flags + "300",
  } });
}

async function slack(a: Attempt, code: string): Promise<Grant> {
  const t = a.ticket;
  const credential = t.external!;
  const result = await t.request("https://slack.com/api/oauth.v2.access", {
    method: "POST", body: new URLSearchParams({ client_id: credential.id, client_secret: credential.secret,
      redirect_uri: t.origin + path + "slack", code }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const data = result.ok && await result.json();
  const user = data?.authed_user;
  if (!data?.ok || data.team?.id !== t.workspace || !t.workspace || user?.token_type !== "user" ||
      !/^[UW][A-Z0-9]+$/.test(user.id ?? "") || !user.scope?.split(",").includes(slackScope) ||
      !user.access_token) throw new Error("Unexpected Slack grant");
  const auth = await t.request("https://slack.com/api/auth.test", {
    method: "POST", headers: { Authorization: "Bearer " + user.access_token },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const identity = auth.ok && await auth.json();
  if (!identity.ok || identity.team_id !== t.workspace || identity.user_id !== user.id || identity.bot_id)
    throw new Error("Unexpected Slack identity");
  return { token: user.access_token, subject: user.id, workspace: t.workspace,
    until: Date.now() + 1000 * Math.min(user.expires_in ?? 3600, 3600) };
}

async function identify(a: Attempt, query: URLSearchParams): Promise<Grant> {
  const t = a.ticket;
  const config = client(a);
  const url = new URL(t.origin + path + a.provider);
  url.search = query.toString();
  const tokens = await oidc.authorizationCodeGrant(config, url, {
    expectedState: query.get("state")!, expectedNonce: a.expectedNonce, pkceCodeVerifier: a.pkceCodeVerifier,
  });
  const claims = tokens.claims();
  const grant = { token: tokens.access_token, until: Date.now() + Math.min(tokens.expires_in ?? 0, 3600) * 1000 };
  if (!claims || !tokens.id_token || !claims.sub || claims.exp * 1000 <= Date.now())
    throw new Error("Missing account proof");
  const granted = tokens.scope?.split(" ") ?? [];
  if (a.provider === "google") {
    if (claims.hd !== t.domain || !t.domain || claims.email_verified !== true || !granted.includes(googleMail))
      throw new Error("Unexpected Google account");
    return { ...grant, subject: claims.sub };
  }
  const { kid } = decodeProtectedHeader(tokens.id_token);
  const keys = oidc.getJwksCache(config)?.jwks.keys.filter(key => key.kid === kid);
  const issuer = (keys?.[0] as { issuer?: string } | undefined)?.issuer;
  if (!kid || keys?.length !== 1 ||
      (issuer && issuer !== claims.iss && issuer !== "https://login.microsoftonline.com/{tenantid}/v2.0") ||
      claims.tid !== t.tenant || claims.oid !== t.actor || claims.ver !== "2.0" ||
      claims.aud !== t.microsoft.id || (claims.azp !== undefined && claims.azp !== t.microsoft.id) ||
      !t.permissions.every(scope => granted.includes(scope) || granted.includes(graph + "/" + scope)))
    throw new Error("Unexpected work account");
  const me = await t.request(graph + "/v1.0/me?$select=id,userType", {
    headers: { Authorization: "Bearer " + grant.token }, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const employee = me.ok && await me.json();
  if (employee.id !== t.actor || employee.userType !== "Member") throw new Error("Wrong employee");
  return { ...grant, subject: t.actor };
}

export async function personalSources(req: Request): Promise<Response> {
  let lang: Locale = "en";
  try {
    const { pathname, searchParams: params } = new URL(req.url);
    if (req.method !== "GET") return finish(lang);
    const start = pathname === path + "start";
    const key = start ? "ticket" : "state";
    const id = params.get(key);
    const a = id && pending.get(id);
    if (!id || !a || params.getAll(key).length !== 1 || Date.now() >= a.until) return finish(lang);
    const t = a.ticket;
    lang = t.locale;
    if (start ? (a.key !== "" || params.size !== 1)
              : (pathname !== path + a.provider || !a.key || cookie(req.headers, correlation) !== a.key))
      return finish(lang);
    pending.delete(id);
    if (params.has("error") || !(await t.current())) return finish(lang);
    if (start) return await authorize(t, "microsoft", a.until);
    const code = params.get("code");
    if (!code || params.getAll("code").length !== 1 || code.length > 8192) return finish(lang);
    const grant = a.provider === "slack" ? await slack(a, code) : await identify(a, params);
    if (!grant.token || !(grant.until > Date.now()) || Date.now() >= a.until || !await t.current())
      return finish(lang);
    if (a.provider === "microsoft" && t.provider !== "microsoft") return await authorize(t, t.provider, a.until);
    t.save(grant);
    return finish(lang, true);
  } catch { return finish(lang); }
}

export function sourceConnections({ db, tenant, env, policy, appId, secret, active }: Config,
  request: typeof fetch = fetch) {
  const origin = env.DIRAYA_ADMIN_ORIGIN;
  const google = { id: env.DIRAYA_GMAIL_CLIENT_ID?.trim(), secret: env.DIRAYA_GMAIL_CLIENT_SECRET?.trim() };
  const slack = { id: env.DIRAYA_SLACK_CLIENT_ID?.trim(), secret: env.DIRAYA_SLACK_CLIENT_SECRET?.trim() };
  const grants = new Map<string, Grant & { revision: string }>();
  function available(source: PersonalSource) {
    if (!origin?.startsWith("https://") || new URL(origin).origin !== origin || !policyResources(policy, source).length)
      return false;
    if (source === "gmail") return !!(google.id && google.secret && policy?.gmailDomain);
    if (source === "slack") return !!(slack.id && slack.secret && policy?.slack?.length);
    return true;
  }
  async function personalToken(actor: string, source: PersonalSource, revision: string) {
    const key = actor + ":" + source;
    const grant = grants.get(key);
    if (!grant || grant.revision !== revision || grant.until <= Date.now() + 1000) return null;
    const { token, subject, workspace, mailActions } = grant;
    return { token, subject, workspace, ...(mailActions !== undefined ? {mailActions} : {}) };
  }
  async function connectPersonal(actor: string, enabled: PersonalSource[], locale: Locale): Promise<Reply | undefined> {
    const choices = await personalChoices(db, tenant, actor);
    const { revision } = choices;
    if (!origin || !await active(actor) || enabled.length !== choices.enabled.length ||
        !enabled.every(s => choices.enabled.includes(s))) return;
    for (const [key, grant] of grants) {
      if (grant.until <= Date.now() || (key.startsWith(actor + ":") && revision !== grant.revision)) grants.delete(key);
    }
    const buttons: {type: string; title: string; url: string}[] = [];
    const arabic = locale === "ar";
    for (const provider of ["microsoft", "google", "slack"] as const) {
      const sources = enabled.filter(s => available(s) &&
        (s === "gmail" ? "google" : s === "slack" ? "slack" : "microsoft") === provider);
      if (!sources.length) continue;
      const current = async () => {
        if (!await active(actor)) return false;
        const latest = await personalChoices(db, tenant, actor);
        if (latest.revision !== revision || !sources.every(s => latest.enabled.includes(s))) return false;
        const approved = await Promise.all(sources.map(async s =>
          (await selectedResources(db, tenant, s)).some(id => policyResources(policy, s).includes(id))));
        return approved.every(Boolean);
      };
      if (!await current()) continue;
      const permissions = ["User.Read"];
      if (sources.includes("teams")) permissions.push("Chat.Read");
      if (sources.includes("teamsChannels")) permissions.push("ChannelMessage.Read.All");
      if (sources.includes("teamsMeetings"))
        permissions.push("Calendars.ReadBasic", "OnlineMeetings.Read", "OnlineMeetingArtifact.Read.All");
      if (sources.includes("outlook")) permissions.push("Mail.Read");
      const credentials = provider === "google" ? google : slack;
      const ticket: Profile = {
        provider, tenant, origin, actor, locale, request, permissions, current,
        domain: policy?.gmailDomain, workspace: policy?.slack?.[0]?.id.split(":")[0],
        microsoft: { id: appId, secret },
        external: provider === "microsoft" ? undefined : { id: credentials.id!, secret: credentials.secret! },
        save(grant) {
          for (const s of sources) {
            const key = actor + ":" + s;
            const value = { ...grant, revision };
            grants.set(key, value);
            setTimeout(() => {
              if (grants.get(key) === value) grants.delete(key);
            }, grant.until - Date.now()).unref();
          }
        },
      };
      function addButton(title: string, request: Profile, mailActions = false) {
        const id = remember({ ...request,
          save: grant => request.save(sources.includes("outlook") ? { ...grant, mailActions } : grant),
        }, "microsoft", Date.now() + lifetime);
        pending.get(id)!.key = "";
        buttons.push({ type: "Action.OpenUrl", title, url: origin + path + "start?ticket=" + id });
      }
      const name = provider === "google" ? "Gmail" : provider === "slack" ? "Slack" : "Microsoft";
      addButton((arabic ? "ربط " : "Connect ") + name, ticket);
      if (sources.includes("outlook")) {
        // Searching mail must never silently request permission to write or send.
        const extra = scopes(policy, actor).filter(s => s.startsWith("Mail."));
        const draft = extra.includes("Mail.ReadWrite"), send = extra.includes("Mail.Send");
        if (draft || send) {
          const action = draft && send ? (arabic ? "تعديل البريد وإرساله" : "edit and send mail")
            : draft ? (arabic ? "تعديل البريد" : "edit mail") : (arabic ? "إرسال البريد" : "send mail");
          addButton((arabic ? "اختياري · Microsoft + " : "Optional · Microsoft + ") + action,
            { ...ticket, permissions: [...permissions.filter(s => s !== "Mail.Read"), ...extra] }, true);
        }
      }
    }
    if (!buttons.length) return;
    return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
      type: "AdaptiveCard", version: "1.4", lang: locale, rtl: arabic, body: [{ type: "TextBlock", wrap: true,
        text: arabic ? "أكّد حساب العمل لربط ما اخترته. تنتهي الروابط بعد خمس دقائق. لا يمكن قراءة المصادر قبل منح الإذن."
          : "Confirm your work account to connect your choices. Links expire in five minutes. Your private sources stay unavailable until you grant access." }],
      actions: buttons,
    } }] };
  }
  return { available, personalToken, connectPersonal };
}
