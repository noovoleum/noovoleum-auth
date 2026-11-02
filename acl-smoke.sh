#!/bin/sh
# Throwaway end-to-end run: fresh postgres, seed, server, acl-smoke. Usage: sh acl-smoke.sh   (KEEP=1 leaves it running for /admin)
set -e
cd "$(dirname "$0")"
PORT_PG=55439
docker rm -f acl-spike-pg >/dev/null 2>&1 || true
docker run -d --name acl-spike-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:$PORT_PG:5432 postgres:17-alpine >/dev/null
[ -n "$KEEP" ] || trap 'kill $SRV 2>/dev/null; docker rm -f acl-spike-pg >/dev/null' EXIT
until docker exec acl-spike-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 1
export DATABASE_URL=postgres://postgres:pw@127.0.0.1:$PORT_PG/postgres BETTER_AUTH_URL=http://localhost:3999 PORT=3999 \
  BETTER_AUTH_SECRET=$(head -c 32 /dev/urandom | base64) RESOURCES=http://localhost:4000 TRUSTED_ORIGINS=http://localhost:3999 \
  ACL_REGISTER_TOKEN=$(head -c 24 /dev/urandom | base64 | tr -d '/+=') PASSWORD=correct-horse-battery
node cli.mjs user admin@noov.test "Platform Admin" admin >/dev/null
node cli.mjs user owner@agrinas.test "Agrinas Owner" >/dev/null
node cli.mjs user staff@agrinas.test "Agrinas Staff" >/dev/null
node cli.mjs org noovoleum Noovoleum admin@noov.test >/dev/null
node cli.mjs org agrinas Agrinas owner@agrinas.test >/dev/null
node cli.mjs member agrinas staff@agrinas.test member >/dev/null
node cli.mjs ceiling noovoleum '{"*":["*"]}' >/dev/null
node cli.mjs ceiling agrinas '{"nexus:box":["read","command"]}' >/dev/null
CLIENT=$(ADMIN_EMAIL=admin@noov.test RESOURCE=http://localhost:4000 node cli.mjs client nexus https://nexus.test/cb)
CID=$(printf '%s' "$CLIENT" | grep -o "client_id: '[^']*'" | cut -d"'" -f2)
CS=$(printf '%s' "$CLIENT" | grep -o "client_secret: '[^']*'" | cut -d"'" -f2)
node server.mjs > "${TMPDIR:-/tmp}/acl-spike-server.log" 2>&1 & SRV=$!
until curl -sf localhost:3999/healthz >/dev/null; do sleep 0.5; done
node acl-smoke.mjs "$CID" "$CS"
