import type { Address } from "./activity.ts";
import type { Locale } from "./replies.ts";

const origin = "https://token.botframework.com";
const channelId = "msteams";

export type SignInResource = {
  signInLink: string;
  tokenExchangeResource?: { id: string; uri: string; providerId?: string };
  tokenPostResource?: { sasUrl: string };
};

export type BotOAuth = ReturnType<typeof botOAuth>;

function trustedLink(value: unknown): string {
  if (typeof value === "string" && URL.canParse(value)) {
    const url = new URL(value);
    if (url.origin === origin && url.protocol === "https:" && !url.username && !url.password)
      return url.href;
  }
  throw new Error("Invalid Teams sign-in link");
}

function tokenValue(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

function expiresAt(expiration: unknown): number {
  const now = Date.now();
  if (expiration === undefined) return now + 12 * 60_000;
  if (typeof expiration === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(expiration)) {
    // Date.parse alone can roll an invalid calendar day into the next month.
    const until = Date.parse(expiration);
    const day = expiration.slice(0, 10);
    if (until > now && new Date(day).toISOString().startsWith(day)) return until;
  }
  throw new Error("Invalid Teams token expiration");
}

// The Bot Token Service uses the channel user ID. The caller must also bind
// the resulting Graph identity to the employee before using this grant.
export function botOAuth(
  appId: string, connectionName: string, bearer: () => Promise<string>, request: typeof fetch = fetch,
) {
  if (!appId.trim() || !connectionName.trim()) throw new Error("Missing Teams OAuth configuration");

  async function call(path: string, params: URLSearchParams, assertion?: string) {
    try {
      const token = await bearer();
      if (!tokenValue(token)) throw new Error();
      return await request(origin + path + "?" + params, {
        method: assertion === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + token,
          ...(assertion === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: assertion === undefined ? undefined : JSON.stringify({ token: assertion }),
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // A fetch error can include the sign-in state or the verification code.
      throw new Error("Teams token service unavailable");
    }
  }

  async function resource(to: Address, locale: Locale): Promise<SignInResource> {
    const conversation = {
      activityId: to.id, bot: to.bot, channelId,
      conversation: { id: to.conversation, tenantId: to.tenant, conversationType: to.group ? "groupChat" : "personal" },
      locale, serviceUrl: to.serviceUrl, user: { ...to.from, aadObjectId: to.actor },
    };
    const state = Buffer.from(JSON.stringify({ connectionName, msAppId: appId, conversation })).toString("base64");
    const response = await call("/api/botsignin/GetSignInResource", new URLSearchParams({ state }));
    if (!response.ok) throw new Error("Teams sign-in resource unavailable");
    const data = await response.json().catch(() => null);
    if (data?.tokenExchangeResource == null) return { signInLink: trustedLink(data?.signInLink) };
    const { id, uri, providerId } = data.tokenExchangeResource;
    if (!tokenValue(id) || id.length > 512 || uri !== "api://botid-" + appId ||
        (providerId != null && typeof providerId !== "string"))
      throw new Error("Invalid Teams token exchange resource");
    const result: SignInResource = {
      signInLink: trustedLink(data.signInLink),
      tokenExchangeResource: { id, uri, ...(providerId ? { providerId } : {}) },
    };
    if (data.tokenPostResource?.sasUrl != null)
      result.tokenPostResource = { sasUrl: trustedLink(data.tokenPostResource.sasUrl) };
    return result;
  }

  async function grant(to: Pick<Address, "actor" | "from">, options: { code?: string; assertion?: string }): Promise<{ token: string; until: number } | null> {
    const { code, assertion } = options;
    if ((code !== undefined && !tokenValue(code)) || (assertion !== undefined && !tokenValue(assertion)))
      throw new Error("Invalid Teams sign-in input");
    const params = new URLSearchParams({ userId: to.from.id, connectionName, channelId });
    if (code !== undefined) params.set("code", code);
    const path = assertion === undefined ? "/api/usertoken/GetToken" : "/api/usertoken/exchange";
    const response = await call(path, params, assertion);
    if (response.status === 404 || response.status === 204 ||
        ((assertion !== undefined || code !== undefined) && (response.status === 400 || response.status === 412))) return null;
    if (!response.ok) throw new Error("Teams user token unavailable");
    const data = await response.json().catch(() => null);
    if (data?.connectionName !== connectionName || data.channelId !== channelId || !tokenValue(data.token))
      throw new Error("Invalid Teams user token response");

    return { token: data.token, until: expiresAt(data.expiration) };
  }

  return {
    connectionName, resource,
    get: (to: Pick<Address, "actor" | "from">, code?: string) => grant(to, { code }),
    exchange: (to: Address, assertion: string) => grant(to, { assertion }),
  };
}
