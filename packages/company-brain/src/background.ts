import type { AssignmentMemory } from "./assignments.ts";
import type { CollaborationOptions, Reader, collaboration } from "./collaboration.ts";
import type { Candidate, Database } from "./db.ts";
import { limits, verifiedPages, type Orchestrate, type RunReport } from "./orchestration.ts";
import type { OrchestrationPolicy } from "./planning.ts";
import type { sourceReader } from "./reading.ts";
import { isMessage, isMessageKey } from "./messages.ts";
import { runIdentity, stopped, verifiedRun, type Turn } from "./runs.ts";
import type { Scope } from "./types.ts";

type Origin = Readonly<
  { actor: string; conversation: string } & (
    | { kind: "personal"; item?: never }
    | { kind: "group"; item?: string }
  )
>;
export type BackgroundTarget = Readonly<Scope & Origin & { assignment: string }>;
export type BackgroundEvent = Readonly<{ status: "refreshed" | "pending" | "stopped"; watch: string }>;
export type BackgroundOptions = {
  authorize: (target: BackgroundTarget, action: "watch" | "resume" | "stop") => Promise<boolean>;
  resolve: (target: BackgroundTarget) => Promise<AssignmentMemory | CollaborationOptions | null>;
};
type Services = {
  db: Database;
  scope: Scope;
  drives: string[];
  sources: string;
  orchestration?: OrchestrationPolicy;
  collaborate: (options: CollaborationOptions) => ReturnType<typeof collaboration>;
  execute: Orchestrate;
  reopen: Reader["reopen"];
  open: ReturnType<typeof sourceReader>;
};
type Watch = {
  id: string;
  assignment: string;
  actor: string;
  conversation: string;
  subject: string;
  revision: string;
  group_version: string;
  continuity: string;
  files: string[];
  attempt: string;
};
type Report = Pick<RunReport, "reference" | "planRevision">;
class ReplacedEvidence extends Error {}

function requireWatch(value: unknown): asserts value {
  if (!value) throw new Error(stopped);
}

// Assignment revisions and cited PDF revisions are the durable events. A
// worker can miss any number of polls and still see the latest committed state.
const take = `
UPDATE assignment_watches SET attempt=gen_random_uuid(),available_at=clock_timestamp()+interval '6 minutes'
WHERE id=(
 SELECT w.id FROM assignment_watches w
 JOIN assignments a ON a.tenant=w.tenant AND a.id=w.assignment
 LEFT JOIN assignment_groups g ON g.tenant=w.tenant AND g.assignment=w.assignment AND w.group_version>0
 WHERE w.tenant=$1 AND w.drive=$2 AND w.available_at<=clock_timestamp()
 AND (a.revision<>w.revision OR a.expires_at<=clock_timestamp()
   OR (w.group_version>0 AND g.version IS DISTINCT FROM w.group_version)
   OR EXISTS (SELECT 1 FROM unnest(w.generations) gen WHERE NOT EXISTS (
     SELECT 1 FROM brain_sources s WHERE s.tenant=w.tenant AND s.generation=gen))
   OR EXISTS (SELECT 1 FROM unnest(w.evidence) rev WHERE NOT EXISTS (
     SELECT 1 FROM brain_files f WHERE f.revision=rev)))
 AND NOT EXISTS (SELECT 1 FROM brain_files f WHERE f.file_id=ANY(w.files)
   AND f.status='pending' AND (f.attempts<3 OR f.retry_at>clock_timestamp()))
 AND NOT EXISTS (SELECT 1 FROM assignment_runs r WHERE r.tenant=w.tenant AND r.assignment=w.assignment
   AND (r.group_version>0)=(w.group_version>0) AND r.subject=w.subject AND r.lease_until>clock_timestamp())
 AND NOT EXISTS (
   SELECT 1 FROM assignment_work item
   LEFT JOIN assignment_work parent ON parent.tenant=item.tenant AND parent.assignment=item.assignment
     AND parent.id=item.depends_on
   WHERE g.status='active' AND item.tenant=w.tenant AND item.assignment=w.assignment
     AND item.id::text=w.subject AND a.revision=w.revision
     AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
     AND (item.state IN ('blocked','disputed') OR parent.state<>'done'))
 ORDER BY w.available_at,w.id LIMIT 1 FOR UPDATE OF w SKIP LOCKED)
RETURNING id,assignment,actor,conversation,subject,revision::text,group_version::text,
          continuity,files,attempt`;

