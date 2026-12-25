#!/usr/bin/env python3
"""Bounded source-contract checks; never build, start services or call Docker."""
import ast
from pathlib import Path
import re
import subprocess
import os
import sys
import tempfile

root = Path(__file__).resolve().parents[2]


def reject(fn, *args):
    try:
        fn(*args)
    except (AssertionError, KeyError, TypeError, ValueError):
        return
    raise AssertionError('negative input accepted')


def check_workflows(ci, dev, prod):
    for text in (ci, dev, prod):
        assert 'continue-on-error' not in text
        actions = re.findall(r'uses: (\S+)', text)
        assert all(a == './.github/workflows/ci.yml' or re.fullmatch(r'actions/(checkout|upload-artifact|download-artifact|cache)@[0-9a-f]{40}', a) for a in actions)
        assert text.count('uses: actions/checkout@') == text.count('persist-credentials: false')
        assert text.count('uses: actions/checkout@') == text.count('ref: ${{ github.sha }}')
    assert ci.startswith('name: CI')
    # Whole lines at the mapping's indent (not a key shape): a quoted key, trailing comment or inline value is still seen.
    on_keys = lambda t: re.findall(r'(?m)^  (\S.*)$', t[t.index('\non:\n'):].partition('\npermissions:')[0])
    job_ids = lambda t: re.findall(r'(?m)^  (\S.*)$', t[t.index('\njobs:\n') + 7:])
    assert on_keys(ci) == ['pull_request:', 'workflow_call:', 'workflow_dispatch:'] and on_keys(dev) == ['push:', 'workflow_dispatch:'] and on_keys(prod) == ['workflow_dispatch:']
    assert 'id-token' not in ci and 'write-all' not in ci and 'secrets' not in ci.lower()  # any spelling: secrets.X, SECRETS.X, secrets['X']
    assert ci.count('\npermissions:\n  contents: read\n') == 1 and ci.count('permissions:') == 1  # no job-level grants
    assert job_ids(ci) == ['consumers:', 'server-web:', 'server-proofs:', 'e2e:', 'browser:', 'container:', 'hygiene:']
    # The journeys gate only if the job runs on every event CI does and really runs them.
    e2e = ci[ci.index('\n  e2e:\n'):ci.index('\n  browser:\n')]
    assert "\n    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n" in e2e and e2e.count('\n    if: ') == 1
    # The whole step, up to the next one (a comment does not end it): a condition above or below `run` would switch it off.
    assert re.search(r'\n      - name: Owner journeys\n        run: timeout 480 bun run e2e\n(?: *#.*\n)*      - ', e2e) and 'continue-on-error' not in e2e
    assert "        postgres: ['18']" in ci and 'fail-fast: false' in ci
    assert 'PROOFS_PG_IMAGE: postgres:${{ matrix.postgres }}' in ci
    # server-proofs shards partition the suite by test name. `rest` is the catch-all, so it must exclude exactly the
    # named shards' patterns. Each event's list is checked on its own: a shard missing from one list skips its proofs
    # on that event, because `rest` no longer runs them. Pull requests leave out `step-up` on purpose; nothing else differs.
    named = re.findall(r"matrix\.shard == '([a-z-]+)' && '(\^[^']+)'", ci)
    lists = re.search(r"shard: \$\{\{ fromJSON\(github\.event_name == 'pull_request' && '(\[\"[^]]*\])' \|\| '(\[\"[^]]*\])'\) \}\}", ci)
    required = {n for n, _ in named} | {'rest'}
    assert lists and sorted(re.findall(r'"([a-z-]+)"', lists.group(2))) == sorted(required), 'the non-pull-request shard list must hold every named shard and rest, once each'
    assert sorted(re.findall(r'"([a-z-]+)"', lists.group(1))) == sorted(required - {'step-up'}), 'the pull request shard list must hold every named shard but step-up, and rest, once each'
    rest = re.search(r"\|\| '(\^\(\?![^']+)' \}\}", ci)
    assert rest and rest.group(1) == '^' + ''.join(f'(?!{p[1:]})' for _, p in named), 'rest must exclude exactly the named shards'
    # Only a pull request may skip the proofs, and only when every changed file is on the skip list. The job skips on an
    # explicit 'false', so an output that goes missing runs the proofs.
    proofs_job = ci[ci.index('\n  server-proofs:\n'):ci.index('\n    strategy:\n')]
    assert ("    needs: [hygiene]\n    if: github.event_name != 'pull_request' || (!github.event.pull_request.draft && "
            "needs.hygiene.outputs.proofs != 'false')\n") in proofs_job, 'every run outside a pull request must run the proofs'
    scope = re.search(r"""          proofs=true
          suites=\$\(cd test && printf '%s\\n' \*\.browser\.py \| jq -Rnc '\[inputs \| rtrimstr\("\.browser\.py"\)\]'\)
          if \[ "\$GITHUB_EVENT_NAME" = pull_request \]; then
            changed=\$\(git diff --name-only --no-renames HEAD\^1 HEAD\)
            if \[ -n "\$changed" \] && \[ "\$\(grep -cvE '([^']+)' <<< "\$changed"\)" = 0 \]; then proofs=false; fi
            if \[ -n "\$changed" \] && \[ "\$\(grep -cvE '([^']+)' <<< "\$changed"\)" = 0 \]; then suites='\[\]'; fi
          fi
""", ci)
    assert scope and ci.count('proofs=false') == 1 and ci.count("suites='[]'") == 1 and ci.count('suites=') == 3, 'the proofs and the browser suites may be skipped in one place only'
    for path in ('web/src/console/main.tsx', 'packages/ui/src/index.tsx', 'test/members.browser.py'):
        assert re.search(scope.group(1), path), path + ' cannot affect the proofs'
    for path in ('server/main.ts', 'server/web/x.ts', 'shared/api.ts', 'clients/ts/src/index.ts', 'test/proofs.test.ts', 'test/saml-idp.fixture.ts',
                 'contract/build/run-proofs-parallel.ts', '.github/workflows/ci.yml', 'package.json', 'bun.lock', 'Dockerfile', 'contract/CONSOLE.md'):
        assert not re.search(scope.group(1), path), path + ' must run the proofs'
    # Browser suites: the list comes from the folder, so a new suite cannot be left out, and each one really runs.
    browser = ci[ci.index('\n  browser:\n'):ci.index('\n  container:\n')]
    assert ("    needs: [hygiene, server-web]\n    if: github.event_name != 'pull_request' || (!github.event.pull_request.draft && "
            "needs.hygiene.outputs.suites != '[]')\n") in browser, 'every run outside a pull request must run the browser suites'
    # Exact blocks: an include, an exclude, a fixed suite name or an early exit would pass without running a suite.
    assert '\n      matrix:\n        suite: ${{ fromJSON(needs.hygiene.outputs.suites) }}\n    steps:\n' in browser and """
      - name: Browser suite
        env:
          SUITE: ${{ matrix.suite }}
          AUTH_SCREENSHOTS: ${{ runner.temp }}/screenshots
        run: |
          mkdir -p "$AUTH_SCREENSHOTS"
          timeout -k 5 420 "$RUNNER_TEMP/venv/bin/python" -u "test/$SUITE.browser.py"
      # Anyone can download these. Every person, organization and address in the suites is made up; keep it that way.
      - uses: actions/upload-artifact@""" in browser
    for path in ('server/main.ts', 'clients/ts/src/index.ts', 'test/proofs.test.ts', 'e2e/stack.ts', 'Dockerfile', 'contract/routes.json'):
        assert re.search(scope.group(2), path), path + ' cannot affect the browser suites'
    for path in ('web/src/console/main.tsx', 'web/public/x.svg', 'packages/ui/src/index.tsx', 'shared/api.ts', 'test/members.browser.py', 'test/browser-requirements.txt', 'contract/build/ci-tools.sh',
                 '.github/workflows/ci.yml', 'package.json', 'bun.lock', 'vite.config.ts', 'contract/CONTRACT.md', 'contract/INTRODUCTION.md', 'clients/README.md'):
        assert not re.search(scope.group(2), path), path + ' must run the browser suites'
    assert "${{ github.workflow }}-gate-${{ github.event.pull_request.number || github.sha }}" in ci
    assert "cancel-in-progress: ${{ github.event_name == 'pull_request' }}" in ci
    assert ci.index('generated.py snapshot') < ci.index('bun install')
    # CONSOLE §5 route inventory gate: regenerate, then refuse any diff, in server-web after its install.
    routes_gate = ('      - name: Route inventory is current\n        run: |\n          set -euo pipefail\n'
                   '          bun contract/build/routes.ts\n          git ls-files --error-unmatch contract/routes.json\n          git diff --exit-code contract/routes.json\n'
                   '      - name: Typecheck full server and web\n')
    web = ci[ci.index('\n  server-web:\n'):ci.index('\n  server-proofs:\n')]
    assert web.count(routes_gate) == 1 and web.index('Install full repository') < web.index(routes_gate), 'route gate must run in server-web after its install'
    step = ci[ci.index('      - name: Route inventory is current\n'):]
    step = step[:step.index('\n      - ', 1) + 1]
    assert step + '      - name: Typecheck full server and web\n' == routes_gate, 'route inventory step must be exactly the pinned block'
    assert ci.count(routes_gate) == 1 and ci.count('contract/build/routes.ts') == 1 and ci.index('Install full repository') < ci.index(routes_gate)
    for name in ('consumers', 'server-web', 'server-proofs (${{ matrix.postgres }}, ${{ matrix.shard }})', 'e2e', 'browser (${{ matrix.suite }})', 'container (${{ matrix.arch }})', 'hygiene'):
        assert 'name: ' + name in ci
    assert re.search(r'(?m)^        include:\n          - arch: arm64\n            runner: ubuntu-24.04-arm\n', ci)
    assert 'name: Deploy dev' in dev and 'branches: [main]' in dev and 'workflow_dispatch:' in dev
    assert job_ids(dev) == ['ci:', 'publish:', 'sync-nonprod:']
    assert 'needs: [ci]' in dev and dev.count('needs: [ci]') == 1
    assert dev.index('  publish:') < dev.index('  sync-nonprod:')
    assert 'pull_request:' not in dev and 'group: deploy-dev' in dev and 'cancel-in-progress: false' in dev
    assert 'name: Deploy prod' in prod and 'workflow_dispatch:' in prod
    assert job_ids(prod) == ['validate:', 'promote:']
    assert all(trigger not in prod for trigger in ('pull_request:', '  push:'))
    assert '^[0-9a-f]{40}$' in prod and 'compare/$SHA...main' in prod
    assert "^(identical|ahead)$" in prod and 'imageTag=$SHA' in prod
    assert "vars.AUTH_PROD_ENABLED == 'true'" in prod
    assert 'environment: production' in prod and 'production target not provisioned' in prod
    for filename in ('publish.yml', 'publish-ui.yml'):
        text = (root / '.github/workflows' / filename).read_text()
        assert 'uses: ./.github/workflows/ci.yml' in text and 'contract.yml' not in text
    for filename in ('publish.yml', 'publish-ui.yml'):
        text = (root / '.github/workflows' / filename).read_text()
        assert '  verify:' in text and 'uses: ./.github/workflows/ci.yml' in text
        assert 'id-token: write' not in text.split('  npm:', 1)[0]
    assert 'id-token: write' in dev
    assert 'ACTIONS_ID_TOKEN_REQUEST_TOKEN' in prod and 'ACTIONS_ID_TOKEN_REQUEST_URL' in prod
    assert 'aws sts assume-role-with-web-identity' in prod
    # AWS keys handed to later steps are masked first, or every release prints them. Production keeps them in one step.
    mask = """          jq -er '.Credentials | .AccessKeyId, .SecretAccessKey, .SessionToken | "::add-mask::\\(.)"' <<<"$CREDS"\n"""
    assumed = dev.split('aws sts assume-role-with-web-identity')[1:]
    assert len(assumed) == 2 and all(mask in s and s.index(mask) < s.index('>> "$GITHUB_ENV"') for s in assumed)
    assert 'GITHUB_ENV' not in prod and 'GITHUB_OUTPUT' not in prod
    assert 'branches: [main]' in dev
    assert 'branches: [main]' not in ci and '  workflow_dispatch:' in ci  # manual re-fire for stalled pull_request delivery (2026-12-17 incident)
    assert '  workflow_dispatch:' in prod and 'branches:' not in prod
    assert 'needs: [publish]' in dev
    # The changelog is main's history. A shallower checkout or a missing line would ship a short or empty one, silently.
    for text in (ci[ci.index('\n  container:\n'):ci.index('\n  hygiene:\n')], dev[dev.index('\n  publish:\n'):dev.index('\n  sync-nonprod:\n')]):
        log = "          git log --first-parent -100 --format='%x1e%cI%x1f%s%x1f%b' > server/changelog.txt\n"
        assert 'fetch-depth: 100 ' in text and text.count(log) == 1 and text.index(log) < text.index('docker buildx build')
    assert 'if: (github.event_name == \'push\' || github.event_name == \'workflow_dispatch\')' in dev
    assert 'refs/heads/main' in dev
    assert 'sync-nonprod' in dev and 'values-dev.yaml' in dev
    assert 'id-token: write' in dev.split('  publish:', 1)[1]
    assert 'id-token: write' in dev.split('  sync-nonprod:', 1)[1]
    assert 'content' not in (root / '.github/workflows/ci.yml').read_text().lower() or 'contents: read' in ci
    assert 'workflow_dispatch' not in (root / '.github/workflows/publish.yml').read_text()
    assert 'workflow_dispatch' not in (root / '.github/workflows/publish-ui.yml').read_text()
    assert 'environment: npm-publish' in (root / '.github/workflows/publish-ui.yml').read_text()
    assert 'clients/ts/v*' in (root / '.github/workflows/publish.yml').read_text()
    assert 'ui/v*' in (root / '.github/workflows/publish-ui.yml').read_text()
    assert 'uses: ./.github/workflows/contract.yml' not in ci + dev + prod
    assert 'uses: ./.github/workflows/image.yml' not in ci + dev + prod
    assert 'uses: ./.github/workflows/candidate-image.yml' not in ci + dev + prod
    assert 'workflow_dispatch:' not in dev or 'branches: [main]' in dev
    assert 'concurrency:' in dev and 'group: deploy-dev' in dev and 'cancel-in-progress: false' in dev
    assert 'production target not provisioned' in prod
    assert 'vars.AUTH_PROD_ENABLED' in prod
    assert 'workflow_dispatch:' in prod
    assert 'noovoleum-auth' in dev and '307946680298' in dev
    assert 'PAT_TOKEN' in dev and 'sync-nonprod' in dev
    assert 'gh api' in prod and 'compare/$SHA...main' in prod
    assert 'sha256:' in prod and 'imageTag=$SHA' in prod
    assert 'needs: ci' not in dev and 'needs: [ci]' in dev
    guard = "    if: (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.ref == 'refs/heads/main'\n"
    assert dev.count(guard) == 2 and re.search(r'(?m)^  group: deploy-dev$', dev)
    assert '          echo "::error::production target not provisioned"\n          exit 1\n' in prod
    assert len(re.findall(r'arch\s*:', ci)) == 1
    ref_guard = '[ "$GITHUB_REF" = refs/heads/main ] || { echo "::error::dispatch from main"; exit 1; }'
    assert ref_guard in prod and prod.index(ref_guard) < prod.index('gh api "repos/')
    assert 'concurrency:\n  group: deploy-prod\n  cancel-in-progress: false\n' in prod
    assert '    timeout-minutes: 5\n' in prod and '    timeout-minutes: 15\n' in prod


