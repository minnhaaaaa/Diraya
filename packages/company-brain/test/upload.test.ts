import assert from "node:assert/strict";
import { test } from "node:test";
import { graphFile, fileProof, maxMailBytes, directMailBytes, needsUpload } from "../src/mail.ts";
import { uploadFiles } from "../src/upload.ts";

test("Outlook file metadata bounds the raw attachment stream before it can be sent", async () => {
  const bytes = Buffer.alloc(3_500_000, 27);
  const metadata = (size: number) =>
    Response.json({
      id: "file",
      "@odata.type": "#microsoft.graph.fileAttachment",
      size,
      name: "evidence.txt",
      contentType: "text/plain",
      isInline: false,
    });
  let reads = 0;
  const raw = async () => {
    reads++;
    return new Response(bytes);
  };
  for (const size of [0, -1, 1.5, maxMailBytes + 1])
    await assert.rejects(graphFile(metadata(size), "file", maxMailBytes, raw));
  await assert.rejects(graphFile(metadata(bytes.length), "file", bytes.length - 1, raw));
  assert.equal(reads, 0);
  await assert.rejects(graphFile(metadata(bytes.length - 1), "file", maxMailBytes, raw));
  await assert.rejects(graphFile(metadata(bytes.length + 1), "file", maxMailBytes, raw));
  const result = await graphFile(metadata(bytes.length), "file", maxMailBytes, raw);
  assert.deepEqual(result.proof, fileProof("evidence.txt", "text/plain", bytes));
  assert.equal(reads, 3);
});

test("multiple small files crossing the direct send limit stage individually without a chunk session", async () => {
  const bytes = [Buffer.alloc(directMailBytes), Buffer.from("1")];
  const files = bytes.map((b, i) => fileProof("file" + i, "text/plain", b));
  assert.equal(needsUpload({ selected: {}, files: files.slice(0, 1) }), false);
  const details = { selected: {}, files };
  assert.equal(needsUpload(details), true);
  let count = 0;
  const nop = async () => {};
  const guard = { check: nop, created: nop, dispatch: nop };
  const post = async (suffix: string, body: object) => {
    assert.equal(suffix, "");
    assert.ok("contentBytes" in body);
    assert.equal(body.contentBytes, bytes[count++]!.toString("base64"));
    return new Response(null, { status: 201 });
  };
  const never = async () => assert.fail("unexpected session transfer");
  await assert.rejects(uploadFiles(never, { details, bytes }, 0, guard, post));
  assert.equal(count, 0);
  await uploadFiles(never, { details, bytes }, Date.now() + 60_000, guard, post);
  assert.equal(count, 2);
});
