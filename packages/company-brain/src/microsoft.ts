import { createHash } from "node:crypto";
import {
  attachmentRecord,
  fileProof,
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

export async function graphCall(request: typeof fetch, token: string, path: string, body?: object) {
  if (!token || /[^\x21-\x7e]/u.test(token)) throw new Error(failure);
  const response = await request(root + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(path.startsWith("/me/messages") || path.startsWith("/me/mailFolders/")
        ? { Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
        : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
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

function mailboxCall<P extends "create" | "send">(phase: P, delegated: Delegate<P>, request: typeof fetch) {
  return async function call(target: DraftTarget, path: string, body?: object, deadline?: number) {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(target.operation)) throw new Error(failure);
    const grant = await delegated(Object.freeze({ ...target }), body ? phase : "verify");
    if (
      !grant ||
      grant.tenant !== target.tenant ||
      grant.actor !== target.actor ||
      grant.mailbox !== target.mailbox
    )
      throw new Error(failure);
    // Refreshing a delegated token can outlast the employee’s approval.
    if (phase === "send" && body && !(deadline && deadline > Date.now())) throw new Error(failure);
    return graphCall(request, grant.token, path, body);
  };
}

function plainText(content: DraftContent) {
  return {
    subject: content.subject,
    body: { contentType: "Text", content: content.body },
    toRecipients: content.to.map((address) => ({ emailAddress: { address } })),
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
  sent: boolean,
  id: string,
  version: string,
  expected?: MailReceipt,
) {
  const path = (sent ? sentItems : "/me/messages") + "/" + segment(id);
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
      const part = await attachmentRecord(await call(target, filePath + "/" + segment(row?.id)), remaining);
      if (part?.id !== row.id) return null;
      seen.add(row.id);
      const { proof } = graphFile(part, remaining);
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
    if (expected.kind === "reply" ? typeof parent === "string" && !!parent : !parents.length)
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

// Send the frozen preview directly. A mutable draft could change between a
// check and a send-by-ID. A 202 is only acceptance, never a verified result.
export function outlookSendConnector(
  delegated: Delegate<"send">,
  request: typeof fetch = fetch,
): OutlookSendConnector {
  const call = mailboxCall("send", delegated, request);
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
      const { thread } = details.selected;
      if (
        details.files.length !== bytes.length ||
        (!thread && !bytes.length) ||
        bytes.length > maxMailFiles ||
        bytes.reduce((total, data) => total + data.byteLength, 0) > maxMailBytes
      )
        throw new Error(failure);
      const files = details.files.map(({ name, contentType, sha256 }, i) => {
        const data = bytes[i]!;
        if (fileProof(name, contentType, data).sha256 !== sha256) throw new Error(failure);
        return {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name,
          contentType,
          contentBytes: Buffer.from(data).toString("base64"),
        };
      });
      const message = {
        ...plainText(content),
        internetMessageHeaders: [{ name: header, value: reference(target) }],
        ...(files.length ? { attachments: files } : {}),
      };
      let path = "/me/sendMail";
      if (thread) {
        if (!details.original) throw new Error(failure);
        const base = "/me/messages/" + segment(thread.message);
        // The native forward action can carry original attachments implicitly.
        // When any are present, submit the reviewed quote and selected files only.
        if (thread.kind === "reply") path = base + "/reply";
        else if (!details.original.hasFiles) path = base + "/forward";
      }
      const response = await call(target, path, { message }, expiresAt.getTime());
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
        const list = await (await call(target, sentItems + "?" + query)).json();
        if (list?.["@odata.nextLink"] || !Array.isArray(list?.value)) return null;
        const matches = list.value.filter((item: { internetMessageHeaders?: unknown }) =>
          matchesHeader(item, target),
        );
        if (matches.length !== 1) return null;
        row = matches[0];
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
