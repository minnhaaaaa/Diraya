import {
  connectedMessages,
  isExternal,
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
import { mailCandidates, mailboxPath, mailWindow, type Envelope, type RecentRanker } from "./mail-search.ts";
import type { Passage } from "./collaboration.ts";
import type { Database, SQL } from "./db.ts";
import { graphCall, segment, safeUrl } from "./microsoft.ts";
import { answerProblem, readableText, terms } from "./ranking.ts";
import { selection } from "./sources.ts";
import { employeeChats, githubRepository, teamsChannel } from "./source-contract.ts";
import type { Request } from "./types.ts";

type MicrosoftSource = "teams" | "teamsChannels" | "teamsMeetings" | "outlook";
export type MessageSource = MicrosoftSource | ExternalSource;
export const isMessage = (value: unknown): value is MessageSource =>
  value === "teams" || value === "teamsChannels" || value === "teamsMeetings" || value === "outlook" || (typeof value === "string" && isExternal(value));
export const isMessageKey = (key: string) => key.startsWith("message:");

export type MicrosoftMessages = {
  // Verify the token's tenant and employee at the broker. Resources are the
  // approved personal mailbox scope or specific Teams chats or channels, never a wildcard.
  delegated: (tenant: string, source: MicrosoftSource, request: Request) => Promise<EmployeeGrant | null>;
  // No token. Used only to compare the current employee and source scope.
  permission?: (tenant: string, source: MicrosoftSource, request: Request) => Promise<Omit<EmployeeGrant, "token"> | null>;
  request?: typeof fetch;
};
type Identifier = Reference;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const denied = "Private messages unavailable";
function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f]/u.test(value);
}
// Only a named conversation includes its current topic in the quote. Keep
// broad search and older proofs free of the extra metadata on every reopen.
const titledChat = 2;
function parse(key: string) {
  const [tag, source, revision, stamp, chat, id, hash, file, page] = JSON.parse(
    Buffer.from(key.slice(8), "base64url").toString(),
  );
  if (
    (tag !== 1 && !(tag === titledChat && source === "teams" && file === undefined)) ||
    !isMessage(source) ||
    !valid(revision) ||
    !valid(stamp) ||
    !valid(id) ||
    !valid(hash) ||
    (source === "teams" || source === "teamsChannels" || source === "slack" || source === "github" ? !valid(chat) :
      chat !== "" && !((source === "outlook" || source === "gmail") && (chat === "sent" || chat === "inbox"))) ||
    (file !== undefined && (!valid(file) || !Number.isSafeInteger(page) || page < 1))
  )
    throw new Error(denied);
  return { source, revision, stamp, id, chat, file, page, titled: tag === titledChat };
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

// Never include the Bcc list or the draft's internal properties in retrieval.
function recipients(items: unknown) {
  if (!Array.isArray(items)) return "";
  return items.flatMap(item => {
    const address = item?.emailAddress;
    return [address?.name, address?.address].filter(valid);
  }).join(" ");
}

// A complete short message can be proposed without guessing its meaning
// from sentence structure. The verifier still checks the whole question.
export function directMessageClaim(question: string, page: Passage) {
  if ((page.source !== "teams" && page.source !== "teamsChannels" && page.source !== "outlook" && page.source !== "gmail") ||
      page.partial || page.attachment || page.sharedExcerpt) return;
  // Outlook text often ends in blank lines. They do not require a
  // generation call. Keep the exact quote for the independent verifier
  // and subsequent live comparison, including all original whitespace.
  const lines = page.quote.trimEnd().split("\n");
  if (lines.length !== 3 || lines[1] !== page.title) return;
  const body = lines[2]!.trimStart();
  if (body.length > 180 || !/^[\p{L}\p{M}\p{N} .:،,'%’-]+$/u.test(body) ||
      answerProblem(question, body, page.quote)) return;
  return { statement: body, evidence: 1, quote: page.quote };
}

// The employee supplied a conversation, not a message keyword. Resolve just
// that scope via delegated metadata. Never expand previews or select the
// first result when another matching chat or person could be on a later page.
type Thread = { id: string; tenantId: string; chatType: string; topic?: string };
async function resolveThread(
  http: typeof fetch, token: (page: number) => Promise<string>, tenant: string, actor: string,
  kind: NonNullable<Lookup["thread"]>, name: string, selected?: string,
): Promise<Thread | undefined> {
  const peer = kind === "oneOnOne";
  const params = new URLSearchParams();
  if (peer) params.set("$expand", "members");
  const size = peer ? 50 : 2;
  if (!selected) {
    params.set("$filter", peer ? "chatType eq 'oneOnOne'" : "topic eq '" + name.replaceAll("'", "''") + "'");
    params.set("$top", String(size));
  }
  const path = selected ? "/chats/" + segment(selected) : "/me/chats";
  const exact = (value: unknown) => valid(value) &&
    value.trim().replace(/\s+/gu, " ").toLowerCase() === name.toLowerCase();
  const cursors = new Set<string>();
  let match: Thread | undefined;
  // A name is safe to use only after checking for duplicates on every
  // returned page. Exhausting the bound means the identity remains unknown.
  for (let page = 0; page < 10; page++) {
    const response = await graphCall(http, await token(page), path + (params.size ? "?" + params : ""));
    if (response.status !== 200) throw new Error(denied);
    const data = await response.json();
    const rows = selected ? [data] : data?.value;
    if (!Array.isArray(rows) || rows.length > size) throw new Error(denied);
    for (const row of rows) {
      if (!valid(row?.id) || (selected && row.id !== selected) ||
          row.tenantId !== tenant || row.chatType !== kind) continue;
      if (peer) {
        const members = row.members;
        if (!Array.isArray(members) || members.length !== 2 ||
            !members.every(m => m?.tenantId === tenant && valid(m.userId)) ||
            !members.some(m => m.userId === actor) ||
            !members.some(m => m.userId !== actor && (exact(m.displayName) || exact(m.email)))) continue;
      } else if (!exact(row.topic)) continue;
      if (match) return;
      match = { id: row.id, tenantId: row.tenantId, chatType: row.chatType, topic: row.topic };
    }
    const next = data["@odata.nextLink"];
    if (next === undefined) return match;
    if (selected || !valid(next)) return;
    const url = URL.parse(next);
    if (!url || url.origin !== "https://graph.microsoft.com" || url.username || url.password || url.hash ||
        !["/v1.0/me/chats", "/v1.0/users/" + segment(actor) + "/chats"].includes(url.pathname)) return;
    // Never follow a server-provided URL or accept a change of identity,
    // filters, selected fields or expansions. Copy only the continuation.
    const cursor = [...url.searchParams].filter(([key]) => key.toLowerCase() === "$skiptoken");
    const value = cursor[0]?.[1];
    if (cursor.length !== 1 || !valid(value) || cursors.has(value) ||
        [...url.searchParams].some(([key,v]) => key.toLowerCase() !== "$skiptoken" && params.get(key) !== v)) return;
    cursors.add(value);
    params.set("$skiptoken", value);
  }
}

// A named chat is a retrieval boundary. Directory-wide Microsoft Search can
// return snippets from unrelated conversations even when requesting IDs only.
// A complete list entry may seed a candidate, never a proof. Keep it only for
// this search. Reopens before model use and disclosure always fetch by ID.
type Candidate = Identifier & {
  listed?: Record<string, unknown>;
  thread?: Thread;
  listedMeetingGrant?: string;
  titled?: boolean;
};
// Give each authorised conversation a turn before taking another post
// from a busy one. Keep the original provider order within a conversation.
function shortlist(refs: Candidate[]) {
  if (refs.length <= 6) return refs;
  const counts = new Map<string, number>();
  return refs.map(ref => {
    const index = counts.get(ref.chat) ?? 0;
    counts.set(ref.chat, index + 1);
    return { ref, index };
  }).sort((a, b) => a.index - b.index).slice(0, 6).map(({ ref }) => ref);
}

async function namedChat(
  http: typeof fetch, chat: string, phrase: string | Set<string>, token: (page: number) => Promise<string>,
) {
  const path = "/chats/" + segment(chat) + "/messages";
  let query = "?$top=50";
  const seen = new Set<string>();
  const matches = new Map<string, Candidate>();
  const overlap = new Map<string, Set<string>>();
  // A literal topic needs a matching post. For a named conversation, rank
  // the bounded window across pages even if the most recent posts have text.
  const deadline = performance.now() + 1500;
  let empty = 0;
  for (let page = 0; page < 20; page++) {
    if (seen.has(query)) throw new Error(denied);
    seen.add(query);
    const response = await graphCall(http, await token(page), path + query);
    const data = await response.json();
    if (response.status !== 200 || !Array.isArray(data?.value) || data.value.length > 50) throw new Error(denied);
    for (const row of data.value) {
      if (row?.chatId !== chat || !valid(row.id) || row.deletedDateTime || row.messageType !== "message" ||
          typeof row.body?.content !== "string" || !/^(text|html)$/i.test(row.body.contentType)) continue;
      const words = terms(messageText(row.body));
      if (typeof phrase === "string") {
        if (!(" " + words.join(" ") + " ").includes(" " + phrase + " ")) continue;
      } else {
        overlap.set(row.id, new Set(words.filter(w => phrase.has(w))));
      }
      // Incomplete, duplicate and attachment-bearing rows need an exact GET.
      const complete = !matches.has(row.id) && valid(row.etag) &&
        valid(row.createdDateTime) && Array.isArray(row.attachments) && !row.attachments.length;
      matches.set(row.id, { chat, id: row.id, ...(complete ? { listed: row } : {}) });
      if (typeof phrase === "string" && matches.size === 6) break;
    }
    const next = data["@odata.nextLink"];
    empty = data.value.length ? 0 : empty + 1;
    if (next === undefined || empty >= 3 || performance.now() >= deadline) break;
    const complete = typeof phrase === "string" ? matches.size > 0 :
      [...overlap.values()].some(words => words.size === phrase.size);
    if (complete) break;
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
  const entries = [...matches.values()];
  if (!overlap.size) return entries;
  // Common terms in a busy conversation must not drown out a rare project
  // name. Estimate their weights from this authorised window only.
  const frequency = new Map<string, number>();
  for (const words of overlap.values())
    for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const ranked = entries.map(row => {
    let score = 0;
    for (const word of overlap.get(row.id)!)
      score += Math.log((entries.length + 1) / (frequency.get(word)! + 1));
    return { row, score };
  }).sort((a,b) => b.score - a.score);
  // For cross-language questions or tiny windows every term may have
  // equal weight. In that case retain the latest posts in provider order.
  const best = ranked[0]?.score ?? 0;
  return ranked.filter(({ score }) => score >= best / 2).slice(0, 6).map(({ row }) => row);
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
    const microsoft = !isExternal(source);
    // Only metadata comparisons can use this path. Each provider call must
    // acquire a fresh delegated grant, even after a successful comparison.
    const provider = microsoft ? undefined : connected[source];
    const externalInfo = metadata && provider?.permission;
    const remote = externalInfo
      ? await externalInfo(tenant, request)
      : await provider?.delegated(tenant, request);
    const inspect = metadata && microsoft ? config?.permission : undefined;
    const grant = !microsoft ? remote : inspect
      ? await inspect(tenant, source, request)
      : await config?.delegated(tenant, source, request);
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
      (!inspect && !externalInfo && !token) ||
      !Array.isArray(grant.resources) ||
      !grant.resources.length ||
      (source === "teams" && grant.resources.some(id => /^19:meeting_/iu.test(id))) ||
      (source === "teamsMeetings" && (grant.resources.length !== 1 || grant.resources[0] !== "me")) ||
      (source === "github" && !grant.resources.every(r => valid(r) && githubRepository(r))) ||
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
    return { token, resources, stamp, revision: selected.revision, remote: remote && token ? { ...remote, token } : undefined };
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
    // The version and quote already bind both times. Keep persisted
    // references compatible with calendar reads from before structured dates.
    const { schedule: _, ...evidence } = page;
    const data = [1, page.source, revision, stamp, chat, id, digest(evidence), ...(file ? [file, part] : [])];
    return { key: "message:" + Buffer.from(JSON.stringify(data)).toString("base64url"), page };
  }
  function employeeChat(resources: string[], chat: string) {
    return resources.length === 1 && resources[0] === employeeChats &&
      /^19:[\w.=-]+@(?:thread\.v2|unq\.gbl\.spaces)$/.test(chat);
  }
  // One employee, one search or reopen. Share only simultaneous requests
  // for the same metadata. Each original post still gets its own grant.
  function threadReader() {
    const pending = new Map<string, Promise<Thread | undefined>>();
    return (chat: string, token: string) => {
      const active = pending.get(chat);
      if (active) return active;
      const request = graphCall(config?.request ?? fetch, token, "/chats/" + segment(chat))
        .then(response => response.status === 200 ? response.json() as Promise<Thread> : undefined)
        .finally(() => pending.delete(chat));
      pending.set(chat, request);
      return request;
    };
  }
  async function read(
    source: MessageSource,
    request: Request,
    check: () => Promise<void>,
    ref: Candidate,
    stamp: string,
    allowMeetingChats: boolean,
    loadThread: ReturnType<typeof threadReader>,
    listedGrant?: Awaited<ReturnType<typeof access>>,
    meetingOnly = false,
  ) {
    if (source === "teamsMeetings") {
      if (ref.chat || ref.file || ref.page) throw new Error(denied);
      const hit = await meetings(request, check, stamp).reopen(ref);
      const selected = await selection(db, tenant, source);
      return hit && screened(hit, selected.revision, stamp);
    }
    if (isExternal(source)) {
      const { hit, revision } = await external(source, request, check, stamp).reopen(ref);
      return hit && screened(hit, revision, stamp);
    }
    // Listed candidates already came from this exact delegated request.
    // Revalidate the grant after screening. Never carry the token into a re-open.
    let current = listedGrant ?? await access(source, request, check);
    const { chat, id } = ref;
    let meetingGrant: string | undefined;
    let topic: string | undefined;
    if (current.stamp !== stamp) throw new Error(denied);
    const personal = source === "teams" && employeeChat(current.resources, chat);
    if (source === "teams" && (personal || ((ref.thread || ref.titled) && current.resources.includes(chat)))) {
      // A search hit is only a candidate. The employee's own grant must
      // still open the chat in this tenant on every read and recheck.
      if (!config) throw new Error(denied);
      const thread = (ref.listed && ref.thread) ?? await loadThread(chat, current.token);
      if (thread?.id !== chat || thread.tenantId !== tenant) return;
      if (ref.thread && (thread.chatType !== ref.thread.chatType || thread.topic !== ref.thread.topic)) return;
      if ((ref.thread || ref.titled) && valid(thread.topic)) topic = thread.topic;
      if (meetingOnly && thread.chatType !== "meeting") return;
      const meeting = thread.chatType === "meeting";
      if (meeting ? !(personal && allowMeetingChats) : thread.chatType !== "oneOnOne" && thread.chatType !== "group") return;
      if (ref.listed) {
        // The scoped list checks both grants on either side of the entire
        // page. Its temporary stamp is never encoded in a saved reference.
        meetingGrant = ref.listedMeetingGrant;
      } else {
        // Check independent grants in parallel after confirming the tenant
        // and thread kind. No post body is requested until both succeed.
        [current, meetingGrant] = await Promise.all([
          access(source, request, check),
          meeting ? available("teamsMeetings", request, check) : undefined,
        ]);
        if (current.stamp !== stamp) throw new Error(denied);
      }
      if (meeting && !meetingGrant) return;
    } else if ((source === "teams" || source === "teamsChannels") &&
        (chat === employeeChats || !current.resources.includes(chat))) throw new Error(denied);
    if (!config) throw new Error(denied);
    const channel = source === "teamsChannels" ? channelMessage(chat, id) : undefined;
    const path = channel?.path ?? (
      source === "outlook"
        ? mailboxPath(chat) + "/" + segment(id) +
          "?$select=id,subject,body,receivedDateTime,sentDateTime,changeKey,isDraft,webLink,hasAttachments" +
          (chat === "sent" ? ",toRecipients" : chat === "inbox" ? ",from" : "")
        : "/chats/" + segment(chat) + "/messages/" + segment(id));
    const listed = source === "teams" && (current.resources.includes(chat) || ref.thread)
      ? ref.listed : undefined;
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
    const date = mail ? (chat === "sent" ? record.sentDateTime : record.receivedDateTime) : record.createdDateTime;
    if (!valid(version) || !valid(date)) throw new Error(denied);
    const title = (mail || channel) && valid(record.subject) ? record.subject : mail ? "Outlook" : topic ?? "Teams";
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
    const envelope = !mail || !chat ? date : chat === "sent"
      ? [date, "Sent to", recipients(record.toRecipients)].join(" ")
      : [date, "Inbox from", recipients([record.from])].join(" ");
    const original = [envelope, title, body].join("\n");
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
          !((source === "teams" || source === "teamsChannels") &&
            record.body.content === "<p>" + body + "</p>" && !/[<>&]/u.test(body))) ||
        (mail ? record.hasAttachments !== false : !!record.attachments?.length),
    };
    if (meetingGrant) {
      if (!ref.listed && await available("teamsMeetings", request, check) !== meetingGrant)
        throw new Error(denied);
      page.meetingChat = true;
    }
    const data = [topic ? titledChat : 1, source, current.revision, stamp, chat, id,
      digest(meetingGrant ? [page, meetingGrant] : page)];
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
    question = "",
    recent?: RecentRanker,
    before?: string,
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
    // The folder travels with the evidence ID so every reopen checks it.
    const folder = (source === "outlook" || source === "gmail") && meeting?.source === source
      ? meeting.mailFolder : undefined;
    const topic = folder && !meeting?.query && query === folder ? "" : query;
    if (isExternal(source)) {
      const pages = new Map<string, Passage>();
      const { hits, revision } = await external(source, request, check, stamp)
        .search(topic, includeAttachments, folder, question, recent, before);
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
    const meetingOnly = source === "teams" && (meeting?.meetingChat === true || meeting?.thread === "meeting");
    const meetingsStamp = meetingOnly && allowMeetingChats && current.resources.includes(employeeChats)
      ? await available("teamsMeetings", request, check) : undefined;
    if (meetingOnly && !meetingsStamp) return new Map<string, Passage>();
    // A continuation is a new delegated read, including metadata pages.
    async function teamsToken() {
      const [grant, meetingAccess] = await Promise.all([
        access(source, request, check),
        meetingOnly ? available("teamsMeetings", request, check) : undefined,
      ]);
      if (grant.stamp !== stamp || meetingAccess !== meetingsStamp) throw new Error(denied);
      return grant.token;
    }
    const scopedToken = async (page: number) =>
      page === 0 && current.resources.length === 1 ? current.token : teamsToken();
    if (source === "outlook") {
      if (!topic && !folder && !(recent && !includeAttachments)) throw new Error(denied);
      const params = new URLSearchParams({
        $select: "id,isDraft,subject,from,bodyPreview" + (folder === "sent" ? ",toRecipients" : ""),
        $top: String(mailWindow),
      });
      if (recent && before) params.set("$filter", "receivedDateTime lt " + before);
      if (topic) params.set("$search", '"' + topic + '"');
      else params.set("$orderby", folder === "sent" ? "sentDateTime desc" : "receivedDateTime desc");
      const data = await (await graphCall(http, current.token, mailboxPath(folder ?? "") + "?" + params)).json();
      if (!Array.isArray(data?.value) || data.value.length > mailWindow) throw new Error(denied);
      const rows: Envelope[] = [];
      for (const row of data.value) {
        if (!valid(row?.id) || row.isDraft) continue;
        rows.push({ id: row.id, subject: row.subject, preview: row.bodyPreview,
          participants: recipients(folder === "sent" ? row.toRecipients : [row.from]) });
      }
      const shortlist = recent ? await recent(rows) : mailCandidates(rows, question, topic);
      for (const id of shortlist) refs.push({ id, chat: folder ?? "" });
    } else if (source === "teams" && meeting?.thread) {
      // A named conversation takes the direct route regardless of Search
      // availability. Failure or ambiguity never falls through to wider search.
      const { thread: kind, query: name } = meeting;
      if (meeting.source !== source || !valid(name) || !["group", "oneOnOne", "meeting"].includes(kind) ||
          (meetingOnly && kind !== "meeting")) throw new Error(denied);
      const personal = current.resources.includes(employeeChats);
      if (personal && current.resources.length !== 1) throw new Error(denied);
      // In a restricted deployment, resolve titles against approved IDs
      // only. Multiple matches must never lead to a message read.
      const candidates = await readMessages(personal ? [undefined] : current.resources, id =>
        resolveThread(http, scopedToken, tenant, request.actor, kind, name, id));
      const found = candidates.filter(thread => thread !== undefined);
      const thread = found.length === 1 ? found[0] : undefined;
      if (!thread || (personal && !employeeChat(current.resources, thread.id))) return new Map<string, Passage>();
      const words = new Set(terms(question));
      for (const word of terms(name)) words.delete(word);
      const matches = await namedChat(http, thread.id, words, teamsToken);
      for (const candidate of matches) refs.push({ ...candidate, thread, listedMeetingGrant: meetingsStamp });
    } else if (source === "teams" && !(current.resources.length === 1 && current.resources[0] === employeeChats)) {
      if (current.resources.includes(employeeChats)) throw new Error(denied);
      const phrase = terms(query).join(" ");
      if (!phrase) return new Map<string, Passage>();
      const matches = await readMessages(current.resources, chat => namedChat(http, chat, phrase, scopedToken));
      refs.push(...matches.flat());
    } else {
      const size = 25;
      const seen = new Set<string>();
      // Search mixes personal chats and channels from multiple teams. Page
      // past rejected hits without opening a single unauthorised original.
      for (let from = 0; from < size * 4; from += size) {
        const token = from ? await teamsToken() : current.token;
        const data = await (
          await graphCall(http, token, "/search/query", {
            requests: [{
              entityTypes: ["chatMessage"],
              query: { queryString: '"' + query + '"' },
              from, size,
              ...(source === "teamsChannels" ? { fields: ["id", "channelIdentity", "webUrl"] } : {}),
            }],
          })
        ).json();
        const hits = data?.value?.[0]?.hitsContainers?.[0];
        const rows = hits?.hits ?? (hits?.total === 0 ? [] : undefined);
        if (!Array.isArray(rows) || rows.length > size) throw new Error(denied);
        for (const hit of rows) {
          const resource = hit?.resource ?? {};
          const ref = source === "teamsChannels" ? channelHit(resource) :
            !resource.channelIdentity?.channelId && !resource.channelIdentity?.teamId &&
            valid(resource.id) && valid(resource.chatId) && employeeChat(current.resources, resource.chatId)
              ? { chat: resource.chatId, id: resource.id } : undefined;
          if (!ref || (source === "teamsChannels" && !current.resources.includes(ref.chat))) continue;
          const key = JSON.stringify([ref.chat, ref.id]);
          if (!seen.has(key)) refs.push(ref);
          seen.add(key);
        }
        if (refs.length || hits.moreResultsAvailable !== true) break;
      }
    }
    const pages = new Map<string, Passage>();
    const loadThread = threadReader();
    const candidates = source === "teams" || source === "teamsChannels" ? shortlist(refs) : refs.slice(0, 6);
    const items = await readMessages(candidates, ref =>
      read(source, request, check, ref, stamp, allowMeetingChats, loadThread, ref.listed ? current : undefined, meetingOnly));
    for (const item of items) if (item) pages.set(item.key, item.page);
    const [active, meetingAccess] = await Promise.all([
      available(source, request, check),
      meetingsStamp ? available("teamsMeetings", request, check) : undefined,
    ]);
    if (active !== stamp || meetingAccess !== meetingsStamp) throw new Error(denied);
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
    const loadThread = threadReader();
    const items = await readMessages(refs, async ({ key, ref }) => {
      const item = await read(ref.source, request, check, ref, ref.stamp, tools.includes("teamsMeetings"), loadThread);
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
