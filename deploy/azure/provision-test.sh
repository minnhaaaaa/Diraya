#!/usr/bin/env bash
# Local-only disposable PostgreSQL. No external route, exposed ports or host secrets.
set -euo pipefail
cd "$(dirname "$0")"
worker=${1:-diraya-local-worker:teams-azure}
network=diraya-provision-$(openssl rand -hex 8)
db="$network-db"
docker network create --internal "$network" >/dev/null
cleanup() {
  docker rm -fv "$network-web" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null
}
trap cleanup EXIT
run=(docker run --pull=never --network "$network")
"${run[@]}" --name "$db" --network-alias db -d -e POSTGRES_PASSWORD="$(openssl rand -hex 32)" \
  --entrypoint sh pgvector/pgvector:pg18 -ec '
  openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj /CN=db -addext subjectAltName=DNS:db \
    -keyout /tmp/db.key -out /tmp/db.crt 2>/dev/null
  chown postgres /tmp/db.key
  chmod 600 /tmp/db.key
  exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/db.crt -c ssl_key_file=/tmp/db.key
' >/dev/null
for i in {1..40}; do
  if docker exec "$db" pg_isready -q -U postgres -h 127.0.0.1; then break; fi
  sleep 1
done
ca=$(docker exec "$db" cat /tmp/db.crt)
password=$(openssl rand -hex 32)
control=$(openssl rand -hex 32)
overprivileged=$(openssl rand -hex 32)
docker cp ../../packages/company-brain/enrolment.sql "$db:/tmp/enrolment.sql"
docker exec -i "$db" psql -Xq -U postgres -v ON_ERROR_STOP=1 <<SQL
\set ON_ERROR_STOP on
CREATE ROLE operator LOGIN CREATEDB CREATEROLE;
SET ROLE operator;
SET password_encryption = 'scram-sha-256';
CREATE ROLE diraya_control_app LOGIN NOINHERIT;
ALTER ROLE diraya_control_app PASSWORD '$control';
CREATE ROLE excessive LOGIN NOINHERIT PASSWORD '$overprivileged';
CREATE ROLE diraya_provision LOGIN CREATEDB CREATEROLE NOINHERIT;
ALTER ROLE diraya_provision PASSWORD '$password';

CREATE DATABASE diraya_control ALLOW_CONNECTIONS false;
CREATE DATABASE diraya_maintenance ALLOW_CONNECTIONS false;
CREATE DATABASE diraya_template ALLOW_CONNECTIONS false;
REVOKE ALL ON DATABASE diraya_control, diraya_maintenance, diraya_template FROM PUBLIC;
GRANT CONNECT ON DATABASE diraya_control TO diraya_control_app;
ALTER DATABASE diraya_control ALLOW_CONNECTIONS true;
ALTER DATABASE diraya_maintenance ALLOW_CONNECTIONS true;
ALTER DATABASE diraya_template ALLOW_CONNECTIONS true;

\connect diraya_control
SET ROLE operator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO diraya_control_app;
SET search_path = public;
\i /tmp/enrolment.sql
\i /tmp/enrolment.sql
GRANT SELECT, INSERT, UPDATE ON public.diraya_enrolments TO diraya_control_app;
GRANT CONNECT ON DATABASE diraya_control TO excessive;
GRANT USAGE ON SCHEMA public TO excessive;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.diraya_enrolments TO excessive;

\connect diraya_maintenance
SET ROLE operator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO diraya_provision;

\connect diraya_template
ALTER SCHEMA public OWNER TO postgres;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION vector WITH SCHEMA public;
GRANT CREATE ON SCHEMA public TO diraya_provision;
GRANT USAGE ON SCHEMA public TO diraya_provision WITH GRANT OPTION;

