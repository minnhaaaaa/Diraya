import assert from "node:assert/strict";
import { test } from "node:test";
import { connector, NotSent } from "../src/index.ts";
import { deliveryDetails } from "../src/connector.ts";
import { answerReply } from "../src/replies.ts";

const to = {
  id: "message/1",
  serviceUrl: "https://teams.example/region/",
  tenant: "t",
  actor: "sara",
  conversation: "a:chat",
  text: "Question",
  from: { id: "29:sara" },
  bot: { id: "28:bot" },
};
const reply = { text: "Hello", textFormat: "plain" } as const;

function network(delivery: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const request = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return url.startsWith("https://login.microsoftonline.com/")
      ? Response.json({ access_token: "bot-token", expires_in: 3600 })
      : delivery();
  }) as typeof fetch;
  const send = connector({ appId: "bot", tenant: "home", secret: async () => "secret" }, request);
  return { calls, send };
}

test("reply to the original message and reuse the bot token", async () => {
  const { calls, send } = network(() => Response.json({ id: "sent" }));
  assert.equal(await send(to, reply), "sent");
  await send(to, reply);
  assert.equal(calls.length, 3);
  const { url, init } = calls[1]!;
  assert.equal(url, "https://teams.example/region/v3/conversations/a%3Achat/activities/message%2F1");
  assert.equal(new Headers(init.headers).get("authorization"), "Bearer bot-token");
  assert.deepEqual(JSON.parse(String(init.body)), {
    type: "message",
    from: to.bot,
    recipient: to.from,
    conversation: { id: to.conversation },
    replyToId: to.id,
    ...reply,
  });
  // The client secret goes only to Microsoft's sign-in service.
  assert.ok(!JSON.stringify(calls[1]).includes("secret"));
});

test("separate refused messages from unknown outcomes, without resending", async () => {
  const outcome = async (response: () => Response) => {
    const { calls, send } = network(response);
    const error = await send(to, reply).then(
      () => assert.fail("delivery should fail"),
      (e: unknown) => e,
    );
    assert.equal(calls.length, 2);
    return error instanceof NotSent ? (error.temporary ? "try later" : "refused") : "unknown";
  };
  const status = (code: number) => () => new Response(null, { status: code });
  assert.equal(await outcome(status(429)), "try later");
  assert.equal(await outcome(status(401)), "try later");
  assert.equal(await outcome(status(403)), "refused");
  assert.equal(await outcome(status(408)), "unknown");
  assert.equal(await outcome(status(502)), "unknown");
  assert.equal(await outcome(() => Response.json({})), "unknown");
  assert.equal(await outcome(() => { throw new TypeError("connection reset"); }), "unknown");
});

test("a failed bot sign-in means nothing was sent", async () => {
  const request = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
  const send = connector({ appId: "bot", tenant: "home", secret: async () => "secret" }, request);
  await assert.rejects(send(to, reply), (e) => e instanceof NotSent && e.temporary);
});

test("Arabic answers use chat text and link only to the verified citation", () => {
  const answer = (url: string) => ({
    status: "answered" as const,
    claims: [
      {
        statement: "[النص](https://attacker.example) <at>Everyone</at> @team\nwww.fake.example",
        citation: { title: "Guide", url, page: 2, version: "v1", partial: false, quote: "النص" },
      },
    ],
  });
  const url = "https://sharepoint.example/guide";
  const reply = answerReply(answer(url), "ar");
  assert.ok("text" in reply);
  assert.equal(reply.textFormat, "xml");
  assert.match(reply.text, /النص/);
  assert.match(reply.text, /\[1\] Guide · صفحة 2/);
  assert.doesNotMatch(reply.text, /<at>|@team|attacker\.example|www\.fake/);
  assert.equal(reply.text.match(/<a href=/g)?.length, 1);
  assert.ok(reply.text.endsWith('<a href="' + url + '">[1] Guide · صفحة 2</a>'));
  assert.throws(() => answerReply(answer("javascript:alert(1)"), "en"), /Invalid source link/);
});

