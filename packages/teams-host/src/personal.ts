import type { Database, MessageSource } from "@diraya/company-brain";
import { isExternal } from "../../company-brain/src/connected.ts";
import { selection } from "../../company-brain/src/sources.ts";
import type { Settings } from "./deployment.ts";
import { policyResources } from "./permissions.ts";

export const personalSources = ["teams", "teamsChannels", "teamsMeetings", "outlook", "gmail", "slack", "github"] as const satisfies readonly MessageSource[];
export type PersonalSource = (typeof personalSources)[number];
type Choices = { revision: string; enabled: PersonalSource[] };

export async function personalChoices(db: Database, tenant: string, actor: string): Promise<Choices> {
  const { rows } = await db.query<Choices>(
    "SELECT COALESCE(revision::text,'0') AS revision,enabled FROM teams_personal_choices WHERE tenant=$1 AND actor=$2",
    [tenant, actor],
  );
  return rows[0] ?? { revision: "0", enabled: [] };
}

export function configuredSources(settings: Settings) {
  const { policy, limits } = settings;
  return personalSources.filter(source => policy && settings.personalToken && settings.available?.(source) === true &&
    limits.tools.includes(source) && policyResources(policy, source).length);
}

// Bind a turn to the choices and admin selections in effect when it began.
// The snapshot holds no provider token, message text or resource identifier.
export async function personalSnapshot(db: Pick<Database, "query">, tenant: string, actor: string) {
  // One snapshot even if every source is connected. A saved prompt without
  // a decision still suppresses a repeat welcome and grants nothing.
  const { rows: [saved] } = await db.query<{
    revision: string | null; selections: Partial<Record<PersonalSource, string>> | null;
  }>(
    `SELECT c.revision::text,
       (SELECT jsonb_object_agg(s.name, COALESCE((
          SELECT revision::text FROM brain_source_changes
          WHERE tenant=c.tenant AND source=s.name ORDER BY sequence DESC LIMIT 1
        ), 'initial')) FROM unnest(c.enabled) s(name)) AS selections
     FROM teams_personal_choices c WHERE c.tenant=$1 AND c.actor=$2`, [tenant, actor],
  );
  return { offerPersonal: !saved, personalRevision: saved?.revision ?? "0",
    personalSelections: Object.freeze(saved?.selections ?? {}) };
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
  // Directory membership does not read the employee's personal content.
  // Begin both checks together so concurrent reads can share a pre-I/O
  // directory check. Neither result alone authorises a delegated grant.
  const [{ revision, enabled }, active] = await Promise.all([
    personalChoices(db, tenant, actor), eligibleNow(tenant, actor),
  ]);
  if (active !== true || !enabled.includes(source)) return null;
  // A directory check can take seconds. Use the selection in effect after it finishes.
  const selected = await selection(db, tenant, source);
  if (expectedSelection !== undefined && selected.revision !== expectedSelection) return null;
  const allowed = policyResources(policy, source);
  const resources = selected.resources.filter(id => allowed.includes(id));
  if (!resources.length) return null;
  // A baseline employee session is never a grant to search personal messages.
  const credential = await personalToken(actor, source, revision);
  if (!credential?.token || !credential.subject || !accounts.employee(actor) ||
      (!isExternal(source) && credential.subject !== actor) ||
      (await personalChoices(db, tenant, actor)).revision !== revision) return null;
  return { ...credential, tenant, actor, resources, revision: JSON.stringify([policy.revision, revision]) };
}
