import { isMessage, type MessageReader, type MessageSource } from "./messages.ts";
import type { Passage } from "./collaboration.ts";
import { key, loadPassages, type Candidate, type Database, type Hit } from "./db.ts";
import { containsLabel } from "./graph.ts";
import type { Citation } from "./index.ts";
import type { Capability, Limits, MailAction } from "./planning.ts";
import { readableText } from "./ranking.ts";
import type { ReadView, sourceReader } from "./reading.ts";
import { stopped, type Turn } from "./runs.ts";
import type { Models } from "./types.ts";

// Host-only observation. The planner receives just the names in tools.
// There are no resource IDs, denial reasons, credentials or executable grants.
export type CapabilityReport = {
  status: "success" | "warning";
  summary: string;
  next_actions: ("plan" | "request_approval" | "check_access")[];
  artifacts: {
    sources: ("sharepoint" | MessageSource)[];
    tools: Capability[];
    procedures: Citation[];
    actions: MailAction[];
  };
};
export type Discover = (turn: Turn) => Promise<CapabilityReport>;

export function unavailable(): CapabilityReport {
  return {
    status: "warning",
    summary: "No eligible operation is available for this assignment.",
    next_actions: ["check_access"],
    artifacts: { sources: [], tools: [], procedures: [], actions: [] },
  };
}

// A verified graph edge only locates possible evidence. An assignment can
// name either end of the edge. Never list all procedures in the organisation.
async function procedurePages(db: Database, view: ReadView, turn: Turn) {
  const objective = readableText(turn.brief.objective);
  const { rows } = await db.query<Candidate & { coded: boolean }>(
    `WITH search AS (SELECT brain_record_ids($2) AS ids)
    SELECT f.generation,f.item,f.etag,c.revision,c.ordinal, cardinality(search.ids)>0 AS coded
    FROM brain_files f JOIN brain_chunks c USING(revision) CROSS JOIN search
    WHERE f.generation=ANY($1::uuid[]) AND EXISTS (
      SELECT 1 FROM brain_relationships r WHERE r.revision=c.revision AND r.ordinal=c.ordinal
      AND (r.subject_kind='procedure' OR r.object_kind='procedure')
      AND (r.subject_id=ANY(search.ids) OR r.object_id=ANY(search.ids)
        OR (cardinality(search.ids)=0 AND
          (strpos(lower($2),lower(r.subject_label))>0 OR strpos(lower($2),lower(r.object_label))>0))))
    ORDER BY array_position($1::uuid[],f.generation),f.item,c.ordinal LIMIT 60`,
    [view.generations, objective],
  );
  if (!rows.length) return [];
  const visible = await view.visible(rows);
  let keys = rows.filter((row) => visible.has(row.revision)).map(key);
  if (!keys.length) return [];
  // Load labels only from visible documents. A partial word can narrow the
  // candidate list in SQL, but only a full entity label can match here.
  if (!rows[0]!.coded) {
    const labels = await db.query<{ id: string; subject: string; object: string }>(
      `SELECT r.revision::text||':'||r.ordinal::text AS id, r.subject_label AS subject, r.object_label AS object
       FROM brain_relationships r JOIN brain_files f USING(revision)
       WHERE f.generation=ANY($1::uuid[]) AND (r.revision::text||':'||r.ordinal::text)=ANY($2::text[])
         AND (r.subject_kind='procedure' OR r.object_kind='procedure')`,
      [view.generations, keys],
    );
    const text = objective.toLowerCase();
    const matches = new Set(
      labels.rows
        .filter(
          ({ subject, object }) =>
            containsLabel(text, subject.toLowerCase()) || containsLabel(text, object.toLowerCase()),
        )
        .map(({ id }) => id),
    );
    keys = keys.filter((id) => matches.has(id));
    if (!keys.length) return [];
  }
  const selected: Hit[] = [];
  for (const hit of await loadPassages(db, view.generations, keys)) {
    if ((await view.permitted(hit)) && (await view.active(hit)) && view.governs(hit)) selected.push(hit);
    if (selected.length === 6) break;
  }
  return selected;
}

