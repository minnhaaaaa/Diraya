import { embeddingSpace, sourceLock, type Database, type SQL } from "./db.ts";
import type { Models } from "./types.ts";

export const sourceNames = Object.freeze([
  "sharepoint",
  "outlook",
  "teams",
  "gmail",
  "slack",
  "entra",
] as const);
export type SourceName = (typeof sourceNames)[number];
type Admin = Readonly<{ tenant: string; actor: string }>;
type Option = { id: string; label: string };
type Grant =
  | { state: "granted"; options: readonly Option[] }
  | { state: "disconnected" | "pending_consent" | "restricted" | "unavailable" };

// The host resolves the live tenant grant. Options are complete permitted units,
// such as a document library, never free-form OAuth scopes or access tokens.
export type SourceConnector = {
  inspect: (admin: Admin) => Promise<Grant>;
  begin?: (admin: Admin) => Promise<string>;
};
type Settings = {
  db: Database;
  admin: Admin;
  authorize: (admin: Admin) => Promise<boolean>;
  connectors: Partial<Record<SourceName, SourceConnector>>;
  models: Pick<Models, "space" | "dimensions">;
  // Notify the host to reconcile the committed selection. It can also poll it.
  reconcile: (event: { tenant: string; source: SourceName; revision: string }) => Promise<void>;
};
type Selection = { revision: string; resources: string[] };
type Progress = {
  files: number;
  pending: number;
  issues: number;
  scanned: boolean;
  scanFailed: boolean;
  oldestScanAt: number | null;
};
export type SourceRow = {
  source: SourceName;
  revision: string;
  status: Exclude<Grant["state"], "granted"> | "ready" | "syncing" | "attention";
  active: boolean;
  action: "connect" | "configure" | null;
  selected: string[];
  options: Option[];
  progress?: Progress;
};
export type SourceCommand =
  | { action: "list" }
  | ({ source: SourceName } & (
      | { action: "connect" }
      | { action: "save"; revision: string; resources: string[] }
      | { action: "disconnect"; revision: string }
      | { action: "confirm"; token: string }
    ));
type Impact = { files: number; assignments: number };
export type SourceResult =
  | { kind: "list"; rows: SourceRow[]; notifyFailed?: boolean }
  | { kind: "authorize"; path: string }
  | ({ kind: "review"; source: SourceName; token: string; removed: number; disconnect: boolean } & Impact);
type Review = Selection & Impact & { removed: string[] };
const changed = "Source selection changed. Refresh and review again.";
const invalid = "Invalid source request";

function valid(source: string): asserts source is SourceName {
  if (!sourceNames.some((name) => name === source)) throw new Error(invalid);
}
function nonempty(id: unknown): id is string {
  return typeof id === "string" && !!id.trim() && !id.includes("\0");
}

export async function selection(db: SQL, tenant: string, source: SourceName): Promise<Selection> {
  const { rows } = await db.query<Selection>(
    "SELECT revision,resources FROM brain_source_changes WHERE tenant=$1 AND source=$2 ORDER BY sequence DESC LIMIT 1",
    [tenant, source],
  );
  if (rows[0]) return rows[0];
  // Include existing approved libraries on first use. No configuration is written by a read.
  const initial =
    source === "sharepoint"
      ? (
          await db.query<{ drive: string }>(
            "SELECT drive FROM brain_sources WHERE tenant=$1 ORDER BY drive",
            [tenant],
          )
        ).rows.map((r) => r.drive)
      : [];
  return { revision: "initial", resources: initial };
}

// Use only on the server. This is an upper bound, never a substitute for live user grants.
export async function selectedResources(db: Database, tenant: string, source: SourceName) {
  valid(source);
  return (await selection(db, tenant, source)).resources;
}

