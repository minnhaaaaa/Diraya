#!/usr/bin/env bash
# Local image acceptance only. No public ports, production credentials or external network.
set -euo pipefail
cd "$(dirname "$0")"
app_image=${1:-diraya-local-application:teams-azure}
worker_image=${2:-diraya-local-worker:teams-azure}
network=diraya-check-$(openssl rand -hex 8)
db=$network-db
app=$network-app
worker=$network-worker
docker network create --internal "$network" >/dev/null
cleanup() {
  docker rm -fv "$app" "$worker" "$app-shared" "$worker-shared" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null
}
trap cleanup EXIT
run=(docker run --pull=never --network "$network")
"${run[@]}" --name "$db" --network-alias db -d --entrypoint sh \
  -e POSTGRES_PASSWORD="$(openssl rand -hex 20)" -e POSTGRES_DB=diraya pgvector/pgvector:pg18 -ec '
  openssl req -x509 -newkey rsa:2048 -noenc -days 1 -subj /CN=db -addext subjectAltName=DNS:db \
    -keyout /tmp/db.key -out /tmp/db.crt 2>/dev/null
  chown postgres /tmp/db.key
  chmod 600 /tmp/db.key
  exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/db.crt -c ssl_key_file=/tmp/db.key
' >/dev/null
for i in {1..40}; do
  if docker exec "$db" pg_isready -q -U postgres -h 127.0.0.1 -d diraya; then break; fi
  sleep 1
done
ca=$(docker exec "$db" cat /tmp/db.crt)
migration=$(openssl rand -hex 20)
runtime=$(openssl rand -hex 20)
sql=(docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -d diraya)
"${sql[@]}" -U postgres <<SQL
CREATE EXTENSION vector;
CREATE ROLE diraya_migrator LOGIN PASSWORD '$migration';
CREATE ROLE diraya_app LOGIN PASSWORD '$runtime';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO diraya_migrator;
GRANT USAGE ON SCHEMA public TO diraya_app;
SQL

# No real tenant or document. The selected library list is empty throughout.
tenant=$(cat /proc/sys/kernel/random/uuid)
employee=$(cat /proc/sys/kernel/random/uuid)
profile='{"tenant":"'$tenant'","primary":"probe","libraries":[{"drive":"probe","host":"probe.sharepoint.com"}],
  "operations":["sync","index","read","generate"],"workers":{"librariesMs":1000},
  "limits":{"revision":"probe","maxReplans":1,"tools":["search"],"maxSteps":3,"parallelism":1,"maxModelCalls":12,"allowIntake":true}}'
dburl=postgresql://diraya_app:$runtime@db/diraya
common=(-e "DIRAYA_DATABASE_CA=$ca" -e "DIRAYA_DATABASE_URL=$dburl" -e DIRAYA_DATABASE_POOL_SIZE=3
  -e "DIRAYA_TENANT_ID=$tenant" -e "DIRAYA_APP_ID=$(cat /proc/sys/kernel/random/uuid)"
  -e "DIRAYA_APP_SECRET=$(openssl rand -hex 20)" -e "DIRAYA_EMPLOYEES=$employee"
  -e "DIRAYA_ORGANISATION=$profile" -e DIRAYA_RETENTION_DAYS=1
  -e DIRAYA_MODEL_PROVIDER=gemini -e DIRAYA_MODEL=gemini-offline -e "DIRAYA_MODEL_API_KEY=$(openssl rand -hex 20)")
