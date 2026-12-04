"""Platform staff page (CONSOLE §2 page 6) against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

A staff manager changes platform roles: the page asks the server first (no code spent), a refusal about the change keeps
the form and the draft, and an allowed change is confirmed with a step-up code. A reader without staff management sees
the list and no write controls. Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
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
CODE = "481207"
ORG = {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_owner", "permissions": []}


def problem(code, status):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code})}


def staff_fixture():
    return [
        {"id": "raisal", "name": "Raisal Wardana", "email": EMAIL, "roles": ["platform_owner"], "suspended": False},
        {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "roles": ["platform_owner"], "suspended": False},
        {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example", "roles": ["platform_admin", "platform_developer"], "suspended": False},
    ]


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
                state = {"manage": True, "staff": staff_fixture(), "refuse": None}
                patches = []

                def me(r):
                    return r.fulfill(json={"user": {"id": "raisal", "name": "Raisal Wardana", "email": EMAIL, "platformAdmin": True}, "orgs": [ORG],
                                           "platformOwner": True, "platformRead": True, "userRead": True, "staffManage": state["manage"],
                                           "mfaEnabled": True, "authenticator": True})

                page.route("**/v1/me", me)
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/engine/users?*", lambda r: r.fulfill(json={"items": [
                    {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "suspended": False},
                    {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "suspended": False}], "next": None}))
                page.route("**/v1/engine/staff", lambda r: r.fulfill(json={"items": state["staff"], "more": False,
                                                                            "owners": sum("platform_owner" in m["roles"] for m in state["staff"]), "usable_owners": 2}))

                def change(r):
                    body = r.request.post_data_json
                    patches.append(body)
                    if state["refuse"]:
                        return r.fulfill(**state["refuse"])
                    if "code" not in body:
                        return r.fulfill(**problem("step_up_required", 403))
                    uid = urlsplit(r.request.url).path.rsplit("/", 1)[1]
                    row = next((m for m in state["staff"] if m["id"] == uid), None)
                    if row is None:
                        row = {"id": uid, "name": "Sari Wulandari", "email": "sari@nusantara.example", "roles": [], "suspended": False}
                        state["staff"].append(row)
                    row["roles"] = body["roles"] + [x for x in row["roles"] if x == "platform_developer"]
                    return r.fulfill(json={"ok": True})

                page.route("**/v1/engine/staff/*", change)

                def shot(name):
                    page.wait_for_function("document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    if phone:
                        # With a dialog open, the page behind it is not what the user touches; check the dialog's controls.
                        scope = page.get_by_role("dialog") if page.get_by_role("dialog").count() else page
                        for button in scope.get_by_role("button").all():
                            text = button.inner_text().strip() if button.is_visible() else ""
                            if text in ("Change roles", "Save roles", "Cancel", "Verify and confirm") or text.startswith("Add "):
                                assert button.bounding_box()["height"] >= 44, (name, text, button.bounding_box())
                    # Viewport frames only: a full-page capture under mobile emulation drops the coarse pointer for later states.
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def row(name):
                    return page.get_by_role("list", name="Platform staff").get_by_role("listitem").filter(has_text=name)

                # 1. The list: owner count, roles as labels, and nobody edits their own row.
                page.goto(origin + "/system/staff")
                expect(page.get_by_role("heading", name="Platform staff", exact=True)).to_be_visible()
                expect(page.get_by_text("2 of at most 3", exact=True)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("Developer", exact=True)).to_be_visible()
                own = row("Raisal Wardana").get_by_role("button", name="Change roles")
                expect(own).to_be_disabled()
                expect(page.get_by_text("Nobody changes their own platform roles. Ask another staff manager.")).to_be_visible()
                assert own.get_attribute("aria-describedby"), "the disabled control names its explanation"
                if not phone:
                    expect(page.get_by_role("link", name="Platform staff")).to_be_visible()
                shot("staff-list")

                # 2. A refusal about the change itself returns to the form with the draft, and asks for no code.
                row("Devi Lestari").get_by_role("button", name="Change roles").click()
                form = row("Devi Lestari")
                expect(form.get_by_text("Owner and Security can’t be held together while there are two or more owners.", exact=False)).to_be_visible()
                form.get_by_role("checkbox", name="Security").click()
                state["refuse"] = problem("separation_of_duties", 409)
                form.get_by_role("button", name="Save roles").click()
                expect(form.get_by_role("alert").filter(has_text="Not saved: choose Owner or Security for this person, not both.")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Security")).to_be_checked()
                expect(form.get_by_role("checkbox", name="Owner")).to_be_checked()
                expect(page.get_by_role("dialog")).to_have_count(0)
                assert patches[-1] == {"roles": ["platform_owner", "platform_security"]}, patches
                shot("staff-refused")
                state["refuse"] = None
                form.get_by_role("button", name="Cancel").click()

                # 3. An allowed change: the server asks for a code, the step-up dialog confirms, the list refreshes.
                row("Budi Santoso").get_by_role("button", name="Change roles").click()
                form = row("Budi Santoso")
                expect(form.get_by_role("checkbox", name="Admin")).to_be_checked()
                form.get_by_role("checkbox", name="Support").click()
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change platform roles for Budi Santoso")
                expect(confirm.get_by_text("New roles: Admin, Support.")).to_be_visible()
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                shot("staff-confirm")
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(row("Budi Santoso").get_by_text("Support", exact=True)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("Developer", exact=True)).to_be_visible()
                assert patches[-2:] == [{"roles": ["platform_admin", "platform_support"]},
                                        {"roles": ["platform_admin", "platform_support"], "method": "totp", "code": CODE}], patches

                # 4. Adding staff: find a user who is not staff yet, pick roles, confirm.
                page.get_by_label("Find a user to add as staff").fill("sa")
                add = page.get_by_role("button", name="Add Sari Wulandari")
                expect(add).to_be_visible()
                expect(page.get_by_role("button", name="Add Devi Lestari")).to_have_count(0)
                add.click()
                page.get_by_role("checkbox", name="Auditor").click()
                shot("staff-add")
                page.get_by_role("button", name="Save roles").click()
                page.get_by_role("dialog").get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(row("Sari Wulandari").get_by_text("Auditor", exact=True)).to_be_visible()
                assert patches[-1] == {"roles": ["platform_auditor"], "method": "totp", "code": CODE}, patches

                # 5. A reader without staff management: the list, no write controls, and a sentence saying why.
                state["manage"] = False
                count = len(patches)
                page.goto(origin + "/system/staff")
                expect(page.get_by_text("You can view staff. Changing roles needs the staff management permission.")).to_be_visible()
                expect(row("Devi Lestari")).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                expect(page.get_by_label("Find a user to add as staff")).to_have_count(0)
                assert len(patches) == count
                shot("staff-reader")
                assert not errors, errors
                context.close()
                print(f"PASS platform-staff {width}px {theme}: list, self row disabled with its reason, refusal keeps the draft, step-up confirm, add staff, reader view", flush=True)
    finally:
        server.shutdown()
