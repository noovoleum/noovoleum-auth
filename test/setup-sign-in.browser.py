"""Run with Python Playwright and Chromium after building dist/web."""
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            self.send_response(302)
            self.send_header("Location", "/setup")
            self.end_headers()
            return
        if urlsplit(self.path).path in ("/sign-in", "/setup"):
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    query = "client_id=fixture&state=example&sig=fixture-signature"
    try:
        with sync_playwright() as pw, pw.chromium.launch() as browser:
            for width, height, theme in [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark")]:
                page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                page.set_default_timeout(3500)
                page.add_init_script(f"localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/v1/meta", lambda route: route.fulfill(json={
                    "issuer": origin + "/api/auth", "sso": True, "ssoProvider": "authentik",
                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600,
                }))
                page.route("**/api/auth/sign-in/social", lambda route: route.fulfill(status=400, json={"message": "Fixture response"}))
                page.route("**/v1/setup", lambda route: route.fulfill(json={"platform": "Noovoleum"}))
                url = origin + "/sign-in?" + query
                page.goto(url)
                expect(page).to_have_title("Noovoleum Auth")
                favicon = page.locator('link[rel="icon"]').evaluate("link => link.href")
                icon = page.request.get(favicon)
                assert icon.ok and icon.headers["content-type"].startswith("image/svg+xml")
                assert page.evaluate("async url => { const icon = new Image(); icon.src = url; await icon.decode(); return icon.naturalWidth > 0 }", favicon)
                setup = page.get_by_role("link", name="Set up the first platform owner", exact=True)
                sso = page.get_by_role("button", name="Noovoleum staff SSO", exact=True)
                password = page.get_by_role("button", name="Sign in", exact=True)
                expect(setup).to_be_visible()
                expect(page).to_have_url(url)
                expect(sso).to_be_visible()
                expect(password).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if os.environ.get("AUTH_SCREENSHOTS"):
                    page.screenshot(path=f"sign-in-{width}-{theme}.png")
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    sso.click()
                assert request.value.post_data_json == {
                    "provider": "authentik", "callbackURL": "/api/auth/oauth2/authorize?client_id=fixture&state=example",
                    "oauth_query": query,
                }
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                setup.click()
                expect(page).to_have_url(origin + "/setup")
                expect(page).to_have_title("Noovoleum Auth")
                expect(page.get_by_text("Create the first platform owner", exact=True)).to_be_visible()
                expect(page.get_by_label("Setup code", exact=True)).to_have_attribute("type", "password")
                page.goto(origin + "/")
                expect(page).to_have_url(origin + "/setup")
                expect(page.get_by_role("button", name="Create platform owner", exact=True)).to_be_visible()
                if os.environ.get("AUTH_SCREENSHOTS"):
                    page.screenshot(path=f"private-setup-{width}-{theme}.png", full_page=True)
                page.get_by_label("Setup code", exact=True).fill("fixture-code")
                page.get_by_label("Full name", exact=True).fill("Fixture Owner")
                page.get_by_label("Email", exact=True).fill("owner@example.test")
                for field in ("Password", "Confirm password"):
                    page.get_by_label(field, exact=True).fill("fixture-owner-password")
                page.route("**/v1/setup", lambda route: route.fulfill(status=201))
                with page.expect_request(lambda r: r.url.endswith("/v1/setup") and r.method == "POST") as submission:
                    page.get_by_role("button", name="Create platform owner", exact=True).click()
                assert submission.value.headers.get("x-setup-code") == "fixture-code"
                assert "setupCode" not in submission.value.post_data_json
                expect(page.get_by_text("Platform owner created", exact=True)).to_be_visible()
                page.unroute("**/v1/setup")
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={"title": "Not Found"}))
                with page.expect_response(re.compile(r"/v1/setup$")) as status:
                    page.goto(url)
                assert status.value.status == 404
                expect(sso).to_be_visible()
                expect(password).to_be_visible()
                expect(setup).to_have_count(0)
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: pending setup, SSO payload, setup link, closed setup", flush=True)
    finally:
        server.shutdown()
        thread.join()
