import { checksum } from "./word.ts";

export type DocumentDestination = Readonly<{
  drive: string;
  folder: string;
  name: string;
  replace?: Readonly<{ id: string; version: string }>;
}>;
export type DocumentTarget = DocumentDestination &
  Readonly<{ tenant: string; actor: string; operation: string }>;
export type DocumentReceipt = { id: string; version: string; url: string; digest: string };
export type DocumentConnector = {
  write: (
    target: DocumentTarget,
    bytes: Uint8Array,
    expiresAt: Date,
    check: () => Promise<void>,
  ) => Promise<void>;
  read: (target: DocumentTarget) => Promise<DocumentReceipt | null>;
};
type Delegate = (
  target: DocumentTarget,
  phase: "write" | "verify",
) => Promise<{ tenant: string; actor: string; drive: string; token: string } | null>;
const root = "https://graph.microsoft.com/v1.0/drives/";
const failure = "SharePoint document unavailable";
function requireFile(ok: unknown): asserts ok {
  if (!ok) throw new Error(failure);
}
function segment(value: string) {
  requireFile(typeof value === "string" && /^[\w!.-]+$/.test(value) && !/^\.+$/.test(value));
  return encodeURIComponent(value);
}
export function validateDestination(target: DocumentDestination) {
  segment(target.drive);
  segment(target.folder);
  requireFile(
    typeof target.name === "string" &&
      target.name.trim() === target.name &&
      target.name.length <= 200 &&
      /^[^."*:<>?\/\\|#%][^"*:<>?\/\\|#%]*\.docx$/iu.test(target.name) &&
      !/[\x00-\x1f\p{Bidi_Control}\x7f]/u.test(target.name),
  );
  if (target.replace) {
    segment(target.replace.id);
    requireFile(
      typeof target.replace.version === "string" &&
        target.replace.version.trim() &&
        target.replace.version.trim() !== "*" &&
        !/[\r\n]/.test(target.replace.version),
    );
  }
}
export function sharePointDocuments(
  host: string,
  delegated: Delegate,
  request: typeof fetch = fetch,
): DocumentConnector {
  requireFile(/^[a-z0-9-]+\.sharepoint\.com$/.test(host));
  function trusted(value: string, transfer = false) {
    const url = new URL(value);
    requireFile(
      url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.port &&
        (url.hostname === host || (transfer && /^[a-z0-9.-]+\.up\.1drv\.com$/.test(url.hostname))),
    );
    return url;
  }
  const options = () =>
    ({
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(30_000),
    }) as const;
  async function access(target: DocumentTarget, phase: "write" | "verify") {
    const grant = await delegated(structuredClone(target), phase);
    requireFile(
      grant &&
        grant.tenant === target.tenant &&
        grant.actor === target.actor &&
        grant.drive === target.drive &&
        grant.token &&
        !/[\r\n]/.test(grant.token),
    );
    return grant;
  }
  async function graph(
    target: DocumentTarget,
    path: string,
    write?: { expiresAt: Date; check: () => Promise<void> },
  ) {
    const grant = await access(target, write ? "write" : "verify");
    if (write) {
      await write.check();
      requireFile(Date.now() < write.expiresAt.getTime());
    }
    return request(root + segment(target.drive) + "/items/" + path, {
      ...options(),
      ...(path.endsWith("/content") ? { redirect: "manual" as const } : {}),
      method: write ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + grant.token,
        ...(write
          ? {
              "Content-Type": "application/json",
              ...(target.replace ? { "If-Match": target.replace.version } : {}),
            }
          : {}),
      },
      ...(write
        ? {
            body: JSON.stringify({
              item: {
                name: target.name,
                "@microsoft.graph.conflictBehavior": target.replace ? "replace" : "fail",
              },
            }),
          }
        : {}),
    });
  }
  function path(target: DocumentTarget) {
    return target.replace
      ? segment(target.replace.id)
      : segment(target.folder) + ":/" + encodeURIComponent(target.name);
  }
  async function metadata(target: DocumentTarget) {
    validateDestination(target);
    const response = await graph(
      target,
      path(target) + "?$select=id,eTag,name,parentReference,webUrl,size,file",
    );
    if (response.status === 404) return null;
    requireFile(response.status === 200);
    const info = await response.json();
    requireFile(
      info?.file &&
        info.name === target.name &&
        info.parentReference?.id === target.folder &&
        info.parentReference.driveId === target.drive &&
        typeof info.eTag === "string" &&
        info.eTag &&
        (!target.replace || target.replace.id === info.id),
    );
    segment(info.id);
    return {
      id: info.id as string,
      version: info.eTag as string,
      url: trusted(info.webUrl).href,
      size: info.size,
    };
  }
  async function baseline(target: DocumentTarget) {
    const item = await metadata(target);
    requireFile(target.replace ? item?.version === target.replace.version : !item);
  }
  return {
    async write(target, bytes, expiresAt, check) {
      requireFile(bytes.length > 0 && bytes.length <= 1024 * 1024);
      await baseline(target);
      const response = await graph(
        target,
        path(target) + (target.replace ? "" : ":") + "/createUploadSession",
        { expiresAt, check },
      );
      requireFile(response.status === 200);
      const session = await response.json();
      const url = trusted(session.uploadUrl, true);
      // Recheck the named item after session creation. Never silently overwrite a replacement.
      await baseline(target);
      await access(target, "write");
      await check();
      requireFile(Date.now() < Math.min(expiresAt.getTime(), Date.parse(session.expirationDateTime)));
      const uploaded = await request(url, {
        ...options(),
        method: "PUT",
        headers: {
          "Content-Length": String(bytes.length),
          "Content-Range": "bytes 0-" + (bytes.length - 1) + "/" + bytes.length,
          "Content-Type": "application/octet-stream",
        },
        body: Uint8Array.from(bytes),
      });
      await uploaded.body?.cancel();
      requireFile(uploaded.status === 201 || uploaded.status === 200);
    },
    async read(target) {
      const item = await metadata(target);
      if (!item) return null;
      requireFile(Number.isSafeInteger(item.size) && item.size > 0 && item.size <= 1024 * 1024);
      let response = await graph(target, segment(item.id) + "/content");
      if (response.status === 302) {
        const location = response.headers.get("location");
        requireFile(location);
        response = await request(trusted(location, true), options());
      }
      requireFile(response.status === 200 && response.body);
      const data = Buffer.alloc(item.size);
      let offset = 0;
      for await (const chunk of response.body) {
        requireFile(offset + chunk.length <= data.length);
        data.set(chunk, offset);
        offset += chunk.length;
      }
      const latest = await metadata(target);
      requireFile(
        offset === item.size &&
          latest?.id === item.id &&
          latest.version === item.version &&
          latest.size === item.size,
      );
      return { id: item.id, version: item.version, url: latest.url, digest: checksum(data) };
    },
  };
}
