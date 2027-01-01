import { callPilot } from "./call-pilot.ts";
import { pilotGitHub } from "./github.ts";
import {
  claudeAnswers,
  cloudflareModel,
  workersAI,
  gemini,
  geminiEmbeddings,
  grokAnswers,
  openAI,
  openAIEmbeddings,
  readProductionProfile,
  type Database,
  type ProcessRole,
  type ProductionProfile,
} from "@diraya/company-brain";
import { timedMicrosoft } from "./access.ts";
import { sourceAdmin, type AdminSession } from "./admin.ts";
import { connectorKeys } from "./auth.ts";
import { member } from "./enrol-graph.ts";
import { botOAuth } from "./bot-oauth.ts";
import { botBearer, connector, deliveryDetails } from "./connector.ts";
import { teamsDeployment } from "./deployment.ts";
import { entra, entraKeys } from "./entra.ts";
import { teamsPolicy } from "./permissions.ts";
import { withoutCredentials } from "./policy.ts";
import { sourceConnections } from "./source-connections.ts";
import { pdfPages } from "../../company-brain/src/pdf-pages.ts";
import { coalesceChecks } from "../../company-brain/src/db.ts";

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
  const ids = (name: string) => new Set(
    read(name, (list) => list.split(",").every((id) => isGuid(id.trim())))
      .split(",").map((id) => id.trim().toLowerCase()),
  );
  const employees = ids("DIRAYA_EMPLOYEES");
  const administration = env.DIRAYA_ADMIN_ORIGIN || env.DIRAYA_SOURCE_ADMINS ? {
    origin: read("DIRAYA_ADMIN_ORIGIN", (value) =>
      value.startsWith("https://") && URL.canParse(value) && new URL(value).origin === value),
    admins: ids("DIRAYA_SOURCE_ADMINS"),
  } : null;
  const days = read("DIRAYA_RETENTION_DAYS", (value) => value === "none" || /^[1-9]\d{0,4}$/.test(value));
  const provider = read("DIRAYA_MODEL_PROVIDER", value =>
    ["gemini", "openai", "claude", "grok", "cloudflare"].includes(value));
  const account = provider === "cloudflare"
    ? read("DIRAYA_CLOUDFLARE_ACCOUNT_ID", value => /^[a-f0-9]{32}$/.test(value))
    : undefined;
  const validKey = (value: string) => /^[\x21-\x7e]{1,2048}$/u.test(value);
  const modelKey = read("DIRAYA_MODEL_API_KEY", validKey);
  let embeddings;
  if (provider === "claude" || provider === "grok") {
    embeddings = {
      provider: read("DIRAYA_EMBEDDING_PROVIDER", value => value === "gemini" || value === "openai"),
      key: read("DIRAYA_EMBEDDING_API_KEY", value => validKey(value) && value !== modelKey),
    };
  } else if (env.DIRAYA_EMBEDDING_PROVIDER !== undefined || env.DIRAYA_EMBEDDING_API_KEY !== undefined) {
    throw new Error("Unexpected embedding credentials");
  }
  return {
    // Entra object IDs are lowercase in tokens and Teams activities.
    tenant: read("DIRAYA_TENANT_ID", isGuid).toLowerCase(),
    appId: read("DIRAYA_APP_ID", isGuid).toLowerCase(),
    botTenant: env.DIRAYA_BOT_TENANT_ID === undefined ? undefined : read("DIRAYA_BOT_TENANT_ID", isGuid).toLowerCase(),
    secret: read("DIRAYA_APP_SECRET"),
    connectionName: env.DIRAYA_TEAMS_OAUTH_CONNECTION === undefined ? "Diraya" :
      read("DIRAYA_TEAMS_OAUTH_CONNECTION", name => /^[a-zA-Z0-9_-]{1,64}$/.test(name)),
    employees, administration,
    retentionDays: days === "none" ? null : Number(days),
    provider, modelKey, embeddings, account,
    model: read("DIRAYA_MODEL", value => account ? value === cloudflareModel : !!value),
  };
}

function modelsFor({ provider, model, modelKey, embeddings, account }: ReturnType<typeof readSettings>) {
  const key = async () => modelKey;
  if (account) return workersAI(account, key, fetch, (stage, elapsedMs) =>
    console.log(JSON.stringify({ source: "teams", event: "model_timing", stage, elapsedMs })));
  if (provider === "gemini") return gemini(key, model);
  if (provider === "openai") return openAI(key, model);
  if (!embeddings) throw new Error("Missing embedding credentials");
  const vectorKey = async () => embeddings.key;
  const vectors = embeddings.provider === "gemini" ? geminiEmbeddings(vectorKey) : openAIEmbeddings(vectorKey);
  const answers = provider === "claude" ? claudeAnswers(key, model) : grokAnswers(key, model);
  return { ...vectors, ...answers };
}

export async function checkTables(db: Database) {
  const { rows } = await db.query(
    `SELECT 1 FROM (VALUES ('teams_sign_ins'),('teams_deliveries'),('teams_boards')) AS t(name)
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) AS p(privilege)
      WHERE NOT has_table_privilege(t.name, p.privilege)
      UNION ALL SELECT 1 FROM (VALUES ('SELECT'),('INSERT'),('UPDATE')) AS p(privilege)
      WHERE NOT has_table_privilege('teams_personal_choices', p.privilege) LIMIT 1`,
    [],
  );
  if (rows.length) throw new Error("Missing Teams table permissions");
  await db.query("SELECT oauth_connection,exchange_id FROM teams_sign_ins LIMIT 0", []);
  await db.query("SELECT connections FROM teams_personal_choices LIMIT 0", []);
}

