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
                page.add_init_script("""localStorage.setItem('noov.signin.profile', JSON.stringify({
                    email: 'devi@vendor.test', method: 'sso', name: 'Devi Pratama'
                }));
                PublicKeyCredential.parseRequestOptionsFromJSON = value => value;
                // The page asks for a known passkey by itself (conditional mediation); this fixture has one for a click only.
                window.credentialAsks = [];
                navigator.credentials.get = async (options) => {
                    window.credentialAsks.push(options?.mediation ?? null);
                    return options?.mediation === 'conditional' ? null : ({ toJSON: () => ({ id: 'fixture-passkey' }) });
                };""")
                page.route("**/v1/meta", lambda route: route.fulfill(json={
                    "issuer": origin + "/api/auth", "sso": True, "ssoProvider": "authentik", "ssoDomains": [],
                    "social": ["google", "microsoft"], "emailCode": True,
                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600,
                }))
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={}))
                page.route("**/signed-in", lambda route: route.fulfill(body="<title>Signed in</title>", content_type="text/html"))
                signed_in = {"url": origin + "/signed-in"}
                page.route("**/api/auth/email-otp/send-verification-otp", lambda route: route.fulfill(json={"success": True}))
                page.route("**/api/auth/sign-in/email-otp", lambda route: route.fulfill(json=signed_in))
                page.route("**/api/auth/passkey/generate-authenticate-options", lambda route: route.fulfill(json={}))
                page.route("**/api/auth/passkey/verify-authentication", lambda route: route.fulfill(json=signed_in))
                page.route("**/api/auth/sign-in/email", lambda route: route.fulfill(json={"twoFactorRedirect": True}))
                page.route("**/api/auth/two-factor/verify-totp", lambda route: route.fulfill(json={"user": {"id": "fixture"}}))
                page.route("**/api/auth/two-factor/verify-backup-code", lambda route: route.fulfill(json=signed_in))
                page.route("**/api/auth/sign-in/social", lambda route: route.fulfill(status=400, json={"message": "Fixture response"}))
                url = origin + "/sign-in?" + forced
                page.goto(url)
                expect(page.get_by_role("heading", level=1, name="Sign in again", exact=True)).to_be_visible()
                email = page.get_by_label("Email", exact=True)
                expect(email).to_be_focused()
                expect(email).to_have_value("devi@vendor.test")
                expect(page.get_by_role("link", name="Back to the app", exact=True)).to_have_attribute("href", "/v1/sign-in/cancel?" + forced)
                for label in ["Devi Pratama", "View saved profile", "Continue with SSO", "Google", "Microsoft"]:
                    expect(page.get_by_role("button", name=label)).to_have_count(0)
                expect(page.get_by_label("Password", exact=True)).to_have_count(0)
                passkey = page.get_by_role("button", name="Sign in with a passkey", exact=True)
                expect(passkey).to_be_visible()
                # The page itself asked for the passkey without a click, and nothing was sent for it.
                page.wait_for_function("window.credentialAsks.length > 0")
                assert page.evaluate("window.credentialAsks") == ["conditional"]
                assert page.evaluate("performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/passkey/verify-authentication')).length") == 0
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/sign-in-again-fresh-{width}-{theme}.png", full_page=True)

                # No shortcut fires: explicitly send, then verify a code with the original signed request.
                with page.expect_request("**/email-otp/send-verification-otp") as send:
                    page.get_by_role("button", name="Continue with email", exact=True).click()
                assert send.value.post_data_json == {"email": "devi@vendor.test", "type": "sign-in"}
                expect(page.get_by_role("heading", name="Check your email")).to_be_visible()
                with page.expect_request("**/sign-in/email-otp") as verify:
                    page.get_by_label("Sign-in code").press_sequentially("481207")
                assert verify.value.post_data_json == {"email": "devi@vendor.test", "otp": "481207", "oauth_query": forced}
                expect(page).to_have_url(origin + "/signed-in")

                page.goto(url)
                with page.expect_request("**/passkey/verify-authentication") as verify:
                    passkey.click()
                assert verify.value.post_data_json == {"response": {"id": "fixture-passkey"}, "oauth_query": forced}
                expect(page).to_have_url(origin + "/signed-in")

                page.goto(url + "#password")
                page.get_by_label("Password", exact=True).fill("fixture-password-1")
                with page.expect_request("**/api/auth/sign-in/email") as request:
                    page.get_by_role("button", name="Sign in", exact=True).click()
                assert request.value.post_data_json["oauth_query"] == forced
                expect(page.get_by_role("heading", name="Two-factor authentication")).to_be_visible()
                navigations = []
                page.on("framenavigated", lambda frame: navigations.append(frame.url))
                with page.expect_request("**/two-factor/verify-totp") as verify:
                    page.get_by_label("Authenticator code", exact=True).press_sequentially("123456")
                assert verify.value.post_data_json == {"code": "123456", "oauth_query": forced}
                # An incomplete response must not restart authorize and discard the original freshness requirement.
                expect(page.get_by_text("the app request could not be resumed", exact=False)).to_be_visible()
                assert not navigations, navigations
                expect(page).to_have_url(url + "#password")
                page.get_by_role("button", name="Use a backup code", exact=True).click()
                page.get_by_label("Backup code", exact=True).fill("fixture-backup-code")
                with page.expect_request("**/two-factor/verify-backup-code") as verify:
                    page.get_by_role("button", name="Verify", exact=True).click()
                assert verify.value.post_data_json == {"code": "fixture-backup-code", "oauth_query": forced}
                expect(page).to_have_url(origin + "/signed-in")

                # Ordinary OAuth retains its saved profile and passes the signed query to SSO unchanged.
                ordinary = base + "&sig=fixture-signature"
                page.goto(origin + "/sign-in?" + ordinary)
                expect(page.get_by_role("heading", level=1, name="Sign in to Noovoleum", exact=True)).to_be_visible()
                expect(page.get_by_role("link", name="Back to the app")).to_have_count(0)
                with page.expect_request("**/api/auth/sign-in/social") as social:
                    page.get_by_role("button", name="devi@vendor.test Last used").click()
                assert social.value.post_data_json == {
                    "provider": "authentik", "callbackURL": "/api/auth/oauth2/authorize?" + ordinary,
                    "errorCallbackURL": "/sign-in?" + ordinary, "oauth_query": ordinary, "loginHint": "devi@vendor.test",
                }, social.value.post_data_json
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: forced profile prefill, no federation, signed email/passkey/password+MFA, no unsigned restart, ordinary SSO", flush=True)
    finally:
        server.shutdown()
        thread.join()
