import {
  connectedMessages,
  readMessages,
  type EmployeeGrant,
  type ExternalSource,
  type ConnectedMessages,
  type ExternalHit,
  type Reference,
} from "./connected.ts";
import { createHash } from "node:crypto";
import { meetingReader } from "./meetings.ts";
import type { Lookup } from "./intake.ts";
import { graphFile, maxMailBytes } from "./mail.ts";
import type { Passage } from "./collaboration.ts";
import type { Database, SQL } from "./db.ts";
import { graphCall, segment, safeUrl } from "./microsoft.ts";
import { answerProblem, readableText, terms } from "./ranking.ts";
import { selection } from "./sources.ts";
import { employeeChats, teamsChannel } from "./source-contract.ts";
import type { Request } from "./types.ts";

type MicrosoftSource = "teams" | "teamsChannels" | "teamsMeetings" | "outlook";
export type MessageSource = MicrosoftSource | ExternalSource;
export const isMessage = (value: unknown): value is MessageSource =>
  value === "teams" || value === "teamsChannels" || value === "teamsMeetings" || value === "outlook" || value === "gmail" || value === "slack";
export const isMessageKey = (key: string) => key.startsWith("message:");

export type MicrosoftMessages = {
  // Verify the token's tenant and employee at the broker. Resources are the
  // approved personal mailbox scope or specific Teams chats or channels, never a wildcard.
  delegated: (tenant: string, source: MicrosoftSource, request: Request) => Promise<EmployeeGrant | null>;
  // No token. Used only to compare the current employee and source scope.
  chatPermission?: (tenant: string, request: Request) => Promise<Omit<EmployeeGrant, "token"> | null>;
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
    (source === "teams" || source === "teamsChannels" || source === "slack" ? !valid(chat) : chat !== "") ||
    (file !== undefined && (!valid(file) || !Number.isSafeInteger(page) || page < 1))
  )
    throw new Error(denied);
  return { source, revision, stamp, id, chat, file, page };
}

// A reply needs its parent ID to reopen. Microsoft Search exposes this in
// the Teams deep link, but not as a selectable chatMessage field. Never
// follow a search result URL or use a snippet as evidence.
function channelHit(hit: { id?: string; channelIdentity?: { teamId?: string; channelId?: string }; webUrl?: string }) {
  const { teamId, channelId } = hit.channelIdentity ?? {};
  const { id, webUrl } = hit;
  if (!valid(teamId) || !valid(channelId) || !valid(id) || !/^\d+$/.test(id)) return;
  const chat = teamId.toLowerCase() + ":" + channelId;
  if (!teamsChannel(chat)) return;
  let parent: string | null = null;
  if (webUrl) {
    try {
      const url = new URL(safeUrl(webUrl, "teams"));
      parent = url.searchParams.get("parentMessageId");
      if (parent !== null && !/^\d+$/.test(parent)) return;
    } catch {
      return;
    }
  }
  return { chat, id: parent && parent !== id ? parent + "/" + id : id };
}

