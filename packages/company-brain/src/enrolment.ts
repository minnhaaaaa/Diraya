import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { Database } from "./db.ts";
import type { SetupView } from "./setup-contract.ts";

export type Configuration = {
  actor: string;
  provider: "openai" | "gemini";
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
type Installation = Configuration & { password: string; database?: string };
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
  function seal(r: Revision, data: Installation) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(context(r));
    return Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString("base64");
  }
  function open(r: Revision & { envelope: string }): Installation {
    const data = Buffer.from(r.envelope, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(context(r));
    cipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
  }
  const alive = "now() - interval '75 seconds'";
  async function get(tenant: string) {
    const { rows } = await db.query<Row>(`SELECT *,
      coalesce(app_seen > ${alive},false) AS app, coalesce(worker_seen > ${alive},false) AS worker,
      changed_at < now() - interval '2 minutes' AS late FROM diraya_enrolments WHERE tenant=$1`, [tenant]);
    const row = rows[0];
    if (!row) return;
    const { version, organisation, phase, app, worker, late } = row;
    return { version, organisation, phase, app, worker, late, config: version ? open(row) : undefined };
  }
  return {
    get,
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
        if (old && (old.provider !== config.provider || old.drive !== config.drive || old.host !== config.host)) return "invalid";
        const data: Installation = {
          ...config, password: old?.password ?? randomBytes(32).toString("base64url"), database: old?.database,
        };
        await tx.query(`UPDATE diraya_enrolments SET envelope=$2, version=version+1, phase=$3,
          app_seen=NULL,worker_seen=NULL,changed_at=now() WHERE tenant=$1`,
          [tenant, seal({ tenant, version: version + 1 }, data), data.database ? "active" : "queued"]);
        return "saved";
      });
    },
    async provisionOne(create: Provision) {
      const lease = randomUUID();
      // Release the lock before DDL. Reclaim interrupted jobs without changing
      // their credentials. Late results cannot complete a replacement lease.
      const { rows } = await db.query<Row>(`UPDATE diraya_enrolments SET phase='provisioning',
        lease=$1,until_at=now()+interval '5 minutes' WHERE tenant=(
          SELECT tenant FROM diraya_enrolments WHERE phase='queued' OR
            (phase='provisioning' AND until_at < now())
          ORDER BY changed_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [lease]);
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
        envelope=coalesce($5,envelope) WHERE tenant=$1 AND version=$2 AND lease=$3`,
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
      if (revisions.length) await db.query(`UPDATE diraya_enrolments AS d SET ${column}=now()
        FROM jsonb_to_recordset($1::jsonb) AS r(tenant uuid,version integer)
        WHERE d.tenant=r.tenant AND d.version=r.version AND d.phase='active'`, [JSON.stringify(revisions)]);
    },
  };
}
