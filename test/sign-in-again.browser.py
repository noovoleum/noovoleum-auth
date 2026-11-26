"""Sign-in-again page (OIDC-PARITY §2.2). Run with Python Playwright and Chromium after building dist/web."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path == "/sign-in":
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
shots = os.environ.get("AUTH_SCREENSHOTS")
with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    base = "client_id=fixture&state=example&noov_mark=fixture-mark"
    forced = base + "&prompt=login&noov_fresh_after=1764000000000&noov_local=1&exp=9999999999&sig=fixture-signature"
    try:
        with sync_playwright() as pw, pw.chromium.launch() as browser:
            for width, height, theme in [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark")]:
                page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                page.set_default_timeout(3500)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.route("**/v1/meta", lambda route: route.fulfill(json={
                    "issuer": origin + "/api/auth", "sso": True, "ssoProvider": "authentik",
                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600,
                }))
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={}))
                page.route("**/api/auth/sign-in/email", lambda route: route.fulfill(json={"twoFactorRedirect": True}))
                page.route("**/api/auth/two-factor/verify-totp", lambda route: route.fulfill(status=401, json={"message": "Invalid code"}))
                sso = page.get_by_role("button", name="Noovoleum staff SSO", exact=True)

                # fresh: forced local sign-in. Password + TOTP only; SSO is not offered and the reason is shown.
                page.goto(origin + "/sign-in?" + forced)
                expect(page.get_by_role("heading", level=1, name="Sign in again")).to_be_visible()
                expect(page.get_by_label("Email", exact=True)).to_be_focused()  # keyboard users start in the first field
                back = page.get_by_role("link", name="Back to the app", exact=True)
                expect(back).to_have_attribute("href", "/v1/sign-in/cancel?" + forced)  # the server validates it; no raw redirect_uri
                assert "\u2011" not in page.locator("body").inner_text()
                expect(page.get_by_text("Staff SSO can't be used for this step.", exact=False)).to_be_visible()
                expect(page.get_by_text("SSO-only account?", exact=False)).to_be_visible()
                expect(sso).to_have_count(0)
                expect(page.get_by_label("Email", exact=True)).to_be_visible()
                expect(page.get_by_label("Password", exact=True)).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/sign-in-again-fresh-{width}-{theme}.png", full_page=True)
                page.get_by_label("Email", exact=True).fill("devi@nusantara.test")
                page.get_by_label("Password", exact=True).fill("fixture-password-1")
                with page.expect_request("**/api/auth/sign-in/email") as request:
                    page.get_by_role("button", name="Continue", exact=True).click()
                assert request.value.post_data_json["oauth_query"] == forced, request.value.post_data_json
                code = page.get_by_label("Authenticator code", exact=True)
                expect(code).to_be_visible()
                expect(page.get_by_text("Staff SSO can't be used for this step.", exact=False)).to_have_count(0)
                code.fill("123456")
                with page.expect_request("**/api/auth/two-factor/verify-totp") as verify:
                    page.get_by_role("button", name="Verify and sign in", exact=True).click()
                assert verify.value.post_data_json == {"code": "123456", "oauth_query": forced}
                expect(page.get_by_text("Invalid code", exact=True)).to_be_visible()
                if shots:
                    page.screenshot(path=f"{shots}/sign-in-again-totp-{width}-{theme}.png", full_page=True)

                # review r1 M2: MFA succeeds but the server sends no continuation URL. The page must not mint a new authorize
                # request from the signed offer (that would drop its freshness requirement); it stays and explains.
                navigations = []
                page.on("framenavigated", lambda frame: navigations.append(frame.url))
                page.unroute("**/api/auth/two-factor/verify-totp")
                page.route("**/api/auth/two-factor/verify-totp", lambda route: route.fulfill(json={"token": "fixture", "user": {"id": "u"}}))
                code.fill("654321")
                page.get_by_role("button", name="Verify and sign in", exact=True).click()
                expect(page.get_by_text("the app request could not be resumed", exact=False)).to_be_visible()
                assert not [u for u in navigations if "/oauth2/authorize" in u], navigations
                assert page.url == origin + "/sign-in?" + forced, page.url

                # control: an ordinary OAuth sign-in keeps SSO, and its callback keeps the whole signed query (mark included).
                page.route("**/api/auth/sign-in/social", lambda route: route.fulfill(status=400, json={"message": "Fixture response"}))
                page.goto(origin + "/sign-in?" + base)
                expect(page.get_by_role("heading", level=1, name="Sign in")).to_be_visible()
                expect(page.get_by_role("link", name="Back to the app")).to_have_count(0)
                expect(page.get_by_text("Sign in again", exact=True)).to_have_count(0)
                expect(page.get_by_text("Staff SSO can't be used", exact=False)).to_have_count(0)
                expect(sso).to_be_visible()
                if shots and width == 1440:
                    page.screenshot(path=f"{shots}/sign-in-oauth-{width}-{theme}.png", full_page=True)
                with page.expect_request("**/api/auth/sign-in/social") as social:
                    sso.click()
                assert social.value.post_data_json == {
                    "provider": "authentik", "callbackURL": "/api/auth/oauth2/authorize?" + base, "oauth_query": base,
                }, social.value.post_data_json
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: h1 + focus, Back to the app, forced local sign-in, TOTP step, no re-mint without continuation, SSO hidden; ordinary SSO keeps signed query", flush=True)
    finally:
        server.shutdown()
        thread.join()
