import { library } from "./admin.ts";

const graph = "https://graph.microsoft.com/v1.0";
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const upn = /^[a-z0-9._!#^'~+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

async function read(path: string, token: string, request: typeof fetch) {
  const response = await request(graph + path, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Microsoft 365 verification failed");
  return response.json();
}

// Always query the signed-in organisation's directory by exact ID or UPN.
// Email aliases and display names do not establish the employee's identity.
export async function member(token: string, idOrUpn: string, request: typeof fetch = fetch):
  Promise<{ id: string; upn: string }> {
  const key = idOrUpn.trim().toLowerCase();
  if (!guid.test(key) && !upn.test(key)) throw new Error("Expected an employee ID or UPN");
  const user = await read("/users/" + encodeURIComponent(key) + "?$select=id,userPrincipalName,userType,accountEnabled", token, request);
  if (user?.userType !== "Member" || user.accountEnabled !== true || typeof user.id !== "string" || !guid.test(user.id)
    || typeof user.userPrincipalName !== "string" || !upn.test(user.userPrincipalName)
    || key !== (guid.test(key) ? user.id : user.userPrincipalName).toLowerCase())
    throw new Error("Expected a matching active organisation member");
  return { id: user.id.toLowerCase(), upn: user.userPrincipalName.toLowerCase() };
}

function parseSite(value: string) {
  // Validate the submitted URL before URL parsing can collapse a path such as
  // /sites/Finance/../.. to the tenant root. Only the site itself is allowed.
  const match = /^https:\/\/([a-z0-9-]+\.sharepoint\.com)(?:\/(sites|teams)\/([^/?#]+))?\/?$/i.exec(value);
  if (!match) throw new Error("Expected a SharePoint site URL");
  const host = match[1]!.toLowerCase();
  const name = decodeURIComponent(match[3] ?? "");
  if (name !== name.trim() || /^\.+$/.test(name) || /[\x00-\x1f\x7f/\\:?#%\p{Bidi_Control}]/u.test(name))
    throw new Error("Invalid SharePoint site name");
  const path = name ? "/" + match[2]!.toLowerCase() + "/" + encodeURIComponent(name) : "";
  return { host, path, site: "https://" + host + path };
}

// Followed sites can be incomplete or stale. Treat them only as suggestions.
// siteLibrary verifies the selected URL, whether suggested or entered by hand.
export async function suggestedSites(access: string, request: typeof fetch = fetch):
  Promise<{ site: string; label: string }[]> {
  const [root, followed] = await Promise.all([
    read("/sites/root?$select=webUrl,displayName", access, request).catch(() => null),
    read("/me/followedSites?$select=webUrl,displayName&$top=10", access, request).catch(() => null),
  ]);
  if (!root) return [];
  const sites = new Map<string, { site: string; label: string }>();
  const others = Array.isArray(followed?.value) ? followed.value.slice(0, 10) : [];
  for (const entry of [root, ...others]) {
    try {
      const { site, host, path } = parseSite(entry.webUrl);
      if (entry === root && path) return [];
      if (!sites.has("https://" + host) && entry !== root) continue;
      const key = site.toLowerCase();
      if (sites.has(key)) continue;
      const name = typeof entry.displayName === "string" ? entry.displayName.trim() : "";
      const label = name && name.length <= 160 && !/[\x00-\x1f\x7f\p{Bidi_Control}]/u.test(name) ? name : site;
      sites.set(key, { site, label });
      if (sites.size >= 10) break;
    } catch {
      if (entry === root) return [];
    }
  }
  return [...sites.values()];
}

export async function siteLibrary(site: string, access: string, service: string, request: typeof fetch = fetch):
  Promise<{ drive: string; host: string; site: string }> {
  const target = parseSite(site.trim());
  const { host, path } = target;
  // Never follow the submitted URL. A delegated administrator might also have
  // access to sites shared from other tenants, so anchor to the app's own root.
  const root = await read("/sites/root?$select=webUrl", service, request);
  if (parseSite(root.webUrl).site !== "https://" + host) throw new Error("SharePoint tenant mismatch");
  const source = await read("/sites/" + (path ? host + ":" + path : "root") + "?$select=id,webUrl", access, request);
  const resolved = parseSite(source.webUrl);
  const parts = typeof source.id === "string" ? source.id.split(",") : [];
  if (resolved.site.toLowerCase() !== target.site.toLowerCase() || parts.length !== 3
    || parts[0].toLowerCase() !== host || !guid.test(parts[1]) || !guid.test(parts[2]))
    throw new Error("SharePoint site mismatch");

  const info = await read("/sites/" + source.id + "/drive?$select=id,webUrl,driveType", access, request);
  const drive = info.id;
  const location = new URL(info.webUrl);
  if (info.driveType !== "documentLibrary" || typeof drive !== "string" || !/^[a-z0-9_!.-]+$/i.test(drive)
    || /^\.+$/.test(drive) || location.username || location.password || location.origin !== "https://" + host
    || !location.pathname.toLowerCase().startsWith(resolved.path.toLowerCase() + "/")
    || !await library(request, { drive, host }, access, service))
    throw new Error("SharePoint library is unavailable");
  return { drive, host, site: resolved.site };
}
