import assert from "node:assert/strict";
import { test } from "node:test";
import { personalPrompt, personalSettingsRequest } from "../src/personal-settings.ts";

test("connection questions open settings while ordinary searches reach intake", () => {
  for (const text of [
    "can you see me teams chats?", "Raya, can u access my Teams messages?",
    "Are my Teams channels connected?", "Do you have access to my Outlook email?",
    "Is my Gmail linked?", "Can you read my Slack messages?",
    "هل تستطيع قراءة محادثاتي في تيمز؟", "تقدر تشوف رسائلي على Teams؟",
    "هل قنوات Teams متصلة؟", "هل يمكنك الوصول إلى بريدي الإلكتروني؟",
  ]) assert.equal(personalSettingsRequest(text), true, text);
  for (const text of [
    "Can you see my Teams chats about delivery?", "Can you read my latest Teams message?",
    "Search my Teams chats for access", "Can you see my colleague’s Teams chats?",
    "What did I say in Teams?", "هل تقدر تشوف رسائلي في تيمز عن موعد التسليم؟",
    "اعرض محادثاتي في تيمز", "هل تستطيع قراءة آخر رسالة في سلاك؟",
  ]) assert.equal(personalSettingsRequest(text), false, text);
});

test("private card shows only the caller's saved choices and connection state", async () => {
  const checked: string[] = [];
  const row = { prompt: "p", revision: "1", enabled: ["teams", "outlook"] };
  const settings = {
    tenant: "org", limits: { tools: ["teams", "gmail", "outlook"] },
    policy: { revision: "1", chats: [{ id: "room-private" }], outlook: true, gmail: true, gmailDomain: "org.example" },
    accounts: { employee: (actor: string) => actor === "owner" },
    available: () => true, eligible: async () => true,
    personalToken: async (actor: string, source: string) => {
      checked.push(actor + "-" + source);
      return { token: "private-token", subject: source === "teams" ? actor : "wrong-user" };
    },
    db: { query: async (sql: string, values: string[]) => {
      assert.equal(values[0], "org");
      if (sql.includes("brain_source_changes"))
        return { rows: [{ revision: "1", resources: [values[1] === "teams" ? "room-private" : "me"] }] };
      assert.match(sql, /teams_personal_choices/);
      assert.equal(values[1], "owner");
      return { rows: [row] };
    } },
  } as unknown as Parameters<typeof personalPrompt>[0];
  const to = { tenant: "org", actor: "owner", conversation: "private" } as Parameters<typeof personalPrompt>[1];
  const text = JSON.stringify(await personalPrompt(settings, to, "en", true));
  assert.match(text, /Teams chats \(connected\)/);
  assert.match(text, /Outlook email \(reconnect\)/);
  assert.match(text, /Gmail \(off\)/);
  assert.doesNotMatch(text, /private-token|room-private|wrong-user|org\.example/);
  assert.deepEqual(checked.sort(), ["owner-outlook", "owner-teams"]);
  assert.equal(await personalPrompt(settings, { ...to, group: true }, "en", true), undefined);
});
