import { createHash } from "node:crypto";
import type { MessageSource, ProductionProfile } from "@diraya/company-brain";
import { employeeChats, githubRepository, teamsChannel } from "../../company-brain/src/source-contract.ts";

export type Unit = { id: string; label: string };
export type Destination = {
  key: string;
  actors: string[];
  minutes: number;
  mail?: { action: "outlook_draft" | "outlook_send"; to: string[]; cc?: string[]; bcc?: string[] };
  documents?: { drive: string; folder: string; name: string; title: string }[];
};
export type TeamsPolicy = {
  revision: string;
  autoGroups?: boolean;
  invitationAppId?: string;
  pairMail?: ("outlook" | "gmail")[];
  groups?: (Unit & { key: string; backup?: string })[];
  people?: Unit[];
  personalChats?: boolean;
  teamsMeetings?: boolean;
  chats?: Unit[];
  channels?: Unit[];
  gmail?: boolean;
  gmailDomain?: string;
  slack?: Unit[];
  github?: Unit[];
  outlook?: boolean;
  shareMail?: boolean;
  actions?: Destination[];
  background?: { actors: string[]; until: string };
};

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Check DIRAYA_TEAMS_POLICY");
}
function fields(value: object, keys: string) {
  check(
    value &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).every((k) => keys.split(" ").includes(k)),
  );
}
const text = (v: unknown) =>
  typeof v === "string" && v.length > 0 && v.trim() === v && !/[\x00-\x1f\x7f\p{Bidi_Control}]/u.test(v);
const key = (v: string) => text(v) && /^[a-z0-9_-]{1,40}$/i.test(v);
const unique = (ids: string[]) => Array.isArray(ids) && new Set(ids).size === ids.length;
const email = (s: string) => text(s) && /^[^,;\s@<>]+@[^,;\s@<>]+$/.test(s);

// This is a server-side ceiling. A saved source selection, current delegated access
// and (for each write) an explicit private approval are still required.
export function teamsPolicy(
  raw: string | undefined,
  profile: ProductionProfile,
  employees: ReadonlySet<string>,
) {
  if (raw === undefined) {
    if (profile.workers?.assignmentsMs) throw new Error("Missing background policy");
    return undefined;
  }
  let policy: TeamsPolicy;
  try {
    policy = JSON.parse(raw);
  } catch {
    throw new Error("Check DIRAYA_TEAMS_POLICY");
  }
  fields(policy, "revision autoGroups invitationAppId pairMail groups people personalChats teamsMeetings chats channels gmail gmailDomain slack github outlook shareMail actions background");
  check(text(policy.revision));
  if (policy.invitationAppId !== undefined)
    check(policy.autoGroups && text(policy.invitationAppId) &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(policy.invitationAppId));
  if (policy.pairMail !== undefined)
    check(policy.autoGroups && unique(policy.pairMail) && policy.pairMail.every(source =>
      (source === "outlook" || source === "gmail") && policy[source] && profile.limits.tools.includes(source)));
  for (const toggle of [policy.autoGroups, policy.personalChats, policy.teamsMeetings, policy.outlook, policy.gmail, policy.shareMail])
    check(toggle === undefined || typeof toggle === "boolean");
  check(
    !policy.shareMail ||
      (policy.outlook && policy.groups?.length && profile.limits.tools.includes("outlook")),
  );
  const { groups = [], chats = [], channels = [], slack = [], github = [], people = [], actions = [], background } = policy;
  if (policy.gmail) {
    const domain = policy.gmailDomain;
    check(profile.limits.tools.includes("gmail") && typeof domain === "string" && text(domain) && domain.length <= 253 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain));
  } else check(policy.gmailDomain === undefined);
  for (const list of [groups, chats, channels, slack, github, people]) {
    check(Array.isArray(list));
    for (const item of list) {
      fields(item, list === groups ? "key id label backup" : "id label");
      check(text(item.id) && text(item.label) && !/^\.+$/.test(item.id));
    }
    check(unique(list.map((x) => x.id)) && unique(list.map((x) => x.label)));
  }
  check(
    groups.every((g) => !/^19:meeting_/iu.test(g.id) && key(g.key) && (g.backup === undefined || employees.has(g.backup))) &&
      unique(groups.map((g) => g.key)),
  );
  check(chats.every(chat => chat.id !== employeeChats && !/^19:meeting_/iu.test(chat.id)));
  check(!policy.personalChats || (!chats.length && profile.limits.tools.includes("teams")));
  check(!policy.teamsMeetings || profile.limits.tools.includes("teamsMeetings"));
  check(!channels.length || (profile.limits.tools.includes("teamsChannels") && channels.every(c => teamsChannel(c.id))));
  check(!slack.length || (profile.limits.tools.includes("slack") &&
    slack.every(c => /^T[A-Z0-9]+:C[A-Z0-9]+$/.test(c.id)) &&
    new Set(slack.map(c => c.id.split(":")[0])).size === 1));
  // Code search allows ten requests a minute for each employee.
  check(!github.length || (profile.limits.tools.includes("github") && github.length <= 5 &&
    github.every(r => githubRepository(r.id))));
  check(people.every((p) => employees.has(p.id)));
  check(Array.isArray(actions));
  for (const a of actions) {
    fields(a, "key actors minutes mail documents");
    check(key(a.key) && unique(a.actors) && a.actors.length && a.actors.every((id) => employees.has(id)));
    check(Number.isInteger(a.minutes) && a.minutes > 0 && a.minutes <= 1440);
    check(a.mail || a.documents?.length);
    if (a.mail) {
      fields(a.mail, "action to cc bcc");
      check(policy.outlook && ["outlook_draft", "outlook_send"].includes(a.mail.action));
      check(
        a.mail.to?.length &&
          [a.mail.to, a.mail.cc ?? [], a.mail.bcc ?? []].every(
            (list) => Array.isArray(list) && list.every(email),
          ),
      );
      check(unique([...a.mail.to, ...(a.mail.cc ?? []), ...(a.mail.bcc ?? [])].map((s) => s.toLowerCase())));
    }
    if (a.documents) {
      check(Array.isArray(a.documents) && a.documents.length <= profile.limits.maxSteps);
      check(
        unique(
          a.documents.map((d) => JSON.stringify([d.drive, d.folder, d.name?.normalize().toLowerCase()])),
        ),
      );
      for (const d of a.documents) {
        fields(d, "drive folder name title");
        check(
          profile.libraries.some((l) => l.drive === d.drive) &&
            text(d.folder) &&
            text(d.title) &&
            text(d.name) &&
            d.name.endsWith(".docx"),
        );
      }
    }
  }
  check(unique(actions.map((a) => a.key)));
  check(
    !actions.length ||
      (profile.limits.allowIntake &&
        profile.operations.includes("generate") &&
        profile.operations.includes("read")),
  );
  if (background !== undefined) {
    fields(background, "actors until");
    check(
      profile.workers?.assignmentsMs &&
        unique(background.actors) &&
        background.actors.length &&
        background.actors.every((id) => employees.has(id)) &&
        text(background.until) &&
        /Z$/.test(background.until) &&
        Number.isFinite(Date.parse(background.until)),
    );
  } else check(!profile.workers?.assignmentsMs);
  return policy;
}

