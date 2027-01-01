#!/usr/bin/env python3
"""CI-only image acceptance. No source/dependencies are mounted into the container."""
import base64
import json
import hashlib
import re
import secrets
import struct
import zlib
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error
import urllib.parse
from pathlib import Path


def run(*args, **kwargs):
    try:
        return subprocess.check_output(args, text=True, timeout=60, **kwargs).strip()
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        # Docker arguments can contain fixture credentials; never put them in CI tracebacks.
        raise RuntimeError(f'{args[0]} {args[1]} failed ({type(error).__name__})') from None


def check_console(base, origin, app):
    credentials = {'email': 'owner@image-fixture.test', 'password': secrets.token_urlsafe(24)}
    status = run('docker', 'exec', '-i', app, 'node', '-e',
                 'const body = require("node:fs").readFileSync(0);'
                 'fetch("http://127.0.0.1/v1/setup", {method:"POST", body, '
                 'headers:{origin:"http://127.0.0.1", "content-type":"application/json"}})'
                 '.then(r => console.log(r.status))',
                 input=json.dumps({**credentials, 'name': 'Image Fixture Owner'}))
    assert status == '201', f'fixture setup returned {status}'

    def request(path, status, method='GET', data=None, cookie='', mime='application/json'):
        body = json.dumps(data).encode() if isinstance(data, dict) else data
        headers = {'Host': urllib.parse.urlsplit(origin).netloc, 'Origin': origin, 'Content-Type': mime,
                   **({'Cookie': cookie} if cookie else {})}
        try:
            response = urllib.request.urlopen(urllib.request.Request(base + path, body, headers, method=method), timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            assert response.status == status, f'{method} {path}: expected {status}, got {response.status}'
            return response.headers, response.read()

    headers, _ = request('/api/auth/sign-in/email', 200, 'POST', credentials)
    cookie = '; '.join(value.split(';', 1)[0] for value in headers.get_all('Set-Cookie', []))
    assert cookie, 'fixture sign-in sent no cookie'
    # App creation is a step-up critical action: a session without a fresh code is refused, and this mail-less
    # image has no step-up path (no SES sender, no enrolled authenticator). The refusal is the shipped contract;
    # provision the fixture app through the operator CLI instead, then exercise the session-gated icon flow.
    request('/v1/engine/apps/image-fixture', 403, 'POST', {'audience': 'https://image-fixture.test'}, cookie)
    # The refusal must be the step-up gate itself, not some other 403: decode the problem body and pin the code.
    _, refused = request('/v1/engine/apps/image-fixture', 403, 'POST', {'audience': 'https://image-fixture.test'}, cookie)
    assert json.loads(refused)['code'] == 'step_up_required', refused[:200]
    created = run('docker', 'exec', '-e', 'ADMIN_EMAIL=' + credentials['email'],
                  '-e', 'PASSWORD=' + credentials['password'], app, 'node', 'dist/server/server/cli.js',
                  'app', 'create', 'image-fixture', '--audience', 'https://image-fixture.test')
    assert json.loads(created)['app'] == 'image-fixture'

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    def image(width, pixel):
        return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, 1, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(b'\x00' + pixel * width)) + chunk(b'IEND', b''))

    icon = '/v1/engine/apps/image-fixture/icon'
    pixel = bytes((10, 89, 20, 255))
    request(icon, 400, 'PUT', b'not a PNG', cookie, 'image/png')
    request(icon, 400, 'PUT', image(257, pixel), cookie, 'image/png')
    request(icon, 413, 'PUT', b'\x00' * (256 * 1024 + 1), cookie, 'image/png')
    request(icon, 200, 'PUT', image(1, pixel), cookie, 'image/png')
    headers, encoded = request(icon, 200, cookie=cookie)
    assert headers.get_content_type() == 'image/png'
    assert headers['Cache-Control'] == 'private, no-store'
    assert encoded.startswith(b'\x89PNG\r\n\x1a\n') and struct.unpack_from('>II', encoded, 16) == (1, 1)
    idat = bytearray()
    offset = 8
    while offset + 12 <= len(encoded):
        size, kind = struct.unpack_from('>I4s', encoded, offset)
        if kind == b'IDAT':
            idat.extend(encoded[offset + 8:offset + 8 + size])
        offset += 12 + size
    assert zlib.decompress(idat)[1:] == pixel, 'packaged encoder changed pixel data'
    request(icon, 200, 'DELETE', cookie=cookie)
    request(icon, 404, cookie=cookie)

    design = '/v1/developer/design/'
    _, page = request(design + 'index.html', 200, cookie=cookie)
    asset = re.search(rb'\bsrc="\./(assets/[^" ]+\.js)"', page)
    assert asset, 'packaged playground has no relative script'
    asset_path = design + asset[1].decode('ascii')
    request(asset_path, 401)
    headers, script = request(asset_path, 200, cookie=cookie)
    assert headers.get_content_type() == 'text/javascript' and headers['Cache-Control'] == 'private, no-store'
    playground_marker = 'Find a section'
    assert playground_marker.encode() in script
    request('/v1/developer/docs', 404)  # the text route is gone; the documents are a private build now
    docs = '/v1/developer/docs/'
    request(docs + 'index.html', 401)
    headers, page = request(docs + 'index.html', 200, cookie=cookie)
    assert headers.get_content_type() == 'text/html' and headers['Cache-Control'] == 'private, no-store'
    docs_asset = docs + re.search(rb'\bsrc="\./(assets/[^" ]+\.js)"', page)[1].decode('ascii')
    request(docs_asset, 401)
    headers, script = request(docs_asset, 200, cookie=cookie)
    assert headers.get_content_type() == 'text/javascript' and headers['Cache-Control'] == 'private, no-store'
    # No sentence of an internal document is in the public build, and no private file is a public one (the same
    # check runs on a built tree: python3 contract/build/public-separation.py dist).
    with tempfile.TemporaryDirectory() as folder:
        run('docker', 'cp', f'{app}:/app/dist', folder)
        separated = run(sys.executable, str(Path(__file__).with_name('public-separation.py')), f'{folder}/dist')
    assert separated.startswith('public asset separation verified: '), separated


