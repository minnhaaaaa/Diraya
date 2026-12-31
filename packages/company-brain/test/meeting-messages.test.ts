import assert from "node:assert/strict";
import { test } from "node:test";
import type { Database } from "../src/db.ts";
import { personalMessages } from "../src/messages.ts";
import { employeeChats } from "../src/source-contract.ts";

const tenant = "org", actor = "reader", room = "19:meeting_demo@thread.v2";
const group = "19:group@thread.v2", direct = "19:work@unq.gbl.spaces";
const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
const check = async () => {};
const both = ["teams", "teamsMeetings"];
const thread = "/v1.0/chats/" + encodeURIComponent(room);
const messagePath = thread + "/messages/22";
const groupPath = "/v1.0/chats/" + encodeURIComponent(group) + "/messages";
const calendar = "/v1.0/me/calendar/calendarView";
const meetings = "/v1.0/me/onlineMeetings";
const reports = meetings + "/call/attendanceReports";

function fixture(chatId = room) {
  const paths: string[] = [];
  const chatPath = "/v1.0/chats/" + encodeURIComponent(chatId);
  const state = {
    admin: { teams: [employeeChats as string], teamsMeetings: ["me"] },
    optedIn: new Set(both), revision: "1", directory: tenant, threadType: "meeting",
    participant: "Employee A", revokeDuringRead: false, grantTenant: tenant,
  };
  const db = { async query(_: string, [org, source]: [string, "teams" | "teamsMeetings"]) {
    assert.equal(org, tenant);
    assert.ok(both.includes(source));
    return { rows: [{ revision: source === "teams" ? "1" : state.revision, resources: state.admin[source] }] };
  } } as unknown as Database;
  const prior = Date.now() - 3_600_000;
  const at = (minutes: number) => new Date(prior + minutes * 60_000).toISOString();
  const joinUrl = "https://teams.microsoft.com/meet/12345?p=private";
  const event = { id: "event", changeKey: "v1", subject: "Monthly review", onlineMeeting: { joinUrl },
    isOnlineMeeting: true, isCancelled: false, onlineMeetingProvider: "teamsForBusiness",
    start: { dateTime: at(0), timeZone: "UTC" }, end: { dateTime: at(30), timeZone: "UTC" } };
  const report = { id: "session", meetingStartDateTime: at(1), meetingEndDateTime: at(29) };
  const record = { id: "22", chatId, etag: "1", createdDateTime: at(5), attachments: [],
    messageType: "message", body: { contentType: "text", content: "Review is complete." } };
  const messages = personalMessages(db, tenant, {
    async delegated(org, source, request) {
      assert.equal(org, tenant);
      if ((source !== "teams" && source !== "teamsMeetings") || !state.optedIn.has(source)) return null;
      return { tenant: state.grantTenant, actor: request.actor, resources: state.admin[source],
        token: source + "-" + request.actor, revision: "grant" };
    },
    async request(input, init) {
      const url = new URL(String(input)), path = url.pathname;
      paths.push(path);
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(new Headers(init?.headers).get("authorization"),
        "Bearer " + (path.startsWith("/v1.0/me/") ? "teamsMeetings" : "teams") + "-" + actor);
      if (path === calendar) return Response.json({ value: [event] });
      if (path === "/v1.0/me/calendar/events/event") return Response.json(event);
      if (path === meetings) return Response.json({ value: [{ id: "call", joinWebUrl: joinUrl }] });
      if (path === reports) return Response.json({ value: [report] });
      if (path === reports + "/session") return Response.json({ ...report, totalParticipantCount: 1,
        attendanceRecords: [{ identity: { displayName: state.participant } }] });
      if (path === "/v1.0/search/query") return Response.json({ value: [{ hitsContainers: [{ hits: [
        { resource: { id: record.id, chatId }, summary: "Never evidence" },
      ] }] }] });
      if (path === chatPath) return Response.json({ id: chatId, chatType: state.threadType, tenantId: state.directory });
      if (path === chatPath + "/messages/22") {
        if (state.revokeDuringRead) state.optedIn.delete("teamsMeetings");
        return Response.json(record);
      }
      if (path === groupPath) return Response.json({ value: [record] });
      throw new Error("Unexpected Graph endpoint");
    },
  }, async () => true);
  return { messages, paths, state };
}

