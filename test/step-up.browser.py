"""Step-up v2 against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

"Confirm it's you" on a critical action takes a passkey, an authenticator code or a PIN, never a password or an emailed
code; whoever has none of them, or locked the PIN, sets one up in the dialog and goes on. The action goes out first with no
proof and the confirmation shows only when the server asks (CONSOLE §3): suspending a user never asks, putting one back does. Account security enrols an authenticator with the password, or, for an account that has none, with a code
mailed to that same session.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark, of both methods and of the enrolment."""
import json
import os
import re
import time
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

EMAIL = "ratna@noovoleum.example"
ISSUER = "https://auth.noovoleum.example/api/auth"
CODE = "481207"
PIN, NEW_PIN, PIN_CODE = "824617", "935172", "270914"
ENROL_CODE = "530918"
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
BACKUP_CODES = ["DEMO RECOVERY CODE — NOT A CREDENTIAL"]


def problem(code, status, **more):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code, **more})}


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
                # The browser's passkey prompt, answered by the test (WebAuthn needs a domain name, which this loopback address is
                # not; e2e/journeys.spec.ts runs the real ceremony). "ok" answers, "no" is a dismissed prompt, "wait" stays open.
                page.add_init_script("""window.passkeyPrompt = 'ok'
                    PublicKeyCredential.parseRequestOptionsFromJSON = (o) => o
                    navigator.credentials.get = ({ publicKey, signal }) => new Promise((yes, no) => {
                        window.passkeyAsked = true
                        signal?.addEventListener('abort', () => { window.passkeyAborted = true; no(new DOMException('', 'AbortError')) })
                        if (window.passkeyPrompt === 'ok') yes({ toJSON: () => ({ id: 'key-1', challenge: publicKey.challenge }) })
                        if (window.passkeyPrompt === 'no') no(new DOMException('', 'NotAllowedError'))
                    })""")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                # What the server would answer about this operator and this installation. `enable` / `verify` are one reply, or a
                # list of them consumed one per request (the default success once the list is empty). `usable` is False for an
                # account whose authenticator flag is on with no authenticator that can confirm anything.
                state = {"passkey": False, "pin": False, "pin_fail": None, "mfa": True, "email": True, "accounts": [], "usable": True, "fail": None, "send": None, "enable": None, "verify": None}
                user = {"id": "user-1", "name": "Nara Putri", "email": "nara@nusantara.example", "suspended": False, "memberships": [], "apps": [], "sessions": []}
                patches, sends, enables, verifies, pins = [], [], [], [], []

                def fixture(pattern, body, status=200):
                    page.route(pattern, lambda r: r.fulfill(status=status, json=body))

                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "platformAdmin": False}, "orgs": [ORG],
                                                                     "userRead": True, "userManage": True, "sessionRead": True, "sessionRevoke": True,
                                                                     "mfaEnabled": state["mfa"], "authenticator": state["mfa"] and state["usable"], "passkey": state["passkey"], "pin": state["pin"]}))
                def meta(r):
                    return r.fulfill(json={"issuer": ISSUER, "sso": False, "ssoProvider": "authentik", "emailCode": state["email"],
                                           "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})

                page.route("**/v1/meta", meta)
                fixture("**/v1/setup", {"code": "not_found"}, 404)
                fixture("**/v1/me/apps", [])
                fixture("**/v1/me/apps/overview", [])
                fixture("**/v1/engine/users?*", {"items": [user], "next": None})

                recent = {"until": 0}  # until when a confirmation that was given stands (ten minutes)

                def detail(r):
                    if r.request.method == "GET":
                        return r.fulfill(json=user)
                    body = r.request.post_data_json
                    patches.append(body)
                    if state["fail"]:
                        return r.fulfill(**state["fail"])
                    # As the server does (CONSOLE §3): the request goes out with no proof. Suspending asks nothing. Putting back asks,
                    # unless a confirmation was given in the last ten minutes; one that is given starts them.
                    if body["suspended"] is False and "code" not in body and time.time() >= recent["until"]:
                        return r.fulfill(status=403, json={"code": "step_up_required"})
                    if "code" in body:
                        recent["until"] = time.time() + 600
                    user["suspended"] = body["suspended"]
                    return r.fulfill(json={"ok": True, "failed": 0})

                page.route("**/v1/engine/users/user-1", detail)

                def send_code(r):
                    sends.append((r.request.method, r.request.post_data_json))
                    if state.get("held") is not None:
                        return state["held"].append(r)
                    return r.fulfill(**state["send"]) if state["send"] else r.fulfill(json={"ok": True})

                page.route("**/v1/step-up/email-code", send_code)

                def set_pin(r):
                    pins.append(r.request.post_data_json)
                    if state["pin_fail"]:
                        return r.fulfill(**state["pin_fail"])
                    state["pin"] = True
                    return r.fulfill(json={"ok": True})

                page.route("**/v1/step-up/pin", set_pin)
                page.route("**/v1/step-up/passkey", lambda r: r.fulfill(json={"challenge": "challenge-1", "allowCredentials": []}))

                def reply(key):
                    """The fixture's next answer for a route: itself, or the first of a list that is consumed one per request."""
                    answer = state[key]
                    if isinstance(answer, list):
                        return answer.pop(0) if answer else None
                    return answer

                def auth(r):
                    path = urlsplit(r.request.url).path
                    if path.endswith("/list-accounts"):
                        return r.fulfill(json=state["accounts"])
                    if path.endswith(("/list-sessions", "/get-session")):
                        # Unanswered, that card gives up after some seconds of retries and says so in an alert of its own.
                        return r.fulfill(json=[] if path.endswith("/list-sessions") else {})
                    if path.endswith("/two-factor/enable"):
                        # The action's own body, and the mailed enrolment code the server asks for without a password.
                        enables.append((r.request.post_data_json, r.request.headers.get("x-auth-enroll-code")))
                        answer = reply("enable")
                        return r.fulfill(**answer) if answer else r.fulfill(
                            json={"method": "totp", "totpURI": "otpauth://totp/Noovoleum?secret=NOT-A-CREDENTIAL", "backupCodes": BACKUP_CODES})
                    if path.endswith("/two-factor/verify-totp"):
                        verifies.append(r.request.headers.get("x-auth-enroll-code"))
                        answer = reply("verify")
                        return r.fulfill(**answer) if answer else r.fulfill(json={}, headers={"x-auth-enrollment-confirmed": "true"})
                    return r.fulfill(status=404, json={})

                page.route("**/api/auth/**", auth)

                def shot(name):
                    # Settle finite transitions only: the code field's caret blinks forever.
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    dialog = page.get_by_role("dialog")
                    if dialog.count():
                        box = dialog.bounding_box()
                        assert box["x"] >= 0 and box["x"] + box["width"] <= width and box["height"] <= 900, (name, box)
                        if phone:
                            for label in ("Cancel", "Suspend", "Reactivate", "Send code", "Resend code", "Confirm with passkey", "Email me a code to reset it", "Save and suspend", "Save and reactivate", "Add a passkey", "Set a PIN"):
                                control = dialog.get_by_role("button", name=label, exact=True)
                                if control.count():
                                    assert control.bounding_box()["height"] >= 44, (name, label, control.bounding_box())
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def open_dialog(button):
                    """Load the page fresh, so every case reads the fixtures' current state, then open the action's dialog: what happens and its button."""
                    page.goto(origin + "/system/users/user-1")
                    expect(page.get_by_role("heading", name="Nara Putri", exact=True)).to_be_visible()
                    page.get_by_role("button", name=button, exact=True).click()
                    return page.get_by_role("dialog", name=button.replace("user", "Nara Putri"))

                def suspend():
                    """Taking access away asks nothing: the dialog's button is all it takes, and no confirmation shows."""
                    confirm = open_dialog("Suspend user")
                    expect(confirm.get_by_text("Blocks sign-in", exact=False)).to_be_visible()
                    confirm.get_by_role("button", name="Suspend", exact=True).click()
                    expect(confirm).to_have_count(0)
                    assert patches[-1] == {"suspended": True}, patches[-1]

                def open_action(button):
                    """The dialog, then its button: the action goes out with no proof, and the server asks. Each case starts with no
                    confirmation from the last ten minutes, as if they had passed."""
                    recent["until"] = 0
                    confirm = open_dialog(button)
                    # Answered before a case scripts a refusal, or that refusal answers this first request and nobody is asked.
                    with page.expect_response(lambda r: r.request.method == "PATCH"):
                        confirm.get_by_role("button", name=button.split()[0], exact=True).click()
                    return confirm

                if phone:
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

                # Suspending asks nothing (CONSOLE §3): the dialog says what happens, and its button is all it takes.
                state.update(passkey=True, pin=True)
                suspend()
                assert user["suspended"] is True
                expect(page.get_by_role("button", name="Reactivate user", exact=True)).to_be_visible()

                # 0. With a passkey: it comes first, with one button; the other ways are listed under it. No emailed code.
                answer = {"method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                other = re.compile("^Use (your|an) ")
                asked = len(patches)
                confirm = open_action("Reactivate user")
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()  # the server asked
                use = confirm.get_by_role("button", name="Confirm with passkey", exact=True)
                expect(use).to_be_focused()
                expect(confirm.get_by_role("button", name=other)).to_have_text(["Use your authenticator", "Use your PIN"])
                expect(confirm.get_by_role("button", name="Lost your passkey?", exact=True)).to_be_visible()
                expect(confirm.get_by_role("button", name="Suspend", exact=True)).to_have_count(0)
                shot("step-up-passkey")
                # A dismissed prompt sends nothing and leaves every way open.
                page.evaluate("window.passkeyPrompt = 'no'")
                use.click()
                expect(confirm.get_by_role("alert").filter(has_text="No passkey was used. Try again, or use another way.")).to_be_visible()
                shot("step-up-passkey-dismissed")
                # Choosing another way withdraws a prompt that is still open, and there is a way back.
                page.evaluate("window.passkeyPrompt = 'wait'; window.passkeyAsked = false")
                use.click()
                expect(confirm.get_by_text("Follow the prompt from your browser or device.")).to_be_visible()
                page.wait_for_function("window.passkeyAsked")  # the text also shows while the challenge is still on its way
                confirm.get_by_role("button", name="Use your authenticator", exact=True).click()
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                assert page.evaluate("window.passkeyAborted") is True
                confirm.get_by_role("button", name="Use your passkey", exact=True).click()
                assert patches[asked:] == [{"suspended": False}], patches  # the request went out once, with no proof
                page.evaluate("window.passkeyPrompt = 'ok'")
                state["fail"] = problem("step_up_passkey_failed", 403)
                use.click()
                expect(confirm.get_by_role("alert").filter(has_text="That passkey didn’t confirm this. Try again, or use another way.")).to_be_visible()
                assert patches[-1] == {"suspended": False, **answer}, patches
                state["fail"] = None
                use.click()
                expect(confirm).to_have_count(0)
                assert patches[-1] == {"suspended": False, **answer}, patches
                # A passkey and nothing else, and no email: no other way is offered.
                state.update(mfa=False, pin=False, email=False)
                suspend()
                confirm = open_action("Reactivate user")
                expect(confirm.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                expect(confirm.get_by_role("button", name=other)).to_have_count(0)
                expect(confirm.get_by_role("button", name="Lost your passkey?", exact=True)).to_have_count(0)
                confirm.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(confirm).to_have_count(0)
                state.update(passkey=False, mfa=True, pin=True, email=True)

                # 1. No passkey: the authenticator, never a password.
                suspend()
                confirm = open_action("Reactivate user")
                expect(confirm.get_by_text("The user can sign in again.", exact=False)).to_be_visible()
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                expect(confirm.get_by_label("Your password")).to_have_count(0)
                expect(confirm.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                expect(confirm.get_by_role("button", name=other)).to_have_text(["Use your PIN"])
                code = confirm.get_by_label("Authenticator code", exact=True)
                expect(code).to_be_focused()
                shot("step-up-authenticator")
                # A wrong code shows one message, clears the boxes and keeps focus for the retry.
                state["fail"] = problem("step_up_failed", 403)
                code.press_sequentially("000000")
                expect(confirm.get_by_role("alert").filter(has_text="Wrong code. Try again.")).to_be_visible()
                assert patches[-1] == {"suspended": False, "method": "totp", "code": "000000"}, patches
                expect(code).to_have_value("")
                expect(code).to_be_focused()
                shot("step-up-authenticator-wrong")
                state["fail"] = None
                code.press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(page.get_by_role("button", name="Suspend user", exact=True)).to_be_visible()
                assert patches[-1] == {"suspended": False, "method": "totp", "code": CODE}, patches

                # 2. The PIN: dots, and nothing that asks a browser or password manager to keep or fill it.
                state["mfa"] = False
                suspend()
                confirm = open_action("Reactivate user")
                pin = page.get_by_label("Enter your PIN", exact=True)
                expect(pin).to_be_focused()
                expect(confirm.get_by_role("button", name=other)).to_have_count(0)
                assert pin.evaluate("e => [e.type !== 'password', e.autocomplete, e.form.autocomplete, e.dataset.lpignore, e.dataset.formType, 'data-1p-ignore' in Object.fromEntries([...e.attributes].map(a => [a.name, 1]))]") == [True, "off", "off", "true", "other", True]
                pin.press_sequentially(PIN[:5])
                assert not re.search(r"\d", confirm.locator("[data-slot=input-otp-group], form").first.inner_text()), "a PIN digit is on the screen"
                shot("step-up-pin")
                state["fail"] = problem("step_up_pin_wrong", 403, left=4)
                pin.press_sequentially("0")
                expect(confirm.get_by_role("alert").filter(has_text="Wrong PIN. 4 tries left.")).to_be_visible()
                expect(pin).to_have_value("")
                shot("step-up-pin-wrong")
                state["fail"] = None
                pin.press_sequentially(PIN)
                expect(confirm).to_have_count(0)
                assert patches[-1] == {"suspended": False, "method": "pin", "code": PIN}, patches

                # 2b. A locked PIN is reset right here with an emailed code, and the new one confirms the same action.
                suspend()
                confirm = open_action("Reactivate user")
                state["fail"] = problem("step_up_pin_locked", 403)
                pin.press_sequentially(PIN)
                expect(confirm.get_by_role("heading", name="PIN locked", exact=True)).to_be_visible()
                shot("step-up-pin-locked")
                state["fail"], count = None, len(patches)
                confirm.get_by_role("button", name="Email me a code to reset it", exact=True).click()
                expect(confirm.get_by_text(f"Code sent to {EMAIL}")).to_be_visible()
                expect(confirm.get_by_text("Resend in 0:", exact=False)).to_be_visible()
                assert sends == [("POST", {"purpose": "pin"})], sends
                mailed, fresh, again = (page.get_by_label(name, exact=True) for name in ("Emailed code", "New PIN", "New PIN again"))
                expect(mailed).to_be_focused()
                mailed.press_sequentially(PIN_CODE)
                expect(fresh).to_be_focused()
                shot("step-up-pin-reset")
                # An easy PIN and two that differ are said here; nothing is sent, so the code is still good.
                fresh.press_sequentially("123123")
                again.press_sequentially("123123")
                expect(confirm.get_by_role("alert").filter(has_text="Too easy to guess. Pick another.")).to_be_visible()
                fresh.press_sequentially(NEW_PIN)
                again.press_sequentially(PIN)
                expect(confirm.get_by_role("alert").filter(has_text="Those don’t match.")).to_be_visible()
                assert (pins, len(patches)) == ([], count), (pins, patches)
                again.press_sequentially(NEW_PIN)
                expect(confirm).to_have_count(0)
                assert pins == [{"pin": NEW_PIN, "method": "email", "code": PIN_CODE}], pins
                assert patches[count:] == [{"suspended": False, "method": "pin", "code": NEW_PIN}], patches

                # 3. Server refusals read as plain language.
                state.update(mfa=True)
                suspend()
                for name, status, message in [
                    ("step_up_replayed", 409, "That authenticator code was already used. Wait for the next one."),
                    ("step_up_required", 403, "That confirmation is no longer valid. Confirm it’s you again."),
                    ("step_up_rate_limit", 429, "Too many attempts. Try again in five minutes."),
                    ("step_up_strong_required", 403, "This needs a passkey or an authenticator."),
                ]:
                    state["fail"] = None  # the request that asks no proof must get through first
                    confirm = open_action("Reactivate user")
                    state["fail"] = problem(name, status)
                    confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                    expect(confirm.get_by_role("alert").filter(has_text=message)).to_be_visible()
                    confirm.get_by_role("button", name="Cancel", exact=True).click()
                    expect(confirm).to_have_count(0)
                    assert user["suspended"] is True
                state["fail"] = None

                # 4. Nothing set up yet: both can be set up here. Right after signing in the first PIN needs no code.
                state.update(mfa=False, pin=False)
                confirm = open_action("Reactivate user")
                expect(confirm.get_by_role("button", name="Add a passkey", exact=True)).to_be_visible()
                shot("step-up-nothing-yet")
                before = len(sends)
                confirm.get_by_role("button", name="Set a PIN", exact=True).click()
                expect(fresh).to_be_focused()
                expect(mailed).to_have_count(0)
                shot("step-up-first-pin")
                fresh.press_sequentially(PIN)
                again.press_sequentially(PIN)
                expect(confirm).to_have_count(0)
                assert pins[-1] == {"pin": PIN} and patches[-1] == {"suspended": False, "method": "pin", "code": PIN}, (pins, patches)
                assert len(sends) == before, sends
                # Later than that the server asks for the emailed code, and the form shows it.
                state.update(pin=False, pin_fail=problem("step_up_required", 403))
                suspend()
                confirm = open_action("Reactivate user")
                confirm.get_by_role("button", name="Set a PIN", exact=True).click()
                fresh.press_sequentially(PIN)
                again.press_sequentially(PIN)
                expect(mailed).to_be_visible()
                assert sends[before:] == [("POST", {"purpose": "pin"})], sends
                state["pin_fail"] = None
                confirm.get_by_role("button", name="Cancel", exact=True).click()
                expect(confirm).to_have_count(0)
                sends.clear()

                # 6. Account security, an account with no local password: a session alone is not enough. The enrolment
                #    needs the code mailed to this session, on the step that starts it and on the one that confirms it.
                state.update(email=True, usable=True)
                page.goto(origin + "/account/security")
                setup = page.get_by_role("button", name="Set up authenticator", exact=True)
                expect(setup).to_be_enabled()
                expect(page.get_by_text("We’ll email a code to", exact=False)).to_be_visible()  # /v1/meta answered
                expect(page.get_by_role("listitem").filter(has=page.get_by_text("SSO", exact=True))).to_have_count(0)  # no staff IdP here
                expect(page.get_by_label("Your password", exact=True)).to_have_count(0)
                expect(page.get_by_text("Critical actions ask for a code from this app instead of your password.")).to_be_visible()
                mailed = page.get_by_label("Email code", exact=True)
                expect(mailed).to_be_focused()
                expect(page.get_by_text(f"We’ll email a code to {EMAIL}")).to_be_visible()
                shot("account-security-no-password")
                # An empty or a partial code is stopped by the form itself (six digits required); nothing leaves.
                setup.click()
                assert enables == [], enables
                assert "fill out" in mailed.evaluate("el => el.validationMessage")
                mailed.press_sequentially("481")
                setup.click()
                assert enables == [], enables
                assert "lengthen" in mailed.evaluate("el => el.validationMessage")
                page.reload()  # a clean field for the real attempt
                expect(page.get_by_text("We’ll email a code to", exact=False)).to_be_visible()
                if phone:
                    assert page.get_by_role("button", name="Send code", exact=True).bounding_box()["height"] >= 44
                with page.expect_request("**/v1/step-up/email-code") as request:
                    page.get_by_role("button", name="Send code", exact=True).click()
                assert (request.value.method, request.value.post_data_json) == ("POST", {"purpose": "enroll"})
                # No message of its own: the only role=alert on the page is the code field's empty live region.
                expect(page.get_by_role("alert").filter(has_text=re.compile(r"\S"))).to_have_count(0)
                expect(page.get_by_text(f"Code sent to {EMAIL}")).to_be_visible()
                expect(page.get_by_text("Resend in 0:", exact=False)).to_be_visible()
                shot("account-security-enrol-sent")
                # A wrong mailed code is said in plain words and clears the boxes. The sixth digit submits.
                state["enable"] = problem("enroll_code_failed", 403)
                mailed.press_sequentially(ENROL_CODE)
                expect(page.get_by_role("alert").filter(has_text="That emailed code isn’t right. Check it and try again.")).to_be_visible()
                expect(mailed).to_have_value("")
                assert enables == [({}, ENROL_CODE)], enables
                key = page.get_by_label("Setup key", exact=True)
                verify = page.get_by_role("button", name="Verify setup", exact=True)
                typed_code = page.get_by_label("Authenticator code", exact=True)
                restarted = "That setup no longer matched your account, so a new one was started. Add its key to your authenticator app."
                # A setup that no longer matches the account is no reason to reload: the page drops what it had and runs the
                # first step once more by itself. A page left behind (its setup replaced or finished elsewhere) is repaired.
                state["enable"] = [problem("enrollment_changed", 409)]  # once; the account answers normally after that
                mailed.press_sequentially(ENROL_CODE)
                expect(page.get_by_role("status").filter(has_text=restarted)).to_be_visible()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                assert enables[-2:] == [({}, ENROL_CODE), ({}, ENROL_CODE)], enables
                expect(page.get_by_role("alert").filter(has_text=re.compile(r"\S"))).to_have_count(0)
                shot("account-security-setup-restarted")
                # The same at the confirming step: the stale setup goes, and the first step runs again with the code it kept.
                state["verify"] = [problem("enrollment_changed", 409)]
                typed_code.fill(CODE)
                verify.click()
                expect(page.get_by_role("status").filter(has_text=restarted)).to_be_visible()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                assert [enables[-1], verifies[-1]] == [({}, ENROL_CODE), ENROL_CODE], (enables, verifies)
                # Another page is working on this account right now: wait a moment. The setup stays as it is.
                state["verify"] = problem("enroll_busy", 503)
                typed_code.fill(CODE)
                verify.click()
                expect(page.get_by_role("alert").filter(has_text="Authenticator setup is already in progress. Try again in a moment.")).to_be_visible()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                # Too many wrong authenticator codes: the account waits a few minutes, and the setup stays as it is.
                state["verify"] = problem("enroll_totp_limit", 429)
                typed_code.fill("000000")
                verify.click()
                expect(page.get_by_role("alert").filter(has_text="Too many wrong authenticator codes. Wait a few minutes, then try again.")).to_be_visible()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                expect(page.get_by_role("button", name="Send code", exact=True)).to_have_count(0)  # no new mailed code is asked for
                shot("account-security-enrol-totp-limit")
                # Confirmed in another tab meanwhile: the page says so and drops the stale setup.
                state["verify"] = problem("totp_already_set_up", 403)
                typed_code.fill(CODE)
                verify.click()
                already = page.get_by_role("alert").filter(has_text="This authenticator is already set up. Reload this page to check it.")
                expect(already).to_be_visible()
                expect(key).to_have_count(0)
                expect(setup).to_be_visible()
                shot("account-security-already-set-up")
                # The account has its authenticator now, so the server also refuses to start another setup for it. The page
                # says the same thing (not "check your password"), and a reload reads the account again: nothing to set up.
                state.update(verify=None, mfa=True, enable=problem("TOTP_ALREADY_ENABLED", 400))
                mailed.press_sequentially(ENROL_CODE)
                expect(already).to_be_visible()
                page.reload()
                expect(page.get_by_text("Authenticator enabled.", exact=True)).to_be_visible()
                expect(setup).to_have_count(0)
                # A setup the account cannot start is not a page left behind. The page tries the first step once more, then
                # says so and offers nothing to reload or retry. A reload sends the same two requests and ends here again.
                support = page.get_by_role("alert").filter(has_text="We can’t set up an authenticator on this account right now. Contact support.")
                state.update(mfa=False, enable=problem("enrollment_changed", 409))
                page.goto(origin + "/account/security")
                before = len(enables)
                mailed.press_sequentially(ENROL_CODE)
                expect(support).to_be_visible()
                expect(setup).to_have_count(0)
                expect(page.get_by_label("Email code", exact=True)).to_have_count(0)
                expect(page.get_by_text("Reload", exact=False)).to_have_count(0)
                assert enables[before:] == [({}, ENROL_CODE)] * 2, enables
                shot("account-security-contact-support")
                page.reload()
                expect(page.get_by_text("We’ll email a code to", exact=False)).to_be_visible()
                mailed.press_sequentially(ENROL_CODE)
                expect(support).to_be_visible()
                expect(setup).to_have_count(0)
                assert enables[before:] == [({}, ENROL_CODE)] * 4, enables
                # The account's flag says an authenticator is enabled while it has none that can confirm anything: the same
                # sentence, where the page used to say "Authenticator enabled." with nothing to set up.
                state.update(mfa=True, usable=False, enable=None)
                page.reload()
                expect(support).to_be_visible()
                expect(page.get_by_text("Authenticator enabled.", exact=True)).to_have_count(0)
                expect(setup).to_have_count(0)
                assert len(enables) == before + 4, enables
                # An account that can enrol: the first step, then the confirming one, shows the backup codes.
                state.update(mfa=False, usable=True)
                page.goto(origin + "/account/security")
                mailed.press_sequentially(ENROL_CODE)
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                typed_code.fill(CODE)
                verify.click()
                expect(page.get_by_text(BACKUP_CODES[0], exact=True)).to_be_visible()
                assert enables[-1] == ({}, ENROL_CODE), enables
                # Every step that tried to confirm the enrolment carried the code the first step was given.
                assert verifies == [ENROL_CODE] * 5, verifies
                assert sends[-1] == ("POST", {"purpose": "enroll"}), sends
                # With a password, the provider asks for it and no code is mailed.
                state["accounts"] = [{"providerId": "credential"}]
                page.goto(origin + "/account/security")
                expect(page.get_by_label("Your password", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Send code", exact=True)).to_have_count(0)
                page.get_by_label("Your password", exact=True).fill("fixture-only-password")
                expect(setup).to_be_enabled()
                setup.click()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                assert enables[-1] == ({"password": "fixture-only-password"}, None), enables
                # The confirming step no longer matches the account: the stale setup goes and the password is asked for again.
                # Nothing is sent again by itself, and nothing is mailed. (The page keeps no password; the browser may
                # refill the field on its own, so the field's value says nothing either way.)
                password = page.get_by_label("Your password", exact=True)
                state["verify"] = problem("enrollment_changed", 409)
                before = len(enables)
                typed_code.fill(CODE)
                verify.click()
                expect(page.get_by_role("alert").filter(has_text="The authenticator setup changed since this page loaded. Set it up again.")).to_be_visible()
                expect(key).to_have_count(0)
                expect(password).to_be_visible()
                assert len(enables) == before, enables
                shot("account-security-password-again")
                # Typed again, the setup starts, and its confirming step confirms.
                password.fill("fixture-only-password")
                setup.click()
                expect(key).to_have_value("NOT-A-CREDENTIAL")
                state["verify"] = None
                typed_code.fill(CODE)
                verify.click()
                expect(page.get_by_role("status").filter(has_text="Authenticator enabled.")).to_be_visible()
                expect(page.get_by_text(BACKUP_CODES[0], exact=True)).to_be_visible()
                # A first step the account keeps refusing is not repaired by asking for the password again: after one more
                # try the page says so, and no password field, setup button or reload is left.
                state.update(mfa=False, enable=problem("enrollment_changed", 409), verify=None)
                page.goto(origin + "/account/security")
                before = len(enables)
                password.fill("fixture-only-password")
                setup.click()
                expect(support).to_be_visible()
                expect(setup).to_have_count(0)
                expect(password).to_have_count(0)
                expect(page.get_by_text("Reload", exact=False)).to_have_count(0)
                assert enables[before:] == [({"password": "fixture-only-password"}, None)] * 2, enables
                # The password account's two confirm steps carried no mailed code; nothing was mailed to it.
                assert verifies == [ENROL_CODE] * 5 + [None, None], verifies
                # Without a password and without email codes there is no way to enrol: the page says so.
                state.update(accounts=[], email=False)
                page.goto(origin + "/account/security")
                expect(page.get_by_text("Adding an authenticator needs a code by email, and email codes aren’t available here.")).to_be_visible()
                expect(setup).to_have_count(0)
                assert len(sends) == 1, sends

                # Hold the actual metadata request while linked accounts have loaded; never submit a proofless form.
                pattern = "**/v1/meta"
                pending_meta = []
                state["email"] = True
                def hold_meta(r):
                    pending_meta.append(r)

                page.route(pattern, hold_meta)
                with page.expect_response("**/api/auth/list-accounts"):
                    page.reload()
                expect(setup).to_be_disabled()
                expect(page.get_by_text("Checking available setup methods…")).to_be_visible()
                shot("account-security-meta-pending")
                assert pending_meta
                page.unroute(pattern, hold_meta)
                for r in pending_meta:
                    r.fulfill(status=503, json={})
                retry = page.get_by_role("button", name="Retry", exact=True)
                expect(retry).to_be_visible()
                expect(setup).to_be_disabled()
                shot("account-security-meta-retry")
                before = len(enables)
                retry.click()
                expect(mailed).to_be_visible()
                expect(setup).to_be_enabled()
                assert len(enables) == before, enables

                # The password path depends on the account list, not on the email metadata.
                state["accounts"] = [{"providerId": "credential"}]
                page.route(pattern, lambda r: r.fulfill(status=503, json={}))
                page.reload()
                expect(password).to_be_visible()
                expect(setup).to_be_enabled()
                expect(retry).to_have_count(0)
                assert not errors, errors
                context.close()
                print(f"PASS step-up {width}px {theme}: passkey, authenticator and PIN, a locked PIN, refusals, nothing set up yet, enrolment by mailed code, its wrong-code budget, a busy account, a setup the page restarts by itself, a password asked for again, and an account to refer to support", flush=True)
    finally:
        server.shutdown()
