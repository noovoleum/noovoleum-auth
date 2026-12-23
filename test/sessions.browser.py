"""System → Sessions against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers the System nav entry, server-driven PII columns (hidden, then shown), keyset pager controls,
the end-session confirmation with affected apps visible before step-up, and the settled list after
the write. Runs desktop/phone × light/dark; screenshots are synthetic-fixture renders.
"""
import json
import os
from datetime import datetime, timedelta, timezone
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

ISSUER = "https://auth.noovoleum.example/api/auth"
ORGS = [{"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_admin", "permissions": []}]
ME = {"user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example", "platformAdmin": True}, "orgs": ORGS,
      "platformOwner": False, "appRead": True, "settingsRead": True, "auditRead": True, "orgRead": True,
      "userRead": True, "sessionRead": True, "sessionRevoke": True, "mfaEnabled": True, "authenticator": True}


def iso(delta):
    return (datetime.now(timezone.utc) + delta).isoformat().replace("+00:00", "Z")


def rows(include_pii, ended=False):
    budi = {"id": "session-budi", "user": {"id": "budi", "name": "Budi Santoso"},
            "created_at": iso(timedelta(hours=-3)), "expires_at": iso(timedelta(days=4)),
            "apps": [
                {"id": "nexus", "title": "Nexus", "client_id": "nexus-client", "expires_at": iso(timedelta(days=29)), "grant_ids": ["grant-nexus"]},
                {"id": "partner-portal", "title": "Partner Portal", "client_id": "partner-client", "expires_at": iso(timedelta(minutes=4)), "grant_ids": ["grant-partner"]},
            ],
            "protected_user": False, "current": False}
    raisal = {"id": "session-raisal", "user": {"id": "raisal", "name": "Raisal Wardana"},
              "created_at": iso(timedelta(hours=-2)), "expires_at": iso(timedelta(days=6)),
              "apps": [], "protected_user": True, "current": True}
    devi = {"id": "session-devi", "user": {"id": "devi", "name": "Devi Lestari"},
            "created_at": iso(timedelta(hours=-5)), "expires_at": iso(timedelta(days=2)),
            "apps": [{"id": "warden", "title": "Warden", "client_id": "warden-client", "expires_at": None, "grant_ids": ["grant-warden"]}],
            "protected_user": True, "current": False}
    if include_pii:
        budi.update(ip_address="203.0.113.8", user_agent="Mozilla/5.0 fixture browser")
        raisal.update(ip_address="198.51.100.4", user_agent="Mozilla/5.0 console")
        devi.update(ip_address=None, user_agent=None)
    first = [budi, raisal] if not ended else [raisal]
    return first, [devi]


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            state = {"pii": False, "ended": False, "empty": False}
            posts = []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            page.route("**/v1/me", lambda r: r.fulfill(json=ME))
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": False, "ssoProvider": "authentik", "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)

            def sessions(r):
                method, parsed = r.request.method, urlsplit(r.request.url)
                if method == "GET" and parsed.path == "/v1/engine/sessions":
                    if state["empty"]:
                        return r.fulfill(json={"items": [], "next": None, "pii": state["pii"]})
                    first, second = rows(state["pii"], state["ended"])
                    after = parse_qs(parsed.query).get("after", [""])[0]
                    return r.fulfill(json={"items": second if after == "cursor-2" else first, "next": None if after == "cursor-2" else "cursor-2", "pii": state["pii"]})
                if method == "GET" and parsed.path == "/v1/engine/sessions/session-budi":
                    first, _ = rows(state["pii"], state["ended"])
                    if state["ended"]:
                        return r.fulfill(status=404, json={"code": "not_found"})
                    return r.fulfill(json=first[0])
                if method == "POST" and parsed.path == "/v1/engine/sessions/session-budi/end":
                    posts.append(r.request.post_data_json)
                    state["ended"] = True
                    return r.fulfill(json={"ok": True, "failed": 0})
                raise AssertionError(f"unexpected sessions call {method} {parsed.path}")

            page.route("**/v1/engine/sessions**", sessions)

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

            def open_sidebar():
                if phone:
                    page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                    expect(page.get_by_role("dialog", name="Sidebar")).to_be_visible()
                return page.get_by_role("dialog", name="Sidebar") if phone else page.locator("[data-slot=app-sidebar]")

            def close_sidebar():
                if phone:
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

            page.goto(origin + "/system/sessions")
            expect(page.get_by_role("heading", name="Sessions", exact=True)).to_be_visible()
            expect(page.get_by_text("IP address and user agent are withheld", exact=False)).to_be_visible()
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
            expect(page.get_by_text("Nexus", exact=True)).to_be_visible()
            expect(page.get_by_text("token expires in", exact=False).first).to_be_visible()
            expect(page.get_by_role("columnheader", name="IP address")).to_have_count(0)
            expect(page.get_by_role("columnheader", name="User agent")).to_have_count(0)
            shot("sessions-pii-hidden")

            nav = open_sidebar()
            expect(nav.get_by_role("link", name="Sessions", exact=True)).to_have_attribute("href", "/system/sessions")
            close_sidebar()

            state["pii"] = True
            page.reload()
            expect(page.get_by_text("because your platform role includes audit PII access", exact=False)).to_be_visible()
            if phone:
                expect(page.locator('section[aria-label="Session for Budi Santoso"]')).to_have_count(1)
                expect(page.get_by_role("table")).to_have_count(0)
                expect(page.get_by_text("IP address", exact=True).first).to_be_visible()
                expect(page.get_by_text("User agent", exact=True).first).to_be_visible()
            else:
                expect(page.get_by_role("columnheader", name="IP address", exact=True)).to_be_visible()
                expect(page.get_by_role("columnheader", name="User agent", exact=True)).to_be_visible()
            expect(page.get_by_text("203.0.113.8", exact=True)).to_be_visible()
            expect(page.get_by_text("Mozilla/5.0 fixture browser", exact=True)).to_be_visible()
            shot("sessions-pii-shown")

            page.get_by_role("button", name="Next page", exact=True).click()
            expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
            expect(page.get_by_text("Budi Santoso", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Next page", exact=True)).to_have_count(0)
            shot("sessions-page-two")
            page.get_by_role("button", name="First page", exact=True).click()
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()

            end = page.get_by_role("button", name="End session", exact=True)
            if phone:
                assert end.bounding_box()["height"] >= 44, end.bounding_box()
            end.click()
            dialog = page.get_by_role("dialog")
            expect(dialog.get_by_text("Affected apps", exact=True)).to_be_visible()
            expect(dialog.get_by_text("Nexus (nexus)", exact=False)).to_be_visible()
            expect(dialog.get_by_text("Partner Portal (partner-portal)", exact=False)).to_be_visible()
            expect(dialog.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
            shot("sessions-end-confirm")  # settles first; the positions below are read at rest
            affected = dialog.get_by_text("Affected apps", exact=True).bounding_box()
            proof = dialog.get_by_text("Confirm it’s you", exact=True).bounding_box()
            assert affected["y"] < proof["y"], (affected, proof)
            code = dialog.get_by_label("Authenticator code", exact=True)
            expect(code).to_be_focused()
            code.press_sequentially("123456")
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Budi Santoso", exact=True)).to_have_count(0)
            expect(page.get_by_text("Raisal Wardana", exact=True)).to_be_visible()
            assert posts == [{"expected": ["grant-nexus", "grant-partner"], "method": "totp", "code": "123456"}], posts
            shot("sessions-ended")

            state["empty"] = True
            page.reload()
            expect(page.get_by_role("heading", name="No live sessions", exact=True)).to_be_visible()
            refresh_empty = page.get_by_role("button", name="Refresh", exact=True)
            expect(refresh_empty).to_be_visible()
            if phone:
                assert refresh_empty.bounding_box()["height"] >= 44
            state["empty"] = False
            refresh_empty.click()
            expect(page.get_by_text("Raisal Wardana", exact=True)).to_be_visible()

            ME.pop("sessionRead")
            ME.pop("sessionRevoke")
            page.reload()
            expect(page.get_by_role("alert").filter(has_text="You don’t have permission to view sessions.")).to_be_visible()
            nav = open_sidebar()
            nav.locator("summary", has_text="Operations").click()
            expect(nav.get_by_role("link", name="Applications", exact=True)).to_have_count(1)
            expect(nav.get_by_role("link", name="Sessions", exact=True)).to_have_count(0)
            close_sidebar()
            ME["sessionRead"] = True
            ME["sessionRevoke"] = True

            assert not errors, errors
            context.close()
