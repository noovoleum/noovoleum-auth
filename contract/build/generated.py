#!/usr/bin/env python3
"""Capture before any generator; reject content changes, additions and removals."""
import hashlib
import json
from pathlib import Path
import sys


def hashes():
    return {str(p): hashlib.sha256(p.read_bytes()).hexdigest()
            for folder in ('contract/schema', 'contract/vectors')
            for p in sorted(Path(folder).rglob('*')) if p.is_file()}


if __name__ == '__main__':
    mode, name = sys.argv[1:]
    path = Path(name)
    if mode == 'snapshot':
        path.write_text(json.dumps(hashes(), sort_keys=True) + '\n')
    elif mode == 'verify':
        assert json.loads(path.read_text()) == hashes(), 'generated artifacts changed'
    else:
        raise SystemExit('expected snapshot or verify')
