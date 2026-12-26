#!/usr/bin/env python3
"""No sentence of an internal document, and no file of a private build, is in the public web build.

Usage: public-separation.py <dist>   (the folder that holds web/ and developer/<section>/; contract/build/container-check.py
runs it on the image's dist, the Docker build could run it on its own). The internal documents are the ones
web/src/console/dev/internal-docs.ts lists. Every sentence is first looked for in the private docs build, so a marker that
no longer exists cannot pass by accident; it must then be absent from every file of dist/web, and no private file may be
a public one (the fonts and the element map's stylesheet excepted: both builds emit the same ones).
Exit 0 prints "public asset separation verified"; exit 1 names the first leak.
"""
import json
import re
import sys
from pathlib import Path

repo = Path(__file__).resolve().parents[2]
if len(sys.argv) != 2:
    sys.exit(__doc__)
dist = Path(sys.argv[1]).resolve()
internal = re.findall(r'file: "([^"]+\.md)"', (repo / "web/src/console/dev/internal-docs.ts").read_text())
if not internal:
    sys.exit("internal-docs.ts lists no document")


def sentences(path):
    """Plain sentences of a document, as the build would keep them: no code, no link target, no line markup."""
    text = re.sub(r"(?ms)^```.*?^```[^\n]*\n?", "", (repo / path).read_text())
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    lines = [re.sub(r"^\s*(?:#+|[-*+]|\d+[.)]|>|-{3,}|\*{3,})\s*", "", l).strip() for l in text.split("\n") if not l.lstrip().startswith(("|",))]
    found = []
    for paragraph in re.split(r"\n\s*\n", "\n".join(lines)):
        for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9“])", re.sub(r"\s+", " ", paragraph).strip()):
            # Inline markup, quotes and backslashes do not survive compilation as the same bytes; leave them out.
            if 40 <= len(sentence) <= 300 and not re.search(r'[*_`<>\[\]{}"\\$|]', sentence):
                found.append(sentence)
    return found


def files(section):
    """A private build's files, less the ones both builds emit on purpose: the Inter fonts and the element map's stylesheet
    (docs.css; a sentence check still covers every public file, stylesheets included)."""
    return [p for p in (dist / "developer" / section).rglob("*") if p.is_file() and p.suffix not in (".woff", ".woff2", ".css")]


private = {section: files(section) for section in ("docs", "design")}
if not private["docs"]:
    sys.exit(f"{dist}/developer/docs is empty: the private docs build is missing")
docs_build = b"\n".join(p.read_bytes() for p in private["docs"])
# A sentence that a public document says as well is public by its author's choice, not a leak.
public_sources = b"\n".join((repo / f).read_bytes() for f in re.findall(r'file: "([^"]+)"', (repo / "web/src/console/dev/docs/public.ts").read_text()))
confirmed = []
for document in internal:
    kept = []
    for sentence in sentences(document):
        literal = json.dumps(sentence, ensure_ascii=False)[1:-1].encode()
        if sentence.encode() in public_sources:
            continue
        if sentence.encode() in docs_build or literal in docs_build:
            kept.append(sentence)
    if len(kept) < min(3, len(sentences(document))):
        sys.exit(f"{document}: only {len(kept)} of its sentences are in the private docs build, so none can prove separation")
    confirmed += kept

public = [p for p in (dist / "web").rglob("*") if p.is_file()]
private_bytes = [p.read_bytes() for section in private for p in private[section]]
private_names = {p.name for section in private for p in private[section]}
for path in public:
    if path.name.endswith(".map") or path.name in private_names:
        sys.exit(f"LEAK: {path.relative_to(dist)} is a private build's file or a source map in the public build")
    data = path.read_bytes()
    if any(data == private_file for private_file in private_bytes):
        sys.exit(f"LEAK: {path.relative_to(dist)} is byte for byte a private build's file")
    for sentence in confirmed:
        if sentence.encode() in data:
            sys.exit(f"LEAK: an internal document's sentence is in {path.relative_to(dist)}: {sentence}")
print(f"public asset separation verified: {len(confirmed)} sentences from {len(internal)} internal documents, {len(public)} public files, {sum(len(v) for v in private.values())} private files")
