import { randomBytes } from "node:crypto";
import type { Registry, Configuration } from "../../company-brain/src/enrolment.ts";
import { cloudflareModel } from "@diraya/company-brain";
import type { Setup, Provider, EmbeddingProvider } from "../../company-brain/src/setup-contract.ts";
import { enrolAuth, type EnrolSession } from "./enrol-auth.ts";
import { member, siteLibrary, suggestedSites } from "./enrol-graph.ts";
import { teamsInstallation } from "./installation.ts";
import { enrolWork, workFeatures, type SetupProfile, type ExternalConnections } from "./enrol-work.ts";
import { entra, entraKeys } from "./entra.ts";

type Options = {
  setupTenant?: string;
  origin: string; appId: string; secret: string;
  defaults?: Partial<Record<Provider, string>>; defaultDays?: string;
  manifest?: string;
  freeAvailable?: boolean;
  profile?: SetupProfile;
  connections?: ExternalConnections;
};
const fields = new Set(["csrf","lang","action","version","model","provider","apiKey","site","audience","employees","retentionDays","index",
  "install","embeddingProvider","embeddingApiKey","approveFree","work"]);
const bodyLimit = 16_384;
async function submission(req: Request) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type") ?? "") ||
      Number(req.headers.get("content-length")) > bodyLimit || !req.body) return null;
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of req.body) {
    if ((length += chunk.length) > bodyLimit) return null;
    chunks.push(chunk);
  }
  const params = new URLSearchParams(Buffer.concat(chunks).toString());
  for (const k of params.keys()) if (!fields.has(k) || params.getAll(k).length !== 1) return null;
  return params;
}

const endpoints = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/models/",
  openai: "https://api.openai.com/v1/models/",
  claude: "https://api.anthropic.com/v1/models/",
  grok: "https://api.grok.com/v1/models/",
};
type External = keyof typeof endpoints;
function validModel(provider: External, model: string) {
  return /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(model) && (provider === "openai" ||
    (provider === "claude" ? /^claude-[a-z0-9.-]+$/i.test(model) :
      model.toLowerCase().startsWith(provider + "-") && model.length > provider.length + 1));
}

// Send each key only to its selected provider and only for metadata.
async function available(provider: External, model: string, apiKey: string, request: typeof fetch, embedding = false) {
  if (!/^[\x21-\x7e]{1,2048}$/.test(apiKey) || !validModel(provider, model)) return false;
  const headers: Record<string,string> = provider === "gemini" ? { "x-goog-api-key": apiKey } :
    provider === "claude" ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } :
    { Authorization: "Bearer " + apiKey };
  const response = await request(endpoints[provider] + model, {
    headers, signal: AbortSignal.timeout(10000), redirect: "error", cache: "no-store",
  });
  if (!response.ok) return false;
  const data = await response.json();
  if (provider === "gemini") return data.name === "models/" + model &&
    data.supportedGenerationMethods?.includes(embedding ? "embedContent" : "generateContent") === true;
  if (provider === "claude") return data.type === "model" && data.id === model &&
    data.capabilities?.structured_outputs?.supported !== false;
  return data.id === model && data.object === "model";
}

