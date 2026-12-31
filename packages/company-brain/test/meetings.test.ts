import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphForbidden } from "../src/microsoft.ts";
import { attendanceClaim, meetingReader, scheduleClaim } from "../src/meetings.ts";

const calendar = "/v1.0/me/calendar/calendarView";
const lookup = "/v1.0/me/onlineMeetings";
const reports = lookup + "/meeting-1/attendanceReports";
const start = "2026-12-10T10:00:00";
const end = "2026-12-10T11:00:00";
const joinUrl = "https://teams.microsoft.com/l/meetup-join/abc/0?context=private";
const event = {
  id: "event-A", isCancelled: false, isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness",
  changeKey: "v1", onlineMeeting: { joinUrl }, subject: "Monthly review مراجعة شهرية",
  start: { timeZone: "UTC", dateTime: start }, end: { timeZone: "UTC", dateTime: end },
  attendees: [{ name: "Invited only" }], body: { content: "Do not retrieve" },
};
const session = {
  id: "report-1", meetingStartDateTime: "2026-12-10T10:02:00Z", meetingEndDateTime: "2026-12-10T10:57:00Z",
};
function fixture() {
  const paths: string[] = [];
  const state = {
    event: structuredClone(event), events: [event], sessions: [session],
    second: undefined as undefined | (typeof session & { totalParticipantCount: number;
      attendanceRecords: { identity: { displayName: string } }[] }),
    thread: "19:meeting_ex@thread.v2", link: joinUrl, deny: false, grants: 0, current: true,
    revokeAfterList: false, next: "", detail: { ...session, totalParticipantCount: 2, attendanceRecords: [
      { identity: { displayName: "Employee A" }, emailAddress: "hidden@example.test" },
      { identity: { displayName: "Employee B" } },
    ] },
  };
  const reader = meetingReader(async (target, init) => {
    const url = new URL(String(target)), path = url.pathname;
    paths.push(path);
    assert.equal(url.origin, "https://graph.microsoft.com");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer delegated-" + paths.length);
    if (path === calendar || path === "/v1.0/me/calendar/events/event-A") {
      assert.doesNotMatch(url.searchParams.get("$select")!, /attendees|body|organizer/);
      if (path !== calendar) return Response.json(state.event);
      if (state.next && !url.searchParams.has("$skiptoken"))
        return Response.json({ value: [], "@odata.nextLink": state.next });
      if (state.revokeAfterList) state.current = false;
      return Response.json({ value: state.events });
    }
    if (path === lookup) {
      assert.equal(url.searchParams.get("$filter"), "JoinWebUrl eq '" + joinUrl + "'");
      return Response.json({ value: [{ id: "meeting-1", joinWebUrl: state.link, chatInfo: { threadId: state.thread } }] });
    }
    if (path === reports) return Response.json({ value: state.sessions });
    if (path === reports + "/report-2" && state.second) return Response.json(state.second);
    assert.equal(path, reports + "/report-1");
    assert.equal(url.searchParams.get("$expand"), "attendanceRecords");
    return state.deny ? new Response(null, { status: 403 }) : Response.json(state.detail);
  }, async () => {
    if (!state.current) throw new Error("Revoked");
    return "delegated-" + ++state.grants;
  }, () => Date.parse("2026-12-11T00:00:00Z"));
  return { reader, paths, state };
}

test("a non-organizer can read schedules but never fetch an attendance report, including on replay", async () => {
  const { reader, state, paths } = fixture();
  const [record] = await reader.search("monthly", { details: "attendance" });
  assert.ok(record);
  const first = paths.length;
  Object.assign(state.event, { isOrganizer: false });
  state.events = [state.event];
  await assert.rejects(reader.search("monthly", { details: "attendance" }), GraphForbidden);
  await assert.rejects(reader.reopen(record.ref), GraphForbidden);
  const [schedule] = await reader.search("monthly", { details: "schedule" });
  assert.ok(schedule?.page.schedule);
  assert.deepEqual(paths.slice(first), [calendar, "/v1.0/me/calendar/events/event-A", calendar]);
});

