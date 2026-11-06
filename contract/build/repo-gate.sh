#!/bin/bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients"
# Isolated newer Bun: root lockfile v2 is not readable by the host's Bun 1.3.5.
mkdir -p "$HOME/.cache/noov-clients-bun"
if [ ! -x "$HOME/.cache/noov-clients-bun/package/bin/bun" ]; then
 timeout 120 curl -fLsS https://registry.npmjs.org/@oven/bun-linux-x64/-/bun-linux-x64-1.4.4.tgz -o "$HOME/.cache/noov-clients-bun/bun.tgz"
 tar -xzf "$HOME/.cache/noov-clients-bun/bun.tgz" -C "$HOME/.cache/noov-clients-bun"
fi
export PATH="$HOME/.cache/noov-clients-bun/package/bin:$PATH"
timeout 180 bun install --frozen-lockfile
timeout 180 bun run typecheck
timeout 180 bun run build
echo REPO_GATE_PASS
