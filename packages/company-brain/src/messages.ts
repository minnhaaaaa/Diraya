import {
  connectedMessages,
  type EmployeeGrant,
  type ExternalSource,
  type ConnectedMessages,
  type ConnectedGrant,
  type ExternalHit,
  type Reference,
} from "./connected.ts";
import { createHash } from "node:crypto";
import { graphFile, maxMailBytes } from "./mail.ts";
import type { Passage } from "./collaboration.ts";
import type { Database, SQL } from "./db.ts";
import { graphCall, segment, safeUrl } from "./microsoft.ts";
import { readableText } from "./ranking.ts";
import { selection } from "./sources.ts";
import type { Request } from "./types.ts";

type MicrosoftSource = "teams" | "outlook";
export type MessageSource = MicrosoftSource | ExternalSource;
export const isMessage = (value: unknown): value is MessageSource =>
  value === "teams" || value === "outlook" || value === "gmail" || value === "slack";
export const isMessageKey = (key: string) => key.startsWith("message:");

export type MicrosoftMessages = {
  // Verify the token's tenant and employee at the broker. Resources are the
  // approved personal mailbox scope or specific Teams chat IDs, never a wildcard.
  delegated: (tenant: string, source: MicrosoftSource, request: Request) => Promise<EmployeeGrant | null>;
  request?: typeof fetch;
};
type Identifier = Reference;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const denied = "Private messages unavailable";
function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f]/u.test(value);
}
function parse(key: string) {
  const [tag, source, revision, stamp, chat, id, hash, file, page] = JSON.parse(
    Buffer.from(key.slice(8), "base64url").toString(),
  );
  if (
    tag !== 1 ||
    !isMessage(source) ||
    !valid(revision) ||
    !valid(stamp) ||
    !valid(id) ||
    !valid(hash) ||
    (source === "teams" || source === "slack" ? !valid(chat) : chat !== "") ||
    (file !== undefined && (!valid(file) || !Number.isSafeInteger(page) || page < 1))
  )
    throw new Error(denied);
  return { source, revision, stamp, id, chat, file, page };
}

// Hold the same admin selection lock used by document-backed proposals.
export async function lockMessages(tx: SQL, tenant: string, keys: string[]) {
  const checked = new Map<MessageSource, string>();
  for (const key of keys) {
    const { source, revision } = parse(key);
    if (!checked.has(source)) checked.set(source, (await selection(tx, tenant, source)).revision);
    if (checked.get(source) !== revision) throw new Error(denied);
  }
}

function messageText(body: { content: string; contentType: string }) {
  if (typeof body?.content !== "string") throw new Error(denied);
  if (body.contentType?.toLowerCase() === "text") return body.content;
  if (body.contentType?.toLowerCase() !== "html") throw new Error(denied);
  // Extract text only. Links, HTML, attachments and remote images are never opened.
  const entities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', nbsp: " ", apos: "'" };
  return body.content
    .replace(/<[^>]*>/gu, " ")
    .replace(/&(lt|gt|amp|quot|nbsp|apos);/gu, (_, name) => entities[name]!)
    .replace(/\s+/gu, " ")
    .trim();
}

