import { application } from "./application-server.ts";
import type { Setup } from "./setup-contract.ts";
import type { Application } from "./application.ts";
import type { Configuration, Registry, Revision } from "./enrolment.ts";
import { productionProfile, type ProductionProfile } from "./production.ts";
import { openTenant, runTenantWorkers, type DirectorySessions, type ProcessRole } from "./runtime.ts";
import { selection, sourceManagement } from "./sources.ts";
import type { Settings } from "./tenants.ts";

type Open = Awaited<ReturnType<typeof openTenant>>;
type Running = { version: number; healthy(): Promise<boolean>; stop(): Promise<void> };

// Apply only the explicit initial choice to a new library. Any later source
// decision, including a disconnect, takes precedence on every restart.
export async function firstLibrary(
  instance: Pick<Open, "db" | "tenant" | "deployment">,
  config: Configuration,
  current: () => Promise<boolean>,
) {
  if (!config.indexRequested) return;
  const { db, tenant, deployment } = instance;
  const existing = await selection(db, tenant, "sharepoint");
  if (existing.revision !== "initial" || existing.resources.length) return;
  const { drive, actor } = config;
  const sources = sourceManagement({
    db, admin: { tenant, actor }, authorize: current,
    models: deployment.host.brain.models, reconcile: async () => {},
    connectors: { sharepoint: {
      async inspect() {
        // The admin approved this exact drive at save time. Before committing,
        // recheck that the worker can still read its root with its own grant.
        const grant = await deployment.host.sharePoint.grant({ tenant, drive, actor: null });
        if (!grant) return { state: "restricted" };
        const response = await (deployment.host.sharePoint.request ?? fetch)(
          "https://graph.microsoft.com/v1.0/drives/" + encodeURIComponent(drive) + "/root?$select=id,webUrl,folder",
          { headers: { Authorization: "Bearer " + grant.token }, redirect: "error", cache: "no-store",
            signal: AbortSignal.timeout(10000) });
        const data = response.ok && await response.json();
        if (!data?.id || !data.folder || new URL(data.webUrl).origin !== "https://" + config.host)
          return { state: "restricted" };
        return { state: "granted", options: [{ id: drive, label: config.site }] };
      },
    } },
  });
  await sources.run({ action: "save", source: "sharepoint", revision: "initial", resources: [drive] });
}