test("claims share one reference per PDF page with clickable links on separate lines", () => {
  const page = {
    title: "Guide.pdf", url: "https://sharepoint.example/Guide.pdf?web=1", page: 3,
    version: "v1", partial: false, quote: "Original passage",
  };
  const reply = answerReply({
    status: "answered",
    claims: [
      { statement: "First claim.", citation: page },
      { statement: "Second claim.", citation: { ...page, quote: "Another passage" } },
      { statement: "Third claim.", citation: { ...page, page: 4, partial: true } },
    ],
  }, "en");
  assert.deepEqual(reply, {
    textFormat: "xml",
    text: [
      "First claim. [1]", "Second claim. [1]", "Third claim. [2]", "",
      '<a href="' + page.url + '#page=3">[1] Guide.pdf · Page 3</a>', "",
      '<a href="' + page.url + '#page=4">[2] Guide.pdf · Page 4 · Partial extraction</a>',
    ].join("<br/>"),
  });
});

test("conflict replies distinguish quoted evidence and keep shared excerpts private", () => {
  const page = { title: "Source.pdf", url: "https://sharepoint.example/Source.pdf", page: 3, version: "1", partial: true };
  const reply = answerReply({
    status: "conflict",
    message: "تختلف المصادر.",
    citations: [
      { ...page, quote: "يوم الأحد" },
      { ...page, title: "Private subject", url: "https://private.example", sharedExcerpt: true, quote: "يوم الخميس" },
    ],
  }, "ar");
  assert.ok("text" in reply && reply.textFormat === "xml");
  assert.match(reply.text, /تختلف المصادر\./);
  assert.match(reply.text, /“يوم الأحد” \[1\]/);
  assert.match(reply.text, /“يوم الخميس” \[2\]/);
  assert.match(reply.text, /Source\.pdf · صفحة 3 · استخراج جزئي/);
  assert.match(reply.text, /\[2\] مقتطف تمت مشاركته/);
  assert.doesNotMatch(reply.text, /private/i);
});

test("group updates target the confirmed bot message and accept an empty update receipt",async () => {
  const {calls,send} = network(() => new Response(null,{status:204}));
  assert.equal(await send(to,reply,"bot/board"),"bot/board");
  const {url,init}=calls[1]!;
  assert.equal(init.method,"PUT");
  assert.ok(url.endsWith("/activities/bot%2Fboard"));
  assert.equal(JSON.parse(String(init.body)).replyToId,undefined);
});

test("unconfirmed Teams deliveries report only a safe reason and HTTP status", async () => {
  const check = async (respond: () => Response, expected: object) => {
    const { send, calls } = network(respond);
    await assert.rejects(send(to, reply), error => {
      assert.deepEqual(deliveryDetails(error), expected);
      return !(error instanceof NotSent);
    });
    assert.equal(calls.length, 2);
  };
  await check(() => new Response(null, { status: 204 }), { reason: "invalid_receipt", code: "204" });
  await check(() => new Response("private body"), { reason: "invalid_receipt", code: "200" });
  await check(() => Response.json({ id: " ", body: "private" }), { reason: "missing_id", code: "200" });
  await check(() => { throw new TypeError("private address"); }, { reason: "transport" });
  await check(() => { throw new DOMException("private", "TimeoutError"); }, { reason: "timeout" });
  assert.deepEqual(deliveryDetails(new Error("Teams delivery refused: 403")), { code: "403" });
  assert.deepEqual(deliveryDetails(new Error("Microsoft sign-in refused: 65001")), { code: "65001" });
  assert.deepEqual(deliveryDetails(new Error("private diagnostic")), {});
});

test("only the requester gets a group OAuth card", async () => {
  const { calls, send } = network(() => Response.json({ id: "sent" }));
  await send({ ...to, group: true }, {
    attachments: [{ contentType: "application/vnd.microsoft.card.oauth", content: {} }],
  });
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)).recipient, { ...to.from, isTargeted: true });
  await send({ ...to, group: true }, reply);
  assert.deepEqual(JSON.parse(String(calls[2]!.init.body)).recipient, to.from);
});