\connect postgres
SET ROLE operator;
ALTER DATABASE diraya_template ALLOW_CONNECTIONS false;
GRANT diraya_provision TO CURRENT_USER WITH SET TRUE;
ALTER DATABASE diraya_template OWNER TO diraya_provision;
ALTER DATABASE diraya_maintenance OWNER TO diraya_provision;
REVOKE SET OPTION FOR diraya_provision FROM CURRENT_USER;
SQL
if [[ -n "${2:-}" ]]; then
  # A newly deployed service must allow onboarding before any registration.
  profile='{"operations":["sync","index","read","generate"],"workers":{"librariesMs":60000},"limits":{"revision":"probe","maxReplans":1,"tools":["search"],"maxSteps":3,"parallelism":1,"maxModelCalls":12,"allowIntake":true}}'
  "${run[@]}" --name "$network-web" -d -e "DIRAYA_DATABASE_CA=$ca" \
    -e "DIRAYA_CONTROL_URL=postgresql://diraya_control_app:$control@db/diraya_control" \
    -e "DIRAYA_SETUP_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')" \
    -e DIRAYA_MAX_ORGANISATIONS=2 -e DIRAYA_ADMIN_ORIGIN=https://probe.example \
    -e "DIRAYA_APP_ID=$(cat /proc/sys/kernel/random/uuid)" -e "DIRAYA_APP_SECRET=$(openssl rand -hex 32)" \
    -e "DIRAYA_BOT_TENANT_ID=$(cat /proc/sys/kernel/random/uuid)" -e "DIRAYA_SETUP_PROFILE=$profile" \
    "$2" >/dev/null
  for i in {1..40}; do
    if docker logs "$network-web" 2>&1 | grep -q 'Diraya application ready'; then break; fi
    sleep 1
  done
  docker exec -i "$network-web" node --input-type=module <<'JS'
import assert from "node:assert/strict";
const check = (path,options) => fetch("http://127.0.0.1:3000" + path,{ ...options,redirect:"manual" });
assert.equal((await check("/api/ready")).status, 204);
const page = await check("/setup?lang=en", { headers: { "x-ms-client-principal-id": "forged" } });
assert.equal(page.status, 200);
assert.match(page.headers.get("cache-control"), /no-store/);
assert.equal(page.headers.get("x-frame-options"), "DENY");
const html = await page.text();
assert.match(html, /Sign in with Microsoft/);
for (const name of ["DIRAYA_CONTROL_URL","DIRAYA_APP_SECRET","DIRAYA_SETUP_KEY"])
  assert(!html.includes(process.env[name]));
assert.equal((await check("/setup/settings", { method:"POST",body:"" })).status,403);
const forged = await check("/setup/consent?admin_consent=True&tenant=forged");
assert.equal(forged.status,303);
assert.equal(forged.headers.get("location"), "https://probe.example/setup?lang=en&result=consent");
console.log("Empty production directory ready. Setup is public, settings and consent protected.");
JS
  docker stop "$network-web" >/dev/null
fi
"${run[@]}" --rm -i -e "CA=$ca" -e "BOOTSTRAP=$password" -e "CONTROL=$control" -e "EXCESS=$overprivileged" \
  "$worker" node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { databasePool, openProductionDatabase } from "./src/production-db.ts";
import { provisionTenant } from "./src/provision.ts";
import { checkTables } from "../teams-host/src/production.ts";
const ca = process.env.CA;
const url = "postgresql://diraya_provision:" + process.env.BOOTSTRAP + "@db/diraya_maintenance";
const connect = database => databasePool({
  DIRAYA_MIGRATION_DATABASE_URL: database, DIRAYA_DATABASE_CA: ca,
}, "migration");
const controlUrl = "postgresql://diraya_control_app:" + process.env.CONTROL + "@db/diraya_control";
const control = connect(controlUrl);
const grants = await control.query(`SELECT
  has_table_privilege('diraya_enrolments','SELECT') AND has_table_privilege('diraya_enrolments','INSERT')
  AND has_table_privilege('diraya_enrolments','UPDATE')
  AND NOT has_table_privilege('diraya_enrolments','DELETE,TRUNCATE,TRIGGER')
  AND NOT has_schema_privilege('public','CREATE')
  AND NOT has_database_privilege('diraya_maintenance','CONNECT') AS restricted`);
