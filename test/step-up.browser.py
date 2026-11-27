"""Step-up v2 against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

"Confirm it's you" on a critical action takes an authenticator code or a code mailed to the operator, never a
password; Account security enrols an authenticator without one for an account that has no password.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark, of both methods."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
screenshots = os.environ.get("AUTH_SCREENSHOTS")
if screenshots:
    Path(screenshots).mkdir(parents=True, exist_ok=True)

EMAIL = "raisal@noovoleum.example"
ISSUER = "https://auth.noovoleum.example/api/auth"
CODE = "481207"
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
BACKUP_CODES = ["DEMO RECOVERY CODE — NOT A CREDENTIAL"]


def problem(code, status):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code})}


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
            for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
                page = context.new_page()
                page.set_default_timeout(5000)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                # What the server would answer about this operator and this installation.
                state = {"mfa": True, "email": True, "accounts": [], "fail": None, "send": None}
                user = {"id": "user-1", "name": "Nara Putri", "email": "nara@nusantara.example", "suspended": False, "memberships": [], "apps": [], "sessions": []}
                patches, sends, enables = [], [], []

                def fixture(pattern, body, status=200):
                    page.route(pattern, lambda r: r.fulfill(status=status, json=body))

                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "raisal", "name": "Raisal Wardana", "email": EMAIL, "platformAdmin": False}, "orgs": [ORG],
                                                                     "userRead": True, "userManage": True, "sessionRead": True, "sessionRevoke": True, "mfaEnabled": state["mfa"]}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": ISSUER, "sso": False, "ssoProvider": "authentik", "emailCode": state["email"],
                                                                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                fixture("**/v1/setup", {"code": "not_found"}, 404)
                fixture("**/v1/me/apps", [])
                fixture("**/v1/me/apps/overview", [])
                fixture("**/v1/engine/users?*", {"items": [user], "next": None})

                def detail(r):
                    if r.request.method == "GET":
                        return r.fulfill(json=user)
                    body = r.request.post_data_json
                    patches.append(body)
                    if state["fail"]:
                        return r.fulfill(**state["fail"])
                    user["suspended"] = body["suspended"]
                    return r.fulfill(json={"ok": True, "failed": 0})

                page.route("**/v1/engine/users/user-1", detail)

                def send_code(r):
                    sends.append((r.request.method, r.request.post_data))
                    return r.fulfill(**state["send"]) if state["send"] else r.fulfill(json={"ok": True})

                page.route("**/v1/step-up/email-code", send_code)

                def auth(r):
                    path = urlsplit(r.request.url).path
                    if path.endswith("/list-accounts"):
                        return r.fulfill(json=state["accounts"])
                    if path.endswith("/two-factor/enable"):
                        enables.append(r.request.post_data_json)
                        return r.fulfill(json={"method": "totp", "totpURI": "otpauth://totp/Noovoleum?secret=NOT-A-CREDENTIAL", "backupCodes": BACKUP_CODES})
                    if path.endswith("/two-factor/verify-totp"):
                        return r.fulfill(json={}, headers={"x-auth-enrollment-confirmed": "true"})
                    return r.fulfill(status=404, json={})

                page.route("**/api/auth/**", auth)

                def shot(name):
                    # Settle finite transitions only: the code field's caret blinks forever.
                    page.wait_for_function("document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    dialog = page.get_by_role("dialog")
                    if dialog.count():
                        box = dialog.bounding_box()
                        assert box["x"] >= 0 and box["x"] + box["width"] <= width and box["height"] <= 900, (name, box)
                        if phone:
                            for label in ("Cancel", "Verify and confirm", "Send code", "Resend code", "Authenticator app", "Email me a code"):
                                control = dialog.get_by_role("button", name=label, exact=True)
                                if control.count():
                                    assert control.bounding_box()["height"] >= 44, (name, label, control.bounding_box())
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def open_action(button):
                    """Load the page fresh, so every case reads the fixtures' current state, then open its confirmation."""
                    page.goto(origin + "/system/users/user-1")
                    expect(page.get_by_role("heading", name="Nara Putri", exact=True)).to_be_visible()
                    page.get_by_role("button", name=button, exact=True).click()
                    return page.get_by_role("dialog", name=button.replace("user", "Nara Putri"))

                if phone:
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

                # 1. Both methods: the dialog asks for a code, never a password, and starts on the authenticator.
                confirm = open_action("Suspend user")
                expect(confirm.get_by_text("Blocks sign-in", exact=False)).to_be_visible()
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                expect(confirm.get_by_label("Your password")).to_have_count(0)
                authenticator = confirm.get_by_role("button", name="Authenticator app", exact=True)
                expect(authenticator).to_have_attribute("aria-pressed", "true")
                expect(confirm.get_by_role("button", name="Email me a code", exact=True)).to_have_attribute("aria-pressed", "false")
                expect(confirm.get_by_text("Enter the 6-digit code from your authenticator app.")).to_be_visible()
                code = confirm.get_by_label("Authenticator code", exact=True)
                expect(code).to_be_focused()
                shot("step-up-authenticator")
                # A wrong code shows one message, clears the boxes and keeps focus for the retry.
                state["fail"] = problem("step_up_failed", 403)
                code.press_sequentially("000000")
                expect(confirm.get_by_role("alert").filter(has_text="That code isn’t right. Check it and try again.")).to_be_visible()
                assert patches[-1] == {"suspended": True, "method": "totp", "code": "000000"}, patches
                expect(code).to_have_value("")
                expect(code).to_be_focused()
                shot("step-up-authenticator-wrong")
                state["fail"] = None
                code.press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(page.get_by_role("button", name="Reactivate user", exact=True)).to_be_visible()
                assert patches[-1] == {"suspended": True, "method": "totp", "code": CODE}, patches

                # 2. Email: one POST sends the code, a countdown replaces the button, the mailed code confirms.
                confirm = open_action("Reactivate user")
                confirm.get_by_role("button", name="Email me a code", exact=True).click()
                expect(confirm.get_by_role("button", name="Email me a code", exact=True)).to_have_attribute("aria-pressed", "true")
                expect(confirm.get_by_label("Authenticator code")).to_have_count(0)
                expect(confirm.get_by_text(f"We’ll email a 6-digit code to {EMAIL}. It expires in 5 minutes; three wrong tries", exact=False)).to_be_visible()
                shot("step-up-email-before-send")
                # A refusal to send is said in plain words and leaves the dialog usable.
                state["send"] = problem("step_up_send_limit", 429)
                confirm.get_by_role("button", name="Send code", exact=True).click()
                expect(confirm.get_by_role("alert").filter(has_text="A code was just sent. Wait for the countdown before sending another.")).to_be_visible()
                state["send"] = None
                with page.expect_request("**/v1/step-up/email-code") as request:
                    confirm.get_by_role("button", name="Send code", exact=True).click()
                assert (request.value.method, request.value.post_data) == ("POST", None)
                expect(confirm.get_by_role("alert")).to_have_count(0)
                expect(confirm.get_by_text(f"We emailed a 6-digit code to {EMAIL}. It expires in 5 minutes; three wrong tries", exact=False)).to_be_visible()
                expect(confirm.get_by_text("Resend code in 0:", exact=False)).to_be_visible()
                expect(confirm.get_by_role("button", name="Send code", exact=True)).to_have_count(0)
                expect(confirm.get_by_label("Email code", exact=True)).to_be_visible()
                shot("step-up-email")
                confirm.get_by_label("Email code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(page.get_by_role("button", name="Suspend user", exact=True)).to_be_visible()
                assert patches[-1] == {"suspended": False, "method": "email", "code": CODE}, patches
                assert sends == [("POST", None), ("POST", None)], sends

                # 3. Server refusals read as plain language; a used authenticator code says so.
                for name, status, message in [
                    ("step_up_replayed", 409, "That authenticator code was already used. Wait for the next one."),
                    ("step_up_required", 403, "This needs a fresh code. Enter one from your authenticator app, or ask for an email code."),
                    ("step_up_rate_limit", 429, "Too many attempts. Try again in five minutes."),
                ]:
                    confirm = open_action("Suspend user")
                    state["fail"] = problem(name, status)
                    confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                    expect(confirm.get_by_role("alert").filter(has_text=message)).to_be_visible()
                    confirm.get_by_role("button", name="Cancel", exact=True).click()
                    expect(confirm).to_have_count(0)
                    assert user["suspended"] is False
                state["fail"] = None

                # 4. One method available: no toggle, straight to that method.
                state.update(mfa=False, email=True)
                confirm = open_action("Suspend user")
                expect(confirm.get_by_role("button", name="Authenticator app", exact=True)).to_have_count(0)
                expect(confirm.get_by_role("button", name="Email me a code", exact=True)).to_have_count(0)
                expect(confirm.get_by_role("button", name="Send code", exact=True)).to_be_visible()
                expect(confirm.get_by_label("Email code", exact=True)).to_be_visible()
                shot("step-up-email-only")
                state.update(mfa=True, email=False)
                confirm = open_action("Suspend user")
                expect(confirm.get_by_role("button", name="Email me a code", exact=True)).to_have_count(0)
                expect(confirm.get_by_role("button", name="Send code", exact=True)).to_have_count(0)
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_visible()
                confirm.get_by_role("button", name="Cancel", exact=True).click()

                # 5. Neither: the dialog says so and points at Account security; there is nothing to submit.
                state.update(mfa=False, email=False)
                confirm = open_action("Suspend user")
                expect(confirm.get_by_text("This action needs an authenticator code or an emailed code, and neither is available for your account.")).to_be_visible()
                for gone in ("Verify and confirm", "Send code"):
                    expect(confirm.get_by_role("button", name=gone, exact=True)).to_have_count(0)
                expect(confirm.get_by_role("link", name="Account security")).to_have_attribute("href", "/account/security")
                shot("step-up-unavailable")
                assert patches[-1]["code"] == CODE, "the unavailable dialog must not send anything"

                # 6. Account security: an account with no local password enrols without one; with one, the form asks.
                state.update(email=True)
                page.goto(origin + "/account/security")
                setup = page.get_by_role("button", name="Set up authenticator", exact=True)
                expect(setup).to_be_enabled()
                expect(page.get_by_label("Your password", exact=True)).to_have_count(0)
                expect(page.get_by_text("Critical actions ask for a code from this app instead of your password.")).to_be_visible()
                shot("account-security-no-password")
                setup.click()
                expect(page.get_by_label("Setup key", exact=True)).to_have_value("NOT-A-CREDENTIAL")
                page.get_by_label("Authenticator code", exact=True).fill(CODE)
                page.get_by_role("button", name="Verify setup", exact=True).click()
                expect(page.get_by_text(BACKUP_CODES[0], exact=True)).to_be_visible()
                assert enables == [{}], enables
                state["accounts"] = [{"providerId": "credential"}]
                page.goto(origin + "/account/security")
                expect(page.get_by_label("Your password", exact=True)).to_be_visible()
                page.get_by_label("Your password", exact=True).fill("fixture-only-password")
                expect(setup).to_be_enabled()
                setup.click()
                expect(page.get_by_label("Setup key", exact=True)).to_have_value("NOT-A-CREDENTIAL")
                assert enables[-1] == {"password": "fixture-only-password"}, enables
                assert not errors, errors
                context.close()
                print(f"PASS step-up {width}px {theme}: authenticator and email methods, refusals, single-method, unavailable, enrolment without password", flush=True)
    finally:
        server.shutdown()
