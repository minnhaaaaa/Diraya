import type { Database } from "@diraya/company-brain";
import type { Address } from "./activity.ts";
import { NotSent, type Send } from "./connector.ts";
import type { Locale, Reply } from "./replies.ts";

export const answerTargetMs = 5000;
type Kind = "checking" | "answer" | "progress" | "other";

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
  const pending = new Map<string, NodeJS.Timeout>();
  const activity = (to: Address) => JSON.stringify([to.actor, to.conversation, to.id]);
  function cancel(to: Address) {
    const key = activity(to);
    clearTimeout(pending.get(key));
    pending.delete(key);
  }

  // Only the address and language are needed. Do not capture the question,
  // evidence, or credentials in the timer or the outgoing message.
  function whenSlow(to: Address, locale: Locale, received: number, allowed: () => Promise<boolean>) {
    const key = activity(to);
    if (pending.has(key)) return;
    const current = () => pending.get(key) === timer && Date.now() - received < answerTargetMs;
    const timer = setTimeout(async () => {
      try {
        if (!current() || !await allowed() || !current()) return;
        await deliver(to, "notice", {
          textFormat: "plain", text: locale === "ar"
            ? "أتحقق مما يمكنك الوصول إليه. سأرسل الإجابة هنا."
            : "I’m checking what you can access. I’ll post the answer here.",
        }, "checking", current);
      } catch { /* A best-effort update must never interrupt the actual answer. */ }
      finally { if (pending.get(key) === timer) pending.delete(key); }
    }, Math.max(0, 1800 - (Date.now() - received)));
    timer.unref();
    pending.set(key, timer);
  }

  // Resolves to the Teams message ID, or null when nobody can say whether it was shown.
  async function deliver(to: Address, kind: "reply" | "notice", reply: Reply, outcome: Kind = "other",
    checking?: () => boolean, authorizeReply?: () => Promise<boolean>): Promise<string | null> {
    if (!checking) cancel(to);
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
      if (checking) {
        // The claim above is already committed, even if the connector loses its
        // receipt. Hold the notice row only for dispatch. A concurrent final
        // reply either wins first (skip the notice) or waits for that dispatch.
        const receipt = await db.transaction(async tx => {
          await tx.query(`SELECT 1 FROM teams_deliveries WHERE ${own} FOR UPDATE`, key);
          const final = await tx.query(`SELECT 1 FROM teams_deliveries WHERE ${own}`,
            [tenant, to.actor, to.conversation, to.id, "reply"]);
          if (final.rows.length || !checking()) return null;
          return send(to, reply);
        });
        if (!receipt) {
          await db.query(`DELETE FROM teams_deliveries WHERE ${own} AND state='sending'`, key);
          return null;
        }
        id = receipt;
      } else {
        if (kind === "reply") await db.query(
          `SELECT 1 FROM teams_deliveries WHERE ${own} AND state='sending' FOR UPDATE`,
          [tenant, to.actor, to.conversation, to.id, "notice"]);
        // A slow notice may have held the row lock while access changed.
        if (authorizeReply && !await authorizeReply().catch(() => false))
          throw new NotSent("Access changed before delivery", false);
        id = await send(to, reply);
      }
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
    if ((kind === "reply" || checking) && observe) {
      try { observe(replyTiming(to.id, id, !!to.group, outcome)); } catch { /* A receipt is final. */ }
    }
    return id;
  }
  return Object.assign(deliver, { whenSlow, cancel });
}
