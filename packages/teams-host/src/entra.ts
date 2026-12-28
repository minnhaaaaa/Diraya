import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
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

type App = Readonly<{ appId: string; tenant: string; secret: () => Promise<string>; keys: EntraKeys }>;

// Exchanges the token that Teams supplies for one that reads SharePoint as that
// employee. https://learn.microsoft.com/entra/identity-platform/v2-oauth2-on-behalf-of-flow
// Tokens live in memory only. After a restart or expiry Teams signs in silently again.
export function entra({ appId, tenant, secret, keys }: App, request: typeof fetch = fetch) {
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
    return { token, until: Date.now() + Number(seconds) * 1000, scope: String(scope ?? "") };
  }

  return {
    async signIn(actor: string, assertion: string) {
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
        !String(payload.scp ?? "").split(" ").includes("access_as_user")
      )
        throw new Forbidden("Employee token does not match the message");
      const granted = await acquire({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        requested_token_use: "on_behalf_of",
        assertion,
        scope: graph + "Files.Read.All",
      });
      const scopes = granted.scope.toLowerCase().split(" ");
      if (!scopes.some((s) => s === "files.read.all" || s === graph + "files.read.all"))
        throw new SignInRefused("Microsoft sign-in refused: missing Files.Read.All");
      const now = Date.now();
      for (const [id, saved] of employees) if (saved.until <= now) employees.delete(id);
      employees.set(actor, { token: granted.token, until: granted.until });
    },
    employee(actor: string, remainingMs = 0) {
      const saved = employees.get(actor);
      return saved && saved.until - remainingMs > Date.now() ? saved.token : null;
    },
    forget: (actor: string) => void employees.delete(actor),
    // The app's own access, for the sync worker. It never stands in for an employee.
    service: async () =>
      (await acquire({ grant_type: "client_credentials", scope: graph + ".default" })).token,
  };
}
