import { createHash } from "node:crypto";
import type { Passage } from "./collaboration.ts";
import type { Request } from "./types.ts";
import { MAX_BYTES, extractPages } from "./pdf.ts";
import { readableText } from "./ranking.ts";
import { githubReader } from "./github.ts";
import { mailCandidates, mailWindow, type RecentRanker, type Envelope, type MailFolder } from "./mail-search.ts";

export type ExternalSource = "gmail" | "slack" | "github";
export const isExternal = (source: string): source is ExternalSource =>
  source === "gmail" || source === "slack" || source === "github";
export type EmployeeGrant = {
  tenant: string;
  actor: string;
  revision: string;
  resources: readonly string[];
  token: string;
};
export type ConnectedGrant = EmployeeGrant & {
  // Stable, broker-verified Google subject, Slack or GitHub user ID. A Slack grant
  // covers one workspace, with resources in workspace:channel form.
  subject: string;
  workspace?: string;
  privateChannels?: boolean;
};
export type ConnectedMessages = {
  // Compare a saved grant without credentials. Fetches still require delegated().
  permission?: (tenant: string, request: Request) => Promise<Omit<ConnectedGrant, "token"> | null>;
  delegated: (tenant: string, request: Request) => Promise<ConnectedGrant | null>;
  request?: typeof fetch;
  // The host separately verifies the employee, file grant and permitted use.
  authorizeFile?: (
    tenant: string,
    request: Request,
    file: Readonly<{ source: ExternalSource; resource: string; message: string; file: string }>,
  ) => Promise<boolean>;
};
export type Reference = { chat: string; id: string; file?: string; page?: number };
export type ExternalHit = { ref: Reference; page: Passage };
type Context = {
  source: ExternalSource;
  tenant: string;
  request: Request;
  config: ConnectedMessages;
  access: () => Promise<ConnectedGrant & { selectionRevision: string }>;
};
function need(ok: unknown): asserts ok {
  if (!ok) throw new Error("Connected messages unavailable");
}
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const slack = "https://slack.com/api/";
const github = "https://api.github.com/";
// https://docs.github.com/en/rest/about-the-rest-api/api-versions
const githubHeaders = {
  Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10", "User-Agent": "Diraya",
};
const maxJson = 8 * 1024 * 1024;
async function bounded(response: Response, limit: number) {
  need(response.status === 200 && response.body && !(Number(response.headers.get("content-length")) > limit));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    need(size <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
function bytes(data: unknown, limit: number) {
  need(
    typeof data === "string" &&
      data.length <= Math.ceil(limit / 3) * 4 &&
      /^[A-Za-z0-9_-]+={0,2}$/.test(data),
  );
  const value = Buffer.from(data, "base64url");
  need(value.length <= limit && value.toString("base64url") === data.replace(/=+$/u, ""));
  return value;
}
type Part = {
  mimeType: string;
  filename?: string;
  partId?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: Part[];
};
function header(part: Part, name: string) {
  return part.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
}
function parts(part: Part, depth = 0): Part[] {
  need(depth < 12);
  if (part.mimeType.startsWith("multipart/")) return (part.parts ?? []).flatMap((p) => parts(p, depth + 1));
  return [part];
}
function mailText(leaves: Part[]) {
  const body = leaves.filter(
    (p) => !p.filename && !/^attachment/i.test(header(p, "content-disposition")) && p.body?.data,
  );
  const part = body.find((p) => p.mimeType === "text/plain") ?? body.find((p) => p.mimeType === "text/html");
  if (!part) return "";
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes(part.body?.data, maxJson));
  return part.mimeType === "text/html"
    ? text
        .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/\s+/g, " ")
    : text;
}
function fileLink(text: unknown, host: string) {
  need(typeof text === "string");
  const url = new URL(text);
  need(url.protocol === "https:" && !url.username && !url.password && !url.port && url.hostname === host);
  return url;
}

// Keep provider order and a small bound on concurrent network and PDF
// memory use. A failed batch cannot start more reads or yield partial evidence.
export async function readMessages<T, R>(items: readonly T[], read: (item: T) => Promise<R>, width: 1 | 3 = 3) {
  const replies: R[] = [];
  for (let i = 0; i < items.length; i += width) {
    const batch = await Promise.allSettled(items.slice(i, i + width).map(read));
    for (const item of batch) {
      if (item.status === "rejected") throw item.reason;
      replies.push(item.value);
    }
  }
  return replies;
}

