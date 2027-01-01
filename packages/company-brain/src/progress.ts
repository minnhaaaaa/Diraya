import type { SQL } from "./db.ts";
import type { SharedRef } from "./collaboration.ts";

type Report = "working" | "blocked" | "done";
export type WorkChange =
  | { kind: "add"; text: string; dependsOn?: string; finding?: string }
  | { kind: "update"; item: string; state: Report; text?: string }
  | { kind: "correct" | "dispute" | "decide"; item: string; text: string }
  | { kind: "redirect"; text: string };

type Work = {
  id: string;
  title: string;
  dependsOn: string | null;
  finding: string | null;
  state: "open" | "disputed" | Report;
  note: string | null;
  decision: string | null;
};
type Item = Work & { waiting: boolean };
export type Activity = {
  actor: string;
  at: Date;
  item: string | null;
  action:
    | Exclude<WorkChange["kind"], "update">
    | Report
    | "pause"
    | "resume"
    | "handoff"
    | "takeover"
    | "cancel";
};

export function isWorkChange(edit: { kind: string }): edit is WorkChange {
  return ["add", "update", "correct", "dispute", "decide", "redirect"].includes(edit.kind);
}

// The same typed edit may arrive from a card or from a group conversation.
// Keep only the fields used by this operation when signing a retry.
export function workChange(edit: WorkChange): WorkChange {
  function check(value: unknown): asserts value is string {
    if (typeof value !== "string" || !value.trim() || value.includes("\0") || value.length > 2000)
      throw new Error("Invalid work update");
  }
  const { kind, text } = edit;
  if (kind !== "update" || edit.state === "blocked" || text !== undefined) check(text);
  if (kind === "redirect") return { kind, text: edit.text };
  if (kind === "add") {
    const { dependsOn, finding } = edit;
    if (dependsOn !== undefined) check(dependsOn);
    if (finding !== undefined) check(finding);
    return { kind, text: edit.text, dependsOn, finding };
  }
  const { item } = edit;
  check(item);
  if (kind !== "update") return { kind, item, text: edit.text };
  if (!["working", "blocked", "done"].includes(edit.state)) throw new Error("Invalid work update");
  return { kind, item, state: edit.state, text };
}

export async function visibleWork(
  db: SQL,
  tenant: string,
  id: string,
  findings: Set<string>,
  allowed: (text: string) => Promise<boolean>,
) {
  const { rows } = await db.query<Work>(
    `SELECT id,title,depends_on AS "dependsOn",finding,state,note,decision FROM assignment_work
     WHERE tenant=$1 AND assignment=$2 ORDER BY created_version`,
    [tenant, id],
  );
  // The prerequisite is immutable and always older. An omitted prerequisite
  // hides its entire branch, including counts and activity labels.
  const visible = new Map<string, Item>();
  for (const row of rows) {
    const parent = row.dependsOn && visible.get(row.dependsOn);
    if ((row.dependsOn && !parent) || (row.finding && !findings.has(row.finding))) continue;
    if (
      !(await allowed(row.title)) ||
      (row.note && !(await allowed(row.note))) ||
      (row.decision && !(await allowed(row.decision)))
    )
      continue;
    visible.set(row.id, { ...row, waiting: !!parent && (parent.waiting || parent.state !== "done") });
  }
  return visible;
}

export async function progress(db: SQL, tenant: string, id: string, visible: Map<string, Item>) {
  const work = [...visible.values()];
  const counts = { total: work.length, done: 0, blocked: 0, working: 0, open: 0 };
  for (const w of work) {
    if (w.waiting || w.state === "blocked" || w.state === "disputed") counts.blocked++;
    else counts[w.state]++;
  }
  const { rows: activity } = await db.query<Activity>(
    `SELECT actor,created_at AS at,work_id AS item,summary_action AS action FROM assignment_group_events
     WHERE tenant=$1 AND assignment=$2 AND summary_action IS NOT NULL
       AND (work_id IS NULL OR work_id=ANY($3::uuid[])) ORDER BY version DESC LIMIT 5`,
    [tenant, id, [...visible.keys()]],
  );
  return { work, progress: counts, activity };
}

export function canChange(edit: WorkChange, items: Map<string, Item>, findings: Set<string>) {
  if (edit.kind === "add")
    return (!edit.dependsOn || items.has(edit.dependsOn)) && (!edit.finding || findings.has(edit.finding));
  if (edit.kind === "redirect") return true;
  const item = items.get(edit.item);
  if (!item) return false;
  if (item.state === "disputed") return edit.kind === "decide";
  if (edit.kind === "correct") return item.title !== edit.text;
  if (edit.kind === "update")
    return !item.waiting && (item.state !== edit.state || item.note !== (edit.text ?? null));
  return true;
}

// The caller has already locked the assignment and advanced the group version.
export async function saveWork(tx: SQL, tenant: string, ref: SharedRef, edit: WorkChange) {
  if (edit.kind === "add") {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO assignment_work(tenant,assignment,created_version,title,depends_on,finding)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenant, ref.id, ref.version, edit.text, edit.dependsOn ?? null, edit.finding ?? null],
    );
    return rows[0]!.id;
  }
  // A new objective affects all work. A correction affects only its branch.
  // A dispute always needs a decision, even if a prerequisite changes.
  if (edit.kind === "redirect") {
    await tx.query(
      `UPDATE assignment_work SET state='open',note=NULL,decision=NULL
      WHERE tenant=$1 AND assignment=$2 AND state<>'disputed'`,
      [tenant, ref.id],
    );
    return null;
  }
  const key = [tenant, ref.id, edit.item];
  if (edit.kind !== "update" || edit.state !== "done") {
    await tx.query(
      `WITH RECURSIVE affected(id) AS (
         SELECT id FROM assignment_work WHERE tenant=$1 AND assignment=$2 AND depends_on=$3
         UNION ALL
         SELECT w.id FROM assignment_work w JOIN affected a ON w.depends_on=a.id
         WHERE w.tenant=$1 AND w.assignment=$2
       ) UPDATE assignment_work SET state='open',note=NULL,decision=NULL
         WHERE tenant=$1 AND assignment=$2 AND id IN (SELECT id FROM affected) AND state<>'disputed'`,
      key,
    );
  }
  const state = edit.kind === "update" ? edit.state : edit.kind === "dispute" ? "disputed" : "open";
  const { rows } = await tx.query(
    `UPDATE assignment_work SET state=$4,note=$5,title=coalesce($6,title),
       decision=CASE WHEN $7 THEN decision ELSE $8 END
     WHERE tenant=$1 AND assignment=$2 AND id=$3 RETURNING id`,
    [
      ...key,
      state,
      edit.kind === "update" || edit.kind === "dispute" ? (edit.text ?? null) : null,
      edit.kind === "correct" ? edit.text : null,
      edit.kind === "update",
      edit.kind === "decide" ? edit.text : null,
    ],
  );
  if (!rows.length) throw new Error("Collaboration unavailable");
  return edit.item;
}
