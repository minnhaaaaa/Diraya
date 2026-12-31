import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { attachment, checkFiles, uploadFiles } from "./upload.ts";
import {
  needsUpload,
  expectedMail,
  type MailDetails,
  graphFile,
  mailReceipt,
  maxMailBytes,
  maxMailFiles,
  type FileProof,
  type MailReceipt,
} from "./mail.ts";
import type {
  DraftTarget,
  DraftContent,
  DraftSnapshot,
  OutlookDraftConnector,
  OutlookSendConnector,
} from "./drafts.ts";

const root = "https://graph.microsoft.com/v1.0";
const failure = "Microsoft Graph operation unavailable";

export function safeUrl(text: string, source: "outlook" | "teams") {
  const url = new URL(text);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !(
      source === "teams"
        ? ["teams.microsoft.com", "teams.cloud.microsoft"]
        : ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"]
    ).includes(url.hostname)
  )
    throw new Error(failure);
  return url.href;
}

export function segment(id: string) {
  if (typeof id !== "string" || !id.trim() || /^\.+$/.test(id) || /[\x00-\x1f]/u.test(id))
    throw new Error(failure);
  return encodeURIComponent(id);
}

// Preserve a refusal without exposing a Graph error body, URL or resource.
export class GraphForbidden extends Error {}