test("one report is bound to the right occurrence and each reopen uses fresh delegated reads", async () => {
  const { reader, paths, state } = fixture();
  state.sessions.unshift({ ...session, id: "prior", meetingStartDateTime: "2026-12-03T10:02:00Z",
    meetingEndDateTime: "2026-12-03T10:57:00Z" });
  const [hit] = await reader.search("مراجعة شهرية", { when: "latest", details: "attendance" });
  assert.ok(hit);
  assert.deepEqual(paths, [calendar, lookup, reports, reports + "/report-1"]);
  assert.equal(hit.page.source, "teamsMeetings");
  assert.equal(scheduleClaim("What time was the meeting?", hit.page), undefined);
  assert.equal(hit.page.url, "https://outlook.office365.com/calendar/item/event-A");
  assert.match(hit.page.quote, /Scheduled.*10:00:00.*11:00:00/);
  assert.match(hit.page.quote, /Actual start.*10:02:00.*Actual end.*10:57:00/);
  assert.match(hit.page.quote, /Participant count 2.*\nRecorded attendees Employee A, Employee B/);
  assert.doesNotMatch(JSON.stringify(hit), /Invited only|hidden@|private|Do not retrieve/);
  assert.doesNotMatch(Buffer.from(hit.ref.id, "base64url").toString(), /private|Employee A|Monthly review/);
  assert.deepEqual(await reader.reopen(hit.ref), hit);
  assert.deepEqual(paths.slice(4), ["/v1.0/me/calendar/events/event-A", reports + "/report-1"]);
  state.detail.attendanceRecords.pop();
  const partial = await reader.reopen(hit.ref);
  assert.equal(partial?.page.partial, true);
  assert.notEqual(partial?.page.version, hit.page.version);
  state.deny = true;
  await assert.rejects(reader.reopen(hit.ref));
  state.current = false;
  const before = paths.length;
  await assert.rejects(reader.reopen(hit.ref), /Revoked/);
  assert.equal(paths.length, before);
});

test("separate resumed sessions retain their own timestamps, counts and names on every read", async () => {
  const { reader, paths, state } = fixture();
  const resumed = { id: "report-2", meetingStartDateTime: "2026-12-10T10:58:00Z",
    meetingEndDateTime: "2026-12-10T11:03:00Z" };
  state.sessions.unshift(resumed);
  state.second = { ...resumed, totalParticipantCount: 1, attendanceRecords: [
    { identity: { displayName: "Employee A" } },
  ] };
  const [hit] = await reader.search("monthly", { when: "latest", details: "attendance" });
  assert.ok(hit);
  assert.equal(hit.page.partial, false);
  assert.match(hit.page.quote, /Participant count 2.*\nRecorded attendees Employee A, Employee B.*\n.*10:58:00.*Participant count 1/);
  assert.doesNotMatch(hit.page.quote, /Participant count 3|Invited only|hidden@/);
  const claim = attendanceClaim("Who attended?", hit.page);
  assert.match(claim!.statement, /Employee A and Employee B .*2 participants.*Employee A .*1 participant/);
  const { quote, ...metadata } = hit.page;
  assert.doesNotMatch(JSON.stringify(metadata), /Employee A|Employee B/);
  assert.equal(attendanceClaim("Who attended?", { ...metadata, quote }), undefined);
  assert.equal(attendanceClaim("Who attended?", { ...hit.page, sharedExcerpt: true }), undefined);
  assert.deepEqual(paths, [calendar, lookup, reports, reports + "/report-1", reports + "/report-2"]);
  assert.deepEqual(await reader.reopen(hit.ref), hit);
  assert.doesNotMatch(Buffer.from(hit.ref.id, "base64url").toString(), /private|Employee|Monthly/);
  state.second.meetingStartDateTime = "2026-12-10T10:50:00Z";
  await assert.rejects(reader.reopen(hit.ref));
  state.sessions = [session, state.second];
  const before = paths.length;
  assert.deepEqual(await reader.search("monthly", { details: "attendance" }), []);
  assert.deepEqual(paths.slice(before), [calendar, lookup, reports]);
});

test("partial attendance never supplies a complete candidate and withdrawals leave no names", async () => {
  const { reader, state } = fixture();
  state.detail.attendanceRecords.pop();
  const [partial] = await reader.search("monthly", { details: "attendance" });
  assert.ok(partial?.page.partial);
  assert.equal(attendanceClaim("Who attended?", partial.page), undefined);
  state.current = false;
  await assert.rejects(reader.reopen(partial.ref), /Revoked/);
});

test("scheduled info never implies attendance and needs no online meeting or report calls", async () => {
  const { reader, paths, state } = fixture();
  const next = { ...event, id: "event-B", start: { ...event.start, dateTime: "2026-12-12T08:00:00" },
    end: { ...event.end, dateTime: "2026-12-12T09:00:00" } };
  state.events = [{ ...next, id: "canceled", isCancelled: true }, next, { ...next, isOnlineMeeting: false }];
  const [hit] = await reader.search("", { when: "next" });
  assert.ok(hit);
  assert.match(hit.page.quote, /2026-12-12T08:00:00/);
  assert.match(hit.page.quote, /attendance are unknown/);
  assert.doesNotMatch(hit.page.quote, /Invited only|Employee A/);
  assert.deepEqual(paths, [calendar]);
  state.events = [event];
  const [past] = await reader.search("monthly review");
  assert.ok(past);
  assert.deepEqual(await reader.reopen(past.ref), past);
  assert.equal((await reader.search("unknown")).length, 0);
  assert.ok(paths.every(path => path.startsWith("/v1.0/me/calendar/")));
});

