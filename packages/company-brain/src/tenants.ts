export type Settings = Readonly<Record<string, string | undefined>>;

const scoped = [
  "ORGANISATION",
  "DATABASE_URL",
  "APP_ID",
  "APP_SECRET",
  "BOT_TENANT_ID",
  "TEAMS_OAUTH_CONNECTION",
  "EMPLOYEES",
  "SOURCE_ADMINS",
  "RETENTION_DAYS",
  "MODEL_PROVIDER",
  "MODEL",
  "MODEL_API_KEY",
  "EMBEDDING_PROVIDER",
  "EMBEDDING_API_KEY",
  "TEAMS_POLICY",
  "BACKGROUND_GRANTS",
];
const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Only the operator can register a directory. A request can never supply a slot,
// a connection string or configuration. The legacy pilot remains explicit.
export function tenantSettings(env: Settings): Settings[] {
  if (env.DIRAYA_TENANTS === undefined) {
    if (
      Object.keys(env).some(
        (key) =>
          /^DIRAYA_[A-Z][A-Z0-9]*_(ORGANISATION|DATABASE_URL|BACKGROUND_GRANTS)$/.test(key) &&
          key !== "DIRAYA_MIGRATION_DATABASE_URL",
      )
    )
      throw new Error("Missing DIRAYA_TENANTS");
    return [env];
  }
  try {
    const entries: unknown = JSON.parse(env.DIRAYA_TENANTS);
    if (
      !Array.isArray(entries) ||
      !entries.length ||
      ["TENANT_ID", ...scoped].some((name) => env["DIRAYA_" + name] !== undefined) ||
      Object.keys(env).some((name) => /^DIRAYA_(?:.*_)?MIGRATION_DATABASE_URL$/.test(name))
    )
      throw new Error();
    // This is one connection budget per process, not per customer.
    const budget = env.DIRAYA_DATABASE_POOL_SIZE ?? "10";
    const size = Math.floor(Number(budget) / entries.length);
    if (!/^[1-9]\d*$/.test(budget) || !Number.isSafeInteger(Number(budget)) || size < 2) throw new Error();
    const ids = new Set<string>();
    const slots = new Set<string>();
    return entries.map((entry) => {
      const { slot, tenant } = entry;
      if (
        Object.keys(entry).length !== 2 ||
        typeof slot !== "string" ||
        !/^[A-Z][A-Z0-9]*$/.test(slot) ||
        typeof tenant !== "string" ||
        !guid.test(tenant) ||
        slots.has(slot) ||
        ids.has(tenant)
      )
        throw new Error();
      slots.add(slot);
      ids.add(tenant);
      const settings: Record<string, string | undefined> = {
        DIRAYA_TENANT_ID: tenant,
        DIRAYA_DATABASE_CA: env.DIRAYA_DATABASE_CA,
        DIRAYA_DATABASE_POOL_SIZE: String(size),
        DIRAYA_ADMIN_ORIGIN: env.DIRAYA_ADMIN_ORIGIN,
      };
      for (const key of scoped) settings["DIRAYA_" + key] = env["DIRAYA_" + slot + "_" + key];
      if (!settings.DIRAYA_DATABASE_URL || !settings.DIRAYA_ORGANISATION) throw new Error();
      return settings;
    });
  } catch {
    throw new Error("Check DIRAYA_TENANTS, scoped settings and the database pool budget");
  }
}
