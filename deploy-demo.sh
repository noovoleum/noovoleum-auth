#!/bin/sh
# Hosted demo on Terminus: postgres container + auth (:3998) + mock apps (:4001) as systemd --user units.
# First run creates ~/.config/noov/noov-auth-demo.env (0600) with fresh secrets. Re-runnable.
set -eu
cd "$(dirname "$0")"
ENVF=$HOME/.config/noov/noov-auth-demo.env
PUB=https://noov-auth.entelechia.cloud
NODE=$HOME/.local/bin/node
rnd() { head -c 32 /dev/urandom | base64 | tr -d '/+=' | cut -c1-"$1"; }
if [ ! -f "$ENVF" ]; then
  umask 077
  cat > "$ENVF" <<EOF
DATABASE_URL=postgres://postgres:$(rnd 24)@127.0.0.1:55440/postgres
BETTER_AUTH_URL=$PUB
PUBLIC_URL=$PUB
TRUSTED_ORIGINS=$PUB
BETTER_AUTH_SECRET=$(rnd 40)
ACL_REGISTER_TOKEN=$(rnd 32)
PASSWORD=demo-$(rnd 12)
PORT=3998
MOCK_PORT=4001
AUTH_INTERNAL=http://127.0.0.1:3998
ACCESS_TOKEN_TTL=300
RESOURCES=$PUB/apps/nexus,$PUB/apps/warden,$PUB/apps/wellspring,$PUB/apps/ucoapp
EOF
fi
set -a; . "$ENVF"; set +a
PGPW=$(printf '%s' "$DATABASE_URL" | sed 's#.*postgres:\([^@]*\)@.*#\1#')
if ! docker ps -a --format '{{.Names}}' | grep -qx noov-auth-demo-pg; then
  docker run -d --name noov-auth-demo-pg --restart unless-stopped -e POSTGRES_PASSWORD="$PGPW" \
    -v noov-auth-demo-pg:/var/lib/postgresql/data -p 127.0.0.1:55440:5432 postgres:17-alpine >/dev/null
fi
until docker exec noov-auth-demo-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 1

# Accounts, orgs, ceilings, OAuth clients (only once).
if ! docker exec noov-auth-demo-pg psql -U postgres -tAc "select 1 from \"user\" where email='admin@noovoleum.test'" 2>/dev/null | grep -q 1; then
  $NODE cli.mjs user admin@noovoleum.test "Noovoleum Admin" admin >/dev/null
  $NODE cli.mjs user owner@agrinas.test "Agrinas Owner" >/dev/null
  $NODE cli.mjs user staff@agrinas.test "Agrinas Site Staff" >/dev/null
  $NODE cli.mjs user owner@bangchak.test "Bangchak Owner" >/dev/null
  $NODE cli.mjs org noovoleum Noovoleum admin@noovoleum.test >/dev/null
  $NODE cli.mjs org agrinas Agrinas owner@agrinas.test >/dev/null
  $NODE cli.mjs org bangchak Bangchak owner@bangchak.test >/dev/null
  $NODE cli.mjs member agrinas staff@agrinas.test member >/dev/null
  $NODE cli.mjs member agrinas admin@noovoleum.test admin >/dev/null
  $NODE cli.mjs member bangchak admin@noovoleum.test admin >/dev/null
  $NODE cli.mjs ceiling noovoleum '{"*":["*"]}' >/dev/null
  $NODE cli.mjs ceiling agrinas '{"nexus:box":["read","command"],"nexus:telemetry":["read"],"ucoapp:station":["read"],"wellspring:report":["read","export"],"warden:run":["read","dispatch"],"warden:invoice":["read"]}' >/dev/null
  $NODE cli.mjs ceiling bangchak '{"nexus:box":["read"],"wellspring:report":["read"]}' >/dev/null
  for app in nexus warden wellspring ucoapp; do
    OUT=$(ADMIN_EMAIL=admin@noovoleum.test RESOURCE=$PUB/apps/$app $NODE cli.mjs client "$app (demo)" "$PUB/apps/$app/cb")
    U=$(echo "$app" | tr a-z A-Z)
    printf 'CLIENT_%s_ID=%s\nCLIENT_%s_SECRET=%s\n' "$U" "$(printf '%s' "$OUT" | grep -o "client_id: '[^']*'" | cut -d"'" -f2)" \
      "$U" "$(printf '%s' "$OUT" | grep -o "client_secret: '[^']*'" | cut -d"'" -f2)" >> "$ENVF"
  done
  SEED=1
fi

UD=$HOME/.config/systemd/user
mkdir -p "$UD"
for u in auth:server.mjs mock:mock-apps.mjs; do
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