export function capabilityDiscovery(
  db: Database,
  open: ReturnType<typeof sourceReader>,
  models: Models,
  canCheckProcedures: boolean,
  messages?: MessageReader,
) {
  return async (turn: Turn, policy: Limits, only?: MessageSource | "search") => {
    const { request, brief } = turn;
    const tools: Capability[] = [];
    // A source restriction can only narrow the policy. Do not open unrelated
    // document libraries or request employee grants for unused providers.
    const view = only && only !== "search" ? undefined : await open(request, brief.objective, turn.check);
    let singleChat = false;
    const stamps = new Map<MessageSource, string>();
    const ready = [models.plan, models.generate, models.verify].every((f) => typeof f === "function");
    // Personal messages are available only on explicit foreground requests.
    if (messages && ready && !turn.group && !turn.background && turn.groupVersion === "0") {
      // The sources have independent user grants. Preserve policy order even
      // when a faster provider completes first.
      const grants = await Promise.all(policy.tools.filter(isMessage).filter(s => !only || s === only).map(async source =>
        [source, await messages.inspect(source, request, turn.check)] as const));
      for (const [source, grant] of grants) {
        if (!grant) continue;
        if (source === "teams" && brief.interpretation?.lookup?.meetingChat &&
            (!grant.personalChats || !policy.tools.includes("teamsMeetings") ||
              !await messages.available("teamsMeetings", request, turn.check))) continue;
        stamps.set(source, grant.stamp);
        if (grant.singleChat) singleChat = true;
      }
    }
    async function checkSource(action: "read" | "generate" = "generate") {
      if (view && !(await view.connected(action))) throw new Error(stopped);
      if (!view && !stamps.size) throw new Error(stopped);
    }
    async function searchMessages(source: MessageSource, query: string) {
      const stamp = stamps.get(source);
      if (!messages || !stamp) throw new Error(stopped);
      const hint = brief.interpretation?.lookup;
      const meeting = hint?.source === source ? hint : undefined;
      const pages = await messages.search(source, request, turn.check, query, stamp, true, meeting,
        policy.tools.includes("teamsMeetings"), brief.objective);
      for (const page of pages.values())
        for (const value of [page.title, page.url, page.quote])
          if ((await turn.allowed(value)) !== true) throw new Error(stopped);
      return pages;
    }
    let matches: Hit[] = [];
    async function procedures() {
      const pages = new Map<string, Passage>();
      if (!view || !matches.length) return pages;
      const links = await view.recheck(matches).catch(() => null);
      if (!links) return pages;
      for (const hit of matches) {
        const { title, url } = links.get(hit.revision)!;
        if (
          (await turn.allowed(title)) !== true ||
          (await turn.allowed(url)) !== true ||
          (await turn.allowed(hit.passage)) !== true
        )
          continue;
        pages.set(key(hit), {
          title,
          url,
          version: hit.etag,
          page: hit.page,
          partial: hit.partial,
          quote: hit.passage,
        });
      }
      return pages;
    }
    if (view && ready) {
      await checkSource();
      if (policy.tools.includes("search") && typeof models.embed === "function") tools.push("search");
      if (policy.tools.includes("procedure") && canCheckProcedures) {
        // An optional lookup can fail independently of search. Do not
        // surface the broker error or substitute an unconfirmed procedure.
        matches = await procedurePages(db, view, turn).catch(() => []);
        if ((await procedures()).size) tools.push("procedure");
      }
    }
    tools.push(...stamps.keys());
    if (tools.length && policy.maxSteps > 1 && policy.tools.includes("review")) tools.push("review");
    async function report(): Promise<CapabilityReport> {
      if (!tools.length) return unavailable();
      const pages = tools.includes("procedure") ? await procedures() : new Map<string, Passage>();
      const personal = (await Promise.all([...stamps].map(async ([source, stamp]) =>
        await messages!.available(source, request, turn.check) === stamp ? source : undefined)))
        .filter((source): source is MessageSource => !!source);
      const documents = !!pages.size || tools.includes("search");
      if (!documents && !personal.length) return unavailable();
      await checkSource();
      return {
        status: "success",
        summary: "Evidence tools are available for this assignment.",
        next_actions: ["plan"],
        artifacts: {
          sources: documents ? ["sharepoint", ...personal] : personal,
          tools: tools.filter((tool) =>
            isMessage(tool) ? personal.includes(tool) : tool !== "procedure" || pages.size > 0,
          ),
          procedures: [...pages.values()].map(({ quote: _, ...page }) => page),
          actions: [],
        },
      };
    }
    return { tools, singleChat, procedures, checkSource, searchMessages, report };
  };
}