admin=(-e DIRAYA_ADMIN_ORIGIN=https://probe.example -e "DIRAYA_SOURCE_ADMINS=$(cat /proc/sys/kernel/random/uuid)")
migrate() {
  local database=${1:-diraya}
  "${run[@]}" --rm -e "DIRAYA_DATABASE_CA=$ca" \
    -e "DIRAYA_MIGRATION_DATABASE_URL=postgresql://diraya_migrator:$migration@db/$database" \
    "$worker_image" sh -ec 'node src/production-cli.ts migrate && node ../teams-host/src/migrate.ts'
}
check() {
  "${run[@]}" --rm "${common[@]}" "${admin[@]}" "$@" "$worker_image" node src/production-cli.ts check-host
}
deny() {
  if check "$@" >/dev/null 2>&1; then echo 'Unsafe startup accepted' >&2; exit 1; fi
}
migrate
migrate
deny # Runtime grants are still missing.
"${sql[@]}" -U diraya_migrator -v runtime_role=diraya_app < runtime-grants.sql
check
# Exercise policy binding for both roles without calling Microsoft.
offline=${profile/"\"librariesMs\":1000"/"\"librariesMs\":1000,\"assignmentsMs\":1000"}
policy='{"revision":"probe","background":{"actors":["'$employee'"],"until":"2099-01-01T00:00:00Z"}}'
inputs=(-e "DIRAYA_ORGANISATION=$offline" -e "DIRAYA_TEAMS_POLICY=$policy")
deny "${inputs[@]}"
"${run[@]}" --rm "${common[@]}" "${admin[@]}" "${inputs[@]}" "$worker_image" node src/production-cli.ts check-host application
"${run[@]}" --rm "${common[@]}" "${inputs[@]}" -e "DIRAYA_BACKGROUND_GRANTS={\"$employee\":\"offline-probe\"}" \
  "$worker_image" node src/production-cli.ts check-host worker
deny -e DIRAYA_MIGRATION_DATABASE_URL=forbidden
deny -e DIRAYA_TENANT_ID="$(cat /proc/sys/kernel/random/uuid)"
deny -e DIRAYA_DATABASE_CA=untrusted
deny -e DIRAYA_ADMIN_ORIGIN=http://insecure.example
"${sql[@]}" -U diraya_migrator -c 'REVOKE UPDATE ON teams_personal_choices FROM diraya_app'
deny
"${sql[@]}" -U diraya_migrator -v runtime_role=diraya_app < runtime-grants.sql
"${sql[@]}" -U diraya_migrator -c 'REVOKE UPDATE ON teams_boards FROM diraya_app'
deny
"${sql[@]}" -U diraya_migrator -v runtime_role=diraya_app < runtime-grants.sql
"${sql[@]}" -U diraya_migrator -c 'REVOKE UPDATE ON teams_deliveries FROM diraya_app'
deny
"${sql[@]}" -U diraya_migrator -v runtime_role=diraya_app < runtime-grants.sql
"${run[@]}" -d --name "$worker" "${common[@]}" "$worker_image" >/dev/null
"${run[@]}" -d --name "$app" "${common[@]}" "${admin[@]}" "$app_image" >/dev/null
for i in {1..40}; do
  if docker logs "$app" 2>&1 | grep -q 'Diraya application ready'; then break; fi
  sleep 1
done
docker exec -i "$app" node --input-type=module <<'JS'
import assert from "node:assert/strict";
async function check(path, status, options) {
  const r = await fetch("http://127.0.0.1:3000" + path, { ...options, redirect: "manual" });
  assert.equal(r.status, status, path + " returned " + r.status);
  assert.match(r.headers.get("cache-control"), /no-store/);
  console.log(path, status);
  return r;
}
assert.notEqual(process.getuid(), 0);
await check("/api/ready", 204);
await check("/api/teams", 401, { method: "POST", body: "{}" });
await check("/admin/sources", 404, { headers: { "x-ms-client-principal-id": process.env.DIRAYA_SOURCE_ADMINS } });
await check("/admin/sign-in", 403, { method: "POST", body: new URLSearchParams({code:"missing-state"}) });
const r = await check("/admin/sign-in", 303);
const url = new URL(r.headers.get("location"));
assert.equal(url.origin, "https://login.microsoftonline.com");
assert.equal(url.searchParams.get("redirect_uri"), "https://probe.example/admin/sign-in");
assert.equal(url.searchParams.get("code_challenge_method"), "S256");
assert.match(r.headers.get("set-cookie"), /Secure; HttpOnly/);
JS
for service in "$app" "$worker"; do
  test "$(docker inspect -f '{{.State.Running}}' "$service")" = true
  docker stop -t 30 "$service" >/dev/null
  test "$(docker inspect -f '{{.State.ExitCode}}' "$service")" = 0
done
echo 'Isolated application and worker passed startup, access checks and shutdown.'

# Two independent databases on one server, one pair of containers. No live consent.
other=$(cat /proc/sys/kernel/random/uuid)
runtime_b=$(openssl rand -hex 20)
"${sql[@]}" -U postgres <<SQL
CREATE DATABASE second;
CREATE ROLE second_app LOGIN PASSWORD '$runtime_b';
REVOKE CONNECT ON DATABASE diraya, second FROM PUBLIC;
GRANT CONNECT ON DATABASE diraya TO diraya_app, diraya_migrator;
GRANT CONNECT ON DATABASE second TO second_app, diraya_migrator;
\connect second
CREATE EXTENSION vector;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO diraya_migrator;
GRANT USAGE ON SCHEMA public TO second_app;
SQL
migrate second
sql_b=(docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -d second)
"${sql_b[@]}" -U diraya_migrator -v runtime_role=second_app < runtime-grants.sql
bind_database() {
  docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U diraya_migrator -d "$1" \
    -v runtime_role="$2" -v tenant_id="$3" < bind-tenant.sql >/dev/null
}
reject() {
  if "$@" >/dev/null 2>&1; then echo "Expected isolation check to reject the operation" >&2; exit 1; fi
}
reject "${sql_b[@]}" -U diraya_app -c 'SELECT 1'
reject "${sql[@]}" -U second_app -c 'SELECT 1'
bind_database diraya diraya_app "$tenant"
bind_database diraya diraya_app "$tenant"
reject bind_database diraya diraya_app "$other"
reject "${sql[@]}" -U diraya_app -c "UPDATE diraya_tenant SET tenant='$other'"
reject "${sql[@]}" -U diraya_app -c "INSERT INTO brain_sources(tenant,drive,space) VALUES ('$other','probe','probe')"
"${sql_b[@]}" -U second_app -c "INSERT INTO brain_sources(tenant,drive,space) VALUES ('$tenant','probe','probe')"
reject bind_database second second_app "$other"
"${sql_b[@]}" -U second_app -c "DELETE FROM brain_sources WHERE tenant='$tenant'"
dburl_b=postgresql://second_app:$runtime_b@db/second
registry='[{"slot":"A","tenant":"'$tenant'"},{"slot":"B","tenant":"'$other'"}]'
shared=(-e "DIRAYA_TENANTS=$registry" -e DIRAYA_DATABASE_POOL_SIZE=6 -e "DIRAYA_DATABASE_CA=$ca"
  -e "DIRAYA_A_DATABASE_URL=$dburl" -e "DIRAYA_B_DATABASE_URL=$dburl_b"
  -e "DIRAYA_A_ORGANISATION=$profile" -e "DIRAYA_B_ORGANISATION=${profile/$tenant/$other}")
shared_admin=(-e DIRAYA_ADMIN_ORIGIN=https://probe.example)
app_id=$(cat /proc/sys/kernel/random/uuid)
app_secret=$(openssl rand -hex 20)
for slot in A B; do
  prefix="DIRAYA_${slot}"
  shared+=(-e "${prefix}_APP_ID=$app_id" -e "${prefix}_APP_SECRET=$app_secret"
    -e "${prefix}_BOT_TENANT_ID=$tenant" -e "${prefix}_EMPLOYEES=$employee"
    -e "${prefix}_MODEL_PROVIDER=gemini" -e "${prefix}_MODEL=gemini-offline"
    -e "${prefix}_MODEL_API_KEY=$(openssl rand -hex 20)" -e "${prefix}_RETENTION_DAYS=1")
  shared_admin+=(-e "${prefix}_SOURCE_ADMINS=$employee")
done
check_shared() {
  "${run[@]}" --rm "${shared[@]}" "${shared_admin[@]}" "$@" "$worker_image" node src/production-cli.ts check-host
}
reject check_shared # Missing migration-owner binding for B.
bind_database second second_app "$other"
check_shared
"${sql[@]}" -U postgres -c 'GRANT CONNECT ON DATABASE second TO diraya_app'
reject check_shared
"${sql[@]}" -U postgres -c 'REVOKE CONNECT ON DATABASE second FROM diraya_app'
"${sql[@]}" -U postgres -c 'GRANT CONNECT ON DATABASE second TO PUBLIC'
reject check_shared
"${sql[@]}" -U postgres -c 'REVOKE CONNECT ON DATABASE second FROM PUBLIC'
reject check_shared -e "DIRAYA_B_DATABASE_URL=$dburl"
reject check_shared -e "DIRAYA_A_DATABASE_URL=$dburl_b" -e "DIRAYA_B_DATABASE_URL=$dburl"
reject check_shared -e "DIRAYA_B_ORGANISATION=$profile"
reject check_shared -e DIRAYA_B_MODEL_API_KEY=
reject check_shared -e DIRAYA_DATABASE_POOL_SIZE=3
"${sql_b[@]}" -U diraya_migrator -c 'GRANT UPDATE ON diraya_tenant TO second_app'
reject check_shared
"${sql_b[@]}" -U diraya_migrator -c 'REVOKE UPDATE ON diraya_tenant FROM second_app'
# Verify the optional lower-cost sizing on both processes. Keep the database separate.
small=(--cpus 0.25 --memory 512m --memory-swap 512m)
"${run[@]}" "${small[@]}" -d --name "$worker-shared" "${shared[@]}" "$worker_image" >/dev/null
"${run[@]}" "${small[@]}" -d --name "$app-shared" "${shared[@]}" "${shared_admin[@]}" "$app_image" >/dev/null
for i in {1..40}; do
  if docker logs "$app-shared" 2>&1 | grep -q 'Diraya application ready'; then break; fi
  sleep 1
done
docker exec -i "$app-shared" node --input-type=module <<'JS'
import assert from "node:assert/strict";
const base = "http://127.0.0.1:3000";
const login = base + "/admin/sign-in";
const request = url => fetch(url,{redirect:"manual"});
assert.equal((await request(base+"/api/ready")).status,204);
assert.equal((await request(login)).status,403);
assert.equal((await request(login+"?tenant=unknown")).status,403);
for (const {tenant} of JSON.parse(process.env.DIRAYA_TENANTS)) {
  const response = await request(login+"?tenant="+tenant);
  assert.equal(response.status,303);
  const url = new URL(response.headers.get("location"));
  assert.equal(url.pathname,"/"+tenant+"/oauth2/v2.0/authorize");
  assert.equal(url.searchParams.get("redirect_uri"),"https://probe.example/admin/sign-in");
  assert.ok(response.headers.get("set-cookie").startsWith("__Host-diraya-login="+tenant+"."));
  const activity = await fetch(base+"/api/teams",{method:"POST",headers:{Authorization:"Bearer malformed"},
    body:JSON.stringify({conversation:{tenantId:tenant}})});
  assert.equal(activity.status,401);
}
JS
# Run the production extractor on tagged English and Arabic pages and exercise
# the raster/OCR fallback on a blank third page, with the sync process running.
node --input-type=module -e '
  import {pdf} from "../../packages/company-brain/test/pdf.ts";
  process.stdout.write(pdf("Diraya", "دراية", ""));
' | docker exec -i "$worker-shared" node --input-type=module -e '
  import {extractPages} from "./src/pdf.ts";
  import {buffer} from "node:stream/consumers";
  import assert from "node:assert/strict";
  const pages = await extractPages(await buffer(process.stdin));
  assert.equal(pages.length,3);
  assert.match(pages[0],/Diraya/);
  assert.match(pages[1],/دراية/);
  console.log("Bilingual PDF and OCR fallback passed under the small worker limit.");
'
for service in "$app-shared" "$worker-shared"; do
  test "$(docker inspect -f '{{.State.Running}}' "$service")" = true
  test "$(docker inspect -f '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}' "$service")" = '250000000 536870912'
  docker stop -t 30 "$service" >/dev/null
  test "$(docker inspect -f '{{.State.ExitCode}}' "$service")" = 0
done
echo 'Two directories passed database separation, credential swaps, routing and shutdown.'
