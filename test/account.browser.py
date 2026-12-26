"""Account self-service against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Account security lets a signed-in person rename themselves, add a passkey (after confirming it is them), remove one, unlink Google or Microsoft, see where they
are signed in and sign other devices out, and refuses to remove the last way to sign in.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark, of each state."""
import json
import os
import re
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
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
IP = "203.0.113.77"  # a documentation address: the page must never show it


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
            {"id": "s-here", "token": "tok-here", "createdAt": "2026-12-02T01:00:00Z", "expiresAt": "2026-12-09T01:00:00Z", "userAgent": MAC, "ipAddress": IP},
            {"id": "s-phone", "token": "tok-phone", "createdAt": "2026-12-01T07:00:00Z", "expiresAt": "2026-12-08T07:00:00Z", "userAgent": IPHONE, "ipAddress": IP},
            {"id": "s-win", "token": "tok-win", "createdAt": "2026-11-28T03:00:00Z", "expiresAt": "2026-12-05T03:00:00Z", "userAgent": FIREFOX, "ipAddress": IP},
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
            for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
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

                def agents(r):
                    if state.get("no_mcp"):  # this installation has no MCP endpoint
                        return r.fulfill(status=404, json={"code": "not_found"})
                    if r.request.method == "DELETE":
                        ended.append(r.request.url)
                        state["agents"] = []
                        return r.fulfill(json={"ok": True})
                    r.fulfill(json=state["agents"])
                page.route("**/v1/mcp/connections", agents)
                page.route("**/v1/mcp/connections/*", agents)
                # The shell asks this one address to learn whether Auth has an MCP at all: it shows Approvals and Connections on its answer.
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(status=404, json={"code": "not_found"}) if state.get("no_mcp") else
                           r.fulfill(status=500, json={"code": "unavailable"}) if state.get("proposals_down") else r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))

                def auth(r):
                    path = urlsplit(r.request.url).path.removeprefix("/api/auth")
                    if r.request.method == "POST":
                        body = r.request.post_data_json
                        posts.append((path, body))
                        # The pinned server answers SESSION_NOT_FRESH on these two routes only.
                        if state["stale"] and path == "/unlink-account":
                            return r.fulfill(**problem("SESSION_NOT_FRESH", "Session is not fresh", 403))
                        if state["refuse"] and path in ("/unlink-account", "/passkey/delete-passkey"):
                            return r.fulfill(**state["refuse"])
                    if state["stale"] and path == "/list-sessions":
                        return r.fulfill(**problem("SESSION_NOT_FRESH", "Session is not fresh", 403))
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
                    if path == "/list-sessions":
                        return r.fulfill(json=state["sessions"])
                    if path == "/get-session":
                        return r.fulfill(json={"session": {"id": "s-here"}, "user": {"id": "ratna"}})
                    if path == "/passkey/delete-passkey":
                        removals.append(json.loads(r.request.headers["x-auth-confirm"]))
                        state["passkeys"] = [p for p in state["passkeys"] if p["id"] != body["id"]]
                        return r.fulfill(json={"status": True})
                    if path == "/unlink-account":
                        state["accounts"] = [a for a in state["accounts"] if a["id"] != body["accountId"]]
                        return r.fulfill(json={"status": True})
                    if path == "/revoke-session":
                        state["sessions"] = [s for s in state["sessions"] if s["token"] != body["token"]]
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
                        for b in buttons:
                            assert b.bounding_box()["height"] >= 44, (b, b.bounding_box())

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

                # 1. The pages: profile, methods with their passkeys, sessions. No IP address anywhere.
                load("General")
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
                expect(page.get_by_text("Chrome on macOS")).to_be_visible()
                expect(page.get_by_text("Safari on iOS")).to_be_visible()
                expect(page.get_by_text("Firefox on Windows")).to_be_visible()
                here = page.locator("li").filter(has_text="Chrome on macOS")
                expect(here.get_by_text("This device", exact=True)).to_be_visible()
                expect(here.get_by_role("button")).to_have_count(0)  # no sign-out for the session you are using
                assert IP not in page.inner_text("body"), "an IP address is on the page"
                tall(page.get_by_role("button", name="Sign out Firefox on Windows"), page.get_by_role("button", name="Sign out everywhere else", exact=True))
                shot("account-devices")
                load()

                # 2. Remove a passkey: it takes a confirmation, and removes exactly that passkey.
                page.get_by_role("button", name="Remove MacBook Touch ID").click()
                dialog = page.get_by_role("dialog", name="Remove MacBook Touch ID")
                expect(dialog.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                assert not [p for p in posts if p[0] == "/passkey/delete-passkey"], posts
                shot("account-passkey-remove")
                dialog.get_by_label("Authenticator code", exact=True).press_sequentially("481207")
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
                assert last_post() == ("/revoke-session", {"token": "tok-win"}), posts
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

                # Connections: what each may do, and ending one. Opened from the page list, as a person does.
                sidebar().get_by_role("link", name="Connections", exact=True).click()
                expect(page.get_by_role("heading", level=1, name="Connections", exact=True)).to_be_visible()
                expect(page.get_by_text("Apps: see, register", exact=True)).to_be_visible()
                expect(page.get_by_text(re.compile(r"^Approved .*2026.* in Edge on Windows"))).to_be_visible()
                expect(page.get_by_text(re.compile(r"^Last used .*2026"))).to_be_visible()
                shot("account-connections")
                twice(page.get_by_role("button", name="Disconnect Hermes"))
                expect(page.get_by_role("status").filter(has_text="Hermes disconnected.")).to_be_visible()
                assert ended == [origin + "/v1/mcp/connections/agent-1"], ended
                expect(page.get_by_role("button", name="Disconnect Hermes")).to_have_count(0)
                # Nothing connected is said in one line, not left blank; and nothing then speaks of changing a connection.
                expect(page.get_by_text("Nothing is connected.", exact=True)).to_be_visible()
                expect(page.get_by_text("To change what one of them may do", exact=False)).to_have_count(0)
                shot("account-connections-empty")
                # After "sign out everywhere else" the Connections page is fresh too, without a page load: open it from the page list.
                state["agents"] = agent
                load("Devices")
                twice(page.get_by_role("button", name="Sign out everywhere else"))
                expect(page.get_by_role("status").filter(has_text="Signed out everywhere else.")).to_be_visible()
                sidebar().get_by_role("link", name="Connections", exact=True).click()
                expect(page.get_by_role("heading", level=1, name="Connections", exact=True)).to_be_visible()
                expect(page.get_by_text("Nothing is connected.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Disconnect Hermes")).to_have_count(0)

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

                # 8. A sign-in older than 24 hours: the two routes that need a fresh one (unlink, list sessions) say so.
                state.update(stale=True, email=True, accounts=[{"id": "acc-google", "providerId": "google"}], passkeys=[])
                load("Devices")
                stale = "Sign in again first. This needs a sign-in from the last 24 hours."
                expect(page.get_by_role("alert").filter(has_text=stale)).to_have_count(1)  # the sessions list
                shot("account-stale-sessions")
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
                dialog.get_by_label("Authenticator code", exact=True).press_sequentially("481207")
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
                print(f"PASS account {width}px {theme}: name, passkeys, unlink, last-method refusal (page and server), dead links, SSO, sessions, stale sign-in", flush=True)
    finally:
        server.shutdown()
