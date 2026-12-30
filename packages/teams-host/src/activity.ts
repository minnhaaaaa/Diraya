import type { PrivateEvent } from "@diraya/company-brain";
import { Forbidden, type Caller } from "./auth.ts";
import { localeOf, type Locale } from "./replies.ts";

type Account = Readonly<{ id: string; name?: string }>;
export type Message = Readonly<{
  id: string;
  serviceUrl: string;
  tenant: string;
  // The Entra object ID, never a display name or a Teams-specific user ID.
  actor: string;
  conversation: string;
  text: string;
  group?: true;
  from: Account;
  bot: Account;
}>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function account(value: unknown): Account | null {
  const { id, name } = record(value);
  return filled(id) ? { id, ...(filled(name) ? { name } : {}) } : null;
}

// Where the verified activity originated. Every field comes from the verified envelope.
export type Address = Omit<Message, "text">;
export type Activity =
  | { kind: "event"; to: Address; event: PrivateEvent; locale: Locale; timeZone?: string }
  | { kind: "exchange"; to: Address; id: string; token: string; connectionName: string }
  | { kind: "verify"; to: Address; code?: string; connectionName?: string }
  | { kind: "sign_in_failure"; to: Address; connectionName?: string };

// Treat this value only as a routing hint until verifyCaller and readActivity succeed.
export function activityTenant(body: unknown) {
  const activity = record(body);
  const ids = [
    record(activity.conversation).tenantId, record(record(activity.channelData).tenant).id,
  ].filter(id => id !== undefined);
  const first = ids[0];
  return filled(first) && ids.every(id => id === first) ? first : undefined;
}

const maxBody = 256 * 1024;
export async function activityBody(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > maxBody)
    throw new Forbidden("Invalid activity size");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of request.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBody) throw new Forbidden("Oversized activity");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  try {
    return { raw, body: JSON.parse(raw.toString("utf8")) as unknown };
  } catch {
    throw new Forbidden("Invalid activity");
  }
}

function envelope(body: unknown, caller: Caller, tenant: string) {
  const activity = record(body);
  if (activity.serviceUrl !== caller.serviceUrl || activity.channelId !== "msteams")
    throw new Forbidden("Activity does not match its token");
  const chat = record(activity.conversation);
  if (activityTenant(activity) !== tenant) throw new Forbidden("Unknown organisation");
  return { activity, chat };
}

function address(activity: Record<string, unknown>, caller: Caller, tenant: string): Address {
  const from = account(activity.from);
  const bot = account(activity.recipient);
  const actor = record(activity.from).aadObjectId;
  const conversation = record(activity.conversation).id;
  if (!from || !bot || !filled(actor) || !filled(activity.id) || !filled(conversation))
    throw new Forbidden("Incomplete identity");
  return { id: activity.id, serviceUrl: caller.serviceUrl, tenant, actor, conversation, from, bot };
}

// Returns null for an authentic activity that this version does not handle.
export function readMessage(body: unknown, caller: Caller, tenant: string): Message | null {
  const { activity, chat } = envelope(body, caller, tenant);
  if (activity.type !== "message" || chat.conversationType !== "personal") return null;
  return {
    ...address(activity, caller, tenant),
    text: typeof activity.text === "string" ? activity.text.trim() : "",
  };
}

// Also reads card buttons and the sign-in messages that the Teams client sends by itself.
export function readActivity(body: unknown, caller: Caller, tenant: string): Activity | null {
  const { activity, chat } = envelope(body, caller, tenant);
  const group = chat.conversationType === "groupChat" || chat.conversationType === "groupchat";
  if (!group && chat.conversationType !== "personal") return null;
  const tokenEvent = activity.type === "event" && activity.name === "tokens/response";
  if (!tokenEvent && activity.type !== "invoke" && activity.type !== "message") return null;
  const to: Address = { ...address(activity, caller, tenant), ...(group ? { group: true } : {}) };
  if (activity.type === "invoke" || tokenEvent) {
    const { id, token, state, connectionName } = record(activity.value);
    if (connectionName !== undefined && !filled(connectionName)) throw new Forbidden("Invalid connection");
    // Never take a Graph token from an inbound event. Re-fetch it from Microsoft.
    if (tokenEvent) {
      if (!connectionName) throw new Forbidden("Missing connection");
      return { kind: "verify", to, connectionName };
    }
    if (activity.name === "signin/failure") return { kind: "sign_in_failure", to, connectionName };
    if (activity.name === "signin/verifyState") {
      if (!filled(state) || state.length > 2048) throw new Forbidden("Invalid sign-in state");
      return { kind: "verify", to, code: state, connectionName };
    }
    if (activity.name !== "signin/tokenExchange") return null;
    if (!filled(id) || id.length > 512 || !filled(token) || !connectionName) throw new Forbidden("Incomplete sign-in");
    return { kind: "exchange", to, id, token, connectionName };
  }
  if (activity.type !== "message") return null;
  let text = typeof activity.text === "string" ? activity.text.trim() : "";
  // Only remove the leading mention of this bot. Preserve all employee text.
  if (group && Array.isArray(activity.entities)) {
    const mention = activity.entities.find((entity) => entity?.type === "mention" &&
      entity.mentioned?.id === to.bot.id && typeof entity.text === "string" && text.startsWith(entity.text));
    if (mention) text = text.slice(mention.text.length).trim();
  }
  const { value, locale, localTimezone } = activity;
  // Teams sends an Action.Submit as a message with a value and no text.
  const submitted = !text && value !== null && typeof value === "object";
  return {
    kind: "event",
    to,
    event: submitted ? { type: "submit", data: value } : { type: "message", text },
    locale: text ? localeOf(text) : typeof locale === "string" && /^ar\b/i.test(locale) ? "ar" : "en",
    ...(filled(localTimezone) ? { timeZone: localTimezone } : {}),
  };
}
