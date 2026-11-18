#!/usr/bin/env bash
# CI-only tool bootstrap. Archives are verified before extraction; no setup actions.
set -euo pipefail
: "${RUNNER_TEMP:?GitHub runner required}" "${GITHUB_PATH:?GitHub runner required}"
[[ $(uname -m) == x86_64 ]]
root="$RUNNER_TEMP/auth-tools"
mkdir -p "$root/bin"
fetch() {
  local url=$1 hash=$2 file=$3
  curl --fail --silent --show-error --location --retry 3 --max-time 120 "$url" -o "$root/$file"
  printf '%s  %s\n' "$hash" "$root/$file" | sha256sum --check --strict
}
for tool in "$@"; do
  case "$tool" in
    bun)
      fetch https://github.com/oven-sh/bun/releases/download/bun-v1.4.4/bun-linux-x64.zip bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c bun.zip
      unzip -qo "$root/bun.zip" -d "$root"
      cp "$root/bun-linux-x64/bun" "$root/bin/bun"
      ;;
    node)
      fetch https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-x64.tar.xz fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6 node.tar.xz
      tar -xJf "$root/node.tar.xz" -C "$root" node-v24.21.0-linux-x64/bin/node
      cp "$root/node-v24.21.0-linux-x64/bin/node" "$root/bin/node"
      ;;
    npm)
      # npm bundled in the already-verified node archive (npm 11.19 — trusted publishing needs >=11.5.1). List after node.
      [[ -x "$root/bin/node" ]] || { echo "npm requires node first" >&2; exit 1; }
      tar -xJf "$root/node.tar.xz" -C "$root" node-v24.21.0-linux-x64/lib/node_modules/npm
      printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$root/bin/node" "$root/node-v24.21.0-linux-x64/lib/node_modules/npm/bin/npm-cli.js" > "$root/bin/npm"
      chmod +x "$root/bin/npm"
      ;;
    go)
      fetch https://go.dev/dl/go1.25.0.linux-amd64.tar.gz 2852af0cb20a13139b3448992e69b868e50ed0f8a1e5940ee1de9e19a123b613 go.tar.gz
      tar -xzf "$root/go.tar.gz" -C "$root"
      printf '%s\n' "$root/go/bin" >> "$GITHUB_PATH"
      ;;
    actionlint)
      fetch https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz 8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 actionlint.tar.gz
      tar -xzf "$root/actionlint.tar.gz" -C "$root/bin" actionlint
      ;;
    gitleaks)
      fetch https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb gitleaks.tar.gz
      tar -xzf "$root/gitleaks.tar.gz" -C "$root/bin" gitleaks
      ;;
    *) echo "unknown tool: $tool" >&2; exit 1 ;;
  esac
done
printf '%s\n' "$root/bin" >> "$GITHUB_PATH"
