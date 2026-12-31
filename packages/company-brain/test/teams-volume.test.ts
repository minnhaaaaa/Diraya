import { test } from "node:test";
import assert from "node:assert/strict";
import { personalMessages, type MessageSource } from "../src/messages.ts";
import type { Database } from "../src/db.ts";
import { employeeChats } from "../src/source-contract.ts";

const tenant = "org", actor = "reader";
const q = { actor, audience: [actor], assignment: "assignment", assignmentRevision: "1", purpose: "test" };
const check = async () => {};
const origin = "https://graph.microsoft.com", chats = "/v1.0/me/chats";
type Fetch = (url: URL, init?: RequestInit) => Response;

async function fixture(source: MessageSource, resources: string[], fetch: Fetch) {
  const db = { async query() { return { rows: [{ revision: "1", resources }] }; } } as unknown as Database;
  let active = true;
  const paths: string[] = [];
  const messages = personalMessages(db, tenant, {
    async delegated(_, which) {
      assert.equal(which, source);
      return active ? { tenant, actor, resources, revision: "grant", token: "delegated" } : null;
    },
    async request(input, init) {
      const url = new URL(String(input));
      assert.equal(url.origin, origin);
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer delegated");
      paths.push(url.pathname);
      return fetch(url, init);
    },
  }, async () => true);
  const stamp = await messages.available(source, q, check);
  assert.ok(stamp);
  return { messages, stamp, paths, revoke: () => { active = false; } };
}

const name = "Colleague 217";
const peer = (n: number) => ({
  id: "19:peer" + n + "@unq.gbl.spaces", tenantId: tenant, chatType: "oneOnOne",
  members: [ { tenantId: tenant, userId: actor }, { tenantId: tenant, userId: "user" + n, displayName: "Colleague " + n } ],
});
const root = "/v1.0/chats/" + encodeURIComponent(peer(217).id);
const message = (id: number, content: string) => ({
  id: String(id), createdDateTime: "2026-12-10T10:00:00Z", messageType: "message", etag: "v1",
  body: { contentType: "text", content }, attachments: [], chatId: peer(217).id,
});
const lookup = { source: "teams", thread: "oneOnOne", query: name } as const;

test("resolve one employee across 250 chat records and rank a relevant post on page three", async () => {
  const { paths, messages, stamp } = await fixture("teams", [employeeChats], url => {
    const offset = Number(url.searchParams.get("$skiptoken"));
    if (url.pathname === chats) {
      assert.equal(url.searchParams.get("$filter"), "chatType eq 'oneOnOne'");
      assert.equal(url.searchParams.get("$expand"), "members");
      return Response.json({
        value: Array.from({ length: 50 }, (_, i) => peer(i + offset)),
        ...(offset < 200 && { "@odata.nextLink": origin + "/v1.0/users/reader/chats?$skiptoken=" + (offset + 50) }),
      });
    }
    if (url.pathname === root) return Response.json(peer(217));
    const fact = message(123, "The barcode for the parcels is 78251.");
    if (url.pathname === root + "/messages/123") return Response.json(fact);
    assert.equal(url.pathname, root + "/messages");
    return Response.json({
      value: Array.from({ length: 50 }, (_, i) => offset + i === 123 ? fact : message(offset+i, "What is the status?")),
      ...(offset < 100 && { "@odata.nextLink": origin + root + "/messages?$top=50&$skiptoken=" + (offset + 50) }),
    });
  });
  const pages = await messages.search("teams", q, check, name, stamp, true, lookup, false,
    "What is the barcode for the parcels in my chat with " + name + "?");
  assert.equal(paths.filter(p => p === chats).length, 5);
  assert.equal(paths.filter(p => p === root + "/messages").length, 3);
  assert.equal(pages.size, 1);
  assert.match([...pages.values()][0]!.quote, /78251/);
  assert.deepEqual(await messages.reopen(q, [...pages.keys()], check, ["teams"]), pages);
});

test("a later namesake, changed continuation, loop or missing permission never reads posts", async () => {
  for (const kind of ["duplicate", "foreign", "scope", "loop", "endless", "withdrawal"]) {
    let index = 0;
    const { paths, messages, stamp, revoke } = await fixture("teams", [employeeChats], url => {
      assert.equal(url.pathname, chats);
      index++;
      const duplicate = peer(218);
      duplicate.members[1]!.displayName = name;
      const next = kind === "foreign" ? "/v1.0/users/other/chats" : chats;
      if (kind === "withdrawal") revoke();
      return Response.json({
        value: index === 1 ? [peer(217)] : kind === "duplicate" ? [duplicate] : [peer(index)],
        ...((index === 1 || kind === "loop" || kind === "endless") && {
          "@odata.nextLink": origin + next + "?$skiptoken=" + (kind === "loop" ? 1 : index) +
            (kind === "scope" ? "&$expand=lastMessagePreview" : ""),
        }),
      });
    });
    const read = () => messages.search("teams", q, check, name, stamp, true, lookup);
    if (kind === "withdrawal") await assert.rejects(read());
    else assert.equal((await read()).size, 0);
    assert.ok(paths.every(path => path === chats));
    assert.equal(paths.length, kind === "endless" ? 10 : ["duplicate","loop"].includes(kind) ? 2 : 1);
  }
});

