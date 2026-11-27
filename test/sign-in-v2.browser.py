"""Sign-in v2 browser journey. Run with Python Playwright and Chromium after building dist/web.
Set AUTH_SCREENSHOTS=<dir> to capture every state at desktop and phone widths in both themes."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path in ("/sign-in", "/setup", "/"):
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
shots = os.environ.get("AUTH_SCREENSHOTS")
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
META = {"issuer": "ISSUER", "sso": True, "ssoProvider": "authentik", "emailCode": True, "ssoDomains": ["noovoleum.com"], "social": ["google", "microsoft"],
        "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600}

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    query = "client_id=fixture&state=example&sig=fixture-signature"
    try:
        with sync_playwright() as pw, pw.chromium.launch() as browser:
            for width, height, theme in [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark")]:
                page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                page.set_default_timeout(3500)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors, posts = [], []
                page.on("pageerror", lambda error: errors.append(str(error)))
                meta = dict(META, issuer=origin + "/api/auth")
                held = []  # meta responses held back while held is non-empty ([True])
                def serve_meta(route):
                    if held: held.append(route)
                    else: route.fulfill(json=meta)
                page.route("**/v1/meta", serve_meta)
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={}))

                def auth(route):
                    path, body = urlsplit(route.request.url).path, route.request.post_data_json
                    posts.append((path, body))
                    if path.endswith("/email-otp/send-verification-otp"):
                        return route.fulfill(json={"success": True})
                    if path.endswith("/sign-in/email-otp"):
                        if body["otp"] != "481207":
                            return route.fulfill(status=400, json={"code": "INVALID_OTP", "message": "Invalid OTP"})
                        return route.fulfill(json={"token": "t", "user": {"name": "Devi Pratama", "email": body["email"]}, "url": origin + "/signed-in"})
                    if path.endswith("/sign-in/social"):
                        return route.fulfill(status=400, json={"message": "Fixture response"})
                    if path.endswith("/passkey/generate-authenticate-options"):
                        return route.fulfill(json={"challenge": "Y2hhbGxlbmdl", "rpId": "127.0.0.1", "userVerification": "preferred", "allowCredentials": []})
                    if path.endswith("/sign-in/email"):
                        return route.fulfill(json={"twoFactorRedirect": True})
                    return route.fulfill(status=404, json={})
                page.route("**/api/auth/**", auth)
                page.route("**/signed-in", lambda route: route.fulfill(body="<title>Signed in</title>", content_type="text/html"))
                shot = (lambda name: page.screenshot(path=f"{shots}/{name}-{width}-{theme}.png")) if shots else (lambda name: None)

                # 1. Default: email first, no password field, no SSO button until the domain matches.
                page.goto(origin + "/sign-in?" + query)
                email = page.get_by_label("Email", exact=True)
                cont = page.get_by_role("button", name="Continue with email", exact=True)
                sso = page.get_by_role("button", name="Continue with SSO", exact=True)
                expect(cont).to_be_visible()
                expect(page.get_by_label("Password", exact=True)).to_have_count(0)
                expect(sso).to_have_count(0)
                expect(page.get_by_text("No account? Ask your admin for an invite.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="View saved profile")).to_have_count(0)
                expect(page.get_by_role("button", name="Sign in with a passkey")).to_be_visible()
                page.evaluate("""() => { window.__uv = []; navigator.credentials.get = async (o) => { window.__uv.push(o.publicKey.userVerification); throw new Error("fixture") } }""")
                page.get_by_role("button", name="Sign in with a passkey").click()
                expect(page.get_by_text("Passkey sign-in was cancelled or failed", exact=False)).to_be_visible()
                assert page.evaluate("window.__uv") == ["required"], page.evaluate("window.__uv")
                page.goto("about:blank")
                page.goto(origin + "/sign-in?" + query)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                shot("default")

                # 1b. Google / Microsoft: each is offered only when configured, and returns to the app (or this page on error).
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    page.get_by_role("button", name="Google", exact=True).click()
                assert request.value.post_data_json == {"provider": "google", "callbackURL": "/api/auth/oauth2/authorize?client_id=fixture&state=example",
                                                        "errorCallbackURL": "/sign-in?" + query, "oauth_query": query}, request.value.post_data_json
                page.goto(origin + "/sign-in?" + query + "&error=account_not_linked")
                expect(page.get_by_text("That sign-in method isn't available.", exact=False)).to_be_visible()
                expect(page).to_have_url(origin + "/sign-in?" + query)  # the signed query survives, the error is dropped
                shot("social-not-linked")
                meta["social"] = ["microsoft"]
                page.goto("about:blank")
                page.goto(origin + "/sign-in?" + query)
                expect(page.get_by_role("button", name="Microsoft", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Google", exact=True)).to_have_count(0)
                meta["social"] = ["google", "microsoft"]
                page.goto("about:blank")
                page.goto(origin + "/sign-in?" + query)

                # 2. SSO domain: the button appears and carries the email as a hint and the OAuth return.
                email.fill("raisal.wardana@noovoleum.com")
                expect(sso).to_be_visible()
                shot("sso-email")
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    sso.click()
                assert request.value.post_data_json == {"provider": "authentik", "callbackURL": "/api/auth/oauth2/authorize?client_id=fixture&state=example",
                                                        "errorCallbackURL": "/sign-in?" + query, "loginHint": "raisal.wardana@noovoleum.com", "oauth_query": query}, request.value.post_data_json
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                email.fill("devi@nusantara-energi.co.id")
                expect(sso).to_have_count(0)

                # 3. Code: send never carries the OAuth query; a wrong code shows a plain message; the right one finishes.
                page.get_by_text("Save my sign-in method on this device").click()
                cont.click()
                expect(page.get_by_role("heading", name="Check your email")).to_be_visible()
                assert posts[-1] == ("/api/auth/email-otp/send-verification-otp", {"email": "devi@nusantara-energi.co.id", "type": "sign-in"}), posts[-1]
                expect(page.get_by_text("Resend code in 0:", exact=False)).to_be_visible()
                code = page.get_by_label("Sign-in code", exact=True)
                code.press_sequentially("481")
                shot("otp")
                code.press_sequentially("999")
                expect(page.get_by_text("That code isn't right. Check the email and try again.", exact=True)).to_be_visible()
                assert posts[-1] == ("/api/auth/sign-in/email-otp", {"email": "devi@nusantara-energi.co.id", "otp": "481999", "oauth_query": query}), posts[-1]
                expect(code).to_have_value("")  # a failed try clears the boxes and keeps focus for the retry
                expect(code).to_be_focused()
                shot("otp-wrong")
                code.press_sequentially("481207")
                expect(page).to_have_url(origin + "/signed-in")
                saved = page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))")
                assert saved == {"email": "devi@nusantara-energi.co.id", "name": "Devi Pratama", "method": "email"}, saved

                # 4. Saved profile: the row restarts the method (sends a new code); it never signs in by itself.
                page.goto(origin + "/sign-in")
                row = page.get_by_role("button", name="devi@nusantara-energi.co.id Last used")
                expect(row).to_be_visible()
                shot("saved")
                page.get_by_role("button", name="Sign in with another profile").click()
                expect(page.get_by_role("button", name="View saved profile")).to_be_visible()
                page.get_by_role("button", name="View saved profile").click()
                expect(page.get_by_role("heading", name="Saved profile")).to_be_visible()
                expect(page.get_by_text("Devi Pratama", exact=True)).to_be_visible()
                full = page.get_by_text("devi@nusantara-energi.co.id", exact=True)
                assert full.evaluate("e => e.scrollWidth <= e.clientWidth"), "saved email must not be cut off"
                shot("profiles")
                page.get_by_role("button", name="Sign in with another profile").click()
                page.get_by_role("button", name="View saved profile").click()
                n = len(posts)
                page.get_by_role("button", name="Devi Pratama", exact=False).click()
                expect(page.get_by_role("heading", name="Check your email")).to_be_visible()
                assert posts[n:] == [("/api/auth/email-otp/send-verification-otp", {"email": "devi@nusantara-energi.co.id", "type": "sign-in"})], posts[n:]
                page.get_by_role("button", name="Use a different email").click()
                # While /v1/meta is still loading the page can't tell code vs password mode: the profile waits.
                page.goto("about:blank")
                held.append(True)
                page.goto(origin + "/sign-in")
                expect(page.get_by_role("button", name="devi@nusantara-energi.co.id", exact=False)).to_be_disabled()
                n = len(posts)
                page.get_by_role("button", name="devi@nusantara-energi.co.id", exact=False).click(force=True)
                assert posts[n:] == [], posts[n:]
                for route in held[1:]: route.fulfill(json=meta)
                held.clear()
                expect(page.get_by_role("button", name="devi@nusantara-energi.co.id", exact=False)).to_be_enabled()
                page.goto("about:blank")
                page.goto(origin + "/sign-in#password")
                n = len(posts)
                page.get_by_role("button", name="devi@nusantara-energi.co.id", exact=False).click()
                expect(page.get_by_label("Password", exact=True)).to_be_visible()
                expect(page.get_by_label("Email", exact=True)).to_have_value("devi@nusantara-energi.co.id")
                assert posts[n:] == [], posts[n:]  # password mode: the saved profile pre-fills, it does not mail a code
                page.goto("about:blank")
                page.goto(origin + "/sign-in")
                page.get_by_role("button", name="Sign in with another profile").click()
                page.get_by_role("button", name="View saved profile").click()
                page.get_by_role("button", name="Remove from this device").click()
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                expect(page.get_by_role("button", name="View saved profile")).to_have_count(0)

                # 5. Hidden password path: only on #password, and it still reaches the authenticator step.
                page.goto("about:blank")
                page.goto(origin + "/sign-in#password")
                page.get_by_label("Email", exact=True).fill("devi@nusantara-energi.co.id")
                page.get_by_label("Password", exact=True).fill("correct-horse-battery")
                page.get_by_role("button", name="Sign in", exact=True).click()
                expect(page.get_by_role("heading", name="Two-factor authentication")).to_be_visible()
                expect(page.get_by_label("Authenticator code", exact=True)).to_be_visible()
                shot("totp")

                # 6. Without an email sender the page falls back to password sign-in; SSO follows the domain list.
                meta.update(emailCode=False, ssoDomains=[], social=[])
                page.goto("about:blank")
                page.goto(origin + "/sign-in")
                expect(page.get_by_label("Password", exact=True)).to_be_visible()
                expect(sso).to_be_visible()
                expect(page.get_by_role("button", name="Google", exact=True)).to_have_count(0)
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: email code, SSO domain, saved profile, hidden password, no-sender fallback", flush=True)
    finally:
        server.shutdown()
