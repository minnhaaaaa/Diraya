import type { ProductionProfile } from "@diraya/company-brain";
import type { Configuration } from "../../company-brain/src/enrolment.ts";
import type { WorkFeatures, WorkOptions } from "../../company-brain/src/setup-contract.ts";
import { validateDestination } from "../../company-brain/src/document-drive.ts";
import { member } from "./enrol-graph.ts";
import { teamsPolicy } from "./permissions.ts";

export type SetupProfile = Pick<ProductionProfile, "operations" | "limits" | "workers">;

export type ExternalConnections = Partial<Record<"gmail" | "slack" | "github", boolean>>;

export function workFeatures({ operations, limits, workers }: SetupProfile, connections?: ExternalConnections): WorkFeatures {
  return {
    outlook: limits.tools.includes("outlook"),
    chats: limits.tools.includes("teams"),
    channels: limits.tools.includes("teamsChannels"),
    teamsMeetings: limits.tools.includes("teamsMeetings"),
    gmail: connections?.gmail === true && limits.tools.includes("gmail"),
    slack: connections?.slack === true && limits.tools.includes("slack"),
    github: connections?.github === true && limits.tools.includes("github"),
    actions: !!limits.allowIntake && operations.includes("read") && operations.includes("generate"),
    background: !!workers?.assignmentsMs && !!limits.maxReplans,
  };
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid assignment settings");
}

// Accept pasted links as identifiers only. We never navigate to them or ask
// the setup administrator for employee chat history. The live delegated Graph
// checks still run separately for each group operation or private search.
function teamsLink(raw: string, tenant: string) {
  const url = new URL(raw);
  check((url.origin === "https://teams.microsoft.com" || url.origin === "https://teams.cloud.microsoft") &&
    !url.username && !url.password);
  for (const [key, value] of url.searchParams)
    if (key.toLowerCase() === "tenantid") check(value.toLowerCase() === tenant);
  return url;
}

function conversation(raw: string, group: boolean, tenant: string) {
  check(typeof raw === "string");
  let id = raw.trim();
  if (id.startsWith("https://")) {
    const url = teamsLink(id, tenant);
    const path = /^\/l\/(?:chat\/([^/]+)(?:\/conversations)?|message\/([^/]+)\/\d+)\/?$/.exec(url.pathname);
    check(path);
    id = decodeURIComponent(path[1] ?? path[2]!);
  }
  check(/^19:[\w.=-]+@thread\.v2$/.test(id) || (!group && /^19:[\w.=-]+@unq\.gbl\.spaces$/.test(id)));
  return id;
}

function channel(raw: string, tenant: string) {
  const id = raw.trim();
  if (!id.startsWith("https://")) return id;
  const url = teamsLink(id, tenant);
  const path = /^\/l\/(?:channel\/([^/]+)(?:\/[^/]*)?|message\/([^/]+)\/\d+)\/?$/.exec(url.pathname);
  const teams = [...url.searchParams].filter(([key]) => key.toLowerCase() === "groupid");
  check(path && teams.length === 1);
  return teams[0]![1].toLowerCase() + ":" + decodeURIComponent(path[1] ?? path[2]!);
}

function slackChannel(raw: string) {
  const id = raw.trim();
  if (!id.startsWith("https://")) return id;
  const url = new URL(id);
  const path = /^\/client\/(T[A-Z0-9]+)\/(C[A-Z0-9]+)\/?$/.exec(url.pathname);
  check(url.origin === "https://app.slack.com" && !url.username && !url.password && path);
  return path[1] + ":" + path[2];
}

