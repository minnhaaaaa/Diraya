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
export function signIns(db: Database, tenant: string, connection: string) {
  const own = "tenant=$1 AND actor=$2 AND conversation=$3 AND group_chat=$4 AND sender=$5 AND bot=$6 AND oauth_connection=$7";
  const key = (to: Address) => [tenant, to.actor, to.conversation, !!to.group, to.from.id, to.bot.id, connection];
  const live = "expires_at>clock_timestamp()";
  return {
    async hold({ to, event, locale, timeZone }: Waiting, exchangeId?: string) {
      await db.query("DELETE FROM teams_sign_ins WHERE tenant=$1 AND expires_at<=clock_timestamp()", [tenant]);
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO teams_sign_ins (tenant,actor,conversation,group_chat,sender,bot,oauth_connection,
          activity,service_url,locale,time_zone,event,exchange_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::text::jsonb,$13) ON CONFLICT DO NOTHING RETURNING id`,
        [...key(to), to.id, to.serviceUrl, locale, timeZone ?? null, JSON.stringify(event), exchangeId ?? null],
      );
      if (rows[0]) return { id: rows[0].id };
      const pending = await db.query(
        `SELECT 1 FROM teams_sign_ins WHERE ${own} AND activity=$8`, [...key(to), to.id],
      );
      return pending.rows.length ? "duplicate" : "busy";
    },
    // Teams may report a failed silent attempt before the user can press Sign in.
    // Retire just the exchange, once. The question remains available to verifyState.
    async interactive(to: Address) {
      const { rows } = await db.query<{ activity: string; locale: Locale }>(
        `UPDATE teams_sign_ins SET exchange_id=NULL
          WHERE ${own} AND ${live} AND state='waiting' AND exchange_id IS NOT NULL
          RETURNING activity,locale`, key(to),
      );
      return rows[0];
    },
    async release(id: string) {
      await db.query("DELETE FROM teams_sign_ins WHERE id=$1 AND tenant=$2 AND state='waiting'", [id, tenant]);
    },
    // Interactive callbacks have no exchange ID. The unique index permits one open prompt per sender.
    async claim(to: Address, exchangeId?: string) {
      const match = `${own} AND ${live} AND ($8::text IS NULL OR exchange_id=$8)`;
      const values = [...key(to), exchangeId ?? null];
      const { rows } = await db.query<{id: string}>(
        `UPDATE teams_sign_ins SET state='exchanging' WHERE ${match} AND state='waiting' RETURNING id`, values,
      );
      if (rows[0]) return { id: rows[0].id };
      if (!exchangeId) return "unknown";
      const seen = await db.query(`SELECT 1 FROM teams_sign_ins WHERE ${match} AND state='done'`, values);
      return seen.rows.length ? "duplicate" : "unknown";
    },
    async retry(to: Address, id: string) {
      await db.query(`UPDATE teams_sign_ins SET state='waiting' WHERE ${own} AND id=$8 AND state='exchanging'`,
        [...key(to), id]);
    },
    // Hands the question back once and erases the stored copy.
    async finish(id: string, to: Address): Promise<Waiting | null> {
      const { rows } = await db.query<Row>(
        `WITH held AS MATERIALIZED (SELECT * FROM teams_sign_ins WHERE ${own} AND id=$8 AND ${live} AND state='exchanging' FOR UPDATE)
          UPDATE teams_sign_ins s SET state='done',event=NULL FROM held WHERE s.id=held.id
          RETURNING held.activity,held.service_url,held.sender,held.bot,held.locale,held.time_zone,held.event,held.group_chat`,
        [...key(to), id],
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
    async fail(to: Address, id: string): Promise<Locale | null> {
      const { rows } = await db.query<{ locale: Locale }>(
        `UPDATE teams_sign_ins SET state='failed',event=NULL
          WHERE ${own} AND id=$8 AND state='exchanging' RETURNING locale`,
        [...key(to), id],
      );
      return rows[0]?.locale ?? null;
    },
  };
}
