import * as oidc from "openid-client";
import { decodeProtectedHeader } from "jose";
import { selectedResources, type Database } from "@diraya/company-brain";
import { cookie } from "./admin.ts";
import { policyResources, scopes, type TeamsPolicy } from "./permissions.ts";
import { personalChoices, type PersonalSource } from "./personal.ts";
import type { SourceVault } from "../../company-brain/src/runtime.ts";
import { connectionSuccess, type Locale, type Reply } from "./replies.ts";

type Provider = "microsoft" | "google" | "slack" | "github";
const providers = ["microsoft", "google", "slack", "github"] as const satisfies readonly Provider[];
const providerNames = { microsoft: "Microsoft", google: "Gmail", slack: "Slack", github: "GitHub" };
type Grant = { token: string; until: number; subject: string; mailActions?: boolean; workspace?: string };
type Authorized = Grant & { refresh?: string; persistentSlack?: boolean };
export type SavedConnections = {
  revision: string; enabled: PersonalSource[]; connections: Record<string, string>;
};
type Credential = Pick<Authorized, "subject" | "workspace" | "mailActions" | "refresh"> & { slackToken?: string };
type Config = {
  vault?: SourceVault;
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
  persistent: boolean;
  save(grant: Authorized): Promise<void>;
  request: typeof fetch;
};
type Attempt = {
  ticket: Profile; until: number; provider: Provider;
  expectedNonce: string; pkceCodeVerifier: string; key: string;
};

const graph = "https://graph.microsoft.com";
const googleMail = "https://www.googleapis.com/auth/gmail.readonly";
const slackScope = "search:read.public";
const githubApi = "https://api.github.com/";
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
  const text = success ? connectionSuccess(lang) : lang === "ar"
    ? "تعذّر الربط. استخدم زر «ربط المصادر» في محادثتك الخاصة مع دراية للمحاولة مجددًا."
    : "Couldn’t connect. Use the “Connect sources” button in your private Diraya chat to try again.";
  return new Response(text, { status: success ? 200 : 403, headers: {
    ...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Language": lang,
    "Set-Cookie": correlation + "=" + flags + "0",
  } });
}

