import assert from "node:assert/strict";
import { test } from "node:test";
import type { Address } from "../src/activity.ts";
import { groupDiscovery } from "../src/group-discovery.ts";

const tenant = "organisation";
const first = "19:group_a@thread.v2";
const second = "19:group-b@thread.v2";
function mention(conversation: string, actor = "owner"): Address {
  return { tenant, actor, conversation, group: true, id: "turn", serviceUrl: "https://example.invalid",
    from: { id: "sender" }, bot: { id: "bot" } };
}

function setup(autoGroups = true) {
  const state = {
    valid: true, denied: "", topic: "Operations", chatType: "group", tenantId: tenant,
    names: new Map([["owner", "سارة"], ["peer", "Omar"]]), requests: 0,
  };
  const discovery = groupDiscovery({
    tenant, policy: { revision: "test", autoGroups, groups: [{ id: first, key: "ops", label: "Operations" }] },
    accounts: { employee: actor => state.valid ? "delegated-" + actor : null },
    eligible: async (org, actor) => org === tenant && actor !== state.denied,
    allowText: async text => !text.includes("blocked"),
    request: async (input, init) => {
      state.requests++;
      const url = new URL(String(input));
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.match(url.pathname, /^\/v1\.0\/chats\/[^/]+(\/members)?$/);
      assert.match(new Headers(init?.headers).get("authorization")!, /^Bearer delegated-(owner|peer)$/);
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      if (url.pathname.endsWith("/members")) {
        return Response.json({ value: [...state.names].map(([userId, displayName]) => ({
          "@odata.type": "#microsoft.graph.aadUserConversationMember", tenantId: tenant, userId, displayName,
        })) });
      }
      return Response.json({ id: decodeURIComponent(url.pathname.split("/").at(-1)!),
        tenantId: state.tenantId, chatType: state.chatType, topic: state.topic });
    },
  });
  return { discovery, state };
}

test("a recent group is private to the verified actor and expires ten minutes after their last mention", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { discovery, state } = setup();
  const choice = await discovery.remember(mention(first));
  assert.equal(state.requests, 2);
  assert.match(choice.key, /^#[a-f0-9]{8}$/);
  assert.equal(choice.label, "Operations");
  assert.deepEqual(choice.members, ["owner", "peer"]);
  assert.equal(choice.labels.get("owner"), "سارة");
  assert.deepEqual(discovery.resolve("owner"), { id: first, label: "Operations", key: choice.key });
  assert.equal(discovery.resolve("owner", first), undefined);
  assert.equal(discovery.resolve("peer", choice.key), undefined);
  assert.equal(setup().discovery.resolve("owner", choice.key), undefined);
  t.mock.timers.tick(60_000);
  state.topic = "عمليات";
  const again = await discovery.remember(mention(first));
  assert.equal(again.key, choice.key);
  assert.equal(again.label, state.topic);
  assert.equal(discovery.recent("owner").length, 1);
  t.mock.timers.tick(599_999);
  assert.equal(discovery.resolve("owner")?.key, again.key);
  t.mock.timers.tick(1);
  assert.equal(discovery.resolve("owner", choice.key), undefined);
});

test("two identically named groups require an explicit key, never a guess by recency or topic", async () => {
  const { discovery } = setup();
  const a = await discovery.remember(mention(first));
  const b = await discovery.remember(mention(second));
  assert.deepEqual(discovery.recent("owner").map(g => g.key), [b.key, a.key]);
  assert.equal(discovery.resolve("owner"), undefined);
  assert.equal(discovery.resolve("owner", a.label), undefined);
  assert.equal(discovery.resolve("owner", a.key)?.id, first);
  assert.equal(discovery.resolve("owner", b.key.toUpperCase())?.id, second);
});

test("only active internal group mentions qualify and cached choices cannot supply authority", async () => {
  const { discovery, state } = setup();
  for (const address of [{ ...mention(first), tenant: "elsewhere" }, { ...mention(first), group: undefined },
    mention("19:private@unq.gbl.spaces"), mention("19:meeting_abc@thread.v2"), mention("19:invalid/path@thread.v2")])
    await assert.rejects(discovery.remember(address));
  state.valid = false;
  await assert.rejects(discovery.remember(mention(first)));
  assert.equal(state.requests, 0);
  state.valid = true;
  state.chatType = "oneOnOne";
  await assert.rejects(discovery.remember(mention(first)));
  state.chatType = "group";
  state.tenantId = "elsewhere";
  await assert.rejects(discovery.remember(mention(first)));
  state.tenantId = tenant;
  state.denied = "peer";
  await assert.rejects(discovery.remember(mention(first)));
  assert.deepEqual(discovery.recent("owner"), []);
  state.denied = "";
  const choice = await discovery.remember(mention(first));
  state.names.delete("peer");
  await assert.rejects(discovery.inspect("owner", choice.id));
  state.names.set("peer", "Omar");
  state.names.delete("owner");
  await assert.rejects(discovery.inspect("owner", choice.id));
});

test("existing aliases work without discovery, display text is screened and duplicate names stay distinct", async () => {
  const { discovery, state } = setup(false);
  await assert.rejects(discovery.remember(mention(first)));
  await assert.rejects(discovery.inspect("owner", second));
  state.topic = "blocked";
  state.names.set("owner", "\u202eOmar\n");
  const view = await discovery.inspect("owner", first);
  assert.deepEqual(view.members, ["owner", "peer"]);
  assert.equal(view.labels.get("owner"), "Omar · owner");
  assert.equal(view.labels.get("peer"), "Omar · peer");
  assert.equal(view.label, "Omar · peer");
  assert.equal(state.requests, 2);
  assert.deepEqual(discovery.recent("owner"), []);
});
