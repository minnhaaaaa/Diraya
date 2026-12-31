import type { Roster } from "./collaboration.ts";

// Resolve people by their tenant and Entra user ID, never by display name,
// email address or the chat-specific membership ID. No chat history is read.
export function teamsGroup(
  delegated: (tenant: string, actor: string) => Promise<string>,
  request: typeof fetch = fetch,
) {
  return async ({ tenant, actor, destination }: Parameters<Roster>[0]) => {
    const unavailable = "Teams membership unavailable";
    if (!destination || /^\.+$/.test(destination)) throw new Error(unavailable);
    const root = "https://graph.microsoft.com/v1.0/chats/" + encodeURIComponent(destination);
    const token = await delegated(tenant, actor);
    if (!token) throw new Error(unavailable);
    const signal = AbortSignal.timeout(10_000);
    async function get(url: string) {
      const response = await request(url, {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error(unavailable);
      return response.json();
    }
    // Graph can return the chat and its current members in one response.
    // Use the paged endpoint when expansion is absent, capped or incomplete.
    const chat = await get(root + "?$expand=members");
    if (chat?.id !== destination || chat.chatType !== "group" || chat.tenantId !== tenant)
      throw new Error(unavailable);
    const members: string[] = [];
    const names = new Map<string, string>();
    const seen = new Set<string>();
    const endpoint = root + "/members";
    const expanded = Array.isArray(chat.members) && chat.members.length > 0 && chat.members.length < 20 &&
      chat["members@odata.nextLink"] === undefined && chat["@odata.nextLink"] === undefined &&
      (chat["members@odata.count"] === undefined || chat["members@odata.count"] === chat.members.length);
    let url = endpoint;
    while (true) {
      if (seen.has(url)) throw new Error(unavailable);
      seen.add(url);
      const page = expanded ? { value: chat.members } : await get(url);
      if (!Array.isArray(page?.value)) throw new Error(unavailable);
      for (const row of page.value) {
        if (
          row?.["@odata.type"] !== "#microsoft.graph.aadUserConversationMember" ||
          row.tenantId !== tenant ||
          typeof row.userId !== "string" ||
          !row.userId.trim()
        )
          throw new Error(unavailable);
        members.push(row.userId);
        if (typeof row.displayName === "string") names.set(row.userId, row.displayName);
      }
      const next = page["@odata.nextLink"];
      if (next === undefined) break;
      if (typeof next !== "string" || !next.startsWith(endpoint + "?")) throw new Error(unavailable);
      url = next;
    }
    if (!members.includes(actor) || new Set(members).size !== members.length) throw new Error(unavailable);
    const topic = typeof chat.topic === "string" ? chat.topic : undefined;
    return { members, topic, names };
  };
}

export function teamsRoster(
  delegated: (tenant: string, actor: string) => Promise<string>,
  request: typeof fetch = fetch,
): Roster {
  const inspect = teamsGroup(delegated, request);
  return async where => (await inspect(where)).members;
}
