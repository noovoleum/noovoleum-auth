"""Platform staff page (CONSOLE §2 page 6) against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

A staff manager changes platform roles: the page asks the server first (no code spent), a refusal about the change keeps
the form and the draft (also one found only after the code), and an allowed change is confirmed with a step-up code. While
the staff list refreshes, an open form and its confirmation can't submit. A reader without staff management sees the list
and no write controls. Set AUTH_SCREENSHOTS=<dir> for 1440, 1024 (sidebar open) and 390 captures."""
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
ROLE_DESCRIPTIONS = [
    ("Owner", "Everything within the pinned ceiling; the only role that can change owners."),
    ("Admin", "Organizations, users, apps, the org ceiling, sessions and the audit log; not owners, security settings, signing keys or the audit export."),
    ("Security", "Security settings, the System page, sessions and the audit log with PII; not creating orgs or users, and no granting roles."),
    ("Auditor", "Every read except audit PII and secret or recovery material; no write, test or retry action."),
    ("Support", "Reads users and orgs, resends invitations, ends sessions; no role, ceiling, client or settings changes."),
]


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
            for width, theme in [(1440, "light"), (1440, "dark"), (1024, "light"), (390, "light"), (390, "dark")]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
                page = context.new_page()
                page.set_default_timeout(5000)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                state = {"manage": True, "staff": staff_fixture(), "refuse": None, "late": None, "hold": False, "more": False,
                         # One pending request (requested by this caller, so approve/deny/cancel are all offered) and one
                         # self-approved closed row: page 6 must render both, with the (Self Approved) label.
                         "elevations": [
                             {"id": "elev-pending", "subject": {"id": "tari", "name": "Tari Pending", "email": "tari@pending.example"},
                              "requester": {"id": "raisal", "name": "Raisal Wardana"}, "roles": ["platform_support"], "status": "pending",
                              "created_at": "2026-12-20T02:00:00Z", "decision_deadline": "2026-12-21T02:00:00Z",
                              "decided_by": None, "decided_at": None, "self_approved": None, "closed_by": None, "closed_at": None,
                              "can_approve": True, "can_deny": True, "can_cancel": True},
                             {"id": "elev-self", "subject": {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example"},
                              "requester": {"id": "devi", "name": "Devi Lestari"}, "roles": ["platform_admin"], "status": "approved",
                              "created_at": "2026-12-19T02:00:00Z", "decision_deadline": "2026-12-20T02:00:00Z",
                              "decided_by": {"id": "devi", "name": "Devi Lestari"}, "decided_at": "2026-12-19T03:00:00Z",
                              "self_approved": True, "closed_by": None, "closed_at": None,
                              "can_approve": False, "can_deny": False, "can_cancel": False}]}
                patches, held, elevation_posts = [], [], []
                page.clock.install()  # time flows; lets a test make the staff read stale and refetch it on reconnect

                def me(r):
                    return r.fulfill(json={"user": {"id": "raisal", "name": "Raisal Wardana", "email": EMAIL, "platformAdmin": True}, "orgs": [ORG],
                                           "platformOwner": True, "platformRead": True, "userRead": True, "staffManage": state["manage"],
                                           "elevationRequest": True, "elevationDecide": True,
                                           "mfaEnabled": True, "authenticator": True})

                page.route("**/v1/me", me)
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/engine/users?*", lambda r: r.fulfill(json={"items": [
                    {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "suspended": False},
                    {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "suspended": False},
                    {"id": "devi-a", "name": "Devi Anggraini", "email": "devi@bangchak.example", "suspended": False}], "next": None}))

                def staff_read(r):
                    if state["hold"]:
                        return held.append(r)
                    return r.fulfill(json={"items": state["staff"], "more": state["more"],
                                           "owners": sum("platform_owner" in m["roles"] for m in state["staff"]), "usable_owners": 2})

                page.route("**/v1/engine/staff", staff_read)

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
                        row = {"id": uid, "name": "Sari Wulandari", "email": "sari@nusantara.example", "roles": [], "suspended": False}
                        state["staff"].append(row)
                    row["roles"] = body["roles"] + [x for x in row["roles"] if x == "platform_developer"]
                    if uid == "raisal" and "platform_owner" not in row["roles"]:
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
                            if text in ("Change roles", "Remove my roles", "Save roles", "Cancel", "Verify and confirm") or text.startswith("Add "):
                                assert button.bounding_box()["height"] >= 44, (name, text, button.bounding_box())
                        if scope != page:
                            box = scope.get_by_role("button", name="Close", exact=True).bounding_box()
                            assert box["height"] >= 44 and box["width"] >= 44, (name, "dialog Close", box)
                        search = page.get_by_label("Find a user to add as staff")
                        if scope == page and search.count() and search.is_visible():
                            assert search.bounding_box()["height"] >= 44, (name, "staff search", search.bounding_box())
                    # Viewport frames only: a full-page capture under mobile emulation drops the coarse pointer for later states.
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def row(name):
                    return page.get_by_role("list", name="Platform staff").get_by_role("listitem").filter(has_text=name)

                # 1. The list: owner count, roles as labels; on one's own row only the roles one holds can be removed.
                page.goto(origin + "/system/staff")
                expect(page.get_by_role("heading", name="Platform staff", exact=True)).to_be_visible()
                expect(page.get_by_text("2 of at most 3", exact=True)).to_be_visible()
                expect(row("Budi Santoso").get_by_text("Developer", exact=True)).to_be_visible()
                own = row("Raisal Wardana").get_by_role("button", name="Remove my roles")
                expect(page.get_by_text("You can remove your own platform roles, not add one. Ask another staff manager to add one.")).to_be_visible()
                assert own.get_attribute("aria-describedby"), "the control names its explanation"
                if not phone:
                    expect(page.get_by_role("link", name="Platform staff")).to_be_visible()
                # Page 6's Pending approvals table: a pending row offers approve, deny and cancel; a self-approved
                # closed row carries the (Self Approved) label on the decider.
                approvals = page.get_by_role("region", name="Pending approvals")
                expect(approvals).to_be_visible()
                expect(approvals.get_by_role("heading", name="Pending approvals", exact=True)).to_be_visible()
                pending_row = approvals.locator('[data-elevation-id="elev-pending"]')
                expect(pending_row).to_contain_text("Tari Pending")
                expect(pending_row.get_by_role("button", name="Approve elevation for Tari Pending", exact=True)).to_be_visible()
                expect(pending_row.get_by_role("button", name="Deny elevation for Tari Pending", exact=True)).to_be_visible()
                expect(pending_row.get_by_role("button", name="Cancel elevation request for Tari Pending", exact=True)).to_be_visible()
                self_row = approvals.locator('[data-elevation-id="elev-self"]')
                expect(self_row).to_contain_text("Budi Santoso")
                expect(self_row.get_by_text("(Self Approved)", exact=True)).to_be_visible()
                expect(self_row.get_by_role("button")).to_have_count(0)
                shot("staff-list")
                own.click()
                expect(row("Raisal Wardana").get_by_role("checkbox", name="Owner")).to_be_enabled()
                expect(row("Raisal Wardana").get_by_role("checkbox", name="Security")).to_be_disabled()
                row("Raisal Wardana").get_by_role("button", name="Cancel").click()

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
                        assert "pointer-coarse:min-h-11" in (label.get_attribute("class") or ""), ("staff-roles", label.inner_text())
                        assert label.bounding_box()["height"] >= 44, ("staff-roles", label.inner_text(), label.bounding_box())
                shot("staff-roles")
                expect(form.get_by_text("Owner and Security can’t be held together while there are two or more owners.", exact=False)).to_be_visible()
                form.get_by_role("checkbox", name="Security").click()
                # Adding a role to Devi also offers the request path: this caller holds the request capability.
                expect(form.get_by_role("button", name="Request approval", exact=True)).to_be_visible()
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

                # 3b. A wrong code stays in the confirmation; a refusal the server finds only in the write returns to the form.
                row("Devi Lestari").get_by_role("button", name="Change roles").click()
                form = row("Devi Lestari")
                form.get_by_role("checkbox", name="Support").click()
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change platform roles for Devi Lestari")
                state["late"] = problem("step_up_failed", 403)
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm.get_by_role("alert").filter(has_text="That code isn’t right.")).to_be_visible()
                state["late"] = problem("owner_invariant", 409)
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(form.get_by_role("alert").filter(has_text="Keep at least one active owner with two-step verification")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Support")).to_be_checked()
                expect(form.get_by_role("checkbox", name="Owner")).to_be_checked()
                expect(form.get_by_role("button", name="Save roles")).to_be_enabled()
                shot("staff-late-refusal")
                state["late"] = None

                # 3c. A refresh held open: the draft stays, but neither Save nor the open confirmation can submit.
                form.get_by_role("button", name="Save roles").click()
                confirm = page.get_by_role("dialog", name="Change platform roles for Devi Lestari")
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                state["hold"] = True
                page.clock.fast_forward("00:31")  # past the read's 30 s staleTime; reconnecting refetches stale reads
                context.set_offline(True)
                context.set_offline(False)
                expect(confirm.get_by_text("Checking the current state before you can confirm…")).to_be_visible()
                assert len(held) == 1, held
                count = len(patches)
                expect(confirm.get_by_role("button", name="Verify and confirm")).to_be_disabled()
                expect(confirm.get_by_label("Authenticator code", exact=True)).not_to_be_editable()
                expect(confirm.get_by_role("button", name="Cancel")).to_be_enabled()
                expect(form.get_by_role("button", name="Save roles")).to_be_disabled()
                expect(form.get_by_text("Checking the current staff list before you can save…")).to_be_visible()
                expect(form.get_by_role("checkbox", name="Support")).to_be_checked()
                shot("staff-refreshing")
                assert len(patches) == count, patches
                state["hold"] = False
                held.pop().fulfill(json={"items": state["staff"], "more": False, "owners": 2, "usable_owners": 2})
                expect(confirm.get_by_role("button", name="Verify and confirm")).to_be_enabled()
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                expect(row("Devi Lestari").get_by_text("Support", exact=True)).to_be_visible()
                assert patches[-1] == {"roles": ["platform_owner", "platform_support"], "method": "totp", "code": CODE}, patches

                # 4. Adding staff: find a user who is not staff yet, pick roles, confirm. Picking someone else resets the draft.
                page.get_by_label("Find a user to add as staff").fill("de")
                page.get_by_role("button", name="Add Devi Anggraini").click()
                page.get_by_role("checkbox", name="Auditor").click()
                page.get_by_label("Find a user to add as staff").fill("sa")
                add = page.get_by_role("button", name="Add Sari Wulandari")
                expect(add).to_be_visible()
                expect(page.get_by_role("button", name="Add Devi Lestari")).to_have_count(0)
                add.click()
                expect(page.get_by_text("sari@nusantara.example", exact=True)).to_be_visible()
                expect(page.get_by_role("checkbox", name="Auditor")).not_to_be_checked()
                page.get_by_role("checkbox", name="Auditor").click()
                shot("staff-add")
                page.get_by_role("button", name="Save roles").click()
                page.get_by_role("dialog").get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(row("Sari Wulandari").get_by_text("Auditor", exact=True)).to_be_visible()
                assert patches[-1] == {"roles": ["platform_auditor"], "method": "totp", "code": CODE}, patches

                # 4b. A truncated list can't tell who already holds roles, so Add is off with a sentence saying why.
                state["more"] = True
                page.goto(origin + "/system/staff")
                search = page.get_by_label("Find a user to add as staff")
                expect(page.get_by_text("Showing the first 200.")).to_be_visible()
                expect(search).to_be_disabled()
                hint = page.get_by_text("Adding staff is off while only the first 200 are shown: someone you pick may already hold platform roles.")
                expect(hint).to_be_visible()
                assert search.get_attribute("aria-describedby") == hint.get_attribute("id")
                shot("staff-truncated")
                state["more"] = False

                # 4c. Removing one's own Owner role drops staff management: the page follows without a reload.
                row("Raisal Wardana").get_by_role("button", name="Remove my roles").click()
                row("Raisal Wardana").get_by_role("checkbox", name="Owner").click()
                row("Raisal Wardana").get_by_role("button", name="Save roles").click()
                page.get_by_role("dialog").get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(page.get_by_text("You can view staff. Changing roles needs the staff management permission.")).to_be_visible()
                expect(page.get_by_role("button", name="Change roles")).to_have_count(0)
                assert patches[-1] == {"roles": [], "method": "totp", "code": CODE}, patches

                # 4d. Empty staff list: explains what is missing and focuses the add-staff search input.
                saved_staff = state["staff"]
                state["manage"] = True
                state["staff"] = []
                page.goto(origin + "/system/staff")
                expect(page.get_by_role("heading", name="No platform staff yet", exact=True)).to_be_visible()
                find_user = page.get_by_role("button", name="Find a user", exact=True)
                expect(find_user).to_be_visible()
                if phone:
                    assert find_user.bounding_box()["height"] >= 44
                find_user.click()
                expect(page.get_by_label("Find a user to add as staff")).to_be_focused()
                state["staff"] = saved_staff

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

                # 6. Request mode (desktop only): a role grant's prompt names the decide permission and self-approval,
                # never the owner-only wording; a draft mixing additions and removals is refused in plain words.
                if not phone:
                    # Sari as a plain Security holder: adding Support is a role grant (not self), so the button appears.
                    state["staff"] = [{"id": "raisal", "name": "Raisal Wardana", "email": EMAIL, "roles": ["platform_owner"], "suspended": False},
                                      {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example", "roles": ["platform_owner"], "suspended": False},
                                      {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example", "roles": ["platform_admin"], "suspended": False},
                                      {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "roles": ["platform_security"], "suspended": False}]
                    state["manage"] = True
                    page.goto(origin + "/system/staff")
                    row("Sari Wulandari").get_by_role("button", name="Change roles").click()
                    sari_form = row("Sari Wulandari")
                    sari_form.get_by_role("checkbox", name="Support").click()
                    sari_form.get_by_role("button", name="Request approval", exact=True).click()
                    dialog = page.get_by_role("dialog", name="Request elevation for Sari Wulandari")
                    expect(dialog).to_be_visible()
                    expect(dialog.get_by_text("Anyone who can decide may approve it, yourself included; your own approval is shown as Self Approved.", exact=False)).to_be_visible()
                    expect(dialog.get_by_text("Another owner must approve it.", exact=False)).to_have_count(0)
                    expect(dialog.get_by_label("Authenticator code", exact=True)).to_be_focused()
                    dialog.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                    expect(dialog).to_have_count(0)
                    assert any(p["url"] == "/v1/engine/elevation-requests" and p["body"].get("roles") == ["platform_support"]
                               for p in elevation_posts), elevation_posts
                    # A mixed draft: add Owner while removing Security (two owners exist). The request path refuses it
                    # in plain words and posts nothing.
                    row("Sari Wulandari").get_by_role("button", name="Change roles").click()
                    sari_form = row("Sari Wulandari")
                    sari_form.get_by_role("checkbox", name="Security").click()
                    sari_form.get_by_role("checkbox", name="Owner").click()
                    before = len(elevation_posts)
                    sari_form.get_by_role("button", name="Request approval", exact=True).click()
                    expect(sari_form.get_by_role("alert").filter(has_text="Requesting approval only adds roles. To remove a role too, save the removal on its own first.")).to_be_visible()
                    assert len(elevation_posts) == before, elevation_posts
                    sari_form.get_by_role("button", name="Cancel", exact=True).click()

                assert not errors, errors
                context.close()
                print(f"PASS platform-staff {width}px {theme}: list, self row removes only, refusals keep the draft (preflight and late), "
                      "held refresh blocks Save and Confirm, step-up confirm, add staff resets per user, truncated list, reader view", flush=True)
    finally:
        server.shutdown()
