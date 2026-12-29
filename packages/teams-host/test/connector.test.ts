import assert from "node:assert/strict";
import { test } from "node:test";
import { connector, NotSent } from "../src/index.ts";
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

test("lay out Arabic cards right to left and refuse unsafe links", () => {
  const answer = (url: string) => ({
    status: "answered" as const,
    claims: [
      {
        statement: "[النص](https://attacker.example)",
        citation: { title: "Guide", url, page: 2, version: "v1", partial: false, quote: "النص" },
      },
    ],
  });
  const card = JSON.stringify(answerReply(answer("https://sharepoint.example/guide"), "ar"));
  assert.match(card, /"rtl":true/);
  assert.match(card, /Guide · صفحة 2/);
  assert.ok(!card.includes('"type":"TextBlock"'));
  assert.throws(() => answerReply(answer("javascript:alert(1)"), "en"), /Invalid source link/);
});

test("group updates target the confirmed bot message and accept an empty update receipt",async () => {
  const {calls,send} = network(() => new Response(null,{status:204}));
  assert.equal(await send(to,reply,"bot/board"),"bot/board");
  const {url,init}=calls[1]!;
  assert.equal(init.method,"PUT");
  assert.ok(url.endsWith("/activities/bot%2Fboard"));
  assert.equal(JSON.parse(String(init.body)).replyToId,undefined);
});
