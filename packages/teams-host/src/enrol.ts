import { randomBytes } from "node:crypto";
import type { Registry, Configuration } from "../../company-brain/src/enrolment.ts";
import type { Setup } from "../../company-brain/src/setup-contract.ts";
import { enrolAuth, type EnrolSession } from "./enrol-auth.ts";
import { member, siteLibrary, suggestedSites } from "./enrol-graph.ts";
import { entra, entraKeys } from "./entra.ts";

type Options = {
  origin: string; appId: string; secret: string;
  defaults?: { gemini?: string; openai?: string }; defaultDays?: string;
};
const fields = new Set(["csrf","lang","action","version","model","provider","apiKey","site","audience","employees","retentionDays","index"]);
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

// Metadata only. Never forward the company's key to a URL supplied by the browser.
async function available(provider: string, model: string, apiKey: string, request: typeof fetch) {
  const google = provider === "gemini";
  if (!/^[\x21-\x7e]{1,2048}$/.test(apiKey) || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(model) ||
      (google && !/^gemini-[a-z0-9._-]+$/i.test(model))) return false;
  const base = google ? "https://generativelanguage.googleapis.com/v1beta/models/" : "https://api.openai.com/v1/models/";
  const response = await request(base + model, {
    headers: google ? { "x-goog-api-key": apiKey } : { Authorization: "Bearer " + apiKey },
    signal: AbortSignal.timeout(10000), redirect: "error", cache: "no-store",
  });
  if (!response.ok) return false;
  const data = await response.json();
  return google ? data.name === "models/" + model && data.supportedGenerationMethods?.includes("generateContent") === true
    : data.id === model && data.object === "model";
}

export function createSetup(options: Options, registry: Pick<Registry,"get"|"save"|"register">,
    request: typeof fetch = fetch, authenticate = enrolAuth): Setup & { admin: ReturnType<typeof enrolAuth>["admin"] } {
  const { origin, appId, secret, defaults, defaultDays } = options;
  if ((defaultDays !== undefined && !/^(none|[1-9]\d{0,4})$/.test(defaultDays)) ||
      (defaults?.gemini !== undefined && !/^gemini-[a-z0-9_.-]{1,121}$/i.test(defaults.gemini)) ||
      (defaults?.openai !== undefined && !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(defaults.openai)))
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
    if ((provider !== "openai" && provider !== "gemini") || (config && provider !== config.provider) ||
        (audience !== "all" && audience !== "selected") || !/^(none|[1-9]\d{0,4})$/.test(retentionDays) ||
        (form.has("index") && (value("index") !== "yes" || config))) return "invalid";
    const model = value("model") || defaults?.[provider] || "";
    const apiKey = value("apiKey") || config?.apiKey || "";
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
    if (!await available(provider, model, apiKey, request).catch(() => false)) return "provider";
    if ((await auth.session(headers))?.csrf !== session.csrf) return "auth";
    return registry.save(tenant, record.version, {
      actor, provider, model, apiKey, ...library, audience, employees, retentionDays,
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
      // List fields explicitly. This object can appear in Next's HTML and RSC payloads.
      return {
        state: "admin", tenant, csrf, version: row?.version ?? 0, organisation: row?.organisation ?? tenant,
        consent: !!row, phase: timeout ? "failed" : row?.phase ?? "draft",
        reason: timeout ? "start" : row?.phase === "failed" ? "provision" : undefined,
        appReady: !!row?.app, workerReady: !!row?.worker, indexRequested: c?.indexRequested,
        sourcesUrl: ready ? "/admin/sources" : undefined,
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
      if (form.get("action") !== "save") return back(lang,"invalid");
      return back(lang, await save(session, form, req.headers).catch(() => "unavailable"));
    },
  };
}
