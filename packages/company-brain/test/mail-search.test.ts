import assert from "node:assert/strict";
import { test } from "node:test";
import { directMessageClaim, personalMessages } from "../src/messages.ts";
import { openingIntent } from "../src/intake.ts";
import { requestedSource } from "../src/planning.ts";
import type { Database } from "../src/db.ts";
import type { EmployeeGrant } from "../src/connected.ts";
import { semanticScores } from "../src/ranking.ts";
import { rankRecentMail, mailCandidates, mailboxPath, mailWindow } from "../src/mail-search.ts";

const tenant = "test", actor = "reader";
const request = { actor, audience: [actor], assignment: "work", assignmentRevision: "1", purpose: "answer" };
const db = { async query() { return { rows: [{ resources: ["me"], revision: "1" }] }; } } as unknown as Database;
const base = { intent: "question", query: "shipment", parts: [], when: "recent", details: "sentMail" };
const check = async () => {};
const question = "What date did I give Noor for the shipment?";
const sent = "Shipping starts on Friday.";
const stamp = "2026-12-01T13:44:00Z";
const grant: EmployeeGrant = { tenant, actor, revision: "r1", resources: ["me"], token: "mine" };
const ids = Array.from({ length: mailWindow }, (_, i) => "mail" + i);
const wanted = ids.at(-1)!;
const scope = { mailFolder: "sent", query: "shipment" } as const;
const author = (id: string) => id === wanted ? "Noor" : "Someone";
const addresses = (id: string) => [{ emailAddress: { name: author(id), address: id + "@example.org" } }];

test("the interpreter restricts sent and inbox questions in both languages without sending folder names as queries", () => {
  for (const source of ["outlook", "gmail"]) {
    const parsed = openingIntent(question, { ...base, source }).parsed!;
    assert.equal(parsed.interpretation.lookup?.mailFolder, "sent");
    assert.equal(requestedSource(parsed)?.query, "shipment");
    const latest = openingIntent("شو آخر رسالة في الوارد؟", { ...base, source, query: "", details: "inboxMail" }).parsed!;
    assert.equal(latest.interpretation.lookup?.mailFolder, "inbox");
    assert.equal(latest.interpretation.lookup?.query, undefined);
    assert.equal(requestedSource(latest)?.query, "inbox");
    assert.throws(() => openingIntent(question, { ...base, source, query: "in:trash" }));
    assert.throws(() => openingIntent(question, { ...base, source, query: "unrelated" }));
  }
  assert.throws(() => openingIntent(question, { ...base, source: "teams" }));
  assert.throws(() => mailboxPath("../messages"));
  assert.deepEqual(mailCandidates([{ id: "b" }, { id: "b" }, { id: "a" }], "", ""), ["b", "a"]);
  assert.throws(() => mailCandidates([...ids, "over"].map(id => ({ id })), question, ""));
  const rows = ids.map(id => ({ id, participants: author(id), subject: "shipment" }));
  assert.deepEqual(mailCandidates(rows, "what about shipment", "shipment"), ids.slice(0, 6));
  assert.deepEqual(mailCandidates(rows, question, ""), [wanted, ...ids.slice(0, 5)]);
  const tied = rows.map((row, i) => i === 0 ? { ...row, participants: author(wanted) } : row);
  assert.deepEqual(mailCandidates(tied, question, "shipment"), [ids[0], wanted, ...ids.slice(1, 5)]);
});

