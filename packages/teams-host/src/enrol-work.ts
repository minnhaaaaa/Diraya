import type { ProductionProfile } from "@diraya/company-brain";
import type { Configuration } from "../../company-brain/src/enrolment.ts";
import type { WorkFeatures, WorkOptions } from "../../company-brain/src/setup-contract.ts";
import { validateDestination } from "../../company-brain/src/document-drive.ts";
import { member } from "./enrol-graph.ts";
import { teamsPolicy } from "./permissions.ts";

export type SetupProfile = Pick<ProductionProfile, "operations" | "limits" | "workers">;

export function workFeatures({ operations, limits, workers }: SetupProfile): WorkFeatures {
  return {
    outlook: limits.tools.includes("outlook"),
    chats: limits.tools.includes("teams"),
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
function conversation(raw: string, group: boolean, tenant: string) {
  check(typeof raw === "string");
  let id = raw.trim();
  if (id.startsWith("https://")) {
    const url = new URL(id);
    check((url.origin === "https://teams.microsoft.com" || (group && url.origin === "https://teams.cloud.microsoft")) &&
      !url.username && !url.password);
    const path = /^\/l\/(?:chat\/([^/]+)(?:\/conversations)?|message\/([^/]+)\/\d+)\/?$/.exec(url.pathname);
    check(path);
    for (const [key, value] of url.searchParams)
      if (key.toLowerCase() === "tenantid") check(value.toLowerCase() === tenant);
    id = decodeURIComponent(path[1] ?? path[2]!);
  }
  check(/^19:[\w.=-]+@thread\.v2$/.test(id) || (!group && /^19:[\w.=-]+@unq\.gbl\.spaces$/.test(id)));
  return id;
}

type Context = Pick<Configuration, "drive" | "host" | "employees" | "audience"> & {
  tenant: string; version: number; access: string; service: string;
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
    Object.keys(input).every(k => ["outlook", "shareMail", "autoGroups", "groups", "chats", "actions", "background"].includes(k)));
  if (!Object.keys(input).length) return undefined;

  const enabled = workFeatures(template);
  check((!input.outlook || enabled.outlook) && (input.chats === undefined || enabled.chats) &&
    (input.actions === undefined || enabled.actions) && (input.background === undefined || enabled.background));
  for (const list of [input.groups, input.chats, input.actions]) check(list === undefined || Array.isArray(list));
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
  const policy = teamsPolicy(JSON.stringify({
    ...input, revision: "setup-" + (version + 1),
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
