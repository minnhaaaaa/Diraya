import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { scopes, type TeamsPolicy } from "./permissions.ts";
import { Forbidden } from "./auth.ts";

const login = "https://login.microsoftonline.com/";
const graph = "https://graph.microsoft.com/";

export type EntraKeys = JWTVerifyGetKey;
export function entraKeys(tenant: string): EntraKeys {
  return createRemoteJWKSet(new URL(`${login}${encodeURIComponent(tenant)}/discovery/v2.0/keys`));
}

// Entra refused this employee, for example because consent is missing. Carries
// only Microsoft's numeric error code, never its description.
export class SignInRefused extends Error {}
export class VerificationUnavailable extends Error {}

type App = Readonly<{
  appId: string;
  tenant: string;
  secret: () => Promise<string>;
  keys: EntraKeys;
  policy?: TeamsPolicy;
}>;

// Exchanges the token that Teams supplies for one that reads SharePoint as that
// employee. https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow
// Tokens live in memory only. After a restart or expiry Teams signs in silently again.
export function entra({ appId, tenant, secret, keys, policy }: App, request: typeof fetch = fetch) {
  const refreshed = new Map<string, string>();
  let serviceGrant: Promise<{ token: string; until: number }> | undefined;
  const employees = new Map<string, { token: string; until: number }>();

  async function acquire(fields: Record<string, string>) {
    const response = await request(`${login}${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ client_id: appId, client_secret: await secret(), ...fields }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const code = Number(body?.error_codes?.[0]) || response.status;
      const message = "Microsoft sign-in refused: " + code;
      throw ["invalid_grant", "interaction_required", "consent_required"].includes(body?.error)
        ? new SignInRefused(message)
        : new Error(message);
    }
    const { access_token: token, expires_in: seconds, scope } = body ?? {};
    if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token) || !(Number(seconds) > 0))
      throw new Error("Invalid Microsoft token response");
    return {
      token,
      until: Date.now() + Number(seconds) * 1000,
      scope: String(scope ?? ""),
      next: typeof body.refresh_token === "string" ? body.refresh_token : undefined,
    };
  }

  function checked(grant: Awaited<ReturnType<typeof acquire>>, needed: string[]) {
    const got = new Set(
      grant.scope
        .toLowerCase()
        .split(" ")
        .map((s) => s.replace(graph, "")),
    );
    for (const name of needed) {
      if (!got.has(name.toLowerCase())) throw new SignInRefused("Microsoft sign-in refused: missing " + name);
    }
  }
  type Grant = { token: string; until: number };
  function remember(actor: string, grant: Grant) {
    const now = Date.now();
    for (const [id, saved] of employees) if (saved.until <= now) employees.delete(id);
    employees.set(actor, { token: grant.token, until: grant.until });
  }

  // Microsoft Graph tokens are opaque. Only Graph can confirm their subject.
  async function fromBot(actor: string, grant: Grant, current: () => boolean = () => true) {
    const response = await request(graph + "v1.0/me?$select=id,userType", {
      headers: { Authorization: "Bearer " + grant.token },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    }).catch(() => { throw new VerificationUnavailable(); });
    if (response.status === 429 || response.status >= 500) throw new VerificationUnavailable();
    const me = response.ok ? await response.json().catch(() => { throw new VerificationUnavailable(); }) : undefined;
    if (me?.id !== actor || me.userType !== "Member" || !(grant.until > Date.now()) || !current())
      throw new Forbidden("Microsoft account does not match the Teams employee");
    remember(actor, grant);
  }
  // Work settings are a ceiling. Mail and message history require a separate
  // employee choice and a provider grant, even when IT already gave consent.
  const initial = (actor: string) => {
    const base = scopes(policy, actor).filter(scope => scope.startsWith("Files."));
    if (policy?.autoGroups || policy?.groups?.length) base.push("Chat.ReadBasic");
    return base;
  };
  const usesBotGrant = (actor: string) => initial(actor).every(
    scope => scope === "Files.Read.All" || scope === "Chat.ReadBasic",
  );
  return {
    fromBot, usesBotGrant,
    async signIn(actor: string, assertion: string, exchange: () => Promise<Grant | null>) {
      const { payload } = await jwtVerify(assertion, keys, {
        issuer: `${login}${tenant}/v2.0`,
        audience: appId,
        algorithms: ["RS256"],
        clockTolerance: 60,
        requiredClaims: ["exp"],
      }).catch((cause: unknown) => {
        // A key download failure is an outage, not a forged token.
        const code = (cause as { code?: unknown } | null)?.code;
        if (typeof code !== "string" || !/^ERR_J/.test(code) || code === "ERR_JWKS_TIMEOUT") throw cause;
        throw new Forbidden("Invalid employee token", { cause });
      });
      // The person who sent the Teams message must be the person who signed in.
      if (
        payload.tid !== tenant ||
        payload.oid !== actor ||
        !String(payload.scp ?? "")
          .split(" ")
          .includes("access_as_user")
      )
        throw new Forbidden("Employee token does not match the message");
      const needed = initial(actor);
      // The shared Bot connection is read-only. Keep privileged scopes on
      // the per-employee on-behalf-of flow, never on every employee's connection.
      if (usesBotGrant(actor)) {
        const grant = await exchange();
        if (!grant) throw new SignInRefused("Microsoft requires interactive sign-in");
        return fromBot(actor, grant);
      }
      const granted = await acquire({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        requested_token_use: "on_behalf_of",
        assertion,
        scope: needed.map((name) => graph + name).join(" "),
      });
      checked(granted, needed);
      remember(actor, granted);
    },
    employee(actor: string, remainingMs = 0) {
      const saved = employees.get(actor);
      return saved && saved.until - remainingMs > Date.now() ? saved.token : null;
    },
    // Separate offline consent for worker processes.
    // No chat assertion, service credential or message access may replace it.
    async background(actor: string, refresh: string, roster: boolean, rotate?: (token: string) => Promise<boolean>) {
      const needed = ["User.Read", "Files.Read.All", ...(roster ? ["Chat.ReadBasic"] : [])];
      const grant = await acquire({
        grant_type: "refresh_token",
        refresh_token: rotate ? refresh : refreshed.get(actor) ?? refresh,
        scope: needed.map((name) => graph + name).join(" "),
      });
      checked(grant, needed);
      const response = await request(graph + "v1.0/me?$select=id", {
        headers: { Authorization: "Bearer " + grant.token },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok || (await response.json()).id !== actor)
        throw new SignInRefused("Worker identity mismatch");
      if (grant.next) {
        if (!rotate) refreshed.set(actor, grant.next);
        else if (!await rotate(grant.next)) throw new SignInRefused("Worker approval changed");
      }
      return { token: grant.token, until: grant.until };
    },
    forget: (actor: string) => void employees.delete(actor),
    // The app's own access, for the sync worker. It never stands in for an employee.
    service: async () => {
      // Reuse only the app token within this directory. Membership and file
      // permissions are still checked live on each request.
      if (serviceGrant && (await serviceGrant).until <= Date.now() + 60_000) serviceGrant = undefined;
      serviceGrant ??= acquire({ grant_type: "client_credentials", scope: graph + ".default" })
        .catch(error => { serviceGrant = undefined; throw error; });
      return (await serviceGrant).token;
    },
  };
}
