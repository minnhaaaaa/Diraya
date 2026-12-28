import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { DraftContent } from "./drafts.ts";
import type { MessageReader } from "./messages.ts";
import type { Database, SQL } from "./db.ts";
import type { Turn } from "./runs.ts";
import type { Library, Policy } from "./types.ts";
import { selection } from "./sources.ts";

type Parent = Readonly<{ message: string; version: string }>;
export type MailFile =
  | (Parent & { source: "outlook"; attachment: string })
  | { source: "sharepoint"; drive: string; item: string; version: string };
export type MailSelection = Readonly<{
  thread?: Parent & { kind: "reply" | "replyAll" | "forward" };
  attachments?: readonly MailFile[];
}>;
export type FileProof = { name: string; contentType: string; size: number; sha256: string };
export type MailDetails = {
  selected: MailSelection;
  files: FileProof[];
  original?: {
    subject: string;
    from: string;
    sentAt: string;
    internetId: string;
    hasFiles: boolean;
    digest: string;
  };
  outlookRevision?: string;
  sharepointRevision?: string;
};
export type PreparedMail = { details: MailDetails; bytes: Uint8Array[] };
export type MailSources = { messages?: MessageReader; libraries: Library[]; authorize: Policy };
export type MailReceipt = { kind: "new" | "reply" | "replyAll" | "forward"; count: number; digest: string };

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Email source unavailable. Check the original message, files and permissions.");
}
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const clean = (s: unknown): s is string =>
  typeof s === "string" && !!s.trim() && !/[\p{Bidi_Control}\x00-\x1f\x7f\u2028\u2029]/u.test(s);
const exact = (value: object, keys: string) => Object.keys(value).sort().join(",") === keys;

// The authenticated host supplies only versioned references. Never accept a URL,
// MIME payload, file name, source body or recipient from the planner.
export function mailSelection(value?: MailSelection): MailSelection | undefined {
  if (value === undefined) return;
  check(
    value &&
      typeof value === "object" &&
      Object.keys(value).every((k) => k === "thread" || k === "attachments"),
  );
  const { thread, attachments = [] } = value;
  check(Array.isArray(attachments) && (thread || attachments.length) && attachments.length <= maxMailFiles);
  if (thread !== undefined)
    check(
      thread &&
        exact(thread, "kind,message,version") &&
        (thread.kind === "reply" || thread.kind === "replyAll" || thread.kind === "forward") &&
        clean(thread.message) &&
        clean(thread.version),
    );
  const files = attachments.map((file: MailFile) => {
    check(file && clean(file.version));
    if (file.source === "outlook") {
      check(
        exact(file, "attachment,message,source,version") && clean(file.message) && clean(file.attachment),
      );
    } else
      check(
        file.source === "sharepoint" &&
          exact(file, "drive,item,source,version") &&
          clean(file.drive) &&
          clean(file.item),
      );
    return Object.freeze({ ...file });
  });
  return Object.freeze({
    ...(thread ? { thread: Object.freeze({ ...thread }) } : {}),
    attachments: Object.freeze(files),
  });
}

// Leave room for base64 and JSON within the single-request path.
export const directMailBytes = 2_800_000;
// Bound the entire message, even when it contains multiple files.
export const maxMailBytes = 150 * 1024 * 1024;
export function needsUpload(details: MailDetails) {
  return details.files.reduce((sum, file) => sum + file.size, 0) > directMailBytes;
}
export const maxMailFiles = 10;

