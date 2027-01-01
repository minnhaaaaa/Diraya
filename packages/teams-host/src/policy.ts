import type { Database, Policy } from "@diraya/company-brain";

export type Eligible = (tenant: string, actor: string) => Promise<boolean>;

// The policy for employee questions. It allows only reading and answering, for
// the assignment's owner alone, on its current revision. The sync worker needs
// its own configuration and policy.
export function questionPolicy(
  db: Database,
  scope: Readonly<{ tenant: string; drive: string | readonly string[] }>,
  eligible: Eligible,
): Policy {
  const drives = [scope.drive].flat();
  return async ({ tenant, drive }, action, request) => {
    if (action !== "read" && action !== "generate") return false;
    if (tenant !== scope.tenant || !drives.includes(drive) || !request) return false;
    const { actor, audience, assignment, assignmentRevision } = request;
    if (audience.length !== 1 || audience[0] !== actor) return false;
    if ((await eligible(tenant, actor)) !== true) return false;
    const { rows } = await db.query(
      `SELECT 1 FROM assignments WHERE tenant=$1 AND owner_id=$2 AND id::text=$3 AND revision::text=$4
        AND (expires_at IS NULL OR expires_at > clock_timestamp())`,
      [tenant, actor, assignment, assignmentRevision],
    );
    return rows.length === 1;
  };
}

const credentials = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[\w-]{35}/,
  /\b(?:sk|gh[opusr]|github_pat|xox[abprs])[-_][\w-]{20,}/,
  /\b(?:password|passwd|pwd|client_secret)\s*[:=]\s*\S{6,}/i,
];
// A minimum check for obvious credentials. It does not replace the
// organisation's own rules for restricted content.
export function withoutCredentials(text: string) {
  return !credentials.some((pattern) => pattern.test(text));
}