async function progress(db: SQL, tenant: string, ids: string[]) {
  const { rows } = await db.query<Progress>(
    `
    SELECT count(f.revision)::int AS files,
      count(*) FILTER(WHERE f.status='pending')::int AS pending,
      count(*) FILTER(WHERE f.status IN ('partial','unreadable')
        OR (f.status='pending' AND f.attempts>=3 AND f.retry_at<=now()))::int AS issues,
      count(DISTINCT s.drive) FILTER(WHERE s.synced_at IS NOT NULL AND s.scan_state='idle')
        =cardinality($2::text[]) AS scanned,
      coalesce(bool_or(s.scan_state='failed'),false) AS "scanFailed",
      CASE WHEN count(DISTINCT s.drive) FILTER(WHERE s.synced_at IS NOT NULL)=cardinality($2::text[])
        THEN extract(epoch FROM min(s.synced_at))::float8 * 1000 END AS "oldestScanAt"
    FROM brain_sources s LEFT JOIN brain_files f USING(generation)
    WHERE s.tenant=$1 AND s.drive=ANY($2::text[])`,
    [tenant, ids],
  );
  return rows[0]!;
}

// Share the same definition between review, confirmation and withdrawal.
// A run can use another library through a citation or its supporting page.
// Count each live assignment once, even when it has several pending actions.
const affected = `WITH dependencies AS (
  SELECT assignment,revision FROM assignment_revisions
    WHERE tenant=$1 AND NOT source_withdrawn AND (drive=ANY($2::text[]) OR evidence_drives && $2::text[])
  UNION
  SELECT assignment,revision FROM assignment_runs WHERE tenant=$1 AND evidence_drives && $2::text[]
  UNION
  SELECT g.assignment,g.revision FROM assignment_groups g JOIN assignment_findings f USING(tenant,assignment)
    WHERE g.tenant=$1 AND f.shared_at IS NOT NULL AND f.drives && $2::text[]
  UNION
  SELECT assignment,revision FROM assignment_documents WHERE tenant=$1 AND state='pending'
    AND (drive IS NULL OR drive=ANY($2::text[]))
  UNION
  SELECT assignment,revision FROM assignment_drafts d WHERE tenant=$1 AND state IN ('pending','approved')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.content #> '{delivery,selected,attachments}') file
      WHERE file->>'source'='sharepoint' AND file->>'drive'=ANY($2::text[]))
)`;

async function impact(db: SQL, tenant: string, source: SourceName, removed: string[]): Promise<Impact> {
  if (source !== "sharepoint" && source !== "outlook") return { files: 0, assignments: 0 };
  const { rows } = await db.query<Impact>(
    source === "sharepoint"
      ? `${affected}
    SELECT (SELECT count(*)::int FROM brain_sources s JOIN brain_files f USING(generation)
      WHERE s.tenant=$1 AND s.drive=ANY($2::text[])) AS files,
    (SELECT count(*)::int FROM assignments a JOIN dependencies d
      ON d.assignment=a.id AND d.revision=a.revision WHERE a.tenant=$1) AS assignments`
      : `SELECT 0 AS files,count(DISTINCT assignment)::int AS assignments FROM assignment_drafts
     WHERE tenant=$1 AND resource=ANY($2::text[]) AND state IN ('pending','approved')`,
    [tenant, removed],
  );
  return rows[0]!;
}

async function withdrawPreviews(tx: SQL, tenant: string, source: SourceName, removed: string[]) {
  const params = [tenant, removed];
  if (source === "outlook") {
    await tx.query(
      `UPDATE assignment_drafts SET state='superseded',content=NULL WHERE tenant=$1
      AND resource=ANY($2::text[]) AND state IN ('pending','approved')`,
      params,
    );
  }
  if (source !== "sharepoint") return;
  // Never erase an attempted write or its reconciliation receipt.
  await tx.query(
    `${affected}, cleared AS (
    UPDATE assignment_documents SET state='superseded',content=NULL WHERE tenant=$1 AND state='pending'
      AND (assignment,revision) IN (SELECT * FROM dependencies)
  ) UPDATE assignment_drafts SET state='superseded',content=NULL
    WHERE tenant=$1 AND state IN ('pending','approved') AND (assignment,revision) IN (SELECT * FROM dependencies)`,
    params,
  );
  await tx.query(
    `UPDATE assignment_runs SET evidence_drives=ARRAY(
    SELECT unnest(evidence_drives) EXCEPT SELECT unnest($2::text[]))
    WHERE tenant=$1 AND evidence_drives && $2::text[]`,
    params,
  );
}

