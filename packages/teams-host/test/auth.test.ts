import assert from "node:assert/strict";
import { after, test } from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import { appId, simulate, tenant } from "../dev/world.ts";

const world = await simulate();
after(() => world.db.close());
const message = world.activity("sara", "auth", "When does the office reception open every morning?");

async function refused(body: unknown, bearer?: string) {
  assert.equal((await world.post(body, bearer)).status, 403);
  await world.settle();
  assert.equal(world.sent.length, 0);
  assert.equal((await world.db.query("SELECT 1 FROM assignments")).rows.length, 0);
}

test("refuse tokens that do not prove the message came from Teams for this bot", async (t) => {
  const { privateKey } = await generateKeyPair("RS256");
  const past = Math.floor(Date.now() / 1000) - 3600;
  const cases = {
    "not a token": "forged",
    "another signer": await world.token({}, privateKey),
    "another bot": await world.token({ aud: "someone-else" }),
    "another issuer": await world.token({ iss: "https://issuer.example" }),
    expired: await world.token({ exp: past }),
    "a key endorsed for another channel": await world.token({ kid: "other" }),
    "an unknown key": await world.token({ kid: "missing" }),
    "an insecure service URL": await world.token({ serviceurl: "http://teams.example/" }),
    "a shared-secret signature": await new SignJWT({ aud: appId })
      .setProtectedHeader({ alg: "HS256", kid: "teams" })
      .sign(new TextEncoder().encode("a-shared-secret-of-sufficient-size")),
  };
  for (const [name, bearer] of Object.entries(cases)) await t.test(name, () => refused(message, bearer));
  await t.test("no token", async () => {
    const response = await world.handle(
      new Request("https://host.example/api/messages", { method: "POST", body: JSON.stringify(message) }),
    );
    assert.equal(response.status, 403);
  });
});

test("refuse activities that do not match the token or organisation", async (t) => {
  const { conversation, from } = message;
  const cases = {
    "a different service URL": { ...message, serviceUrl: "https://attacker.example/" },
    "a different channel": { ...message, channelId: "webchat" },
    "another organisation": { ...message, conversation: { ...conversation, tenantId: "other" } },
    "conflicting organisations": { ...message, channelData: { tenant: { id: "other" } } },
    "no organisation": { ...message, conversation: { ...conversation, tenantId: undefined }, channelData: {} },
    "no Entra identity": { ...message, from: { id: from.id, name: tenant } },
  };
  for (const [name, body] of Object.entries(cases)) await t.test(name, () => refused(body));
});

test("refuse malformed and oversized bodies", async () => {
  assert.equal((await world.post("{")).status, 400);
  assert.equal((await world.post({ ...message, text: "x".repeat(300_000) })).status, 413);
  assert.equal((await world.handle(new Request("https://host.example/api/messages"))).status, 405);
});
