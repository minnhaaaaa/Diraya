import { createHash } from "node:crypto";
import type { ExternalHit, Reference } from "./connected.ts";
import { GraphForbidden, graphCall, safeUrl, segment } from "./microsoft.ts";
import { answerLanguage, answerProblem, readableText, terms } from "./ranking.ts";

export type MeetingSearch = {
  when?: "latest" | "next" | "recent";
  details?: "schedule" | "attendance";
};

const calendar = "/me/calendar";
const calendarPageSize = 1000;
const meetings = "/me/onlineMeetings";
const fields = "id,changeKey,subject,start,end,isCancelled,isOnlineMeeting,onlineMeetingProvider,onlineMeeting";
const windowMs = 30 * 86_400_000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function need(valid: unknown): asserts valid {
  if (!valid) throw new Error("Meeting unavailable");
}
function identifier(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_+=/-]{1,2048}$/.test(id);
}
function utc(value: unknown) {
  need(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|\+00:00)?$/.test(value));
  const ms = Date.parse(value.replace(/(?:Z|\+00:00)?$/, "Z"));
  need(Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value.slice(0, 19)));
  return ms;
}
const iso = (ms: number) => new Date(ms).toISOString();
type CalendarEvent = {
  id: string; changeKey: string; subject: string; isOrganizer?: boolean; isOnlineMeeting: boolean;
  onlineMeetingProvider: string; isCancelled: boolean; onlineMeeting?: { joinUrl?: string };
  start: { dateTime: string; timeZone: string }; end: { dateTime: string; timeZone: string };
};

function occurrence(row: CalendarEvent) {
  if (row?.isCancelled !== false || row.isOnlineMeeting !== true ||
      row.onlineMeetingProvider !== "teamsForBusiness") return;
  need(identifier(row.id) && identifier(row.changeKey) && typeof row.subject === "string" &&
    row.subject.length <= 512 && row.start?.timeZone === "UTC" && row.end?.timeZone === "UTC");
  const start = utc(row.start.dateTime), end = utc(row.end.dateTime);
  need(end > start);
  const title = readableText(row.subject).replace(/\s+/gu, " ").trim() || "Teams meeting";
  const join = row.onlineMeeting?.joinUrl;
  return { id: row.id, title, start, end, join, isOrganizer: row.isOrganizer, version: hash([row.changeKey, start, end, join, title]) };
}
type Occurrence = NonNullable<ReturnType<typeof occurrence>>;
type Report = { id: string; meetingStartDateTime: string; meetingEndDateTime: string };
function overlaps(event: Occurrence, report: Report) {
  const start = utc(report.meetingStartDateTime), end = utc(report.meetingEndDateTime);
  need(identifier(report.id) && end > start);
  return start < event.end && end > event.start;
}

type Session = { meeting: string; report: string | string[] };
const maxSessions = 3;

function reportIds(report: unknown): report is Session["report"] {
  return identifier(report) || (Array.isArray(report) && report.length > 1 && report.length <= maxSessions &&
    report.every(identifier) && new Set(report).size === report.length);
}

function distinct(reports: Report[]) {
  return reports.every((row, i) => !i || utc(row.meetingStartDateTime) >= utc(reports[i - 1]!.meetingEndDateTime));
}

function timeRange(start: number, end: number, ar: boolean) {
  return new Intl.DateTimeFormat(ar ? "ar-AE-u-nu-latn" : "en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric", hourCycle: "h23",
    hour: "2-digit", minute: "2-digit",
    ...(start % 60_000 || end % 60_000 ? { second: "2-digit" } : {}),
    ...(start % 1000 || end % 1000 ? { fractionalSecondDigits: 3 } : {}),
  }).formatRange(start, end);
}

// Keep the parsed roster bound to this exact live read. It must not travel
// in citation metadata when only the link and title are shared.
type Roster = { start: number; end: number; names: string[] };
const rosters = new WeakMap<ExternalHit["page"], Roster[]>();

// Never add counts across sessions. The same person may rejoin the meeting.
export function attendanceClaim(question: string, page: ExternalHit["page"]) {
  const attendance = rosters.get(page);
  if (!attendance || page.source !== "teamsMeetings" || page.partial || page.sharedExcerpt) return;
  const ar = answerLanguage(question) === "Arabic";
  const list = new Intl.ListFormat("en");
  const sessions = attendance.map(({ start, end, names }) => {
    const range = timeRange(start, end, ar);
    return ar
      ? range + " UTC — «" + names.join("، ") + "» (العدد " + names.length + ")"
      : range + " UTC — " + list.format(names) + " (" + names.length + (names.length === 1 ? " participant)" : " participants)");
  });
  const statement = ar
    ? "سُجّل الحضور في اجتماع «" + page.title + "» يوم " + sessions.join("، ") + "."
    : "Teams recorded attendance for “" + page.title + "” on " + sessions.join(". ") + ".";
  if (answerProblem(question, statement, page.quote)) return;
  return { statement, evidence: 1, quote: page.quote };
}