export async function createFleet(role: ProcessRole, env: Settings, registry: Registry) {
  const capacity = Number(env.DIRAYA_MAX_ORGANISATIONS);
  const budget = Number(env.DIRAYA_DATABASE_POOL_SIZE ?? 10);
  const size = Math.floor((budget - 2) / capacity);
  const guid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(budget) || size < 2 ||
      !guid.test(env.DIRAYA_APP_ID ?? "") || !guid.test(env.DIRAYA_BOT_TENANT_ID ?? "") ||
      !env.DIRAYA_APP_SECRET?.trim() || !env.DIRAYA_ADMIN_ORIGIN?.startsWith("https://") ||
      new URL(env.DIRAYA_ADMIN_ORIGIN).origin !== env.DIRAYA_ADMIN_ORIGIN)
    throw new Error("Check platform Microsoft settings and connection budget");
  let template: Pick<ProductionProfile,"operations"|"limits"|"workers">;
  try {
    template = JSON.parse(env.DIRAYA_SETUP_PROFILE ?? "");
    if (Object.keys(template).some(k => !["operations","limits","workers"].includes(k)) ||
        !template.workers?.librariesMs) throw new Error();
    productionProfile({ ...template, tenant: "validation", primary: "library",
      libraries: [{ drive: "library", host: "validation.sharepoint.com" }] });
  } catch { throw new Error("Check DIRAYA_SETUP_PROFILE"); }

  let directory: DirectorySessions | undefined;
  let setup: Setup | undefined;
  const manifest = env.DIRAYA_TEAMS_MANIFEST_ID;
  if (manifest !== undefined && !guid.test(manifest)) throw new Error("Check DIRAYA_TEAMS_MANIFEST_ID");
  const free = env.DIRAYA_WORKERS_FREE_CONFIRMED === "true";
  if (free && (!/^[a-f0-9]{32}$/.test(env.DIRAYA_CLOUDFLARE_ACCOUNT_ID ?? "") ||
      !/^[\x21-\x7e]{1,2048}$/.test(env.DIRAYA_WORKERS_AI_TOKEN ?? "")))
    throw new Error("Check the dedicated Workers Free connection");
  if (role === "application") {
    const { createSetup } = await import(new URL("../host.mjs", import.meta.url).href);
    // Keep the token resolver out of Next's public route bindings.
    const { admin, ...routes } = createSetup({
      appId: env.DIRAYA_APP_ID, secret: env.DIRAYA_APP_SECRET, origin: env.DIRAYA_ADMIN_ORIGIN,
      manifest, freeAvailable: free,
      defaults: { gemini: env.DIRAYA_DEFAULT_GEMINI_MODEL, openai: env.DIRAYA_DEFAULT_OPENAI_MODEL,
        claude: env.DIRAYA_DEFAULT_CLAUDE_MODEL, grok: env.DIRAYA_DEFAULT_GROK_MODEL },
      defaultDays: env.DIRAYA_DEFAULT_RETENTION_DAYS,
    }, registry);
    directory = admin;
    setup = routes as Setup;
  }
  const apps = new Map<string, Application>();
  const running = new Map<string, Running>();
  async function start(r: Revision): Promise<Running> {
    const { tenant, version } = r;
    const row = await registry.get(tenant);
    const c = row?.config;
    if (row?.version !== version || row.phase !== "active" || !c?.database) throw new Error();
    if (c.provider === "cloudflare" && !free) throw new Error("Free tier unavailable");
    const current = () => registry.current(r).catch(() => false);
    const settings = {
      DIRAYA_TENANT_ID: tenant, DIRAYA_APP_ID: env.DIRAYA_APP_ID, DIRAYA_APP_SECRET: env.DIRAYA_APP_SECRET,
      DIRAYA_BOT_TENANT_ID: env.DIRAYA_BOT_TENANT_ID,
      DIRAYA_DATABASE_URL: c.database, DIRAYA_DATABASE_CA: env.DIRAYA_DATABASE_CA,
      DIRAYA_DATABASE_POOL_SIZE: String(size),
      DIRAYA_ADMIN_ORIGIN: role === "application" ? env.DIRAYA_ADMIN_ORIGIN : undefined,
      DIRAYA_SOURCE_ADMINS: role === "application" ? c.actor : undefined,
      DIRAYA_MEMBER_ACCESS: c.audience,
      DIRAYA_EMPLOYEES: c.audience === "selected" ? c.employees.map(e => e.id).join(",") : c.actor,
      DIRAYA_RETENTION_DAYS: c.retentionDays, DIRAYA_MODEL_PROVIDER: c.provider,
      DIRAYA_MODEL: c.model,
      DIRAYA_MODEL_API_KEY: c.provider === "cloudflare" ? env.DIRAYA_WORKERS_AI_TOKEN : c.apiKey,
      DIRAYA_CLOUDFLARE_ACCOUNT_ID: c.provider === "cloudflare" ? env.DIRAYA_CLOUDFLARE_ACCOUNT_ID : undefined,
      DIRAYA_EMBEDDING_PROVIDER: c.embeddingProvider, DIRAYA_EMBEDDING_API_KEY: c.embeddingApiKey,
      DIRAYA_ORGANISATION: JSON.stringify({ ...template, tenant, primary: c.drive,
        libraries: [{ drive: c.drive, host: c.host }] }),
    };
    const instance = await openTenant(role, settings, true, current, directory);
    try {
      if (role === "worker") await firstLibrary(instance, c, current);
      if (!await current()) throw new Error();
      if (role === "application") {
        const web = application(instance.db, instance.service, instance.deployment, instance.close);
        apps.set(tenant, web.api);
        return { version, healthy: web.api.ready, stop: web.stop };
      }
      const stop = new AbortController();
      let alive = true;
      const done = runTenantWorkers([instance], stop.signal).catch(() => { alive = false; });
      return {
        version, healthy: async () => alive && !!await instance.db.query("SELECT 1").catch(() => false),
        async stop() { stop.abort(); await done; await instance.close(); },
      };
    } catch {
      await instance.close();
      throw new Error("Tenant unavailable");
    }
  }
  async function remove(tenant: string) {
    const old = running.get(tenant);
    apps.delete(tenant);
    running.delete(tenant);
    await old?.stop();
  }
  async function close() { await Promise.all([...running.keys()].map(remove)); }
  async function refresh() {
    const wanted = await registry.active();
    if (wanted.length > capacity) throw new Error("Platform capacity exceeded");
    const versions = new Map(wanted.map(r => [r.tenant, r.version]));
    await Promise.all([...running].map(async ([tenant, service]) => {
      if (versions.get(tenant) !== service.version) await remove(tenant);
    }));
    const healthy: Revision[] = [];
    await Promise.all(wanted.map(async r => {
      try {
        const instance = running.get(r.tenant) ?? await start(r);
        running.set(r.tenant, instance);
        if (await instance.healthy()) healthy.push(r);
        else await remove(r.tenant);
      } catch {
        console.error("Diraya organisation unavailable during " + role + " refresh");
      }
    }));
    await registry.heartbeat(role, healthy);
  }
  return { refresh, close, apps, setup };
}