SETTLED = "!document.querySelector('[data-starting-style],[data-ending-style]') && "


def check_settle_waits(suites):
    """Every literal page-wide `document.getAnimations()` predicate given to wait_for_function first waits out ui-sdk's
    enter/exit markers. Literal predicates only: a predicate built at runtime is not seen."""
    for name, text in suites.items():
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.Call) and getattr(node.func, 'attr', None) == 'wait_for_function':
                for arg in node.args[:1] + [k.value for k in node.keywords if k.arg == 'expression']:
                    s = arg.value if isinstance(arg, ast.Constant) and isinstance(arg.value, str) else ''
                    if 'document.getAnimations()' in s:
                        assert SETTLED in s and s.index(SETTLED) < s.index('document.getAnimations()'), f'{name}: settle wait ignores ui-sdk enter/exit frames'


def check_bundle_imports(file, text, skip):
    """No relative import of the web bundle names a file on the browser suites' skip list, with or without its extension."""
    for path in re.findall(r'''["'](\.\.?/[^"'?]+)''', text):
        target = Path(os.path.normpath(file.parent / path))
        if target.is_relative_to(root):
            name = target.relative_to(root).as_posix()
            assert not any(re.search(skip, name + ext) for ext in ('', '.ts', '.tsx', '/index.ts', '/index.tsx')), f'{file.name} imports {path}: take it off the browser skip list'


