import type { SourceVault } from "./runtime.ts";

type Library = { drive: string; host: string };

// Teams can replace a PDF fragment with its own query string. Keep the
// destination in a tenant-sealed path until the browser follows the redirect.
// Never carry a file grant, fetch a document or authenticate as the reader.
export function pdfPages(origin: string, tenant: string, library: Library, vault: SourceVault) {
  const binding = JSON.stringify(["diraya/pdf/v1", origin, library.drive, library.host]);
  const site = "https://" + library.host;
  function direct(url: URL) {
    return url.protocol === "https:" && url.origin === site && !url.username && !url.password &&
      /\.pdf$/i.test(url.pathname) &&
      /^#page=[1-9]\d*$/.test(url.hash) && Number.isSafeInteger(Number(url.hash.slice(6)));
  }
  return {
    link(url: URL) {
      if (!/\.pdf$/i.test(url.pathname) || !url.hash.startsWith("#page=")) return url.href;
      if (!direct(url)) return null;
      // Graph's direct PDF path is sufficient. Drop viewer flags and any
      // query credentials so SharePoint checks the current browser session.
      const envelope = vault.seal(binding, JSON.stringify([url.pathname, url.hash, Date.now()]));
      return origin + "/api/pdf/" + tenant + "/" + Buffer.from(envelope, "base64").toString("base64url");
    },
    resolve(ticket: string, retentionDays: number | null) {
      try {
        if (!/^[\w-]{1,8192}$/.test(ticket)) return;
        const data = Buffer.from(ticket, "base64url");
        if (data.toString("base64url") !== ticket) return;
        const [path, hash, issued] = JSON.parse(vault.open(binding, data.toString("base64")));
        if (!Number.isSafeInteger(issued) ||
            (retentionDays !== null && !(Date.now() < issued + retentionDays * 86_400_000))) return;
        const url = new URL(site);
        url.pathname = path;
        url.hash = hash;
        if (direct(url)) return url.href;
      } catch { /* Invalid, replaced or expired installation. */ }
    },
  };
}

// Resolve only through the active installation, ignoring all incoming query
// parameters, including tracking added by Teams.
export async function pdfRedirect(request: Request, resolve: (tenant: string, ticket: string) => Promise<string | undefined>) {
  const match = /^\/api\/pdf\/([^/]+)\/([^/]+)$/.exec(new URL(request.url).pathname);
  const location = match && await resolve(match[1]!, match[2]!);
  return location ? new Response(null, { status: 302, headers: { Location: location } })
    : new Response(null, { status: 404 });
}
