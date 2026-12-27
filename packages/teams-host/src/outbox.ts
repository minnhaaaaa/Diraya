import type { Database } from "@diraya/company-brain";
import type { Message } from "./activity.ts";

export const maxAttempts = 3;
// Longer than the Company Brain's five-minute claim on a question, so a crashed
// attempt has always let go before the next one starts.
const lease = "6 minutes";
const backoff = ["1 minute", "5 minutes"];

export type Job = Readonly<{ assignment: string; attempt: number; to: Omit<Message, "text"> }>;
type Row = {
  assignment: string;
  activity: string;
  attempts: number;
  overdue: boolean;
  service_url: string;
  sender: string;
  bot: string;
  actor: string;
  conversation: string;
};

export function outbox(db: Database, tenant: string) {
  // Every change names the attempt it belongs to, so a superseded worker changes nothing.
  async function move({ assignment, attempt, to }: Job, from: string, set: string, values: unknown[] = []) {
    const { rows } = await db.query(
      `UPDATE teams_replies SET ${set}
        WHERE tenant=$1 AND assignment=$2 AND activity=$3 AND attempts=$4 AND state='${from}' RETURNING 1`,
      [tenant, assignment, to.id, attempt, ...values],
    );
    return rows.length === 1;
  }
  return {
    // Null means that this message was already accepted.
    async accept(message: Message, assignment: string): Promise<Job | null> {
      const { rows } = await db.query(
        `INSERT INTO teams_replies (tenant,assignment,activity,service_url,sender,bot,retry_at)
          VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '${lease}')
          ON CONFLICT DO NOTHING RETURNING 1`,
        [tenant, assignment, message.id, message.serviceUrl, message.from.id, message.bot.id],
      );
      return rows.length ? { assignment, attempt: 1, to: message } : null;
    },
    // Claim one question whose last attempt failed or stopped without finishing.
    async next(): Promise<{ job: Job; exhausted: boolean } | null> {
      const { rows } = await db.query<Row>(
        // Materialised so that the planner picks and locks exactly one row.
        `WITH due AS MATERIALIZED (
            SELECT tenant,assignment,activity FROM teams_replies
            WHERE tenant=$1 AND state='pending' AND retry_at<=clock_timestamp()
            ORDER BY retry_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          UPDATE teams_replies t SET attempts=t.attempts+1, retry_at=clock_timestamp()+interval '${lease}'
          FROM due, assignments a
          WHERE t.tenant=due.tenant AND t.assignment=due.assignment AND t.activity=due.activity
            AND a.tenant=t.tenant AND a.id=t.assignment
          RETURNING t.assignment,t.activity,t.attempts,t.service_url,t.sender,t.bot,
            t.accepted_at < clock_timestamp()-interval '1 day' AS overdue,
            a.owner_id AS actor,a.conversation`,
        [tenant],
      );
      const row = rows[0];
      if (!row) return null;
      const to = {
        id: row.activity,
        serviceUrl: row.service_url,
        tenant,
        actor: row.actor,
        conversation: row.conversation,
        from: { id: row.sender },
        bot: { id: row.bot },
      };
      return {
        job: { assignment: row.assignment, attempt: row.attempts, to },
        exhausted: row.overdue || row.attempts > maxAttempts,
      };
    },
    // A worker stopped between handing over a reply and recording the outcome.
    async closeInterruptedSends() {
      const { rows } = await db.query(
        `UPDATE teams_replies SET state='unconfirmed'
          WHERE tenant=$1 AND state='sending' AND retry_at<=clock_timestamp() RETURNING 1`,
        [tenant],
      );
      return rows.length;
    },
    postpone: (job: Job, from: "pending" | "sending" = "pending") =>
      move(job, from, `state='pending', retry_at=clock_timestamp()+$5::interval`, [
        backoff[job.attempt - 1] ?? backoff.at(-1),
      ]),
    sending: (job: Job) =>
      move(job, "pending", `state='sending', retry_at=clock_timestamp()+interval '${lease}'`),
    delivered: (job: Job, reply: string) =>
      move(job, "sending", "state='delivered', reply=$5, delivered_at=clock_timestamp()", [reply]),
    unconfirmed: (job: Job) => move(job, "sending", "state='unconfirmed'"),
    withhold: (job: Job) => move(job, "pending", "state='withheld'"),
    fail: (job: Job, from: "pending" | "sending" = "pending") => move(job, from, "state='failed'"),
  };
}