export async function graphCall(
  request: typeof fetch,
  token: string,
  path: string,
  body?: object | null,
  etag?: string,
) {
  if (!token || /[^\x21-\x7e]/u.test(token)) throw new Error(failure);
  const response = await request(root + path, {
    method: body !== undefined ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(path.endsWith("/$value") ? 120_000 : 10_000),
    headers: {
      Authorization: "Bearer " + token,
      ...(etag ? { "If-Match": etag } : {}),
      ...(path === "/search/query" ? { Prefer: "include-unknown-enum-members" } : {}),
      "Content-Type": "application/json",
      ...(path.startsWith("/me/messages") || path.startsWith("/me/mailFolders/")
        ? { Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
        : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 403) throw new GraphForbidden(failure);
  if (!response.ok) throw new Error(failure);
  return response;
}

// One named MAPI property for all operations. Never create a property name per draft.
const marker = "String {75efbe20-becd-4b66-b7b2-3250643b6240} Name DirayaOperation";
type OutlookGrant = Pick<DraftTarget, "tenant" | "actor" | "mailbox"> & { token: string };
type Delegate<P extends string> = (target: DraftTarget, phase: P | "verify") => Promise<OutlookGrant | null>;

function addresses(list: unknown) {
  if (!Array.isArray(list)) throw new Error(failure);
  return list.map((r) => {
    const address = r?.emailAddress?.address;
    if (typeof address !== "string" || !address.trim()) throw new Error(failure);
    return address;
  });
}

function mailboxCall<P extends "create" | "send" | "upload">(
  phase: P,
  delegated: Delegate<P>,
  request: typeof fetch,
) {
  return async function call(
    target: DraftTarget,
    path: string,
    body?: object | null,
    deadline?: number,
    etag?: string,
  ) {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(target.operation)) throw new Error(failure);
    const grant = await delegated(Object.freeze({ ...target }), body !== undefined ? phase : "verify");
    if (
      !grant ||
      grant.tenant !== target.tenant ||
      grant.actor !== target.actor ||
      grant.mailbox !== target.mailbox
    )
      throw new Error(failure);
    // Refreshing a delegated token can outlast the employee’s approval.
    if (phase !== "create" && body !== undefined && !(deadline && deadline > Date.now()))
      throw new Error(failure);
    return graphCall(request, grant.token, path, body, etag);
  };
}

function plainText(content: DraftContent) {
  return {
    subject: content.subject,
    body: { contentType: "Text", content: content.body },
    toRecipients: content.to.map((address) => ({ emailAddress: { address } })),
    ...(content.cc?.length
      ? { ccRecipients: content.cc.map((address) => ({ emailAddress: { address } })) }
      : {}),
    ...(content.bcc?.length
      ? { bccRecipients: content.bcc.map((address) => ({ emailAddress: { address } })) }
      : {}),
  };
}

const sentItems = "/me/mailFolders/sentitems/messages";
const header = "x-diraya-reference";
// A recipient can see custom headers. Never include internal IDs or credentials.
const reference = (target: DraftTarget) => createHash("sha256").update(target.operation).digest("hex");
function matchesHeader(value: { internetMessageHeaders?: unknown }, target: DraftTarget) {
  const headers = value?.internetMessageHeaders;
  if (!Array.isArray(headers)) return false;
  const matches = headers.filter((h) => h?.name?.toLowerCase() === header);
  return matches.length === 1 && matches[0].value === reference(target);
}

async function readMessage(
  call: ReturnType<typeof mailboxCall>,
  target: DraftTarget,
  sent: boolean | "staged",
  id: string,
  version: string,
  expected?: MailReceipt,
) {
  const path = (sent === true ? sentItems : "/me/messages") + "/" + segment(id);
  // The attachment flag omits inline files. Do not read unsolicited bytes.
  // Require the same version after the last expected file has been checked.
  const count = expected?.count ?? 0;
  if (!Number.isInteger(count) || count < 0 || count > maxMailFiles) return null;
  const filePath = "/me/messages/" + segment(id) + "/attachments";
  const attachments = await (await call(target, filePath + "?$select=id&$top=" + (count + 1))).json();
  if (!Array.isArray(attachments?.value) || (!attachments.value.length && attachments["@odata.nextLink"]))
    return null;
  const files: FileProof[] = [];
  if (count && attachments.value.length === count && !attachments["@odata.nextLink"]) {
    let remaining = maxMailBytes;
    const seen = new Set<string>();
    for (const row of attachments.value) {
      if (seen.has(row?.id)) return null;
      const path = filePath + "/" + segment(row?.id);
      const { proof } = await graphFile(
        await call(target, path + "?$select=id,name,size,contentType,isInline"),
        row.id,
        remaining,
        () => call(target, path + "/$value"),
      );
      seen.add(row.id);
      files.push(proof);
      remaining -= proof.size;
    }
  }
  const params = new URLSearchParams({
    $select:
      "id,changeKey,isDraft,subject,webLink,body,toRecipients,ccRecipients,bccRecipients,replyTo,hasAttachments" +
      (sent ? ",internetMessageHeaders,from,sender,sentDateTime" : ""),
    ...(sent ? {} : { $expand: "singleValueExtendedProperties($filter=id eq '" + marker + "')" }),
  });
  const message = await (await call(target, path + "?" + params)).json();
  const properties = message?.singleValueExtendedProperties;
  if (
    message?.id !== id ||
    (sent
      ? !matchesHeader(message, target)
      : !Array.isArray(properties) ||
        properties.length !== 1 ||
        properties[0]?.id !== marker ||
        properties[0]?.value !== target.operation) ||
    typeof message.changeKey !== "string" ||
    !message.changeKey ||
    message.changeKey !== version ||
    typeof message.isDraft !== "boolean" ||
    message.body?.contentType?.toLowerCase() !== "text" ||
    typeof message.body?.content !== "string" ||
    typeof message.subject !== "string" ||
    typeof message.hasAttachments !== "boolean" ||
    !Array.isArray(message.replyTo) ||
    message.replyTo.length
  )
    return null;
  const snapshot: DraftSnapshot = {
    ...target,
    messageId: id,
    ...(message.webLink ? { webLink: safeUrl(message.webLink, "outlook") } : {}),
    version: message.changeKey,
    isDraft: message.isDraft,
    content: {
      subject: message.subject,
      body: message.body.content,
      to: addresses(message.toRecipients),
    },
    cc: addresses(message.ccRecipients),
    bcc: addresses(message.bccRecipients),
    hasAttachments: message.hasAttachments || attachments.value.length > 0,
  };

  let receipt: MailReceipt | undefined;
  if (
    expected &&
    message.hasAttachments === Boolean(count) &&
    attachments.value.length === count &&
    !attachments["@odata.nextLink"]
  ) {
    const parents = message.internetMessageHeaders.filter(
      (h: { name: string }) => h?.name?.toLowerCase() === "in-reply-to",
    );
    const parent = parents.length === 1 ? parents[0].value : undefined;
    if (
      expected.kind === "reply" || expected.kind === "replyAll"
        ? typeof parent === "string" && !!parent
        : !parents.length
    )
      receipt = mailReceipt(expected.kind, files, parent);
  }
  return { snapshot, message, receipt };
}

// Only create a draft. Never send it, patch it or retry an ambiguous POST.
export function outlookDraftConnector(
  delegated: Delegate<"create">,
  request: typeof fetch = fetch,
): OutlookDraftConnector {
  const call = mailboxCall("create", delegated, request);
  return {
    async create(target, content) {
      const response = await call(target, "/me/messages", {
        ...plainText(content),
        singleValueExtendedProperties: [{ id: marker, value: target.operation }],
      });
      await response.body?.cancel();
    },
    async readByOperation(target) {
      // Resolve from the destination even when the process never saw a creation response.
      const lookup = new URLSearchParams({
        $filter:
          "singleValueExtendedProperties/Any(ep: ep/id eq '" +
          marker +
          "' and ep/value eq '" +
          target.operation +
          "')",
        $select: "id,changeKey",
        $top: "2",
      });
      const list = await (await call(target, "/me/messages?" + lookup)).json();
      if (list?.["@odata.nextLink"] || !Array.isArray(list?.value) || list.value.length !== 1) return null;

      const row = list.value[0];
      return (await readMessage(call, target, false, row?.id, row?.changeKey))?.snapshot ?? null;
    },
  };
}

function endpoint(details: MailDetails, create: boolean) {
  const { thread } = details.selected;
  if (!thread || (thread.kind === "forward" && details.original?.hasFiles))
    return create ? "/me/messages" : "/me/sendMail";
  if (!details.original) throw new Error(failure);
  const base = "/me/messages/" + segment(thread.message) + "/";
  const action = thread.kind;
  return base + (create ? "create" + action[0]!.toUpperCase() + action.slice(1) : action);
}

// Direct sends use the frozen preview. Large files require an independently
// verified Outlook draft. In both cases 202 alone never confirms success.
export function outlookSendConnector(
  delegated: Delegate<"send" | "upload">,
  request: typeof fetch = fetch,
): OutlookSendConnector {
  const call = mailboxCall("send", delegated, request);
  const upload = mailboxCall("upload", delegated, request);
  return {
    async send(target, content, expiresAt) {
      const response = await call(
        target,
        "/me/sendMail",
        {
          message: {
            ...plainText(content),
            internetMessageHeaders: [{ name: header, value: reference(target) }],
          },
        },
        expiresAt.getTime(),
      );
      await response.body?.cancel();
    },
    async sendPrepared(target, content, expiresAt, prepared) {
      const { details, bytes } = prepared;
      if (needsUpload(details) || (!details.selected.thread && !bytes.length)) throw new Error(failure);
      checkFiles(prepared);
      const files = details.files.map(({ name, contentType }, i) => attachment(name, contentType, bytes[i]!));
      const message = {
        ...plainText(content),
        internetMessageHeaders: [{ name: header, value: reference(target) }],
        ...(files.length ? { attachments: files } : {}),
      };
      const response = await call(target, endpoint(details, false), { message }, expiresAt.getTime());
      await response.body?.cancel();
    },
    async sendLarge(target, content, expiresAt, prepared, guard) {
      if (!needsUpload(prepared.details)) throw new Error(failure);
      checkFiles(prepared);
      const deadline = expiresAt.getTime();
      const path = endpoint(prepared.details, true);
      const message = {
        ...plainText(content),
        internetMessageHeaders: [{ name: header, value: reference(target) }],
      };
      await guard.check();
      const created = await upload(target, path, path === "/me/messages" ? message : { message }, deadline);
      if (created.status !== 201) throw new Error(failure);
      const draft = await created.json();
      const id = draft.id;
      const base = "/me/messages/" + segment(id);
      if (draft.isDraft !== true) throw new Error(failure);
      await guard.created(id);
      await uploadFiles(request, prepared, deadline, guard, (suffix, body) =>
        upload(target, base + "/attachments" + suffix, body, deadline),
      );
      const readVersion = async () => {
        const row = await (await call(target, base + "?$select=id,changeKey,isDraft")).json();
        if (row?.id !== id || row.isDraft !== true || !row.changeKey) throw new Error(failure);
        return row;
      };
      const version = await readVersion();
      const expected = expectedMail(prepared.details);
      const result = await readMessage(call, target, "staged", id, version.changeKey, expected);
      if (!result) throw new Error(failure);
      for (const sender of [result.message.from, result.message.sender]) {
        if (sender && addresses([sender])[0]!.toLowerCase() !== target.mailbox.toLowerCase())
          throw new Error(failure);
      }
      const saved = result.snapshot;
      if (
        !saved.isDraft ||
        !isDeepStrictEqual(expected, result.receipt) ||
        saved.content.subject !== content.subject ||
        saved.content.body.replaceAll("\r\n", "\n") !== content.body ||
        !isDeepStrictEqual(saved.content.to, content.to) ||
        !isDeepStrictEqual(saved.cc, content.cc ?? []) ||
        !isDeepStrictEqual(saved.bcc, content.bcc ?? [])
      )
        throw new Error(failure);
      // Re-open the assignment and the original sources after the upload.
      await guard.dispatch(id);
      const final = await readVersion();
      if (final.changeKey !== version.changeKey) throw new Error(failure);
      const response = await call(target, base + "/send", null, deadline, final["@odata.etag"]);
      await response.body?.cancel();
    },
    async readSentByOperation(target, attemptedAt, messageId, expected) {
      // Only inspect headers in Sent Items near dispatch. Never follow an
      // untrusted continuation or match by subject or recipient alone.
      const clockSkew = 5 * 60_000;
      const earliest = new Date(attemptedAt.getTime() - clockSkew);
      const query = new URLSearchParams({ $select: "id,changeKey,internetMessageHeaders" });
      let row;
      if (messageId) {
        row = await (await call(target, sentItems + "/" + segment(messageId) + "?" + query)).json();
        if (row?.id !== messageId || !matchesHeader(row, target)) return null;
      } else {
        query.set("$filter", "sentDateTime ge " + earliest.toISOString());
        query.set("$orderby", "sentDateTime asc");
        query.set("$top", "50");
        // Graph can accept a send before the Sent Items copy is visible.
        // Retry only an empty match on a recent operation. Each read checks
        // the live delegate. Never retry the write or infer a match.
        for (const wait of [0, 200, 500]) {
          if (wait && Date.now() - attemptedAt.getTime() > 5000) break;
          if (wait) await delay(wait);
          const list = await (await call(target, sentItems + "?" + query)).json();
          if (list?.["@odata.nextLink"] || !Array.isArray(list?.value)) return null;
          const matches = list.value.filter((item: { internetMessageHeaders?: unknown }) =>
            matchesHeader(item, target),
          );
          if (matches.length > 1) return null;
          if (matches.length) {
            row = matches[0];
            break;
          }
        }
        if (!row) return null;
      }
      const result = await readMessage(call, target, true, row.id, row.changeKey, expected);
      if (!result) return null;
      const { message, snapshot } = result;
      const sentAt = message.sentDateTime;
      if (
        typeof sentAt !== "string" ||
        !(Date.parse(sentAt) >= earliest.getTime()) ||
        Date.parse(sentAt) > Date.now() + clockSkew
      )
        return null;
      const [from, sender] = addresses([message.from, message.sender]);
      if (!from || !sender) return null;
      return { ...snapshot, sentAt, from, sender, ...(result.receipt ? { receipt: result.receipt } : {}) };
    },
  };
}
