import { createHash } from "node:crypto";
import type { SQL } from "./db.ts";
import type { AssessMail, Priority } from "./urgency.ts";
import { phone, type Voice, type Language } from "./voice.ts";
import { validateInterval } from "./worker.ts";
import { setTimeout as delay } from "node:timers/promises";

type Identity = Readonly<{ tenant: string; actor: string; mailbox: string; activation: string }>;
type Grant = Identity & {
  revision: string; token: string; language: Language; verifiedPhone: string;
  monitoring: boolean; calls: boolean; optedIn: boolean; priorities: readonly Priority[];
};
export type AlertHost = {
  // Fresh grant from the host, bound to the mailbox owner. A changed phone,
  // consent, provider, policy or preferences must change the revision.
  grant(owner: Identity): Promise<Grant | null>;
  screen(owner: Identity, preview: string): Promise<boolean>;
  privateTeams(owner: Identity, message: { operation: string; evidence: string; url: string }): Promise<void>;
  // Atomically reserve the organisation's spend and check schedule, age,
  // relevance and verified destination under the current policy.
  reserve(owner: Identity, revision: string, operation: string, received: string): Promise<boolean>;
};

const inbox = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta";
function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error("Inbox alert unavailable");
}
function continuation(value: unknown) {
  ensure(typeof value === "string" && value.length < 32768);
  const url = new URL(value);
  ensure(url.origin + url.pathname === inbox && !url.username && !url.password && !url.hash &&
    (url.searchParams.has("$skiptoken") || url.searchParams.has("$deltatoken")));
  return url.href;
}
export function outlookAlerts(db: SQL, identity: Identity, host: AlertHost, assess: AssessMail,
    voice: Voice, http: typeof fetch = fetch) {
  const owner = Object.freeze({ ...identity });
  const {tenant, actor, mailbox, activation} = owner;
  const key = [tenant, actor, mailbox];
  ensure(key.every(s => typeof s === "string" && !!s.trim()));
  async function access(revision?: string) {
    const g = await host.grant(owner);
    ensure(g && g.tenant === tenant && g.actor === actor && g.mailbox === mailbox && g.activation === activation &&
      g.monitoring === true && g.optedIn === true && g.calls === true && phone.test(g.verifiedPhone) &&
      g.token && g.revision && (revision === undefined || g.revision === revision));
    return g;
  }
  async function activate() {
    await access();
    // Replaying activation after a restart must not advance the watermark.
    await db.query(`INSERT INTO inbox_monitors(tenant,actor,mailbox,activation,started_at)
      VALUES($1,$2,$3,$4,clock_timestamp()) ON CONFLICT(tenant,actor,mailbox) DO UPDATE
      SET activation=$4,started_at=clock_timestamp(),cursor_url=NULL,checked_at=NULL
      WHERE inbox_monitors.activation<>$4`, [...key,activation]);
  }
  async function checkPage() {
    const g = await access();
    const row = (await db.query<{ started_at: Date; cursor_url: string | null }>(
      "SELECT started_at,cursor_url FROM inbox_monitors WHERE tenant=$1 AND actor=$2 AND mailbox=$3 AND activation=$4",
      [...key,activation])).rows[0];
    ensure(row);
    const since = row.started_at.toISOString();
    const url = row.cursor_url ? continuation(row.cursor_url) : inbox + "?" + new URLSearchParams({
      "$select": "id,receivedDateTime,bodyPreview,webLink,isDraft", "$filter": "receivedDateTime gt " + since,
      changeType: "created",
    });
    const result = await http(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { Authorization: "Bearer " + g.token, Prefer: 'IdType="ImmutableId", odata.maxpagesize=10' } });
    ensure(result.ok);
    const page = await result.json();
    ensure(Array.isArray(page?.value));
    const more = page["@odata.nextLink"] !== undefined;
    const next = continuation(more ? page["@odata.nextLink"] : page["@odata.deltaLink"]);
    for (const m of page.value) {
      if (m["@removed"] || m.isDraft || Date.parse(m.receivedDateTime) <= row.started_at.getTime()) continue;
      ensure(typeof m.id === "string" && m.id && Number.isFinite(Date.parse(m.receivedDateTime)));
      const digest = createHash("sha256").update(m.id).digest("hex");
      const args = [...key,digest];
      if ((await db.query("SELECT 1 FROM inbox_alerts WHERE tenant=$1 AND actor=$2 AND mailbox=$3 AND message_key=$4",args)).rows.length) continue;
      const link = new URL(m.webLink);
      ensure(["https://outlook.office365.com","https://outlook.office.com","https://outlook.cloud.microsoft"].includes(link.origin)
        && !link.username && !link.password);
      const preview = typeof m.bodyPreview === "string" ? m.bodyPreview.slice(0, 512) : "";
      await access(g.revision);
      const screened = preview && await host.screen(owner, preview);
      await access(g.revision);
      const decision = screened ? await assess({ preview, received: m.receivedDateTime, now: new Date().toISOString(),
        priorities: g.priorities }) : { level: "review", evidence: "" };
      if (decision.level === "routine") continue;
      await access(g.revision);
      const evidence = screened && decision.evidence?.trim() && preview.includes(decision.evidence) ? decision.evidence : "";
      const claim = (await db.query<{operation:string}>(`INSERT INTO inbox_alerts(tenant,actor,mailbox,message_key,outcome)
        VALUES($1,$2,$3,$4,'notification_unknown') ON CONFLICT DO NOTHING RETURNING operation`, args)).rows[0];
      if (!claim) continue;
      const { operation } = claim;
      await access(g.revision);
      await host.privateTeams(owner, { operation, evidence, url: link.href });
      await db.query("UPDATE inbox_alerts SET outcome='review' WHERE tenant=$1 AND operation=$2", [tenant,operation]);
      if (decision.level !== "high" || !evidence) continue;
      await access(g.revision);
      if (!await host.reserve(owner, g.revision, operation, m.receivedDateTime)) continue;
      // Commit the uncertainty before external I/O. Never redial a lost response.
      await db.query("UPDATE inbox_alerts SET outcome='unknown' WHERE tenant=$1 AND operation=$2", [tenant,operation]);
      const fresh = await access(g.revision);
      ensure(fresh.verifiedPhone === g.verifiedPhone);
      const id = await voice.dial(fresh.verifiedPhone, fresh.language).catch(() => null);
      if (id) await db.query("UPDATE inbox_alerts SET outcome='accepted',provider_id=$3 WHERE tenant=$1 AND operation=$2",
        [tenant,operation,id]);
    }
    await access(g.revision);
    await db.query(`UPDATE inbox_monitors SET cursor_url=$5,checked_at=CASE WHEN $6 THEN checked_at ELSE now() END
      WHERE tenant=$1 AND actor=$2 AND mailbox=$3 AND activation=$4 AND cursor_url IS NOT DISTINCT FROM $7`,
      [...key,activation,next,more,row.cursor_url]);
    return more;
  }
  async function reconcile() {
    await access();
    const pending = await db.query<{operation:string;provider_id:string}>(`SELECT operation,provider_id FROM inbox_alerts
      WHERE tenant=$1 AND actor=$2 AND mailbox=$3 AND outcome IN ('accepted','connected') LIMIT 10`, key);
    for (const call of pending.rows) {
      await access();
      const state = await voice.status(call.provider_id);
      if (state !== "unknown") await db.query(`UPDATE inbox_alerts SET outcome=$3 WHERE tenant=$1 AND operation=$2
        AND outcome IN ('accepted','connected')`,[tenant,call.operation,state]);
    }
  }
  async function run(signal: AbortSignal, interval: number, gap: () => void) {
    validateInterval(interval);
    while (!signal.aborted) {
      try {
        if (await checkPage()) continue;
        await reconcile();
      } catch { gap(); }
      await delay(interval,undefined,{signal}).catch(() => {});
    }
  }
  return { activate, checkPage, reconcile, run };
}
