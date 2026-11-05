#!/bin/bash
set -uo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients" || exit $?
timeout 120 bun contract/vectors/gen.ts || exit $?
cd clients/ts || exit $?
timeout 120 bun install --frozen-lockfile || exit $?
timeout 120 bun test
rc=$?
timeout 120 bun run build || rc=$?
printf 'TS_EXIT=%s\n' "$rc"
exit "$rc"
