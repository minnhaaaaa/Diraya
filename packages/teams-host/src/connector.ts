import type { Message } from "./activity.ts";
import type { Reply } from "./replies.ts";

// Resolves to the ID Teams gave the delivered message.
export type Send = (to: Omit<Message, "text">, reply: Reply, updateId?: string) => Promise<string>;

// Thrown only when Teams certainly did not show the message. Any other error
// leaves the outcome unknown.
export class NotSent extends Error {
  readonly temporary: boolean;
  constructor(message: string, temporary: boolean, options?: ErrorOptions) {
    super(message, options);
    this.temporary = temporary;
  }
}

type Credentials = Readonly<{ appId: string; tenant: string; secret: () => Promise<string> }>;

// `tenant` is the directory that holds the bot's own app registration.
export function connector({ appId, tenant, secret }: Credentials, request: typeof fetch = fetch): Send {
  let cached: { token: string; until: number } | undefined;

  async function token() {
    if (cached && cached.until > Date.now()) return cached.token;
    const response = await request(
      `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: appId,
          client_secret: await secret(),
          scope: "https://api.botframework.com/.default",
        }),
      },
    );
    if (!response.ok) throw new Error("Bot sign-in failed: " + response.status);
    const { access_token, expires_in } = await response.json();
    if (typeof access_token !== "string" || typeof expires_in !== "number")
      throw new Error("Invalid bot token response");
    cached = { token: access_token, until: Date.now() + (expires_in - 300) * 1000 };
    return access_token;
  }

  // A lost response is not retried: Teams may already have shown the message.
  return async (to, reply, updateId) => {
    const bearer = await token().catch((cause: unknown) => {
      throw new NotSent("Bot sign-in unavailable", true, { cause });
    });
    const url =
      to.serviceUrl.replace(/\/+$/, "") +
      `/v3/conversations/${encodeURIComponent(to.conversation)}/activities/${encodeURIComponent(updateId ?? to.id)}`;
    const response = await request(url, {
      method: updateId ? "PUT" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "message",
        from: to.bot,
        recipient: to.from,
        conversation: { id: to.conversation },
        ...(updateId ? { id: updateId } : { replyToId: to.id }),
        ...reply,
      }),
    });
    const { status } = response;
    if (status === 401) cached = undefined;
    if (status >= 400 && status < 500 && status !== 408)
      throw new NotSent("Teams delivery refused: " + status, status === 401 || status === 429);
    if (!response.ok) throw new Error("Teams delivery failed: " + status);
    if (updateId) return updateId;
    const { id } = await response.json();
    if (typeof id !== "string" || !id) throw new Error("Teams delivery unconfirmed");
    return id;
  };
}