test("channel search pages past unapproved Teams and opens each authorised original once", async () => {
  const channelId = "19:work@thread.tacv2";
  const teams = [1,2,3].map(n => n.toString().repeat(8) + "-1111-4111-8111-111111111111");
  const [first, second, hidden] = teams as [string,string,string];
  const offsets: number[] = [];
  const fixtureFor = async (withdraw: boolean) => {
    const hit = (teamId: string, id: string) => ({ resource: { id, channelIdentity: { teamId, channelId } }, summary: "snippet" });
    const { messages, stamp, paths, revoke } = await fixture("teamsChannels", [first,second].map(t => t+":"+channelId), (url, init) => {
      if (url.pathname === "/v1.0/search/query") {
        const { from, size } = JSON.parse(String(init?.body)).requests[0];
        offsets.push(from);
        assert.equal(size, 25);
        if (withdraw) revoke();
        return Response.json({ value: [{ hitsContainers: [{
          moreResultsAvailable: from < 50,
          hits: from < 50 ? Array.from({ length: size }, (_, i) => hit(hidden, String(from+i))) :
            [hit(first,"100"), hit(first,"100"), hit(second,"100")],
        }] }] });
      }
      const teamId = url.pathname.split("/")[3]!;
      assert.ok(teamId === first || teamId === second);
      assert.equal(url.pathname, "/v1.0/teams/" + teamId + "/channels/" + encodeURIComponent(channelId) + "/messages/100");
      return Response.json({ ...message(100, "Verified " + teamId), chatId: undefined, channelIdentity: { teamId, channelId } });
    });
    return { paths, read: () => messages.search("teamsChannels", q, check, "Verified", stamp) };
  };
  const { paths, read } = await fixtureFor(false);
  const pages = await read();
  assert.deepEqual(offsets, [0,25,50]);
  assert.equal(paths.length, 5);
  assert.equal(pages.size, 2);
  for (const page of pages.values()) assert.doesNotMatch(page.quote, /snippet/);
  const withdrawn = await fixtureFor(true);
  await assert.rejects(withdrawn.read());
  assert.deepEqual(withdrawn.paths, ["/v1.0/search/query"]);
});

test("an active channel cannot crowd a second team out of the six rechecked candidates", async () => {
  const channelId = "19:shared@thread.tacv2";
  const first = "11111111-1111-4111-8111-111111111111", second = "22222222-2222-4222-8222-222222222222";
  const channels = [first, second].map(team => team + ":" + channelId);
  const { messages, stamp, paths } = await fixture("teamsChannels", channels, url => {
    if (url.pathname === "/v1.0/search/query") {
      const hits = Array.from({ length: 25 }, (_, i) => ({
        resource: { id: String(i), channelIdentity: { teamId: i === 24 ? second : first, channelId } },
      }));
      return Response.json({ value: [{ hitsContainers: [{ hits }] }] });
    }
    const id = Number(url.pathname.split("/").at(-1));
    const teamId = url.pathname.split("/")[3]!;
    return Response.json({ ...message(id, "Confirmed " + id), chatId: undefined, channelIdentity: { teamId, channelId } });
  });
  const pages = await messages.search("teamsChannels", q, check, "Confirmed", stamp);
  assert.equal(paths.length, 7);
  assert.equal(pages.size, 6);
  assert.ok([...pages.values()].some(p => p.quote.endsWith("Confirmed 24")));
  assert.deepEqual(await messages.reopen(q, [...pages.keys()], check, ["teamsChannels"]), pages);
});

test("only overlapping metadata requests for the same conversation share a lookup", async () => {
  let directory = tenant;
  const { paths, messages, stamp } = await fixture("teams", [employeeChats], url => {
    if (url.pathname === "/v1.0/search/query") {
      const hits = [111,112,113].map(id => ({ resource: { chatId: peer(217).id, id: String(id) } }));
      return Response.json({ value: [{ hitsContainers: [{ hits }] }] });
    }
    if (url.pathname === root) return Response.json({ ...peer(217), tenantId: directory });
    assert.ok(url.pathname.startsWith(root + "/messages/"));
    return Response.json(message(Number(url.pathname.split("/").at(-1)), "Verified"));
  });
  const pages = await messages.search("teams", q, check, "Verified", stamp);
  const count = () => paths.filter(p => p === root).length;
  assert.equal(pages.size, 3);
  assert.equal(count(), 1);
  const reopen = () => messages.reopen(q, [...pages.keys()], check, ["teams"]);
  assert.deepEqual(await reopen(), pages);
  assert.equal(count(), 2);
  directory = "other";
  const before = paths.length;
  await assert.rejects(reopen());
  assert.deepEqual(paths.slice(before), [root]);
});

test("an exact topic on the first named conversation page avoids extra history reads", async () => {
  const { paths, messages, stamp } = await fixture("teams", [employeeChats], url => {
    if (url.pathname === chats) return Response.json({ value: [peer(217)] });
    assert.equal(url.pathname, root + "/messages");
    return Response.json({
      value: [message(101, "الطرد جاهز ٦٢")],
      "@odata.nextLink": origin + root + "/messages?$top=50&$skiptoken=other",
    });
  });
  const pages = await messages.search("teams", q, check, name, stamp, true, lookup, false, "الطرد 62");
  assert.equal(pages.size, 1);
  assert.deepEqual(paths, [chats, root + "/messages"]);
});
