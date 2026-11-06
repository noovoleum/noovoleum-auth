#!/usr/bin/env python3
"""Fast behavioral checks of release scripts; no toolchain/network needed."""
import os
from pathlib import Path
import subprocess
import tempfile

source = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix="auth-gates-", dir=os.environ.get("TMPDIR")) as tmp:
    home = Path(tmp)
    root = home / "ws/noov-auth-clients"
    scripts = root / "contract/build"
    scripts.mkdir(parents=True)
    (root / "contract/vectors").mkdir()
    (root / "contract/vectors/check.py").write_text("# Coverage is exercised by CI; this probe checks shell failure propagation.\n", encoding="utf-8")
    vector = root / "contract/vectors/vector.json"
    (root / "clients/ts").mkdir(parents=True)
    (root / "clients/go").mkdir(parents=True)
    bin_dir = home / ".local/bin"
    bin_dir.mkdir(parents=True)
    for name in ("clients-gate.sh", "go-gate.sh", "final-gate.sh"):
        (scripts / name).write_text((source / name).read_text(encoding="utf-8"), encoding="utf-8")
    fake = '#!/bin/bash\nprintf "%s %s\\n" "${0##*/}" "$*" >> "$HOME/calls"\ncase "${0##*/}:$*" in\n "bun:contract/vectors/gen.ts") [ "$FAIL_STAGE" != vectors ] || exit 42; [ "$FAIL_STAGE" != stale ] || printf changed > contract/vectors/vector.json;;\n "bun:install"*) [ "$FAIL_STAGE" != install ] || exit 43;;\n "go:mod tidy") [ "$FAIL_STAGE" != tidy ] || exit 44;;\nesac\n'
    for name in ("bun", "go", "gofmt"):
        p = bin_dir / name
        p.write_text(fake, encoding="utf-8")
        p.chmod(0o755)
    failures = []
    for stage, script in (("vectors", "clients-gate.sh"), ("install", "clients-gate.sh"), ("tidy", "go-gate.sh"), ("stale", "final-gate.sh"), ("ok", "final-gate.sh")):
        vector.write_text("original", encoding="utf-8")
        calls = home / "calls"
        calls.write_text("", encoding="utf-8")
        result = subprocess.run(["bash", str(scripts / script)], env={**os.environ, "HOME": str(home), "FAIL_STAGE": stage}, capture_output=True, text=True)
        trace = calls.read_text(encoding="utf-8")
        good = result.returncode == 0 if stage == "ok" else result.returncode != 0
        if stage in ("vectors", "install", "tidy"):
            good = good and "bun test" not in trace and "go test" not in trace
        print(f"{stage}: {'PASS' if good else 'FAIL'} (exit={result.returncode})")
        if not good:
            failures.append(stage)
    assert not failures, f"unsafe gates: {failures}"
