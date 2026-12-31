import { test } from "node:test";
import assert from "node:assert/strict";
import type { Database } from "../src/db.ts";
import type { Lookup } from "../src/intake.ts";
import { personalMessages } from "../src/messages.ts";
import { GraphForbidden } from "../src/microsoft.ts";
import { employeeChats } from "../src/source-contract.ts";

const tenant = "org", actor = "employee";
const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
const check = async () => {};
const directory = "/v1.0/me/chats";
const tools = ["teams", "teamsMeetings"];
async function setup(kind: NonNullable<Lookup["thread"]>, selected: string | string[] = employeeChats) {
  const allowed = [selected].flat();
  const name = kind === "oneOnOne" ? "Lila Khan" : kind === "meeting" ? "قسم التخطيط" : "Buyer's Group";
  const chat = kind === "meeting" ? "19:meeting_a@thread.v2" :
    kind === "group" ? "19:group@thread.v2" : "19:peer@unq.gbl.spaces";
  const thread = { tenantId: tenant, chatType: kind, id: chat,
    ...(kind === "oneOnOne" ? { members: [
      { userId: actor, tenantId: tenant, displayName: "Me" },
      { userId: "peer", tenantId: tenant, displayName: name },
    ] } : { topic: name }) };
  const base = "/v1.0/chats/" + encodeURIComponent(chat), list = base + "/messages";
  const post = { id: "101", etag: "v1", chatId: chat, messageType: "message", attachments: [],
    createdDateTime: "2026-12-01T10:00:00Z", body: { contentType: "text", content: "Delivery is Friday." } };
  const state = { metadata: { value: [thread] } as Record<string, unknown>, status: 200,
    otherTitle: "Other", revokeAt: "", enabled: new Set(tools), many: false };
  const paths: string[] = [];
  const db = { async query(_: string, [,source]: string[]) {
    return { rows: [{ revision: "1", resources: source === "teams" ? allowed : ["me"] }] };
  } } as unknown as Database;
  const messages = personalMessages(db, tenant, {
    async delegated(org, source) {
      assert.equal(org, tenant);
      return state.enabled.has(source) ? { tenant, actor, resources: source === "teams" ? allowed : ["me"],
        revision: "1", token: source } : null;
    },
    async request(input, init) {
      const url = new URL(String(input)), path = url.pathname;
      paths.push(path);
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer teams");
      if (path === state.revokeAt) state.enabled.delete(kind === "meeting" ? "teamsMeetings" : "teams");
      if (path === "/v1.0/search/query" || state.status !== 200)
        return new Response(null, { status: 403 });
      assert.equal(init?.method, "GET");
      if (path === directory) {
        assert.equal(url.searchParams.get("$expand"), kind === "oneOnOne" ? "members" : null);
        assert.equal(url.searchParams.get("$filter"), kind === "oneOnOne"
          ? "chatType eq 'oneOnOne'" : "topic eq '" + name.replaceAll("'", "''") + "'");
        return Response.json(state.metadata);
      }
      if (path === base) return Response.json(thread);
      if (path === "/v1.0/chats/19%3Aother%40thread.v2")
        return Response.json({ ...thread, id: "19:other@thread.v2", topic: state.otherTitle });
      if (path === list) {
        const unrelated = Array.from({ length: state.many ? 9 : 0 }, (_, i) => ({
          ...post, id: "" + i, body: { contentType: "text", content: "Other." },
        }));
        return Response.json({ value: [
          { ...post, chatId: "19:foreign@thread.v2" }, { ...post, deletedDateTime: "now" },
          { ...post, messageType: "systemEventMessage" }, ...unrelated, post,
        ] });
      }
      assert.equal(path, list + "/101");
      return Response.json(post);
    },
  }, async () => true);
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const lookup: Lookup = { source: "teams", query: name, thread: kind, ...(kind === "meeting" ? {meetingChat: true} : {}) };
  const search = (allow = true) => messages.search("teams", q, check, name, stamp, true, lookup, allow,
    "When is delivery in " + name + "?");
  return { messages, search, stamp, state, paths, thread, post, base, list };
}