export function createSetup(options: Options, registry: Pick<Registry,"get"|"save"|"register"|"retry">,
    request: typeof fetch = fetch, authenticate = enrolAuth): Setup & { admin: ReturnType<typeof enrolAuth>["admin"] } {
  const { origin, appId, secret, defaults, defaultDays } = options;
  if ((defaultDays !== undefined && !/^(none|[1-9]\d{0,4})$/.test(defaultDays)) ||
      (options.manifest !== undefined && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(options.manifest)) ||
      (Object.keys(endpoints) as External[]).some(p => defaults?.[p] !== undefined && !validModel(p,defaults[p])))
    throw new Error("Check the onboarding model and retention defaults");
  const attempts = new Map<string, { tenant: string; actor: string; csrf: string; lang: string; until: number }>();
  const redirect = (location: string) => new Response(null, { status: 303, headers: { location } });
  const back = (lang: string, result: string) =>
    redirect(origin + "/setup?lang=" + (lang === "ar" ? "ar" : "en") + "&result=" + result);
  function consentUrl({ tenant, actor, csrf }: EnrolSession, lang: string) {
    if (attempts.size >= 256) throw new Error("Too many attempts");
    const state = randomBytes(32).toString("base64url");
    attempts.set(state, { tenant, actor, csrf, lang, until: Date.now() + 300000 });
    setTimeout(() => attempts.delete(state), 300000).unref();
    return "https://login.microsoftonline.com/" + tenant + "/v2.0/adminconsent?" +
      new URLSearchParams({ client_id: appId, scope: "https://graph.microsoft.com/.default",
        redirect_uri: origin + "/setup/consent", state });
  }
  const auth = authenticate(options, request, async (session, lang) =>
    (await registry.get(session.tenant)) ? undefined : consentUrl(session, lang));

  async function service({ tenant, actor }: EnrolSession) {
    const token = await entra({ appId, tenant, keys: entraKeys(tenant), secret: async () => secret }, request).service();
    const admin = await member(token, actor, request);
    return { token, organisation: admin.upn.split("@").at(-1)! };
  }

  async function save(session: EnrolSession, form: URLSearchParams, headers: Headers) {
    const { tenant, actor, access } = session;
    const value = (name: string) => form.get(name)?.trim() ?? "";
    const record = await registry.get(tenant);
    if (!record) return "consent";
    if (String(record.version) !== value("version")) return "stale";
    const { config } = record;
    const provider = value("provider"), audience = value("audience"), retentionDays = value("retentionDays");
    if ((provider !== "openai" && provider !== "gemini" && provider !== "claude" &&
          provider !== "grok" && provider !== "cloudflare") || (config && provider !== config.provider) ||
        (audience !== "all" && audience !== "selected") || !/^(none|[1-9]\d{0,4})$/.test(retentionDays) ||
        (form.has("index") && (value("index") !== "yes" || config))) return "invalid";
    const install = form.has("install");
    if (install && (value("install") !== "yes" || !options.manifest)) return "install";
    const free = provider === "cloudflare";
    if (free && (!options.freeAvailable || form.has("apiKey") || form.has("model") ||
        (!config && value("approveFree") !== "yes"))) return "free";
    if (!free && form.has("approveFree")) return "invalid";
    const model = free ? cloudflareModel : value("model") || defaults?.[provider] || "";
    const apiKey = free ? "" : value("apiKey") || config?.apiKey || "";
    let embeddingProvider: EmbeddingProvider | undefined, embeddingApiKey: string | undefined;
    if (provider === "claude" || provider === "grok") {
      const selected = value("embeddingProvider");
      if ((selected !== "openai" && selected !== "gemini") ||
          (config && selected !== config.embeddingProvider)) return "embedding";
      embeddingProvider = selected;
      embeddingApiKey = value("embeddingApiKey") || config?.embeddingApiKey;
      if (!embeddingApiKey || apiKey === embeddingApiKey) return "embedding";
    } else if (form.has("embeddingProvider") || form.has("embeddingApiKey")) return "invalid";
    const upns = [...new Set(value("employees").toLowerCase().split(/[,\n]/).map(x => x.trim()).filter(Boolean))];
    if ((audience === "selected") !== (upns.length > 0) || upns.length > 25 ||
        upns.some(x => !/^[^\s@/\\?#]+@[a-z0-9.-]+$/i.test(x))) return "employees";
    const connection = await service(session).catch(() => null);
    if (!connection) return "consent";
    const library = await siteLibrary(value("site"), access, connection.token, request).catch(() => null);
    if (!library || (config && config.drive !== library.drive)) return "library";
    const employees: Configuration["employees"] = [];
    try {
      for (let i = 0; i < upns.length; i += 5)
        employees.push(...await Promise.all(upns.slice(i, i+5).map(upn => member(connection.token, upn, request))));
    } catch { return "employees"; }
    // A stale client must not silently remove existing assignment permissions
    // or keep them after an audience change. An explicit empty object clears them.
    let work: Configuration["work"];
    if (form.has("work")) {
      if (!options.profile) return "work";
      try {
        work = await enrolWork(value("work"), options.profile, {
          tenant, version: record.version, access, service: connection.token, ...library, audience, employees,
          catalog: options.manifest ? () => teamsInstallation(options.manifest!, async () => connection.token,
            appId, request).catalogId(connection.token) : undefined,
          connections: options.connections, saved: config?.work?.options,
        }, request);
      } catch { return "work"; }
    } else if (config?.work) return "work";
    if (!free && !await available(provider, model, apiKey, request).catch(() => false)) return "provider";
    if (embeddingProvider && embeddingApiKey) {
      const embedding = embeddingProvider === "gemini" ? "gemini-embedding-2" : "text-embedding-3-small";
      if (!await available(embeddingProvider, embedding, embeddingApiKey, request, true).catch(() => false)) return "embedding";
    }
    if ((await auth.session(headers))?.csrf !== session.csrf) return "auth";
    return registry.save(tenant, record.version, {
      actor, provider, model, apiKey, embeddingProvider, embeddingApiKey, ...library, audience, employees, retentionDays, work,
      teams: install && options.manifest ? { manifest: options.manifest, appId } : undefined,
      indexRequested: config?.indexRequested ?? form.has("index"),
    });
  }
  return {
    admin: auth.admin,
    signIn: auth.signIn,
    async view(headers) {
      const session = await auth.session(headers);
      if (!session) return { state: "signed-out" };
      const { tenant, csrf } = session;
      const row = await registry.get(tenant);
      const c = row?.config;
      const ready = !!(row?.app && row.worker);
      const timeout = row?.late && row.phase === "active" && !ready;
      const delayed = row?.late && (row.phase === "queued" || row.phase === "provisioning");
      // List fields explicitly. This object can appear in Next's HTML and RSC payloads.
      return {
        state: "admin", tenant, csrf, version: row?.version ?? 0, organisation: row?.organisation ?? tenant,
        consent: !!row, phase: timeout ? "failed" : row?.phase ?? "draft",
        reason: delayed ? "delayed" : timeout ? "start" : row?.phase === "failed" ? "provision" : undefined,
        appReady: !!row?.app, workerReady: !!row?.worker, indexRequested: c?.indexRequested,
        sourcesUrl: ready ? "/admin/sources" : undefined,
        canInstall: !!options.manifest, installRequested: !!c?.teams, installation: row?.installation,
        freeAvailable: !!options.freeAvailable, embeddingProvider: c?.embeddingProvider,
        workFeatures: options.profile && { ...workFeatures(options.profile, options.connections),
          ...(options.manifest ? { invitations: true } : {}) }, work: c?.work?.options,
        provider: c?.provider, model: c?.model, site: c?.site, audience: c?.audience,
        employees: c?.employees.map(e => e.upn).join("\n"), retentionDays: c?.retentionDays,
        sites: row && !c ? await suggestedSites(session.access, request).catch(() => []) : [],
        defaults, defaultDays,
      };
    },
    async consent(req) {
      const params = new URL(req.url).searchParams;
      const state = params.get("state") ?? "";
      const attempt = attempts.get(state);
      if (req.method !== "GET" || !attempt) return back("en","consent");
      attempts.delete(state);
      const { tenant, actor, csrf, lang, until } = attempt;
      const session = await auth.session(req.headers);
      if (!session || session.tenant !== tenant || session.actor !== actor || session.csrf !== csrf ||
          until <= Date.now() || params.has("error") || params.get("admin_consent") !== "True" ||
          params.get("tenant") !== tenant ||
          ["tenant","admin_consent","state"].some(k => params.getAll(k).length !== 1)) return back(lang,"consent");
      // The callback query is untrusted. Check the app grant against this signed-in directory.
      const verified = await service(session).catch(() => null);
      if (!verified) return back(lang,"consent");
      await registry.register(tenant, verified.organisation);
      return back(lang,"connected");
    },
    async settings(req) {
      if (req.method !== "POST" || req.headers.get("origin") !== origin) return new Response(null, { status: 403 });
      const form = await submission(req);
      if (!form) return new Response(null, { status: 400 });
      const lang = form.get("lang") === "ar" ? "ar" : "en";
      if (form.get("action") === "logout") {
        const headers = new Headers(req.headers);
        headers.set("x-csrf-token", form.get("csrf") ?? "");
        return auth.signOut(new Request(origin + "/setup/settings?lang=" + lang, { method: "POST", headers }));
      }
      const session = await auth.session(req.headers);
      if (!session || form.get("csrf") !== session.csrf) return back(lang, "auth");
      if (form.get("action") === "consent") return redirect(consentUrl(session, lang));
      if (form.get("action") === "retry") {
        const record = await registry.get(session.tenant);
        const approved = record?.config?.teams;
        if (!approved || !options.manifest || approved.manifest !== options.manifest || approved.appId !== appId ||
            !record || form.get("version") !== String(record.version)) return back(lang,"stale");
        if (!await service(session).catch(() => null)) return back(lang,"consent");
        return back(lang, await registry.retry(session.tenant,record.version) ? "saved" : "stale");
      }
      if (form.get("action") !== "save") return back(lang,"invalid");
      return back(lang, await save(session, form, req.headers).catch(() => "unavailable"));
    },
  };
}
