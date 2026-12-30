"""Approvals page against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

The pending queue is deadline-ordered with a live countdown and Approve/Deny/Cancel controls from the row capabilities.
Approve goes through the console's step-up confirmation; deny uses the deliberate double-click confirmation. Closed rows
keep their decider, including the (Self Approved) marker, and resolving every pending row shows the honest empty state.
Set AUTH_SCREENSHOTS=<dir> for 1440, 1024 (sidebar open) and 390 captures."""
import json
import os
from datetime import datetime, timedelta, timezone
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


def iso(delta):
    return (datetime.now(timezone.utc) + delta).isoformat(timespec="seconds").replace("+00:00", "Z")


def elevation_fixture():
    created = iso(timedelta(hours=-2))
    return [
        # Deliberately not deadline-ordered in the response: the page owns that ordering.
        # Pending deadlines are created_at + 24h (server trigger), and can_* mirror elevationList's
        # predicates: approve needs a non-requester decider (second-owner rule on owner rows),
        # deny is any eligible decider, cancel is the requester only.
        {"id": "elev-later", "subject": {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example"},
         "requester": {"id": "ratna", "name": "Ratna Wibowo"}, "roles": ["platform_owner"], "status": "pending",
         "created_at": iso(timedelta(hours=-21, minutes=-59)), "decision_deadline": iso(timedelta(hours=2, minutes=1)),
         "decided_by": None, "decided_at": None, "self_approved": None, "closed_by": None, "closed_at": None,
         "can_approve": False, "can_deny": True, "can_cancel": True},
        {"id": "elev-soon", "subject": {"id": "sari", "name": "Sari Wulandari", "email": "sari@noovoleum.example"},
         "requester": {"id": "devi", "name": "Devi Lestari"}, "roles": ["platform_support"], "status": "pending",
         "created_at": iso(timedelta(seconds=-86335)), "decision_deadline": iso(timedelta(seconds=65)),
         "decided_by": None, "decided_at": None, "self_approved": None, "closed_by": None, "closed_at": None,
         "can_approve": True, "can_deny": True, "can_cancel": False},
        {"id": "elev-self", "subject": {"id": "devi", "name": "Devi Lestari", "email": "devi@noovoleum.example"},
         "requester": {"id": "devi", "name": "Devi Lestari"}, "roles": ["platform_admin"], "status": "approved",
         "created_at": iso(timedelta(days=-1)), "decision_deadline": iso(timedelta(hours=20)),
         "decided_by": {"id": "devi", "name": "Devi Lestari"}, "decided_at": iso(timedelta(hours=-20)),
         "self_approved": True, "closed_by": None, "closed_at": None,
         "can_approve": False, "can_deny": False, "can_cancel": False},
        {"id": "elev-denied", "subject": {"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL},
         "requester": {"id": "budi", "name": "Budi Santoso"}, "roles": ["platform_security"], "status": "denied",
         "created_at": iso(timedelta(days=-1, hours=-1)), "decision_deadline": iso(timedelta(hours=19)),
         "decided_by": {"id": "devi", "name": "Devi Lestari"}, "decided_at": iso(timedelta(hours=-19)),
         "self_approved": None, "closed_by": None, "closed_at": None,
         "can_approve": False, "can_deny": False, "can_cancel": False},
        {"id": "elev-cancelled", "subject": {"id": "budi", "name": "Budi Santoso", "email": "budi@noovoleum.example"},
         "requester": {"id": "ratna", "name": "Ratna Wibowo"}, "roles": ["platform_auditor"], "status": "cancelled",
         "created_at": iso(timedelta(days=-1, hours=-2)), "decision_deadline": iso(timedelta(hours=18)),
         "decided_by": None, "decided_at": None, "self_approved": None,
         "closed_by": {"id": "ratna", "name": "Ratna Wibowo"}, "closed_at": iso(timedelta(hours=-18)),
         "can_approve": False, "can_deny": False, "can_cancel": False},
        {"id": "elev-expired", "subject": {"id": "sari", "name": "Sari Wulandari", "email": "sari@noovoleum.example"},
         "requester": {"id": "devi", "name": "Devi Lestari"}, "roles": ["platform_support"], "status": "expired",
         "created_at": iso(timedelta(days=-2)), "decision_deadline": iso(timedelta(days=-1)),
         "decided_by": None, "decided_at": None, "self_approved": None,
         "closed_by": {"id": "system:elevation", "name": "System"}, "closed_at": iso(timedelta(days=-1)),
         "can_approve": False, "can_deny": False, "can_cancel": False},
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
                state = {"elevations": elevation_fixture()}
                posts = []

                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "platformAdmin": True}, "orgs": [ORG],
                                                                 "platformOwner": True, "platformRead": True, "elevationRequest": True, "elevationDecide": True,
                                                                 "mfaEnabled": True, "authenticator": True}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))

                def find_row(row_id):
                    return next(row for row in state["elevations"] if row["id"] == row_id)

                def close(row, status, decider=None):
                    row.update(status=status, can_approve=False, can_deny=False, can_cancel=False)
                    if decider:
                        row.update(decided_by=decider, decided_at=iso(timedelta(seconds=0)), self_approved=False)
                    else:
                        row.update(closed_at=iso(timedelta(seconds=0)))

                def decide(r):
                    path = urlsplit(r.request.url).path
                    parts = path.split("/")
                    row = find_row(parts[-2])
                    action = parts[-1]
                    body = r.request.post_data_json
                    posts.append({"action": action, "id": row["id"], "body": body})
                    if action == "approve" and "code" not in (body or {}):
                        return r.fulfill(status=403, json={"code": "step_up_required"})  # as the server does without a recent confirmation
                    if action == "approve":
                        close(row, "approved", {"id": "ratna", "name": "Ratna Wibowo"})
                    elif action == "deny":
                        close(row, "denied", {"id": "ratna", "name": "Ratna Wibowo"})
                    elif action == "cancel":
                        close(row, "cancelled")
                    else:
                        raise AssertionError(f"unexpected elevation action {action}")
                    return r.fulfill(json={"ok": True})

                page.route("**/v1/engine/staff", lambda r: r.fulfill(json={"items": [{"id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "roles": ["platform_owner"], "suspended": False, "eligible": True}]
                    + ([{"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "roles": ["platform_support"], "suspended": False, "eligible": True}] if find_row("elev-soon")["status"] == "approved" else []),
                    "more": False, "owners": 1, "usable_owners": 1, "domains": ["noovoleum.example", "nusantara.example"]}))
                page.route("**/v1/engine/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": [
                    {"id": "m-ratna", "user_id": "ratna", "name": "Ratna Wibowo", "email": EMAIL, "role": "platform_owner", "created_at": "2026-10-01T03:00:00Z"}]
                    + ([{"id": "m-sari", "user_id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example", "role": "member", "created_at": "2026-10-02T03:00:00Z"}]
                       if find_row("elev-soon")["status"] == "approved" else [])}))
                page.route("**/v1/engine/elevation-requests/**", decide)
                page.route("**/v1/engine/elevation-requests", lambda r: r.fulfill(json={"can_request": True, "items": state["elevations"]}))

                def shot(name):
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    if phone:
                        for button in page.get_by_role("button").all():
                            text = button.inner_text().strip() if button.is_visible() else ""
                            if text in ("Approve", "Deny", "Cancel request", "Cancel", "Request elevation"):
                                assert button.bounding_box()["height"] >= 44, (name, text, button.bounding_box())
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def visit(path):
                    """An in-app navigation: the query cache and the browser history survive it, unlike page.goto."""
                    page.evaluate("path => history.pushState(null, '', path)", path)

                def dismiss_toasts():
                    page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                    expect(page.locator("[data-slot=toast]")).to_have_count(0)

                # 1. The queue: deadline ordering, requester/subject/roles, row capabilities and a ticking countdown.
                page.goto(origin + "/system/staff")
                expect(page).to_have_url(origin + "/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()
                if not phone:
                    expect(page.get_by_role("link", name="Instance admins", exact=True)).to_have_attribute("href", "/system/staff")
                    page.keyboard.press("Control+k")
                    jump = page.get_by_placeholder("Jump to an organisation or page…")
                    expect(jump).to_be_visible()
                    jump.fill("approv")
                    expect(page.get_by_role("option", name="Instance admins", exact=True)).to_be_visible()
                    page.keyboard.press("Escape")
                    page.keyboard.press("Escape")
                    expect(jump).to_have_count(0)
                    expect(page.locator("[data-slot=dialog-backdrop]")).to_have_count(0)
                expect(page.get_by_role("heading", name="Waiting for a decision", exact=True)).to_be_visible()
                ids = page.locator("[data-elevation-status=pending]").evaluate_all("rows => rows.map(row => row.dataset.elevationId)")
                assert ids == ["elev-soon", "elev-later"], ids
                soon = page.locator('[data-elevation-id="elev-soon"]')
                later = page.locator('[data-elevation-id="elev-later"]')
                expect(soon).to_contain_text("Sari Wulandari")
                expect(soon).to_contain_text("sari@noovoleum.example")
                expect(soon).to_contain_text("Devi Lestari")
                expect(soon).to_contain_text("Support")
                expect(later).to_contain_text("Budi Santoso")
                expect(later).to_contain_text("Instance owner")
                countdown = soon.locator('[data-countdown="elev-soon"]')
                before_countdown = countdown.inner_text()
                assert "left to decide" in soon.inner_text()
                expect(countdown).not_to_have_text(before_countdown, timeout=3000)
                expect(soon.get_by_role("button", name="Approve access for Sari Wulandari", exact=True)).to_be_visible()
                expect(soon.get_by_role("button", name="Deny access for Sari Wulandari", exact=True)).to_be_visible()
                # Cancel belongs to the requester alone: elev-soon was requested by Devi, so the viewer gets no cancel affordance.
                expect(soon.get_by_role("button", name="Cancel request for Sari Wulandari", exact=True)).to_have_count(0)
                # Second-owner rule: elev-later is an owner row requested by the viewer — no Approve for them; they can still withdraw it.
                expect(later.get_by_role("button", name="Approve access for Budi Santoso", exact=True)).to_have_count(0)
                expect(later.get_by_role("button", name="Cancel request for Budi Santoso", exact=True)).to_be_visible()

                # 2. History renders every closed shape, with the self-approval marker on the decider.
                history = page.get_by_role("region", name="Recent access requests")
                self_row = history.locator('[data-elevation-id="elev-self"]')
                expect(self_row).to_contain_text("Approved")
                expect(self_row).to_contain_text("Devi Lestari")
                expect(self_row).to_contain_text("(Self Approved)")
                expect(history.locator('[data-elevation-id="elev-denied"]')).to_contain_text("Denied")
                expect(history.locator('[data-elevation-id="elev-cancelled"]')).to_contain_text("(withdrawn)")
                expect(history.locator('[data-elevation-id="elev-expired"]')).to_contain_text("System expiry")
                expect(self_row.get_by_role("button")).to_have_count(0)
                # No phone layout here: the table scrolls sideways, so its headings stay at every width.
                expect(history.get_by_role("columnheader", name="Person", exact=True)).to_be_visible()
                shot("approvals-queue")

                # 3. Approve goes out first with no proof (CONSOLE §3); the server asks, and the confirmation carries the
                #    authenticator method and code in the action body. The platform organization's member list is read
                #    first, so it is cached when the approval is made.
                visit("/orgs/noovoleum/members")
                expect(page.get_by_text("Ratna Wibowo (you)", exact=True)).to_be_visible()
                expect(page.get_by_text("Sari Wulandari", exact=True)).to_have_count(0)
                visit("/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()
                soon.get_by_role("button", name="Approve access for Sari Wulandari", exact=True).click()
                confirm = page.get_by_role("dialog", name="Approve access for Sari Wulandari")
                expect(confirm.get_by_text("Grants Support.", exact=False)).to_be_visible()
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_have_count(0)  # not before the server asks
                shot("approvals-ask")
                confirm.get_by_role("button", name="Approve", exact=True).click()
                expect(confirm.get_by_label("Authenticator code", exact=True)).to_be_focused()
                shot("approvals-confirm")
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                expect(confirm).to_have_count(0)
                assert posts[-2:] == [{"action": "approve", "id": "elev-soon", "body": {}}, {"action": "approve", "id": "elev-soon", "body": {"method": "totp", "code": CODE}}], posts
                expect(page.locator('[data-elevation-id="elev-soon"]')).to_contain_text("Approved")
                expect(page.get_by_role("list", name="Instance admins")).to_contain_text("Sari Wulandari")
                # Back on the member list without a reload: the person just approved is on it.
                visit("/orgs/noovoleum/members")
                expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
                shot("approvals-members")
                visit("/system/staff")
                expect(page.get_by_role("heading", name="Instance admins", exact=True)).to_be_visible()
                dismiss_toasts()

                # 4. Deny is deliberate but does not spend a step-up code; with both rows resolved the empty state is honest.
                deny = later.get_by_role("button", name="Deny access for Budi Santoso", exact=True)
                deny.click()
                expect(deny).to_contain_text("Click again to confirm")
                deny.click()
                expect(page.get_by_role("region", name="Pending access requests")).to_have_count(0)
                assert posts[-1] == {"action": "deny", "id": "elev-later", "body": {}}, posts
                expect(page.locator('[data-elevation-id="elev-later"]')).to_contain_text("Denied")
                dismiss_toasts()
                shot("approvals-empty")

                assert not errors, errors
                context.close()
                print(f"PASS approvals {width}px {theme}: deadline ordering and countdown, history markers, approve step-up, deny confirmation, honest empty state", flush=True)
    finally:
        server.shutdown()