test("named group, meeting and direct message resolve once, then reopen the exact original with fresh access", async () => {
  for (const kind of ["group", "meeting", "oneOnOne"] as const) {
    const { messages, paths, search, list, base, post, thread } = await setup(kind);
    const pages = await search();
    assert.equal(pages.size, 1);
    const page = [...pages.values()][0]!;
    assert.match(page.quote, /Delivery is Friday/);
    assert.equal(page.meetingChat, kind === "meeting" ? true : undefined);
    assert.deepEqual(paths, [directory, list]);
    const reopen = () => messages.reopen(q, [...pages.keys()], check, tools);
    assert.deepEqual(await reopen(), pages);
    assert.deepEqual(paths, [directory, list, base, list + "/101"]);
    if ("topic" in thread) {
      const title = thread.topic;
      assert.equal(page.title, title);
      thread.topic = "Renamed";
      await assert.rejects(reopen());
      thread.topic = title;
    }
    post.etag = "v2";
    await assert.rejects(reopen());
  }
});

test("no wildcard reads on ambiguous, incomplete, foreign or mismatched conversation metadata", async () => {
  for (const kind of ["meeting", "oneOnOne", "group"] as const) {
    const { state, thread, paths, search } = await setup(kind);
    for (const data of [
      { value: [] }, { value: [thread, { ...thread, id: "19:another@thread.v2" }] },
      { value: [thread], "@odata.nextLink": "https://untrusted.example" },
      { value: [{ ...thread, tenantId: "another" }] }, { value: [{ ...thread, id: "invalid" }] },
      { value: [{ ...thread, chatType: "other" }] }, { value: [{ ...thread, topic: "Other", members: [] }] },
    ]) {
      paths.length = 0;
      state.metadata = data;
      assert.equal((await search()).size, 0);
      assert.deepEqual(paths, [directory]);
    }
  }
});

test("both meeting permissions are required before lookup, while listing and on every subsequent read", async () => {
  const { search, state, paths, list, messages } = await setup("meeting");
  assert.equal((await search(false)).size, 0);
  state.enabled.delete("teamsMeetings");
  assert.equal((await search()).size, 0);
  assert.deepEqual(paths, []);
  state.enabled.add("teamsMeetings");
  const pages = await search();
  for (const step of [directory, list]) {
    paths.length = 0;
    state.revokeAt = step;
    await assert.rejects(search());
    assert.deepEqual(paths, step === directory ? [directory] : [directory, list]);
    await assert.rejects(messages.reopen(q, [...pages.keys()], check, tools));
    state.enabled.add("teamsMeetings");
  }
});

test("meeting consent withdrawn on a metadata page blocks any continuation", async () => {
  const { search, state, paths } = await setup("meeting");
  state.metadata["@odata.nextLink"] = "https://graph.microsoft.com" + directory + "?$skiptoken=next";
  state.revokeAt = directory;
  await assert.rejects(search());
  assert.deepEqual(paths, [directory]);
});

test("a refused generic search never enumerates chats and refusing direct scope never retries broader search", async () => {
  const { state, paths, search, messages, stamp } = await setup("group");
  await assert.rejects(messages.search("teams", q, check, "delivery", stamp), GraphForbidden);
  assert.deepEqual(paths, ["/v1.0/search/query"]);
  paths.length = 0;
  state.status = 403;
  await assert.rejects(search(), GraphForbidden);
  assert.deepEqual(paths, [directory]);
});

test("an administrator-selected chat stays within that chat and a matching question can rank an older post first", async () => {
  const { state, paths, search, base, list } = await setup("group", "19:group@thread.v2");
  state.many = true;
  const pages = await search();
  assert.deepEqual(paths, [base, list]);
  assert.match([...pages.values()][0]!.quote, /Delivery is Friday/);
  assert.equal(pages.size, 1);
});

test("several selected groups resolve by metadata only and reject duplicate or changed titles", async () => {
  const { state, paths, search, messages, list, thread } =
    await setup("group", ["19:other@thread.v2", "19:group@thread.v2"]);
  const pages = await search();
  assert.equal(pages.size, 1);
  assert.equal([...pages.values()][0]?.title, "Buyer's Group");
  assert.deepEqual(paths.filter(p => p.includes("/messages")), [list]);
  assert.ok(!paths.includes(directory));
  const reopen = () => messages.reopen(q, [...pages.keys()], check, tools);
  assert.deepEqual(await reopen(), pages);
  paths.length = 0;
  state.otherTitle = "Buyer's Group";
  assert.equal((await search()).size, 0);
  assert.ok(paths.every(p => !p.includes("/messages") && p !== directory));
  if ("topic" in thread) thread.topic = "Changed";
  await assert.rejects(reopen());
});
