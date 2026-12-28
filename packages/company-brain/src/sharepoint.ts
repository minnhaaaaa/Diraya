import type { Change, Delta, FileRef, Library, Link, Scope } from "./types.ts";
import { MAX_BYTES } from "./pdf.ts";

const root = "https://graph.microsoft.com/v1.0";
export class ExpiredCursor extends Error {}

type Credentials = {
  // The host must resolve the selected library's service grant and the
  // corresponding delegated user grant separately, never substituting one for the other.
  service: (scope: Scope) => Promise<string>;
  delegated: (scope: Scope, reader: string) => Promise<string>;
};

function checkPathPart(id: unknown): asserts id is string {
  if (typeof id !== "string" || !/^[A-Za-z0-9_!.-]+$/.test(id) || /^\.+$/.test(id)) {
    throw new Error("Invalid Graph ID");
  }
}

function sharepointURL(value: string, host: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.host !== host || url.username || url.password) {
    throw new Error("Unexpected SharePoint origin");
  }
  return url;
}

async function readPDF(response: Response, limit = MAX_BYTES) {
  if (!response.ok || !response.body) throw new Error("PDF unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("PDF exceeds size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function sharePoint(
  scope: Scope,
  host: string,
  auth: Credentials,
  request: typeof fetch = fetch,
): Library {
  checkPathPart(scope.drive);
  if (!/^[a-z0-9-]+\.sharepoint\.com$/.test(host)) throw new Error("Invalid SharePoint host");
  const drive = root + "/drives/" + scope.drive;
  const delta = drive + "/root/delta";
  function cursor(url: string) {
    if (url !== delta && !url.startsWith(delta + "?") && !url.startsWith(delta + "(")) {
      throw new Error("Unexpected delta link");
    }
    if (!new URL(url).href.startsWith(delta)) throw new Error("Invalid delta link");
    return url;
  }
  async function graph(url: string, reader?: string) {
    const token = reader === undefined ? await auth.service(scope) : await auth.delegated(scope, reader);
    if (!token) throw new Error("Graph grant unavailable");
    return request(url, {
      headers: { Authorization: "Bearer " + token },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  }
  async function metadata(file: FileRef, reader?: string): Promise<Link | null> {
    checkPathPart(file.item);
    const res = await graph(drive + "/items/" + file.item + "?$select=id,name,webUrl,eTag,file", reader);
    if (res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw new Error("Graph item lookup failed: " + res.status);
    const rec = await res.json();
    if (
      rec.id !== file.item ||
      !rec.file ||
      rec.eTag !== file.etag ||
      typeof rec.name !== "string" ||
      typeof rec.webUrl !== "string"
    )
      return null;
    const url = sharepointURL(rec.webUrl, host);
    url.hash = "";
    return { title: rec.name, url: url.href };
  }
  return {
    tenant: scope.tenant,
    drive: scope.drive,
    async changes(previous): Promise<Delta> {
      const response = await graph(cursor(previous ?? delta));
      if (response.status === 410) throw new ExpiredCursor();
      if (!response.ok) throw new Error("Graph delta failed: " + response.status);
      const data = await response.json();
      if (!Array.isArray(data.value)) throw new Error("Invalid Graph delta");
      const next = data["@odata.nextLink"];
      const changes: Change[] = [];
      for (const row of data.value) {
        checkPathPart(row.id);
        if (row.deleted || row.folder || row.remoteItem || row.file?.mimeType !== "application/pdf") {
          changes.push({ item: row.id, deleted: true });
        } else {
          if (typeof row.eTag !== "string" || !row.eTag) throw new Error("Missing revision");
          changes.push({ item: row.id, etag: row.eTag });
        }
      }
      return { changes, cursor: cursor(next ?? data["@odata.deltaLink"]), more: Boolean(next) };
    },
    async isCurrent(file) {
      return Boolean(await metadata(file));
    },
    async download(file, mail) {
      if (mail && (!mail.reader || !Number.isSafeInteger(mail.limit) || mail.limit < 1)) return null;
      if (!(await metadata(file, mail?.reader))) return null;
      const response = await graph(drive + "/items/" + file.item + "/content", mail?.reader);
      const location = response.headers.get("location");
      // Graph returns a short-lived preauthorised URL. Never forward a bearer token.
      const pdf = await readPDF(
        response.status === 302 && location
          ? await request(sharepointURL(location, host), {
              redirect: "error",
              cache: "no-store",
              signal: AbortSignal.timeout(60_000),
            })
          : response,
        mail?.limit,
      );
      return (await metadata(file, mail?.reader)) ? pdf : null;
    },
    async inspect(file, reader) {
      if (!reader) return null;
      return metadata(file, reader);
    },
  };
}
