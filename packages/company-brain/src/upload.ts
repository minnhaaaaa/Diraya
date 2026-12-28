import { fileProof, maxMailBytes, maxMailFiles, type PreparedMail } from "./mail.ts";

export type UploadGuard = {
  // Durable operation ownership and authorisation remain in the assignment service.
  created: (draftId: string) => Promise<void>;
  check: () => Promise<void>;
  dispatch: (draftId: string) => Promise<void>;
};

const unavailable = "Outlook upload unavailable";
const chunkSize = 10 * 320 * 1024;
const sessionThreshold = 3 * 1024 * 1024;

function expect(value: unknown): asserts value {
  if (!value) throw new Error(unavailable);
}

function nextRange(data: { nextExpectedRanges?: unknown }, start: number) {
  const ranges = data?.nextExpectedRanges;
  expect(
    Array.isArray(ranges) &&
      ranges.length === 1 &&
      (ranges[0] === String(start) || ranges[0] === start + "-"),
  );
}

export function checkFiles({ bytes, details }: PreparedMail) {
  expect(bytes.length === details.files.length && bytes.length <= maxMailFiles);
  let total = 0;
  for (const [i, data] of bytes.entries()) {
    const { name, contentType, sha256, size } = details.files[i]!;
    total += data.length;
    expect(
      size === data.length && total <= maxMailBytes && fileProof(name, contentType, data).sha256 === sha256,
    );
  }
}

export function attachment(name: string, contentType: string, data: Uint8Array) {
  return {
    "@odata.type": "#microsoft.graph.fileAttachment",
    name,
    contentType,
    contentBytes: Buffer.from(data).toString("base64"),
  };
}

// Session URLs are bearer capabilities. They stay in memory and receive neither
// the Graph token nor any cookies. Never follow redirects from an upload.
function destination(value: unknown) {
  expect(typeof value === "string");
  const url = new URL(value);
  expect(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      ["outlook.office.com", "outlook.office365.com"].includes(url.hostname) &&
      /^\/api\/v[12]\.0\/users\([^/]+\)\/messages\([^/]+\)\/attachmentsessions\([^/]+\)$/iu.test(
        url.pathname,
      ) &&
      !!url.searchParams.get("authtoken"),
  );
  return url;
}

export async function uploadFiles(
  request: typeof fetch,
  files: PreparedMail,
  deadline: number,
  guard: UploadGuard,
  post: (suffix: string, body: object) => Promise<Response>,
) {
  for (const [i, bytes] of files.bytes.entries()) {
    const { name, contentType, size } = files.details.files[i]!;
    await guard.check();
    expect(Date.now() < deadline);
    if (size < sessionThreshold) {
      const response = await post("", attachment(name, contentType, bytes));
      await response.body?.cancel();
      expect(response.status === 201);
      continue;
    }
    const session = await post("/createUploadSession", {
      AttachmentItem: { attachmentType: "file", name, size, contentType },
    });
    expect(session.status === 201);
    const data = await session.json();
    nextRange(data, 0);
    const url = destination(data.uploadUrl);
    let expiry = Math.min(deadline, Date.parse(data.expirationDateTime));
    for (let start = 0; start < size; ) {
      await guard.check();
      expect(Date.now() < expiry);
      const end = Math.min(start + chunkSize, size);
      const response = await request(url, {
        method: "PUT",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(end - start),
          "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + size,
        },
        body: Uint8Array.from(bytes.subarray(start, end)),
        signal: AbortSignal.timeout(60_000),
      });
      if (end === size) {
        await response.body?.cancel();
        expect(response.status === 201);
      } else {
        expect(response.status === 200);
        const step = await response.json();
        nextRange(step, end);
        if (step.expirationDateTime) expiry = Math.min(deadline, Date.parse(step.expirationDateTime));
      }
      start = end;
    }
  }
}
