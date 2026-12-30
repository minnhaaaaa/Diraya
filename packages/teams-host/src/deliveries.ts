import type { Database } from "@diraya/company-brain";
import type { Address } from "./activity.ts";
import { NotSent, type Send } from "./connector.ts";
import type { Reply } from "./replies.ts";

export const answerTargetMs = 5000;
type Kind = "answer" | "progress" | "other";

// Teams currently uses epoch milliseconds for these IDs. Other connectors
// may supply opaque IDs. Never count an unknown duration as a fast answer.
export function replyTiming(incoming: string, receipt: string, group: boolean, kind: Kind) {
  const base = { event: "reply_timing", chat: group ? "group" : "private", kind };
  const elapsedMs = Number(receipt) - Number(incoming);
  if (![incoming, receipt].every(id => /^\d{13}$/.test(id)) || !(elapsedMs >= 0))
    return { ...base, timing: "unknown" };
  return { ...base, elapsedMs, timing: elapsedMs <= answerTargetMs ? "within_target" : "late" };
}

// Posts at most one reply and one notice for each Teams activity.
export function deliveries(db: Database, tenant: string, send: Send,
  observe?: (entry: ReturnType<typeof replyTiming>) => void) {
  // Resolves to the Teams message ID, or null when nobody can say whether it was shown.
  return async function deliver(to: Address, kind: "reply" | "notice", reply: Reply, outcome: Kind = "other"): Promise<string | null> {
    const key = [tenant, to.actor, to.conversation, to.id, kind];
    const own = "tenant=$1 AND actor=$2 AND conversation=$3 AND activity=$4 AND kind=$5";
    await db.query("DELETE FROM teams_deliveries WHERE created_at<clock_timestamp()-interval '30 days'", []);
    const claim = await db.query(
      `INSERT INTO teams_deliveries (tenant,actor,conversation,activity,kind) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (tenant,actor,conversation,activity,kind) DO UPDATE SET state='sending'
          WHERE teams_deliveries.state='failed' RETURNING 1`,
      key,
    );
    if (!claim.rows.length) {
      const { rows } = await db.query<{ message_id: string | null }>(
        `SELECT message_id FROM teams_deliveries WHERE ${own}`,
        key,
      );
      return rows[0]?.message_id ?? null;
    }
    let id: string;
    try {
      id = await send(to, reply);
    } catch (error) {
      if (error instanceof NotSent)
        await db.query(`UPDATE teams_deliveries SET state='failed' WHERE ${own} AND state='sending'`, key);
      throw error;
    }
    await db.query(
      `UPDATE teams_deliveries SET state='delivered',message_id=$6 WHERE ${own} AND state='sending'`,
      [...key, id],
    );
    // Only a new, confirmed reply counts. Keep sign-in, consent prompts and
    // delivery retries out of the answer measurements.
    if (kind === "reply" && observe) {
      try { observe(replyTiming(to.id, id, !!to.group, outcome)); } catch { /* A receipt is final. */ }
    }
    return id;
  };
}