export function backgroundService(
  { db, scope, drives, sources, orchestration, collaborate, execute, reopen, open }: Services,
  { authorize, resolve }: BackgroundOptions,
) {
  const { tenant, drive } = scope;
  const targetOf = (w: Watch): BackgroundTarget =>
    Object.freeze({
      tenant,
      drive,
      assignment: w.assignment,
      actor: w.actor,
      conversation: w.conversation,
      ...(w.group_version === "0"
        ? { kind: "personal" as const }
        : { kind: "group" as const, item: w.subject || undefined }),
    });
  async function grant(target: BackgroundTarget, action: Parameters<typeof authorize>[1]) {
    requireWatch((await authorize(target, action)) === true);
  }
  async function load(target: BackgroundTarget): Promise<Turn> {
    const context = await resolve(target);
    requireWatch(context);
    const { assignment, actor, conversation } = target;
    const chat = "identity" in context ? context.identity : context.chat;
    requireWatch(chat.tenant === tenant && chat.actor === actor && chat.conversation === conversation);
    if (target.kind === "personal") {
      requireWatch("identity" in context && target.item === undefined);
      return context.orchestration(scope, await context.resume(assignment));
    }
    requireWatch(target.kind === "group" && "chat" in context && context.chat.kind === "group");
    return collaborate(context).orchestrationTurn(assignment, target.item);
  }

  async function checkpoint(turn: Turn, report: Report, watch?: Watch) {
    const { reference, planRevision } = report;
    const { assignment, assignmentRevision } = turn.request;
    requireWatch(
      orchestration &&
        reference.id === assignment &&
        reference.revision === assignmentRevision &&
        reference.version === (turn.groupVersion === "0" ? undefined : turn.groupVersion) &&
        Number.isSafeInteger(planRevision) &&
        planRevision > 0,
    );
    const approved = limits(await orchestration(Object.freeze({ ...scope }), turn.request));
    const identity = runIdentity(scope, turn, approved, sources);
    requireWatch(identity.continuity && (!watch || watch.continuity === identity.continuity));
    const steps = await verifiedRun(db, identity, planRevision);
    requireWatch(steps);
    const revisions = new Set<string>();
    for (const step of steps) {
      requireWatch(!isMessage(step.tool) && !step.proof?.evidence.some(isMessageKey));
      if (!watch) {
        requireWatch(await turn.allowed(step.question));
        await verifiedPages({ reopen }, turn, step, turn.check);
      }
      const { evidence, origins, preferred } = step.proof!;
      for (const key of [...evidence, ...Object.values(origins), ...preferred])
        revisions.add(key.split(":")[0]!);
    }
    await turn.checkAudience();
    const { rows } = await db.query<{ file_id: string; revision: string }>(
      `SELECT file_id,revision FROM brain_files JOIN brain_sources USING(generation)
      WHERE tenant=$1 AND drive=ANY($2::text[]) AND revision=ANY($3::uuid[]) ORDER BY file_id`,
      [tenant, drives, [...revisions]],
    );
    if (watch && rows.length !== revisions.size) throw new ReplacedEvidence();
    requireWatch(rows.length === revisions.size && rows.length > 0);
    return { identity, files: rows.map((row) => row.file_id), evidence: rows.map((row) => row.revision) };
  }

  async function watch(origin: Origin, report: Report) {
    const { actor, conversation, kind, item } = origin;
    const target: BackgroundTarget = Object.freeze({
      ...scope,
      actor,
      conversation,
      assignment: report.reference.id,
      ...(kind === "personal" ? { kind } : { kind: "group", item }),
    });
    requireWatch(kind === target.kind && (kind === "group" || item === undefined));
    await grant(target, "watch");
    const turn = await load(target);
    const { identity, files, evidence } = await checkpoint(turn, report);
    await grant(target, "watch");
    const {
      rows: [saved],
    } = await db.query<{ id: string }>(
      `
     INSERT INTO assignment_watches AS w
       (tenant,assignment,revision,group_version,subject,policy_revision,actor,drive,conversation,
        continuity,files,evidence,generations)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,array_agg(generation ORDER BY drive)
     FROM brain_sources WHERE tenant=$1 AND drive=ANY($13::text[])
     HAVING count(*)=cardinality($13::text[])
       AND EXISTS (SELECT 1 FROM assignments a WHERE a.tenant=$1 AND a.id=$2 AND a.revision=$3
         AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
         AND ($4::bigint=0 OR EXISTS (SELECT 1 FROM assignment_groups g
           WHERE g.tenant=$1 AND g.assignment=$2 AND g.revision=$3 AND g.version=$4 AND g.status='active')))
       AND (SELECT count(*) FROM brain_files WHERE revision=ANY($12::uuid[]))=cardinality($12::uuid[])
     ON CONFLICT (tenant,assignment,(group_version>0),subject)
     DO UPDATE SET id=w.id WHERE w.continuity=excluded.continuity AND w.conversation=excluded.conversation
       AND w.revision=excluded.revision AND w.group_version=excluded.group_version
       AND w.generations=excluded.generations AND w.evidence=excluded.evidence
     RETURNING id`,
      [...identity.key, drive, conversation, identity.continuity, files, evidence, drives],
    );
    requireWatch(saved);
    return saved.id;
  }

  async function stop(id: string) {
    const params = [tenant, drive, id];
    const {
      rows: [row],
    } = await db.query<Watch>(
      `SELECT assignment,actor,conversation,subject,group_version::text FROM assignment_watches
      WHERE tenant=$1 AND drive=$2 AND id=$3`,
      params,
    );
    if (!row) return;
    await grant(targetOf(row), "stop");
    await db.query("DELETE FROM assignment_watches WHERE tenant=$1 AND drive=$2 AND id=$3", params);
  }

  async function next(): Promise<BackgroundEvent | { status: "idle" }> {
    const {
      rows: [row],
    } = await db.query<Watch>(take, [tenant, drive]);
    if (!row) return { status: "idle" };
    const job = row;
    const target = targetOf(job);
    const key = [tenant, drive, job.id, job.attempt];
    const owned = "tenant=$1 AND drive=$2 AND id=$3 AND attempt=$4 AND available_at>clock_timestamp()";
    async function check() {
      await grant(target, "resume");
      const live = await db.query(
        `SELECT 1 FROM assignment_watches WHERE ${owned}
       AND generations=ARRAY(SELECT generation FROM brain_sources WHERE tenant=$1
         AND drive=ANY($5::text[]) ORDER BY drive)`,
        [...key, drives],
      );
      requireWatch(live.rows.length);
    }
    let current: Turn | undefined;
    async function reload() {
      await check();
      const turn = await load(target);
      const verify = async () => {
        await check();
        await turn.check();
      };
      // Check every former input, including the originals behind cross-source
      // citations. Never use a background indexing grant to act as a reader.
      const beforeModel = async () => {
        const view = await open(turn.request, turn.brief.objective, verify);
        requireWatch(view);
        const { rows } = await db.query<Candidate>(
          `SELECT generation,revision,item,etag,0 AS ordinal FROM brain_files
          WHERE generation=ANY($1::uuid[]) AND file_id=ANY($2::uuid[]) AND status IN ('indexed','partial')`,
          [view.generations, job.files],
        );
        requireWatch(rows.length === job.files.length && (await view.visible(rows)).size === rows.length);
        const renewed = await db.query(
          `UPDATE assignment_watches SET available_at=clock_timestamp()+interval '6 minutes'
         WHERE ${owned} RETURNING id`,
          key,
        );
        requireWatch(renewed.rows.length);
      };
      current = {
        ...turn,
        background: {
          revision: job.revision,
          group_version: job.group_version,
          continuity: job.continuity,
          beforeModel,
        },
        check: verify,
        checkAudience: async () => {
          await check();
          await turn.checkAudience();
        },
      };
      return current;
    }
    try {
      const report = await execute(await reload(), reload);
      requireWatch(report.status === "verified");
      requireWatch(current);
      const { files, evidence } = await checkpoint(current, report, job);
      await check();
      const result = await db.query(
        `UPDATE assignment_watches w SET revision=$5,group_version=$6,files=$7,
       evidence=$8,attempt=NULL,available_at=clock_timestamp() WHERE ${owned}
       AND EXISTS (SELECT 1 FROM assignments a WHERE a.tenant=w.tenant AND a.id=w.assignment
         AND a.revision=$5 AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())
         AND ($6::bigint=0 OR EXISTS (SELECT 1 FROM assignment_groups g
           WHERE g.tenant=a.tenant AND g.assignment=a.id AND g.revision=$5 AND g.version=$6 AND g.status='active')))
       RETURNING id`,
        [...key, report.reference.revision, report.reference.version ?? "0", files, evidence],
      );
      requireWatch(result.rows.length);
      return { status: "refreshed", watch: job.id };
    } catch (error) {
      // An edit can land after the runner's last check but before the watch
      // advances. Keep that newer event pending without retrying this version.
      if (current) {
        const newer = await db.query(
          `UPDATE assignment_watches w SET attempt=NULL,available_at=clock_timestamp()
          WHERE ${owned} AND ($7 OR EXISTS (SELECT 1 FROM assignments a
            LEFT JOIN assignment_groups g ON g.tenant=a.tenant AND g.assignment=a.id
            WHERE a.tenant=w.tenant AND a.id=w.assignment
              AND (($6::bigint=0 AND a.revision>$5)
                OR ($6::bigint>0 AND a.revision=$5 AND g.version>$6 AND g.status='active'))))
          RETURNING id`,
          [
            ...key,
            current.request.assignmentRevision,
            current.groupVersion,
            error instanceof ReplacedEvidence,
          ],
        );
        if (newer.rows.length) return { status: "pending", watch: job.id };
      }
      // Fail closed. A fresh foreground run and opt-in are required after an
      // authority change, an ambiguous failure or exhausted plan allowance.
      await db.query(`DELETE FROM assignment_watches WHERE ${owned}`, key);
      return { status: "stopped", watch: job.id };
    }
  }
  return { watch, stop, next };
}
