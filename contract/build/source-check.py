#!/usr/bin/env python3
"""Bounded source-contract checks; never build, start services or call Docker."""
import ast
import copy
from pathlib import Path
import re
import runpy
import subprocess
import json
import os
import sys
import tempfile

root = Path(__file__).resolve().parents[2]


def reject(fn, *args):
    try:
        fn(*args)
    except (AssertionError, KeyError, TypeError):
        return
    raise AssertionError('negative input accepted')


def main():
    contract = (root / '.github/workflows/contract.yml').read_text()
    image = (root / '.github/workflows/image.yml').read_text()
    candidate = (root / '.github/workflows/candidate-image.yml').read_text()
    for text in (contract, image, candidate):
        assert 'continue-on-error' not in text
        actions = re.findall(r'uses: (\S+)', text)
        assert all(a == './.github/workflows/contract.yml' or re.fullmatch(r'actions/(checkout|upload-artifact)@[0-9a-f]{40}', a) for a in actions)
        assert text.count('uses: actions/checkout@') == text.count('persist-credentials: false')
        assert text.count('uses: actions/checkout@') == text.count('ref: ${{ github.sha }}')
    assert 'branches: [main]' in contract and 'workflow_call:' in contract and 'pull_request:' in contract
    assert re.search(r"(?m)^        postgres: \['18'\]$", contract) and 'fail-fast: false' in contract
    assert 'PROOFS_PG_IMAGE: postgres:${{ matrix.postgres }}' in contract
    assert "${{ github.workflow }}-gate-${{ github.event.pull_request.number || github.sha }}" in contract
    assert "cancel-in-progress: ${{ github.event_name == 'pull_request' }}" in contract
    assert contract.index('generated.py snapshot') < contract.index('bun install')
    for name in ('consumers', 'server-web', 'server-proofs (${{ matrix.postgres }}, ${{ matrix.shard }})', 'container (${{ matrix.arch }})', 'hygiene'):
        assert 'name: ' + name in contract
    # QA EKS is arm64-only: the container matrix must be exactly the one native arm64 entry.
    assert '        include:\n          - arch: arm64\n            runner: ubuntu-24.04-arm\n    steps:' in contract
    assert image.count('packages: write') == 1 and image.index('packages: write') > image.index('  image:')
    assert 'branches: [dev]' in image and all(s not in image for s in ('workflow_dispatch:', 'pull_request:', 'tags:'))
    assert 'needs: verify' in image and "needs.verify.result == 'success'" in image
    assert '--provenance=false --sbom=false' in image
    assert 'overwrite: true' in image and 'if-no-files-found: error' in image
    assert 'group: image-${{ github.sha }}' in image and 'cancel-in-progress: false' in image
    assert '--tag "$IMAGE:sha-$SOURCE_SHA"' in image
    # Candidate images exist only for pre-merge QA migration: dispatch-only, never main, after the full gate.
    assert 'workflow_dispatch:' in candidate and all(s not in candidate for s in ('push:', 'pull_request:', 'tags:'))
    assert "needs.verify.result == 'success'" in candidate and "github.ref != 'refs/heads/main'" in candidate
    assert '"$REPO:candidate-$GITHUB_SHA"' in candidate and candidate.count('id-token: write') == 2
    assert '--platform linux/arm64 "$IMAGE@$DIGEST" node' in image
    proofs = (root / 'test/proofs.test.ts').read_text()
    launch = next(l for l in proofs.splitlines() if 'await sh(["docker", "run"' in l)
    assert launch.count('PG_IMAGE') == 2 and 'postgres:16' not in launch
    assert 'DB_POOL_MAX: "2"' in proofs and 'listener replacement missing' in proofs
    docker = (root / 'Dockerfile').read_text()
    assert 'FROM --platform=$BUILDPLATFORM oven/bun:1.4.4@sha256:' in docker
    runtime = docker.split('FROM node:24-alpine@sha256:')[1]
    assert not re.search(r'^RUN ', runtime, re.M) and 'USER node' in runtime
    assert '/app/dist ./dist' in runtime and "find dist -name '*.node'" in docker
    for pin in re.findall(r'@sha256:([0-9a-f]+)', docker):
        assert len(pin) == 64
    for p in (root / 'contract/build').glob('*.py'):
        ast.parse(p.read_text())
    # Current tree only; never read ignored credential files or dependency/build directories.
    names = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=root).decode().split('\0')
    private_domain = re.compile(rb'(?:entelechia\.cloud|nevrlabs\.(?:group|com))', re.I)
    for name in filter(None, names):
        p = root / name
        if p.is_file():
            assert not private_domain.search(p.read_bytes()), f'personal-domain reference: {name}'
    module = runpy.run_path(str(root / 'contract/build/image-provenance.py'))
    receipt, children = module['receipt'], module['children']
    env = {'GITHUB_REPOSITORY': 'noovoleum/noovoleum-auth', 'GITHUB_EVENT_NAME': 'push',
           'GITHUB_REF': 'refs/heads/dev', 'GITHUB_SHA': 'a' * 40, 'GITHUB_RUN_ID': '123', 'GITHUB_RUN_ATTEMPT': '2'}
    metadata = {'containerimage.digest': 'sha256:' + 'b' * 64}
    proof = receipt(env, metadata)
    assert set(proof) == {'schema', 'repository', 'workflow', 'event', 'source_ref', 'source_sha', 'image', 'image_digest', 'platforms', 'ci_run_id', 'image_run_id', 'run_attempt'}
    assert proof['ci_run_id'] == proof['image_run_id'] == '123' and proof['run_attempt'] == '2'
    for key, bad in [('GITHUB_REPOSITORY', 'foreign/repo'), ('GITHUB_EVENT_NAME', 'pull_request'), ('GITHUB_REF', 'refs/heads/main'), ('GITHUB_SHA', 'A' * 40), ('GITHUB_RUN_ID', '0'), ('GITHUB_RUN_ATTEMPT', '')]:
        reject(receipt, {**env, key: bad}, metadata)
    reject(receipt, env, {'containerimage.digest': 'sha256:bad'})
    index = {'annotations': {'org.opencontainers.image.revision': env['GITHUB_SHA'], 'org.opencontainers.image.source': module['SOURCE']},
             'manifests': [{'platform': {'os': 'linux', 'architecture': arch}, 'digest': 'sha256:' + value * 64} for arch, value in [('amd64', 'c'), ('arm64', 'd')]]}
    assert list(children(index, env['GITHUB_SHA'])) == ['linux/amd64', 'linux/arm64']
    for variant in ('extra', 'missing', 'duplicate', 'foreign', 'revision', 'source'):
        bad = copy.deepcopy(index)
        if variant == 'extra': bad['manifests'].append(copy.deepcopy(bad['manifests'][0]))
        if variant == 'missing': bad['manifests'].pop()
        if variant == 'duplicate': bad['manifests'][1]['platform']['architecture'] = 'amd64'
        if variant == 'foreign': bad['manifests'][1]['platform']['os'] = 'windows'
        if variant == 'revision': bad['annotations']['org.opencontainers.image.revision'] = 'e' * 40
        if variant == 'source': bad['annotations']['org.opencontainers.image.source'] = 'foreign'
        reject(children, bad, env['GITHUB_SHA'])
    # Exercise the real receipt entrypoint with stdlib fixture files, including stale-attempt refusal.
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as tmp:
        work = Path(tmp)
        (work / 'image-metadata.json').write_text(json.dumps(metadata))
        (work / 'image-index.json').write_text(json.dumps(index))
        command = [sys.executable, str(root / 'contract/build/image-provenance.py')]
        subprocess.run(command, cwd=work, env={**os.environ, **env}, check=True, timeout=5)
        assert json.loads((work / 'image-provenance.json').read_text()) == proof
        subprocess.run(command + ['verify-index'], cwd=work, env={**os.environ, **env}, check=True, timeout=5)
        assert (work / 'image-children.txt').read_text().count('\n') == 2
        stale = subprocess.run(command + ['verify-index'], cwd=work,
                               env={**os.environ, **env, 'GITHUB_RUN_ATTEMPT': '3'},
                               capture_output=True, timeout=5)
        assert stale.returncode != 0, 'previous-attempt artifact accepted'
    # Exercise the actual engine snapshot CLI with additions/removals/modifications.
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as tmp:
        work = Path(tmp)
        (work / 'server').mkdir()
        original = work / 'server/input.ts'
        original.write_text('baseline')
        command = [sys.executable, str(root / 'contract/build/engine-inputs.py')]
        subprocess.run(command + ['snapshot', 'before.json'], cwd=work, check=True, timeout=5)
        subprocess.run(command + ['verify', 'before.json'], cwd=work, check=True, timeout=5)
        added = work / 'server/added.ts'
        for mutation in ('add', 'modify', 'remove'):
            original.write_text('baseline')
            if mutation == 'add':
                added.write_text('added')
            elif mutation == 'modify':
                original.write_text('modified')
            else:
                original.unlink()
            result = subprocess.run(command + ['verify', 'before.json'], cwd=work, capture_output=True, timeout=5)
            assert result.returncode != 0, mutation + ' escaped snapshot'
            added.unlink(missing_ok=True)
    container_source = (root / 'contract/build/container-check.py').read_text()
    assert "'pg_isready', '-h', '127.0.0.1'" in container_source
    assert 'const PROOF_TMP = resolve(process.env.TMPDIR ?? tmpdir())' in proofs
    assert '${PROOF_TMP}/noov-registry-' in proofs and '${PROOF_TMP}/noov-engine-live-' in proofs
    # Verify generator baseline shape without invoking generators or mutating source.
    generated = runpy.run_path(str(root / 'contract/build/generated.py'))['hashes']
    before = generated()
    assert before and all(re.fullmatch('[0-9a-f]{64}', h) for h in before.values())
    print('SOURCE_CONTRACT_PASS: workflow/interface/privacy/Python syntax; receipt 1 positive + 7 negatives; index 1 positive + 6 negatives')


if __name__ == '__main__':
    main()
