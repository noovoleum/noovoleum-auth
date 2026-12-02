#!/bin/bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients"
# Reuse the CI bootstrap so the builder and container use the same Bun release.
export RUNNER_TEMP="$HOME/.cache/noov-auth-repo-gate"
export GITHUB_PATH="$RUNNER_TEMP/tool-paths"
mkdir -p "$RUNNER_TEMP"
: > "$GITHUB_PATH"
bash contract/build/ci-tools.sh bun
export PATH="$RUNNER_TEMP/auth-tools/bin:$PATH"
timeout 180 bun install --frozen-lockfile
timeout 180 bun run typecheck
timeout 180 bun run build
echo REPO_GATE_PASS