export const mailbox = "me";
export function policyResources(policy: TeamsPolicy | undefined, source: MessageSource): string[] {
  if (!policy) return [];
  switch (source) {
    case "outlook": return policy.outlook ? [mailbox] : [];
    case "gmail": return policy.gmail && policy.gmailDomain ? [mailbox] : [];
    case "teams": return policy.personalChats ? [employeeChats] : policy.chats?.map(c => c.id) ?? [];
    case "teamsMeetings": return policy.teamsMeetings ? ["me"] : [];
    case "teamsChannels": return policy.channels?.map(c => c.id) ?? [];
    case "slack": return policy.slack?.map(c => c.id) ?? [];
    case "github": return policy.github?.map(r => r.id) ?? [];
  }
}

export function scopes(policy: TeamsPolicy | undefined, actor: string) {
  const result = ["Files.Read.All"];
  if (policy?.personalChats || policy?.chats?.length) result.push("Chat.Read");
  else if (policy?.autoGroups || policy?.groups?.length) result.push("Chat.ReadBasic");
  const routes = policy?.actions?.filter((a) => a.actors.includes(actor)) ?? [];
  if (routes.some((a) => a.documents?.length)) result.push("Files.ReadWrite.All");
  if (policy?.outlook) {
    result.push(routes.some((a) => a.mail?.action === "outlook_draft") ? "Mail.ReadWrite" : "Mail.Read");
    if (routes.some((a) => a.mail)) result.push("User.Read");
    if (routes.some((a) => a.mail?.action === "outlook_send")) result.push("Mail.Send");
  }
  return result;
}

export const purpose = (p: TeamsPolicy, a: Destination) =>
  "Approved assignment " +
  createHash("sha256")
    .update(JSON.stringify([p.revision, a]))
    .digest("hex");
export function destination(p: TeamsPolicy | undefined, actor: string, value: string) {
  return p?.actions?.find((a) => a.actors.includes(actor) && purpose(p, a) === value);
}