export function sourceManagement({ db, admin, authorize, connectors, models, reconcile }: Settings) {
  const { tenant, actor } = admin;
  if (!nonempty(tenant) || !nonempty(actor)) throw new Error(invalid);
  const identity = Object.freeze({ tenant, actor });
  async function guard() {
    if ((await authorize(identity)) !== true) throw new Error("Access denied");
  }

  async function grant(source: SourceName): Promise<Grant> {
    const connector = connectors[source];
    if (!connector) return { state: "unavailable" };
    try {
      const access = await connector.inspect(identity);
      if (access.state !== "granted") {
        if (["disconnected", "pending_consent", "restricted"].includes(access.state))
          return { state: access.state };
        return { state: "unavailable" };
      }
      const options = access.options.map(({ id, label }) => ({ id, label }));
      if (!options.length) return { state: "restricted" };
      if (
        options.some((o) => !nonempty(o.label) || !nonempty(o.id)) ||
        new Set(options.map((o) => o.id)).size !== options.length
      )
        return { state: "unavailable" };
      return { state: "granted", options };
    } catch {
      return { state: "unavailable" };
    }
  }

  async function row(source: SourceName): Promise<SourceRow> {
    const [stored, access] = await Promise.all([selection(db, tenant, source), grant(source)]);
    const options = access.state === "granted" ? [...access.options] : [];
    const ids = new Set(options.map((o) => o.id));
    const active = stored.resources.length > 0;
    const selected = stored.resources.filter((id) => ids.has(id));
    const base = { source, revision: stored.revision, active, options, selected };
    if (access.state !== "granted") {
      const canConnect = access.state !== "unavailable" && !!connectors[source]?.begin;
      const status = active && access.state === "disconnected" ? "restricted" : access.state;
      return { ...base, action: canConnect ? "connect" : null, status };
    }
    const narrowed = selected.length !== stored.resources.length;
    const info =
      source === "sharepoint" && active && !narrowed ? await progress(db, tenant, selected) : undefined;
    let status: SourceRow["status"] = "ready";
    if (!active) status = "disconnected";
    else if (narrowed) status = "restricted";
    else if (info?.scanFailed || info?.issues) status = "attention";
    else if (info && (!info.scanned || info.pending)) status = "syncing";
    return { ...base, action: "configure", status, progress: info };
  }

  async function list(notifyFailed = false): Promise<SourceResult> {
    await guard();
    const rows = await Promise.all(sourceNames.map(row));
    await guard();
    return { kind: "list", rows, notifyFailed };
  }

  async function review(source: SourceName, token: string) {
    if (!nonempty(token)) throw new Error(invalid);
    const { rows } = await db.query<Review>(
      `SELECT revision,resources,removed,files,assignments FROM brain_source_reviews
      WHERE tenant=$1 AND actor=$2 AND source=$3 AND token::text=$4 AND expires_at>now()`,
      [tenant, actor, source, token],
    );
    if (!rows[0]) throw new Error(changed);
    return rows[0];
  }

  async function run(command: SourceCommand): Promise<SourceResult> {
    const input = structuredClone(command);
    if (input?.action === "list") return list();
    await guard();
    if (!input) throw new Error(invalid);
    const { source, action } = input;
    valid(source);
    if (action === "connect") {
      const connector = connectors[source];
      if (!connector?.begin || (await grant(source)).state === "unavailable")
        throw new Error("Connection unavailable");
      const path = await connector.begin(identity);
      // Redirect only to the host's own consent route.
      if (typeof path !== "string" || !/^\/[a-zA-Z0-9_-]/u.test(path) || /[\\\s]/u.test(path))
        throw new Error(invalid);
      await guard();
      return { kind: "authorize", path };
    }
    if (action !== "save" && action !== "disconnect" && action !== "confirm") throw new Error(invalid);
    const previous = input.action === "confirm" ? await review(source, input.token) : null;
    const expected = input.action === "confirm" ? previous!.revision : input.revision;
    const chosen = input.action === "save" ? input.resources : (previous?.resources ?? []);
    if (
      !Array.isArray(chosen) ||
      (action === "save" && !chosen.length) ||
      new Set(chosen).size !== chosen.length ||
      !chosen.every(nonempty)
    )
      throw new Error(invalid);
    const resources = [...chosen].sort();
    if (resources.length) {
      const access = await grant(source);
      if (access.state !== "granted" || !resources.every((id) => access.options.some((o) => o.id === id)))
        throw new Error("Selection exceeds the current grant");
    }
    await guard();

    const result = await db.transaction(async (tx) => {
      await sourceLock(tx, tenant);
      const current = await selection(tx, tenant, source);
      if (current.revision !== expected) throw new Error(changed);
      const removed = current.resources.filter((id) => !resources.includes(id)).sort();
      const added = resources.filter((id) => !current.resources.includes(id));
      if (!removed.length && !added.length && current.revision !== "initial") return null;
      if (!current.resources.length && !resources.length) throw new Error(invalid);
      if (removed.length) {
        // Keep a delta commit or cursor reset from changing the affected
        // libraries between the impact check and the confirmed deletion.
        if (source === "sharepoint")
          await tx.query(
            "SELECT drive FROM brain_sources WHERE tenant=$1 AND drive=ANY($2::text[]) FOR UPDATE",
            [tenant, removed],
          );
        const affected = await impact(tx, tenant, source, removed);
        if (input.action !== "confirm") {
          const { rows } = await tx.query<{ token: string }>(
            `
            INSERT INTO brain_source_reviews(tenant,actor,source,revision,resources,removed,files,assignments)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (tenant,actor,source) DO UPDATE SET revision=excluded.revision,token=excluded.token,
              resources=excluded.resources,removed=excluded.removed,files=excluded.files,
              assignments=excluded.assignments,expires_at=excluded.expires_at RETURNING token`,
            [tenant, actor, source, expected, resources, removed, affected.files, affected.assignments],
          );
          return {
            kind: "review" as const,
            source,
            token: rows[0]!.token,
            removed: removed.length,
            disconnect: !resources.length,
            ...affected,
          };
        }
        if (
          !previous ||
          affected.assignments !== previous.assignments ||
          affected.files !== previous.files ||
          JSON.stringify(removed) !== JSON.stringify(previous.removed)
        )
          throw new Error(changed);
        const consumed = await tx.query(
          `DELETE FROM brain_source_reviews WHERE tenant=$1 AND actor=$2
          AND source=$3 AND token::text=$4 AND expires_at>clock_timestamp() RETURNING token`,
          [tenant, actor, source, input.token],
        );
        if (!consumed.rows.length) throw new Error(changed);
        await withdrawPreviews(tx, tenant, source, removed);
      } else if (previous) throw new Error(changed);

      if (source === "sharepoint") {
        if (removed.length) {
          await tx.query(
            `UPDATE assignment_revisions SET evidence='{}',evidence_origins='{}',attempt=NULL,lease_until=NULL,
            evidence_drives='{}',evidence_preferred='{}',source_withdrawn=true WHERE tenant=$1
            AND (drive=ANY($2::text[]) OR evidence_drives && $2::text[]) AND NOT source_withdrawn`,
            [tenant, removed],
          );
          // Remove affected contributions without cancelling unrelated group work.
          await tx.query(
            `WITH withdrawn AS (
               DELETE FROM assignment_findings WHERE tenant=$1 AND drives && $2::text[]
               RETURNING assignment,shared_at
             ) UPDATE assignment_groups SET version=version+1,updated_at=clock_timestamp()
               WHERE tenant=$1 AND assignment IN (SELECT assignment FROM withdrawn WHERE shared_at IS NOT NULL)`,
            [tenant, removed],
          );
          await tx.query("DELETE FROM brain_sources WHERE tenant=$1 AND drive=ANY($2::text[])", [
            tenant,
            removed,
          ]);
        }
        if (added.length)
          await tx.query(
            `INSERT INTO brain_sources(tenant,drive,space)
          SELECT $1,drive,$3 FROM unnest($2::text[]) AS drive`,
            [tenant, added, embeddingSpace(models)],
          );
      }
      const { rows } = await tx.query<{ revision: string }>(
        `INSERT INTO brain_source_changes(tenant,source,actor,resources)
        VALUES ($1,$2,$3,$4) RETURNING revision`,
        [tenant, source, actor, resources],
      );
      await tx.query("DELETE FROM brain_source_reviews WHERE tenant=$1 AND source=$2", [tenant, source]);
      return { kind: "saved" as const, revision: rows[0]!.revision };
    });
    if (result?.kind === "review") {
      await guard();
      return result;
    }
    let notifyFailed = false;
    if (result) {
      try {
        await reconcile({ tenant, source, revision: result.revision });
      } catch {
        notifyFailed = true;
      }
    }
    return list(notifyFailed);
  }
  return { run };
}
