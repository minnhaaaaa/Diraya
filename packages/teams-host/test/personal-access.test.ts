import assert from "node:assert/strict";
import { test } from "node:test";
import { personalPrompt, personalSettingsRequest } from "../src/personal-settings.ts";

test("ordinary language is handled by intent interpretation, never a settings keyword", () => {
  assert.equal(personalSettingsRequest("/privacy"), true);
  for (const text of ["can u see me teams chats?", "my sources", "مصادري", "Can you read my latest message?"])
    assert.equal(personalSettingsRequest(text), false);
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
  const text = JSON.stringify(await personalPrompt(settings, to, "en"));
  assert.match(text, /Teams chats \(connected\)/);
  assert.match(text, /Outlook email \(check connection\)/);
  assert.match(text, /Gmail \(off\)/);
  assert.doesNotMatch(text, /private-token|room-private|wrong-user|org\.example/);
  assert.deepEqual(checked.sort(), ["owner-outlook", "owner-teams"]);
  assert.equal(await personalPrompt(settings, { ...to, group: true }, "en"), undefined);
});
