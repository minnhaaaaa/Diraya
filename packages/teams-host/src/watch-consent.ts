import * as oidc from "openid-client";
import { decodeProtectedHeader } from "jose";
import { cookie } from "./admin.ts";

type Settings = { origin: string; appId: string; secret: string };
type Invitation = {
  tenant: string; actor: string; roster: boolean; until: number; lang: "ar" | "en";
  accept(refresh: string): Promise<boolean>;
};
type Attempt = {
  invitation: Invitation; expectedState: string; expectedNonce: string; pkceCodeVerifier: string;
};
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const personal = "9188040d-6c67-4c5b-b112-36a304b66dad";
const graph = "https://graph.microsoft.com";
const microsoft = "https://login.microsoftonline.com";
const correlation = "__Host-diraya-watch";
const flags = "; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=";
const privacy = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const scopes = (roster: boolean) => ["User.Read", "Files.Read.All", ...(roster ? ["Chat.ReadBasic"] : [])];

function finish(lang: Invitation["lang"], success = false) {
  const text = lang === "ar"
    ? success ? "تم منح الإذن. ارجع إلى Teams واختر «متابعة التغييرات» في المهمة."
              : "تعذّر تأكيد الإذن. ارجع إلى Teams واطلب رابطًا جديدًا باستخدام حساب العمل نفسه."
    : success ? "Access granted. Return to Teams and choose Watch changes on the assignment."
              : "We couldn't confirm access. Return to Teams for a new link and use the same work account.";
  return new Response(text, {
    status: success ? 200 : 403,
    headers: { ...privacy, "Content-Type": "text/plain; charset=utf-8", "Content-Language": lang,
      "X-Content-Type-Options": "nosniff", "Set-Cookie": correlation + "=" + flags + "0" },
  });
}