assert(grants.rows[0].restricted);
const secret = () => randomBytes(32).toString("base64url");
const a = randomUUID(), b = randomUUID(), pa = secret(), pb = secret();
const setup = (id = a, pw = pa) => provisionTenant(url, id, pw, ca);
const rejected = (promise, stage) => assert.rejects(promise, {
  message: "Diraya database setup failed during " + stage,
});
await rejected(setup("bad-id"), "validation");
await rejected(setup(a, "bad-password"), "validation");
await rejected(provisionTenant(url, a, pa), "reservation");
await rejected(provisionTenant(url + "?sslmode=disable", a, pa, ca), "validation");
const [first, duplicate, second] = await Promise.all([setup(), setup(), setup(b, pb)]);
assert(first === duplicate && first !== second);
const runtime = new URL(first);
const login = runtime.username;
const db = runtime.pathname.slice(1);
const env = { DIRAYA_DATABASE_URL: first, DIRAYA_DATABASE_CA: ca };
const checked = await openProductionDatabase(env, a, true);
await checkTables(checked.db);
await assert.rejects(openProductionDatabase(env, b, true));
await assert.rejects(checked.db.query("UPDATE diraya_tenant SET tenant=$1", [b]), { code: "42501" });
await assert.rejects(checked.db.query("CREATE TABLE unapproved (id int)"), { code: "42501" });
await assert.rejects(checked.db.query("INSERT INTO brain_sources(tenant,drive,space) VALUES ($1,'x','y')", [b]),
  { code: "23503" });
await checked.close();
for (const path of [new URL(second).pathname, "/diraya_maintenance", "/diraya_control", "/diraya_template"]) {
  const other = new URL(first);
  other.pathname = path;
  const denied = connect(other.href);
  await assert.rejects(denied.query("SELECT 1"));
  await denied.end();
}
const mistaken = new URL(url);
mistaken.pathname = runtime.pathname;
await rejected(provisionTenant(mistaken.href, randomUUID(), secret(), ca), "reservation");
await rejected(setup(a, secret()), "verification");
assert(first === await setup());

const maintenance = connect(url);
const sql = (query, args) => maintenance.query(query, args);
assert((await sql("SELECT NOT has_database_privilege('diraya_control','CONNECT') AS separate")).rows[0].separate);
await sql(`ALTER ROLE ${login} NOLOGIN`);
await rejected(setup(), "verification"); // Never undo an operator suspension.
await sql(`ALTER ROLE ${login} LOGIN`);
await sql(`ALTER DATABASE ${db} RENAME TO old_database`);
await rejected(setup(), "reservation"); // Missing resource must not be recreated.
await sql(`CREATE DATABASE ${db} ALLOW_CONNECTIONS false`);
await rejected(setup(), "reservation"); // Same name, different OID.
await sql(`ALTER ROLE ${new URL(second).username} RENAME TO old_login`);
await sql(`CREATE ROLE ${new URL(second).username} NOLOGIN`);
await rejected(setup(b, pb), "reservation");

// Simulate a process exit on each side of the non-transactional database clone.
for (const cloned of [false, true]) {
  const id = randomUUID(), pw = secret(), slot = randomBytes(16).toString("hex");
  const role = "diraya_app_" + slot;
  await sql(`CREATE ROLE ${role} NOLOGIN NOINHERIT PASSWORD '${pw}'`);
  await sql("INSERT INTO public.diraya_bootstrap(tenant,slot,role_oid) VALUES ($1,$2,$3::regrole)", [id,slot,role]);
  if (cloned) await sql(`CREATE DATABASE diraya_${slot} TEMPLATE diraya_template ALLOW_CONNECTIONS false`);
  const recovered = await setup(id, pw);
  assert(new URL(recovered).username === role && recovered === await setup(id, pw));
}
await maintenance.end();
console.log("Provisioning passed TLS, concurrency, binding, restricted access, substitution and restart checks.");

