#!/bin/bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients"
bash contract/build/clients-gate.sh > "$HOME/ws/noov-auth-clients-ts-final.log" 2>&1
bash contract/build/go-gate.sh > "$HOME/ws/noov-auth-clients-go-final.log" 2>&1
python3 contract/vectors/check.py "$HOME/ws/noov-auth-clients-ts-final.log" "$HOME/ws/noov-auth-clients-go-final.log" > "$HOME/ws/noov-auth-clients-manifest-final.log"
sha256sum contract/vectors/*.json > "$HOME/ws/noov-auth-clients-before.sha"
bun contract/vectors/gen.ts
sha256sum contract/vectors/*.json > "$HOME/ws/noov-auth-clients-after.sha"
diff "$HOME/ws/noov-auth-clients-before.sha" "$HOME/ws/noov-auth-clients-after.sha"
cd clients/go
timeout 120 go vet ./...
echo FINAL_GATE_PASS
