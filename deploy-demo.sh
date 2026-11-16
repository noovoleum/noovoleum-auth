#!/usr/bin/env bash
# Hosted demo on Terminus: postgres container + auth (:3998) + mock apps (:4001) as systemd --user units.
# First run creates ~/.config/noov/noov-auth-demo.env (0600) with fresh secrets. Re-runnable.
set -eu
cd "$(dirname "$0")"
ENVF=$HOME/.config/noov/noov-auth-demo.env
PUB=${PUBLIC_URL:-} # Historical operator-only bootstrap; never infer a deployment origin.
NODE=$HOME/.local/bin/node
rnd() { head -c 32 /dev/urandom | base64 | tr -d '/+=' | cut -c1-"$1"; }
if [ ! -f "$ENVF" ]; then
  : "${PUB:?Set PUBLIC_URL explicitly for a new historical demo; company target is not live}"
  umask 077
  cat > "$ENVF" <<EOF
DATABASE_URL=postgres://postgres:$(rnd 24)@127.0.0.1:55440/postgres
BETTER_AUTH_URL=$PUB
PUBLIC_URL=$PUB
TRUSTED_ORIGINS=$PUB
BETTER_AUTH_SECRET=$(rnd 40)
PASSWORD=demo-$(rnd 12)
PORT=3998
MOCK_PORT=4001
AUTH_INTERNAL=http://127.0.0.1:3998
ACCESS_TOKEN_TTL=300
RESOURCES=$PUB/apps/nexus,$PUB/apps/warden,$PUB/apps/wellspring,$PUB/apps/ucoapp
ALLOW_DB_OWNER=1
EOF
fi
# ponytail: demo runs as the postgres owner (ALLOW_DB_OWNER=1); production uses APP_DB_ROLE + RUN_MIGRATIONS=0.
grep -q "^ALLOW_DB_OWNER=" "$ENVF" || echo ALLOW_DB_OWNER=1 >> "$ENVF"
set -a; . "$ENVF"; set +a
PUB=$PUBLIC_URL # Existing runtime origin wins; do not migrate its issuer.
PGPW=$(printf '%s' "$DATABASE_URL" | sed 's#.*postgres:\([^@]*\)@.*#\1#')
if ! docker ps -a --format '{{.Names}}' | grep -qx noov-auth-demo-pg; then
  docker run -d --name noov-auth-demo-pg --restart unless-stopped -e POSTGRES_PASSWORD="$PGPW" \
    -v noov-auth-demo-pg:/var/lib/postgresql/data -p 127.0.0.1:55440:5432 postgres:17-alpine >/dev/null
fi
until docker exec noov-auth-demo-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 1

# Accounts, orgs, ceilings, OAuth clients (only once).
if ! docker exec noov-auth-demo-pg psql -U postgres -tAc "select 1 from \"user\" where email='admin@noovoleum.test'" 2>/dev/null | grep -q 1; then
  $NODE dist/server/server/cli.js user admin@noovoleum.test "Noovoleum Admin" admin >/dev/null
  $NODE dist/server/server/cli.js user owner@agrinas.test "Agrinas Owner" >/dev/null
  $NODE dist/server/server/cli.js user staff@agrinas.test "Agrinas Site Staff" >/dev/null
  $NODE dist/server/server/cli.js user owner@bangchak.test "Bangchak Owner" >/dev/null
  $NODE dist/server/server/cli.js org noovoleum Noovoleum admin@noovoleum.test --platform >/dev/null
  $NODE dist/server/server/cli.js org agrinas Agrinas owner@agrinas.test >/dev/null
  $NODE dist/server/server/cli.js org bangchak Bangchak owner@bangchak.test >/dev/null
  $NODE dist/server/server/cli.js member agrinas staff@agrinas.test member >/dev/null
  $NODE dist/server/server/cli.js member agrinas admin@noovoleum.test admin >/dev/null
  $NODE dist/server/server/cli.js member bangchak admin@noovoleum.test admin >/dev/null
  $NODE dist/server/server/cli.js ceiling noovoleum '{"*":["*"]}' >/dev/null
  $NODE dist/server/server/cli.js ceiling agrinas '{"nexus:box":["read","command"],"nexus:telemetry":["read"],"ucoapp:station":["read"],"wellspring:report":["read","export"],"warden:run":["read","dispatch"],"warden:invoice":["read"]}' >/dev/null
  $NODE dist/server/server/cli.js ceiling bangchak '{"nexus:box":["read"],"wellspring:report":["read"]}' >/dev/null
  for app in nexus warden wellspring ucoapp; do
    # §8.0: one app = one confidential client (login + machine scopes apps:register, decisions); secret shown once.
    OUT=$(ADMIN_EMAIL=admin@noovoleum.test $NODE dist/server/server/cli.js app create "$app" --audience "$PUB/apps/$app" --redirect "$PUB/apps/$app/cb")
    U=$(echo "$app" | tr a-z A-Z)
    J='const o=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(o.client_id+" "+o.client_secret)'
    read -r CID CSEC < <(printf '%s' "$OUT" | tail -1 | $NODE -e "$J"; echo) # trailing newline: read exits 1 at EOF under set -e
    printf 'CLIENT_%s_ID=%s\nCLIENT_%s_SECRET=%s\n' "$U" "$CID" "$U" "$CSEC" >> "$ENVF"
  done
  SEED=1
fi
# Upgrade path for pre-pin databases (N1): pin the existing platform org; same id again is a no-op.
$NODE dist/server/server/cli.js platform noovoleum >/dev/null

UD=$HOME/.config/systemd/user
mkdir -p "$UD"
for u in auth:dist/server/server/main.js mock:dist/server/demo/bff.js; do
  n=${u%%:*}; f=${u#*:}
  cat > "$UD/noov-auth-demo-$n.service" <<EOF
[Unit]
Description=noovoleum-auth demo ($n)
After=network-online.target
[Service]
WorkingDirectory=$PWD
EnvironmentFile=$ENVF
ExecStart=$NODE $f
Restart=on-failure
RestartSec=3
MemoryMax=300M
[Install]
WantedBy=default.target
EOF
done
systemctl --user daemon-reload
systemctl --user enable --now noov-auth-demo-auth.service noov-auth-demo-mock.service >/dev/null 2>&1
systemctl --user restart noov-auth-demo-auth.service; sleep 2; systemctl --user restart noov-auth-demo-mock.service
until curl -sf 127.0.0.1:3998/healthz >/dev/null; do sleep 1; done
until journalctl --user -u noov-auth-demo-mock -n 20 --no-pager | grep -q "registered ucoapp"; do sleep 1; done
if [ "${SEED:-}" = 1 ]; then $NODE seed-demo.mjs; fi
echo "up: $PUB"