// The same web and worker processes must discover three new organisations. Use
// empty database-backed profiles with indexing off and block all HTTP calls.
let calls = 0;
globalThis.fetch = async () => { calls++; throw new Error("Unexpected external request"); };
const { control: openRegistry, selfService } = await import("./src/control.ts");
const { createFleet } = await import("./src/fleet.ts");
const common = {
  DIRAYA_CONTROL_URL: controlUrl, DIRAYA_SETUP_KEY: secret(), DIRAYA_ADMIN_ORIGIN: "https://probe.example",
  DIRAYA_DATABASE_CA: ca, DIRAYA_DATABASE_POOL_SIZE: "8", DIRAYA_MAX_ORGANISATIONS: "3",
  DIRAYA_TEAMS_MANIFEST_ID: randomUUID(), DIRAYA_CLOUDFLARE_ACCOUNT_ID: randomBytes(16).toString("hex"),
  DIRAYA_WORKERS_FREE_CONFIRMED: "true", DIRAYA_WORKERS_AI_TOKEN: secret(),
  DIRAYA_APP_ID: randomUUID(), DIRAYA_APP_SECRET: secret(), DIRAYA_BOT_TENANT_ID: randomUUID(),
  DIRAYA_SETUP_PROFILE: JSON.stringify({
    operations: ["sync", "index", "read", "generate"], workers: { librariesMs: 60000, assignmentsMs: 60000 },
    limits: { revision: "probe", maxReplans: 1, tools: ["search","outlook","teams"], maxSteps: 3,
      parallelism: 1, maxModelCalls: 12, allowIntake: true },
  }),
};
assert(selfService(common));
assert.throws(() => selfService({ ...common, DIRAYA_PROVISION_URL: url }));
await assert.rejects(openRegistry({ ...common, DIRAYA_CONTROL_URL: url }));
const excess = "postgresql://excessive:" + process.env.EXCESS + "@db/diraya_control";
await assert.rejects(openRegistry({ ...common, DIRAYA_CONTROL_URL: excess }));
const webDb = await openRegistry(common), workerDb = await openRegistry(common), setupDb = await openRegistry(common);
const registry = webDb.registry, installer = setupDb.registry;
const web = await createFleet("application", common, registry);
const worker = await createFleet("worker", common, workerDb.registry);
const refresh = () => Promise.all([web.refresh(), worker.refresh()]);
const ids = [randomUUID(), randomUUID(), randomUUID()];
const { cloudflareModel } = await import("./src/cloudflare.ts");
const configs = ids.map((_, i) => ({
  actor: randomUUID(), apiKey: i === 2 ? "" : secret(),
  provider: ["claude", "grok", "cloudflare"][i], model: ["claude-probe", "grok-probe", cloudflareModel][i],
  embeddingProvider: ["gemini", "openai"][i], embeddingApiKey: i === 2 ? undefined : secret(),
  teams: i === 0 ? { manifest: common.DIRAYA_TEAMS_MANIFEST_ID, appId: common.DIRAYA_APP_ID } : undefined,
  site: "https://probe.sharepoint.com", host: "probe.sharepoint.com", drive: randomUUID(),
  audience: "selected", employees: [{ id: randomUUID(), upn: "probe@example.invalid" }],
  retentionDays: "1", indexRequested: false,
}));
const actor = configs[2].employees[0].id;
configs[2].work = { members: [], options: {}, policy: {
  revision: "setup-1", outlook: true,
  groups: [{ key: "test", id: "19:test@thread.v2", label: "Test" }],
  chats: [{ id: "19:test@thread.v2", label: "Test" }],
  actions: [{ key: "review", actors: [actor], minutes: 10, mail: { action: "outlook_draft", to: ["review@example.invalid"] } }],
  background: { actors: [actor], until: new Date(Date.now() + 600000).toISOString() },
} };
try {
  await refresh();
  assert.equal(web.apps.size, 0);
  const install = (id, pw) => provisionTenant(url, id, pw, ca);
  // Three independent connections must go from idle to ready without waiting
  // for a recovery poll. Start each loop before saving the first organisation.
  await registry.register(ids[0], "Probe");
  const stop = new AbortController(), online = Promise.withResolvers();
  const loops = [], initial = [];
  function observe(db, channel, task) {
    const first = Promise.withResolvers();
    initial.push(first.promise);
    loops.push(db.supervise(channel, stop.signal, async () => {
      const result = await task();
      first.resolve();
      return result;
    }));
  }
  const deadline = setTimeout(() => online.reject(new Error("Missed onboarding wakeup")), 8000);
  try {
    observe(setupDb, "diraya_provision", () => installer.provisionOne(install, ids[0]));
    observe(webDb, "diraya_refresh", web.refresh);
    observe(workerDb, "diraya_refresh", worker.refresh);
    observe(workerDb, "diraya_rollout", async () => {
      const state = await registry.get(ids[0]);
      if (state.app && state.worker) online.resolve();
    });
    await Promise.race([Promise.all(initial), online.promise]);
    const started = performance.now();
    assert.equal(await registry.save(ids[0], 0, configs[0]), "saved");
    await online.promise;
    console.log("First save to both verified heartbeats and installer wakeup:", Math.round(performance.now()-started), "ms");
    assert.equal(web.apps.size, 1);
  } finally {
    clearTimeout(deadline);
    stop.abort();
    await Promise.all(loops);
  }
  for (let i=1; i<ids.length; i++) {
    await registry.register(ids[i], "Probe");
    assert.equal(await registry.save(ids[i], 0, configs[i]), "saved");
  }
  await refresh();
  assert.equal(web.apps.size, 1);
  // Lose a result after the database commits. The next accepted save must
  // recover that very database and password, with no second reservation.
  let lost, recovered;
  await installer.provisionOne(async (id, pw) => {
    lost = id;
    recovered = await install(id, pw);
    throw new Error("Lost completion");
  });
  const failed = await registry.get(lost);
  assert.equal(failed.phase, "failed");
  assert.equal(await registry.save(lost, failed.version, configs[ids.indexOf(lost)]), "saved");
  assert.deepEqual(await Promise.all(ids.slice(1).map(() => installer.provisionOne(install))), [true, true]);
  assert.equal(await installer.provisionOne(install), false);
  assert((await registry.get(lost)).config.database === recovered);
  await refresh();
  assert.equal(web.apps.size, 3);
  let writes = 0;
  const take = () => workerDb.registry.rolloutOne((tenant, approval) => ({
    async install(actor, beforePost) {
      assert.equal(tenant, ids[0]);
      assert.deepEqual(approval, configs[0].teams);
      assert.equal(actor, configs[0].employees[0].id);
      assert(await beforePost());
      writes++;
      return "verified";
    },
  }));
  assert.deepEqual((await Promise.all([take(),take()])).sort(), [false,true]);
  assert.equal(writes,1);
  assert.equal((await registry.get(ids[0])).installation.verified, 1);
  for (const id of ids) {
    const saved = await registry.get(id);
    assert(saved.phase === "active" && saved.app && saved.worker);
    assert(await web.apps.get(id).ready());
    assert.equal(await web.apps.get(id).sources(new Headers()), null);
  }
  const original = await registry.get(ids[0]);
  const previous = web.apps.get(ids[0]), other = web.apps.get(ids[1]);
  assert.equal(await registry.save(ids[0], original.version, { ...configs[0], retentionDays: "2" }), "saved");
  await refresh();
  const changed = await registry.get(ids[0]);
  assert(changed.config.database === original.config.database && changed.version === original.version + 1);
  assert(changed.app && changed.worker && !await previous.ready());
  assert.equal(await take(), false);
  assert(web.apps.get(ids[1]) === other && await other.ready());
} finally {
  await Promise.all([web.close(), worker.close()]);
  await Promise.all([webDb.close(), workerDb.close(), setupDb.close()]);
}
await control.query("UPDATE diraya_enrolments SET app_seen=NULL,worker_seen=NULL");
const restart = await openRegistry(common);
const restored = await createFleet("application", common, restart.registry);
const resumed = await createFleet("worker", common, restart.registry);
try {
  await Promise.all([restored.refresh(), resumed.refresh()]);
  assert.equal(restored.apps.size, 3);
  assert.equal((await restart.registry.get(ids[0])).installation.state, "complete");
  for (const id of ids) {
    const current = await restart.registry.get(id);
    assert(current.app && current.worker && await restored.apps.get(id).ready());
  }
} finally {
  await Promise.all([restored.close(), resumed.close()]);
  await restart.close();
  await control.end();
}
assert.equal(calls, 0);
console.log("Three provider configurations, concurrent rollout claims, refresh and restart passed without HTTP.");
JS
