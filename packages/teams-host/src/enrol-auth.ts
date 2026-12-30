import { decodeProtectedHeader } from "jose";
import * as oidc from "openid-client";
import { cookie, sessionCookie } from "./admin.ts";

type Settings = { origin: string; appId: string; secret: string; setupTenant?: string };
export type EnrolSession = { tenant: string; actor: string; access: string; csrf: string };
type Attempt = {
  expectedState: string; expectedNonce: string; pkceCodeVerifier: string;
  previous: string | undefined; until: number; language: string;
};

const issuer = "https://login.microsoftonline.com/{tenantid}/v2.0";
const graph = "https://graph.microsoft.com";
const permissions = ["User.Read", "Sites.Read.All", "Files.Read.All"];
const globalAdministrator = "62e90394-69f5-4237-9190-012177145e10";
const personalAccounts = "9188040d-6c67-4c5b-b112-36a304b66dad";
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const loginCookie = "__Host-diraya-enrol-login";
const secure = "; Secure; HttpOnly; Path=/; SameSite=";

// Entra's organisations key set also contains tenant-specific keys. Verify the
// scope of the key used by openid-client in addition to the signed token issuer.
function acceptsIssuer(client: oidc.Configuration, token: string, expected: string) {
  const { kid } = decodeProtectedHeader(token);
  const matches = oidc.getJwksCache(client)?.jwks.keys.filter((key) => key.kid === kid);
  if (!kid || matches?.length !== 1) return false;
  const keyIssuer = (matches[0] as { issuer?: string }).issuer;
  return keyIssuer === issuer || keyIssuer === expected;
}

function language(req: Request) {
  const lang = new URL(req.url).searchParams.get("lang");
  return lang === "en" || lang === "ar" ? "lang=" + lang : "";
}

