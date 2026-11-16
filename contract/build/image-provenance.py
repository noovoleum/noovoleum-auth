#!/usr/bin/env python3
"""Attempt-bound v2 publication receipt and exact two-child index readback."""
import json
import os
from pathlib import Path
import re
import sys

IMAGE = 'ghcr.io/noovoleum/noovoleum-auth'
SOURCE = 'https://github.com/noovoleum/noovoleum-auth'


def digest(value):
    assert isinstance(value, str) and re.fullmatch(r'sha256:[0-9a-f]{64}', value), 'invalid digest'
    return value


def receipt(env, metadata):
    assert env['GITHUB_REPOSITORY'] == 'noovoleum/noovoleum-auth'
    assert env['GITHUB_EVENT_NAME'] == 'push' and env['GITHUB_REF'] == 'refs/heads/dev'
    sha = env['GITHUB_SHA']
    assert re.fullmatch(r'[0-9a-f]{40}', sha)
    for key in ('GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'):
        assert re.fullmatch(r'[1-9][0-9]*', env[key])
    return {'schema': 1, 'repository': env['GITHUB_REPOSITORY'],
            'workflow': '.github/workflows/image.yml', 'event': 'push',
            'source_ref': env['GITHUB_REF'], 'source_sha': sha, 'image': IMAGE,
            'image_digest': digest(metadata['containerimage.digest']),
            'platforms': ['linux/amd64', 'linux/arm64'], 'ci_run_id': env['GITHUB_RUN_ID'],
            'image_run_id': env['GITHUB_RUN_ID'], 'run_attempt': env['GITHUB_RUN_ATTEMPT']}


def children(index, sha):
    assert index['annotations']['org.opencontainers.image.revision'] == sha
    assert index['annotations']['org.opencontainers.image.source'] == SOURCE
    manifests = index['manifests']
    assert len(manifests) == 2, 'attestations/extra children forbidden by v2'
    result = {}
    for child in manifests:
        platform = child['platform']
        assert platform['os'] == 'linux' and platform['architecture'] in ('amd64', 'arm64')
        name = 'linux/' + platform['architecture']
        assert name not in result, 'duplicate platform'
        result[name] = digest(child['digest'])
    assert sorted(result) == ['linux/amd64', 'linux/arm64']
    return result


if __name__ == '__main__':
    if sys.argv[1:] == ['verify-index']:
        proof = json.loads(Path('image-provenance.json').read_text())
        # Compare the receipt to THIS attempt, not merely its own self-consistency.
        assert proof == receipt(os.environ, {'containerimage.digest': proof['image_digest']})
        values = children(json.loads(Path('image-index.json').read_text()), proof['source_sha'])
        Path('image-children.txt').write_text(''.join(f'{p} {d}\n' for p, d in sorted(values.items())))
    else:
        assert not sys.argv[1:]
        proof = receipt(os.environ, json.loads(Path('image-metadata.json').read_text()))
        Path('image-provenance.json').write_text(json.dumps(proof, indent=2) + '\n')