function client({ tenant, microsoft, external, request }: Profile, provider: Provider) {
  const ms = provider === "microsoft";
  const credential = ms ? microsoft : external!;
  const login = "https://login.microsoftonline.com/" + tenant;
  const config = new oidc.Configuration(ms ? {
    issuer: login + "/v2.0", authorization_endpoint: login + "/oauth2/v2.0/authorize",
    token_endpoint: login + "/oauth2/v2.0/token", jwks_uri: login + "/discovery/v2.0/keys",
  } : {
    userinfo_endpoint: "https://openidconnect.googleapis.com/v1/userinfo",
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
  } else if (provider === "github") {
    // A GitHub App ignores ordinary scopes. Its registration sets the
    // permissions. This value only requests an expiring, renewable token.
    url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({ state, redirect_uri, client_id: ticket.external!.id, scope: "offline_access",
      code_challenge: await oidc.calculatePKCECodeChallenge(a.pkceCodeVerifier), code_challenge_method: "S256",
      allow_signup: "false", prompt: "select_account" }).toString();
  } else {
    url = oidc.buildAuthorizationUrl(client(a.ticket, a.provider), {
      state, redirect_uri, nonce: a.expectedNonce, code_challenge_method: "S256",
      code_challenge: await oidc.calculatePKCECodeChallenge(a.pkceCodeVerifier),
      ...(provider === "google"
        ? { scope: "openid email " + googleMail, hd: ticket.domain!,
            ...(ticket.persistent ? { access_type: "offline", prompt: "consent" } : { access_type: "online" }) }
        : { scope: ["openid", "profile",
            ...(ticket.persistent && ticket.provider === "microsoft" ? ["offline_access"] : []),
            ...ticket.permissions.map(s => graph + "/" + s)].join(" ") }),
    });
  }
  return new Response(null, { status: 303, headers: {
    ...headers, Location: url.href, "Set-Cookie": correlation + "=" + a.key + flags + "300",
  } });
}

async function slackToken(t: Profile, fields: Record<string, string>, subject?: string): Promise<Authorized> {
  const credential = t.external!;
  const result = await t.request("https://slack.com/api/oauth.v2.access", {
    method: "POST", body: new URLSearchParams({ client_id: credential.id, client_secret: credential.secret, ...fields }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const data = result.ok && await result.json();
  const user = data?.authed_user ?? (subject ? data : undefined);
  const id = user?.id ?? subject;
  if (!data?.ok || (data.team?.id ?? (subject && t.workspace)) !== t.workspace || !t.workspace ||
      user?.token_type !== "user" || !/^[UW][A-Z0-9]+$/.test(id ?? "") || (subject && id !== subject) ||
      !user.scope?.split(",").includes(slackScope) || !user.access_token)
    throw new Error("Unexpected Slack grant");
  await checkSlack(t, id, user.access_token);
  return { token: user.access_token, subject: id, workspace: t.workspace,
    until: Date.now() + 1000 * Math.min(user.expires_in ?? 3600, 3600),
    refresh: user.refresh_token, persistentSlack: !user.refresh_token && user.expires_in === undefined };
}

async function checkSlack(t: Profile, subject: string, token: string) {
  const auth = await t.request("https://slack.com/api/auth.test", {
    method: "POST", headers: { Authorization: "Bearer " + token },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const identity = auth.ok && await auth.json();
  if (!identity.ok || identity.team_id !== t.workspace || identity.user_id !== subject || identity.bot_id)
    throw new Error("Unexpected Slack identity");
}

class Withdrawn extends Error {}

// GitHub reports OAuth failures with status 200 and an error field.
async function githubToken(t: Profile, fields: Record<string, string>, subject?: string): Promise<Authorized> {
  const credential = t.external!;
  const result = await t.request("https://github.com/login/oauth/access_token", {
    method: "POST", headers: { Accept: "application/json" },
    body: new URLSearchParams({ client_id: credential.id, client_secret: credential.secret, ...fields }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  const data = result.ok && await result.json();
  if (subject && data?.error === "bad_refresh_token") throw new Withdrawn("GitHub access ended");
  // Only a GitHub App user token starts with ghu_. A classic OAuth token can
  // carry write access to every repository the employee has.
  if (!data || data.error || data.token_type?.toLowerCase() !== "bearer" || data.scope ||
      !/^ghu_\w+$/.test(data.access_token ?? "") || !(data.expires_in > 0) || !/^ghr_\w+$/.test(data.refresh_token ?? ""))
    throw new Error("Unexpected GitHub grant");
  const id = await checkGithub(t, data.access_token);
  if (subject && id !== subject) throw new Error("Unexpected GitHub identity");
  return { token: data.access_token, subject: id, refresh: data.refresh_token,
    until: Date.now() + 1000 * Math.min(data.expires_in, 28_800) };
}

// The stable numeric ID survives a username change. Refuse the connection if
// the registered app was given any permission beyond reading.
async function checkGithub(t: Profile, token: string) {
  const read = async (resource: string) => {
    const reply = await t.request(githubApi + resource, {
      headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "Diraya" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!reply.ok) throw new Error("GitHub identity unavailable");
    return reply.json();
  };
  const [user, apps] = await Promise.all([read("user"), read("user/installations?per_page=100")]);
  if (!Number.isSafeInteger(user?.id) || user.id <= 0 || user.type !== "User" || !Array.isArray(apps?.installations) ||
      apps.total_count !== apps.installations.length ||
      !apps.installations.every((app: { permissions?: object }) => app?.permissions &&
        Object.values(app.permissions).every(level => level === "read")))
    throw new Error("Unexpected GitHub identity or permission");
  return String(user.id);
}

async function identify(a: Attempt, query: URLSearchParams): Promise<Authorized> {
  const t = a.ticket;
  const config = client(a.ticket, a.provider);
  const url = new URL(t.origin + path + a.provider);
  url.search = query.toString();
  const tokens = await oidc.authorizationCodeGrant(config, url, {
    expectedState: query.get("state")!, expectedNonce: a.expectedNonce, pkceCodeVerifier: a.pkceCodeVerifier,
  });
  const claims = tokens.claims();
  const grant = { token: tokens.access_token, refresh: tokens.refresh_token, until: Date.now() + Math.min(tokens.expires_in ?? 0, 3600) * 1000 };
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
  await checkMicrosoft(t, grant.token);
  return { ...grant, subject: t.actor };
}

async function checkMicrosoft(t: Profile, token: string) {
  const me = await t.request(graph + "/v1.0/me?$select=id,userType", {
    headers: { Authorization: "Bearer " + token }, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const employee = me.ok && await me.json();
  if (employee.id !== t.actor || employee.userType !== "Member") throw new Error("Wrong employee");
}

// A refresh is a new grant. Check the returned account and scopes again.
// A Microsoft login used only to prove ownership of a Google, Slack or GitHub handoff
// never supplies a renewal credential for Microsoft sources.
async function renew(t: Profile, saved: Credential): Promise<Authorized> {
  if (t.provider === "slack") {
    if (saved.workspace !== t.workspace) throw new Error("Workspace changed");
    if (saved.slackToken) {
      await checkSlack(t, saved.subject, saved.slackToken);
      return { token: saved.slackToken, until: Date.now() + 3_600_000,
        subject: saved.subject, workspace: saved.workspace, persistentSlack: true };
    }
    if (!saved.refresh) throw new Error("Missing Slack renewal");
    return slackToken(t, { grant_type: "refresh_token", refresh_token: saved.refresh }, saved.subject);
  }
  if (!saved.refresh) throw new Error("Missing renewal");
  if (t.provider === "github")
    return githubToken(t, { grant_type: "refresh_token", refresh_token: saved.refresh }, saved.subject);
  const config = client(t, t.provider);
  const ms = t.provider === "microsoft";
  const expected = ms ? t.permissions.map(p => graph + "/" + p) : [googleMail];
  const tokens = await oidc.refreshTokenGrant(config, saved.refresh,
    ms ? { scope: ["offline_access", ...expected].join(" ") } : undefined);
  const granted = tokens.scope?.split(" ") ?? [];
  if (!tokens.access_token || !tokens.expires_in ||
      !expected.every(p => granted.includes(p) || (ms && granted.includes(p.slice(graph.length + 1)))))
    throw new Error("Missing permission");
  if (ms) {
    if (saved.subject !== t.actor) throw new Error("Wrong employee");
    await checkMicrosoft(t, tokens.access_token);
  } else {
    const identity = await oidc.fetchUserInfo(config, tokens.access_token, saved.subject);
    if (!t.domain || identity.hd !== t.domain || identity.email_verified !== true)
      throw new Error("Wrong Google workspace");
  }
  return { subject: saved.subject, token: tokens.access_token, mailActions: saved.mailActions,
    until: Date.now() + 1000 * Math.min(tokens.expires_in, 3600), refresh: tokens.refresh_token ?? saved.refresh };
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
    const redirect_uri = t.origin + path + a.provider;
    const grant = a.provider === "slack" ? await slackToken(t, { redirect_uri, code })
      : a.provider === "github" ? await githubToken(t, { redirect_uri, code, code_verifier: a.pkceCodeVerifier })
      : await identify(a, params);
    if (!grant.token || !(grant.until > Date.now()) || Date.now() >= a.until || !await t.current())
      return finish(lang);
    if (a.provider === "microsoft" && t.provider !== "microsoft") return await authorize(t, t.provider, a.until);
    await t.save(grant);
    return finish(lang, true);
  } catch { return finish(lang); }
}

function providerOf(source: PersonalSource): Provider {
  return source === "gmail" ? "google" : source === "slack" || source === "github" ? source : "microsoft";
}

export function sourceConnections({ db, tenant, env, policy, appId, secret, active, vault }: Config,
  request: typeof fetch = fetch) {
  const origin = env.DIRAYA_ADMIN_ORIGIN;
  const google = { id: env.DIRAYA_GMAIL_CLIENT_ID?.trim(), secret: env.DIRAYA_GMAIL_CLIENT_SECRET?.trim() };
  const slack = { id: env.DIRAYA_SLACK_CLIENT_ID?.trim(), secret: env.DIRAYA_SLACK_CLIENT_SECRET?.trim() };
  const github = { id: env.DIRAYA_GITHUB_CLIENT_ID?.trim(), secret: env.DIRAYA_GITHUB_CLIENT_SECRET?.trim() };
  const grants = new Map<string, Grant & { revision: string }>();
  const refreshing = new Map<string, Promise<void>>();
  function available(source: PersonalSource) {
    if (!origin?.startsWith("https://") || new URL(origin).origin !== origin || !policyResources(policy, source).length)
      return false;
    if (source === "gmail") return !!(google.id && google.secret && policy?.gmailDomain);
    if (source === "slack") return !!(slack.id && slack.secret && policy?.slack?.length);
    if (source === "github") return !!(github.id && github.secret);
    return true;
  }
  function permissions(actor: string, sources: PersonalSource[], actions: boolean) {
    const list = ["User.Read"];
    if (sources.includes("teams")) list.push("Chat.Read");
    if (sources.includes("teamsChannels")) list.push("ChannelMessage.Read.All");
    if (sources.includes("teamsMeetings"))
      list.push("Calendars.ReadBasic", "OnlineMeetings.Read", "OnlineMeetingArtifact.Read.All");
    if (sources.includes("outlook")) {
      if (actions) list.push(...scopes(policy, actor).filter(s => s.startsWith("Mail.")));
      else list.push("Mail.Read");
    }
    return [...new Set(list)];
  }

  function context(actor: string, revision: string, provider: Provider, sources: PersonalSource[]) {
    const credentials = provider === "google" ? google : provider === "github" ? github : slack;
    const domain = provider === "google" ? policy?.gmailDomain : undefined;
    const workspace = provider === "slack" ? policy?.slack?.[0]?.id.split(":")[0] : undefined;
    const clientId = provider === "microsoft" ? appId : credentials.id;
    const binding = JSON.stringify([tenant, actor, revision, provider, appId, clientId, domain, workspace, sources]);
    return { binding, domain, workspace, credentials };
  }

  // Unrelated providers keep their own consent. A change to any Microsoft
  // scope requires a new Microsoft grant, never a wider silent refresh.
  function retainPersonal(actor: string, previous: SavedConnections, revision: string, enabled: PersonalSource[]) {
    const result: Record<string, string> = {};
    if (!vault || !previous.revision) return result;
    for (const provider of providers) {
      const sealed = previous.connections[provider];
      const sources = enabled.filter(s => providerOf(s) === provider);
      const prior = previous.enabled.filter(s => providerOf(s) === provider);
      if (!sealed || !sources.length || !sources.every(available) || sources.join() !== prior.join()) continue;
      try {
        const saved = vault.open(context(actor, previous.revision, provider, prior).binding, sealed);
        result[provider] = vault.seal(context(actor, revision, provider, sources).binding, saved);
      } catch {
        // A changed installation or an unreadable credential must reconnect.
      }
    }
    return result;
  }

  // Capture the expected ciphertext when the button is issued or a renewal
  // starts. A callback cannot undo a disconnect, newer connection or rotation.
  async function profile(actor: string, revision: string, provider: Provider, sources: PersonalSource[],
    locale: Locale, actions = false) {
    if (!origin || !sources.length || !sources.every(available)) return;
    const params = [tenant, actor, revision, provider];
    const entry = vault ? (await db.query<{ value: string | null }>(
      "SELECT connections->>$4::text AS value FROM teams_personal_choices WHERE tenant=$1 AND actor=$2 AND revision=$3",
      params)).rows[0]?.value : null;
    if (entry === undefined) return;
    const current = async () => {
      const [member, latest, approved] = await Promise.all([
        active(actor), personalChoices(db, tenant, actor),
        Promise.all(sources.map(async s =>
          (await selectedResources(db, tenant, s)).some(id => policyResources(policy, s).includes(id)))),
      ]);
      return member && latest.revision === revision && sources.every(s => latest.enabled.includes(s)) &&
        approved.every(Boolean);
    };
    const permitted = permissions(actor, sources, actions);
    const { credentials, domain, workspace, binding } = context(actor, revision, provider, sources);
    async function replace(value: string | null) {
      const result = await db.query(
        `UPDATE teams_personal_choices SET connections=CASE WHEN $6::text IS NULL THEN connections-$4::text
          ELSE jsonb_set(connections, ARRAY[$4::text], to_jsonb($6::text)) END
          WHERE tenant=$1 AND actor=$2 AND revision=$3 AND (connections->>$4::text) IS NOT DISTINCT FROM $5::text
          AND enabled @> $7::text[] RETURNING 1`, [...params, entry, value, sources]);
      return result.rows.length === 1;
    }
    const ticket: Profile = {
      provider, tenant, origin, actor, locale, request, permissions: permitted, current,
      persistent: !!vault, domain, workspace, microsoft: { id: appId, secret },
      external: provider === "microsoft" ? undefined : { id: credentials.id!, secret: credentials.secret! },
      async save({ token, subject, until, refresh, persistentSlack }) {
        const mailActions = sources.includes("outlook") ? actions : undefined;
        if (!token || !subject || !Number.isFinite(until) || until <= Date.now()) throw new Error("Invalid grant");
        if (vault) {
          const slackToken = provider === "slack" && persistentSlack ? token : undefined;
          if (!slackToken && (typeof refresh !== "string" || !refresh.trim() || refresh.length > 32768))
            throw new Error("Missing renewal credential");
          const sealed = vault.seal(binding, JSON.stringify({
            refresh, subject, workspace, slackToken, mailActions, permissions: permitted,
          }));
          if (!await replace(sealed)) throw new Error("Connection superseded");
        }
        for (const s of sources) {
          const key = actor + ":" + s;
          const value = { token, subject, until, workspace, mailActions, revision };
          grants.set(key, value);
          setTimeout(() => {
            if (grants.get(key) === value) grants.delete(key);
          }, until - Date.now()).unref();
        }
      },
    };
    return { ticket, binding, entry, replace };
  }

  async function restore(actor: string, source: PersonalSource, revision: string) {
    if (!vault || revision === "0") return;
    const choices = await personalChoices(db, tenant, actor);
    if (choices.revision !== revision || !choices.enabled.includes(source)) return;
    const provider = providerOf(source);
    const sources = choices.enabled.filter(s => providerOf(s) === provider);
    const record = await profile(actor, revision, provider, sources, "en");
    if (!record?.entry || !await record.ticket.current()) return;
    const saved: Credential & { permissions: string[] } = JSON.parse(vault.open(record.binding, record.entry));
    const actions = saved.mailActions === true;
    const permitted = permissions(actor, sources, actions);
    if (!saved.subject || JSON.stringify(permitted) !== JSON.stringify(saved.permissions)) return;
    // The stored permissions bind the previous opt-in. Renewal can never
    // upgrade a read-only grant to mail actions.
    const renewal = actions ? await profile(actor, revision, provider, sources, "en", true) : record;
    if (!renewal || renewal.entry !== record.entry) return;
    const { ticket } = renewal;
    try {
      const grant = await renew(ticket, saved);
      if (await ticket.current()) await ticket.save(grant);
    } catch (error) {
      // A temporary outage should not force an employee to sign in again.
      if (error instanceof Withdrawn || (error instanceof oidc.ResponseBodyError && error.error === "invalid_grant"))
        await renewal.replace(null);
    }
  }
  async function personalToken(actor: string, source: PersonalSource, revision: string) {
    const key = actor + ":" + source;
    const cached = () => {
      const grant = grants.get(key);
      if (!grant || grant.revision !== revision || grant.until <= Date.now() + 1000) return null;
      const { token, subject, workspace, mailActions } = grant;
      return { token, subject, ...(workspace && { workspace }),
        ...(mailActions !== undefined && { mailActions }) };
    };
    const usable = cached();
    if (usable || !vault) return usable;
    const id = JSON.stringify([actor, revision, providerOf(source)]);
    if (!refreshing.has(id)) refreshing.set(id, restore(actor, source, revision)
      .catch(() => {}).finally(() => refreshing.delete(id)));
    await refreshing.get(id);
    return cached();
  }
  async function connectPersonal(actor: string, enabled: PersonalSource[], locale: Locale,
    notify?: (provider: string) => Promise<void>): Promise<Reply | undefined> {
    const choices = await personalChoices(db, tenant, actor);
    const { revision } = choices;
    // Revoke stale in-memory access even when the directory is offline.
    for (const [key, grant] of grants) {
      if (grant.until <= Date.now() || (key.startsWith(actor + ":") && revision !== grant.revision)) grants.delete(key);
    }
    if (!enabled.length || !origin || enabled.length !== choices.enabled.length ||
        !enabled.every(s => choices.enabled.includes(s)) || !await active(actor)) return;
    const buttons: {type: string; title: string; url: string}[] = [];
    const arabic = locale === "ar";
    let mailOption: "upgrade" | "choice" | undefined;
    for (const provider of providers) {
      const sources = enabled.filter(s => providerOf(s) === provider);
      if (!sources.length) continue;
      const existing = await personalToken(actor, sources[0]!, revision);
      const name = providerNames[provider];
      async function addButton(title: string, actions = false) {
        const result = await profile(actor, revision, provider, sources, locale, actions);
        if (!result || !await result.ticket.current()) return;
        const ticket = result.ticket;
        const id = remember({ ...ticket, save: async grant => {
          await ticket.save(grant);
          if (notify) await Promise.resolve().then(() => notify(name)).catch(() => {});
        } }, "microsoft", Date.now() + lifetime);
        pending.get(id)!.key = "";
        buttons.push({ type: "Action.OpenUrl", title, url: origin + path + "start?ticket=" + id });
      }
      if (!existing) await addButton((arabic ? "ربط " : "Connect ") + name);
      if (sources.includes("outlook") && !existing?.mailActions) {
        const extra = permissions(actor, sources, true);
        const draft = extra.includes("Mail.ReadWrite"), send = extra.includes("Mail.Send");
        if (draft || send) {
          mailOption = existing ? "upgrade" : "choice";
          const action = draft && send ? (arabic ? "تعديل البريد وإرساله" : "edit and send mail")
            : draft ? (arabic ? "تعديل البريد" : "edit mail") : (arabic ? "إرسال البريد" : "send mail");
          await addButton((arabic ? "اختياري · Microsoft + " : "Optional · Microsoft + ") + action, true);
        }
      }
    }
    if (!buttons.length) return;
    const option = mailOption === "choice"
      ? (arabic ? "اختر زر Microsoft واحدًا فقط." : "Choose one Microsoft option.")
      : mailOption === "upgrade"
      ? (arabic ? "بريد Outlook متصل. صلاحيات البريد الإضافية اختيارية."
          : "Outlook is connected. Extra mail access is optional.") : "";
    const timing = vault
      ? arabic ? "الروابط صالحة لخمس دقائق. يُجدَّد الاتصال حتى تفصله أو ينتهي الإذن."
        : "Links expire in five minutes. Access renews until you disconnect or permission expires."
      : arabic ? "الروابط صالحة لخمس دقائق." : "Links expire in five minutes.";
    return { attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
      type: "AdaptiveCard", version: "1.4", lang: locale, rtl: arabic, body: [{ type: "TextBlock", wrap: true,
        text: [option, timing].filter(Boolean).join(" ") }],
      actions: buttons,
    } }] };
  }
  return { available, personalToken, connectPersonal, retainPersonal };
}