test("a schedule candidate preserves both UTC dates and never uses incomplete or shared excerpts", async () => {
  const { reader, state } = fixture();
  state.events = [{ ...event, start: { ...event.start, dateTime: "2026-12-09T23:59:30" },
    end: { ...event.end, dateTime: "2026-12-10T00:01:00" } }];
  const [hit] = await reader.search("monthly", { details: "schedule" });
  assert.ok(hit);
  const question = "When was the review scheduled?";
  const claim = scheduleClaim(question, hit.page);
  assert.match(claim!.statement, /9 Dec 2026.*23:59:30.*10 Dec 2026.*00:01:00.*UTC/);
  assert.equal(claim!.quote, hit.page.quote);
  assert.equal(scheduleClaim(question, { ...hit.page, partial: true }), undefined);
  assert.equal(scheduleClaim(question, { ...hit.page, sharedExcerpt: true }), undefined);
});

test("fail closed for missing or ambiguous reports, channel meetings and mismatched IDs", async () => {
  const { reader, paths, state } = fixture();
  const latest = () => reader.search("", { when: "latest", details: "attendance" });
  state.sessions = [];
  assert.deepEqual(await latest(), []);
  state.sessions = [session, { ...session, id: "duplicate" }];
  assert.deepEqual(await latest(), []);
  state.thread = "19:room@thread.tacv2";
  state.sessions = [session];
  assert.deepEqual(await latest(), []);
  assert.ok(!paths.includes(reports + "/report-1"));
  state.thread = "19:meeting_ex@thread.v2";
  state.detail.id = "wrong";
  await assert.rejects(latest());
  state.link = "https://example.test/invite";
  await assert.rejects(latest());
  state.link = joinUrl;
  state.events = [event, { ...event, id: "other" }];
  assert.deepEqual(await latest(), []);
});

test("one approval per calendar page, fixed endpoints, no stale meeting or substituted report", async () => {
  const { reader, state, paths } = fixture();
  state.next = "https://example.test" + calendar + "?$skiptoken=abc";
  await assert.rejects(reader.search("monthly"));
  assert.deepEqual(paths, [calendar]);
  state.next = "https://graph.microsoft.com" + calendar + "?$skiptoken=abc";
  const [hit] = await reader.search("monthly", { details: "attendance" });
  assert.ok(hit);
  assert.equal(paths.filter(p => p === calendar).length, 3);
  const forged = JSON.parse(Buffer.from(hit.ref.id, "base64url").toString());
  forged[3] = "other";
  const reads = paths.filter(path => path.includes("/attendanceReports/")).length;
  assert.equal(await reader.reopen({ ...hit.ref, id: Buffer.from(JSON.stringify(forged)).toString("base64url") }), undefined);
  state.event.changeKey = "v2";
  assert.equal(await reader.reopen(hit.ref), undefined);
  state.event.isCancelled = true;
  assert.equal(await reader.reopen(hit.ref), undefined);
  assert.equal(paths.filter(path => path.includes("/attendanceReports/")).length, reads);
});

test("a withdrawn grant between calendar discovery and meeting lookup stops here", async () => {
  const { reader, state, paths } = fixture();
  state.revokeAfterList = true;
  await assert.rejects(reader.search("", { when: "latest", details: "attendance" }), /Revoked/);
  assert.deepEqual(paths, [calendar]);
});

test("a busy calendar can select a single match after 999 unrelated meetings in one page", async () => {
  const { reader, paths, state } = fixture();
  state.events = Array.from({ length: 999 }, (_, i) => ({ ...event, id: "event-" + i, subject: "Other " + i }));
  state.events.push(event);
  const [result] = await reader.search("مراجعة شهرية", { when: "latest" });
  assert.equal(result?.page.title, event.subject);
  assert.deepEqual(paths, [calendar]);
  state.events.push({ ...event, id: "over" });
  await assert.rejects(reader.search("monthly"));
});

test("a large attendance report retains its counts and times without exposing a truncated list of names", async () => {
  const { reader, state } = fixture();
  state.detail.totalParticipantCount = 300;
  state.detail.attendanceRecords = Array.from({ length: 300 }, (_, i) => ({
    identity: { displayName: "Participant " + i }, emailAddress: "hidden@example.test",
  }));
  const [hit] = await reader.search("monthly", { details: "attendance" });
  assert.ok(hit);
  assert.match(hit.page.quote, /Actual start .*10:02:00.*10:57:00.*Participant count 300/);
  assert.doesNotMatch(hit.page.quote, /Participant \d|hidden@/);
  assert.equal(hit.page.partial, true);
  assert.equal(attendanceClaim("Who attended?", hit.page), undefined);
  assert.deepEqual(await reader.reopen(hit.ref), hit);
  state.detail.attendanceRecords[17]!.identity.displayName = "Renamed person";
  assert.notEqual((await reader.reopen(hit.ref))?.page.version, hit.page.version);
});
