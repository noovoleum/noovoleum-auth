#!/bin/sh
# Throwaway end-to-end run: fresh postgres, seed, server, acl-smoke. Usage: sh acl-smoke.sh   (KEEP=1 leaves it running for /admin)
set -e
cd "$(dirname "$0")"
PORT_PG=${PORT_PG:-55439}
docker rm -f acl-spike-pg >/dev/null 2>&1 || true
docker run -d --name acl-spike-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:$PORT_PG:5432 ${PG_IMAGE:-postgres:17-alpine} >/dev/null
[ -n "$KEEP" ] || trap 'kill $SRV 2>/dev/null; docker rm -f acl-spike-pg >/dev/null' EXIT
until docker exec acl-spike-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 1
export DATABASE_URL=postgres://postgres:pw@127.0.0.1:$PORT_PG/postgres BETTER_AUTH_URL=http://localhost:3999 PORT=3999 \
  BETTER_AUTH_SECRET=$(head -c 32 /dev/urandom | base64) RESOURCES=http://localhost:4000 TRUSTED_ORIGINS=http://localhost:3999 \
  PASSWORD=correct-horse-battery ADMIN_EMAIL=admin@noov.test INSTANCE_ADMIN_DOMAINS=noov.test ALLOW_DB_OWNER=1
${NODE:-node} dist/server/server/cli.js user admin@noov.test "Platform Admin" admin >/dev/null
${NODE:-node} dist/server/server/cli.js user owner@cendana.test "Cendana Owner" >/dev/null
${NODE:-node} dist/server/server/cli.js user staff@cendana.test "Cendana Staff" >/dev/null
${NODE:-node} dist/server/server/cli.js org noovoleum Noovoleum admin@noov.test --platform >/dev/null
${NODE:-node} dist/server/server/cli.js org cendana Cendana owner@cendana.test >/dev/null
${NODE:-node} dist/server/server/cli.js member cendana staff@cendana.test member >/dev/null
${NODE:-node} dist/server/server/cli.js ceiling noovoleum '{"*":["*"]}' >/dev/null
${NODE:-node} dist/server/server/cli.js ceiling cendana '{"nexus:box":["read","command"]}' >/dev/null
CLIENT=$(${NODE:-node} dist/server/server/cli.js app create nexus --audience http://localhost:4000 --redirect https://nexus.test/cb)
CID=$(printf '%s' "$CLIENT" | tail -1 | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).client_id)')
CS=$(printf '%s' "$CLIENT" | tail -1 | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).client_secret)')
${NODE:-node} dist/server/server/main.js > "${TMPDIR:-/tmp}/acl-spike-server.log" 2>&1 & SRV=$!
until curl -sf localhost:3999/healthz >/dev/null; do sleep 0.5; done
${NODE:-node} acl-smoke.mjs "$CID" "$CS"
