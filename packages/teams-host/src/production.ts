import {
  gemini,
  openAI,
  openProductionDatabase,
  readProductionProfile,
  type Database,
  type ProcessRole,
  type ProductionProfile,
} from "@diraya/company-brain";
import { connectorKeys } from "./auth.ts";
import { connector } from "./connector.ts";
import { teamsDeployment } from "./deployment.ts";
import { entra, entraKeys } from "./entra.ts";
import { withoutCredentials } from "./policy.ts";

type Env = Readonly<Record<string, string | undefined>>;
const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Reads the deployment's own settings. Errors name a setting and never its value.
export function readSettings(env: Env) {
  function read(name: string, valid: (value: string) => boolean = (value) => value !== "") {
    const value = env[name]?.trim() ?? "";
    if (!valid(value)) throw new Error("Check " + name);
    return value;
  }
  const isGuid = (value: string) => guid.test(value);
  const employees = read("DIRAYA_EMPLOYEES", (list) => list.split(",").every((id) => isGuid(id.trim())));
  const days = read("DIRAYA_RETENTION_DAYS", (value) => value === "none" || /^[1-9]\d{0,4}$/.test(value));
  return {
    // Entra object IDs are lowercase in tokens and Teams activities.
    tenant: read("DIRAYA_TENANT_ID", isGuid).toLowerCase(),
    appId: read("DIRAYA_APP_ID", isGuid).toLowerCase(),
    secret: read("DIRAYA_APP_SECRET"),
    employees: new Set(employees.split(",").map((id) => id.trim().toLowerCase())),
    retentionDays: days === "none" ? null : Number(days),
    provider: read("DIRAYA_MODEL_PROVIDER", (value) => ["gemini", "openai"].includes(value)),
    model: read("DIRAYA_MODEL"),
    modelKey: read("DIRAYA_MODEL_API_KEY"),
  };
}

export async function checkTables(db: Database) {
  const { rows } = await db.query(
    `SELECT 1 FROM (VALUES ('teams_sign_ins'),('teams_deliveries')) AS t(name)
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) AS p(privilege)
      WHERE NOT has_table_privilege(t.name, p.privilege) LIMIT 1`,
    [],
  );
  if (rows.length) throw new Error("Missing Teams table permissions");
}

// The entry point that the Company Brain loads through host.mjs.
export async function createHost(role: ProcessRole, env: Env = process.env) {
  const settings = readSettings(env);
  const { tenant, appId, employees, retentionDays } = settings;
  const profile = readProductionProfile(env.DIRAYA_ORGANISATION) as Partial<ProductionProfile> | null;
  const drives = Array.isArray(profile?.libraries) ? profile.libraries.map((library) => library.drive) : [];
  const secret = async () => settings.secret;
  const key = async () => settings.modelKey;
  const models = settings.provider === "gemini" ? gemini(key, settings.model) : openAI(key, settings.model);
  const storage = await openProductionDatabase({ ...env, DIRAYA_DATABASE_POOL_SIZE: "3" });
  // Status names and numbers only. Error details could contain links or identities.
  const log = (entry: Record<string, unknown>) => console.log(JSON.stringify({ source: "teams", ...entry }));
  try {
    await checkTables(storage.db);
    const deployment = teamsDeployment(role, {
      appId,
      tenant,
      drives,
      db: storage.db,
      keys: connectorKeys(),
      accounts: entra({ appId, tenant, secret, keys: entraKeys(tenant) }),
      send: connector({ appId, tenant, secret }),
      models,
      eligible: async (organisation, actor) => organisation === tenant && employees.has(actor),
      allowText: async (text) => withoutCredentials(text),
      retentionDays,
      report: (event, error) => {
        const code = error instanceof Error && /^(Microsoft sign-in refused|Teams delivery \w+): (\d+)$/.exec(error.message)?.[2];
        log({ event, ...(code ? { code } : {}) });
      },
      close: storage.close,
    });
    if (role === "application") return deployment;
    return {
      ...deployment,
      report: (event: { kind: string }) => log({ event: "worker", kind: event.kind, ...outcome(event) }),
    };
  } catch (error) {
    await storage.close();
    throw error;
  }
}

function outcome(event: object) {
  const { event: result, status } = event as { event?: unknown; status?: unknown };
  const value = status ?? result;
  return typeof value === "string" ? { status: value } : {};
}
