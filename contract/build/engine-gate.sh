#!/bin/bash
# Run ONLY on fxbuilder in a frozen, dependency-installed checkout; caller owns gate.lock.
set -euo pipefail
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$HOME/go/bin:$PATH"
: "${NODE_BIN:?pin Node 24 executable}"
: "${TMPDIR:?local temporary storage required}"
export GOTMPDIR="${GOTMPDIR:-$TMPDIR}"
for dir in "$TMPDIR" "$GOTMPDIR"; do
 mkdir -p "$dir"; findmnt -T "$(readlink -f "$dir")"
 case "$(stat -f -c %T "$dir")" in nfs*) exit 90;; esac
 [ "$(df --output=avail -B1 "$dir" | sed -n '2p')" -ge 3221225472 ] || exit 91
done
export PATH="$(dirname "$NODE_BIN"):$PATH"
node --version; bun --version; go version
[ "$(node -p 'process.versions.node.split(".")[0]')" = 24 ]
python3 - <<'PY'
from pathlib import Path
import hashlib,json
files=[p for d in ('server','shared','test','clients','contract/schema','contract/vectors','contract/build','.github/workflows') for p in Path(d).rglob('*') if p.is_file() and 'node_modules' not in p.parts and 'dist' not in p.parts]
files += [Path(p) for p in ('package.json','bun.lock','tsconfig.json') if Path(p).is_file()]
Path('engine-inputs.json').write_text(json.dumps({str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in files},indent=2)+'\n')
PY
timeout 300 bun run typecheck
timeout 300 bun run build
(cd clients/ts; timeout 180 bun run build)
(cd clients/go; test -z "$(gofmt -l .)"; timeout 180 go vet ./...)
timeout 900 bun test test/proofs.test.ts test/registry.test.ts --timeout 60000
(cd clients/ts; timeout 240 bun test 2>&1 | tee ../../engine-ts-results.log)
(cd clients/go; timeout 240 go test -count=1 -v ./... 2>&1 | tee ../../engine-go-results.log)
python3 contract/vectors/check.py engine-ts-results.log engine-go-results.log
mkdir -p contract/review/clients-logs
timeout 400 python3 contract/build/mutations.py
bun contract/vectors/gen.ts
python3 contract/schema/gen.py
python3 - <<'PY'
from pathlib import Path
import hashlib,json
before=json.loads(Path('engine-inputs.json').read_text())
changed=[p for p,h in before.items() if hashlib.sha256(Path(p).read_bytes()).hexdigest()!=h]
assert not changed,changed
print('INPUTS_UNCHANGED',len(before))
PY
actionlint .github/workflows/*.yml
echo ENGINE_GATE_PASS