export function connectedMessages(ctx: Context) {
  const { source, tenant, request, config, access } = ctx;
  type RequestBody = (user: ConnectedGrant) => object;
  async function send(url: string, build?: RequestBody, allowed?: (user: ConnectedGrant) => void) {
    // Build the Slack request and attach its credential from the same fresh
    // grant. No asynchronous work can intervene between those two decisions.
    const user = await access();
    allowed?.(user);
    const body = build?.(user);
    return (config.request ?? fetch)(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: "Bearer " + user.token,
        ...(source === "github" ? githubHeaders : {}),
        ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function fetchBytes(url: string, build?: RequestBody, limit = maxJson) {
    return bounded(await send(url, build), limit);
  }
  async function json(url: string, body?: RequestBody, limit?: number) {
    const value = JSON.parse((await fetchBytes(url, body, limit)).toString("utf8"));
    if (source === "slack") need(value?.ok === true);
    return value;
  }
  async function fileAllowed(ref: Reference) {
    if (!config.authorizeFile || !ref.file) return false;
    const account = await access();
    return (
      (await config.authorizeFile(
        tenant,
        request,
        Object.freeze({ source, resource: source === "gmail" ? account.subject : ref.chat, message: ref.id, file: ref.file }),
      )) === true
    );
  }
  function passage(
    ref: Reference,
    title: string,
    url: string,
    version: string,
    text: string,
    partial: boolean,
  ): ExternalHit[] {
    const value = readableText(text).trim();
    if (!value) return [];
    const quote = value.slice(0, 2400);
    return [
      {
        ref,
        page: {
          source,
          ...(ref.file ? { attachment: true } : {}),
          title: readableText(title),
          url,
          version,
          quote,
          page: ref.page ?? 1,
          partial: partial || value.length > quote.length,
        },
      },
    ];
  }
  async function pdf(
    ref: Reference,
    title: string,
    url: string,
    version: string,
    data: Uint8Array,
    query?: string,
  ) {
    need(data.length <= MAX_BYTES && (await fileAllowed(ref)));
    const pages = await extractPages(data);
    const digest = hash(data);
    const terms = query?.toLowerCase().split(/\s+/u) ?? [];
    return pages
      .map((text, i) => ({
        text,
        page: i + 1,
        score: terms.filter((t) => text.toLowerCase().includes(t)).length,
      }))
      .filter((p) => ref.page === undefined || ref.page === p.page)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .flatMap((p) =>
        passage({ ...ref, page: p.page }, title, url, version + "." + digest, p.text, pages.length > 1),
      );
  }
  function inScope(record: { labelIds: string[] }, folder: string) {
    need(Array.isArray(record?.labelIds) && (!folder || folder === "sent" || folder === "inbox"));
    return !record.labelIds.some(label => ["DRAFT", "TRASH", "SPAM"].includes(label)) &&
      (!folder || record.labelIds.includes(folder.toUpperCase()));
  }

  // Gmail lists IDs only. One bounded metadata batch avoids opening dozens
  // of entire bodies or treating the first few IDs as the best matches.
  async function googleCandidates(ids: string[], folder: string, question: string, query: string, recent?: RecentRanker) {
    if (ids.length <= 6) return ids;
    const boundary = "diraya_" + crypto.randomUUID();
    const participant = folder === "sent" ? "To" : "From";
    const fields = "format=metadata&metadataHeaders=Subject&metadataHeaders=" + participant;
    const body = ids.map(id => [
      "--" + boundary,
      "Content-Type: application/http",
      "",
      "GET /gmail/v1/users/me/messages/" + id + "?" + fields + " HTTP/1.1",
      "", "",
    ].join("\r\n")).join("") + "--" + boundary + "--\r\n";
    const user = await access();
    const res = await (config.request ?? fetch)("https://gmail.googleapis.com/batch/gmail/v1", {
      method: "POST", redirect: "error", cache: "no-store", credentials: "omit",
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: "Bearer " + user.token, "Content-Type": "multipart/mixed; boundary=" + boundary },
      body,
    });
    const type = res.headers.get("content-type") ?? "";
    const marker = /^multipart\/mixed\s*;\s*boundary="?([\w.-]{1,128})"?(?:;|$)/i.exec(type)?.[1];
    need(marker);
    const parts = (await bounded(res, maxJson)).toString("utf8").split("--" + marker);
    need(parts.length === ids.length + 2 && parts.at(-1)!.trim() === "--");
    const rows: Envelope[] = [];
    for (const [index, id] of ids.entries()) {
      const message = parts[index + 1]!.split(/\r?\n\r?\n/);
      need(/^HTTP\/1\.[01] 200(?:\s|$)/u.test(message[1] ?? ""));
      const row = JSON.parse(message.slice(2).join("\n\n"));
      // A partial, denied or reordered batch cannot yield a successful result.
      need(row?.id === id);
      if (!inScope(row, folder)) continue;
      rows.push({ id, subject: header(row.payload, "subject"), participants: header(row.payload, participant.toLowerCase()),
        preview: row.snippet });
    }
    return recent ? recent(rows) : mailCandidates(rows, question, query);
  }

  async function google(ref: Reference, query?: string) {
    need(/^[\w-]+$/.test(ref.id));
    const path = gmail + "/" + ref.id;
    const record = await json(path + "?format=full");
    need(
      record?.id === ref.id &&
        typeof record.historyId === "string" &&
        record.historyId &&
        Array.isArray(record.labelIds),
    );
    if (!inScope(record, ref.chat)) return [];
    const root: Part = record.payload;
    const leaves = parts(root);
    const url = "https://mail.google.com/mail/#all/" + ref.id;
    const title = header(root, "subject") || "Gmail";
    const text = mailText(leaves);
    const date = header(root, "date");
    const envelope = !ref.chat ? date : ref.chat === "sent"
      ? [date, "Sent to", header(root, "to")].join(" ")
      : [date, "Inbox from", header(root, "from")].join(" ");
    const result: ExternalHit[] =
      !ref.file && text
        ? passage(
            { id: ref.id, chat: ref.chat },
            title,
            url,
            record.historyId,
            [envelope, title, text].join("\n"),
            leaves.length > 1 || root.mimeType !== "text/plain",
          )
        : [];
    if (config.authorizeFile && (ref.file || query !== undefined)) {
      for (const part of leaves) {
        if (
          part.mimeType !== "application/pdf" ||
          !part.filename ||
          !part.body ||
          !Number.isSafeInteger(part.body.size) ||
          part.body.size! > MAX_BYTES
        )
          continue;
        const file = part.partId || "root";
        if (ref.file && ref.file !== file) continue;
        const fileRef = { ...ref, file };
        if (!(await fileAllowed(fileRef))) continue;
        try {
          const body = part.body.attachmentId
            ? await json(
                path + "/attachments/" + encodeURIComponent(part.body.attachmentId),
                undefined,
                Math.ceil(MAX_BYTES / 3) * 4 + 8192,
              )
            : part.body;
          const data = bytes(body.data, MAX_BYTES);
          need(data.length === part.body.size);
          result.push(...(await pdf(fileRef, part.filename, url, record.historyId, data, query)));
        } catch {
          if (ref.file) throw new Error("Gmail file unavailable");
        }
        if (result.length >= 6) break;
      }
    }
    return result;
  }
  async function slackFile(ref: Reference, query?: string) {
    need(ref.file && /^F[A-Z0-9]+$/.test(ref.file));
    if (!(await fileAllowed(ref))) return [];
    const [team, channel] = ref.chat.split(":");
    const { file } = await json(slack + "files.info?file=" + ref.file);
    need(
      channel &&
        file?.id === ref.file &&
        file.mimetype === "application/pdf" &&
        !file.is_external &&
        file.size > 0 &&
        file.size <= MAX_BYTES,
    );
    const account = await access();
    need(account.workspace === team && account.resources.includes(ref.chat));
    const shared =
      file.shares?.public?.[channel] ?? (account.privateChannels === true && file.shares?.private?.[channel]);
    need(
      Array.isArray(shared) &&
        shared.some((s) => s.ts === ref.id || (ref.id === ref.file && /^\d+\.\d+$/.test(s.ts))),
    );
    const url = fileLink(file.url_private_download ?? file.url_private, "files.slack.com");
    need(url.pathname.startsWith("/files-pri/" + team + "-" + ref.file + "/"));
    const link = new URL(file.permalink);
    need(
      link.protocol === "https:" &&
        !link.username &&
        !link.password &&
        !link.port &&
        /^[\w-]+\.slack\.com$/.test(link.hostname) &&
        link.pathname.split("/").includes(ref.file),
    );
    need(await fileAllowed(ref));
    const data = await fetchBytes(url.href, undefined, MAX_BYTES);
    need(data.length === file.size && typeof file.name === "string");
    return pdf(ref, file.name, link.origin + link.pathname, ref.id, data, query);
  }
  async function slackSearch(resource: string, query?: string, exact?: Reference) {
    const [team, channel] = resource.split(":");
    function checkChannel(user: ConnectedGrant) {
      need(/^T[A-Z0-9]+:[CG][A-Z0-9]+$/.test(resource) &&
        user.workspace === team && user.resources.includes(resource));
    }
    if (exact?.file) {
      checkChannel(await access());
      return slackFile(exact);
    }
    if (exact) need(/^\d{10,12}\.\d{6}$/.test(exact.id));
    const time = Number(exact?.id);
    const files = config.authorizeFile && !exact;
    const result = await json(slack + "assistant.search.context", user => {
      checkChannel(user);
      return {
        query: (query ? '"' + query + '" ' : "") + "in:<#" + channel + ">",
        channel_types: user.privateChannels === true ? ["public_channel", "private_channel"] : ["public_channel"],
        content_types: files ? ["messages", "files"] : ["messages"],
        ...(exact ? { after: Math.floor(time) - 1, before: Math.floor(time) + 2 } : {}),
      };
    });
    const hits: ExternalHit[] = [];
    for (const hit of result.results?.messages ?? []) {
      if (
        hit.team_id !== team ||
        hit.channel_id !== channel ||
        typeof hit.content !== "string" ||
        !/^\d{10,12}\.\d{6}$/.test(hit.message_ts)
      )
        continue;
      if (exact && hit.message_ts !== exact.id) continue;
      const ref = { chat: resource, id: hit.message_ts };
      if (!exact?.file) {
        const link = new URL(hit.permalink);
        need(
          link.protocol === "https:" &&
            !link.username &&
            !link.password &&
            !link.port &&
            /^[\w-]+\.slack\.com$/.test(link.hostname) &&
            link.pathname === "/archives/" + channel + "/p" + ref.id.replace(".", ""),
        );
        hits.push(
          ...passage(
            ref,
            "Slack",
            link.origin + link.pathname,
            ref.id + "." + hash(hit.content),
            hit.content,
            true,
          ),
        );
      }
      if (files)
        for (const f of (hit.files ?? []).slice(0, 3)) {
          const file = typeof f === "string" ? f : f.id;
          try {
            hits.push(...(await slackFile({ ...ref, file }, query)));
          } catch {
            /* Unavailable files cannot authorise a passage. */
          }
        }
      if (hits.length >= 6) break;
    }
    if (files && hits.length < 6)
      for (const item of (result.results?.files ?? []).slice(0, 3)) {
        const file = item.file_id ?? item.id;
        if (
          (item.team_id && item.team_id !== team) ||
          (item.channel_id && item.channel_id !== channel) ||
          hits.some((h) => h.ref.file === file)
        )
          continue;
        try {
          hits.push(...(await slackFile({ chat: resource, id: file, file }, query)));
        } catch {
          /* A listed file may not be readable. */
        }
      }
    return hits;
  }
  const repositories = githubReader({
    passage,
    resources: async () => (await access()).resources,
    async get(repository, path, optional) {
      const url = github + (path.startsWith("search:") ? "search/" + path.slice(7) : "repos/" + repository + path);
      const res = await send(url, undefined, user => need(user.resources.includes(repository)));
      // GitHub hides a repository the employee cannot open. A rate limit or
      // a rejected token is a failure, never an empty result.
      if (optional && (res.status === 404 || (res.status === 403 &&
          res.headers.get("x-ratelimit-remaining") !== "0" && !res.headers.has("retry-after")))) {
        await res.body?.cancel();
        return undefined;
      }
      return JSON.parse((await bounded(res, maxJson)).toString("utf8"));
    },
  });
  async function search(query: string, includeAttachments = true, folder?: MailFolder, question = "", recent?: RecentRanker, before?: string) {
    const hits: ExternalHit[] = [];
    if (source === "gmail") {
      need(query || folder || (recent && !includeAttachments));
      const params = new URLSearchParams({ maxResults: String(mailWindow), includeSpamTrash: "false" });
      if (recent && before) params.set("q", "before:" + Date.parse(before) / 1000);
      if (query) params.set("q", '"' + query + '"');
      if (folder) {
        need(folder === "sent" || folder === "inbox");
        params.set("labelIds", folder.toUpperCase());
      }
      const list = await json(gmail + "?" + params);
      const matches = list?.messages ?? [];
      need(Array.isArray(matches) && matches.length <= mailWindow);
      const ids = new Set<string>();
      for (const row of matches) {
        need(typeof row?.id === "string" && /^[\w-]+$/u.test(row.id));
        ids.add(row.id);
      }
      const messages = await googleCandidates([...ids], folder ?? "", question, query, recent);
      // Attachment processing can already fill the evidence budget with one
      // message. Keep that path serial and stop as soon as the budget is met.
      if (config.authorizeFile && includeAttachments) {
        for (const id of messages) {
          hits.push(...(await google({ chat: folder ?? "", id }, query)));
          if (hits.length >= 6) break;
        }
      } else {
        const pages = await readMessages(messages, id => google({ chat: folder ?? "", id }));
        hits.push(...pages.flat());
      }
    } else if (source === "github") {
      hits.push(...(await repositories.search(query, question)));
    } else
      for (const resource of (await access()).resources) {
        hits.push(...(await slackSearch(resource, query)));
        if (hits.length >= 6) break;
      }
    return { hits: hits.slice(0, 6), revision: (await access()).selectionRevision };
  }
  async function reopen(ref: Reference) {
    const hits = source === "gmail" ? await google(ref) : source === "github" ? await repositories.open(ref) : await slackSearch(ref.chat, undefined, ref);
    const hit = hits.find(item =>
      item.ref.id === ref.id && item.ref.file === ref.file && item.ref.page === ref.page);
    return { hit, revision: (await access()).selectionRevision };
  }
  return { search, reopen };
}
