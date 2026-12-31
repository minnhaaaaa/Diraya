import type { Database, MessageSource } from "@diraya/company-brain";
import { selection } from "../../company-brain/src/sources.ts";
import type { Settings } from "./deployment.ts";
import { policyResources } from "./permissions.ts";

export const personalSources = ["teams", "teamsChannels", "teamsMeetings", "outlook", "gmail", "slack"] as const satisfies readonly MessageSource[];
export type PersonalSource = (typeof personalSources)[number];
type Choices = { revision: string; enabled: PersonalSource[] };

async function savedChoices(db: Database, tenant: string, actor: string): Promise<Choices | undefined> {
  const { rows } = await db.query<Choices>(
    "SELECT COALESCE(revision::text,'0') AS revision,enabled FROM teams_personal_choices WHERE tenant=$1 AND actor=$2",
    [tenant, actor],
  );
  return rows[0];
}

export async function personalChoices(db: Database, tenant: string, actor: string): Promise<Choices> {
  return await savedChoices(db, tenant, actor) ?? { revision: "0", enabled: [] };
}

export function configuredSources(settings: Settings) {
  const { policy, limits } = settings;
  return personalSources.filter(source => policy && settings.personalToken && settings.available?.(source) === true &&
    limits.tools.includes(source) && policyResources(policy, source).length);
}

// Bind a turn to the choices and admin selections in effect when it began.
// The snapshot holds no provider token, message text or resource identifier.
export async function personalSnapshot(db: Database, tenant: string, actor: string) {
  // An ignored or expired prompt grants nothing. Only an explicit request
  // should bring it back. Avoid rebuilding the choices on every question.
  const saved = await savedChoices(db, tenant, actor);
  const { revision, enabled } = saved ?? { revision: "0", enabled: [] };
  const selections = await Promise.all(enabled.map(async source =>
    [source, (await selection(db, tenant, source)).revision] as const));
  return { offerPersonal: !saved, personalRevision: revision, personalSelections: Object.freeze(Object.fromEntries(selections)) };
}

export async function permittedResources(settings: Settings, source: PersonalSource) {
  if (!settings.policy || !configuredSources(settings).includes(source)) return [];
  const allowed = policyResources(settings.policy, source);
  return (await selection(settings.db, settings.tenant, source)).resources.filter(id => allowed.includes(id));
}

// Only for an internal grant comparison. The caller cannot use the
// metadata to read a message. External reads always require personalGrant.
export async function personalPermission(settings: Settings, actor: string,
  source: PersonalSource, expectedSelection?: string) {
  if (!settings.enrolled) return null;
  const grant = await resolveGrant(settings, actor, source, settings.enrolled, expectedSelection);
  if (!grant) return null;
  const { tenant, resources, revision, subject, workspace, privateChannels } = grant;
  // The provider identity binds external metadata comparisons to the same
  // account as the next delegated request. Never expose a token or write scope.
  return { tenant, actor, resources, revision, subject, workspace, privateChannels };
}

export function personalGrant(settings: Settings, actor: string, source: PersonalSource, expectedSelection?: string) {
  return resolveGrant(settings, actor, source, settings.eligible, expectedSelection);
}

async function resolveGrant(settings: Settings, actor: string, source: PersonalSource,
  eligibleNow: Settings["eligible"], expectedSelection?: string) {
  const { tenant, db, accounts, policy, personalToken } = settings;
  if (!personalToken || !policy || !accounts.employee(actor) || !configuredSources(settings).includes(source)) return null;
  const { revision, enabled } = await personalChoices(db, tenant, actor);
  if (!enabled.includes(source)) return null;
  // A directory check can take seconds. Use the selection in effect after it finishes.
  if (!await eligibleNow(tenant, actor)) return null;
  const selected = await selection(db, tenant, source);
  if (expectedSelection !== undefined && selected.revision !== expectedSelection) return null;
  const allowed = policyResources(policy, source);
  const resources = selected.resources.filter(id => allowed.includes(id));
  if (!resources.length) return null;
  // A baseline employee session is never a grant to search personal messages.
  const credential = await personalToken(actor, source, revision);
  if (!credential?.token || !credential.subject || !accounts.employee(actor) ||
      (source !== "gmail" && source !== "slack" && credential.subject !== actor) ||
      (await personalChoices(db, tenant, actor)).revision !== revision) return null;
  return { ...credential, tenant, actor, resources, revision: JSON.stringify([policy.revision, revision]) };
}