test("Outlook reopens only the ranked Sent Items, preserves the folder and withholds changes", async () => {
  const bodies: string[] = [];
  let version = "one", inbox = false, granted = true;
  const reader = personalMessages(db, tenant, {
    delegated: async () => granted ? grant : null,
    request: async (input, init) => {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer mine");
      const url = new URL(String(input));
      const folder = "/v1.0/me/mailFolders/" + (inbox ? "inbox" : "sentitems") + "/messages";
      if (url.pathname === folder) {
        assert.equal(url.searchParams.get("$search"), inbox ? null : '"shipment"');
        assert.equal(url.searchParams.get("$orderby"), inbox ? "receivedDateTime desc" : null);
        assert.equal(url.searchParams.get("$top"), String(mailWindow));
        assert.doesNotMatch(url.searchParams.get("$select")!, /\bbody\b|bccRecipients/i);
        const value = ids.map(id => ({ id, subject: "shipment", isDraft: id === "mail0",
          toRecipients: addresses(id), from: addresses(id)[0], bodyPreview: "Never evidence." }));
        return Response.json({ value });
      }
      assert.ok(url.pathname.startsWith(folder + "/"));
      const id = url.pathname.slice(folder.length + 1);
      bodies.push(id);
      return Response.json({ id, subject: "shipment", changeKey: version, isDraft: false,
        webLink: "https://outlook.office.com/mail/" + id, hasAttachments: false,
        ...(inbox ? { receivedDateTime: stamp, from: addresses(id)[0] } : { sentDateTime: stamp, toRecipients: addresses(id) }),
        bccRecipients: addresses("secret"), body: { contentType: "text", content: id === wanted ? sent : "Other request." } });
    },
  }, async () => true);
  const stampKey = (await reader.available("outlook", request, check))!;
  const pages = await reader.search("outlook", request, check, "shipment", stampKey, false, { source: "outlook", ...scope }, false, question);
  assert.equal(pages.size, 1);
  assert.deepEqual(bodies, [wanted]);
  const [key, page] = [...pages][0]!;
  assert.match(page.quote, /Sent to Noor/);
  assert.doesNotMatch(page.quote, /Never evidence|secret/);
  assert.equal(directMessageClaim(question, page)?.statement, sent);
  const quote = page.quote.replace(sent, "  Shipping starts on Friday at 10:30.\r\n\r\n");
  assert.deepEqual(directMessageClaim(question, { ...page, quote }), {
    statement: "Shipping starts on Friday at 10:30.", evidence: 1, quote,
  });
  // No first-line shortcut when more content follows.
  assert.equal(directMessageClaim(question, { ...page, quote: quote + "Subject to confirmation." }), undefined);
  assert.equal(directMessageClaim(question, { ...page, quote, partial: true }), undefined);
  assert.equal(directMessageClaim(question, { ...page, partial: true }), undefined);
  assert.equal(directMessageClaim(question, { ...page, attachment: true }), undefined);
  const refresh = () => reader.reopen(request, [key], check, ["outlook"]);
  assert.deepEqual((await refresh()).get(key), page);
  version = "two";
  await assert.rejects(refresh());
  granted = false;
  const before = bodies.length;
  await assert.rejects(refresh());
  assert.equal(bodies.length, before);
  inbox = granted = true;
  const incoming = await reader.search("outlook", request, check, "inbox", stampKey, false,
    { source: "outlook", mailFolder: "inbox" }, false, "latest email in my inbox");
  assert.match([...incoming.values()][0]!.quote, /Inbox from/);
});

test("Gmail ranks a bounded metadata batch, rejects drafts, invalid batches, label moves and revoked access", async () => {
  let active = true, moved = false, fail = "", batches = 0;
  const opened: string[] = [];
  const root = "/gmail/v1/users/me/messages";
  const details = (id: string) => ({
    id, labelIds: moved ? ["INBOX"] : id === "mail0" ? ["DRAFT", "SENT"] : ["SENT"],
    payload: { headers: [{ name: "Subject", value: "shipment" }, { name: "To", value: author(id) },
      { name: "Date", value: stamp }], mimeType: "text/plain" },
  });
  const reader = personalMessages(db, tenant, undefined, async () => true, { gmail: {
    delegated: async () => active ? { ...grant, subject: "mailOwner" } : null,
    request: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, "https://gmail.googleapis.com");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer mine");
      assert.equal(init?.redirect, "error");
      if (url.pathname === root) {
        assert.equal(url.searchParams.get("q"), '"shipment"');
        assert.equal(url.searchParams.get("labelIds"), "SENT");
        assert.equal(url.searchParams.get("includeSpamTrash"), "false");
        return Response.json({ messages: ids.map(id => ({ id })) });
      }
      if (url.pathname === "/batch/gmail/v1") {
        batches++;
        assert.equal(init?.method, "POST");
        assert.match(String(init?.body), /metadataHeaders=Subject&metadataHeaders=To/);
        assert.doesNotMatch(String(init?.body), /format=full|Authorization|GET https|Bcc/);
        assert.equal(String(init?.body).match(/GET \/gmail\/v1/g)?.length, mailWindow);
        if (fail === "withdraw") active = false;
        const body = ids.map((id, i) => {
          const row = details(fail === "swap" && i === 0 ? "wrong" : id);
          const status = fail === "partial" && i === 1 ? 403 : 200;
          return "--response_1\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 " + status +
            " OK\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify(row) + "\r\n";
        }).join("") + "--response_1--\r\n";
        return new Response(body, { headers: { "Content-Type": 'multipart/mixed; boundary="response_1"' } });
      }
      assert.ok(url.pathname.startsWith(root + "/"));
      assert.equal(url.searchParams.get("format"), "full");
      const id = url.pathname.slice(root.length + 1);
      opened.push(id);
      const row = details(id);
      const text = id === wanted ? sent : "Other request.";
      return Response.json({ ...row, historyId: "h", payload: { ...row.payload, body: { data: Buffer.from(text).toString("base64url") } } });
    },
  } });
  const key = (await reader.available("gmail", request, check))!;
  const search = () => reader.search("gmail", request, check, "shipment", key, false, { source: "gmail", ...scope }, false, question);
  const pages = await search();
  assert.equal(batches, 1);
  assert.deepEqual(opened, [wanted]);
  const [ref, page] = [...pages][0]!;
  assert.ok(page.quote.includes(sent));
  assert.match(page.url, /mail.google.com\/mail\/#all\/mail29$/);
  const refresh = () => reader.reopen(request, [ref], check, ["gmail"]);
  assert.deepEqual((await refresh()).get(ref), page);
  moved = true;
  await assert.rejects(refresh());
  moved = false;
  for (fail of ["swap", "partial", "withdraw"]) {
    const before: number = opened.length;
    await assert.rejects(search());
    assert.equal(opened.length, before);
  }
});

