import { employeeChats } from "../../company-brain/src/source-contract.ts";
import { mailbox, type TeamsPolicy, type Unit } from "./permissions.ts";
import * as oidc from "openid-client";
import type { MessageSource, Microsoft365Options, ProductionProfile, SourceConnector } from "@diraya/company-brain";

type Settings = {
  tenant: string;
  appId: string;
  secret: string;
  origin: string;
  admins: ReadonlySet<string>;
  directory?: import("../../company-brain/src/runtime.ts").DirectorySessions;
  directoryAdmin?: (actor: string) => Promise<boolean>;
  policy?: TeamsPolicy;
  available?: (source: MessageSource) => boolean;
  libraries: ProductionProfile["libraries"];
  service: () => Promise<string>;
};
type Attempt = { expectedState: string; expectedNonce: string; pkceCodeVerifier: string };
export type AdminSession = { actor: string; subject: string; access: string; until: number };

const graph = "https://graph.microsoft.com";
export const loginCookie = "__Host-diraya-login";
export const sessionCookie = "__Host-diraya-admin";

export function cookie(headers: Headers, name: string) {
  const values = headers.get("cookie")?.split(/;\s*/).filter((part) => part.startsWith(name + "="));
  return values?.length === 1 ? values[0]!.slice(name.length + 1) : undefined;
}

// Both Entra and the service must still be able to see the same approved library.
// Do not enumerate the tenant or follow redirects with either token.
export async function library(
  request: typeof fetch,
  { drive, host }: ProductionProfile["libraries"][number],
  user: string,
  service: string,
) {
  const url = graph + "/v1.0/drives/" + encodeURIComponent(drive);
  async function read(path: string, token: string) {
    const response = await request(url + path, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 403 || response.status === 404) return null;
    if (!response.ok) throw new Error("Library check unavailable");
    const data = await response.json();
    const location = new URL(data.webUrl);
    if (location.origin !== "https://" + host || location.username || location.password)
      throw new Error("Unexpected library origin");
    return data;
  }
  const info = await read("?$select=id,name,webUrl,driveType", user);
  if (info?.id !== drive || info.driveType !== "documentLibrary" || typeof info.name !== "string") return null;
  const root = await read("/root?$select=id,webUrl,folder", service);
  if (!root?.id || !root.folder) return null;
  return { id: drive, label: info.name + " · " + new URL(info.webUrl).pathname };
}

