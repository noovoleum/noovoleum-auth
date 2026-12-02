#!/usr/bin/env python3
"""Identical input enumeration before and after the engine gate."""
import hashlib
import json
from pathlib import Path
import sys


def snapshot():
    files = [p for d in ('server', 'shared', 'test', 'clients', 'contract/schema',
                         'contract/vectors', 'contract/build', '.github/workflows')
             for p in Path(d).rglob('*') if p.is_file()
             and 'node_modules' not in p.parts and 'dist' not in p.parts]
    files += [Path(p) for p in ('package.json', 'bun.lock', 'tsconfig.json') if Path(p).is_file()]
    return {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(files)}


if __name__ == '__main__':
    mode, name = sys.argv[1:]
    if mode == 'snapshot':
        Path(name).write_text(json.dumps(snapshot(), indent=2) + '\n')
    elif mode == 'verify':
        before = json.loads(Path(name).read_text())
        after = snapshot()
        changed = sorted(p for p in before.keys() | after.keys() if before.get(p) != after.get(p))
        assert not changed, changed
        print('INPUTS_UNCHANGED', len(before))
    else:
        raise SystemExit('expected snapshot or verify')
