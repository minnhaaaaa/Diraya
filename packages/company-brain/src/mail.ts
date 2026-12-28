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
  thread?: Parent & { kind: "reply" | "forward" };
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
export type MailReceipt = { kind: "new" | "reply" | "forward"; count: number; digest: string };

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
        (thread.kind === "reply" || thread.kind === "forward") &&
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
export const maxMailBytes = 2_800_000;
export const maxMailFiles = 10;

// Limit the encoded Graph response before parsing. Some attachment types can
// be much larger than the maximum we can send in a single request.
export async function attachmentRecord(response: Response, remaining: number) {
  const limit = Math.ceil(remaining / 3) * 4 + 64 * 1024;
  check(response.status === 200 && response.body && remaining > 0);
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
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function fileProof(name: string, contentType: string, data: Uint8Array): FileProof {
  check(clean(name) && name.trim() === name && !/[\\/]/u.test(name) && !/^\.+$/u.test(name));
  check(typeof contentType === "string" && /^[\w.+-]+\/[\w.+-]+$/u.test(contentType));
  check(data instanceof Uint8Array && data.length > 0 && data.length <= maxMailBytes);
  return { name, contentType: contentType.toLowerCase(), size: data.length, sha256: hash(data) };
}

export function graphFile(record: any, remaining: number) {
  check(
    record?.["@odata.type"] === "#microsoft.graph.fileAttachment" &&
      record.isInline === false &&
      typeof record.contentBytes === "string" &&
      record.contentBytes.length <= Math.ceil(remaining / 3) * 4,
  );
  const bytes = Buffer.from(record.contentBytes, "base64");
  check(bytes.toString("base64") === record.contentBytes && bytes.length <= remaining);
  return { proof: fileProof(record.name, record.contentType, bytes), bytes };
}

export function mailReceipt(kind: MailReceipt["kind"], files: FileProof[], replyId?: string): MailReceipt {
  // Exchange can reorder attachments. Match the entire multiset, including duplicates.
  const proofs = files.map((f) => JSON.stringify([f.name, f.contentType, f.size, f.sha256])).sort();
  return { kind, count: files.length, digest: hash(JSON.stringify([kind, proofs, replyId])) };
}

export function expectedMail(details: MailDetails) {
  const kind = details.selected.thread?.kind ?? "new";
  return mailReceipt(kind, details.files, kind === "reply" ? details.original?.internetId : undefined);
}

export async function lockMail(tx: SQL, tenant: string, details: MailDetails) {
  if (details.sharepointRevision !== undefined)
    check((await selection(tx, tenant, "sharepoint")).revision === details.sharepointRevision);
}

export async function prepareMail(
  db: Database,
  tenant: string,
  sources: MailSources,
  turn: Turn,
  resource: string,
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
    if (part === "metadata" || part === "forward")
      check(record?.id === parent.message && record.changeKey === parent.version && record.isDraft === false);
    return record;
  }
  await guard();
  for (const file of attachments) {
    let data: Uint8Array;
    let proof: FileProof;
    if (file.source === "outlook") {
      await read(file, "metadata");
      const row = await read(file, { attachment: file.attachment, remaining });
      check(row?.id === file.attachment);
      const item = graphFile(row, remaining);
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
      const pdf = await library.download(ref);
      check(
        pdf &&
          pdf.length <= remaining &&
          Buffer.from(pdf.subarray(0, 5)).toString() === "%PDF-" &&
          (await inspect()) === name,
      );
      data = Uint8Array.from(pdf);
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
    const source = await read(thread, forward ? "forward" : "metadata");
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
      const addresses = source.replyTo.length
        ? source.replyTo.map((r: any) => r?.emailAddress?.address)
        : [from];
      check(
        addresses.length === content.to.length &&
          addresses.every(
            (address: unknown, i: number) =>
              clean(address) && address.toLowerCase() === content.to[i]!.toLowerCase(),
          ),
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