// A browser administration session is independent of the employee's Teams session.
// This first, single-replica deployment keeps tokens only in this process.
export function sourceAdmin(settings: Settings, request: typeof fetch = fetch) {
  const { tenant, appId, secret, admins, libraries, origin } = settings;
  const login = "https://login.microsoftonline.com/" + tenant;
  const redirect = origin + "/admin/sign-in";
  const client = new oidc.Configuration({
    issuer: login + "/v2.0",
    authorization_endpoint: login + "/oauth2/v2.0/authorize",
    token_endpoint: login + "/oauth2/v2.0/token",
    jwks_uri: login + "/discovery/v2.0/keys",
    userinfo_endpoint: graph + "/oidc/userinfo",
  }, appId, { client_secret: secret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost());
  client.timeout = 10;
  client[oidc.customFetch] = (url, init) => request(url, {
    ...init, redirect: "error",
    body: init.body instanceof Uint8Array ? new Uint8Array(init.body) : init.body,
  });
  oidc.enableNonRepudiationChecks(client);

  const attempts = new Map<string, Attempt>();
  const sessions = new Map<string, AdminSession>();
  async function adminSignIn(req: Request) {
    if (settings.directoryAdmin)
      return new Response(null, { status: 303, headers: { Location: origin + "/setup" } });
    if (req.method === "GET") {
      if (attempts.size >= 256) return new Response(null, { status: 429 });
      const key = tenant + "." + oidc.randomState();
      const attempt = {
        expectedState: oidc.randomState(),
        expectedNonce: oidc.randomNonce(),
        pkceCodeVerifier: oidc.randomPKCECodeVerifier(),
      };
      attempts.set(key, attempt);
      setTimeout(() => attempts.delete(key), 300_000).unref();
      const url = oidc.buildAuthorizationUrl(client, {
        redirect_uri: redirect,
        scope: "openid profile " + graph + "/Files.Read.All",
        response_mode: "form_post",
        code_challenge_method: "S256",
        code_challenge: await oidc.calculatePKCECodeChallenge(attempt.pkceCodeVerifier),
        nonce: attempt.expectedNonce,
        state: attempt.expectedState,
      });
      return new Response(null, { status: 303, headers: {
        Location: url.href,
        // The code arrives as a cross-site POST. Only this short-lived correlation cookie uses None.
        "Set-Cookie": loginCookie + "=" + key + "; Secure; HttpOnly; Path=/; SameSite=None; Max-Age=300",
      } });
    }

    const denied = () => new Response(null, { status: 403 });
    const key = cookie(req.headers, loginCookie);
    const attempt = key && attempts.get(key);
    if (!attempt || req.method !== "POST" || !req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))
      return denied();
    attempts.delete(key);
    try {
      // Use the configured HTTPS redirect even behind a TLS-terminating proxy.
      const body = await req.text();
      if (body.length > 16384) return denied();
      const callback = new Request(redirect, { method: "POST", body: new URLSearchParams(body) });
      const tokens = await oidc.authorizationCodeGrant(client, callback, attempt);
      const claims = tokens.claims();
      const actor = claims?.oid;
      if (!claims || claims.tid !== tenant || typeof actor !== "string" || !admins.has(actor)) return denied();
      const scopes = tokens.scope?.toLowerCase().split(" ") ?? [];
      if (!scopes.some((s) => s === "files.read.all" || s === graph + "/files.read.all")) return denied();
      const seconds = Math.min(tokens.expires_in ?? 0, claims.exp - Math.ceil(Date.now() / 1000), 3600);
      if (!(seconds > 0)) return denied();
      const id = tenant + "." + oidc.randomState();
      for (const [old, session] of sessions) if (session.actor === actor) sessions.delete(old);
      sessions.set(id, { actor, subject: claims.sub, access: tokens.access_token, until: Date.now() + seconds * 1000 });
      setTimeout(() => sessions.delete(id), seconds * 1000).unref();
      const headers = new Headers({ Location: origin + "/admin/sources" });
      headers.append("Set-Cookie", loginCookie + "=; Secure; HttpOnly; Path=/; SameSite=None; Max-Age=0");
      headers.append("Set-Cookie", sessionCookie + "=" + id + "; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=" + seconds);
      return new Response(null, { status: 303, headers });
    } catch {
      // Neither the code nor Microsoft's token response may reach logs or the browser.
      return denied();
    }
  }

  function active(actor: string) {
    if (settings.directoryAdmin) return settings.directory?.active(tenant, actor);
    if (!admins.has(actor)) return;
    return [...sessions.values()].find((s) => s.actor === actor && s.until > Date.now());
  }

  async function adminSession(headers: Headers) {
    const originHeader = headers.get("origin");
    if (originHeader && originHeader !== origin) return null;
    const language = /^ar\b/i.test(headers.get("accept-language") ?? "") ? "ar" : "en";
    if (settings.directoryAdmin) {
      const session = await settings.directory?.resolve(headers);
      return session?.tenant === tenant && active(session.actor) === session ? { session, language } as const : null;
    }
    const id = cookie(headers, sessionCookie);
    const session = id && sessions.get(id);
    if (!session || active(session.actor) !== session) return null;
    // Check the delegated identity once per page or server action. Never accept identity headers.
    await oidc.fetchUserInfo(client, session.access, session.subject);
    return { session, language } as const;
  }

  function approved(source: MessageSource, options?: Unit[]): SourceConnector | undefined {
    if (!options?.length || (settings.available && !settings.available(source))) return;
    return {
      inspect: async who => who.tenant === tenant && active(who.actor)
        ? { state: "granted", options: options.map(({ id, label }) => ({ id, label })) }
        : { state: "restricted" },
    };
  }
  const ownMailbox = [{ id: mailbox, label: "Each employee’s own mailbox" }];
  const admin: NonNullable<Microsoft365Options<unknown, AdminSession>["admin"]> = {
    verify: async (session) => active(session.actor) === session ? {
      tenant, actor: session.actor, current: async () => active(session.actor) === session,
    } : null,
    authorize: async (who) => who.tenant === tenant && !!active(who.actor) &&
      (!settings.directoryAdmin || await settings.directoryAdmin(who.actor)),
    connectors: {
      // Register only approved units. The administrator never reads an employee's
      // messages. Their own Graph grant is checked separately on every lookup.
      outlook: approved("outlook", settings.policy?.outlook ? ownMailbox : undefined),
      gmail: approved("gmail", settings.policy?.gmail && settings.policy.gmailDomain ? ownMailbox : undefined),
      teams: approved("teams", settings.policy?.personalChats
        ? [{ id: employeeChats, label: "Each employee’s own Teams chats, including meeting chats when both sources are enabled" }] : settings.policy?.chats),
      teamsMeetings: approved("teamsMeetings", settings.policy?.teamsMeetings
        ? [{ id: "me", label: "Each employee’s Teams meetings and available attendance reports" }] : undefined),
      teamsChannels: approved("teamsChannels", settings.policy?.channels),
      slack: approved("slack", settings.policy?.slack),
      github: approved("github", settings.policy?.github),
      sharepoint: {
        async inspect(who) {
          const current = active(who.actor);
          if (!current || who.tenant !== tenant) return { state: "restricted" };
          const service = await settings.service();
          const options = [];
          for (const item of libraries) {
            const option = await library(request, item, current.access, service);
            if (option) options.push(option);
          }
          return { state: "granted", options };
        },
      },
    },
    // The library supervisor reads the committed source selection on each poll.
    reconcile: async () => {},
  };
  return { admin, adminSession, adminSignIn };
}
