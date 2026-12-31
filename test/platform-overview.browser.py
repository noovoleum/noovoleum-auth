"""Platform overview (AUTH-8, CONSOLE §2 page 1) against the built SPA with synthetic HTTP fixtures.

Covers the platform area's General item (capability-gated), the merged settings page's overview
section (?section=overview) fact tiles including the C15 "unknown" state, the ⌘K palette entry, and
the section-refusal alert shown without `auth:platform:read`.
Screenshots are synthetic-fixture renders.
"""
import json
import os
from datetime import datetime, timezone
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

CHECKED = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
ORGS = [
    {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": ["nexus:box:read"]},
    {"id": "brantika", "slug": "brantika", "name": "Brantika Partners", "role": "member", "permissions": []},
]


def me(platform_read=True):
    base = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True}, "orgs": ORGS,
            "platformOwner": True, "appRead": True, "appManage": True, "settingsRead": True, "auditRead": True, "orgRead": True,
            "orgManage": True, "userRead": True, "sessionRead": True}
    return {**base, "platformRead": platform_read} if platform_read else base


def overview():
    tile = lambda value, **extra: {"value": value, "source": "database", "checkedAt": CHECKED, **extra}
    return {
        "users": tile({"active": 412, "suspended": 7}),
        "organizations": tile(23),
        "apps": tile(3),
        "sessions": tile(None, error="Source unavailable"),  # C15: unknown, never green
        "keys": tile({"alg": "RS256", "ageDays": 12, "notBefore": "2026-11-20T00:00:00Z"}),
    }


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

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            fixture("**/v1/me/apps", [{"id": "nexus", "title": "Nexus", "href": "https://nexus.example"}])
            fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                   "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/admin/overview", overview())
            page.route("**/v1/me", lambda r: r.fulfill(json=me(True)))
            # What Home asks for besides Me (test/home.browser.py covers the page); here it only needs answers.
            page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
            page.route("**/v1/audit**", lambda r: r.fulfill(json={"items": [], "next": None}))
            page.route("**/v1/engine/apps", lambda r: r.fulfill(json={"items": []}))

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/synthetic-{name}-{width}-{theme}.png", animations="disabled")

            def open_sidebar():
                if phone:
                    page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                    expect(page.get_by_role("dialog", name="Sidebar")).to_be_visible()
                return page.get_by_role("dialog", name="Sidebar") if phone else page.locator("[data-slot=app-sidebar]")

            def close_sidebar():
                if phone:
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

            # 1. Nav: General last in the Instance settings area when the capability is present.
            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="Home", exact=True)).to_be_visible()
            nav = open_sidebar()
            nav.get_by_role("link", name="Instance settings", exact=True).click()
            expect(page).to_have_url(origin + "/system/organizations")
            page.goto(origin + "/system/users")
            expect(page.get_by_role("navigation", name="Users pages").get_by_role("link")).to_have_text(["Users", "Sessions"])
            nav = open_sidebar()
            expect(nav.get_by_role("list", name="Instance settings").get_by_role("link")).to_have_text(["Organizations", "Users", "Applications", "Instance admins", "Audit log", "General"])
            expect(nav.get_by_role("link", name="General", exact=True)).to_have_attribute("href", "/system/settings")

            # 2. The merged settings page defaults to Security policy; the overview section
            #    deep-links at ?section=overview with fact tiles + source footnotes and the C15 unknown tile.
            nav.get_by_role("link", name="General", exact=True).click()
            expect(page).to_have_url(origin + "/system/settings")
            expect(page.get_by_role("heading", name="General", exact=True)).to_be_visible()
            page.goto(origin + "/system/settings?section=overview")
            expect(page.get_by_role("heading", name="Overview", exact=True)).to_be_visible()
            expect(page.get_by_text("412", exact=True)).to_be_visible()
            expect(page.get_by_text("7 suspended", exact=True)).to_be_visible()
            expect(page.get_by_text("23", exact=True)).to_be_visible()
            expect(page.get_by_text("RS256", exact=True)).to_be_visible()
            expect(page.get_by_text("Newest key 12 days old", exact=False).first).to_be_visible()
            expect(page.get_by_text("Unknown", exact=True)).to_be_visible()
            expect(page.get_by_text("Source unavailable", exact=True)).to_be_visible()
            assert page.get_by_text("database · checked", exact=False).count() == 4, "each healthy tile names its source and check time"
            assert page.get_by_text("database · unavailable", exact=False).count() == 1, "the failed tile never says checked"
            close_sidebar()
            shot("platform-overview")

            # 3. ⌘K palette follows the nav.
            page.keyboard.press("Control+k")
            expect(page.get_by_role("dialog").get_by_role("group", name="Instance settings", exact=True).get_by_role("option", name="General", exact=True)).to_be_visible()
            page.keyboard.press("Escape")

            # 4. Without the capability: no nav item, and the overview deep link shows the
            #    section refusal instead of another section's content.
            def read_only(r):
                return r.fulfill(json=me(platform_read=False))
            page.route("**/v1/me", read_only)
            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="Home", exact=True)).to_be_visible()
            nav = open_sidebar()
            nav.get_by_role("link", name="Instance settings", exact=True).click()
            expect(page).to_have_url(origin + "/system/organizations")
            page.goto(origin + "/system/users")
            expect(page.get_by_role("navigation", name="Users pages").get_by_role("link")).to_have_text(["Users", "Sessions"])
            nav = open_sidebar()
            expect(nav.get_by_role("list", name="Instance settings").get_by_role("link")).to_have_text(["Organizations", "Users", "Applications", "Audit log", "General"])
            close_sidebar()
            page.goto(origin + "/system/overview")
            expect(page).to_have_url(origin + "/system/settings?section=overview")
            expect(page.get_by_role("alert").filter(has_text="You don\u2019t have permission to view this section.")).to_be_visible()
            page.unroute("**/v1/me", read_only)

            assert not errors, errors
            context.close()
            print(f"PASS platform-overview {width}px {theme}: nav item, tiles, unknown state, palette, permission notice")