def main():
    ci = (root / '.github/workflows/ci.yml').read_text()
    dev = (root / '.github/workflows/deploy-dev.yml').read_text()
    prod = (root / '.github/workflows/deploy-prod.yml').read_text()
    assert not any((root / '.github/workflows' / n).exists() for n in ('contract.yml', 'image.yml', 'candidate-image.yml'))
    check_workflows(ci, dev, prod)  # valid-input control
    # Negative controls run the same validator on mutated workflows, so a weakened assertion fails here.
    reject(check_workflows, ci.replace('  pull_request:\n', '  pull_request:\n  push:\n', 1), dev, prod)
    reject(check_workflows, ci, dev.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n  pull_request:\n', 1), prod)
    reject(check_workflows, ci.replace('permissions:\n  contents: read\n', 'permissions:\n  contents: read\n  id-token: write\n', 1), dev, prod)
    reject(check_workflows, ci.replace('            runner: ubuntu-24.04-arm\n', '            runner: ubuntu-24.04-arm\n          - arch: amd64\n            runner: ubuntu-24.04\n', 1), dev, prod)
    reject(check_workflows, ci, dev.replace("github.ref == 'refs/heads/main'", 'true'), prod)
    reject(check_workflows, ci, dev, prod.replace("vars.AUTH_PROD_ENABLED == 'true'", 'true'))
    for job in ('publish', 'sync-nonprod'):  # either job alone would leak
        head, tail = dev.split(f'\n  {job}:\n', 1)
        reject(check_workflows, ci, f'{head}\n  {job}:\n' + re.sub(r'(?m)^.*::add-mask::.*\n', '', tail, count=1), prod)
    reject(check_workflows, ci.replace('  pull_request:\n', '  pull_request:\n  "push":\n', 1), dev, prod)
    reject(check_workflows, ci.replace('  pull_request:\n', '  pull_request:\n  push: {}\n', 1), dev, prod)
    reject(check_workflows, ci.replace('  hygiene:\n', '  "Deploy": # x\n    runs-on: ubuntu-latest\n  hygiene:\n', 1), dev, prod)
    reject(check_workflows, ci, dev, prod.replace('[ "$GITHUB_REF" = refs/heads/main ] || { echo "::error::dispatch from main"; exit 1; }', 'true'))
    reject(check_workflows, ci, dev, prod.replace('cancel-in-progress: false', 'cancel-in-progress: true'))
    reject(check_workflows, ci.replace('  hygiene:\n', "  hygiene:\n    env:\n      T: ${{ secrets['PAT_TOKEN'] }}\n", 1), dev, prod)
    reject(check_workflows, ci.replace('  hygiene:\n', '  hygiene:\n    permissions:\n      packages: write\n', 1), dev, prod)
    reject(check_workflows, ci.replace('          bun contract/build/routes.ts\n          git ls-files --error-unmatch contract/routes.json\n          git diff --exit-code contract/routes.json\n', '', 1), dev, prod)
    reject(check_workflows, ci.replace('          git diff --exit-code contract/routes.json\n', '', 1), dev, prod)
    # server-proofs shards: a pattern `rest` does not exclude runs its proofs twice; a list without a shard skips its
    # proofs on that event (each list is checked on its own); a pattern edited in one place only does one or the other.
    reject(check_workflows, ci.replace("(?!v3 privileged user changes require fresh password)(?!F3B platform staff)", "(?!v3 privileged user changes require fresh password)", 1), dev, prod)
    reject(check_workflows, ci.replace("'[\"platform-staff\",\"rest\"]'", "'[\"platform-staff\"]'", 1), dev, prod)
    reject(check_workflows, ci.replace("'[\"step-up\",\"platform-staff\",\"rest\"]'", "'[\"step-up\",\"rest\"]'", 1), dev, prod)
    reject(check_workflows, ci.replace("&& '^F3B platform staff'", "&& '^F3B platform xyz'", 1), dev, prod)
    # Skipping the proofs: never outside a pull request, never for a server file.
    reject(check_workflows, ci.replace("    if: github.event_name != 'pull_request' || (!github.event.pull_request.draft && needs", "    if: (!github.event.pull_request.draft && needs", 1), dev, prod)
    reject(check_workflows, ci.replace("grep -cvE '^(web|", "grep -cvE '^(web|server|", 1), dev, prod)
    reject(check_workflows, ci.replace('          proofs=true\n', '          proofs=false\n', 1), dev, prod)
    # Browser suites: never skipped outside a pull request or for a web file, listed from the folder, really run.
    reject(check_workflows, ci.replace("(!github.event.pull_request.draft && needs.hygiene.outputs.suites", "(false && needs.hygiene.outputs.suites", 1), dev, prod)
    reject(check_workflows, ci.replace("grep -cvE '^(server|", "grep -cvE '^(server|web|", 1), dev, prod)
    reject(check_workflows, ci.replace("printf '%s\\n' *.browser.py", "printf '%s\\n' account.browser.py", 1), dev, prod)
    reject(check_workflows, ci.replace('-u "test/$SUITE.browser.py"\n', '-u "test/$SUITE.browser.py" || true\n', 1), dev, prod)
    reject(check_workflows, ci.replace('          echo "server proofs:', '          suites=account\n          echo "server proofs:', 1), dev, prod)
    reject(check_workflows, ci.replace('is made up; keep it that way.\n', 'is made up; keep it that way.\n        if: false\n', 1), dev, prod)
    reject(check_workflows, ci.replace('SUITE: ${{ matrix.suite }}', 'SUITE: account', 1), dev, prod)
    reject(check_workflows, ci.replace('          timeout -k 5 420', '          exit 0\n          timeout -k 5 420', 1), dev, prod)
    reject(check_workflows, ci.replace('outputs.suites) }}\n', 'outputs.suites) }}\n        exclude: [{ suite: members }]\n', 1), dev, prod)
    reject(check_workflows, ci.replace('      - name: Browser suite\n', '      - name: Browser suite\n        if: false\n', 1), dev, prod)
    reject(check_workflows, ci.replace('run: timeout 480 bun run e2e\n', 'run: "true"\n', 1), dev, prod)
    for condition in ('if: false', 'if: failure()'):
        reject(check_workflows, ci.replace('      - name: Owner journeys\n', f'      - name: Owner journeys\n        {condition}\n', 1), dev, prod)
        reject(check_workflows, ci.replace('run: timeout 480 bun run e2e\n', f'run: timeout 480 bun run e2e\n        {condition}\n', 1), dev, prod)
        reject(check_workflows, ci.replace('      # Everything in a trace', f'      # A comment\n        {condition}\n      # Everything in a trace', 1), dev, prod)
    reject(check_workflows, ci, dev.replace('fetch-depth: 100', 'fetch-depth: 1'), prod)
    reject(check_workflows, ci, dev.replace(' > server/changelog.txt', ''), prod)
    head, tail = ci.split('\n  e2e:\n', 1)
    reject(check_workflows, head + '\n  e2e:\n' + tail.replace('    if: ', '    if: false && ', 1), dev, prod)
    gate = ci[ci.index('      - name: Route inventory is current\n'):ci.index('      - name: Build full server and web\n')]
    moved = ci.replace(gate, '', 1)
    reject(check_workflows, moved.replace('\n  container:\n', '\n' + gate.rstrip('\n') + '\n  container:\n', 1), dev, prod)
    proofs = (root / 'test/proofs.test.ts').read_text()
    # The skip list holds only while the proofs neither read a listed file nor run code that imports the UI.
    skip = re.search(r"grep -cvE '([^']+)'", ci).group(1)
    for path in re.findall(r'''\b(?:file|readFile|readFileSync)\(["'`]([^"'`$]+)["'`]''', proofs):
        assert not re.search(skip, path), f'the proofs read {path}: take it off the skip list'
    for p in [*(root / 'server').rglob('*.ts'), *(root / 'shared').rglob('*.ts'), *(root / 'test').glob('*.fixture.ts'), root / 'test/proofs.test.ts']:
        assert not re.search(r"""(?:from|import\()\s*["'][^"']*(?:/web/|packages/ui|@noovoleum/ui|@/)""", p.read_text()), f'{p.name} imports UI code the proofs may skip'
    # The browser suites' skip list holds only while the web bundle imports nothing on it.
    skip = re.search(r"grep -cvE '([^']+)' <<< \"\$changed\"\)\" = 0 \]; then suites=", ci).group(1)
    for p in [*(root / 'web').rglob('*.ts*'), *(root / 'web').rglob('*.css'), *(root / 'packages/ui/src').rglob('*.ts*'), *(root / 'shared').rglob('*.ts')]:
        check_bundle_imports(p, p.read_text(), skip)
    reject(check_bundle_imports, root / 'web/src/x.ts', 'import { a } from "../../server/acl"', skip)
    reject(check_bundle_imports, root / 'web/src/x.ts', 'import { a } from "../../test/saml-idp.fixture"', skip)  # no extension
    reject(check_bundle_imports, root / 'web/src/x.ts', 'import { a } from "../../test"', skip)  # a folder's index
    launch = next(l for l in proofs.splitlines() if 'await sh(["docker", "run"' in l)
    assert launch.count('PG_IMAGE') == 2 and 'postgres:16' not in launch
    assert 'DB_POOL_MAX: "2"' in proofs and 'listener replacement missing' in proofs
    docker = (root / 'Dockerfile').read_text()
    assert 'FROM --platform=$BUILDPLATFORM oven/bun:1.4.5@sha256:' in docker
    runtime = docker.split('FROM node:24-alpine@sha256:')[1]
    assert not re.search(r'^RUN ', runtime, re.M) and 'USER node' in runtime
    assert '/app/dist ./dist' in runtime and "find dist -name '*.node'" in docker
    for pin in re.findall(r'@sha256:([0-9a-f]+)', docker):
        assert len(pin) == 64
    for p in (root / 'contract/build').glob('*.py'):
        ast.parse(p.read_text())
    # ui-sdk keeps `data-starting-style` on a popup for one frame plus a
    # task before its transition exists, so a settle wait on getAnimations() alone passes mid-entry (44 px reads 41.8).
    suites = {p.name: p.read_text() for p in sorted((root / 'test').glob('*.browser.py'))}
    check_settle_waits(suites)  # valid-input control
    unguarded = '''page.wait_for_function("document.getAnimations().every(a => a.playState !== 'running')")\n'''
    reject(check_settle_waits, {**suites, 'mutant.py': unguarded})
    reject(check_settle_waits, {**suites, 'mutant.py': unguarded.replace('(', '(\n    ', 1)})  # the same wait, reformatted
    reject(check_settle_waits, {**suites, 'mutant.py': unguarded.replace('("', '(expression="', 1)})
    # Current tree only; never read ignored credential files or dependency/build directories.
    names = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], cwd=root).decode().split('\0')
    private_domain = re.compile(rb'(?:entelechia\.cloud|nevrlabs\.(?:group|com))', re.I)
    for name in filter(None, names):
        p = root / name
        if p.is_file():
            assert not private_domain.search(p.read_bytes()), f'personal-domain reference: {name}'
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
    audit_writers = [p.relative_to(root).as_posix() for p in sorted((root / 'server').rglob('*.ts'))
                     for _ in re.finditer(r'\binsert\s+into\s+(?:public\.)?"?acl_audit"?(?![\w])', p.read_text(), re.I)]
    assert audit_writers == ['server/audit-write.ts'], audit_writers
    print('SOURCE_CONTRACT_PASS: workflows/privacy/route-inventory gate/Python syntax; engine snapshot positive + 3 negatives; one audit writer')


if __name__ == '__main__':
    main()