export function enrolAuth(
  { origin, appId, secret, setupTenant }: Settings,
  request: typeof fetch = fetch,
  firstRun?: (session: EnrolSession, lang: string) => Promise<string | undefined>,
) {
  if (!origin.startsWith("https://") || new URL(origin).origin !== origin || !guid.test(appId) || !secret.trim())
    throw new Error("Invalid Microsoft setup configuration");
  const redirect = origin + "/setup/microsoft";
  if (setupTenant !== undefined && (!guid.test(setupTenant) || setupTenant === personalAccounts))
    throw new Error("Invalid setup directory");
  const login = "https://login.microsoftonline.com/" + (setupTenant ?? "organizations");
  const expectedIssuer = setupTenant ? issuer.replace("{tenantid}", setupTenant) : issuer;
  const attempts = new Map<string, Attempt>();
  const sessions = new Map<string, EnrolSession & { until: number; subject: string }>();
  let discovery: Promise<oidc.Configuration> | undefined;
  function configuration() {
    // Discovery enables openid-client's Microsoft tenant-specific issuer checks.
    return discovery ??= oidc.discovery(new URL(login + "/v2.0"), appId,
      { client_secret: secret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost(), {
        execute: [oidc.enableNonRepudiationChecks], timeout: 10,
        [oidc.customFetch]: (url, init) => request(url, {
          ...init, redirect: "error",
          body: init.body instanceof Uint8Array ? new Uint8Array(init.body) : init.body,
        }),
      }).then((client) => {
        const metadata = client.serverMetadata();
        if (metadata.issuer !== expectedIssuer || metadata.authorization_endpoint !== login + "/oauth2/v2.0/authorize"
          || metadata.token_endpoint !== login + "/oauth2/v2.0/token" || metadata.jwks_uri !== login + "/discovery/v2.0/keys")
          throw new Error("Unexpected Microsoft identity endpoints");
        return client;
      }).catch((error) => {
        discovery = undefined;
        throw error;
      });
  }

  async function member(actor: string, access: string) {
    const response = await request(graph + "/v1.0/me?$select=id,userType", {
      headers: { Authorization: "Bearer " + access }, cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const profile = await response.json();
    return profile.id === actor && profile.userType === "Member";
  }

  function go(location: string, ...cookies: string[]) {
    const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    for (const value of cookies) headers.append("Set-Cookie", value);
    return new Response(null, { status: 303, headers });
  }

  async function signIn(req: Request) {
    const clear = loginCookie + "=" + secure + "None; Max-Age=0";
    let lang = language(req);
    const denied = () => go(origin + "/setup?result=auth" + (lang && "&" + lang), clear);
    try {
      if (req.method === "GET") {
        const client = await configuration();
        if (attempts.size >= 256) return new Response(null, { status: 429 });
        const key = oidc.randomState();
        const attempt = {
          expectedState: oidc.randomState(), expectedNonce: oidc.randomNonce(),
          pkceCodeVerifier: oidc.randomPKCECodeVerifier(),
          previous: cookie(req.headers, sessionCookie), until: Date.now() + 300_000, language: lang,
        };
        attempts.set(key, attempt);
        setTimeout(() => attempts.delete(key), 300_000).unref();
        const url = oidc.buildAuthorizationUrl(client, {
          redirect_uri: redirect, response_mode: "form_post", prompt: "select_account",
          scope: ["openid", "profile", ...permissions.map((name) => graph + "/" + name)].join(" "),
          code_challenge_method: "S256", code_challenge: await oidc.calculatePKCECodeChallenge(attempt.pkceCodeVerifier),
          nonce: attempt.expectedNonce, state: attempt.expectedState,
        });
        // Only the one-use correlation cookie crosses sites on Microsoft's form POST.
        return go(url.href, loginCookie + "=" + key + secure + "None; Max-Age=300");
      }

      const key = cookie(req.headers, loginCookie);
      const attempt = key && attempts.get(key);
      if (!attempt || req.method !== "POST" || attempt.until <= Date.now()
        || req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return denied();
      attempts.delete(key);
      lang = attempt.language;
      const body = await req.text();
      if (body.length > 16384) return denied();
      const form = new URLSearchParams(body);
      if (form.getAll("state").length !== 1 || form.getAll("code").length !== 1) return denied();
      const callback = new Request(redirect, { method: "POST", body: form });
      const client = await configuration();
      const tokens = await oidc.authorizationCodeGrant(client, callback, attempt);
      const claims = tokens.claims();
      const tenant = claims?.tid;
      const actor = claims?.oid;
      if (!claims || !tokens.id_token || typeof tenant !== "string" || !guid.test(tenant) || tenant === personalAccounts
        || (setupTenant !== undefined && tenant !== setupTenant)
        || typeof actor !== "string" || !guid.test(actor) || claims.ver !== "2.0" || claims.aud !== appId
        || (claims.azp !== undefined && claims.azp !== appId) || claims.iss !== issuer.replace("{tenantid}", tenant)
        || !acceptsIssuer(client, tokens.id_token, claims.iss)
        || !Array.isArray(claims.wids) || !claims.wids.includes(globalAdministrator)
        || (claims.acct !== undefined && claims.acct !== 0 && claims.acct !== "0")
        || claims.idp === "live.com" || String(claims.idp).includes(personalAccounts)) return denied();

      const scopes = tokens.scope?.toLowerCase().split(" ") ?? [];
      if (!permissions.every((p) => scopes.includes(p.toLowerCase()) || scopes.includes(graph + "/" + p.toLowerCase())))
        return denied();
      if (!await member(actor, tokens.access_token)) return denied();
      const current = { tenant, actor, access: tokens.access_token, csrf: oidc.randomState() };
      const consent = await firstRun?.(current, lang === "lang=ar" ? "ar" : "en");
      if (consent && !consent.startsWith("https://login.microsoftonline.com/" + tenant + "/v2.0/adminconsent?"))
        return denied();
      // The active DirectoryRole claim is refreshed only by signing in again.
      const seconds = Math.min(600, tokens.expires_in ?? 0, claims.exp - Math.ceil(Date.now() / 1000));
      if (!(seconds > 0)) return denied();
      if (attempt.previous) sessions.delete(attempt.previous);
      for (const [old, s] of sessions) if (s.tenant === tenant && s.actor === actor) sessions.delete(old);
      if (sessions.size >= 256) return denied();
      const id = tenant + "." + oidc.randomState();
      sessions.set(id, { ...current, subject: claims.sub, until: Date.now() + seconds * 1000 });
      setTimeout(() => sessions.delete(id), seconds * 1000).unref();
      const destination = consent || origin + "/setup" + (lang && "?" + lang);
      return go(destination, clear, sessionCookie + "=" + id + secure + "Lax; Max-Age=" + seconds);
    } catch {
      return denied();
    }
  }

  async function session(headers: Headers): Promise<EnrolSession | null> {
    if (headers.has("origin") && headers.get("origin") !== origin) return null;
    const id = cookie(headers, sessionCookie);
    const current = id && sessions.get(id);
    if (!current || current.until <= Date.now()) return null;
    const { tenant, actor, access, csrf } = current;
    try {
      if (await member(actor, access) && sessions.get(id) === current && current.until > Date.now())
        return { tenant, actor, access, csrf };
    } catch {
      // A failed Graph check must never grant access to a cached setup session.
    }
    return null;
  }

  async function signOut(req: Request) {
    const id = cookie(req.headers, sessionCookie);
    const current = id && sessions.get(id);
    if (!current || req.method !== "POST" || req.headers.get("origin") !== origin) return new Response(null, { status: 403 });
    const csrf = req.headers.get("x-csrf-token") ?? new URLSearchParams(await req.text()).get("csrf");
    if (csrf !== current.csrf) return new Response(null, { status: 403 });
    sessions.delete(id);
    const lang = language(req);
    return go(origin + "/setup" + (lang && "?" + lang), sessionCookie + "=" + secure + "Lax; Max-Age=0");
  }

  // Source administration shares the verified session, including revocation on logout.
  const admin = {
    async resolve(headers: Headers) {
      const verified = await session(headers);
      const current = sessions.get(cookie(headers, sessionCookie) ?? "");
      return verified && current?.csrf === verified.csrf ? current : null;
    },
    active(tenant: string, actor: string) {
      return [...sessions.values()].find(s => s.tenant === tenant && s.actor === actor && s.until > Date.now());
    },
  };
  return { signIn, session, signOut, admin };
}
