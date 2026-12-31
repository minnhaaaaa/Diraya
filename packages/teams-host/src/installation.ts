import { member } from "./enrol-graph.ts";

const graph = "https://graph.microsoft.com/v1.0";
const users = graph + "/users";
const catalog = graph + "/appCatalogs/teamsApps";
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const lower = (value: unknown) => typeof value === "string" ? value.toLowerCase() : "";

type Reason = "consent" | "catalog" | "policy" | "retry";
// attempted means the write may have taken effect. A retry must then be read-only.
export class InstallationError extends Error {
  readonly reason: Reason;
  readonly attempted: boolean;
  readonly retryAfter?: number;
  constructor(reason: Reason, attempted = false, retryAfter?: number) {
    super("Teams installation " + reason);
    this.reason = reason;
    this.attempted = attempted;
    this.retryAfter = retryAfter;
  }
}

function failure(response: Response, attempted = false) {
  const status = response.status;
  const delay = response.headers.get("Retry-After");
  const seconds = delay && /^\d+$/.test(delay) ? Number(delay) : undefined;
  const reason = status === 401 || status === 403 ? "consent"
    : status === 429 || status === 408 || status >= 500 ? "retry" : "policy";
  return new InstallationError(reason, attempted, seconds && Number.isSafeInteger(seconds) ? seconds : undefined);
}

function continuation(url: unknown): string {
  // Replay the Graph continuation verbatim, but only for this exact collection.
  if (typeof url !== "string" || url.length > 16384 || !url.startsWith(users + "?") ||
      url.includes("#") || !new URL(url).searchParams.get("$skiptoken")) throw new InstallationError("retry");
  return url;
}

// One instance per verified directory. Only the tenant-specific token factory
// and the configured package IDs select the application that can be installed.
export function teamsInstallation(manifest: string, service: () => Promise<string>, appId: string, request: typeof fetch = fetch) {
  if (!guid.test(lower(manifest)) || !guid.test(lower(appId))) throw new InstallationError("catalog");
  manifest = manifest.toLowerCase();
  appId = appId.toLowerCase();

  async function token() {
    try {
      const value = await service();
      if (typeof value === "string" && /^[\x21-\x7e]+$/.test(value)) return value;
    } catch { /* Do not expose OAuth error details. */ }
    throw new InstallationError("consent");
  }

  async function read(url: string, access: string, attempted = false) {
    try {
      const response = await request(url, { headers: { Authorization: "Bearer " + access },
        signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error" });
      if (response.status !== 200) throw failure(response, attempted);
      const data = await response.json();
      if (!Array.isArray(data?.value)) throw new InstallationError("retry", attempted);
      return { rows: data.value, next: data["@odata.nextLink"] };
    } catch (error) {
      if (error instanceof InstallationError) throw error;
      throw new InstallationError("retry", attempted);
    }
  }

  async function members(next?: string): Promise<{ ids: string[]; next?: string }> {
    const url = next === undefined ? users + "?$select=id,accountEnabled,userType&$top=100" : continuation(next);
    const page = await read(url, await token());
    if (page.rows.length > 100 || page.next === url) throw new InstallationError("retry");
    const ids = new Set<string>();
    for (const user of page.rows) {
      if (user?.userType !== "Member" || user.accountEnabled !== true) continue;
      if (!guid.test(lower(user.id))) throw new InstallationError("retry");
      ids.add(lower(user.id));
    }
    return { ids: [...ids], next: page.next == null ? undefined : continuation(page.next) };
  }

  async function catalogId(access: string) {
    // Organisation packages use externalId, Teams Store packages use id.
    const filter = "externalId eq '" + manifest + "' or id eq '" + manifest + "'";
    const { rows, next } = await read(catalog + "?$filter=" + encodeURIComponent(filter)
      + "&$expand=appDefinitions($expand=bot)", access);
    const app = rows[0];
    const id = lower(app?.id);
    const published = Array.isArray(app?.appDefinitions)
      ? app.appDefinitions.filter((d: { publishingState?: string }) => lower(d?.publishingState) === "published") : [];
    const definition = published[0];
    const source = lower(app?.distributionMethod);
    const matches = source === "organization" ? lower(app.externalId) === manifest
      : source === "store" && id === manifest && !app.externalId;
    if (next != null || rows.length !== 1 || !guid.test(id) || !matches || published.length !== 1 ||
        lower(definition?.bot?.id) !== appId ||
        [definition.azureADAppId, definition.authorization?.clientAppId].some(v => v != null && lower(v) !== appId))
      throw new InstallationError("catalog");
    return id;
  }

  async function eligible(access: string, actor: string) {
    let status = 0;
    try {
      await member(access, actor, async (url, options) => {
        const response = await request(url, options);
        status = response.status;
        if (status !== 200 && status !== 404) throw failure(response);
        return response;
      });
      return true;
    } catch (error) {
      if (error instanceof InstallationError) throw error;
      if (status === 404 || (status === 200 && !(error instanceof SyntaxError || error instanceof TypeError))) return false;
      throw new InstallationError("retry");
    }
  }

  async function install(actor: string, beforePost: () => Promise<boolean>): Promise<"verified" | "pending" | "ineligible"> {
    if (!guid.test(lower(actor))) return "ineligible";
    const access = await token();
    if (!await eligible(access, actor)) return "ineligible";
    const id = await catalogId(access);
    const path = users + "/" + actor.toLowerCase() + "/teamwork/installedApps";
    const query = path + "?$expand=teamsApp&$filter=" + encodeURIComponent("teamsApp/id eq '" + id + "'");
    async function installed(attempted: boolean) {
      const { rows, next } = await read(query, access, attempted);
      const item = rows[0];
      // Only a complete, empty filtered result permits a write. Installation
      // IDs are opaque and distinct from the catalog ID on the expanded app.
      if (next != null || rows.length > 1 || (rows.length &&
          (typeof item?.id !== "string" || !item.id.trim() || lower(item.teamsApp?.id) !== id)))
        throw new InstallationError("retry", attempted);
      return rows.length === 1;
    }
    if (await installed(false)) return "verified";
    if (!await beforePost()) return "pending";
    let response: Response | undefined;
    try {
      response = await request(path, {
        method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
        body: JSON.stringify({ "teamsApp@odata.bind": catalog + "/" + id }),
      });
    } catch { /* Reconcile an uncertain write at the destination. */ }
    if (response && response.status >= 400 && response.status < 500 &&
        response.status !== 408 && response.status !== 409) throw failure(response);
    if (response && response.status >= 500 && response.headers.has("Retry-After")) throw failure(response, true);
    // A 201, concurrent installation, network timeout or upstream failure can
    // all leave a real installation. Never infer success or resend the POST.
    return await installed(true) ? "verified" : "pending";
  }
  return { members, install, catalogId };
}
