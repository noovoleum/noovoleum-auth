"""Instance admins page (CONSOLE §2 page 6) against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

An instance owner changes instance roles: the page asks the server first (no code spent), a refusal about the change keeps
the form and the draft (also one found only after the code), and an allowed change is confirmed with a step-up code. While
the staff list refreshes, an open form and its confirmation can't submit. A reader without staff management sees the list
and no write controls. Set AUTH_SCREENSHOTS=<dir> for 1440, 1024 (sidebar open) and 390 captures."""
import json
import re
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

EMAIL = "ratna@noovoleum.example"
CODE = "481207"
ORG = {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_owner", "permissions": []}
ROLE_DESCRIPTIONS = [
    ("Instance owner", "Everything, including changing instance owners."),
    ("Instance manager", "Manages organizations, their apps and features, users, applications and sessions. Reads the audit log, but can’t export it or change security settings."),
    ("Security manager", "Manages security settings, the system and sessions. Can read and export the audit log with personal data, but can’t create users or give roles."),
    ("Auditor", "Reads instance records and settings, excluding personal data in the audit log. Can’t change, test or retry anything."),
    ("Support", "Reads users and organizations, resends invitations and ends sessions. Can’t change roles or settings."),
]


def problem(code, status):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code})}


def staff_fixture():
    return [
        {"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "roles": ["platform_owner"], "suspended": False, "eligible": True},
        {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "roles": ["platform_owner"], "suspended": False, "eligible": True},
        {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example", "roles": ["platform_admin", "platform_developer"], "suspended": False, "eligible": True},
    ]


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
            for width, theme in [(1440, "light"), (1440, "dark"), (1024, "light"), (390, "light"), (390, "dark")]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
                page = context.new_page()
                page.set_default_timeout(5000)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                state = {"manage": True, "staff": staff_fixture(), "refuse": None, "late": None, "hold": False, "more": False, "users_down": False, "staff_down": False,
                         # No requests here: this suite only files them; the approvals suite has the queue.
                         "elevations": [],
                         # The platform organization's member list, as the roster read answers it.
                         "members": [{"id": "m-ratna", "user_id": "ratna", "name": "Ratna Wibowo", "email": EMAIL,
                                      "role": "platform_owner", "created_at": "2026-10-01T03:00:00Z"}]}
                patches, held, elevation_posts = [], [], []
                page.clock.install()  # time flows; lets a test make the staff read stale and refetch it on reconnect

                def me(r):
                    return r.fulfill(json={"user": {"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "platformAdmin": True}, "orgs": [ORG],
                                           "platformOwner": True, "platformRead": True, "userRead": True, "staffManage": state["manage"],
                                           "elevationRequest": True, "elevationDecide": True,
                                           "mfaEnabled": True, "authenticator": True})

                page.route("**/v1/me", me)
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/engine/users?*", lambda r: r.fulfill(**problem("unavailable", 503)) if state["users_down"] else r.fulfill(json={"items": [
                    {"id": "tono", "name": "Tono Hartono", "email": "tono@cedar.example", "suspended": False},
                    {"id": "wulan", "name": "Wulan Pertiwi", "email": "wulan@cedar.example", "suspended": False, "instance_admin_allowed": False},
                    {"id": "putri", "name": "Putri Ayu", "email": "putri@nusantara.example", "suspended": False, "instance_admin_allowed": False}], "next": None} if "after=devi-a" in r.request.url else {"items": [
                    {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "suspended": False, "instance_admin_allowed": True},
                    {"id": "rina", "name": "Rina Putri", "email": "rina@cedar.example", "suspended": True},
                    {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "suspended": False},
                    {"id": "devi-a", "name": "Devi Anggraini", "email": "devi@cendana.example", "suspended": False, "instance_admin_allowed": True}], "next": "devi-a"}))

                def staff_read(r):
                    if state["hold"]:
                        return held.append(r)
                    if state["staff_down"]:
                        return r.fulfill(**problem("unavailable", 503))
                    return r.fulfill(json={"items": state["staff"], "more": state["more"],
                                           "owners": sum("platform_owner" in m["roles"] for m in state["staff"]), "usable_owners": 2, "domains": ["noovoleum.example", "nusantara.example", "cendana.example"]})

                page.route("**/v1/engine/staff", staff_read)
                page.route("**/v1/engine/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": state["members"]}))

                def change(r):
                    body = r.request.post_data_json
                    patches.append(body)
                    if state["refuse"]:
                        return r.fulfill(**state["refuse"])
                    if "code" not in body:
                        return r.fulfill(**problem("step_up_required", 403))
                    if state["late"]:
                        return r.fulfill(**state["late"])
                    uid = urlsplit(r.request.url).path.rsplit("/", 1)[1]
                    row = next((m for m in state["staff"] if m["id"] == uid), None)
                    if row is None:
                        row = {"id": uid, "name": "Sari Wulandari", "email": "sari@nusantara.example", "roles": [], "suspended": False, "eligible": True}
                        state["staff"].append(row)
                    row["roles"] = body["roles"] + [x for x in row["roles"] if x == "platform_developer"]
                    if not any(m["user_id"] == uid for m in state["members"]):
                        state["members"].append({"id": f"m-{uid}", "user_id": uid, "name": row["name"], "email": row["email"],
                                                 "role": "member", "created_at": "2026-10-02T03:00:00Z"})
                    if uid == "ratna" and "platform_owner" not in row["roles"]:
                        state["manage"] = False  # the server stops granting staff management with the owner role
                    return r.fulfill(json={"ok": True})

                page.route("**/v1/engine/staff/*", change)
                def elevation_post(r):
                    elevation_posts.append({"method": r.request.method, "url": urlsplit(r.request.url).path, "body": r.request.post_data_json})
                    return r.fulfill(json={"ok": True})
                page.route("**/v1/engine/elevation-requests/*", elevation_post)
                page.route("**/v1/engine/elevation-requests", lambda r: elevation_post(r) if r.request.method == "POST" else r.fulfill(json={"can_request": True, "items": state["elevations"]}))

                def shot(name):
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    if phone:
                        # With a dialog open, the page behind it is not what the user touches; check the dialog's controls.
                        scope = page.get_by_role("dialog") if page.get_by_role("dialog").count() else page
                        for button in scope.get_by_role("button").all():
                            text = button.inner_text().strip() if button.is_visible() else ""
                            if text in ("Change roles", "Remove my roles", "Save roles", "Cancel", "Change", "Add", "Load more") or text.startswith("Add "):
                                assert button.bounding_box()["height"] >= 44, (name, text, button.bounding_box())
                        if scope != page:
                            box = scope.get_by_role("button", name="Close", exact=True).bounding_box()
                            assert box["height"] >= 44 and box["width"] >= 44, (name, "dialog Close", box)
                        search = page.get_by_label("Search users")
                        if search.count():
                            assert search.bounding_box()["height"] >= 44, (name, "staff search", search.bounding_box())
                    # Viewport frames only: a full-page capture under mobile emulation drops the coarse pointer for later states.
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def row(name):
                    return page.get_by_role("list", name="Instance admins").get_by_role("listitem").filter(has_text=name)

                def visit(path):
                    """An in-app navigation: the query cache and the browser history survive it, unlike page.goto."""
                    page.evaluate("path => history.pushState(null, '', path)", path)

                # 1. The list: owner count, roles as labels; on one's own row only the roles one holds can be removed.
                page.goto(origin + "/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()
                expect(page.get_by_text("2 of at most 3", exact=True)).to_be_visible()
                expect(page.get_by_text("noovoleum.example, nusantara.example, cendana.example", exact=True)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("Developer", exact=True)).to_be_visible()
                own = row("Ratna Wibowo").get_by_role("button", name="Remove my roles")
                expect(page.get_by_text("You can remove your own roles, not add one. Ask another instance owner to add one.")).to_be_visible()
                assert own.get_attribute("aria-describedby"), "the control names its explanation"
                if not phone:
                    expect(page.get_by_role("link", name="Instance admins")).to_be_visible()
                # No request is waiting, so nothing about requests is shown (approvals suite: when there are some).
                expect(page.get_by_role("region")).to_have_count(0)
                shot("staff-list")
                own.click()
                expect(row("Ratna Wibowo").get_by_role("checkbox", name="Instance owner")).to_be_enabled()
                expect(row("Ratna Wibowo").get_by_role("checkbox", name="Security manager")).to_be_disabled()
                row("Ratna Wibowo").get_by_role("button", name="Cancel").click()

                # 2. A refusal about the change itself returns to the form with the draft, and asks for no code.
                row("Devi Lestari").get_by_role("button", name="Change roles").click()
                form = row("Devi Lestari")
                expect(form.get_by_role("checkbox")).to_have_count(len(ROLE_DESCRIPTIONS))
                for role_name, role_desc in ROLE_DESCRIPTIONS:
                    box = form.get_by_role("checkbox", name=role_name, exact=True)
                    expect(box).to_be_visible()
                    desc = form.get_by_text(role_desc, exact=True)
                    expect(desc).to_be_visible()
                    # the description is the checkbox's accessible description; the name stays the role label
                    expect(box).to_have_attribute("aria-describedby", desc.get_attribute("id"))
                if phone:
                    for label in form.locator("label").all():
                        assert label.evaluate("e => e.offsetHeight") >= 44, ("staff-roles", label.inner_text(), label.bounding_box())
                shot("staff-roles")
                expect(form.get_by_text("Instance owner and Security manager can’t be held together while there are two or more owners.", exact=False)).to_be_visible()
                form.get_by_role("checkbox", name="Security manager").click()
                # Every role is given directly.
                expect(form.get_by_role("button", name="Request approval", exact=True)).to_have_count(0)
                state["refuse"] = problem("separation_of_duties", 409)
                form.get_by_role("button", name="Save roles").click()
                expect(form.get_by_role("alert").filter(has_text="Not saved: choose Instance owner or Security manager for this person, not both.")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Security manager")).to_be_checked()
                expect(form.get_by_role("checkbox", name="Instance owner")).to_be_checked()
                expect(page.get_by_role("dialog")).to_have_count(0)
                assert patches[-1] == {"roles": ["platform_owner", "platform_security"]}, patches
                shot("staff-refused")
                state["refuse"] = problem("instance_admin_domain", 409)
                form.get_by_role("button", name="Save roles").click()
                expect(form.get_by_role("alert").filter(has_text="Not saved: this person’s address isn’t verified or isn’t on an allowed domain")).to_be_visible()
                state["refuse"] = None
                form.get_by_role("button", name="Cancel").click()

                # 3. An allowed change: the server asks for a code, the step-up dialog confirms, the list refreshes.
                #    The platform organization's member list is read first, so it is cached when the change is made.
                page.goto(origin + "/orgs/noovoleum/members")
                expect(page.get_by_text("Ratna Wibowo (you)", exact=True)).to_be_visible()
                expect(page.get_by_text("Budi Santoso", exact=True)).to_have_count(0)
                visit("/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()
                row("Budi Santoso").get_by_role("button", name="Change roles").click()
                form = row("Budi Santoso")
                expect(form.get_by_role("checkbox", name="Instance manager")).to_be_checked()
                form.get_by_role("checkbox", name="Support").click()
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change instance roles for Budi Santoso")
                expect(confirm.get_by_text("New roles: Instance manager, Support.")).to_be_visible()
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                shot("staff-confirm")
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(row("Budi Santoso").get_by_text("Support", exact=True)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("Developer", exact=True)).to_be_visible()
                assert patches[-2:] == [{"roles": ["platform_admin", "platform_support"]},
                                        {"roles": ["platform_admin", "platform_support"], "method": "totp", "code": CODE}], patches
                # Back on the member list without a reload: the person just granted a role is on it, with no old count.
                visit("/orgs/noovoleum/members")
                expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
                expect(page.get_by_text("Ratna Wibowo (you)", exact=True)).to_be_visible()
                shot("members-after-grant")
                visit("/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()

                # 3b. A wrong code stays in the confirmation; a refusal the server finds only in the write returns to the form.
                row("Devi Lestari").get_by_role("button", name="Change roles").click()
                form = row("Devi Lestari")
                form.get_by_role("checkbox", name="Support").click()
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change instance roles for Devi Lestari")
                state["late"] = problem("step_up_failed", 403)
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm.get_by_role("alert").filter(has_text="Wrong code. Try again.")).to_be_visible()
                state["late"] = problem("owner_invariant", 409)
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(form.get_by_role("alert").filter(has_text="Keep at least one active owner with two-step verification")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Support")).to_be_checked()
                expect(form.get_by_role("checkbox", name="Instance owner")).to_be_checked()
                expect(form.get_by_role("button", name="Save roles")).to_be_enabled()
                shot("staff-late-refusal")
                state["late"] = None

                # 3c. A refresh held open: the draft stays, but neither Save nor the open confirmation can submit.
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change instance roles for Devi Lestari")
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                state["hold"] = True
                page.clock.fast_forward("00:31")  # past the read's 30 s staleTime; reconnecting refetches stale reads
                context.set_offline(True)
                context.set_offline(False)
                expect(confirm.get_by_text("Checking the current state before you can confirm…")).to_be_visible()
                for _ in range(500):  # the page says so as the read starts, a moment before the request reaches this fixture
                    if held:
                        break
                    page.wait_for_timeout(10)
                assert len(held) == 1, held
                count = len(patches)
                expect(confirm.get_by_role("button", name="Change", exact=True)).to_be_disabled()
                expect(confirm.get_by_label("Authenticator code", exact=True)).not_to_be_editable()
                expect(confirm.get_by_role("button", name="Cancel")).to_be_enabled()
                expect(form.get_by_role("button", name="Save roles")).to_be_disabled()
                expect(form.get_by_text("Checking the current list before you can save…")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Support")).to_be_checked()
                shot("staff-refreshing")
                assert len(patches) == count, patches
                state["hold"] = False
                held.pop().fulfill(json={"items": state["staff"], "more": False, "owners": 2, "usable_owners": 2, "domains": ["noovoleum.example", "nusantara.example", "cendana.example"]})
                expect(confirm.get_by_role("button", name="Change", exact=True)).to_be_enabled()
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(row("Devi Lestari").get_by_text("Support", exact=True)).to_be_visible()
                assert patches[-1] == {"roles": ["platform_owner", "platform_support"], "method": "totp", "code": CODE}, patches

                # 4. Adding staff: find a user who is not staff yet, pick roles, confirm. Picking someone else resets the draft.
                # Every user is listed before anything is typed, and says why someone cannot be picked.
                open_picker = page.get_by_role("button", name="Add instance admin", exact=True)
                # Tono got a role elsewhere since this page read its list: opening the picker reads it again.
                state["staff"].append({"id": "tono", "name": "Tono Hartono", "email": "tono@cedar.example", "roles": ["platform_support"], "suspended": False, "eligible": False})
                open_picker.click()
                picker = page.get_by_role("dialog", name="Add instance admin")
                users = picker.get_by_role("list", name="Users").get_by_role("listitem")
                expect(users).to_have_count(4)
                expect(users.filter(has_text="Devi Lestari")).to_contain_text("Already an instance admin")
                expect(users.filter(has_text="Rina Putri")).to_contain_text("Suspended")
                for taken in ("Devi Lestari", "Rina Putri"):
                    expect(picker.get_by_role("button", name=f"Add {taken}")).to_have_count(0)
                shot("staff-pick")
                picker.get_by_role("button", name="Load more", exact=True).click()
                expect(users).to_have_count(7)
                expect(users.filter(has_text="Tono Hartono")).to_contain_text("Already an instance admin")
                # Only a verified address on a listed domain can be picked.
                expect(users.filter(has_text="Wulan Pertiwi")).to_contain_text("Not on an allowed domain")
                expect(users.filter(has_text="Putri Ayu")).to_contain_text("Address not verified")
                expect(picker.get_by_role("button", name=re.compile("^Add (Wulan|Putri)"))).to_have_count(0)
                expect(picker.get_by_role("button", name="Load more", exact=True)).to_have_count(0)
                with page.expect_request(lambda r: "/v1/engine/users?" in r.url and "q=devi" in r.url):
                    picker.get_by_label("Search users").fill("devi")
                picker.get_by_role("button", name="Add Devi Anggraini").click()
                expect(picker).to_have_count(0)
                page.get_by_role("checkbox", name="Auditor").click()
                open_picker.click()
                picker.get_by_role("button", name="Add Sari Wulandari").click()
                expect(page.get_by_text("sari@nusantara.example", exact=True)).to_be_visible()
                # Tono holds a role from before the list: the page says it does nothing.
                expect(row("Tono Hartono").get_by_text("No access", exact=True)).to_be_visible()
                expect(row("Tono Hartono").get_by_text("These roles do nothing", exact=False)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("No access", exact=True)).to_have_count(0)
                expect(page.get_by_role("checkbox", name="Auditor")).not_to_be_checked()
                page.get_by_role("checkbox", name="Auditor").click()
                shot("staff-add")
                page.get_by_role("button", name="Save roles").click()
                page.get_by_role("dialog").get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(row("Sari Wulandari").get_by_text("Auditor", exact=True)).to_be_visible()
                assert patches[-1] == {"roles": ["platform_auditor"], "method": "totp", "code": CODE}, patches

                # The list outgrows its first 200 while the picker is open, and a reread of users fails: nobody can be
                # picked, and Retry reads the users again.
                # A change of roles drops the picker's cached users, so a reread of users that fails leaves nobody to
                # pick at all, and Retry reads them again.
                page.clock.fast_forward(31_000)
                state.update(more=True, users_down=True)
                open_picker.click()
                expect(page.get_by_text("Showing the first 200.")).to_be_visible()
                expect(picker.get_by_role("alert")).to_be_visible()
                expect(picker.get_by_role("button", name=re.compile("^Add "))).to_have_count(0)
                state["users_down"] = False
                with page.expect_response(lambda r: "/v1/engine/users?" in r.url and r.ok):
                    picker.get_by_role("button", name="Retry", exact=True).click()
                expect(picker.get_by_role("alert")).to_have_count(0)
                expect(picker.get_by_role("button", name="Add Devi Anggraini")).to_be_disabled()

                # 4b. A truncated list can't tell who already holds roles, so Add is off with a sentence saying why.
                state["more"] = True
                page.goto(origin + "/system/staff")
                add = page.get_by_role("button", name="Add instance admin", exact=True)
                expect(page.get_by_text("Showing the first 200.")).to_be_visible()
                expect(add).to_be_disabled()
                hint = page.get_by_text("Adding is off while only the first 200 are shown: someone you pick may already hold a role.")
                expect(hint).to_be_visible()
                assert add.get_attribute("aria-describedby") == hint.get_attribute("id")
                shot("staff-truncated")
                state["more"] = False

                # 4c. Removing one's own Owner role drops staff management: the page follows without a reload.
                row("Ratna Wibowo").get_by_role("button", name="Remove my roles").click()
                row("Ratna Wibowo").get_by_role("checkbox", name="Instance owner").click()
                row("Ratna Wibowo").get_by_role("button", name="Save roles").click()
                page.get_by_role("dialog").get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(page.get_by_text("You can view this list. Only an instance owner can change it.")).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                assert patches[-1] == {"roles": [], "method": "totp", "code": CODE}, patches

                # 4d. Empty staff list: explains what is missing and opens the list of users.
                saved_staff = state["staff"]
                state["manage"] = True
                state["staff"] = []
                page.goto(origin + "/system/staff")
                expect(page.get_by_role("heading", name="No instance admins yet", exact=True)).to_be_visible()
                find_user = page.get_by_role("button", name="Add instance admin", exact=True)
                expect(find_user).to_be_visible()
                if phone:
                    assert find_user.bounding_box()["height"] >= 44
                find_user.click()
                expect(page.get_by_role("dialog", name="Add instance admin")).to_be_visible()
                state["staff"] = saved_staff

                # 4e. Loading and failed staff reads: neither shows a list or write controls; Retry reads again.
                state["hold"] = True
                page.goto(origin + "/system/staff")
                for _ in range(500):
                    if held:
                        break
                    page.wait_for_timeout(10)
                assert len(held) == 1, held
                expect(page.get_by_role("status", name="Loading instance admins")).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                shot("staff-loading")
                state["hold"] = False
                held.pop().fulfill(json={"items": state["staff"], "more": False, "owners": 2, "usable_owners": 2,
                                         "domains": ["noovoleum.example", "nusantara.example", "cendana.example"]})
                expect(row("Devi Lestari")).to_be_visible()
                state["staff_down"] = True
                page.goto(origin + "/system/staff")
                expect(page.get_by_text("Could not load instance admins", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                shot("staff-failed")
                state["staff_down"] = False
                page.get_by_role("button", name="Retry", exact=True).click()
                expect(row("Devi Lestari")).to_be_visible()

                # 5. A reader without staff management: the list, no write controls, and a sentence saying why.
                state["manage"] = False
                count = len(patches)
                page.goto(origin + "/system/staff")
                expect(page.get_by_text("You can view this list. Only an instance owner can change it.")).to_be_visible()
                expect(row("Devi Lestari")).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                expect(page.get_by_role("button", name="Add instance admin")).to_have_count(0)
                assert len(patches) == count
                shot("staff-reader")

                # 6. With two owners, a third is added directly: Save asks for a confirmation, never for an approval.
                if not phone:
                    state["staff"] = [{"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "roles": ["platform_owner"], "suspended": False},
                                      {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "roles": ["platform_owner"], "suspended": False},
                                      {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example", "roles": ["platform_admin"], "suspended": False}]
                    state["manage"] = True
                    page.goto(origin + "/system/staff")
                    row("Budi Santoso").get_by_role("button", name="Change roles").click()
                    budi = row("Budi Santoso")
                    budi.get_by_role("checkbox", name="Instance owner").click()
                    expect(budi.get_by_text("Every owner is told by email when an owner is added.", exact=False)).to_be_visible()
                    expect(budi.get_by_role("button", name="Request approval", exact=True)).to_have_count(0)
                    shot("staff-add-owner")
                    budi.get_by_role("button", name="Save roles", exact=True).click()
                    dialog = page.get_by_role("dialog", name="Change instance roles for Budi Santoso")
                    expect(dialog.get_by_text("New roles: Instance owner, Instance manager. Every owner is told by email.", exact=True)).to_be_visible()
                    shot("staff-add-owner-confirm")
                    dialog.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                    expect(dialog).to_have_count(0)
                    assert patches[-1] == {"roles": ["platform_owner", "platform_admin"], "method": "totp", "code": CODE}, patches
                    assert elevation_posts == [], elevation_posts
                    expect(page.get_by_text("3 of at most 3", exact=True)).to_be_visible()

                assert not errors, errors
                context.close()
                print(f"PASS platform-staff {width}px {theme}: list, self row removes only, refusals keep the draft (preflight and late), "
                      "held refresh blocks Save and Confirm, step-up confirm, add staff resets per user, truncated list, reader view", flush=True)
    finally:
        server.shutdown()
