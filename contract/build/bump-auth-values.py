#!/usr/bin/env python3
"""Bump apps/noovoleum-auth/values-<env>.yaml to a published digest+source SHA.

Fail closed: both edits must apply exactly once against the known file shape;
any drift means manual review, never a silent rewrite.
"""
import re
import sys


def main() -> None:
    digest, source_sha, path = sys.argv[1], sys.argv[2], sys.argv[3]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        sys.exit(f"invalid digest: {digest}")
    if not re.fullmatch(r"[0-9a-f]{40}", source_sha):
        sys.exit(f"invalid source sha: {source_sha}")
    text = open(path, encoding="utf-8").read()
    text, n_digest = re.subn(r"(?m)^  digest: sha256:[0-9a-f]{64}$", f"  digest: {digest}", text)
    text, n_sha = re.subn(r"(?m)^sourceSha: [0-9a-f]{40}$", f"sourceSha: {source_sha}", text)
    if n_digest != 1 or n_sha != 1:
        sys.exit(f"values shape drifted (digest edits={n_digest}, sourceSha edits={n_sha}); manual review required")
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"bumped {path} -> {digest} (source {source_sha})")


if __name__ == "__main__":
    main()