// Limit the encoded Graph response before parsing. Some attachment types can
// be much larger than the maximum we can send in a single request.
async function limited(response: Response, limit: number) {
  check(response.status === 200 && response.body && limit > 0);
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel();
    check(false);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    check(total <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}
export function fileProof(name: string, contentType: string, data: Uint8Array): FileProof {
  check(clean(name) && name.trim() === name && !/[\\/]/u.test(name) && !/^\.+$/u.test(name));
  check(typeof contentType === "string" && /^[\w.+-]+\/[\w.+-]+$/u.test(contentType));
  check(data instanceof Uint8Array && data.length > 0 && data.length <= maxMailBytes);
  return { name, contentType: contentType.toLowerCase(), size: data.length, sha256: hash(data) };
}

export async function graphFile(
  metadata: Response,
  id: string,
  remaining: number,
  raw: () => Promise<Response>,
) {
  const record = JSON.parse(
    (await limited(metadata, Math.ceil(Math.min(directMailBytes, remaining) / 3) * 4 + 65536)).toString(
      "utf8",
    ),
  );
  check(
    record?.id === id &&
      record["@odata.type"] === "#microsoft.graph.fileAttachment" &&
      record.isInline === false,
  );
  if (record.contentBytes === undefined) {
    check(Number.isSafeInteger(record.size) && record.size > 0 && record.size <= remaining);
    const bytes = await limited(await raw(), record.size);
    check(bytes.length === record.size);
    return { proof: fileProof(record.name, record.contentType, bytes), bytes };
  }
  check(
    typeof record.contentBytes === "string" &&
      record.contentBytes.length <= Math.ceil(Math.min(directMailBytes, remaining) / 3) * 4,
  );
  const bytes = Buffer.from(record.contentBytes, "base64");
  check(
    bytes.toString("base64") === record.contentBytes &&
      bytes.length <= Math.min(directMailBytes, remaining) &&
      (record.size === undefined || record.size === bytes.length),
  );
  return { proof: fileProof(record.name, record.contentType, bytes), bytes };
}

export function mailReceipt(kind: MailReceipt["kind"], files: FileProof[], replyId?: string): MailReceipt {
  // Exchange can reorder attachments. Match the entire multiset, including duplicates.
  const proofs = files.map((f) => JSON.stringify([f.name, f.contentType, f.size, f.sha256])).sort();
  return { kind, count: files.length, digest: hash(JSON.stringify([kind, proofs, replyId])) };
}

export function expectedMail(details: MailDetails) {
  const kind = details.selected.thread?.kind ?? "new";
  return mailReceipt(
    kind,
    details.files,
    kind === "reply" || kind === "replyAll" ? details.original?.internetId : undefined,
  );
}

export async function lockMail(tx: SQL, tenant: string, details: MailDetails) {
  if (details.sharepointRevision !== undefined)
    check((await selection(tx, tenant, "sharepoint")).revision === details.sharepointRevision);
}

function graphAddresses(list: unknown): string[] {
  check(Array.isArray(list));
  return list.map((item) => {
    const address = item?.emailAddress?.address;
    check(clean(address));
    return address;
  });
}

function includesAddresses(expected: readonly string[], actual: readonly string[]) {
  const confirmed = new Set(actual.map((address) => address.toLowerCase()));
  return expected.every((address) => confirmed.has(address.toLowerCase()));
}

// The verified host can use this when preparing the recipient list. The server
// derives it again from Outlook. Neither side reads the original BCC list.
export function replyAllRecipients(
  mailbox: string,
  primary: readonly string[],
  to: readonly string[],
  cc: readonly string[],
) {
  const seen = new Set([mailbox.toLowerCase()]);
  function take(address: string) {
    check(clean(address));
    const key = address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  const recipients = [...primary, ...to].filter(take);
  const copies = cc.filter(take);
  if (!recipients.length && copies.length) recipients.push(copies.shift()!);
  check(recipients.length);
  return { to: recipients, cc: copies };
}

export async function prepareMail(
  db: Database,
  tenant: string,
  sources: MailSources,
  turn: Turn,
  resource: string,
  mailbox: string,
  selected: MailSelection,
  content: DraftContent,
  permit: () => Promise<boolean>,
  previous?: MailDetails,
) {
  const { request } = turn;
  const { thread, attachments = [] } = selected;
  const details: MailDetails = { selected, files: [] };
  const bytes: Uint8Array[] = [];
  let remaining = maxMailBytes;
  async function guard() {
    await turn.check();
    check(
      request.audience.length === 1 && request.actor === request.audience[0] && (await permit()) === true,
    );
  }
  async function read(parent: Parent, part: Parameters<MessageReader["selectedMail"]>[4]) {
    check(sources.messages);
    const { record, stamp } = await sources.messages.selectedMail(
      request,
      guard,
      resource,
      parent.message,
      part,
    );
    if (details.outlookRevision) check(stamp === details.outlookRevision);
    details.outlookRevision = stamp;
    if (part === "metadata" || part === "forward" || part === "replyAll")
      check(record?.id === parent.message && record.changeKey === parent.version && record.isDraft === false);
    return record;
  }
  await guard();
  for (const file of attachments) {
    let data: Uint8Array;
    let proof: FileProof;
    if (file.source === "outlook") {
      await read(file, "metadata");
      const item = await read(file, { attachment: file.attachment, remaining });
      proof = item.proof;
      data = item.bytes;
      await read(file, "metadata");
    } else {
      const library = sources.libraries.find((l) => l.tenant === tenant && l.drive === file.drive);
      check(library);
      const ref = { item: file.item, etag: file.version };
      const inspect = async () => {
        await guard();
        const scope = { tenant, drive: file.drive };
        const enabled = await selection(db, tenant, "sharepoint");
        check(
          enabled.resources.includes(file.drive) &&
            (await sources.authorize(scope, "read", request)) === true,
        );
        if (details.sharepointRevision !== undefined) check(details.sharepointRevision === enabled.revision);
        details.sharepointRevision = enabled.revision;
        const info = await library.inspect(ref, request.actor);
        check(info && clean(info.title) && /\.pdf$/iu.test(info.title));
        return info.title;
      };
      const name = await inspect();
      const pdf = await library.download(ref, { reader: request.actor, limit: remaining });
      check(
        pdf &&
          pdf.length <= remaining &&
          Buffer.from(pdf.subarray(0, 5)).toString() === "%PDF-" &&
          (await inspect()) === name,
      );
      data = pdf;
      proof = fileProof(name, "application/pdf", data);
    }
    check(await turn.allowed(proof.name));
    check(!details.files.some((f) => f.name.toLowerCase() === proof.name.toLowerCase()));
    details.files.push(proof);
    bytes.push(data);
    remaining -= data.length;
  }
  let { subject, body } = content;
  if (thread) {
    const forward = thread.kind === "forward";
    const source = await read(
      thread,
      forward ? "forward" : thread.kind === "replyAll" ? "replyAll" : "metadata",
    );
    const from = source.from?.emailAddress?.address;
    check(
      clean(from) &&
        clean(source.subject) &&
        clean(source.internetMessageId) &&
        clean(source.sentDateTime) &&
        Number.isFinite(Date.parse(source.sentDateTime)),
    );
    for (const field of [from, source.subject, source.sentDateTime]) check(await turn.allowed(field));
    let hasFiles = false;
    let original = "";
    if (forward) {
      check(source.body?.contentType?.toLowerCase() === "text" && typeof source.body.content === "string");
      original = source.body.content.replaceAll("\r\n", "\n");
      check(original.trim() && (await turn.allowed(original)));
      const list = await read(thread, "files");
      check(Array.isArray(list?.value));
      hasFiles = source.hasAttachments !== false || list.value.length > 0 || !!list["@odata.nextLink"];
      await read(thread, "metadata");
      if (!previous) {
        subject = "FW: " + source.subject;
        body +=
          "\n\n---------- Forwarded message ----------\nFrom: " +
          from +
          "\nSent: " +
          source.sentDateTime +
          "\nSubject: " +
          source.subject +
          "\n\n" +
          original;
      }
    } else {
      check(Array.isArray(source.replyTo));
      const primary = source.replyTo.length ? graphAddresses(source.replyTo) : [from];
      if (thread.kind === "replyAll") {
        const visible = replyAllRecipients(
          mailbox,
          primary,
          graphAddresses(source.toRecipients),
          graphAddresses(source.ccRecipients),
        );
        // An employee can explicitly add copies. The original visible audience
        // must still be present in the right roles and unchanged on recheck.
        check(
          visible.to.length === content.to.length &&
            includesAddresses(visible.to, content.to) &&
            includesAddresses(visible.cc, content.cc ?? []),
        );
        original = JSON.stringify(visible);
      } else
        check(
          primary.length === content.to.length &&
            primary.every((address, i) => address.toLowerCase() === content.to[i]!.toLowerCase()),
        );
      if (!previous) subject = /^re:/iu.test(source.subject) ? source.subject : "RE: " + source.subject;
    }
    details.original = {
      from,
      subject: source.subject,
      sentAt: source.sentDateTime,
      internetId: source.internetMessageId,
      hasFiles,
      digest: hash(original),
    };
  }
  await guard();
  if (previous) check(isDeepStrictEqual(details, previous));
  return { content: { ...content, subject, body }, prepared: { details, bytes } };
}
