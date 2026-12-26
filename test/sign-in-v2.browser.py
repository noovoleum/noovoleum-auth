"""Sign-in v2 browser journey. Run with Python Playwright and Chromium after building dist/web.
Set AUTH_SCREENSHOTS=<dir> to capture every state at desktop and phone widths in both themes."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import quote, urlsplit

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
META = {"issuer": "ISSUER", "sso": True, "ssoProvider": "authentik", "emailCode": True, "ssoDomains": ["noovoleum.example"], "social": ["google", "microsoft"],
        "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600}
REFUSAL = "That sign-in method isn't linked to this account yet. Sign in another way. If SSO is available in Account settings, under Security, link it there; if it is not, ask your administrator."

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

                otp_user = {"name": "Devi Pratama"}
                def auth(route):
                    path, body = urlsplit(route.request.url).path, route.request.post_data_json
                    if not path.endswith("/passkey/generate-authenticate-options"):  # the page offers a known passkey by itself
                        posts.append((path, body))
                    if path.endswith("/sign-in/send-magic-link"):
                        return route.fulfill(json={"success": True})
                    if path.endswith("/sign-in/magic-link"):
                        if body != {"token": "A" * 43}:
                            return route.fulfill(status=400, json={"code": "INVALID_MAGIC_LINK", "message": "This link is expired, already used, or was opened in a different browser profile."})
                        return route.fulfill(json={"url": origin + "/signed-in", "rememberProfile": {"email": "devi@example.test", "name": "Devi Pratama", "method": "email"}})
                    if path.endswith("/email-otp/send-verification-otp"):
                        return route.fulfill(json={"success": True})
                    if path.endswith("/sign-in/email-otp"):
                        if body["otp"] != "481207":
                            return route.fulfill(status=400, json={"code": "INVALID_OTP", "message": "Invalid OTP"})
                        return route.fulfill(json={"token": "t", "user": {**otp_user, "email": body["email"]}, "url": origin + "/signed-in"})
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
                save = page.get_by_role("checkbox", name="Remember my sign-in method on this device", exact=True)
                expect(save).not_to_be_checked()
                expect(page.get_by_role("button", name="Sign in with a passkey")).to_be_visible()
                page.evaluate("""() => { window.__uv = []; navigator.credentials.get = async (o) => { window.__uv.push(o.publicKey.userVerification); throw new Error("fixture") } }""")
                page.get_by_role("button", name="Sign in with a passkey").click()
                expect(page.get_by_text("Passkey sign-in was cancelled or failed", exact=False)).to_be_visible()
                assert page.evaluate("window.__uv") == ["required"], page.evaluate("window.__uv")
                page.goto("about:blank")
                page.goto(origin + "/sign-in?" + query)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                shot("default")

                # Links are optional, and opening one must not send an authentication request.
                meta["emailMagicLink"] = True
                page.goto("about:blank")
                page.clock.install()  # time flows normally; lets the resend cooldown be skipped below
                page.goto(origin + "/sign-in?" + query)
                email.fill("devi@example.test")
                page.get_by_role("button", name="Continue with email", exact=True).click()
                expect(page.get_by_role("heading", name="Check your email")).to_be_visible()
                assert posts[-1] == ("/api/auth/sign-in/send-magic-link", {"email": "devi@example.test", "oauth_query": query})
                expect(page.get_by_text("We sent a sign-in link", exact=False)).to_be_visible()
                expect(page.get_by_label("Sign-in code", exact=True)).to_have_count(0)
                shot("magic-sent")
                # The same email carries a code: "Use a code instead" sends nothing new and signs in with it.
                n = len(posts)
                page.get_by_role("button", name="Use a code instead").click()
                shot("magic-code")
                # Resending from the code screen sends the same link+code email and keeps the code boxes open.
                for _ in range(61):  # the countdown chains one-second timers; React re-renders between them
                    page.clock.run_for(1000)
                page.get_by_role("button", name="Resend email").click()
                expect(page.get_by_text("Resend email in", exact=False)).to_be_visible()
                assert posts[n:] == [("/api/auth/sign-in/send-magic-link", {"email": "devi@example.test", "oauth_query": query})], posts[n:]
                expect(page.get_by_label("Sign-in code", exact=True)).to_be_visible()
                n = len(posts)
                page.get_by_label("Sign-in code", exact=True).press_sequentially("481207")
                expect(page).to_have_url(origin + "/signed-in")
                assert posts[n:] == [("/api/auth/sign-in/email-otp", {"email": "devi@example.test", "otp": "481207", "oauth_query": query})], posts[n:]
                page.goto("about:blank")
                n = len(posts)
                page.goto(origin + "/sign-in#magic=" + "B" * 43)
                confirm = page.get_by_role("button", name="Confirm sign-in", exact=True)
                expect(confirm).to_be_visible()
                expect(page).to_have_url(origin + "/sign-in")
                assert posts[n:] == [], posts[n:]
                shot("magic-confirm")
                confirm.click()
                expect(page.get_by_role("alert").filter(has_text="opened in a different browser")).to_be_visible()
                expect(confirm).to_have_count(0)
                expect(page.get_by_role("link", name="Start over or use an email code")).to_be_visible()
                shot("magic-refused")
                page.goto(origin + "/sign-in#magic=" + "A" * 43)
                confirm.click()
                expect(page).to_have_url(origin + "/signed-in")
                assert posts[-1] == ("/api/auth/sign-in/magic-link", {"token": "A" * 43})
                page.goto(origin + "/sign-in")
                expect(page.get_by_role("button", name="devi@example.test Last used")).to_be_visible()
                assert page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))") == {"email": "devi@example.test", "name": "Devi Pratama", "method": "email"}
                page.evaluate("localStorage.removeItem('noov.signin.profile')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                del meta["emailMagicLink"]
                page.goto("about:blank")
                page.goto(origin + "/sign-in?" + query)

                # 1b. Google / Microsoft: each is offered only when configured, and returns to the app (or this page on error).
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    page.get_by_role("button", name="Google", exact=True).click()
                assert request.value.post_data_json == {"provider": "google", "callbackURL": "/api/auth/oauth2/authorize?" + query,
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
                email.fill("ratna.wibowo@noovoleum.example")
                expect(sso).to_be_visible()
                shot("sso-email")
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    sso.click()
                assert request.value.post_data_json == {"provider": "authentik", "callbackURL": "/api/auth/oauth2/authorize?" + query,
                                                        "errorCallbackURL": "/sign-in?" + query, "loginHint": "ratna.wibowo@noovoleum.example", "oauth_query": query}, request.value.post_data_json
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                # The provider refused this account: it exists here but is not linked to SSO. The page says so and where to
                # link; only for that refusal and only in the tab that started SSO (the hint is taken when it is read).
                page.goto(origin + "/sign-in?" + query + "&error=account_not_linked")
                refusal = page.get_by_role("alert").filter(has_text="That sign-in method")
                expect(refusal).to_have_text(REFUSAL)
                expect(page.get_by_text("You can link Google or Microsoft", exact=False)).to_have_count(0)
                expect(page).to_have_url(origin + "/sign-in?" + query)
                shot("sso-not-linked")
                # Without a mail sender the same refusal promises no method. The hint is one-use, so SSO starts again first.
                meta["emailCode"] = False
                page.goto(origin + "/sign-in?" + query)
                email.fill("ratna.wibowo@noovoleum.example")
                with page.expect_request("**/api/auth/sign-in/social"):
                    sso.click()
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                page.goto(origin + "/sign-in?" + query + "&error=account_not_linked")
                expect(page.get_by_text("Email codes are unavailable right now.", exact=True)).to_be_visible()  # the no-mail page is loaded
                expect(refusal).to_have_text(REFUSAL)
                meta["emailCode"] = True
                page.goto(origin + "/sign-in?" + query + "&error=account_not_linked")  # the hint is gone: the ordinary message
                expect(page.get_by_text("That sign-in method isn't available.", exact=False)).to_be_visible()
                email.fill("devi@nusantara-energi.co.id")
                expect(sso).to_have_count(0)

                # 3. Code: send never carries the OAuth query; a wrong code shows a plain message; the right one finishes.
                expect(save).not_to_be_checked()
                cont.click()
                page.get_by_role("button", name="Use a different email").click()
                expect(save).not_to_be_checked()
                cont.click()
                page.get_by_label("Sign-in code", exact=True).press_sequentially("481207")
                expect(page).to_have_url(origin + "/signed-in")
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                page.goto(origin + "/sign-in?" + query)
                email.fill("devi@nusantara-energi.co.id")
                expect(save).not_to_be_checked()
                save.check()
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
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                shot("otp-wrong")
                # Another tab completed Microsoft before this newer remembered email sign-in.
                older = {"email": "older@example.test", "method": "microsoft"}
                page.context.add_cookies([{"name": "noov.signin.completed", "value": quote(json.dumps(older)), "url": origin}])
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
                expect(save).not_to_be_checked()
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
                expect(save).not_to_be_checked()
                save.check()
                page.get_by_role("button", name="View saved profile").click()
                page.get_by_role("button", name="Devi Pratama", exact=False).click()
                otp_user["name"] = "Updated fixture name"
                page.get_by_label("Sign-in code", exact=True).press_sequentially("481207")
                expect(page).to_have_url(origin + "/signed-in")
                assert page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))") == saved
                # While /v1/meta is still loading, the saved method waits for capability discovery.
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
                page.context.add_cookies([{"name": "noov.signin.completed", "value": quote(json.dumps(older)), "url": origin}])
                page.get_by_role("button", name="Remove from this device").click()
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                assert "noov.signin.completed" not in page.evaluate("document.cookie")
                expect(page.get_by_role("button", name="View saved profile")).to_have_count(0)

                # Opted-in Microsoft is remembered after a completed provider return and sign-out, even without OTP.
                meta["emailCode"] = False
                page.goto("about:blank")
                page.goto(origin + "/sign-in")
                expect(save).not_to_be_checked()
                expect(save).to_be_visible()
                shot("social-remember")
                save.check()
                provider_url = origin + "/provider-return"
                page.route("**/api/auth/sign-in/social", lambda route: route.fulfill(json={"url": provider_url}))
                profile = {"email": "pilot@example.test", "method": "microsoft"}
                page.route(provider_url, lambda route: route.fulfill(status=302, headers={
                    "location": origin + "/", "set-cookie": f"noov.signin.completed={quote(json.dumps(profile))}; Path=/; SameSite=Lax"
                }))
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    page.get_by_role("button", name="Microsoft", exact=True).click()
                assert request.value.headers.get("x-noov-remember-sign-in") == "1"
                expect(page).to_have_url(origin + "/")
                page.route("**/api/auth/sign-out", lambda route: route.fulfill(json={"success": True}))
                page.evaluate("fetch('/api/auth/sign-out', {method:'POST'})")
                page.goto(origin + "/sign-in")
                expect(page.get_by_role("button", name="pilot@example.test Last used")).to_be_visible()
                assert page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))") == profile
                assert "noov.signin.completed" not in page.evaluate("document.cookie")
                shot("social-remembered")
                with page.expect_request("**/api/auth/sign-in/social") as request:
                    page.get_by_role("button", name="pilot@example.test Last used").click()
                assert request.value.post_data_json["provider"] == "microsoft"
                assert "x-noov-remember-sign-in" not in request.value.headers
                expect(page).to_have_url(origin + "/")  # leaving while it navigates aborts the next goto
                page.unroute("**/api/auth/sign-in/social")
                page.goto("about:blank")
                page.goto(origin + "/sign-in")
                page.evaluate("localStorage.removeItem('noov.signin.profile')")
                meta["emailCode"] = True

                # 5. Hidden password path: only on #password, and it still reaches the authenticator step.
                page.goto("about:blank")
                page.goto(origin + "/sign-in#password")
                page.get_by_label("Email", exact=True).fill("devi@nusantara-energi.co.id")
                page.get_by_label("Password", exact=True).fill("correct-horse-battery")
                page.get_by_role("button", name="Sign in", exact=True).click()
                expect(page.get_by_role("heading", name="Two-factor authentication")).to_be_visible()
                expect(page.get_by_label("Authenticator code", exact=True)).to_be_visible()
                shot("totp")

                # 6. Without a sender, explain the outage without showing a password or sending mail.
                meta.update(emailCode=False, ssoDomains=[], social=[])
                page.goto("about:blank")
                page.goto(origin + "/sign-in")
                expect(page.get_by_text("Email codes are unavailable right now.", exact=False)).to_be_visible()
                expect(page.get_by_label("Password", exact=True)).to_have_count(0)
                expect(cont).to_have_count(0)
                expect(save).to_have_count(0)
                expect(sso).to_be_visible()
                expect(page.get_by_role("button", name="Google", exact=True)).to_have_count(0)
                meta["ssoDomains"] = ["noovoleum.example"]
                page.reload()
                email.fill("devi@example.test")
                expect(sso).to_have_count(0)
                n = len(posts)
                email.press("Enter")
                email.fill("staff@noovoleum.example")
                expect(sso).to_be_enabled()
                # An internationalized typed address matches the stored punycode A-label form (and vice versa never).
                meta["ssoDomains"] = ["xn--bcher-kva.example"]
                page.reload()
                email.fill("staff@xn--bcher-kva.example")
                expect(sso).to_be_enabled()
                email.fill("staff@bücher.example")
                expect(sso).to_be_enabled()
                email.fill("staff@BÜCHER.EXAMPLE")  # case folding stays, since DNS ignores case
                expect(sso).to_be_enabled()
                email.fill("staff@bu\u0308cher.example")  # decomposed spelling of the same domain
                expect(sso).to_be_enabled()
                email.fill("staff@bücher\u3002example")  # ideographic full stop is a domain dot
                expect(sso).to_be_enabled()
                # Malformed mailboxes never match, even when their domain part would.
                for bad in ["@xn--bcher-kva.example", "first last@xn--bcher-kva.example", "fi\u000brst@xn--bcher-kva.example",
                            "staff@xn--bcher-kva.example\u00a0", "staff@xn--bcher-kva.example/", "a@b@xn--bcher-kva.example",
                            "\u200c@xn--bcher-kva.example"]:  # a joiner-only local part is still empty
                    email.fill(bad)
                    expect(sso).to_have_count(0)
                # Not asserted here: Chromium's type=email field converts the domain itself with transitional IDNA, which
                # drops a ZWNJ (u@نامه‌ای.example arrives as xn--mgba3gch31f.example), so a ZWNJ list entry can only
                # match in browsers that keep it. domainOf passes ZWNJ/ZWJ through for those.
                # A digit-leading last label is a name; an all-digit one is an IP address and never matches.
                meta["ssoDomains"] = ["accounts.3com", "127.0.0.1"]
                page.reload()
                email.fill("staff@accounts.3com")
                expect(sso).to_be_enabled()
                for ip in ["staff@127.1", "staff@127.0.0.1"]:
                    email.fill(ip)
                    expect(sso).to_have_count(0)
                meta["ssoDomains"] = ["noovoleum.example"]
                page.reload()
                email.fill("staff@noovoleum.example")
                expect(sso).to_be_enabled()
                email.press("Enter")
                expect(page.get_by_text("Fixture response", exact=True)).to_be_visible()
                assert posts[n:] == [("/api/auth/sign-in/social", {
                    "provider": "authentik", "callbackURL": "/", "errorCallbackURL": "/sign-in",
                    "loginHint": "staff@noovoleum.example",
                })], posts[n:]
                assert page.evaluate("localStorage.getItem('noov.signin.profile')") is None
                # An unavailable saved method must not dispatch a different one.
                meta.update(emailCode=True, sso=False)
                legacy = {"email": "staff@example.test", "method": "sso"}
                page.evaluate("p => localStorage.setItem('noov.signin.profile', JSON.stringify(p))", legacy)
                page.reload()
                n = len(posts)
                page.get_by_role("button", name="staff@example.test Last used").click()
                expect(email).to_have_value(legacy["email"])
                expect(cont).to_be_enabled()
                assert posts[n:] == [], posts[n:]
                assert page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))") == legacy

                # Forced re-auth has no remember control and must not overwrite the existing profile.
                page.goto(origin + "/sign-in?" + query + "&noov_mark=fixture&noov_local=1")
                expect(save).to_have_count(0)
                cont.click()
                page.get_by_label("Sign-in code", exact=True).press_sequentially("481207")
                expect(page).to_have_url(origin + "/signed-in")
                assert page.evaluate("JSON.parse(localStorage.getItem('noov.signin.profile'))") == legacy
                n = len(posts)

                # A failed capabilities request is retryable, unlike a configured no-sender state.
                page.evaluate("localStorage.removeItem('noov.signin.profile')")
                page.route("**/v1/meta", lambda route: route.fulfill(status=503, json={}))
                page.goto(origin + "/sign-in")
                retry = page.get_by_role("button", name="Retry", exact=True)
                expect(retry).to_be_visible()
                expect(email).to_have_count(0)
                expect(page.get_by_label("Password", exact=True)).to_have_count(0)
                page.unroute("**/v1/meta")
                page.route("**/v1/meta", serve_meta)
                retry.click()
                expect(cont).to_be_enabled()
                assert posts[n:] == [], posts[n:]

                meta.update(emailCode=False, sso=False)
                page.reload()
                expect(page.get_by_text("Email codes are unavailable right now.", exact=True)).to_be_visible()
                expect(email).to_have_count(0)
                page.evaluate("location.hash = '#password'")
                expect(page.get_by_label("Password", exact=True)).to_be_visible()
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: OTP, saved profile, SSO, capability retry, and explicit break-glass", flush=True)
    finally:
        server.shutdown()