def check_runner(image, platform, suffix):
    # The signing key stays outside the runner. Test the bundled child with no network or source tree.
    pem = run('openssl', 'genpkey', '-algorithm', 'Ed25519') + '\n'
    public = run('openssl', 'pkey', '-pubout', input=pem)
    name = 'auth-ci-runner-' + suffix
    try:
        run('docker', 'run', '-d', '--rm', '--platform', platform, '--name', name, '--network', 'none',
            '--read-only', '-e', 'SCRIPT_RUNNER_PUBLIC_KEY=' + public, image, 'node', 'dist/server/server/runner.js')
        line = json.dumps({'source': 'return 6 * 7'})
        stamp, nonce = str(int(time.time() * 1000)), secrets.token_hex(16)
        message = '\n'.join(['noov-script-run-v1', stamp, nonce, hashlib.sha256(line.encode()).hexdigest()])
        with tempfile.TemporaryDirectory() as folder:
            payload = Path(folder) / 'message'
            payload.write_text(message)
            sig = subprocess.check_output(['openssl', 'pkeyutl', '-sign', '-rawin', '-inkey', '/dev/stdin',
                                           '-in', str(payload)], input=pem.encode(), timeout=10)
        header = ':'.join([stamp, nonce, base64.urlsafe_b64encode(sig).decode().rstrip('=')])
        got = run('docker', 'exec', '-i', name, 'node', '--input-type=module', '-e', """
            const base = 'http://127.0.0.1:3998'
            for (let i = 0; i < 60; i++) {
              if (await fetch(base + '/healthz').then(r => r.ok, () => false)) break
              await new Promise(r => setTimeout(r, 100))
            }
            const r = await fetch(base + '/run', { method: 'POST', headers: { 'x-script-proof': process.argv[1] },
              body: process.argv[2] + '\\n' })
            console.log(await r.text())
        """, header, line)
        assert json.loads(got) == {'done': True, 'value': 42}
    finally:
        subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)


