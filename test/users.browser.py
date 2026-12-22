"""System Users add-user flow against the built SPA with synthetic HTTP fixtures.

The form opens only with auth:user:manage; the draft is carried into the same step-up confirmation used by other
critical user actions, and success lands on the new passwordless user's detail page with the email-code toast.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit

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

OPERATOR = "raisal@noovoleum.example"
CODE = "481207"
NEW_EMAIL = "devi@nusantara.example"
NEW_NAME = "Devi Lestari"
NEW_USER = {"id": "user-new", "name": NEW_NAME, "email": NEW_EMAIL, "suspended": False, "memberships": [], "apps": [], "sessions": []}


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
                state = {"manage": True, "sent": False, "taken": False}
                posts, sends = [], []

                def fixture(pattern, body, status=200):
                    page.route(pattern, lambda r: r.fulfill(status=status, json=body))

                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "raisal", "name": "Raisal Wardana", "email": OPERATOR, "platformAdmin": False},
                                                                 "orgs": [], "userRead": True, "userManage": state["manage"],
                                                                 "mfaEnabled": False, "authenticator": False}))
                fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik", "emailCode": True,
                                       "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
                fixture("**/v1/setup", {"code": "not_found"}, 404)
                fixture("**/v1/me/apps", [])
                fixture("**/v1/me/apps/overview", [])
                deleted_user = {"id": "user-deleted", "name": "Budi Santoso", "email": "budi@nusantara.example", "suspended": False,
                                "deleted_at": "2026-12-02T08:00:00Z", "memberships": [], "apps": [], "sessions": []}
                def user_list(route):
                    query = parse_qs(urlsplit(route.request.url).query)
                    items = [deleted_user] if query.get("deleted") == ["true"] else []
                    route.fulfill(json={"items": items, "next": None})
                page.route("**/v1/engine/users?*", user_list)
                fixture("**/v1/engine/users/user-new", NEW_USER)

                def create(r):
                    posts.append(r.request.post_data_json)
                    if state["taken"]:
                        return r.fulfill(status=409, json={"code": "email_taken"})
                    return r.fulfill(json={"ok": True, "id": "user-new"})

                def send_code(r):
                    sends.append((r.request.method, r.request.post_data))
                    state["sent"] = True
                    return r.fulfill(json={"ok": True})

                page.route("**/v1/engine/users", create)
                page.route("**/v1/step-up/email-code", send_code)
                page.route("**/api/auth/**", lambda r: r.fulfill(status=404, json={}))

                def shot(name):
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    dialog = page.get_by_role("dialog")
                    if dialog.count():
                        box = dialog.bounding_box()
                        assert box["x"] >= 0 and box["x"] + box["width"] <= width and box["height"] <= 900, (name, box)
                        if phone:
                            for label in ("Cancel", "Continue", "Verify and confirm", "Send code", "Resend code"):
                                control = dialog.get_by_role("button", name=label, exact=True)
                                if control.count():
                                    assert control.bounding_box()["height"] >= 44, (name, label, control.bounding_box())
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                if phone:
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

                page.goto(origin + "/system/users")
                expect(page.get_by_role("heading", name="Users", exact=True)).to_be_visible()
                expect(page.get_by_role("heading", name="No users yet", exact=True)).to_be_visible()
                search = page.get_by_role("searchbox", name="Search users")
                search.fill("nobody")
                expect(page.get_by_role("heading", name="No matching users", exact=True)).to_be_visible()
                clear_search = page.get_by_role("button", name="Clear search", exact=True)
                expect(clear_search).to_be_visible()
                if phone:
                    assert clear_search.bounding_box()["height"] >= 44
                clear_search.click()
                expect(page.get_by_role("heading", name="No users yet", exact=True)).to_be_visible()
                expect(page.get_by_role("link", name="Budi Santoso")).to_have_count(0)
                page.get_by_role("button", name="Show deleted", exact=True).click()
                expect(page.get_by_role("link", name="Budi Santoso")).to_be_visible()
                expect(page.get_by_role("link", name="Budi Santoso").locator("xpath=ancestor::li[1]").get_by_text("Deleted", exact=True)).to_be_visible()
                page.get_by_role("button", name="Show deleted", exact=True).click()
                expect(page.get_by_role("link", name="Budi Santoso")).to_have_count(0)
                shot("users-add-entry")
                page.get_by_role("button", name="Add user", exact=True).click()
                form = page.get_by_role("dialog", name="Add user")
                expect(form.get_by_text("Create a passwordless account.", exact=False)).to_be_visible()
                expect(form.get_by_label("Your password")).to_have_count(0)
                form.get_by_label("Email", exact=True).fill(NEW_EMAIL.upper())
                form.get_by_label("Name", exact=True).fill(f"  {NEW_NAME}  ")
                shot("users-add-form")
                form.get_by_role("button", name="Continue", exact=True).click()

                confirm = page.get_by_role("dialog", name="Add user")
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                expect(confirm.get_by_text(f"Create a passwordless account for {NEW_EMAIL}.", exact=False)).to_be_visible()
                expect(confirm.get_by_label("Your password")).to_have_count(0)
                confirm.get_by_role("button", name="Send code", exact=True).click()
                expect(confirm.get_by_text(f"We emailed a 6-digit code to {OPERATOR}.", exact=False)).to_be_visible()
                expect(confirm.get_by_label("Email code", exact=True)).to_be_visible()
                shot("users-add-step-up")
                confirm.get_by_label("Email code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                assert posts == [{"email": NEW_EMAIL, "name": NEW_NAME, "method": "email", "code": CODE}], posts
                assert sends == [("POST", None)], sends

                expect(page).to_have_url(f"{origin}/system/users/user-new")
                expect(page.get_by_role("heading", name=NEW_NAME, exact=True)).to_be_visible()
                expect(page.locator("[data-slot=toast-title]", has_text=f"{NEW_EMAIL} can now sign in with an email code.")).to_be_visible()  # not its announced copy
                shot("users-add-success")

                # A refusal about the draft returns to the editable form with the draft intact (R-pr66 N1).
                state["taken"] = True
                page.goto(origin + "/system/users")
                page.get_by_role("button", name="Add user", exact=True).click()
                form = page.get_by_role("dialog", name="Add user")
                form.get_by_label("Email", exact=True).fill(NEW_EMAIL)
                form.get_by_label("Name", exact=True).fill(NEW_NAME)
                form.get_by_role("button", name="Continue", exact=True).click()
                confirm = page.get_by_role("dialog", name="Add user")
                confirm.get_by_role("button", name="Send code", exact=True).click()
                # The code field is read-only while the send is in flight; type once it has landed.
                expect(confirm.get_by_text(f"We emailed a 6-digit code to {OPERATOR}.", exact=False)).to_be_visible()
                confirm.get_by_label("Email code", exact=True).press_sequentially(CODE)
                form = page.get_by_role("dialog", name="Add user")
                expect(form.get_by_role("alert")).to_have_text("A user with this email already exists.")
                expect(form.get_by_label("Email", exact=True)).to_have_value(NEW_EMAIL)
                expect(form.get_by_label("Name", exact=True)).to_have_value(NEW_NAME)
                shot("users-add-taken")
                form.get_by_role("button", name="Cancel", exact=True).click()
                state["taken"] = False
                # Email sign-in confirmed off: the button stays disabled and the reason is on screen, not in a tooltip.
                fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik", "emailCode": False,
                                       "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
                page.goto(origin + "/system/users")
                # The reason first, so the disabled check sees the settled state, not the loading one (R-pr66-r3 R2).
                expect(page.get_by_text("Adding users needs email sign-in, which is off here.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Add user", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Add user", exact=True)).to_have_accessible_description("Adding users needs email sign-in, which is off here.")
                shot("users-add-off")
                state["manage"] = False
                page.goto(origin + "/system/users")
                expect(page.get_by_role("button", name="Add user", exact=True)).to_have_count(0)
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
