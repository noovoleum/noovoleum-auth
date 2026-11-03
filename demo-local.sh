#!/bin/sh
# Throwaway copy of the hosted demo (deploy-demo.sh bootstrap) for demo-check.mjs: no systemd, no tunnel, removed after.
# Usage: NODE=... sh demo-local.sh   (needs ports 3998/4001 free; public-edge checks are skipped)
set -eu
cd "$(dirname "$0")"
NODE=${NODE:-node}
PG=noov-demo-local-pg PORT_PG=${PORT_PG:-56992}
docker rm -f $PG >/dev/null 2>&1 || true
docker run -d --name $PG -e POSTGRES_PASSWORD=pw -p 127.0.0.1:$PORT_PG:5432 ${PG_IMAGE:-postgres:17-alpine} >/dev/null
trap 'kill $AUTH $MOCK 2>/dev/null; docker rm -f $PG >/dev/null' EXIT
until docker exec $PG pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; do sleep 1; done; sleep 1
PUB=https://noov-auth.entelechia.cloud # same public URL as the hosted demo; demo-check maps it to local ports
export DATABASE_URL=postgres://postgres:pw@127.0.0.1:$PORT_PG/postgres BETTER_AUTH_URL=$PUB PUBLIC_URL=$PUB TRUSTED_ORIGINS=$PUB \
  BETTER_AUTH_SECRET=$(head -c 32 /dev/urandom | base64) PASSWORD=demo-local-pass1 PORT=3998 MOCK_PORT=4001 \
  AUTH_INTERNAL=http://127.0.0.1:3998 ACCESS_TOKEN_TTL=300 ADMIN_EMAIL=admin@noovoleum.test CHECK_PUBLIC=0 ALLOW_DB_OWNER=1 \
  RESOURCES=$PUB/apps/nexus,$PUB/apps/warden,$PUB/apps/wellspring,$PUB/apps/ucoapp
C="$NODE dist/server/server/cli.js"
$C user admin@noovoleum.test "Noovoleum Admin" admin >/dev/null
$C user owner@agrinas.test "Agrinas Owner" >/dev/null
$C user staff@agrinas.test "Agrinas Site Staff" >/dev/null
$C user owner@bangchak.test "Bangchak Owner" >/dev/null
$C org noovoleum Noovoleum admin@noovoleum.test --platform >/dev/null
$C org agrinas Agrinas owner@agrinas.test >/dev/null
$C org bangchak Bangchak owner@bangchak.test >/dev/null
$C member agrinas staff@agrinas.test member >/dev/null
$C member agrinas admin@noovoleum.test admin >/dev/null
$C member bangchak admin@noovoleum.test admin >/dev/null
$C ceiling noovoleum '{"*":["*"]}' >/dev/null
$C ceiling agrinas '{"nexus:box":["read","command"],"nexus:telemetry":["read"],"ucoapp:station":["read"],"wellspring:report":["read","export"],"warden:run":["read","dispatch"],"warden:invoice":["read"]}' >/dev/null
$C ceiling bangchak '{"nexus:box":["read"],"wellspring:report":["read"]}' >/dev/null
for app in nexus warden wellspring ucoapp; do
  OUT=$($C app create "$app" --audience "$PUB/apps/$app" --redirect "$PUB/apps/$app/cb" | tail -1)
  U=$(echo "$app" | tr a-z A-Z)
  export "CLIENT_${U}_ID=$(printf '%s' "$OUT" | $NODE -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).client_id)')"
  export "CLIENT_${U}_SECRET=$(printf '%s' "$OUT" | $NODE -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).client_secret)')"
done
$NODE dist/server/server/main.js > "${TMPDIR:-/tmp}/demo-local-auth.log" 2>&1 & AUTH=$!
until curl -sf 127.0.0.1:3998/healthz >/dev/null; do sleep 0.5; done
$NODE dist/server/demo/bff.js > "${TMPDIR:-/tmp}/demo-local-mock.log" 2>&1 & MOCK=$!
for i in $(seq 1 120); do grep -q "registered ucoapp" "${TMPDIR:-/tmp}/demo-local-mock.log" && break; grep -q "failed" "${TMPDIR:-/tmp}/demo-local-mock.log" && { cat "${TMPDIR:-/tmp}/demo-local-mock.log"; exit 1; }; sleep 0.5; done
until grep -q "registered ucoapp" "${TMPDIR:-/tmp}/demo-local-mock.log"; do sleep 0.5; done
$NODE seed-demo.mjs
$NODE demo-check.mjs