// Both maps are process-local and short lived. Neither a Teams sign-in nor an
// administrator's token is an employee's consent to work in the background.
export function watchConsent({ origin, appId, secret }: Settings, request: typeof fetch = fetch) {
  if (!origin.startsWith("https://") || new URL(origin).origin !== origin || !guid.test(appId) || !secret.trim())
    throw new Error("Invalid Microsoft consent configuration");
  const redirect = origin + "/setup/watch";
  const invitations = new Map<string, Invitation>();
  const attempts = new Map<string, Attempt>();

  function clientFor(tenant: string) {
    const login = microsoft + "/" + tenant;
    const client = new oidc.Configuration({
      issuer: login + "/v2.0",
      authorization_endpoint: login + "/oauth2/v2.0/authorize",
      token_endpoint: login + "/oauth2/v2.0/token",
      jwks_uri: login + "/discovery/v2.0/keys",
    }, appId, { client_secret: secret, id_token_signed_response_alg: "RS256" }, oidc.ClientSecretPost());
    client.timeout = 10;
    client[oidc.customFetch] = (url, init) => request(url, {
      ...init, redirect: "error", cache: "no-store",
      body: init.body instanceof Uint8Array ? new Uint8Array(init.body) : init.body,
    });
    oidc.enableNonRepudiationChecks(client);
    return client;
  }

  function issue(tenant: string, actor: string, roster: boolean, accept: Invitation["accept"], lang: Invitation["lang"]) {
    if (!guid.test(tenant) || tenant === personal || !guid.test(actor) || invitations.size + attempts.size >= 256)
      throw new Error("Cannot start Microsoft consent");
    const ticket = oidc.randomState();
    invitations.set(ticket, { tenant, actor, roster, accept, lang, until: Date.now() + 300_000 });
    setTimeout(() => invitations.delete(ticket), 300_000).unref();
    return redirect + "?ticket=" + ticket;
  }

  async function handle(req: Request): Promise<Response> {
    let lang: Invitation["lang"] = /^ar\b/i.test(req.headers.get("accept-language") ?? "") ? "ar" : "en";
    try {
      const url = new URL(req.url);
      if (url.pathname !== "/setup/watch") return finish(lang);
      if (req.method === "GET") {
        const ticket = url.searchParams.get("ticket");
        const invitation = ticket && invitations.get(ticket);
        if (!invitation || url.searchParams.size !== 1 || invitation.until <= Date.now()) return finish(lang);
        invitations.delete(ticket);
        lang = invitation.lang;
        const key = oidc.randomState();
        const attempt = { invitation, expectedState: oidc.randomState(), expectedNonce: oidc.randomNonce(),
          pkceCodeVerifier: oidc.randomPKCECodeVerifier() };
        attempts.set(key, attempt);
        setTimeout(() => attempts.delete(key), invitation.until - Date.now()).unref();
        const target = oidc.buildAuthorizationUrl(clientFor(invitation.tenant), {
          redirect_uri: redirect, response_mode: "form_post", prompt: "consent",
          scope: ["openid", "profile", "offline_access", ...scopes(invitation.roster).map(p => graph + "/" + p)].join(" "),
          state: attempt.expectedState, nonce: attempt.expectedNonce, code_challenge_method: "S256",
          code_challenge: await oidc.calculatePKCECodeChallenge(attempt.pkceCodeVerifier),
        });
        return new Response(null, { status: 303, headers: {
          ...privacy, Location: target.href, "Set-Cookie": correlation + "=" + key + flags + "300",
        } });
      }

      const key = cookie(req.headers, correlation);
      const attempt = key && attempts.get(key);
      if (req.method !== "POST" || url.search || !attempt) return finish(lang);
      attempts.delete(key);
      const { invitation } = attempt;
      const { tenant, actor, roster, accept, until } = invitation;
      lang = invitation.lang;
      if (Date.now() >= until || !req.body || Number(req.headers.get("content-length")) > 16_384 ||
          req.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return finish(lang);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of req.body) {
        if ((size += chunk.length) > 16_384) return finish(lang);
        chunks.push(chunk);
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      if (form.getAll("state").length !== 1 || form.getAll("code").length !== 1 || form.has("error")) return finish(lang);
      const callback = new Request(redirect, { method: "POST", body: form });
      const client = clientFor(tenant);
      const tokens = await oidc.authorizationCodeGrant(client, callback, attempt);
      const claims = tokens.claims();
      if (!claims || !tokens.id_token || claims.oid !== actor || claims.tid !== tenant || claims.ver !== "2.0" ||
          claims.aud !== appId || (claims.azp !== undefined && claims.azp !== appId) ||
          claims.iss !== microsoft + "/" + tenant + "/v2.0" || claims.exp * 1000 <= Date.now() ||
          (claims.acct !== undefined && claims.acct !== 0 && claims.acct !== "0") ||
          claims.idp === "live.com" || String(claims.idp).includes(personal) ||
          !tokens.refresh_token?.trim() || !(Number(tokens.expires_in) > 0)) return finish(lang);
      // Honour a signing key's issuer restriction even when the endpoint is tenant-specific.
      const { kid } = decodeProtectedHeader(tokens.id_token);
      const keys = oidc.getJwksCache(client)?.jwks.keys.filter(key => key.kid === kid);
      if (!kid || keys?.length !== 1) return finish(lang);
      const issuer = (keys[0] as { issuer?: string }).issuer;
      if (issuer !== undefined && issuer !== claims.iss && issuer !== microsoft + "/{tenantid}/v2.0")
        return finish(lang);
      const granted = tokens.scope?.toLowerCase().split(" ") ?? [];
      if (!scopes(roster).every(s => granted.includes(s.toLowerCase()) || granted.includes(graph + "/" + s.toLowerCase())))
        return finish(lang);
      const response = await request(graph + "/v1.0/me?$select=id,userType", {
        headers: { Authorization: "Bearer " + tokens.access_token },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      const profile = response.ok && await response.json();
      if (profile.id !== actor || profile.userType !== "Member" || Date.now() >= until) return finish(lang);
      // Only the caller can check the latest policy and bind this grant to its revision.
      return finish(lang, await accept(tokens.refresh_token) === true);
    } catch {
      // Never echo Microsoft errors, callback codes or credentials.
      return finish(lang);
    }
  }
  return { issue, handle };
}
