import { application } from "./application-server.ts";
import { coalesceChecks } from "./db.ts";
import { pdfPages, pdfRedirect } from "./pdf-pages.ts";
import { compare } from "./playground.ts";
import type { DirectorySession } from "./runtime.ts";
import type { Setup, PlaygroundQuery } from "./setup-contract.ts";
import type { Application } from "./application.ts";
import type { Configuration, Registry, Revision } from "./enrolment.ts";
import { productionProfile, type ProductionProfile } from "./production.ts";
import { openTenant, runTenantWorkers, type DirectorySessions, type ProcessRole, type WatchAccess } from "./runtime.ts";
import { selection, sourceManagement } from "./sources.ts";
import type { Settings } from "./tenants.ts";

type Open = Awaited<ReturnType<typeof openTenant>>;
type Running = {
  pdf?: (ticket: string) => Promise<string | undefined>;
  compare?: (session: DirectorySession, query?: PlaygroundQuery) => ReturnType<typeof compare>;
  version: number; healthy(): Promise<boolean>; stop(): Promise<void> };

export async function workerReady(db: Pick<Open["db"], "query">, signal: AbortSignal) {
  if (signal.aborted) return false;
  // The worker can exit while the database probe is in flight.
  const ok = await db.query("SELECT 1").catch(() => false);
  return !!ok && !signal.aborted;
}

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

type Template = Pick<ProductionProfile,"operations"|"limits"|"workers">;
type Issue = (tenant: string, actor: string, roster: boolean, accept: (token: string) => Promise<boolean>, lang: "en" | "ar") => string;

export function organisationSettings(c: Configuration, tenant: string, template: Template) {
  const policy = c.work?.policy;
  const workers = policy?.background ? template.workers : { librariesMs: template.workers?.librariesMs };
  const people = c.audience === "selected" ? c.employees.map(e => e.id) : [c.actor, ...c.work?.members ?? []];
  return {
    DIRAYA_EMPLOYEES: [...new Set(people)].join(","),
    DIRAYA_TEAMS_POLICY: policy ? JSON.stringify(policy) : undefined,
    DIRAYA_ORGANISATION: JSON.stringify({ ...template, workers, tenant, primary: c.drive,
      libraries: [{ drive: c.drive, host: c.host }] }),
  };
}

