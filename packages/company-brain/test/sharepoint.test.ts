import { test } from "node:test";
import assert from "node:assert/strict";
import { ExpiredCursor, sharePoint } from "../src/sharepoint.ts";

const scope = { tenant: "test", drive: "library" };
const host = "test.sharepoint.com";
const delta = "https://graph.microsoft.com/v1.0/drives/library/root/delta";
const auth = { service: async () => "service", delegated: async () => "reader" };
const file = { item: "item", etag: "version" };

test("delta accepts only changes in the approved drive and withdraws files that cease to be PDFs", async () => {
  const source = sharePoint(scope, host, auth, async (url) => {
    assert.equal(url, delta);
    return Response.json({
      value: [
        { id: "item", eTag: "version", file: { mimeType: "application/pdf" } },
        { id: "gone", deleted: {} },
        { id: "changed", file: { mimeType: "text/plain" } },
      ],
      "@odata.nextLink": delta + "?page=2",
    });
  });
  assert.deepEqual(await source.changes(null), {
    more: true,
    cursor: delta + "?page=2",
    changes: [file, { item: "gone", deleted: true }, { item: "changed", deleted: true }],
  });
  await assert.rejects(source.changes("https://example.org/"), /delta link/);
  const expired = sharePoint(scope, host, auth, async () => new Response(null, { status: 410 }));
  await assert.rejects(expired.changes(delta), ExpiredCursor);
});

test("use a separate delegated grant per reader and never send the Graph bearer on download redirects", async () => {
  let downloads = 0;
  const source = sharePoint(scope, host, auth, async (url, init) => {
    const header = new Headers(init?.headers).get("authorization");
    if (String(url).startsWith("https://" + host)) {
      downloads++;
      assert.equal(header, null);
      return new Response("pdf");
    }
    if (header === "Bearer reader") return new Response(null, { status: 403 });
    assert.equal(header, "Bearer service");
    if (String(url).endsWith("/content")) return Response.redirect("https://" + host + "/download");
    return Response.json({
      id: "item",
      file: {},
      name: "a.pdf",
      eTag: "version",
      webUrl: "https://" + host + "/a.pdf",
    });
  });
  assert.equal(await source.inspect(file, "member"), null);
  assert.equal(await source.download({ ...file, etag: "old" }), null);
  assert.equal((await source.download(file))?.length, 3);
  assert.equal(downloads, 1);
});

test("a selected PDF for mail uses the employee's own grant and respects the remaining attachment budget", async () => {
  let reads = 0;
  const source = sharePoint(
    scope,
    host,
    {
      service: async () => assert.fail("mail must never use an indexing grant"),
      delegated: async (_, reader) => {
        assert.equal(reader, "member");
        return "employee";
      },
    },
    async (url, init) => {
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer employee");
      if (String(url).endsWith("/content")) {
        reads++;
        return new Response("%PDF-12");
      }
      return Response.json({
        id: "item",
        file: {},
        name: "a.pdf",
        eTag: "version",
        webUrl: "https://" + host + "/a.pdf",
      });
    },
  );
  assert.equal(await source.download(file, { reader: "", limit: 7 }), null);
  await assert.rejects(source.download(file, { reader: "member", limit: 6 }), /size limit/);
  assert.equal((await source.download(file, { reader: "member", limit: 7 }))?.length, 7);
  assert.equal(reads, 2);
});
