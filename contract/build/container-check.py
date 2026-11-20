#!/usr/bin/env python3
"""CI-only image acceptance. No source/dependencies are mounted into the container."""
import json
import secrets
import subprocess
import sys
import time
import urllib.request
import urllib.error
import urllib.parse


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, timeout=60, **kwargs).strip()


def check(image, platform):
    suffix = secrets.token_hex(6)
    network, pg, app = [f'auth-ci-{kind}-{suffix}' for kind in ('net', 'pg', 'app')]
    password, runtime_password = secrets.token_hex(24), secrets.token_hex(24)
    origin = 'https://auth.noovoleum.dev'
    env = {'DATABASE_URL': f'postgres://postgres:{password}@{pg}:5432/postgres',
           'BETTER_AUTH_URL': origin, 'ISSUER': origin + '/api/auth',
           'BETTER_AUTH_SECRET': secrets.token_hex(32), 'APP_DB_ROLE': 'auth_ci_runtime',
           'ALLOW_DB_OWNER': '0', 'DB_POOL_MAX': '1'}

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

        def get(path, accept='application/json'):
            with urllib.request.urlopen(urllib.request.Request(base + path, headers={'Accept': accept}), timeout=3) as r:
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
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, newurl):
                return None
        try:
            urllib.request.build_opener(NoRedirect).open(base + '/.well-known/openid-configuration', timeout=3)
            raise AssertionError('discovery alias must redirect')
        except urllib.error.HTTPError as e:
            assert e.code == 307 and e.headers['Location'] == env['ISSUER'] + '/.well-known/openid-configuration'
        assert json.loads(get('/api/auth/.well-known/openid-configuration'))['issuer'] == env['ISSUER']
        actual = run('docker', 'exec', app, 'node', '-e',
                     'if(process.getuid()===0||process.versions.node.split(".")[0]!=="24")process.exit(1);process.stdout.write(process.platform+"/"+({x64:"amd64",arm64:"arm64"}[process.arch]))')
        assert actual == platform, (actual, platform)
        print('IMAGE_ACCEPTANCE_PASS', platform, 'PG18 migrate/platform, restricted pool2, health, web, exact issuer, Node24/nonroot')
    finally:
        subprocess.run(['docker', 'rm', '-f', app, pg], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
        subprocess.run(['docker', 'network', 'rm', network], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)


if __name__ == '__main__':
    check(*sys.argv[1:])