test("Gmail metadata can rank capabilities but cannot authorise a request or switch accounts", async () => {
  let subject = "employee", authorised = false, grants = 0, calls = 0;
  const reader = personalMessages(db, tenant, undefined, async () => true, { gmail: {
    permission: async () => ({ tenant, actor, revision: "r1", resources: ["me"], subject: "employee" }),
    delegated: async () => { grants++; return authorised ? { ...grant, subject } : null; },
    request: async () => { calls++; return Response.json({ messages: [] }); },
  } });
  const key = (await reader.available("gmail", request, check))!;
  assert.ok(key);
  assert.equal(grants, 0);
  const search = () => reader.search("gmail", request, check, "shipment", key);
  await assert.rejects(search());
  subject = "other-account";
  authorised = true;
  await assert.rejects(search());
  assert.equal(grants, 2);
  assert.equal(calls, 0);
  subject = "employee";
  assert.equal((await search()).size, 0);
  assert.equal(calls, 1);
  assert.equal(grants, 4);
});

test("only a semantic Outlook action can request a picker and the model cannot supply a destination", () => {
  const message = "Please send a delivery update.";
  const parts = [{ role: "objective", text: message }];
  const action = { intent: "action", source: "outlook", query: "", when: "recent", details: "sendMail", parts };
  assert.equal(openingIntent(message, action).parsed?.interpretation.mailChoice, "outlook_send");
  assert.equal(openingIntent(message, { ...action, details: "saveDraft" }).parsed?.interpretation.mailChoice, "outlook_draft");
  for (const changed of [{ source: "gmail" }, { intent: "question" }, { query: "anyone@example.com" },
    { recipient: "anyone@example.com" }, { parts: [{ role: "objective", text: "Send something else." }] }])
    assert.throws(() => openingIntent(message, { ...action, ...changed }));
  assert.equal(openingIntent(message, { intent: "action", parts }).parsed?.interpretation.mailChoice, undefined);
});

test("semantic metadata selection considers the whole window without exposing rejected text", async () => {
  const rows = Array.from({length: mailWindow}, (_, i) => ({ id: String(i), preview: "duplicate wording" }));
  rows[0]!.preview = "excluded";
  rows.at(-1)!.preview = "وصلت الشحنة";
  const selected = await rankRecentMail(rows, async text => text !== "excluded", async texts => {
    assert.ok(!texts.includes("excluded"));
    return semanticScores({ dimensions: 2, embed: async (batch, kind) =>
      batch.map(x => kind === "query" || x === rows.at(-1)!.preview ? [0, 3] : [8, 0]) },
      "Has it been delivered?", texts, async () => {}, async () => {});
  });
  assert.equal(selected[0], rows.at(-1)!.id);
  assert.ok(!selected.includes("0"));
});

test("malformed vectors and revocation between query and passage calls fail closed", async () => {
  const allow = async () => {};
  await assert.rejects(semanticScores({ dimensions: 2, embed: async () => [[NaN, 0]] },
    "question", ["body"], allow, allow), /Invalid embedding/);
  let calls = 0;
  await assert.rejects(semanticScores({ dimensions: 2, embed: async () => { calls++; return [[1, 0]]; } },
    "question", ["body"], async () => { if (calls) throw new Error("revoked"); }, allow), /revoked/);
  assert.equal(calls, 1);
});

test("one review reuses the question vector and still checks access to every batch", async () => {
  const cache = new Map<string, number[]>();
  const calls: string[] = [];
  let revoked = false;
  const rank = (question: string) => semanticScores({ dimensions: 2, embed: async (_, kind) => {
    calls.push(kind);
    return [[1, 0]];
  } }, question, ["text"], async () => { if (revoked) throw new Error("revoked"); }, async () => {}, cache);
  await rank("same");
  await rank("same");
  await rank("different");
  revoked = true;
  await assert.rejects(rank("same"), /revoked/);
  assert.deepEqual(calls, ["query", "passage", "passage", "query", "passage"]);
});