function repository(raw: string) {
  let id = raw.trim();
  if (id.startsWith("https://")) {
    const url = new URL(id);
    const path = /^\/([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
    check(url.origin === "https://github.com" && !url.username && !url.password && path);
    id = path[1]!;
  }
  return id.toLowerCase();
}

type Context = Pick<Configuration, "drive" | "host" | "employees" | "audience"> & {
  tenant: string; version: number; access: string; service: string;
  connections?: ExternalConnections; saved?: WorkOptions; catalog?: () => Promise<string>;
};

async function checkFolder({ drive, host, access }: Context, folder: string, request: typeof fetch) {
  const response = await request("https://graph.microsoft.com/v1.0/drives/" + encodeURIComponent(drive) +
    "/items/" + encodeURIComponent(folder) + "?$select=id,folder,parentReference,webUrl,remoteItem", {
    headers: { Authorization: "Bearer " + access },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  const item = response.ok && await response.json();
  check(item.id === folder && item.parentReference?.driveId === drive && item.folder &&
    !item.remoteItem && new URL(item.webUrl).origin === "https://" + host);
}

export async function enrolWork(raw: string, template: SetupProfile, context: Context, request: typeof fetch):
  Promise<Configuration["work"]> {
  const { tenant, drive, host, employees, audience, service, version } = context;
  const input: WorkOptions = JSON.parse(raw);
  check(input && Object.getPrototypeOf(input) === Object.prototype &&
    Object.keys(input).every(k => ["outlook", "shareMail", "autoGroups", "directInvitations", "pairMail", "groups", "personalChats", "teamsMeetings", "chats", "channels", "gmail", "gmailDomain", "slack", "github", "actions", "background"].includes(k)));
  if (!Object.keys(input).length) return undefined;

  const enabled = workFeatures(template, context.connections);
  check((!input.outlook || enabled.outlook) && ((!input.personalChats && input.chats === undefined) || enabled.chats) &&
    (!input.teamsMeetings || enabled.teamsMeetings) &&
    (input.channels === undefined || enabled.channels) &&
    (input.actions === undefined || enabled.actions) && (input.background === undefined || enabled.background));
  for (const list of [input.groups, input.chats, input.channels, input.slack, input.github, input.actions]) check(list === undefined || Array.isArray(list));
  const names = new Set<string>();
  function employee(value: string) {
    check(typeof value === "string" && value.includes("@"));
    const upn = value.trim().toLowerCase();
    names.add(upn);
    return upn;
  }
  for (const group of input.groups ?? []) {
    group.id = conversation(group.id, true, tenant);
    if (group.backup !== undefined) group.backup = employee(group.backup);
  }
  for (const chat of input.chats ?? []) chat.id = conversation(chat.id, false, tenant);
  for (const item of input.channels ?? []) item.id = channel(item.id, tenant);
  for (const item of input.slack ?? []) item.id = slackChannel(item.id);
  for (const item of input.github ?? []) item.id = repository(item.id);
  if (input.gmailDomain !== undefined) input.gmailDomain = input.gmailDomain.trim().toLowerCase();
  // A temporary OAuth outage must not erase a saved source or let an
  // unrelated edit expand the approved scope. Removal remains available.
  const saved = context.saved;
  if (input.gmail && !enabled.gmail) check(saved?.gmail && input.gmailDomain === saved.gmailDomain);
  if (input.slack && !enabled.slack)
    check(input.slack.every(item => saved?.slack?.some(c => c.id === item.id && c.label === item.label)));
  if (input.github && !enabled.github)
    check(input.github.every(item => saved?.github?.some(c => c.id === item.id && c.label === item.label)));
  const folders = new Set<string>();
  for (const action of input.actions ?? []) {
    action.actors = action.actors.map(employee);
    if (action.mail !== undefined) {
      check(action.mail && typeof action.mail.action === "string");
      for (const addresses of [action.mail.to, action.mail.cc, action.mail.bcc]) {
        if (addresses !== undefined) check(Array.isArray(addresses) &&
          addresses.every(value => typeof value === "string" && !/[":]/.test(value)));
      }
    }
    if (action.documents !== undefined) check(Array.isArray(action.documents));
    for (const doc of action.documents ?? []) {
      check(!Object.hasOwn(doc, "drive") && doc.title.length <= 256);
      validateDestination({ ...doc, drive });
      folders.add(doc.folder);
    }
  }
  if (input.background !== undefined) {
    input.background.actors = input.background.actors.map(employee);
    const { until } = input.background;
    check(typeof until === "string" && Date.parse(until) > Date.now());
    const iso = new Date(until).toISOString();
    check(until === iso || until === iso.replace(/\.000Z$/, "Z"));
  }
  check(names.size <= 25 && folders.size <= 25);

  // Use the host's own validator, including closed field lists at every level,
  // before any directory or folder lookups. No control over revision or drive
  // is delegated to the form. Keep the editable names separate from runtime IDs.
  const profile: ProductionProfile = {
    ...template, tenant, primary: drive, libraries: [{ drive, host }],
    workers: input.background ? template.workers : { librariesMs: template.workers?.librariesMs },
  };
  const { directInvitations, ...runtime } = input;
  check(directInvitations === undefined || (directInvitations === true && input.autoGroups && context.catalog));
  // Resolve only the published, bot-matched tenant package. No app ID from the browser.
  const invitationAppId = directInvitations ? await context.catalog!() : undefined;
  const policy = teamsPolicy(JSON.stringify({
    ...runtime, invitationAppId, revision: "setup-" + (version + 1),
    actions: input.actions?.map(a => ({ ...a, documents: a.documents?.map(d => ({ ...d, drive })) })),
  }), profile, names);
  check(policy);
  const people = new Map(employees.map(e => [e.upn, e.id]));
  if (audience === "all") {
    const upns = [...names];
    for (let i = 0; i < upns.length; i += 5) {
      const batch = await Promise.all(upns.slice(i, i+5).map(upn => member(service, upn, request)));
      for (const { upn, id } of batch) people.set(upn, id);
    }
  }
  function identity(upn: string) {
    const id = people.get(upn);
    check(id);
    return id;
  }
  const members = [...names].map(identity);
  check(new Set(members).size === members.length);
  for (const group of policy.groups ?? []) if (group.backup) group.backup = identity(group.backup);
  for (const action of policy.actions ?? []) action.actors = action.actors.map(identity);
  if (policy.background) policy.background.actors = policy.background.actors.map(identity);
  const ids = [...folders];
  for (let i = 0; i < ids.length; i += 5)
    await Promise.all(ids.slice(i, i+5).map(folder => checkFolder(context, folder, request)));
  return { options: input, policy, members: audience === "all" ? members : [] };
}