def check(image, platform):
    suffix = secrets.token_hex(6)
    check_runner(image, platform, suffix)
    network, pg, app = [f'auth-ci-{kind}-{suffix}' for kind in ('net', 'pg', 'app')]
    password, runtime_password = secrets.token_hex(24), secrets.token_hex(24)
    origin = 'https://auth.noovoleum.dev'
    env = {'DATABASE_URL': f'postgres://postgres:{password}@{pg}:5432/postgres',
           'BETTER_AUTH_URL': origin, 'ISSUER': origin + '/api/auth',
           'BETTER_AUTH_SECRET': secrets.token_hex(32), 'APP_DB_ROLE': 'auth_ci_runtime',
           'ALLOW_DB_OWNER': '0', 'DB_POOL_MAX': '1', 'INSTANCE_ADMIN_DOMAINS': 'image-fixture.test'}

    def docker_env(values):
        return [part for k, v in values.items() for part in ('-e', k + '=' + v)]

    def cli(*args):
        return run('docker', 'run', '--rm', '--platform', platform, '--network', network,
                   *docker_env(env), image, 'node', 'dist/server/server/cli.js', *args)

    try:
        run('docker', 'network', 'create', network)
        run('docker', 'run', '-d', '--rm', '--name', pg, '--network', network,
            '-e', 'POSTGRES_PASSWORD=' + password, 'postgres:18')
        for _ in range(120):
            p = subprocess.run(['docker', 'exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            if p.returncode == 0:
                break
            time.sleep(.25)
        else:
            raise AssertionError('disposable PG18 not ready')
        sql = f"create role auth_ci_runtime login password '{runtime_password}';"
        run('docker', 'exec', '-i', pg, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', input=sql)
        cli('migrate')
        env['RUN_MIGRATIONS'] = '0'
        # Migrate pins the default organization. Leave it ownerless for browser setup.
        # Upgrade-path command must run from the image, too; existing pin is idempotent.
        cli('platform', 'noovoleum')
        runtime = {**env, 'DATABASE_URL': f'postgres://auth_ci_runtime:{runtime_password}@{pg}:5432/postgres',
                   'DB_POOL_MAX': '2', 'PORT': '3998', 'SETUP_PORT': '80'}
        run('docker', 'run', '-d', '--rm', '--platform', platform, '--name', app,
            '--network', network, '-p', '127.0.0.1::3998', *docker_env(runtime), image)
        port = run('docker', 'port', app, '3998/tcp').rsplit(':', 1)[1]
        base = 'http://127.0.0.1:' + port
        # Never follow redirects: every probed path must answer 200 itself (a redirect raises HTTPError).
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None
        direct = urllib.request.build_opener(NoRedirect)

        def get(path, accept='application/json'):
            with direct.open(urllib.request.Request(base + path, headers={'Accept': accept}), timeout=3) as r:
                assert r.status == 200
                return r.read()

        for _ in range(120):
            try:
                assert get('/healthz') == b'ok'
                break
            except (OSError, AssertionError):
                time.sleep(.25)
        else:
            raise AssertionError('restricted image runtime not healthy')
        public_setup = urllib.request.Request(base + '/v1/setup', headers={'Host': urllib.parse.urlsplit(origin).netloc})
        with urllib.request.urlopen(public_setup, timeout=3) as r:
            assert r.headers['Cache-Control'] == 'no-store'
            assert json.load(r) == {'platform': 'Noovoleum', 'installer': 'http://127.0.0.1'}
        setup = run('docker', 'exec', app, 'node', '-e',
                    'const url = "http://127.0.0.1/v1/setup"; (async () => {'
                    'const r = await fetch(url); console.log(r.status, await r.text());'
                    'const post = await fetch(url, {method: "POST", headers: {origin: new URL(url).origin}});'
                    'console.log(post.status)})()')
        status_and_body, post_status = setup.splitlines()
        status, body = status_and_body.split(' ', 1)
        assert status == '200', f'private setup GET returned {status}'
        assert json.loads(body) == {'platform': 'Noovoleum'}
        assert post_status == '400', f'empty private setup POST returned {post_status}'
        assert b'<html' in get('/', 'text/html').lower()
        assert len(get('/scalar.js', '*/*')) > 1000
        for path in ('/.well-known/openid-configuration', '/api/auth/.well-known/openid-configuration',
                     '/api/auth/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/api/auth'):
            with direct.open(urllib.request.Request(base + path, headers={'Accept': 'application/json'}), timeout=3) as r:
                assert r.status == 200 and r.headers.get_content_type() == 'application/json', path
                assert json.loads(r.read())['issuer'] == env['ISSUER'], path
        actual = run('docker', 'exec', app, 'node', '-e',
                     'if(process.getuid()===0||process.versions.node.split(".")[0]!=="24")process.exit(1);process.stdout.write(process.platform+"/"+({x64:"amd64",arm64:"arm64"}[process.arch]))')
        assert actual == platform, (actual, platform)
        # The image carries the pinned DB-IP City Lite database, byte for byte.
        geo_sha256 = 'dc396b232a99182db699de768ac8348556b8c6a4c7c5b2bd50620c521560a9dd'
        dockerfile = (Path(__file__).resolve().parents[2] / 'Dockerfile').read_text()
        assert geo_sha256 in dockerfile and 'dbip-city-lite-2026-12.mmdb.gz' in dockerfile, 'Dockerfile pin differs'
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder) / 'dbip-city-lite.mmdb'
            run('docker', 'cp', f'{app}:/app/geoip/dbip-city-lite.mmdb', str(db))
            assert hashlib.sha256(db.read_bytes()).hexdigest() == geo_sha256, 'image database differs from the pin'
        # The server opened that database as the node user at start: no "not loaded" line in its log.
        logs = run('docker', 'logs', app, stderr=subprocess.STDOUT)
        assert 'geoip: city database not loaded' not in logs, logs[-2000:]
        check_console(base, origin, app)
        print('IMAGE_ACCEPTANCE_PASS', platform, 'PG18 migrate/platform, restricted pool2, health, web, exact issuer, Node24/nonroot, PNG, protected Developer content, pinned geoip database')
    finally:
        subprocess.run(['docker', 'rm', '-f', app, pg], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        subprocess.run(['docker', 'network', 'rm', network], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)


if __name__ == '__main__':
    check(*sys.argv[1:])
