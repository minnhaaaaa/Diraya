import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { Database } from "./db.ts";
import type { EmbeddingProvider, Provider, SetupView, WorkOptions } from "./setup-contract.ts";
import { advance, begin, progress, retry as retryRollout, type Installer, type Rollout } from "./rollout.ts";

export type Configuration = {
  work?: {
    options: WorkOptions;
    policy: WorkOptions & { revision: string };
    members: string[];
  };
  actor: string;
  provider: Provider;
  embeddingProvider?: EmbeddingProvider;
  embeddingApiKey?: string;
  teams?: { manifest: string; appId: string };
  model: string;
  apiKey: string;
  site: string;
  drive: string;
  host: string;
  audience: "all" | "selected";
  employees: { id: string; upn: string }[];
  retentionDays: string;
  indexRequested: boolean;
};
type Installation = Configuration & { password: string; database?: string; rollout?: Rollout; sourceVersion?: number };

// Updating a model, retention period or label must not invalidate personal
// sign-in. Changing who can use the service or the scope of private sources
// starts a new consent boundary, even if the change is later reversed.
function privateAccess(c: Configuration) {
  const p = c.work?.policy;
  const ids = (rows?: { id: string }[]) => rows?.map(row => row.id).sort() ?? [];
  return JSON.stringify([c.audience, ids(c.employees), p?.personalChats, ids(p?.chats), ids(p?.channels),
    p?.teamsMeetings, p?.outlook, p?.gmail, p?.gmailDomain, ids(p?.slack), ids(p?.github),
    p?.actions?.filter(a => a.mail) ?? []]);
}
type Phase = Extract<SetupView, { state: "admin" }>["phase"];
type Row = {
  tenant: string; version: number; phase: Phase; organisation: string;
  envelope: string; app: boolean; worker: boolean; late: boolean;
};
export type Revision = Pick<Row, "tenant" | "version">;
export type Registry = ReturnType<typeof enrolments>;
export type Provision = (tenant: string, password: string) => Promise<string>;