test("calendar opt-in allows only the employee's meeting evidence and detects changed reports", async () => {
  const { messages, state, paths } = fixture();
  state.optedIn.delete("teams");
  const stamp = await messages.available("teamsMeetings", q, check);
  assert.ok(stamp);
  assert.equal(await messages.available("teams", q, check), undefined);
  await assert.rejects(messages.search("teams", q, check, "Review", stamp));
  assert.equal(paths.length, 0);
  const result = await messages.search("teamsMeetings", q, check, "latest", stamp, true,
    { source: "teamsMeetings", when: "latest", details: "attendance" });
  assert.equal(result.size, 1);
  const page = [...result.values()][0]!;
  assert.equal(page.source, "teamsMeetings");
  assert.match(page.quote, /Actual start.*Actual end.*\nRecorded attendees Employee A/);
  assert.doesNotMatch(page.quote + page.url, /private/);
  const reopen = () => messages.reopen(q, [...result.keys()], check, ["teamsMeetings"]);
  const beforeOther = paths.length;
  await assert.rejects(messages.reopen({ ...q, actor: "peer", audience: ["peer"] }, [...result.keys()], check, both));
  await assert.rejects(messages.reopen({ ...q, audience: [actor, "peer"] }, [...result.keys()], check, both));
  assert.equal(paths.length, beforeOther);
  assert.deepEqual(await reopen(), result);
  state.participant = "Employee B";
  await assert.rejects(reopen());
  state.admin.teamsMeetings = [];
  const before = paths.length;
  await assert.rejects(reopen());
  assert.equal(paths.length, before);
  assert.ok(paths.every(path => path.startsWith("/v1.0/me/")));
});

test("meeting chat needs both source choices and policy approval on initial search and on replay", async () => {
  const { messages, state, paths } = fixture();
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const search = (allowed?: boolean) => messages.search("teams", q, check, "Review", stamp, true, undefined, allowed);
  assert.equal((await search()).size, 0);
  state.optedIn.delete("teamsMeetings");
  assert.equal((await search(true)).size, 0);
  state.optedIn.add("teamsMeetings");
  state.directory = "different";
  assert.equal((await search(true)).size, 0);
  assert.ok(!paths.includes(messagePath));
  state.directory = tenant;
  const pages = await search(true);
  assert.equal(pages.size, 1);
  const page = [...pages.values()][0]!;
  assert.equal(page.meetingChat, true);
  assert.match(page.quote, /Review is complete/);
  assert.doesNotMatch(page.quote, /Never evidence/);
  const reopen = (tools: string[]) => messages.reopen(q, [...pages.keys()], check, tools);
  assert.deepEqual(await reopen(both), pages);
  state.optedIn.delete("teams");
  await assert.rejects(reopen(both));
  state.optedIn.add("teams");
  paths.length = 0;
  await assert.rejects(reopen(["teams"]));
  assert.ok(!paths.includes(messagePath));
  state.admin.teamsMeetings = [];
  await assert.rejects(reopen(both));
  assert.ok(!paths.includes(messagePath));
  state.admin.teamsMeetings = ["me"];
  state.revision = "2";
  await assert.rejects(reopen(both));
  state.revokeDuringRead = true;
  await assert.rejects(search(true));
  assert.ok(paths.every(path => !path.startsWith("/v1.0/me/")));
});

test("ordinary chats do not need meeting consent and evidence cannot move between employees", async () => {
  const { messages, state, paths } = fixture(direct);
  state.threadType = "oneOnOne";
  state.optedIn.delete("teamsMeetings");
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const pages = await messages.search("teams", q, check, "Review", stamp);
  assert.equal(pages.size, 1);
  assert.equal([...pages.values()][0]!.meetingChat, undefined);
  paths.length = 0;
  const other = { ...q, actor: "peer", audience: ["peer"] };
  await assert.rejects(messages.reopen(other, [...pages.keys()], check, both));
  state.grantTenant = "other";
  assert.equal(await messages.available("teams", q, check), undefined);
  assert.equal(paths.length, 0);
});

test("a named chat cannot broaden to a meeting, even with calendar opt-in", async () => {
  const { messages, state, paths } = fixture();
  state.admin.teams = [group];
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const hits = await messages.search("teams", q, check, "Review", stamp, true, undefined, true);
  assert.equal(hits.size, 0);
  assert.deepEqual(paths, [groupPath]);
  state.admin.teams = [room];
  assert.equal(await messages.available("teams", q, check), undefined);
  assert.deepEqual(paths, [groupPath]);
});

test("a meeting chat question ignores unrelated chat hits and requires both connections before search", async () => {
  const { messages, state, paths } = fixture();
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const search = () => messages.search("teams", q, check, "Review", stamp, true,
    { source: "teams", query: "Review", meetingChat: true }, true);
  state.optedIn.delete("teamsMeetings");
  assert.equal((await search()).size, 0);
  assert.equal(paths.length, 0);
  state.optedIn.add("teamsMeetings");
  state.threadType = "oneOnOne";
  assert.equal((await search()).size, 0);
  assert.ok(!paths.includes(messagePath));
  state.threadType = "meeting";
  assert.equal((await search()).size, 1);
});