export function personalMessages(
  db: Database,
  tenant: string,
  config: MicrosoftMessages | undefined,
  allow: (text: string) => Promise<boolean>,
  connected: Partial<Record<ExternalSource, ConnectedMessages>> = {},
) {
  async function access(source: MessageSource, request: Request, check: () => Promise<void>) {
    if (request.audience.length !== 1 || request.audience[0] !== request.actor) throw new Error(denied);
    await check();
    const selected = await selection(db, tenant, source);
    if (!selected.resources.length) throw new Error(denied);
    const remote =
      source === "gmail" || source === "slack"
        ? await connected[source]?.delegated(tenant, request)
        : undefined;
    const grant =
      source === "outlook" || source === "teams" ? await config?.delegated(tenant, source, request) : remote;
    if (
      remote &&
      (!valid(remote.subject) ||
        (source === "slack" &&
          (!valid(remote.workspace) || !remote.resources.every((r) => r.startsWith(remote.workspace + ":")))))
    )
      throw new Error(denied);
    if (
      !grant ||
      grant.tenant !== tenant ||
      grant.actor !== request.actor ||
      !valid(grant.revision) ||
      !valid(grant.token) ||
      !Array.isArray(grant.resources) ||
      !grant.resources.length ||
      !grant.resources.every((v) => valid(v) && selected.resources.includes(v))
    )
      throw new Error(denied);
    await check();
    if ((await selection(db, tenant, source)).revision !== selected.revision) throw new Error(denied);
    const resources = [...grant.resources].sort();
    const stamp = digest([
      tenant,
      request.actor,
      source,
      selected.revision,
      resources,
      grant.revision,
      ...(remote ? [remote.subject, remote.workspace, remote.privateChannels === true] : []),
    ]);
    return { token: grant.token, resources, stamp, revision: selected.revision, remote };
  }
  async function available(source: MessageSource, request: Request, check: () => Promise<void>) {
    try {
      return (await access(source, request, check)).stamp;
    } catch {
      return undefined;
    }
  }
  function external(source: ExternalSource, request: Request, check: () => Promise<void>, stamp: string) {
    const provider = connected[source];
    if (!provider) throw new Error(denied);
    const authorize = async (): Promise<ConnectedGrant> => {
      const current = await access(source, request, check);
      if (!current.remote || current.stamp !== stamp) throw new Error(denied);
      return current.remote;
    };
    return connectedMessages({ tenant, source, config: provider, request, access: authorize });
  }
  async function screened(hit: ExternalHit, revision: string, stamp: string) {
    const {
      ref: { chat, id, file, page: part },
      page,
    } = hit;
    if (!(await allow(page.title)) || !(await allow(page.url)) || !(await allow(page.quote))) return;
    const data = [1, page.source, revision, stamp, chat, id, digest(page), ...(file ? [file, part] : [])];
    return { key: "message:" + Buffer.from(JSON.stringify(data)).toString("base64url"), page };
  }
  async function read(
    source: MessageSource,
    request: Request,
    check: () => Promise<void>,
    ref: Identifier,
    stamp: string,
  ) {
    const current = await access(source, request, check);
    const { chat, id } = ref;
    if (current.stamp !== stamp || (source === "teams" && !current.resources.includes(chat)))
      throw new Error(denied);
    if (source === "gmail" || source === "slack") {
      const hit = await external(source, request, check, stamp).reopen(ref);
      return hit && screened(hit, current.revision, stamp);
    }
    if (!config) throw new Error(denied);
    const path =
      source === "outlook"
        ? "/me/messages/" +
          segment(id) +
          "?$select=id,subject,body,receivedDateTime,changeKey,isDraft,webLink,hasAttachments"
        : "/chats/" + segment(chat) + "/messages/" + segment(id);
    const response = await graphCall(config.request ?? fetch, current.token, path);
    if (response.status !== 200) throw new Error(denied);
    const record = await response.json();
    if (record?.id !== id) throw new Error(denied);
    const mail = source === "outlook";
    if (
      mail
        ? record.isDraft !== false
        : record.chatId !== chat || record.deletedDateTime || record.messageType !== "message"
    )
      return;
    const version = mail ? record.changeKey : record.etag;
    const date = mail ? record.receivedDateTime : record.createdDateTime;
    if (!valid(version) || !valid(date)) throw new Error(denied);
    const title = mail && valid(record.subject) ? record.subject : source === "teams" ? "Teams" : "Outlook";
    const url = safeUrl(
      mail
        ? record.webLink
        : (record.webUrl ??
            "https://teams.microsoft.com/l/message/" +
              segment(chat) +
              "/" +
              segment(id) +
              "?context=" +
              encodeURIComponent('{"contextType":"chat"}')),
      source,
    );
    const body = messageText(record.body);
    if (!body.trim()) return;
    const original = [date, title, body].join("\n");
    if (!(await allow(original)) || !(await allow(title)) || !(await allow(url))) return;
    const visible = readableText(original);
    const quote = visible.slice(0, 2400);
    if (!(await allow(quote))) return;
    const page: Passage = {
      source,
      title: readableText(title),
      version,
      url,
      quote,
      page: 1,
      partial:
        visible.length !== quote.length ||
        record.body.contentType.toLowerCase() === "html" ||
        (mail ? record.hasAttachments !== false : !!record.attachments?.length),
    };
    const data = [1, source, current.revision, stamp, chat, id, digest(page)];
    return { key: "message:" + Buffer.from(JSON.stringify(data)).toString("base64url"), page };
  }
  async function search(
    source: MessageSource,
    request: Request,
    check: () => Promise<void>,
    query: string,
    stamp: string,
    includeAttachments = true,
  ) {
    const current = await access(source, request, check);
    if (stamp !== current.stamp) throw new Error(denied);
    if (source === "gmail" || source === "slack") {
      const pages = new Map<string, Passage>();
      for (const hit of await external(source, request, check, stamp).search(query, includeAttachments)) {
        const item = await screened(hit, current.revision, stamp);
        if (item) pages.set(item.key, item.page);
      }
      return pages;
    }
    if (!config) throw new Error(denied);
    const http = config.request ?? fetch;
    const refs: Identifier[] = [];
    if (source === "outlook") {
      const params = new URLSearchParams({ $search: '"' + query + '"', $select: "id", $top: "6" });
      const data = await (await graphCall(http, current.token, "/me/messages?" + params)).json();
      if (!Array.isArray(data?.value)) throw new Error(denied);
      for (const row of data.value) if (valid(row?.id)) refs.push({ chat: "", id: row.id });
    } else {
      const data = await (
        await graphCall(http, current.token, "/search/query", {
          requests: [
            {
              entityTypes: ["chatMessage"],
              query: { queryString: '"' + query + '"' },
              from: 0,
              size: 25,
              fields: ["id", "chatId"],
            },
          ],
        })
      ).json();
      const hits = data?.value?.[0]?.hitsContainers?.[0];
      if (!hits || (!Array.isArray(hits.hits) && hits.total !== 0)) throw new Error(denied);
      for (const hit of hits.hits ?? []) {
        const { id, chatId } = hit?.resource ?? {};
        if (valid(id) && valid(chatId) && current.resources.includes(chatId)) refs.push({ chat: chatId, id });
      }
    }
    const pages = new Map<string, Passage>();
    for (const ref of refs.slice(0, 6)) {
      const item = await read(source, request, check, ref, stamp);
      if (item) pages.set(item.key, item.page);
    }
    return pages;
  }
  async function reopen(
    request: Request,
    keys: string[],
    check: () => Promise<void>,
    tools: readonly string[],
  ) {
    const pages = new Map<string, Passage>();
    const stamps = new Map<MessageSource, string>();
    for (const key of keys) {
      const ref = parse(key);
      stamps.set(ref.source, ref.stamp);
      if (!tools.includes(ref.source)) throw new Error(denied);
      const item = await read(ref.source, request, check, ref, ref.stamp);
      if (!item || item.key !== key) throw new Error(denied);
      pages.set(key, item.page);
    }
    for (const [source, stamp] of stamps)
      if ((await available(source, request, check)) !== stamp) throw new Error(denied);
    return pages;
  }
  // Only the server can construct a path. Check the employee, resource and
  // grant on both sides of every private message or attachment read.
  async function selectedMail(
    request: Request,
    check: () => Promise<void>,
    resource: string,
    message: string,
    part: "metadata" | "forward" | "replyAll" | "files" | { attachment: string; remaining: number },
  ) {
    if (!config) throw new Error(denied);
    const grant = await access("outlook", request, check);
    if (!grant.resources.includes(resource)) throw new Error(denied);
    const base = "/me/messages/" + segment(message);
    const path =
      typeof part === "object"
        ? base + "/attachments/" + segment(part.attachment)
        : part === "files"
          ? base + "/attachments?$select=id&$top=1"
          : base +
            "?$select=id,changeKey,isDraft,subject,from,replyTo,internetMessageId,sentDateTime,hasAttachments" +
            (part === "forward" ? ",body" : part === "replyAll" ? ",toRecipients,ccRecipients" : "");
    const response = await graphCall(
      config.request ?? fetch,
      grant.token,
      path + (typeof part === "object" ? "?$select=id,name,size,contentType,isInline" : ""),
    );
    if (response.status !== 200) throw new Error(denied);
    const record =
      typeof part === "object"
        ? await graphFile(response, part.attachment, Math.min(maxMailBytes, part.remaining), async () => {
            const current = await access("outlook", request, check);
            if (current.stamp !== grant.stamp) throw new Error(denied);
            return graphCall(config.request ?? fetch, current.token, path + "/$value");
          })
        : await response.json();
    if (grant.stamp !== (await access("outlook", request, check)).stamp) throw new Error(denied);
    return { record, stamp: grant.stamp };
  }
  return { available, search, reopen, selectedMail };
}
export type MessageReader = ReturnType<typeof personalMessages>;
