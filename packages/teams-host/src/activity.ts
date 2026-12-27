import { Forbidden, type Caller } from "./auth.ts";

type Account = Readonly<{ id: string; name?: string }>;
export type Message = Readonly<{
  id: string;
  serviceUrl: string;
  tenant: string;
  // The Entra object ID, never a display name or a Teams-specific user ID.
  actor: string;
  conversation: string;
  text: string;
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

// Returns null for an authentic activity that this version does not handle.
export function readMessage(body: unknown, caller: Caller, tenant: string): Message | null {
  const activity = record(body);
  if (activity.serviceUrl !== caller.serviceUrl || activity.channelId !== "msteams")
    throw new Forbidden("Activity does not match its token");
  const chat = record(activity.conversation);
  const claimed = [chat.tenantId, record(record(activity.channelData).tenant).id].filter(
    (id) => id !== undefined,
  );
  // One endpoint can receive activities from any organisation that installs the app.
  if (!claimed.length || claimed.some((id) => id !== tenant)) throw new Forbidden("Unknown organisation");
  if (activity.type !== "message" || chat.conversationType !== "personal") return null;
  const from = account(activity.from);
  const bot = account(activity.recipient);
  const actor = record(activity.from).aadObjectId;
  if (!from || !bot || !filled(actor) || !filled(activity.id) || !filled(chat.id))
    throw new Forbidden("Incomplete identity");
  return {
    id: activity.id,
    serviceUrl: caller.serviceUrl,
    tenant,
    actor,
    conversation: chat.id,
    text: typeof activity.text === "string" ? activity.text.trim() : "",
    from,
    bot,
  };
}