// Only the service holding this key can load a profile. The ciphertext is
// authenticated for one directory and one revision, including on worker retries.
export function enrolments(db: Database, secret: string, capacity: number) {
  const key = Buffer.from(secret, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== secret ||
      !Number.isSafeInteger(capacity) || capacity < 1) throw new Error("Check enrolment settings");
  const context = (r: Revision) => Buffer.from("diraya/enrol/v1/" + r.tenant + "/" + r.version);
  function encrypt(aad: Buffer, data: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    return Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString("base64");
  }
  function decrypt(aad: Buffer, envelope: string) {
    const data = Buffer.from(envelope, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(aad);
    cipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
  }
  const seal = (r: Revision, data: Installation) => encrypt(context(r), data);
  const open = (r: Revision & { envelope: string }): Installation => decrypt(context(r), r.envelope);

  // Compare and replace a single grant. Another consent or a disconnect invalidates
  // an outstanding Microsoft callback, even if the employee had no previous grant.
  function watches(r: Revision, approval: NonNullable<WorkOptions["background"]>) {
    const allowed = (actor: string) => approval.actors.includes(actor) && Date.parse(approval.until) > Date.now();
    const aad = (actor: string) => Buffer.from("diraya/watch/v1/" + r.tenant + "/" + r.version + "/" + actor);
    async function get(actor: string) {
      if (!allowed(actor)) return;
      const { rows: [row] } = await db.query<{ entry: string | null }>(
        `SELECT watch_grants->>$3::text AS entry FROM diraya_enrolments
          WHERE tenant=$1 AND version=$2 AND phase='active'`, [r.tenant, r.version, actor]);
      if (!row) return;
      const entry = row.entry;
      const data: { id: string; token?: string } = entry ? decrypt(aad(actor), entry) : { id: "" };
      return { ...data, entry };
    }
    async function replace(actor: string, expected: string | null, id: string, token?: string) {
      if (!allowed(actor) || (token !== undefined && (!token || token.length > 32768))) return false;
      const next = encrypt(aad(actor), { id, token });
      const result = await db.query(`UPDATE diraya_enrolments
        SET watch_grants=jsonb_set(watch_grants,ARRAY[$3::text],to_jsonb($4::text))
        WHERE tenant=$1 AND version=$2 AND phase='active'
        AND (watch_grants->>$3::text) IS NOT DISTINCT FROM $5 RETURNING 1`,
        [r.tenant, r.version, actor, next, expected]);
      return result.rows.length === 1;
    }
    return {
      async status(actor: string) {
        const row = await get(actor);
        if (!row) return;
        return { connected: !!row.token, accept: (token: string) => replace(actor, row.entry, randomUUID(), token) };
      },
      async disconnect(actor: string) {
        if (!approval.actors.includes(actor)) return false;
        const result = await db.query(`UPDATE diraya_enrolments
          SET watch_grants=jsonb_set(watch_grants,ARRAY[$3::text],to_jsonb($4::text))
          WHERE tenant=$1 AND version=$2 AND phase='active' RETURNING 1`,
          [r.tenant, r.version, actor, encrypt(aad(actor), { id: randomUUID() })]);
        return result.rows.length === 1;
      },
      async grant(actor: string) {
        const row = await get(actor);
        if (!row?.token) return;
        return { id: row.id, token: row.token,
          rotate: (token: string) => replace(actor, row.entry, row.id, token),
          current: async () => (await get(actor))?.id === row.id };
      },
    };
  }
  const alive = "now() - interval '75 seconds'";
  async function get(tenant: string) {
    const { rows } = await db.query<Row>(`SELECT *,
      coalesce(app_seen > ${alive},false) AS app, coalesce(worker_seen > ${alive},false) AS worker,
      changed_at < now() - interval '2 minutes' AS late FROM diraya_enrolments WHERE tenant=$1`, [tenant]);
    const row = rows[0];
    if (!row) return;
    const { version, organisation, phase, app, worker, late } = row;
    const config = version ? open(row) : undefined;
    return { version, organisation, phase, app, worker, late, config,
      installation: config?.rollout ? progress(config.rollout) : undefined };
  }
  const online = `phase='active' AND app_seen > ${alive} AND worker_seen > ${alive}`;
  return {
    get,
    watches,
    // Only hand the foreground host an operation bound to its installation.
    // A deployment restart keeps this binding. A replacement tenant does not.
    sourceVault(r: Revision) {
      const aad = (binding: string) =>
        Buffer.from(JSON.stringify(["diraya/personal/v1", r.tenant, r.version, binding]));
      return {
        seal(binding: string, json: string) { return encrypt(aad(binding), json); },
        open(binding: string, envelope: string): string {
          const value = decrypt(aad(binding), envelope);
          if (typeof value !== "string") throw new Error("Invalid connection");
          return value;
        },
      };
    },
    async register(tenant: string, organisation: string) {
      await db.query(`INSERT INTO diraya_enrolments (tenant,organisation)
        VALUES ($1,$2) ON CONFLICT (tenant) DO NOTHING`, [tenant, organisation]);
    },
    async save(tenant: string, version: number, config: Configuration) {
      return db.transaction(async tx => {
        // Serialize first-time reservations, including across application replicas.
        if (!version) await tx.query("SELECT pg_advisory_xact_lock(721015)");
        const { rows } = await tx.query<Row>(`SELECT * FROM diraya_enrolments
          WHERE tenant=$1 AND version=$2 AND phase IN ('draft','failed','active') FOR UPDATE`, [tenant, version]);
        const current = rows[0];
        if (!current) return "stale";
        if (!version && (await tx.query("SELECT count(*) FROM diraya_enrolments WHERE version>0 HAVING count(*) >= $1", [capacity])).rows.length)
          return "capacity";
        const old = version ? open(current) : undefined;
        if (old && (old.provider !== config.provider || old.embeddingProvider !== config.embeddingProvider ||
            old.drive !== config.drive || old.host !== config.host)) return "invalid";
        const data: Installation = {
          ...config, password: old?.password ?? randomBytes(32).toString("base64url"), database: old?.database,
          sourceVersion: old && privateAccess(old) === privateAccess(config)
            ? old.sourceVersion ?? version : version + 1,
          rollout: begin(config, old),
        };
        // PostgreSQL delivers the empty hint only after commit. No tenant data
        // leaves this row. The receiving service must claim or recheck it.
        await tx.query(`UPDATE diraya_enrolments SET envelope=$2, version=version+1, phase=$3,
          watch_grants='{}',install_ticket=NULL,install_after=CASE WHEN $4 THEN now() END,
          app_seen=NULL,worker_seen=NULL,changed_at=now() WHERE tenant=$1
          RETURNING pg_notify(CASE WHEN phase='active' THEN 'diraya_refresh' ELSE 'diraya_provision' END,'')`,
          [tenant, seal({ tenant, version: version + 1 }, data), data.database ? "active" : "queued",
            data.rollout?.state === "pending" || data.rollout?.state === "running"]);
        return "saved";
      });
    },
    async retry(tenant: string, version: number) {
      return db.transaction(async tx => {
        const row = (await tx.query<Row>(`SELECT * FROM diraya_enrolments WHERE tenant=$1 AND version=$2
          AND ${online} AND install_ticket IS NULL FOR UPDATE`, [tenant,version])).rows[0];
        if (!row) return false;
        const config = open(row);
        if (!config.teams || config.rollout?.state !== "attention") return false;
        retryRollout(config.rollout);
        if (config.audience === "all") {
          config.rollout.scanning = true;
          delete config.rollout.next;
        }
        await tx.query(`UPDATE diraya_enrolments SET envelope=$2,install_after=now() WHERE tenant=$1
          RETURNING pg_notify('diraya_rollout','')`,
          [tenant,seal(row,config)]);
        return true;
      });
    },
    async rolloutOne(client: (tenant: string, approval: NonNullable<Configuration["teams"]>) => Installer, pilot?: string) {
      const ticket = randomUUID();
      const row = (await db.query<Row>(`UPDATE diraya_enrolments SET install_ticket=$1,
        install_after=now()+interval '2 minutes' WHERE tenant=(
          SELECT tenant FROM diraya_enrolments WHERE ${online} AND install_after<=now()
          AND ($2::uuid IS NULL OR tenant=$2)
          ORDER BY install_after LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [ticket, pilot ?? null])).rows[0];
      if (!row) return false;
      const config = open(row);
      if (!config.rollout || !config.teams) throw new Error("Missing Teams approval");
      const checkpoint = async () => {
        const result = await db.query(`UPDATE diraya_enrolments SET envelope=$4
          WHERE tenant=$1 AND version=$2 AND install_ticket=$3 AND ${online} RETURNING 1`,
          [row.tenant,row.version,ticket,seal(row,config)]);
        return result.rows.length === 1;
      };
      const installer = client(row.tenant, config.teams);
      const delay = await advance(config.rollout, installer, checkpoint);
      await db.query(`UPDATE diraya_enrolments SET install_ticket=NULL,envelope=$4,
        install_after=now()+$5::int*interval '1 second' WHERE tenant=$1 AND version=$2 AND install_ticket=$3`,
        [row.tenant,row.version,ticket,seal(row,config),delay]);
      return true;
    },
    async provisionOne(create: Provision, pilot?: string) {
      const lease = randomUUID();
      // Release the lock before DDL. Reclaim interrupted jobs without changing
      // their credentials. Late results cannot complete a replacement lease.
      const { rows } = await db.query<Row>(`UPDATE diraya_enrolments SET phase='provisioning',
        lease=$1,until_at=now()+interval '5 minutes' WHERE tenant=(
          SELECT tenant FROM diraya_enrolments WHERE (phase='queued' OR
            (phase='provisioning' AND until_at < now())) AND ($2::uuid IS NULL OR tenant=$2)
          ORDER BY changed_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [lease, pilot ?? null]);
      const row = rows[0];
      if (!row) return false;
      let envelope: string | null = null;
      try {
        const config = open(row);
        config.database = await create(row.tenant, config.password);
        if (!config.database) throw new Error();
        envelope = seal(row, config);
      } catch {
        // A database error may contain credentials. Only persist a retryable status.
      }
      await db.query(`UPDATE diraya_enrolments SET phase=$4,lease=NULL,until_at=NULL,changed_at=now(),
        envelope=coalesce($5,envelope) WHERE tenant=$1 AND version=$2 AND lease=$3
        RETURNING pg_notify('diraya_refresh','')`,
        [row.tenant, row.version, lease, envelope ? "active" : "failed", envelope]);
      return true;
    },
    async active() {
      return (await db.query<Revision>("SELECT tenant,version FROM diraya_enrolments WHERE phase='active'")).rows;
    },
    async current(r: Revision) {
      return (await db.query("SELECT 1 FROM diraya_enrolments WHERE tenant=$1 AND version=$2 AND phase='active'",
        [r.tenant, r.version])).rows.length === 1;
    },
    async heartbeat(role: "application" | "worker", revisions: Revision[]) {
      const column = role === "application" ? "app_seen" : "worker_seen";
      if (revisions.length) await db.query(`WITH seen AS (
        UPDATE diraya_enrolments AS d SET ${column}=now()
        FROM jsonb_to_recordset($1::jsonb) AS r(tenant uuid,version integer)
        WHERE d.tenant=r.tenant AND d.version=r.version AND d.phase='active'
        RETURNING d.app_seen,d.worker_seen,d.install_after,d.install_ticket,d.phase)
        SELECT pg_notify('diraya_rollout','') FROM seen WHERE ${online}
          AND install_ticket IS NULL AND install_after<=now() LIMIT 1`, [JSON.stringify(revisions)]);
    },
  };
}