// Teams and Company Brain share the restricted pool opened and closed by the runtime.
export async function createHost(role: ProcessRole, db: Database, env: Env = process.env,
    current?: () => Promise<boolean>, directory?: import("../../company-brain/src/runtime.ts").DirectorySessions,
    watches?: import("../../company-brain/src/runtime.ts").WatchAccess,
    vault?: import("../../company-brain/src/runtime.ts").SourceVault) {
  const settings = readSettings(env);
  const { tenant, appId, employees, retentionDays } = settings;
  const profile = readProductionProfile(env.DIRAYA_ORGANISATION) as ProductionProfile;
  if (profile.tenant !== tenant) throw new Error("Tenant mismatch");
  const drives = profile.libraries.map((library) => library.drive);
  const secret = async () => settings.secret;
  const models = modelsFor(settings);
  const policy = teamsPolicy(env.DIRAYA_TEAMS_POLICY, profile, employees);
  let backgroundGrants: Record<string, string> | undefined;
  if (watches && (role !== watches.role || !current || !policy?.background))
    throw new Error("Unexpected delegated watch provider");
  if (role === "worker" && policy?.background && !watches) {
    try {
      const grants = JSON.parse(env.DIRAYA_BACKGROUND_GRANTS ?? "");
      const actors = policy.background.actors;
      if (!grants || Object.getPrototypeOf(grants) !== Object.prototype ||
          Object.keys(grants).length !== actors.length ||
          actors.some(id => typeof grants[id] !== "string" || !grants[id].trim())) throw new Error();
      backgroundGrants = grants;
    } catch { throw new Error("Check DIRAYA_BACKGROUND_GRANTS"); }
  } else if (env.DIRAYA_BACKGROUND_GRANTS) throw new Error("Unexpected worker credentials");
  const bot = { appId, tenant: settings.botTenant ?? tenant, secret };
  const bearer = botBearer(bot);
  const accounts = entra({ appId, tenant, secret, keys: entraKeys(tenant), policy });
  // Status names and numbers only. Error details can contain links or identities.
  const log = (entry: Record<string, unknown>) => console.log(JSON.stringify({ source: "teams", ...entry }));
  const graph = timedMicrosoft(log);
  const selected = (actor: string) => env.DIRAYA_MEMBER_ACCESS === "all" || employees.has(actor);
  // Multiple sources may check the same employee at the same instant.
  // Once I/O starts, every subsequent request must check afresh.
  const checkMember = coalesceChecks(async (actor: string) => {
    try {
      return !!current && await current() && (await member(await accounts.service(), actor, graph)).id === actor;
    } catch { return false; }
  });
  await checkTables(db);
  const personal = role === "application" && current && policy ? sourceConnections({
    db, tenant, policy, env, appId, secret: settings.secret, vault,
    active: async (actor: string) => selected(actor) && await checkMember(actor),
  }) : undefined;
  const deployment = teamsDeployment<AdminSession>(role, {
    callPilot: personal && env.DIRAYA_CALL_PILOT
      ? callPilot(tenant,env.DIRAYA_CALL_PILOT,()=>log({event:"alert_monitor_gap"})) : undefined,
    github: role === "application" && env.DIRAYA_GITHUB_PILOT
      ? pilotGitHub(tenant, () => env.DIRAYA_GITHUB_PILOT) : undefined,
    appId, tenant, drives, db, accounts, models, retentionDays,
    ...personal,
    acknowledgeEarly: true, limits: profile.limits, libraries: profile.libraries, policy, backgroundGrants, watches,
    pdfLink: vault && settings.administration
      ? pdfPages(settings.administration.origin, tenant,
          profile.libraries.find(library => library.drive === profile.primary)!, vault).link : undefined,
    keys: connectorKeys(), timing: log, graphTiming: log,
    // The bot authenticates in its home directory. Employee checks remain tenant-specific.
    send: connector(bot, timedMicrosoft(({ status, elapsedMs }) =>
      log({ event: "connector_timing", status, elapsedMs })), bearer),
    oauth: botOAuth(appId, settings.connectionName, bearer),
    eligible: async (organisation, actor) => organisation === tenant && (current
      ? selected(actor) && await checkMember(actor)
      : employees.has(actor)),
    enrolled: current ? async (org, actor) => org === tenant && selected(actor) && await current() : undefined,
    allowText: async (text) => withoutCredentials(text),
    report: (event, error) => {
      log({ event, ...deliveryDetails(error) });
    },
  });
  if (role === "worker") {
    return {
      ...deployment,
      report: (event: { kind: string }) => log({ event: "worker", kind: event.kind, ...outcome(event) }),
    };
  }
  if (!settings.administration) return deployment;
  const { admin, adminSession, adminSignIn } = sourceAdmin({
    tenant, appId, secret: settings.secret, ...settings.administration,
    policy, available: personal?.available, libraries: profile.libraries, service: accounts.service,
    directory, directoryAdmin: current ? checkMember : undefined,
  });
  return { ...deployment, host: { ...deployment.host, admin }, adminSession, adminSignIn };
}

function outcome(event: object) {
  const { event: result, status } = event as { event?: unknown; status?: unknown };
  const value = status ?? result;
  return typeof value === "string" ? { status: value } : {};
}
