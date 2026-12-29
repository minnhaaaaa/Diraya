import type { Database, PrivateEvent } from "@diraya/company-brain";
import type { Activity, Address } from "./activity.ts";
import type { Locale } from "./replies.ts";

type Waiting = Extract<Activity, { kind: "event" }>;
type Row = {
  activity: string;
  service_url: string;
  sender: string;
  bot: string;
  locale: Locale;
  time_zone: string | null;
  event: PrivateEvent;
  group_chat: boolean;
};

// Questions held while Teams signs the employee in.
export function signIns(db: Database, tenant: string) {
  const own = "id=$1 AND tenant=$2 AND actor=$3 AND conversation=$4 AND group_chat=$5";
  const key = (id: string, to: Address) => [id, tenant, to.actor, to.conversation, !!to.group];
  return {
    // Null means that this activity already asked for a sign-in.
    async hold({ to, event, locale, timeZone }: Waiting): Promise<string | null> {
      await db.query("DELETE FROM teams_sign_ins WHERE expires_at<=clock_timestamp()", []);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO teams_sign_ins (tenant,actor,conversation,activity,service_url,sender,bot,locale,time_zone,event,group_chat)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text::jsonb,$11) ON CONFLICT DO NOTHING RETURNING id`,
        [
          tenant,
          to.actor,
          to.conversation,
          to.id,
          to.serviceUrl,
          to.from.id,
          to.bot.id,
          locale,
          timeZone ?? null,
          JSON.stringify(event),
          !!to.group,
        ],
      );
      return rows[0]?.id ?? null;
    },
    // Teams never showed the card, so a redelivered activity may ask again.
    async release(id: string) {
      await db.query("DELETE FROM teams_sign_ins WHERE id=$1 AND tenant=$2 AND state='waiting'", [id, tenant]);
    },
    // Every open Teams client can answer the same card. Only the first one counts.
    async claim(id: string, to: Address): Promise<"claimed" | "duplicate" | "unknown"> {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return "unknown";
      const { rows } = await db.query(
        `UPDATE teams_sign_ins SET state='exchanging'
          WHERE ${own} AND state='waiting' AND expires_at>clock_timestamp() RETURNING 1`,
        key(id, to),
      );
      if (rows.length) return "claimed";
      const seen = await db.query(
        `SELECT 1 FROM teams_sign_ins WHERE ${own} AND state IN ('exchanging','done')`,
        key(id, to),
      );
      return seen.rows.length ? "duplicate" : "unknown";
    },
    // Hands the question back once and erases the stored copy.
    async finish(id: string, to: Address): Promise<Waiting | null> {
      const { rows } = await db.query<Row>(
        `WITH held AS MATERIALIZED (SELECT * FROM teams_sign_ins WHERE ${own} AND state='exchanging' FOR UPDATE)
          UPDATE teams_sign_ins s SET state='done',event=NULL FROM held WHERE s.id=held.id
          RETURNING held.activity,held.service_url,held.sender,held.bot,held.locale,held.time_zone,held.event,held.group_chat`,
        key(id, to),
      );
      const row = rows[0];
      if (!row) return null;
      return {
        kind: "event",
        to: {
          id: row.activity,
          ...(row.group_chat ? { group: true } : {}),
          serviceUrl: row.service_url,
          tenant,
          actor: to.actor,
          conversation: to.conversation,
          from: { id: row.sender },
          bot: { id: row.bot },
        },
        event: row.event,
        locale: row.locale,
        ...(row.time_zone ? { timeZone: row.time_zone } : {}),
      };
    },
    // Without an id, closes every question still waiting in this chat.
    async fail(to: Address, id?: string): Promise<Locale | null> {
      const { rows } = await db.query<{ locale: Locale }>(
        `UPDATE teams_sign_ins SET state='failed',event=NULL
          WHERE tenant=$1 AND actor=$2 AND conversation=$3 AND group_chat=$5
            AND CASE WHEN $4::uuid IS NULL THEN state='waiting' ELSE id=$4 AND state='exchanging' END
          RETURNING locale`,
        [tenant, to.actor, to.conversation, id ?? null, !!to.group],
      );
      return rows[0]?.locale ?? null;
    },
  };
}
