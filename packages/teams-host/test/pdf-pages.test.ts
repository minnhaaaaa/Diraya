import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { enrolments } from "../../company-brain/src/enrolment.ts";
import { pdfPages, pdfRedirect } from "../../company-brain/src/pdf-pages.ts";
import { resultReply } from "../src/chat.ts";
import { answerReply, chatLines } from "../src/replies.ts";

const origin = "https://app.example";
const library = { drive: "library", host: "organisation.sharepoint.com" };
const tenant = randomUUID();
const key = randomBytes(32).toString("base64url");
function vault(id = tenant, version = 1) {
  return enrolments({
    async query() { throw new Error("Unexpected database query"); },
    async transaction() { throw new Error("Unexpected database transaction"); },
  }, key, 2).sourceVault({ tenant: id, version });
}
const pages = pdfPages(origin, tenant, library, vault());
const document = "https://" + library.host + "/sites/qa/Dossiers%20%26%20%23/%D9%85.PDF";

test("private and shared PDF citations survive Teams tracking, restart and browser redirect", async () => {
  const page = {
    title: "Guide.PDF", url: document + "?web=1", page: 27,
    version: "v2", partial: false, quote: "Passage",
  };
  const shared = answerReply({ status: "answered", claims: [{ statement: "Claim", citation: page }] }, "ar", pages.link);
  const privateAnswer = resultReply({
    contentType: "application/vnd.microsoft.card.adaptive",
    content: { type: "AdaptiveCard", version: "1.2", lang: "en", rtl: false,
      body: [{ type: "RichTextBlock", inlines: [{ type: "TextRun", text: "Guide.PDF · Page 27",
        selectAction: { type: "Action.OpenUrl", url: page.url + "#page=27" } }] }] },
  }, pages.link);
  for (const reply of [privateAnswer, shared]) {
    assert.ok("text" in reply && reply.textFormat === "xml");
    const href = /href="([^"]+)"/.exec(reply.text)?.[1];
    assert.ok(href?.startsWith(origin + "/api/pdf/" + tenant + "/"));
    assert.doesNotMatch(href!, /#|\?|sharepoint|Dossiers/);
    const afterRestart = pdfPages(origin, tenant, library, vault());
    const response = await pdfRedirect(new Request(href + "?TeamsCID=123&url=https://other.example&page=1"),
      async (id, ticket) => id === tenant ? afterRestart.resolve(ticket, 7) : undefined);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Location"), document + "#page=27");
  }
});

test("PDF tickets are scoped to the app, tenant, consent version and approved library", async () => {
  const href = pages.link(new URL(document + "?authkey=discard#page=2"))!;
  const token = href.split("/").at(-1)!;
  assert.equal(pages.resolve(token, null), document + "#page=2");
  assert.equal(pages.resolve(token, 0), undefined);
  const changed = (token[0] === "Z" ? "A" : "Z") + token.slice(1);
  for (const invalid of [changed, "", "https://outside.example", token + "=", "z".repeat(8193)])
    assert.equal(pages.resolve(invalid, 7), undefined);
  for (const other of [
    pdfPages("https://other.example", tenant, library, vault()),
    pdfPages(origin, tenant, library, vault(randomUUID())),
    pdfPages(origin, tenant, library, vault(tenant, 2)),
    pdfPages(origin, tenant, { ...library, drive: "other" }, vault()),
    pdfPages(origin, tenant, { ...library, host: "other.sharepoint.com" }, vault()),
  ]) assert.equal(other.resolve(token, 7), undefined);
  const revoked = await pdfRedirect(new Request(href), async () => undefined);
  assert.equal(revoked.status, 404);
  assert.equal(revoked.headers.get("Location"), null);
});

test("PDF links refuse untrusted hosts and invalid pages while Teams message links stay unchanged", () => {
  for (const invalid of [
    document.replace("https:", "http:") + "#page=1",
    document.replace(library.host, library.host + ".other.example") + "#page=1",
    document.replace(library.host, "actor@" + library.host) + "#page=1",
    document + "#page=0", document + "#page=7&url=https://other.example",
  ]) assert.equal(pages.link(new URL(invalid)), null);
  const message = [{ label: "Teams", url: "https://teams.microsoft.com/l/message/thread/id?context=1&test=2" }];
  assert.deepEqual(chatLines(message, pages.link), chatLines(message));
});