// Trial credentials must not reach another directory or the indexing workers.
export function scopedPilot(raw: string | undefined, tenant: string) {
  if (!raw || !tenant) return;
  try {
    if (JSON.parse(raw)?.tenant === tenant) return raw;
  } catch { /* Malformed pilot settings leave the integration disabled. */ }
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
  let template: Template;
  try {
    template = JSON.parse(env.DIRAYA_SETUP_PROFILE ?? "");
    if (Object.keys(template).some(k => !["operations","limits","workers"].includes(k)) ||
        !template.workers?.librariesMs) throw new Error();
    productionProfile({ ...template, tenant: "validation", primary: "library",
      libraries: [{ drive: "library", host: "validation.sharepoint.com" }] });
  } catch { throw new Error("Check DIRAYA_SETUP_PROFILE"); }

  let directory: DirectorySessions | undefined;
  let issue: Issue | undefined;
  let setup: Setup | undefined;
  const manifest = env.DIRAYA_TEAMS_MANIFEST_ID;
  const setupTenant = env.DIRAYA_SETUP_TENANT_ID;
  if (setupTenant !== undefined && setupTenant !== env.DIRAYA_BOT_TENANT_ID)
    throw new Error("Pilot setup must use the bot's own work directory");
  if (manifest !== undefined && !guid.test(manifest)) throw new Error("Check DIRAYA_TEAMS_MANIFEST_ID");
  const free = env.DIRAYA_WORKERS_FREE_CONFIRMED === "true";
  if (free && (!/^[a-f0-9]{32}$/.test(env.DIRAYA_CLOUDFLARE_ACCOUNT_ID ?? "") ||
      !/^[\x21-\x7e]{1,2048}$/.test(env.DIRAYA_WORKERS_AI_TOKEN ?? "")))
    throw new Error("Check the dedicated Workers Free connection");
  if (role === "application") {
    const { createSetup, watchConsent, personalSources } = await import(new URL("../host.mjs", import.meta.url).href);
    const credentials = { appId: env.DIRAYA_APP_ID, secret: env.DIRAYA_APP_SECRET, origin: env.DIRAYA_ADMIN_ORIGIN };
    const consent = watchConsent(credentials);
    issue = consent.issue;
    // Keep the token resolver out of Next's public route bindings.
    const { admin, ...routes } = createSetup({
      ...credentials, setupTenant, profile: template,
      connections: {
        gmail: !!(env.DIRAYA_GMAIL_CLIENT_ID?.trim() && env.DIRAYA_GMAIL_CLIENT_SECRET?.trim()),
        slack: !!(env.DIRAYA_SLACK_CLIENT_ID?.trim() && env.DIRAYA_SLACK_CLIENT_SECRET?.trim()),
        github: !!(env.DIRAYA_GITHUB_CLIENT_ID?.trim() && env.DIRAYA_GITHUB_CLIENT_SECRET?.trim()),
      },
      manifest, freeAvailable: free,
      defaults: { gemini: env.DIRAYA_DEFAULT_GEMINI_MODEL, openai: env.DIRAYA_DEFAULT_OPENAI_MODEL,
        claude: env.DIRAYA_DEFAULT_CLAUDE_MODEL, grok: env.DIRAYA_DEFAULT_GROK_MODEL },
      defaultDays: env.DIRAYA_DEFAULT_RETENTION_DAYS,
    }, registry);
    directory = admin;
    const busy = new Set<string>();
    setup = {
      ...routes, watch: consent.handle, personalSources,
      pdf: request => pdfRedirect(request, async (tenant, ticket) => running.get(tenant)?.pdf?.(ticket)),
      async playground(headers, version, query) {
        if (!directory || (query && headers.get("origin") !== credentials.origin)) return null;
        const session = await directory.resolve(headers);
        if (!session || (query && (!session.csrf || headers.get("x-csrf-token") !== session.csrf))) return null;
        const service = running.get(session.tenant);
        if (!service?.compare || service.version !== version) return null;
        const key = session.tenant + ":" + session.actor;
        if (query && busy.has(key)) return null;
        if (query) busy.add(key);
        try {
          const answer = await service.compare(session, query);
          if (running.get(session.tenant) !== service ||
              directory.active(session.tenant, session.actor) !== session) return null;
          return answer;
        } finally {
          if (query) busy.delete(key);
        }
      },
    };
  }
  const apps = new Map<string, Application>();
  const running = new Map<string, Running>();
  async function start(r: Revision): Promise<Running> {
    const { tenant, version } = r;
    const row = await registry.get(tenant);
    const c = row?.config;
    if (row?.version !== version || row.phase !== "active" || !c?.database) throw new Error();
    if (c.provider === "cloudflare" && !free) throw new Error("Free tier unavailable");
    const current = coalesceChecks(() => registry.current(r).catch(() => false));
    const settings = {
      DIRAYA_TENANT_ID: tenant, DIRAYA_APP_ID: env.DIRAYA_APP_ID, DIRAYA_APP_SECRET: env.DIRAYA_APP_SECRET,
      DIRAYA_BOT_TENANT_ID: env.DIRAYA_BOT_TENANT_ID,
      DIRAYA_TEAMS_OAUTH_CONNECTION: role === "application" ? env.DIRAYA_TEAMS_OAUTH_CONNECTION : undefined,
      DIRAYA_DATABASE_URL: c.database, DIRAYA_DATABASE_CA: env.DIRAYA_DATABASE_CA,
      DIRAYA_DATABASE_POOL_SIZE: String(size),
      DIRAYA_ADMIN_ORIGIN: role === "application" ? env.DIRAYA_ADMIN_ORIGIN : undefined,
      DIRAYA_SOURCE_ADMINS: role === "application" ? c.actor : undefined,
      ...(role === "application" ? {
        DIRAYA_CALL_PILOT: scopedPilot(env.DIRAYA_CALL_PILOT,tenant),
        DIRAYA_GMAIL_CLIENT_ID: env.DIRAYA_GMAIL_CLIENT_ID,
        DIRAYA_GMAIL_CLIENT_SECRET: env.DIRAYA_GMAIL_CLIENT_SECRET,
        DIRAYA_SLACK_CLIENT_ID: env.DIRAYA_SLACK_CLIENT_ID,
        DIRAYA_SLACK_CLIENT_SECRET: env.DIRAYA_SLACK_CLIENT_SECRET,
        DIRAYA_GITHUB_CLIENT_ID: env.DIRAYA_GITHUB_CLIENT_ID,
        DIRAYA_GITHUB_CLIENT_SECRET: env.DIRAYA_GITHUB_CLIENT_SECRET,
      } : {}),
      DIRAYA_MEMBER_ACCESS: c.audience,
      ...organisationSettings(c, tenant, template),
      DIRAYA_RETENTION_DAYS: c.retentionDays, DIRAYA_MODEL_PROVIDER: c.provider,
      DIRAYA_MODEL: c.model,
      DIRAYA_MODEL_API_KEY: c.provider === "cloudflare" ? env.DIRAYA_WORKERS_AI_TOKEN : c.apiKey,
      DIRAYA_CLOUDFLARE_ACCOUNT_ID: c.provider === "cloudflare" ? env.DIRAYA_CLOUDFLARE_ACCOUNT_ID : undefined,
      DIRAYA_EMBEDDING_PROVIDER: c.embeddingProvider, DIRAYA_EMBEDDING_API_KEY: c.embeddingApiKey,
    };
    const background = c.work?.policy.background;
    let watches: WatchAccess | undefined;
    if (background) {
      const store = registry.watches(r, background);
      const roster = !!(c.work?.policy.groups?.length || c.work?.policy.autoGroups);
      watches = role === "worker" ? { role, grant: store.grant } : {
        role, disconnect: store.disconnect,
        connected: async actor => !!(await store.status(actor))?.connected,
        async link(actor, lang) {
          const state = await store.status(actor);
          if (state) return issue?.(tenant, actor, roster, state.accept, lang);
        },
      };
    }
    const sourceVault = role === "application"
      ? registry.sourceVault({ tenant, version: c.sourceVersion ?? version }) : undefined;
    const instance = await openTenant(role, settings, true, current, directory, watches, sourceVault);
    try {
      if (role === "worker") await firstLibrary(instance, c, current);
      if (!await current()) throw new Error();
      if (role === "application") {
        const web = application(instance.db, instance.service, instance.deployment, instance.close);
        apps.set(tenant, web.api);
        const pending = new Set<Promise<unknown>>();
        const pages = pdfPages(env.DIRAYA_ADMIN_ORIGIN!, tenant, c, sourceVault!);
        return {
          version, healthy: web.api.ready,
          async pdf(ticket) {
            const target = pages.resolve(ticket, c.retentionDays === "none" ? null : Number(c.retentionDays));
            if (!target || !await current()) return;
            const selected = await selection(instance.db, tenant, "sharepoint");
            if (selected.resources.includes(c.drive) && apps.get(tenant) === web.api) return target;
          },
          async compare(session, query) {
            const host = instance.deployment.host;
            const admin = host.admin;
            const { actor } = session;
            if (!admin || session.tenant !== tenant ||
                (c.audience !== "all" && !c.employees.some(person => person.id === actor)))
              throw new Error("Unavailable");
            const verified = await admin.verify(session);
            if (!verified || verified.tenant !== tenant || verified.actor !== actor ||
                !await admin.authorize({ tenant, actor })) throw new Error("Unavailable");
            const task = compare({
              db: instance.db, host, http: host.sharePoint.request,
              library: { drive: c.drive, host: c.host }, profile: template, session,
              active: async () => apps.get(tenant) === web.api && await current() && await verified.current(),
            }, query);
            pending.add(task);
            try { return await task; } finally { pending.delete(task); }
          },
          async stop() {
            await Promise.allSettled(pending);
            await web.stop();
          },
        };
      }
      const stop = new AbortController();
      const done = runTenantWorkers([instance], stop.signal).catch(() => stop.abort());
      return {
        version, healthy: () => workerReady(instance.db, stop.signal),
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
    const wanted = (await registry.active()).filter(r => !setupTenant || r.tenant === setupTenant);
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
