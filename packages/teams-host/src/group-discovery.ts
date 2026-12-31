import { randomBytes } from "node:crypto";
import { teamsGroup } from "../../company-brain/src/teams.ts";
import type { Address } from "./activity.ts";
import type { Settings } from "./deployment.ts";

type Options = Pick<Settings, "tenant" | "policy" | "eligible" | "allowText" | "request"> & {
  accounts: Pick<Settings["accounts"], "employee">;
};
type Choice = Readonly<{ id: string; label: string; key: string }>;

export function isGroupChatId(id: string) {
  return typeof id === "string" && !/^19:meeting_/iu.test(id) && /^19:[\w.=-]+@thread\.v2$/.test(id);
}

// These choices route a private preview. They never establish membership, authorise
// a share, or retain a credential, transcript or assignment.
export function groupDiscovery({ tenant, policy, accounts, eligible, allowText, request }: Options) {
  const choices = new Map<string, { actor: string; choice: Choice; expires: number }>();
  const inspectGroup = teamsGroup(async (org, actor) => {
    const token = accounts.employee(actor);
    if (!token || org !== tenant || !(await eligible(org, actor))) throw new Error("Group unavailable");
    return token;
  }, request);

  async function label(text: string | undefined) {
    const clean = text?.replace(/\p{Bidi_Control}/gu, "").replace(/[\s\p{Cc}]+/gu, " ").trim();
    return clean && clean.length <= 160 && await allowText(clean) ? clean : undefined;
  }

  async function inspect(actor: string, id: string) {
    if (!policy?.groups?.some(g => g.id === id) && !(policy?.autoGroups && isGroupChatId(id)))
      throw new Error("Group unavailable");
    const { members, topic, names } = await inspectGroup({ tenant, actor, destination: id });
    const others = members.filter(member => member !== actor);
    if (!others.length || !(await Promise.all(others.map(member => eligible(tenant, member)))).every(ok => ok === true))
      throw new Error("Group unavailable");
    const labels = new Map<string, string>();
    for (const member of members) {
      const name = policy?.people?.find(person => person.id === member)?.label ?? names.get(member);
      labels.set(member, await label(name) ?? member);
    }
    const counts = new Map<string, number>();
    for (const name of labels.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [member, name] of labels) {
      if (counts.get(name)! > 1) labels.set(member, name + " · " + member.slice(-8));
    }
    const fallback = others.slice(0, 3).map(member => labels.get(member)).join(", ") +
      (others.length > 3 ? " +" + (others.length - 3) : "");
    return { id, label: await label(topic) ?? fallback, members, labels };
  }

  function recent(actor: string) {
    const now = Date.now();
    const result: Choice[] = [];
    for (const [key, entry] of choices) {
      if (entry.expires <= now) choices.delete(key);
      else if (entry.actor === actor) result.push(entry.choice);
    }
    return result.reverse();
  }

  // Only call from a verified group activity, never from an employee-supplied ID.
  async function remember(to: Address) {
    if (!policy?.autoGroups || to.tenant !== tenant || !to.group || !isGroupChatId(to.conversation))
      throw new Error("Group unavailable");
    const { actor } = to;
    const { id, label, members, labels } = await inspect(actor, to.conversation);
    const existing = recent(actor).find(g => g.id === id);
    let key = existing?.key;
    if (key) choices.delete(key);
    else do { key = "#" + randomBytes(4).toString("hex"); } while (choices.has(key));
    if (choices.size >= 1024) choices.delete(choices.keys().next().value!);
    const choice = Object.freeze({ id, label, key });
    choices.set(key, { actor, choice, expires: Date.now() + 10 * 60_000 });
    return { ...choice, members, labels };
  }

  function resolve(actor: string, key?: string) {
    const candidates = recent(actor);
    if (key !== undefined) return candidates.find(g => g.key === key.toLowerCase());
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  // The directory picker supplies an ID, never a token, URL or a roster.
  // Consume the private button before a non-idempotent Graph request. A lost
  // response, process restart or duplicate submit cannot create a second chat.
  const tickets = new Map<string, { actor: string; conversation: string; assignment: string; expires: number }>();
  function issue(to: Address, assignment: string) {
    if (to.group || to.tenant !== tenant || !policy?.autoGroups || !policy.invitationAppId)
      throw new Error("Invitations disabled");
    const ticket = randomBytes(24).toString("hex");
    if (tickets.size >= 1024) tickets.delete(tickets.keys().next().value!);
    tickets.set(ticket, { actor: to.actor, conversation: to.conversation, assignment, expires: Date.now() + 300_000 });
    return ticket;
  }

  async function invite(to: Address, assignment: string, ticket: unknown, colleague: unknown) {
    const pending = typeof ticket === "string" && tickets.get(ticket);
    const { actor } = to;
    if (!pending || to.group || to.tenant !== tenant || actor !== pending.actor ||
        pending.conversation !== to.conversation || pending.assignment !== assignment ||
        pending.expires <= Date.now() || !policy?.autoGroups || !policy.invitationAppId ||
        ![actor, colleague].every(id => typeof id === "string" &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) ||
        typeof colleague !== "string" || actor.toLowerCase() === colleague.toLowerCase())
      throw new Error("Invalid invitation");
    tickets.delete(ticket as string);
    const pair = [actor, colleague.toLowerCase()];
    if (!(await Promise.all(pair.map(id => eligible(tenant, id)))).every(ok => ok === true))
      throw new Error("Colleague unavailable");
    const token = accounts.employee(actor);
    if (!token) throw new Error("Sign in again");
    const graph = "https://graph.microsoft.com/v1.0";
    const response = await (request ?? fetch)(graph + "/chats", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        chatType: "group", topic: "Diraya",
        members: pair.map(id => ({
          "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"],
          "user@odata.bind": graph + "/users('" + id + "')",
        })),
        installedApps: [{ "teamsApp@odata.bind": graph + "/appCatalogs/teamsApps/" + policy.invitationAppId }],
      }),
    });
    if (response.status !== 201) throw new Error("Cannot confirm invitation");
    const { id } = await response.json();
    if (!isGroupChatId(id)) throw new Error("Invalid group");
    const room = await inspect(actor, id);
    if (room.members.length !== 2 || !pair.every(member => room.members.includes(member)))
      throw new Error("Unexpected group");
    return room;
  }

  return { inspect, remember, recent, resolve, issue, invite };
}
