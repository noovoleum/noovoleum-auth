#!/bin/bash
set -uo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients"
timeout 120 bun contract/vectors/gen.ts
cd clients/ts
timeout 120 bun install
timeout 120 bun test
rc=$?
timeout 120 bun run build || rc=$?
printf 'TS_EXIT=%s\n' "$rc"
exit "$rc"