// Use only a calendar record freshly reopened by the connector. The verifier
// still has to establish that the schedule answers the entire question.
export function scheduleClaim(question: string, page: ExternalHit["page"]) {
  if (page.source !== "teamsMeetings" || !page.schedule || page.partial || page.sharedExcerpt) return;
  const { start, end } = page.schedule;
  const ar = answerLanguage(question) === "Arabic";
  const range = timeRange(start, end, ar);
  const statement = ar
    ? "الموعد المقرر لاجتماع «" + page.title + "» هو " + range + " بالتوقيت العالمي (UTC)."
    : "The calendar lists “" + page.title + "” for " + range + " UTC.";
  if (answerProblem(question, statement, page.quote)) return;
  return { statement, evidence: 1, quote: page.quote };
}

// All access goes through the signed-in employee. Never send a search phrase,
// meeting join link or an attendee list to any endpoint supplied by a record.
export function meetingReader(http: typeof fetch, grant: () => Promise<string>, now = Date.now) {
  async function get(path: string) {
    const response = await graphCall(http, await grant(), path);
    need(response.status === 200);
    return response.json();
  }

  async function find(subject: string, when: NonNullable<MeetingSearch["when"]>, attendance: boolean) {
    const at = now(), future = when === "next";
    const params = new URLSearchParams({
      startDateTime: iso(future ? at : at - windowMs), endDateTime: iso(future ? at + windowMs : at),
      $select: attendance ? fields + ",isOrganizer" : fields, $top: String(calendarPageSize),
    });
    const path = calendar + "/calendarView";
    const phrase = terms(subject).join(" ");
    need(!subject.trim() || phrase);
    const matches = new Map<string, Occurrence>();
    const cursors = new Set<string>();
    for (let page = 0; page < 3; page++) {
      const data = await get(path + "?" + params);
      need(Array.isArray(data?.value) && data.value.length <= calendarPageSize);
      for (const row of data.value) {
        const event = occurrence(row);
        if (!event || (future ? event.start <= at || event.start > at + windowMs :
            event.start > at || event.start < at - windowMs)) continue;
        if (phrase && !(" " + terms(event.title).join(" ") + " ").includes(" " + phrase + " ")) continue;
        matches.set(event.id, event);
      }
      if (!data["@odata.nextLink"]) break;
      // Copy only the paging cursor into the original fixed request.
      const next = new URL(data["@odata.nextLink"]);
      need(page < 2 && next.origin === "https://graph.microsoft.com" && !next.username &&
        !next.password && !next.hash && next.pathname === "/v1.0" + path);
      const cursor = [...next.searchParams].filter(([key]) => /^\$skip(token)?$/i.test(key));
      need(cursor.length === 1 && cursor[0]?.[1] && !cursors.has(cursor[0][1]));
      cursors.add(cursor[0][1]);
      for (const key of [...params.keys()]) if (/^\$skip(token)?$/i.test(key)) params.delete(key);
      params.set(...cursor[0]);
    }
    const selected = [...matches.values()].sort((a, b) => future ? a.start - b.start : b.start - a.start);
    if (when !== "recent" && selected[0]?.start === selected[1]?.start) return [];
    return selected.slice(0, when === "recent" ? 3 : 1);
  }

  // Graph creates one report each time a call ends. Only consider separate
  // sessions on this calendar occurrence, even when the join URL recurs.
  async function actual(event: Occurrence) {
    if (!event.join) return;
    need(typeof event.join === "string" && event.join.length <= 8192);
    const join = safeUrl(event.join, "teams");
    need(/^\/(?:l\/meetup-join|meet)\//.test(new URL(join).pathname));
    const filter = encodeURIComponent("JoinWebUrl eq '" + join.replaceAll("'", "''") + "'");
    const rows = await get(meetings + "?$filter=" + filter);
    if (!Array.isArray(rows?.value) || rows.value.length !== 1 || rows["@odata.nextLink"]) return;
    const meeting = rows.value[0];
    need(identifier(meeting?.id) && safeUrl(meeting.joinWebUrl, "teams") === join);
    // Graph v1.0 does not support getting attendance details for channel meetings.
    if (/@thread\.(?:tacv2|skype)$/i.test(meeting.chatInfo?.threadId ?? "")) return;
    const reports = await get(meetings + "/" + segment(meeting.id) + "/attendanceReports");
    need(Array.isArray(reports?.value) && reports.value.length <= 50 && !reports["@odata.nextLink"]);
    const sessions: Report[] = reports.value.filter((report: Report) => overlaps(event, report))
      .sort((a: Report, b: Report) => utc(a.meetingStartDateTime) - utc(b.meetingStartDateTime));
    const report = sessions.length === 1 ? sessions[0]!.id : sessions.map(s => s.id);
    if (!reportIds(report) || !distinct(sessions)) return;
    return { meeting: meeting.id as string, report };
  }

  async function hit(event: Occurrence, session?: Session): Promise<ExternalHit | undefined> {
    const { id, title, start, end, version } = event;
    const lines = [title, "Scheduled (UTC) " + iso(start) + " to " + iso(end) + "."];
    let partial = false;
    const attendance: Roster[] = [];
    const summaries: string[] = [];
    if (session) {
      const ids = [session.report].flat();
      const records = await Promise.all(ids.map(report => get(
        meetings + "/" + segment(session.meeting) + "/attendanceReports/" +
        segment(report) + "?$expand=attendanceRecords",
      )));
      need(distinct(records));
      for (const [i, detail] of records.entries()) {
        need(detail?.id === ids[i] && overlaps(event, detail));
        const count = detail.totalParticipantCount;
        need(Number.isSafeInteger(count) && count >= 0 && Array.isArray(detail.attendanceRecords));
        const start = utc(detail.meetingStartDateTime), end = utc(detail.meetingEndDateTime);
        const summary = "Teams attendance report. Actual start (UTC) " + iso(start) +
          ". Actual end (UTC) " + iso(end) + ". Participant count " + count + ".";
        summaries.push(summary);
        lines.push(summary);
        const names: string[] = [];
        for (const entry of detail.attendanceRecords) {
          const name = entry?.identity?.displayName;
          if (typeof name !== "string" || name.length > 160 || /[@<>]/u.test(name)) continue;
          const clean = readableText(name).trim().replace(/\s+/gu, " ");
          if (clean) names.push(clean);
        }
        const incomplete = names.length !== count || !!detail["attendanceRecords@odata.nextLink"];
        if (incomplete) {
          partial = true;
          lines.push("The attendee names are incomplete.");
        } else if (names.length) {
          lines.push("Recorded attendees " + names.sort().join(", ") + ".");
          attendance.push({ start, end, names });
        }
      }
    } else {
      lines.push("Calendar schedule only. Actual times and attendance are unknown.");
    }
    const text = lines.join("\n");
    // Keep per-session counts and timestamps when a full roster won't fit.
    // Never send a prefix of a roster as evidence. Hash the entire record
    // so even an omitted name changing invalidates the previous reference.
    const quote = text.length <= 2400 ? text :
      [...lines.slice(0, 2), ...summaries, "The full attendee list is too long to include."].join("\n");
    // No join links, names, subject or credentials in the stored reference.
    const binding = hash([version, session?.meeting, session?.report]);
    const key = Buffer.from(JSON.stringify([id, binding, session?.meeting, session?.report])).toString("base64url");
    need(key.length <= 10000);
    const page: ExternalHit["page"] = {
      source: "teamsMeetings", title, version: hash([key, text]), page: 1,
      ...(!session ? { schedule: { start, end } } : {}),
      url: safeUrl("https://outlook.office365.com/calendar/item/" + segment(id), "outlook"),
      quote, partial: partial || text.length > 2400,
    };
    if (session && !page.partial && attendance.length === [session.report].flat().length) rosters.set(page, attendance);
    return { ref: { chat: "", id: key }, page };
  }

  async function search(query: string, options: MeetingSearch = {}): Promise<ExternalHit[]> {
    const when = options.when ?? "recent";
    need(query.length <= 160 && (query.trim() || options.when));
    need(["latest", "next", "recent"].includes(when) &&
      (options.details === undefined || options.details === "schedule" || options.details === "attendance"));
    if (when === "next" && options.details === "attendance") return [];
    const attendance = options.details === "attendance";
    const events = await find(query, when, attendance);
    // Graph only exposes attendance reports to the organizer. An explicit
    // negative can reject the entire request without probing meeting links.
    // A positive or missing flag never authorizes a read on its own.
    if (attendance && events.some(event => event.isOrganizer === false))
      throw new GraphForbidden("Attendance report restricted");
    const rows = await Promise.all(events.map(async event => {
      if (options.details !== "attendance") return hit(event);
      const session = await actual(event);
      return session && hit(event, session);
    }));
    return rows.filter((item): item is ExternalHit => !!item);
  }

  async function reopen(ref: Reference): Promise<ExternalHit | undefined> {
    need(ref.chat === "" && ref.file === undefined && ref.page === undefined &&
      ref.id.length <= 10000 && /^[\w-]+$/.test(ref.id));
    const data = JSON.parse(Buffer.from(ref.id, "base64url").toString());
    need(Array.isArray(data) && data.length === 4);
    const [id, version, meeting, report] = data;
    need(identifier(id) && typeof version === "string" && /^[a-f0-9]{64}$/.test(version) &&
      ((meeting === null && report === null) || (identifier(meeting) && reportIds(report))));
    const event = occurrence(await get(calendar + "/events/" + segment(id) + "?$select=" + fields + (meeting ? ",isOrganizer" : "")));
    if (!event || event.id !== id || hash([event.version, meeting, report]) !== version) return;
    if (meeting && event.isOrganizer === false) throw new GraphForbidden("Attendance report restricted");
    return hit(event, meeting ? { meeting, report } : undefined);
  }
  return { search, reopen };
}