function channelMessage(chat: string, ref: string) {
  const channel = teamsChannel(chat);
  const match = /^(?:(\d+)\/)?(\d+)$/.exec(ref);
  if (!channel || !match) throw new Error(denied);
  const [, parent, id] = match;
  const { teamId, channelId } = channel;
  const path = "/teams/" + segment(teamId) + "/channels/" + segment(channelId) +
    "/messages/" + (parent ? parent + "/replies/" : "") + id;
  const link = "https://teams.microsoft.com/l/message/" + segment(channelId) + "/" + id +
    "?groupId=" + teamId + "&parentMessageId=" + (parent ?? id);
  return { teamId, channelId, id, parent, path, link };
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

// Propose an extract only for a single declarative fact whose subject is
// the literal search phrase. Never copy instructions, formatting, links,
// fragments or a truncated message. The verifier receives the full source.
export function directChatClaim(question: string, query: string, page: Passage) {
  if (page.source !== "teams" || page.partial || page.sharedExcerpt) return;
  const lines = page.quote.split("\n");
  if (lines.length !== 3 || lines[1] !== page.title) return;
  const body = lines[2]!;
  if (body.length > 320 || !/^[\p{L}\p{M}\p{N} .،,'%’-]+$/u.test(body)) return;
  const sentence = body.match(/^[^.]+\.(?=\s|$)/u)?.[0];
  if (!sentence || sentence.length > 180 || answerProblem(question, sentence, page.quote)) return;
  const topic = terms(query);
  const words = terms(sentence);
  if (!topic.length || !topic.every((word, i) => words[i] === word) ||
      !["is", "was", "هو", "هي"].includes(words[topic.length] ?? "") ||
      words.length <= topic.length + 1) return;
  return { statement: sentence, evidence: 1, quote: page.quote };
}

// A named chat is a retrieval boundary. Directory-wide Microsoft Search can
// return snippets from unrelated conversations even when requesting IDs only.
// A complete list entry may seed a candidate, never a proof. Keep it only for
// this search. Reopens before model use and disclosure always fetch by ID.
type Candidate = Identifier & { listed?: Record<string, unknown> };
async function namedChat(
  http: typeof fetch, chat: string, phrase: string, token: (page: number) => Promise<string>,
) {
  const path = "/chats/" + segment(chat) + "/messages";
  let query = "?$top=50";
  const seen = new Set<string>();
  const matches = new Map<string, Candidate>();
  // Limit each chat to three pages, stopping at the first page with matches.
  for (let page = 0; page < 3; page++) {
    if (seen.has(query)) throw new Error(denied);
    seen.add(query);
    const response = await graphCall(http, await token(page), path + query);
    const data = await response.json();
    if (!Array.isArray(data?.value) || data.value.length > 50) throw new Error(denied);
    for (const row of data.value) {
      if (row?.chatId !== chat || !valid(row.id) || row.deletedDateTime || row.messageType !== "message" ||
          typeof row.body?.content !== "string" || !/^(text|html)$/i.test(row.body.contentType)) continue;
      const text = terms(messageText(row.body)).join(" ");
      if (!(" " + text + " ").includes(" " + phrase + " ")) continue;
      // Incomplete, duplicate and attachment-bearing rows need an exact GET.
      const complete = response.status === 200 && !matches.has(row.id) && valid(row.etag) &&
        valid(row.createdDateTime) && Array.isArray(row.attachments) && !row.attachments.length;
      matches.set(row.id, { chat, id: row.id, ...(complete ? { listed: row } : {}) });
      if (matches.size === 6) break;
    }
    const next = data["@odata.nextLink"];
    if (matches.size || next === undefined || page === 2) break;
    if (!valid(next)) throw new Error(denied);
    const url = new URL(next);
    const params = [...url.searchParams];
    // Keep the fixed endpoint and copy only the same chat's paging parameters.
    if (url.origin !== "https://graph.microsoft.com" || url.username || url.password || url.hash ||
        decodeURIComponent(url.pathname) !== "/v1.0/chats/" + chat + "/messages" ||
        !params.some(([k, v]) => k.toLowerCase() === "$skiptoken" && v) ||
        !params.every(([k, v]) => k.toLowerCase() === "$skiptoken" || (k === "$top" && v === "50")))
      throw new Error(denied);
    query = url.search;
  }
  return [...matches.values()];
}

export function personalMessages(
  db: Database,
  tenant: string,
  config: MicrosoftMessages | undefined,
  allow: (text: string) => Promise<boolean>,
  connected: Partial<Record<ExternalSource, ConnectedMessages>> = {},
) {
  async function access(source: MessageSource, request: Request, check: () => Promise<void>) {
    const result = await resolve(source, request, check, false);
    if (!result.token) throw new Error(denied);
    return { ...result, token: result.token };
  }
  async function resolve(source: MessageSource, request: Request, check: () => Promise<void>, metadata: boolean) {
    if (request.audience.length !== 1 || request.audience[0] !== request.actor) throw new Error(denied);
    const [, selected] = await Promise.all([check(), selection(db, tenant, source)]);
    if (!selected.resources.length) throw new Error(denied);
    const remote =
      source === "gmail" || source === "slack"
        ? await connected[source]?.delegated(tenant, request)
        : undefined;
    const inspectChat = metadata && source === "teams" && !selected.resources.includes(employeeChats)
      ? config?.chatPermission : undefined;
    const grant = inspectChat ? await inspectChat(tenant, request) :
      source === "outlook" || source === "teams" || source === "teamsChannels" || source === "teamsMeetings" ? await config?.delegated(tenant, source, request) : remote;
    const token = grant && "token" in grant && valid(grant.token) ? grant.token : undefined;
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
      (!inspectChat && !token) ||
      !Array.isArray(grant.resources) ||
      !grant.resources.length ||
      (source === "teams" && grant.resources.some(id => /^19:meeting_/iu.test(id))) ||
      (source === "teamsMeetings" && (grant.resources.length !== 1 || grant.resources[0] !== "me")) ||
      (source === "teamsChannels" && !grant.resources.every(r => valid(r) && teamsChannel(r))) ||
      !grant.resources.every((v) => valid(v) && selected.resources.includes(v))
    )
      throw new Error(denied);
    await check();
    const confirmed = await selection(db, tenant, source);
    if (confirmed.revision !== selected.revision) throw new Error(denied);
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
    return { token, resources, stamp, revision: selected.revision, remote };
  }
  async function available(source: MessageSource, request: Request, check: () => Promise<void>) {
    return (await inspect(source, request, check))?.stamp;
  }
  async function inspect(source: MessageSource, request: Request, check: () => Promise<void>) {
    try {
      const { resources, stamp } = await resolve(source, request, check, true);
      return { stamp, personalChats: source === "teams" && resources[0] === employeeChats,
        singleChat: source === "teams" && resources.length === 1 && resources[0] !== employeeChats };
    } catch {
      return undefined;
    }
  }
  function meetings(request: Request, check: () => Promise<void>, stamp: string) {
    if (!config) throw new Error(denied);
    return meetingReader(config.request ?? fetch, async () => {
      const live = await access("teamsMeetings", request, check);
      if (live.stamp !== stamp) throw new Error(denied);
      return live.token;
    });
  }
  function external(source: ExternalSource, request: Request, check: () => Promise<void>, stamp: string) {
    const provider = connected[source];
    if (!provider) throw new Error(denied);
    const authorize = async () => {
      const current = await access(source, request, check);
      if (!current.remote || current.stamp !== stamp) throw new Error(denied);
      return { ...current.remote, selectionRevision: current.revision };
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
  function employeeChat(resources: string[], chat: string) {
    return resources.length === 1 && resources[0] === employeeChats &&
      /^19:[\w.=-]+@(?:thread\.v2|unq\.gbl\.spaces)$/.test(chat);
  }
  async function read(
    source: MessageSource,
    request: Request,
    check: () => Promise<void>,
    ref: Candidate,
    stamp: string,
    allowMeetingChats: boolean,
    listedGrant?: Awaited<ReturnType<typeof access>>,
    meetingOnly = false,
  ) {
    if (source === "teamsMeetings") {
      if (ref.chat || ref.file || ref.page) throw new Error(denied);
      const hit = await meetings(request, check, stamp).reopen(ref);
      const selected = await selection(db, tenant, source);
      return hit && screened(hit, selected.revision, stamp);
    }
    if (source === "gmail" || source === "slack") {
      const { hit, revision } = await external(source, request, check, stamp).reopen(ref);
      return hit && screened(hit, revision, stamp);
    }
    // Listed candidates already came from this exact delegated request.
    // Revalidate the grant after screening. Never carry the token into a re-open.
    let current = listedGrant ?? await access(source, request, check);
    const { chat, id } = ref;
    let meetingGrant: string | undefined;
    if (current.stamp !== stamp) throw new Error(denied);
    if (source === "teams" && employeeChat(current.resources, chat)) {
      // A search hit is only a candidate. The employee's own grant must
      // still open the chat in this tenant on every read and recheck.
      if (!config) throw new Error(denied);
      const response = await graphCall(config.request ?? fetch, current.token, "/chats/" + segment(chat));
      if (response.status !== 200) return;
      const thread = await response.json();
      if (thread.id !== chat || thread.tenantId !== tenant) return;
      if (meetingOnly && thread.chatType !== "meeting") return;
      if (thread.chatType === "meeting") {
        // Existing chat access alone must never expand to meeting messages.
        if (!allowMeetingChats) return;
        meetingGrant = await available("teamsMeetings", request, check);
        if (!meetingGrant) return;
      } else if (thread.chatType !== "oneOnOne" && thread.chatType !== "group") return;
      current = await access(source, request, check);
      if (current.stamp !== stamp) throw new Error(denied);
    } else if ((source === "teams" || source === "teamsChannels") &&
        (chat === employeeChats || !current.resources.includes(chat))) throw new Error(denied);
    if (!config) throw new Error(denied);
    const channel = source === "teamsChannels" ? channelMessage(chat, id) : undefined;
    const path = channel?.path ?? (
      source === "outlook"
        ? "/me/messages/" +
          segment(id) +
          "?$select=id,subject,body,receivedDateTime,changeKey,isDraft,webLink,hasAttachments"
        : "/chats/" + segment(chat) + "/messages/" + segment(id));
    const listed = source === "teams" && current.resources.includes(chat) ? ref.listed : undefined;
    const record = listed ?? await graphCall(config.request ?? fetch, current.token, path).then(response => {
      if (response.status !== 200) throw new Error(denied);
      return response.json();
    });
    if (record?.id !== (channel?.id ?? id)) throw new Error(denied);
    if (channel && (record.channelIdentity?.teamId?.toLowerCase() !== channel.teamId ||
        record.channelIdentity.channelId !== channel.channelId ||
        (record.replyToId ?? undefined) !== channel.parent)) throw new Error(denied);
    const mail = source === "outlook";
    if (
      mail
        ? record.isDraft !== false
        : (!channel && record.chatId !== chat) || record.deletedDateTime || record.messageType !== "message"
    )
      return;
    const version = mail ? record.changeKey : record.etag;
    const date = mail ? record.receivedDateTime : record.createdDateTime;
    if (!valid(version) || !valid(date)) throw new Error(denied);
    const title = (mail || channel) && valid(record.subject) ? record.subject : mail ? "Outlook" : "Teams";
    const url = safeUrl(
      mail
        ? record.webLink
        : (channel?.link ?? record.webUrl ??
            "https://teams.microsoft.com/l/message/" +
              segment(chat) +
              "/" +
              segment(id) +
              "?context=" +
              encodeURIComponent('{"contextType":"chat"}')),
      mail ? "outlook" : "teams",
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
        // Teams wraps plain messages in one paragraph. Only an exact
        // round-trip is complete. Entities, embeds and formatting stay partial.
        (record.body.contentType.toLowerCase() === "html" &&
          !(source === "teams" && record.body.content === "<p>" + body + "</p>" && !/[<>&]/u.test(body))) ||
        (mail ? record.hasAttachments !== false : !!record.attachments?.length),
    };
    if (meetingGrant) {
      if (await available("teamsMeetings", request, check) !== meetingGrant) throw new Error(denied);
      page.meetingChat = true;
    }
    const data = [1, source, current.revision, stamp, chat, id, digest(meetingGrant ? [page, meetingGrant] : page)];
    return { key: "message:" + Buffer.from(JSON.stringify(data)).toString("base64url"), page };
  }
  async function search(
    source: MessageSource,
    request: Request,
    check: () => Promise<void>,
    query: string,
    stamp: string,
    includeAttachments = true,
    meeting?: Lookup,
    allowMeetingChats = false,
  ) {
    if (source === "teamsMeetings") {
      const options = meeting?.source === source ? meeting : undefined;
      const subject = options && !options.query && query === options.when ? "" : query;
      const hits = await meetings(request, check, stamp).search(subject, options);
      const selected = await selection(db, tenant, source);
      const pages = new Map<string, Passage>();
      for (const hit of hits) {
        const item = await screened(hit, selected.revision, stamp);
        if (item) pages.set(item.key, item.page);
      }
      if ((await available(source, request, check)) !== stamp) throw new Error(denied);
      return pages;
    }
    if (source === "gmail" || source === "slack") {
      const pages = new Map<string, Passage>();
      const { hits, revision } = await external(source, request, check, stamp).search(query, includeAttachments);
      for (const hit of hits) {
        const item = await screened(hit, revision, stamp);
        if (item) pages.set(item.key, item.page);
      }
      return pages;
    }
    const current = await access(source, request, check);
    if (stamp !== current.stamp) throw new Error(denied);
    if (!config) throw new Error(denied);
    const http = config.request ?? fetch;
    const refs: Candidate[] = [];
    const meetingOnly = source === "teams" && meeting?.meetingChat === true;
    if (meetingOnly && (!allowMeetingChats || !current.resources.includes(employeeChats) ||
        !await available("teamsMeetings", request, check))) return new Map<string, Passage>();
    if (source === "outlook") {
      const params = new URLSearchParams({ $search: '"' + query + '"', $select: "id", $top: "6" });
      const data = await (await graphCall(http, current.token, "/me/messages?" + params)).json();
      if (!Array.isArray(data?.value)) throw new Error(denied);
      for (const row of data.value) if (valid(row?.id)) refs.push({ chat: "", id: row.id });
    } else if (source === "teams" && !(current.resources.length === 1 && current.resources[0] === employeeChats)) {
      if (current.resources.includes(employeeChats)) throw new Error(denied);
      const phrase = terms(query).join(" ");
      if (!phrase) return new Map<string, Passage>();
      const matches = await readMessages(current.resources, chat => namedChat(http, chat, phrase, async page => {
        // With one chat the first request immediately follows access() above.
        if (page === 0 && current.resources.length === 1) return current.token;
        const grant = await access("teams", request, check);
        if (grant.stamp !== stamp || !grant.resources.includes(chat)) throw new Error(denied);
        return grant.token;
      }));
      refs.push(...matches.flat());
    } else {
      const data = await (
        await graphCall(http, current.token, "/search/query", {
          requests: [
            {
              entityTypes: ["chatMessage"],
              query: { queryString: '"' + query + '"' },
              from: 0,
              size: 25,
              fields: source === "teamsChannels" ? ["id", "channelIdentity", "webUrl"] : ["id", "chatId"],
            },
          ],
        })
      ).json();
      const hits = data?.value?.[0]?.hitsContainers?.[0];
      if (!hits || (!Array.isArray(hits.hits) && hits.total !== 0)) throw new Error(denied);
      for (const hit of hits.hits ?? []) {
        if (source === "teamsChannels") {
          const ref = channelHit(hit?.resource ?? {});
          if (ref && current.resources.includes(ref.chat)) refs.push(ref);
          continue;
        }
        const { id, chatId } = hit?.resource ?? {};
        if (valid(id) && valid(chatId) && chatId !== employeeChats &&
            (current.resources.includes(chatId) || employeeChat(current.resources, chatId)))
          refs.push({ chat: chatId, id });
      }
    }
    const pages = new Map<string, Passage>();
    const items = await readMessages(refs.slice(0, 6), ref =>
      read(source, request, check, ref, stamp, allowMeetingChats, ref.listed ? current : undefined, meetingOnly));
    for (const item of items) if (item) pages.set(item.key, item.page);
    if ((await available(source, request, check)) !== stamp) throw new Error(denied);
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
    const refs = keys.map(key => {
      const ref = parse(key);
      if (!tools.includes(ref.source) || (stamps.has(ref.source) && stamps.get(ref.source) !== ref.stamp))
        throw new Error(denied);
      stamps.set(ref.source, ref.stamp);
      return { key, ref };
    });
    const items = await readMessages(refs, async ({ key, ref }) => {
      const item = await read(ref.source, request, check, ref, ref.stamp, tools.includes("teamsMeetings"));
      if (!item || item.key !== key) throw new Error(denied);
      return item;
    }, refs.some(({ref}) => ref.file || ref.source === "slack") ? 1 : 3);
    for (const item of items) pages.set(item.key, item.page);
    const stillAvailable = await Promise.all([...stamps].map(async ([source, stamp]) =>
      await available(source, request, check) === stamp));
    if (!stillAvailable.every(Boolean)) throw new Error(denied);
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
  return { available, inspect, search, reopen, selectedMail };
}
export type MessageReader = ReturnType<typeof personalMessages>;
