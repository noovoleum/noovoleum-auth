"""Account self-service against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Account security lets a signed-in person rename themselves, add a passkey (after confirming it is them), remove one, unlink Google or Microsoft, see where they
are signed in and sign other devices out, and refuses to remove the last way to sign in.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark, of each state."""
import json
import os
import re
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

AUTH_THEME = os.environ.get("AUTH_THEME")
assert AUTH_THEME in (None, "", "1440-light", "1440-dark", "390-light", "390-dark"), f"AUTH_THEME names no combination: {AUTH_THEME}"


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
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
IP = "203.0.113.77"  # a documentation address: shown on the Devices page only
EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0"


def problem(code, message, status):
    return {"status": status, "json": {"code": code, "message": message}}


def fresh_state():
    return {
        "name": "Ratna Wibowo",
        "email": True,
        "accounts": [{"id": "acc-google", "providerId": "google"}],
        "passkeys": [{"id": "pk-mac", "name": "MacBook Touch ID", "createdAt": "2026-10-04T08:00:00Z"},
                     {"id": "pk-phone", "name": None, "createdAt": "2026-11-20T08:00:00Z"}],
        "sessions": [
            {"id": "s-here", "current": True, "created_at": "2026-12-02T01:00:00Z", "expires_at": "2026-12-09T01:00:00Z", "browser": "Chrome on macOS",
             "ip": IP, "city": "Jakarta", "region": "DKI Jakarta", "country": "Indonesia", "device_id": None, "mine": True},
            {"id": "s-phone", "current": False, "created_at": "2026-12-01T07:00:00Z", "expires_at": "2026-12-08T07:00:00Z", "browser": "Safari on iOS",
             "ip": "198.51.100.24", "city": None, "region": "California", "country": "United States", "device_id": None, "mine": True},
            {"id": "s-win", "current": False, "created_at": "2026-11-28T03:00:00Z", "expires_at": "2026-12-05T03:00:00Z", "browser": "Firefox on Windows",
             "ip": "2001:0db8:85a3:08d3:0000:0000:0000:0000", "city": None, "region": None, "country": "Singapore", "device_id": "11111111-2222-4333-8444-555555555555"},
            {"id": "s-unknown", "current": False, "created_at": "2026-11-27T03:00:00Z", "expires_at": "2026-12-04T03:00:00Z", "browser": "Edge on Windows",
             "ip": None, "city": None, "region": None, "country": None, "device_id": None},
        ],
        "refuse": None,
        "mfa": True,
        "stale": False,
        "sso": False,
    }


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
            # AUTH_THEME="390-light" runs one combination only (mutation checks); CI runs all four.
            for width, theme in [c for c in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")] if not os.environ.get("AUTH_THEME") or f"{c[0]}-{c[1]}" == os.environ["AUTH_THEME"]]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
                context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
                page = context.new_page()
                page.set_default_timeout(5000)
                page.add_init_script("""PublicKeyCredential.parseRequestOptionsFromJSON = PublicKeyCredential.parseCreationOptionsFromJSON = (o) => o
                    navigator.credentials.create = async ({ publicKey }) => ({ toJSON: () => ({ id: 'new-key', challenge: publicKey.challenge }) })""")
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                state = fresh_state()
                posts, confirms, removals = [], [], []  # every write the page made: (path, body); the proof each "add passkey" request carried

                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "ratna", "name": state["name"], "email": EMAIL, "platformAdmin": False}, "orgs": [ORG],
                                                                  "mfaEnabled": state["mfa"], "authenticator": state["mfa"]}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": ISSUER, "sso": state["sso"], "ssoProvider": "authentik", "emailCode": state["email"],
                                                                   "social": ["google", "microsoft"], "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                state["agents"] = [{"id": "agent-1", "name": "Hermes", "created_at": "2026-12-24T07:00:00.000Z", "kind": "app", "used": "2026-12-25T09:30:00.000Z", "browser": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0", "grants": [{"app": "auth", "name": "Noovoleum Auth", "resources": [
                    {"name": "Apps", "actions": [{"permission": "auth:app:read", "label": "See", "view": True}, {"permission": "auth:app:manage", "label": "Register", "view": False}]},
                    {"name": "Members and app roles", "actions": [{"permission": "auth:org:read", "label": "See", "view": True}]}]}]}]
                agent, ended = state["agents"], []
                LINUX_FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
                LONG = "Quarterly fleet maintenance report generator for the Balikpapan depot and the Samarinda regional logistics hub"

                # The Connections table's rows, in the drawing's shape: what acts as the person, what it was given, when.
                def res(name, *labels):
                    return {"name": name, "actions": [{"permission": f"x:{name.lower()}:{label.lower()}", "label": label, "view": label == "See"} for label in labels]}

                def grant(app, name, *resources):
                    return {"app": app, "name": name, "resources": list(resources)}

                def connection(id, name, used, browser, *grants):
                    return {"id": id, "name": name, "kind": "app", "created_at": "2026-12-24T07:00:00.000Z", "used": used, "browser": browser, "grants": list(grants)}

                def many():
                    return [
                        connection("agt-hermes", "Hermes", "2026-12-26T09:30:00Z", EDGE, grant("auth", "Noovoleum Auth", res("Apps", "See", "Register"), res("Members and app roles", "See"))),
                        connection("agt-astra", "Astra", "2026-12-26T08:00:00Z", EDGE, grant("warden", "Warden", res("Tickets", "See")), grant("nexus", "Nexus", res("Stations", "See")), grant("dashboard", "Dashboard", res("Reports", "See"))),
                        connection("agt-executor", "Executor", "2026-12-26T06:00:00Z", EDGE, grant("warden", "Warden", res("People", "See", "Create", "Assign"))),
                        connection("agt-claude-chrome", "Claude Code", "2026-12-25T10:00:00Z", MAC, grant("warden", "Warden", res("Tickets", "See"), res("Boxes", "See")), grant("nexus", "Nexus", res("Stations", "See"), res("Transactions", "See"))),
                        connection("agt-report", "Monthly stock report", "2026-12-21T10:00:00Z", FIREFOX, grant("warden", "Warden", res("Tickets", "See")), grant("dashboard", "Dashboard", res("Reports", "Export"))),
                        connection("agt-claude-firefox", "Claude Code", "2026-11-30T10:00:00Z", LINUX_FIREFOX, grant("warden", "Warden", res("Tickets", "See"))),
                        connection("agt-long", LONG, "2026-11-15T10:00:00Z", FIREFOX, grant("dashboard", "Dashboard", res("Reports", "See"))),
                        connection("agt-unnamed", None, None, IPHONE, grant("nexus", "Nexus", res("Stations", "See"))),
                    ]

                def agents(r):
                    # A held answer is parked in a list and answered later by the test itself: a route handler must never block,
                    # it would hold the whole driver.
                    if state.get("hold") is not None and r.request.method == "GET":  # the answer is held back, to see the loading view
                        return state["hold"].append(r)
                    if state.get("no_mcp"):  # this installation has no MCP endpoint
                        return r.fulfill(status=404, json={"code": "not_found"})
                    if r.request.method == "DELETE":
                        ended.append(r.request.url)
                        if state.get("refuse_delete"):
                            return r.fulfill(**state["refuse_delete"])
                        state["agents"] = [a for a in state["agents"] if not r.request.url.endswith("/" + a["id"])]
                        if state.get("hold_delete") is not None:  # the answer waits, to see the question while it is pending
                            return state["hold_delete"].append(r)
                        return r.fulfill(json={"ok": True})
                    if state.get("fail"):
                        return r.fulfill(**problem("unavailable", "Service Unavailable", 503))
                    r.fulfill(json=state["agents"])
                page.route("**/v1/mcp/connections", agents)
                page.route("**/v1/mcp/connections/*", agents)
                # The shell asks this one address to learn whether Auth has an MCP at all: it shows Approvals and Connections on its answer.
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(status=404, json={"code": "not_found"}) if state.get("no_mcp") else
                           r.fulfill(status=500, json={"code": "unavailable"}) if state.get("proposals_down") else r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))

                def end_session(r):
                    assert r.request.method == "POST"
                    path = urlsplit(r.request.url).path
                    posts.append((path, r.request.post_data_json))
                    state["sessions"] = [s for s in state["sessions"] if s["id"] != path.split("/")[-2]]
                    r.fulfill(json={"ok": True, "failed": 0})

                def sessions(r):
                    # The server stores the browser's label once, at sign-in: a "mine" row takes the first cookie seen and keeps it.
                    found = re.search(r"(?:^|;\s*)noov_device_id=([^;]+)", r.request.headers.get("cookie", ""))
                    device = found.group(1) if found else None
                    rows = []
                    for s in state["sessions"]:
                        if s.get("mine") and not s["device_id"]:
                            s["device_id"] = device
                        rows.append({k: v for k, v in s.items() if k != "mine"})
                    r.fulfill(json=rows)

                page.route("**/v1/engine/me/sessions", sessions)
                page.route("**/v1/engine/me/sessions/*/end", end_session)

                def auth(r):
                    path = urlsplit(r.request.url).path.removeprefix("/api/auth")
                    if r.request.method == "POST":
                        body = r.request.post_data_json
                        posts.append((path, body))
                        if state["stale"] and path == "/unlink-account":
                            return r.fulfill(**problem("SESSION_NOT_FRESH", "Session is not fresh", 403))
                        if state["refuse"] and path in ("/unlink-account", "/passkey/delete-passkey"):
                            return r.fulfill(**state["refuse"])
                    if path == "/list-accounts":
                        return r.fulfill(json=state["accounts"])
                    if path == "/passkey/generate-register-options":
                        proof = r.request.headers.get("x-auth-confirm")
                        confirms.append(proof and json.loads(proof))
                        if state["stale"]:
                            return r.fulfill(**problem("SESSION_NOT_FRESH", "Session is not fresh", 403))
                        return r.fulfill(json={"challenge": "register-1"}) if proof else r.fulfill(**problem("step_up_required", "step_up_required", 403))
                    if path == "/passkey/verify-registration":
                        state["passkeys"] = state["passkeys"] + [{"id": "pk-new", "name": None, "createdAt": "2026-12-24T08:00:00Z"}]
                        return r.fulfill(json={"id": "pk-new"})
                    if path == "/passkey/list-user-passkeys":
                        return r.fulfill(json=state["passkeys"])
                    if path == "/passkey/delete-passkey":
                        removals.append(json.loads(r.request.headers["x-auth-confirm"]))
                        state["passkeys"] = [p for p in state["passkeys"] if p["id"] != body["id"]]
                        return r.fulfill(json={"status": True})
                    if path == "/unlink-account":
                        state["accounts"] = [a for a in state["accounts"] if a["id"] != body["accountId"]]
                        return r.fulfill(json={"status": True})
                    if path == "/revoke-other-sessions":
                        state["sessions"] = [s for s in state["sessions"] if s["id"] == "s-here"]
                        state["agents"] = []
                        return r.fulfill(json={"status": True})
                    if path == "/update-user":
                        state["name"] = body["name"]
                        return r.fulfill(json={"status": True})
                    return r.fulfill(status=404, json={})

                page.route("**/api/auth/**", auth)

                def shot(name):
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled", full_page=True)

                def load(name="Security"):
                    page.goto(origin + {"General": "/account", "Security": "/account/security", "Devices": "/account/devices", "Connections": "/account/connections"}[name])
                    expect(page.get_by_role("heading", level=1, name=name, exact=True)).to_be_visible()

                def twice(button):
                    """A double-click confirm: the first click arms it, the second (within three seconds) does it."""
                    button.click()
                    expect(button).to_contain_text("Click again to confirm")
                    button.click()

                def tall(*buttons):
                    if phone:
                        page.wait_for_function("() => !document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")  # measure settled, not mid-scale
                        for b in buttons:
                            assert b.bounding_box()["height"] >= 44, (b, b.bounding_box())

                def contrast(locator):
                    """WCAG contrast between an element's text and what shows behind it, every layer painted (canvas turns oklch into sRGB)."""
                    return locator.evaluate("""el => {
                        const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d');
                        const behind = []; for (let n = el; n; n = n.parentElement) behind.push(getComputedStyle(n).backgroundColor);
                        x.fillStyle = '#ffffff'; x.fillRect(0, 0, 1, 1);
                        for (const bg of behind.reverse()) { x.fillStyle = bg; x.fillRect(0, 0, 1, 1); }
                        const bg = [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
                        x.fillStyle = getComputedStyle(el).color; x.fillRect(0, 0, 1, 1);
                        const fg = [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
                        const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
                        const [a, b] = [lum(fg), lum(bg)].sort((p, q) => q - p); return (a + 0.05) / (b + 0.05);
                    }""")

                def sidebar():
                    """Open the page list on phones; on desktop it is always visible."""
                    if phone:
                        page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                        drawer = page.get_by_role("dialog", name="Sidebar")
                        expect(drawer).to_be_visible()
                        return drawer
                    return page.locator("[data-slot=app-sidebar]")

                def close_sidebar():
                    """On a phone, shut the drawer, so the next step starts from a plain page."""
                    if phone and page.get_by_role("dialog", name="Sidebar").count():
                        page.keyboard.press("Escape")
                        expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

                def last_post():
                    return posts[-1]

                if phone:
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

                # 1. The pages: profile, methods with their passkeys, sessions with their place, address and ids.
                load("General")
                # The browser's own device label is set when the console first loads, before any page asks for sessions.
                assert [c["name"] for c in context.cookies(origin) if c["name"] == "noov_device_id"] == ["noov_device_id"], "the device cookie must exist after the first page"
                expect(page.get_by_label("Display name", exact=True)).to_have_value("Ratna Wibowo")
                expect(page.get_by_text(EMAIL, exact=True)).to_be_visible()
                expect(page.get_by_text("can’t be changed here", exact=False)).to_be_visible()
                assert page.get_by_role("textbox").evaluate_all("els => els.filter(e => e.value === " + json.dumps(EMAIL) + ").length") == 0, "the email must not be editable"
                tall(page.get_by_role("button", name="Save changes", exact=True), page.get_by_role("button", name="Upload", exact=True))
                shot("account-general")
                load()
                expect(page.get_by_text("Your email code always works.", exact=False)).to_be_visible()
                expect(page.get_by_text("MacBook Touch ID")).to_be_visible()
                expect(page.get_by_role("button", name="Remove Passkey", exact=True)).to_be_visible()  # the unnamed one
                tall(page.get_by_role("button", name="Remove MacBook Touch ID"), page.get_by_role("button", name="Unlink Google"), page.get_by_role("button", name="Link", exact=True))
                shot("account-overview")
                load("Devices")
                table = page.get_by_role("table", name="Active sessions")
                rows = table.locator("tbody tr[data-slot=table-row]")
                expect(rows).to_have_count(4)
                expect(page.get_by_text("Chrome on macOS")).to_be_visible()
                expect(page.get_by_text("Safari on iOS")).to_be_visible()
                expect(page.get_by_text("Firefox on Windows")).to_be_visible()
                expect(page.get_by_text("Edge on Windows")).to_be_visible()
                # The browser's own device label: a random UUID in a long-lived first-party cookie, sent with the API request.
                cookies = [c for c in context.cookies(origin) if c["name"] == "noov_device_id"]
                assert len(cookies) == 1, cookies
                mine = cookies[0]["value"]
                assert re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", mine), mine
                assert cookies[0]["path"] == "/" and cookies[0]["sameSite"] == "Lax", cookies[0]
                assert cookies[0]["expires"] > time.time() + 300 * 86400, cookies[0]
                here = rows.nth(0)
                expect(here).to_contain_text("Chrome on macOS")
                expect(here).to_contain_text("Jakarta, Indonesia")
                expect(here).to_contain_text(IP)
                expect(here.get_by_text("Current session", exact=True)).to_be_visible()
                expect(here.get_by_role("button", name=re.compile("Sign out"))).to_have_count(0)
                # Location forms: region only, country only, unknown. The browser's own sign-ins are marked beside the
                # browser name, on a phone in front of the place, and only the action column holds "Current session" or "Sign out".
                expect(rows.nth(1)).to_contain_text("California, United States")
                expect(rows.nth(2)).to_contain_text("Singapore")
                expect(rows.nth(3)).to_contain_text("—")
                for row in (here, rows.nth(1)):
                    mark = row.get_by_text("This device", exact=True).locator("visible=true")
                    expect(mark).to_have_count(1)
                    # Text behind an ellipsis still counts as visible, so measure: the mark and the place end inside their line.
                    for text in (mark, *([row.get_by_text(re.compile(r"^(Jakarta, Indonesia|California, United States)$"))] if phone else [])):
                        cut = text.evaluate("el => { const line = el.closest('.truncate'); return line ? el.getBoundingClientRect().right - line.getBoundingClientRect().right : 0 }")
                        assert cut <= 1, ("cut off on the phone" if phone else "cut off", text.inner_text(), cut)
                for row in (rows.nth(2), rows.nth(3)):
                    expect(row.get_by_text("This device", exact=True)).to_have_count(0)
                assert table.locator("tbody").get_by_text("This device", exact=True).locator("visible=true").count() == 2
                # The provider stores an IPv6 address cut to its first 64 bits; the row shows it compressed, so it fits.
                expect(rows.nth(2)).to_contain_text("2001:db8:85a3:8d3::")
                # The place stays readable at 390; a long address never widens the table.
                for index, text in ((0, "Jakarta, Indonesia"), (1, "California, United States"), (2, "Singapore")):
                    assert rows.nth(index).get_by_text(text, exact=True).evaluate("el => el.scrollWidth <= el.clientWidth + 1"), text
                assert table.evaluate("t => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1"), "a long IPv6 address widens the table"
                if phone:
                    # A phone row also says when the sign-in happened.
                    assert re.search(r"Jakarta, Indonesia · \d{1,2} \w{3}", rows.nth(0).inner_text()), rows.nth(0).inner_text()
                else:
                    for name in ("Location", "IP address", "Signed in", "Expires"):
                        expect(table.get_by_role("columnheader", name=name)).to_be_visible()
                # A row opens in place: session id and device id, both copyable; the address in full; never the token.
                # The browser's own rows carry the "This device" mark inside the row's name, so the name is matched by its start.
                toggle = table.get_by_role("button", name=re.compile(r"^Chrome on macOS"))
                toggle.click()
                expect(toggle).to_have_attribute("aria-expanded", "true")
                detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
                expect(detail.get_by_text("Session ID", exact=True)).to_be_visible()
                expect(detail.locator("code").nth(0)).to_have_text("s-here")
                expect(detail.get_by_text("Device ID", exact=True)).to_be_visible()
                expect(detail.locator("code").nth(1)).to_have_text(mine)
                expect(detail.locator("code").nth(2)).to_have_text(IP)
                expect(detail.get_by_text("This device", exact=True)).to_have_count(0)  # the mark sits in the row, not the opened detail
                page.evaluate("window.copied = []; navigator.clipboard.writeText = (text) => { window.copied.push(text); return Promise.resolve() }")
                detail.get_by_role("button", name="Copy session ID", exact=True).click()
                detail.get_by_role("button", name="Copy device ID", exact=True).click()
                page.wait_for_function("window.copied.includes('s-here') && window.copied.includes(" + json.dumps(mine) + ")")
                shot("account-devices-open")
                toggle.click()
                expect(detail).to_have_count(0)
                # The compressed IPv6 address is the same in its opened row; its device id is not this browser.
                toggle = table.get_by_role("button", name="Firefox on Windows", exact=True)
                toggle.click()
                firefox_detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
                expect(firefox_detail.locator("code").nth(1)).to_have_text("11111111-2222-4333-8444-555555555555")
                expect(firefox_detail.locator("code").nth(2)).to_have_text("2001:db8:85a3:8d3::")
                expect(firefox_detail.get_by_text("This device", exact=True)).to_have_count(0)
                page.keyboard.press("Escape")
                expect(firefox_detail).to_have_count(0)
                # A session with no device label shows a dash and offers no copy button.
                toggle = table.get_by_role("button", name="Edge on Windows", exact=True)
                toggle.click()
                unknown_detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
                expect(unknown_detail.get_by_text("Device ID", exact=True)).to_be_visible()
                expect(unknown_detail.get_by_role("button", name="Copy device ID", exact=True)).to_have_count(0)
                expect(unknown_detail.get_by_text("This device", exact=True)).to_have_count(0)
                page.keyboard.press("Escape")
                expect(unknown_detail).to_have_count(0)
                tall(page.get_by_role("button", name="Sign out Firefox on Windows"), page.get_by_role("button", name="Sign out everywhere else", exact=True))
                shot("account-devices")
                # The cookie survives a reload; when it is missing the page makes a new label.
                load("Devices")
                assert [c["value"] for c in context.cookies(origin) if c["name"] == "noov_device_id"] == [mine]
                page.evaluate("document.cookie = 'noov_device_id=; path=/; max-age=0'")
                load("Devices")
                fresh = [c["value"] for c in context.cookies(origin) if c["name"] == "noov_device_id"]
                assert len(fresh) == 1 and fresh[0] != mine and re.fullmatch(r"[0-9a-f-]{36}", fresh[0]), fresh
                # The earlier sign-ins keep the old label, so none of them is this device any more.
                expect(rows).to_have_count(4)
                expect(table.get_by_text("This device", exact=True)).to_have_count(0)
                assert [s["device_id"] for s in state["sessions"] if s.get("mine")] == [mine, mine], state["sessions"]
                state["sessions"] = fresh_state()["sessions"]
                load()

                # 2. Remove a passkey: it takes a confirmation, and removes exactly that passkey.
                page.get_by_role("button", name="Remove MacBook Touch ID").click()
                dialog = page.get_by_role("dialog", name="Remove MacBook Touch ID")
                expect(dialog.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                assert not [p for p in posts if p[0] == "/passkey/delete-passkey"], posts
                shot("account-passkey-remove")
                dialog.get_by_label("Authenticator code", exact=True).press_sequentially("481207", timeout=15_000)
                expect(dialog).to_have_count(0)
                assert removals == [{"method": "totp", "code": "481207"}], removals
                expect(page.get_by_role("status").filter(has_text="Passkey removed.")).to_be_visible()
                assert last_post() == ("/passkey/delete-passkey", {"id": "pk-mac"}), posts
                expect(page.get_by_text("MacBook Touch ID")).to_have_count(0)
                expect(page.get_by_text("Passkeys · 1 added")).to_be_visible()
                shot("account-passkey-removed")

                # 3. Unlink Google; the row offers Link again.
                twice(page.get_by_role("button", name="Unlink Google"))
                expect(page.get_by_role("status").filter(has_text="Google unlinked.")).to_be_visible()
                assert last_post() == ("/unlink-account", {"accountId": "acc-google"}), posts
                expect(page.get_by_role("button", name="Unlink Google")).to_have_count(0)
                expect(page.get_by_role("button", name="Link", exact=True)).to_have_count(2)
                shot("account-google-unlinked")

                # 4. The last way to sign in cannot be removed, here: no email code, one passkey, no linked account.
                state.update(email=False, accounts=[], passkeys=[{"id": "pk-only", "name": "YubiKey", "createdAt": "2026-10-04T08:00:00Z"}])
                before = len(posts)
                load()
                expect(page.get_by_role("button", name="Remove YubiKey")).to_be_disabled()
                expect(page.get_by_text("Your passkey is your only way to sign in, so it can't be removed.", exact=False)).to_be_visible()
                expect(page.get_by_text("Your email code always works.", exact=False)).to_have_count(0)  # no sender: the page must not promise it
                shot("account-last-method")
                # A link whose provider is not configured is no way in: it does not free the passkey, and is not named.
                state["accounts"] = [{"id": "acc-ghost", "providerId": "ghost"}]
                load()
                expect(page.get_by_role("button", name="Remove YubiKey")).to_be_disabled()
                # An SSO-only account is told so by name, and its row is here with an Unlink that stays disabled.
                state.update(sso=True, accounts=[{"id": "acc-sso", "providerId": "authentik"}], passkeys=[])
                load()
                expect(page.get_by_text("Noovoleum SSO is your only way to sign in, so it can't be removed.", exact=False)).to_be_visible()
                expect(page.get_by_role("button", name="Unlink SSO")).to_be_disabled()
                state["passkeys"] = [{"id": "pk-only", "name": "YubiKey", "createdAt": "2026-10-04T08:00:00Z"}]
                load()
                expect(page.get_by_role("button", name="Unlink SSO")).to_be_enabled()  # a passkey next to it frees the row, like any provider
                state.update(accounts=[], passkeys=[{"id": "pk-only", "name": "YubiKey", "createdAt": "2026-10-04T08:00:00Z"}])
                state.update(sso=False)
                load()
                # It signs in by email code, but this passkey is the only way to confirm: it stays until there is another.
                state.update(email=True, mfa=False)
                load()
                expect(page.get_by_role("button", name="Remove YubiKey")).to_be_disabled()
                expect(page.get_by_text("Add another passkey or a PIN before you remove this one.")).to_be_visible()
                shot("account-last-factor")
                state["mfa"] = True
                load()
                expect(page.get_by_role("button", name="Remove YubiKey")).to_be_enabled()
                # Only the email code left: nothing is removable, so no passkey is named that does not exist.
                state.update(email=True, accounts=[], passkeys=[])
                load()
                expect(page.get_by_text("Your email code always works.", exact=False)).to_be_visible()
                expect(page.get_by_text("is your only way to sign in", exact=False)).to_have_count(0)
                state.update(email=False)
                # ... and a linked account on its own is the same. A passkey added next to it frees it again.
                state.update(accounts=[{"id": "acc-google", "providerId": "google"}], passkeys=[])
                load()
                expect(page.get_by_role("button", name="Unlink Google")).to_be_disabled()
                expect(page.get_by_text("Google is your only way to sign in", exact=False)).to_be_visible()
                state["passkeys"] = [{"id": "pk-new", "name": "New key", "createdAt": "2026-12-02T08:00:00Z"}]
                load()
                expect(page.get_by_role("button", name="Unlink Google")).to_be_enabled()
                expect(page.get_by_text("is your only way to sign in", exact=False)).to_have_count(0)
                assert len(posts) == before, "a refused removal must send nothing"

                # 5. The server refuses too (a page left behind): its words are shown and nothing changes.
                state.update(email=True, accounts=[{"id": "acc-google", "providerId": "google"}], passkeys=[],
                             refuse=problem("last_sign_in_method", "This is your only way to sign in. Add another sign-in method first.", 403))
                load()
                twice(page.get_by_role("button", name="Unlink Google"))
                expect(page.get_by_role("alert").filter(has_text="This is your only way to sign in. Add another sign-in method first.")).to_be_visible()
                expect(page.get_by_role("button", name="Unlink Google")).to_be_visible()
                state["refuse"] = None
                shot("account-server-refusal")

                # 6. Sessions: sign one device out, then the rest.
                state.update(email=True, accounts=[{"id": "acc-google", "providerId": "google"}])
                load("Devices")
                twice(page.get_by_role("button", name="Sign out Firefox on Windows"))
                expect(page.get_by_role("status").filter(has_text="Device signed out.")).to_be_visible()
                assert last_post() == ("/v1/engine/me/sessions/s-win/end", {}), posts
                expect(page.get_by_text("Firefox on Windows")).to_have_count(0)
                shot("account-device-signed-out")
                twice(page.get_by_role("button", name="Sign out everywhere else", exact=True))
                expect(page.get_by_role("status").filter(has_text="Signed out everywhere else.")).to_be_visible()
                assert last_post() == ("/revoke-other-sessions", {}), posts
                expect(page.get_by_text("Safari on iOS")).to_have_count(0)
                expect(page.get_by_text("Chrome on macOS")).to_be_visible()
                expect(page.get_by_role("button", name="Sign out everywhere else", exact=True)).to_have_count(0)  # nothing else to sign out
                expect(page.get_by_role("button", name="Disconnect Hermes")).to_have_count(0)
                shot("account-others-signed-out")
                # One browser and a connection: they can still be ended together. So they can when the list of devices cannot be read.
                state["agents"] = agent
                load("Devices")
                # With one sign-in and a connection, the button is there, as before.
                button = page.get_by_role("button", name="Sign out everywhere else", exact=True)
                expect(button).to_be_visible()
                # Devices keeps sign-ins only: the connections are on their own page.
                expect(page.get_by_role("heading", name="Connected agents", exact=True)).to_have_count(0)
                expect(page.get_by_role("button", name="Disconnect Hermes")).to_have_count(0)
                shot("account-devices-only")

                # Connections: one table of what acts as the person. Opened from the page list, as a person does; then loaded
                # afresh, since a list read in the last half minute is still the one in memory.
                state["agents"] = many()
                sidebar().get_by_role("link", name="Connections", exact=True).click()
                expect(page.get_by_role("heading", level=1, name="Connections", exact=True)).to_be_visible()
                load("Connections")
                table = page.get_by_role("table", name="Connections")
                rows = table.locator("tbody tr[data-slot=table-row]")
                names = lambda: table.locator("[data-slot=row-toggle]").all_inner_texts()
                expect(rows).to_have_count(8)  # the list is whole before it is read
                assert names() == ["Hermes", "Astra", "Executor", "Claude Code", "Monthly stock report", "Claude Code", LONG, "Unnamed"], names()
                if not phone:
                    expect(table.get_by_role("columnheader", name="Last used")).to_have_attribute("aria-sort", "descending")  # the latest use first
                expect(page.locator("h1 ~ span")).to_have_text("8")  # beside the name: how many are loaded
                # What each may do, in words with a tone: never green, and every tone reads at least 4.5:1, also on an open row.
                expect(table.get_by_text("Can register", exact=True)).to_have_attribute("data-tone", "warning")
                expect(table.get_by_text("Create & assign", exact=True)).to_have_attribute("data-tone", "warning")
                expect(table.get_by_text("See only", exact=True).first).to_have_attribute("data-tone", "neutral")
                expect(table.get_by_text("Can export", exact=True)).to_have_attribute("data-tone", "info")  # exporting alone is information, as on the drawing
                for text in ("Can register", "Create & assign", "See only", "Can export"):  # a toned badge keeps its padding
                    box = table.get_by_text(text, exact=True).first.evaluate("el => [getComputedStyle(el).paddingLeft, getComputedStyle(el).paddingRight]")
                    assert box == ["8px", "8px"], (text, box)
                expect(table.get_by_text("3 apps", exact=True)).to_be_visible()
                expect(table.get_by_text("Never used", exact=True)).to_be_visible()
                if width >= 1280:
                    expect(table.get_by_text("24 Dec 2026 · Edge on Windows").first).to_be_visible()
                else:  # no heading row and no Approved column; both come back in the opened row
                    expect(table.get_by_role("columnheader")).to_have_count(0)
                    expect(table.get_by_text("Edge on Windows", exact=False).first).to_be_hidden()
                    # Two lines per row: the name and the time share the first, the apps and the badge the second.
                    hermes = table.get_by_role("button", name="Hermes", exact=True)
                    first = table.get_by_role("button", name="26 Dec 2026", exact=True).first  # the date, without its time
                    assert abs((first.bounding_box()["y"] + first.bounding_box()["height"] / 2) - (hermes.bounding_box()["y"] + hermes.bounding_box()["height"] / 2)) < 14, (first.bounding_box(), hermes.bounding_box())
                    second = table.get_by_text("Can register", exact=True)
                    assert second.bounding_box()["y"] > hermes.bounding_box()["y"] + hermes.bounding_box()["height"] / 2, "the badge is not under the first line"
                    apps = hermes.locator("xpath=ancestor::tr[1]").get_by_text("Noovoleum Auth", exact=True)
                    name_x = hermes.locator("span").bounding_box()["x"]
                    assert abs(apps.bounding_box()["x"] - name_x) <= 1, (apps.bounding_box(), name_x)  # the second line starts under the name
                    assert hermes.locator("xpath=ancestor::tr[1]").bounding_box()["height"] <= 68, hermes.locator("xpath=ancestor::tr[1]").bounding_box()  # two close lines
                    expect(table.get_by_text("09:30", exact=True)).to_be_hidden()  # the date alone on a phone: the name keeps its room
                    monthly = table.get_by_role("button", name="Monthly stock report", exact=True)
                    assert monthly.locator("span").evaluate("el => el.scrollWidth <= el.clientWidth"), "a short name is cut on the phone"
                    apps = monthly.locator("xpath=ancestor::tr[1]").locator("td").nth(1).locator("span").first
                    assert apps.evaluate("el => el.scrollWidth <= el.clientWidth"), "a desktop width cuts the apps on the phone"
                if theme == "light":
                    for text in ("Can register", "Never used"):
                        assert contrast(table.get_by_text(text, exact=True)) >= 4.5, (text, contrast(table.get_by_text(text, exact=True)))
                    # Also on an open row: a warning there reads at least 4.5:1 on the accent behind it.
                    executor = table.get_by_role("button", name="Executor", exact=True)
                    executor.click()
                    expect(executor).to_have_attribute("aria-expanded", "true")
                    for text in ("Create & assign",):
                        assert contrast(table.get_by_text(text, exact=True)) >= 4.5, (text, contrast(table.get_by_text(text, exact=True)))
                    executor.click()
                    expect(executor).to_have_attribute("aria-expanded", "false")
                # A long name is cut at the column width; the opened row says it in full.
                long_toggle = table.get_by_role("button", name=LONG, exact=True)
                assert long_toggle.locator("span").evaluate("el => el.scrollWidth > el.clientWidth"), "a long name is not cut"
                assert table.evaluate("t => t.getBoundingClientRect().right <= t.parentElement.getBoundingClientRect().right + 1"), "a long name widens the table past its frame"
                long_toggle.click()
                long_detail = page.locator("#" + long_toggle.get_attribute("aria-controls"))
                expect(long_detail.get_by_text(LONG, exact=True)).to_be_visible()
                assert abs(long_detail.get_by_text(LONG, exact=True).bounding_box()["x"] - long_toggle.locator("span").bounding_box()["x"]) <= 1, "the opened row does not start under the name"
                long_toggle.click()
                if not phone:
                    # Every heading starts where its column's text starts: the first under the name, past the arrow.
                    starts = table.evaluate("""t => [...t.querySelectorAll('thead th')].map((th, i) => {
                        const td = t.querySelector('tbody tr[data-slot=table-row]').children[i]
                        const text = td.querySelector('[data-slot=row-toggle] > span') || td
                        const x = (el) => Math.round(el.getBoundingClientRect().left + (el === td ? parseFloat(getComputedStyle(td).paddingLeft) : 0))
                        return [th.textContent.trim(), x(th) + parseFloat(getComputedStyle(th).paddingLeft), x(text)] })""")
                    for name, hx, cx in starts:
                        assert hx == cx, (name, hx, cx)
                    # The free width spreads over the columns; nothing scrolls sideways at 1280, 1440 or 1920, and a long name stays cut.
                    for w in (1280, 1440, 1920):
                        page.set_viewport_size({"width": w, "height": 900})
                        share = table.evaluate("t => t.querySelector('thead th').getBoundingClientRect().width / t.getBoundingClientRect().width")
                        assert share <= 0.3, (w, share)
                        assert table.evaluate("t => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1"), w
                        assert long_toggle.locator("span").evaluate("el => el.scrollWidth > el.clientWidth"), w
                    page.set_viewport_size({"width": width, "height": 900})
                # The views count what the search matches.
                views = page.get_by_role("group", name="Show")
                expect(views.get_by_role("button", name="All 8")).to_have_attribute("aria-pressed", "true")
                tall(*views.get_by_role("button").all())
                # Each view is as wide as its words: the box adds nothing at the sides, and no view's words run into the next.
                extents = views.evaluate('g => [...g.children].map((b) => { const range = document.createRange(); range.selectNodeContents(b); const words = range.getBoundingClientRect(); return { box: b.getBoundingClientRect().width, words: words.right - words.left, left: words.left, right: words.right } })')
                assert all(e["box"] - e["words"] <= 2 for e in extents), extents  # as wide as its words
                assert all(extents[i]["right"] < extents[i + 1]["left"] for i in range(len(extents) - 1)), extents  # no overlap
                views.get_by_role("button", name="See only 5").click()
                assert names() == ["Astra", "Claude Code", "Claude Code", LONG, "Unnamed"], names()
                views.get_by_role("button", name="All 8").click()
                # Sorting by the column titles, where they are drawn (a phone has no heading row: it keeps the latest use first);
                # the order never goes away, it only turns, and a new column starts in its own first direction.
                if not phone:
                    table.get_by_role("columnheader", name="Connection").get_by_role("button").click()
                    expect(table.get_by_role("columnheader", name="Connection")).to_have_attribute("aria-sort", "ascending")
                    assert names() == ["Astra", "Claude Code", "Claude Code", "Executor", "Hermes", "Monthly stock report", LONG, "Unnamed"], names()
                    table.get_by_role("columnheader", name="Connection").get_by_role("button").click()
                    assert names()[0] == "Unnamed", names()
                    table.get_by_role("columnheader", name="Connection").get_by_role("button").click()
                    expect(table.get_by_role("columnheader", name="Connection")).to_have_attribute("aria-sort", "ascending")  # a third click turns, it never clears
                    table.get_by_role("columnheader", name="Last used").get_by_role("button").click()  # a new column starts in its own first direction
                    expect(table.get_by_role("columnheader", name="Last used")).to_have_attribute("aria-sort", "descending")
                    assert names()[0] == "Hermes", names()
                    table.get_by_role("columnheader", name="Last used").get_by_role("button").click()
                    expect(table.get_by_role("columnheader", name="Last used")).to_have_attribute("aria-sort", "ascending")
                    assert names()[0] == "Unnamed", names()  # never used comes first in the oldest-first order
                    table.get_by_role("columnheader", name="Last used").get_by_role("button").click()
                # Search over what is loaded; nothing matching says so and clears.
                if phone:
                    # The views and the search button share one line, as on the drawing.
                    button = page.get_by_role("button", name="Search connections", exact=True).bounding_box()
                    group = page.get_by_role("group", name="Show").bounding_box()
                    assert abs((button["y"] + button["height"] / 2) - (group["y"] + group["height"] / 2)) < 6, (button, group)
                    page.get_by_role("button", name="Search connections", exact=True).click()
                search = page.get_by_role("searchbox", name="Search connections")
                search.fill("claude")
                assert names() == ["Claude Code", "Claude Code"], names()
                expect(views.get_by_role("button", name="All 2")).to_be_visible()
                if phone:  # shutting the phone's search clears it, so no filter stays hidden
                    page.get_by_role("button", name="Search connections", exact=True).click()
                    expect(page.get_by_role("searchbox", name="Search connections")).to_have_count(0)
                    assert len(names()) == 8, names()
                    page.get_by_role("button", name="Search connections", exact=True).click()
                search.fill("zzz")
                expect(page.get_by_role("heading", name="No connection matches", exact=True)).to_be_visible()
                expect(page.get_by_text("Nothing matches “zzz”.", exact=True)).to_be_visible()
                # The toolbar stays while there are connections: the box keeps its words and the focus, typing goes on, and
                # the views stay; only the table gave way.
                expect(search).to_be_focused()
                expect(search).to_have_value("zzz")
                search.press_sequentially("q")
                expect(search).to_have_value("zzzq")
                expect(search).to_be_focused()
                expect(page.get_by_text("Nothing matches “zzzq”.", exact=True)).to_be_visible()
                expect(views.get_by_role("button", name="All 0")).to_be_visible()
                shot("account-connections-no-result")
                page.get_by_role("button", name="Clear search", exact=True).click()
                expect(page.get_by_role("heading", name="No connection matches")).to_have_count(0)
                assert len(names()) == 8, names()
                shot("account-connections")

                # What a connection was given is said per thing, never more than it has; Escape on the name closes the row too.
                hermes = table.get_by_role("button", name="Hermes", exact=True)
                hermes.click()
                expect(page.locator(f"[id='{hermes.get_attribute('aria-controls')}']").get_by_text("Register apps · See members and app roles", exact=True)).to_be_visible()
                expect(hermes).to_be_focused()
                page.keyboard.press("Escape")
                expect(hermes).to_have_attribute("aria-expanded", "false")
                expect(hermes).to_be_focused()

                # An open row: everything the row says, in full, and the way to end it.
                toggle = table.get_by_role("button", name="Claude Code", exact=True).first
                toggle.click()
                expect(toggle).to_have_attribute("aria-expanded", "true")
                detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")  # React ids hold colons: not a CSS id selector
                expect(toggle.locator("xpath=ancestor::tr[1]")).to_have_attribute("aria-current", "true")
                expect(detail.get_by_text("See tickets and boxes", exact=True)).to_be_visible()
                expect(detail.get_by_text("See stations and transactions", exact=True)).to_be_visible()
                if width < 1280:
                    expect(detail.get_by_text("Chrome on macOS · Approved 24 Dec 2026", exact=True)).to_be_visible()
                if theme == "light":
                    assert contrast(table.get_by_text("Can register", exact=True)) >= 4.5
                shot("account-connections-open")
                # Hover cards, by keyboard: an app, "3 apps", a date and a cut ID. Each repeats what the page also shows, and
                # Escape closes the card, not the row.
                def tab_to(text, backwards=False):
                    """Move the focus with the keyboard until the focused control reads `text`; a card opens on keyboard focus."""
                    for _ in range(20):
                        page.keyboard.press("Shift+Tab" if backwards else "Tab")
                        if any(text in (v or "") for v in page.evaluate("[document.activeElement?.textContent, document.activeElement?.getAttribute('aria-label')]")):
                            return
                    raise AssertionError(f"no tab stop reads {text!r}: {page.evaluate('document.activeElement?.outerHTML.slice(0, 200)')}")

                if not phone:
                    card = page.locator("[data-slot=hover-card-content]")
                    toggle.focus()
                    tab_to("Warden")
                    expect(card.get_by_text("See tickets and boxes", exact=True)).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(card).to_have_count(0)
                    tab_to("3 apps", backwards=True)
                    for app in ("Warden", "Nexus", "Dashboard"):
                        expect(card.get_by_text(app, exact=True)).to_be_visible()
                    page.keyboard.press("Escape")
                    expect(card).to_have_count(0)
                    tab_to("25 Dec 2026")
                    expect(card.get_by_text(re.compile(r"^25 December 2026 at 10:00:\d\d"))).to_be_visible()  # to the second, in its zone
                    page.keyboard.press("Escape")
                    expect(card).to_have_count(0)
                    detail.get_by_role("button", name="Disconnect", exact=True).focus()
                    tab_to("Copy connection ID agt-claude-chrome", backwards=True)
                    expect(card.locator("code")).to_have_text("agt-claude-chrome")
                    page.keyboard.press("Escape")
                    expect(toggle).to_have_attribute("aria-expanded", "true")  # the row outlived the cards
                # The whole ID, not what is shown: the browser's own clipboard write is recorded (headless reads of it are unreliable).
                page.evaluate("window.copied = []; navigator.clipboard.writeText = (text) => { window.copied.push(text); return Promise.resolve() }")
                detail.get_by_role("button", name="Copy connection ID agt-claude-chrome", exact=True).click()
                page.wait_for_function("window.copied.includes('agt-claude-chrome')")
                # The row menu holds the rest.
                menu_button = table.get_by_role("button", name="Actions for Hermes on Edge on Windows", exact=True)
                tall(menu_button)
                menu_button.click()
                menu = page.get_by_role("menu")
                expect(menu.get_by_role("menuitem", name="Copy connection ID", exact=True)).to_be_visible()
                tall(*menu.get_by_role("menuitem").all())
                page.keyboard.press("Escape")
                expect(menu).to_have_count(0)
                # Disconnect asks in place and stays asked: Cancel, Escape and Disconnect end the question, nothing else does.
                detail.get_by_role("button", name="Disconnect", exact=True).click()
                ask = detail.get_by_role("group", name="Disconnect Claude Code in Chrome?", exact=True)
                expect(ask).to_be_visible()
                expect(ask.get_by_text("Access to Warden, Nexus stops immediately. Claude Code in Firefox keeps its access.", exact=True)).to_be_visible()
                expect(page.get_by_text("Confirm it’s you", exact=True)).to_have_count(0)  # taking access away needs no proof
                expect(ask.get_by_role("button", name="Cancel", exact=True)).to_be_focused()
                tall(ask.get_by_role("button", name="Cancel", exact=True), ask.get_by_role("button", name="Disconnect", exact=True))
                page.wait_for_timeout(3500)  # it does not forget while the person reads it
                expect(ask).to_be_visible()
                # One destructive style for both themes: the button's text is the page's own background colour, over the error tone.
                assert ask.get_by_role("button", name="Disconnect", exact=True).evaluate("el => getComputedStyle(el).color") == page.evaluate("getComputedStyle(document.body).backgroundColor"), "destructive text is not the page background"
                assert contrast(ask.get_by_role("button", name="Disconnect", exact=True)) >= 4.5, contrast(ask.get_by_role("button", name="Disconnect", exact=True))
                shot("account-connections-disconnect")
                toggle.click()  # neither its own name nor another row's takes the question away
                table.get_by_role("button", name="Astra", exact=True).click()
                expect(ask).to_be_visible()
                ask.get_by_role("button", name="Cancel", exact=True).click()
                expect(ask).to_have_count(0)
                expect(detail.get_by_role("button", name="Disconnect", exact=True)).to_be_focused()
                detail.get_by_role("button", name="Disconnect", exact=True).click()
                page.keyboard.press("Escape")
                expect(ask).to_have_count(0)
                expect(toggle).to_have_attribute("aria-expanded", "true")
                expect(detail.get_by_role("button", name="Disconnect", exact=True)).to_be_focused()
                page.keyboard.press("Escape")  # the second Escape closes the row and returns the focus to its name
                expect(detail).to_have_count(0)
                expect(toggle).to_be_focused()
                # A refusal keeps the question open, and says why.
                toggle.click()
                state["refuse_delete"] = problem("unavailable", "Service Unavailable", 503)
                detail.get_by_role("button", name="Disconnect", exact=True).click()
                ask.get_by_role("button", name="Disconnect", exact=True).click()
                expect(page.locator("[data-slot=toast]").filter(has_text="Could not complete the request.")).to_be_visible()  # the console's words for a refused request
                expect(ask).to_be_visible()
                state["refuse_delete"] = None
                ended.clear()
                state["hold_delete"] = []  # while the request is out, both buttons wait
                ask.get_by_role("button", name="Disconnect", exact=True).click()
                expect(ask.get_by_role("button", name=re.compile(r"^Disconnect"))).to_be_disabled()  # "Disconnecting…" while it waits
                expect(ask.get_by_role("button", name="Cancel", exact=True)).to_be_disabled()
                for held in state["hold_delete"]:
                    held.fulfill(json={"ok": True})
                state["hold_delete"] = None
                toast = page.locator("[data-slot=toast]").filter(has_text="Claude Code disconnected.")
                expect(toast).to_be_visible()
                tall(toast.get_by_role("button", name="Close", exact=True))
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                expect(page.locator("[data-slot=toast]")).to_have_count(0)
                assert ended == [origin + "/v1/mcp/connections/agt-claude-chrome"], ended
                expect(table.get_by_role("button", name="Claude Code", exact=True)).to_have_count(1)  # the one in Firefox stays
                expect(detail).to_have_count(0)
                # The focus moved on: to the row that took its place.
                page.wait_for_function("document.activeElement?.textContent === 'Monthly stock report'")
                # Keyboard only, end to end: open a row, ask, answer.
                executor = table.get_by_role("button", name="Executor", exact=True)
                executor.focus()
                page.keyboard.press("Enter")
                executor_detail = page.locator(f"[id='{executor.get_attribute('aria-controls')}']")
                tab_to("Copy connection ID agt-executor")  # the row's own controls come first, then the opened row: its ID,
                tab_to("Disconnect")  # then Disconnect
                page.keyboard.press("Enter")
                expect(executor_detail.get_by_role("button", name="Cancel", exact=True)).to_be_focused()
                page.keyboard.press("Tab")
                page.keyboard.press("Enter")
                expect(page.locator("[data-slot=toast]").filter(has_text="Executor disconnected.")).to_be_visible()
                assert ended[-1] == origin + "/v1/mcp/connections/agt-executor", ended
                # The focus goes to the row that took the ended one's place as drawn, not as answered; after the last one, to the page.
                state["agents"] = [connection(f"agt-{n.lower()}", n, used, EDGE, grant("nexus", "Nexus", res("Stations", "See"))) for n, used in
                                   (("Alpha", "2026-12-01T10:00:00Z"), ("Beta", "2026-12-20T10:00:00Z"), ("Gamma", "2026-12-10T10:00:00Z"))]
                load("Connections")
                for name, then in (("Beta", "Gamma"), ("Gamma", "Alpha"), ("Alpha", None)):
                    row = table.get_by_role("button", name=name, exact=True)
                    row.click()
                    opened = page.locator(f"[id='{row.get_attribute('aria-controls')}']")
                    opened.get_by_role("button", name="Disconnect", exact=True).click()
                    opened.get_by_role("group").get_by_role("button", name="Disconnect", exact=True).click()
                    if then:
                        expect(table.get_by_role("button", name=then, exact=True)).to_be_focused()
                    else:
                        expect(page.get_by_role("heading", name="Nothing is connected.", exact=True)).to_be_visible()
                        page.wait_for_function("document.activeElement !== document.body && document.activeElement.contains(document.querySelector('h1'))")
                # 25 show, then Load more shows the rest; the count says what is shown.
                state["agents"] = [connection(f"agt-{i:02d}", f"Report {i:02d}", f"2026-12-{26 - i // 2:02d}T0{i % 10}:00:00Z", None, grant("nexus", "Nexus", res("Stations", "See"))) for i in range(40)]
                load("Connections")
                table = page.get_by_role("table", name="Connections")
                expect(table.locator("tbody tr[data-slot=table-row]")).to_have_count(25)
                expect(page.get_by_text("25 of 40 shown", exact=True)).to_be_visible()
                shot("account-connections-load-more")
                page.get_by_role("button", name="Load more", exact=True).click()
                expect(page.get_by_text("25 of 40 shown", exact=True)).to_have_count(0)
                expect(page.get_by_role("button", name="Load more", exact=True)).to_have_count(0)
                expect(table.locator("tbody tr[data-slot=table-row]")).to_have_count(40)
                # Loading, a failure with Retry, and nothing yet.
                state.update(agents=many(), hold=[])
                load("Connections")  # the answer is held back
                expect(page.get_by_role("status", name="Loading connections", exact=True)).to_be_visible()
                shot("account-connections-loading")
                for held in state["hold"]:
                    held.fulfill(json=state["agents"])
                state["hold"] = None
                expect(page.get_by_role("table", name="Connections")).to_be_visible()
                state.update(fail=True)
                with page.expect_response("**/v1/mcp/connections"):
                    load("Connections")
                expect(page.get_by_role("alert").filter(has_text="Could not load your connections")).to_be_visible()
                shot("account-connections-failed")
                state["fail"] = False
                page.get_by_role("button", name="Retry", exact=True).click()
                expect(page.get_by_role("table", name="Connections")).to_be_visible()
                state.update(agents=[], hold=[])
                load("Connections")
                expect(page.get_by_role("status", name="Loading connections", exact=True)).to_be_visible()
                for held in state["hold"]:
                    held.fulfill(json=state["agents"])
                state["hold"] = None
                expect(page.get_by_role("heading", name="Nothing is connected.", exact=True)).to_be_visible()
                expect(page.get_by_role("table", name="Connections")).to_have_count(0)
                expect(page.get_by_role("searchbox", name="Search connections")).to_have_count(0)  # nothing to search
                shot("account-connections-empty")
                # After "sign out everywhere else" the Connections page is fresh too, without a page load: open it from the page list.
                state["agents"] = agent
                load("Devices")
                twice(page.get_by_role("button", name="Sign out everywhere else", exact=True))
                expect(page.get_by_role("status").filter(has_text="Signed out everywhere else.")).to_be_visible()
                sidebar().get_by_role("link", name="Connections", exact=True).click()
                expect(page.get_by_role("heading", level=1, name="Connections", exact=True)).to_be_visible()
                expect(page.get_by_role("heading", name="Nothing is connected.", exact=True)).to_be_visible()

                # No MCP address on this installation: both addresses answer 404, and there is no Connections page in the
                # page list, exactly as there is no Approvals. Devices stays.
                state["no_mcp"] = True
                load("Devices")
                nav = sidebar()
                expect(nav.get_by_role("link", name="Devices", exact=True)).to_be_visible()
                expect(nav.get_by_role("link", name="Connections", exact=True)).to_have_count(0)
                expect(nav.get_by_role("link", name="Approvals", exact=True)).to_have_count(0)
                close_sidebar()
                # Still on Devices: on a phone its entry lives only in the (now shut) drawer, so the page's own heading proves it.
                expect(page.get_by_role("heading", level=1, name="Devices", exact=True)).to_be_visible()
                shot("account-no-mcp")
                # A failed request says nothing about the address: Connections stays reachable.
                state.update(no_mcp=False, proposals_down=True)
                with page.expect_response("**/v1/mcp/proposals"):
                    load("Devices")
                page.wait_for_timeout(300)
                expect(sidebar().get_by_role("link", name="Connections", exact=True)).to_be_visible()
                close_sidebar()
                # With an address again and nothing connected, the entry is there and the page says so in one line.
                state.update(proposals_down=False, agents=[])
                load("Connections")
                expect(page.get_by_text("Nothing is connected.", exact=True)).to_be_visible()

                # 7. Name: trimmed and saved; empty is stopped on the page.
                state.update(sessions=fresh_state()["sessions"])
                load("General")
                field = page.get_by_label("Display name", exact=True)
                before = len(posts)
                field.fill("   ")
                page.get_by_role("button", name="Save changes", exact=True).click()
                expect(page.get_by_role("alert").filter(has_text="Enter a name.")).to_be_visible()
                assert len(posts) == before, "an empty name must send nothing"
                field.fill("  Ratna Wibowo-Putri  ")
                page.get_by_role("button", name="Save changes", exact=True).click()
                expect(page.get_by_role("status").filter(has_text="Saved.")).to_be_visible()
                assert last_post() == ("/update-user", {"name": "Ratna Wibowo-Putri"}), posts
                expect(field).to_have_value("Ratna Wibowo-Putri")
                shot("account-name-saved")

                # 8. Thirty hours after sign-in Devices still works. Unlink still requires a fresh sign-in.
                page.clock.set_fixed_time("2026-12-03T07:00:00Z")
                state.update(stale=True, email=True, accounts=[{"id": "acc-google", "providerId": "google"}], passkeys=[])
                load("Devices")
                stale = "Sign in again first. This needs a sign-in from the last 24 hours."
                expect(page.get_by_text("Current session", exact=True)).to_be_visible()
                expect(page.get_by_text("Firefox on Windows")).to_be_visible()
                expect(page.get_by_role("alert").filter(has_text=stale)).to_have_count(0)
                shot("account-stale-sessions")
                twice(page.get_by_role("button", name="Sign out Firefox on Windows"))
                expect(page.get_by_text("Firefox on Windows")).to_have_count(0)
                load()
                twice(page.get_by_role("button", name="Unlink Google"))
                expect(page.get_by_role("alert").filter(has_text=stale)).to_have_count(1)  # and the unlink
                expect(page.get_by_role("button", name="Unlink Google")).to_be_visible()
                state["stale"] = False

                # 9. Add a passkey: confirm it is you first, then the browser creates it on a click of its own.
                confirms.clear()
                load()
                page.get_by_role("button", name="Add passkey", exact=True).click()
                dialog = page.get_by_role("dialog", name="Add a passkey")
                expect(dialog.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                assert confirms == [], confirms  # an account with a factor is asked first
                shot("account-passkey-confirm")
                dialog.get_by_label("Authenticator code", exact=True).press_sequentially("481207", timeout=15_000)
                create = dialog.get_by_role("button", name="Create passkey", exact=True)
                expect(create).to_be_focused()
                assert confirms == [{"method": "totp", "code": "481207"}], confirms
                shot("account-passkey-create")
                create.click()
                expect(dialog).to_have_count(0)
                expect(page.get_by_role("status").filter(has_text="Passkey added.")).to_be_visible()
                assert last_post() == ("/passkey/verify-registration", {"response": {"id": "new-key", "challenge": "register-1"}}), posts
                expect(page.get_by_text("Passkeys · 1 added")).to_be_visible()

                assert not errors, errors
                context.close()
                print(f"PASS account {width}px {theme}: name, passkeys, unlink, last-method refusal (page and server), dead links, SSO, sessions, stale sign-in, connections table (sort, views, search, open row, hover cards, disconnect confirm, load more, loading, failed, empty)", flush=True)
    finally:
        server.shutdown()
