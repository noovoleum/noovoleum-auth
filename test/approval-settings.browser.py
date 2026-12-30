"""Approval Settings page against the built SPA with synthetic HTTP fixtures (contract/designs/mcp-gateway.md, P11 to P16).

Each app has Reads and Changes, each with its number; each action and each group has one radio group of three: Always allow,
Always ask, Blocked, with "Mixed" when a group's actions differ. The three values go out as the server takes them, `from` being
the stored row, and a group set to allow names the actions it covers, without those that always ask. A stored block of one
action or of a whole group shows and can be lifted, with a confirmation; a looser choice always asks, a stricter one never does.
An action that always asks has a lock and cannot be allowed. An action that moved from reads to changes shows in its new group,
and a saved choice for an action the app did not name stays under its own name. The app's own list decides what may be allowed:
with no agent connected, or no answer, the saved choices stay and can be made stricter. A refused save (409) reads again, keeps
the draft and names the action that changed; a failed read keeps the draft too. Leaving with unsaved changes asks. Auth's own
actions are there. Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
import json
import os
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

PNG = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082")
EMAIL = "sari.wijaya@noovoleum.example"


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
shots = os.environ.get("AUTH_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)

# The app's actions, in its own order: two reads, three changes and one that always asks.
ACTIONS = [("List tickets", "ticket_list", "reads"), ("Get ticket", "ticket_show", "reads"),
           ("Close ticket", "close_ticket", "runs"), ("Rename ticket", "rename_ticket", "asks"),
           ("Delete ticket", "delete_ticket", "always"), ("Add comment", "add_comment", "runs")]
WARDEN = [{"tool": t, "title": title, "kind": kind} for title, t, kind in ACTIONS]
AUTH = [{"tool": "apps_list", "title": "List the applications registered in Noovoleum Auth.", "kind": "reads"},
        {"tool": "app_register", "title": "Register an application.", "kind": "always"}]


def looser(app, changes):
    """As the server does (P14): block to ask, block to allow, ask to allow, or an allow, needs a confirmation."""
    rows = app["choices"]
    for c in changes:
        if c["to"] == "allow":
            return True
        if c["to"] == "ask":
            if c["tool"] and any(r["setting"] == "block" and (r["tool"] == c["tool"] or (not r["tool"] and r["reads"] == c["reads"])) for r in rows):
                return True
            if not c["tool"] and any(r["setting"] == "block" and r["reads"] == c["reads"] for r in rows):
                return True
    return False


def apply(app, changes):
    """As saveSettings does: a group replaces the single choices in its group, allow writes the named actions only."""
    rows = app["choices"]
    for c in changes:
        cur = next((r["setting"] for r in rows if r["reads"] == c["reads"] and r["tool"] == c["tool"]), None)
        if cur != c["from"]:
            return "setting_changed"
    for c in changes:
        tool, reads, to = c["tool"], c["reads"], c["to"]
        if tool:
            rows[:] = [r for r in rows if r["tool"] != tool] + [{"tool": tool, "reads": reads, "setting": to}]
        elif to == "allow":
            rows[:] = [r for r in rows if r["reads"] != reads] + [{"tool": t, "reads": reads, "setting": "allow"} for t in c.get("shown", [])]
        else:
            rows[:] = [r for r in rows if r["reads"] != reads] + [{"tool": "", "reads": reads, "setting": to}] + [{**r, "setting": to} for r in rows if r["reads"] == reads and r["tool"]]
    return None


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
                page.add_init_script(f"localStorage.theme = {json.dumps(theme)}")
                page.add_init_script("""PublicKeyCredential.parseRequestOptionsFromJSON = (o) => o
                    navigator.credentials.get = async ({ publicKey }) => ({ toJSON: () => ({ id: 'key-1', challenge: publicKey.challenge }) })""")
                errors, saves, asked, state = [], [], [], {"recent": 0}
                asks: dict = {"apps": [{"app": "warden", "name": "Warden", "choices": []}], "tools": {"warden": {"connected": True, "error": None, "tools": WARDEN}},
                              "refuse": None, "down": False}
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "sari", "name": "Sari Wijaya", "email": EMAIL, "platformAdmin": False}, "passkey": True, "pin": True, "orgs": [
                    {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "member", "permissions": []}]}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(json=[]))
                page.route("**/v1/step-up/passkey", lambda r: (asked.append(r.request.post_data), r.fulfill(json={"challenge": "challenge-1", "allowCredentials": []})))
                # The uploaded icon for Warden; every other app has none and shows its shared mark.
                page.route("**/v1/engine/apps/*/icon", lambda r: r.fulfill(status=200, content_type="image/png", body=PNG)
                           if "/apps/warden/icon" in r.request.url else r.fulfill(status=404, json={"code": "not_found"}))

                def tools_of(slug):
                    return asks["tools"].get(slug, {"connected": True, "error": None, "tools": []})

                def choose(r):
                    slug = urlsplit(r.request.url).path.split("/")[-1]
                    a = next(x for x in asks["apps"] if x["app"] == slug)
                    if r.request.method == "POST":
                        return r.fulfill(json=tools_of(slug))
                    body = r.request.post_data_json
                    saves.append(body)
                    changes = body["changes"]
                    # As the server does (P14): the app's list comes before any proof; a stale choice is 409; a looser choice
                    # goes out with no proof first and asks, and a confirmation in the last ten minutes is enough.
                    if any(c["to"] == "allow" for c in changes) and not tools_of(slug)["connected"]:
                        return r.fulfill(status=409, json={"code": "app_not_connected"})
                    for c in changes:
                        if next((x["setting"] for x in a["choices"] if x["reads"] == c["reads"] and x["tool"] == c["tool"]), None) != c["from"]:
                            return r.fulfill(status=409, json={"code": "setting_changed"})
                    if "code" not in body and looser(a, changes) and time.time() >= state["recent"]:
                        return r.fulfill(status=403, json={"code": "step_up_required"})
                    if "code" in body:
                        state["recent"] = time.time() + 600
                    if asks["refuse"]:
                        return r.fulfill(status=409, json={"code": asks["refuse"]})
                    err = apply(a, changes)
                    if err:
                        return r.fulfill(status=409, json={"code": err})
                    r.fulfill(json={"ok": True})

                page.route("**/v1/mcp/asks", lambda r: r.fulfill(status=503, json={"code": "unavailable"}) if asks["down"] else r.fulfill(json=asks["apps"]))
                page.route("**/v1/mcp/asks/*", choose)

                def fixture(rows, tools=None):
                    """A fresh saved state for Warden, and no confirmation remembered from an earlier step."""
                    warden = next((a for a in asks["apps"] if a["app"] == "warden"), None)
                    if warden is not None:
                        warden["choices"] = [dict(r) for r in rows]
                    if tools is not None:
                        asks["tools"]["warden"] = tools
                    asks["refuse"], asks["down"], state["recent"] = None, False, 0

                def shot(name):
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
                    if phone:
                        for el in [*page.get_by_role("main").get_by_role("button").all(), *page.get_by_role("main").get_by_role("radio").all()]:
                            assert el.bounding_box()["height"] >= 44, (name, el.get_attribute("aria-label"), el.bounding_box())
                    if shots:
                        page.screenshot(path=f"{shots}/approval-settings-{name}-{width}-{theme}.png", full_page=True, animations="disabled")

                def app(name="Warden"):
                    return page.get_by_role("article", name=name)

                def rg(scope, name):
                    return scope.get_by_role("radiogroup", name=name, exact=True)

                def radio(scope, name, word):
                    return rg(scope, name).get_by_role("radio", name=word, exact=True)

                def checked(scope, name, word):
                    expect(radio(scope, name, word)).to_have_attribute("aria-checked", "true")

                # 1. The page: two groups with their numbers, three choices for every action, the lock on what always asks,
                #    the uploaded icon at the heading and in the list, and nothing to save.
                fixture([])
                page.goto(origin + "/approvals")
                page.get_by_role("navigation", name="Approvals pages").get_by_role("link", name="Approval Settings").click()
                expect(page).to_have_url(origin + "/approvals/settings")
                expect(page.get_by_role("heading", name="Approvals", exact=True)).to_be_visible()
                expect(page.get_by_role("navigation", name="Approvals pages").locator("[aria-current=page]")).to_have_text("Approval Settings")
                warden = app()
                expect(warden.get_by_role("heading", name="Warden")).to_be_visible()
                expect(warden.locator("img").first).to_have_attribute("src", "/v1/engine/apps/warden/icon")
                expect(warden.get_by_role("region", name="Reads").locator("h3")).to_have_text("Reads")
                expect(warden.get_by_role("region", name="Reads").locator("h3 + span")).to_have_text("2")
                expect(warden.get_by_role("region", name="Changes").locator("h3")).to_have_text("Changes")
                expect(warden.get_by_role("region", name="Changes").locator("h3 + span")).to_have_text("4")
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(4)
                expect(warden.get_by_text("Always ask: you approve each time")).to_be_visible()
                expect(warden.get_by_text("Ask and block for a whole group also hold for actions the app adds later.")).to_have_count(1)
                checked(warden, "List tickets", "Always allow")
                checked(warden, "Close ticket", "Always allow")
                checked(warden, "Rename ticket", "Always ask")
                checked(warden, "Add comment", "Always allow")
                # An action that always asks: a lock, ask or blocked, never allow.
                checked(warden, "Delete ticket", "Always ask")
                expect(radio(warden, "Delete ticket", "Always allow")).to_be_disabled()
                expect(radio(warden, "Delete ticket", "Blocked")).to_be_enabled()
                expect(warden.get_by_text("Always asks", exact=True)).to_have_count(1)
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                shot("list")

                # 2. A stricter choice goes out at once, with no proof, as the three values the server takes. A looser one asks.
                radio(warden, "Close ticket", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_be_visible()
                shot("unsaved")
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")
                assert saves[-1] == {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "ask"}]}, saves[-1]
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                # Looser: allow for an action that asks is confirmed, and the challenge carries nothing.
                radio(warden, "Close ticket", "Always allow").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "allow"}]}, saves[-1]  # no proof yet
                shot("confirm")
                asked.clear()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")
                assert asked == [None], asked
                assert saves[-1] == {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "allow"}],
                                     "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}, saves[-1]

                # 3. A stored block of one action: shown as Blocked, and lifted only with a confirmation.
                fixture([{"tool": "close_ticket", "reads": False, "setting": "block"}])
                page.reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()
                shot("block")
                radio(warden, "Close ticket", "Always ask").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}]}, saves[-1]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")

                # 4. A stored block of a whole group: shown on the group and on its actions, lifted for the group as one.
                fixture([{"tool": "", "reads": True, "setting": "block"}])
                page.reload()
                warden = app()
                checked(warden, "All reads", "Blocked")
                checked(warden, "List tickets", "Blocked")
                checked(warden, "Get ticket", "Blocked")
                radio(warden, "All reads", "Always ask").click()
                # A group choice replaces the single choices in it: they show the group's choice and cannot be set apart.
                checked(warden, "List tickets", "Always ask")
                expect(radio(warden, "List tickets", "Blocked")).to_be_disabled()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "", "reads": True, "from": "block", "to": "ask"}]}, saves[-1]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "All reads", "Always ask")

                # 5. Allow for a group names the actions it covers, without the one that always asks.
                fixture([{"tool": "close_ticket", "reads": False, "setting": "block"}])
                page.reload()
                warden = app()
                radio(warden, "All changes", "Always allow").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "", "reads": False, "from": None, "to": "allow", "shown": ["close_ticket", "rename_ticket", "add_comment"]}]}, saves[-1]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")
                checked(warden, "Rename ticket", "Always allow")
                checked(warden, "Delete ticket", "Always ask")  # left out of shown, so it still asks

                # 6. Mixed: a group whose actions differ, until the last one is set to the same choice.
                fixture([{"tool": "add_comment", "reads": False, "setting": "ask"}])
                page.reload()
                warden = app()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()
                expect(rg(warden, "All changes").locator("[aria-checked=true]")).to_have_count(0)
                radio(warden, "Close ticket", "Always ask").click()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_have_count(0)
                checked(warden, "All changes", "Always ask")
                warden.get_by_role("button", name="Discard").click()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()

                # 7. An action that moved from reads to changes shows in its new group, and its old block still counts.
                fixture([{"tool": "close_ticket", "reads": True, "setting": "block"}])
                page.reload()
                warden = app()
                expect(warden.get_by_role("region", name="Reads").get_by_role("listitem")).to_have_count(2)
                expect(warden.get_by_role("region", name="Reads").get_by_text("Close ticket")).to_have_count(0)
                checked(warden, "Close ticket", "Blocked")
                radio(warden, "Close ticket", "Always ask").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "ask"}]}, saves[-1]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")

                # 8. A saved choice for an action the app did not name stays visible under its own name.
                fixture([{"tool": "legacy_action", "reads": False, "setting": "ask"}])
                page.reload()
                warden = app()
                checked(warden, "legacy_action", "Always ask")
                expect(radio(warden, "legacy_action", "Always allow")).to_be_disabled()
                radio(warden, "legacy_action", "Blocked").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                assert saves[-1] == {"changes": [{"tool": "legacy_action", "reads": False, "from": "ask", "to": "block"}]}, saves[-1]

                # 9. Changed somewhere else: read again, keep the draft, and say which action changed.
                fixture([])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                radio(warden, "Add comment", "Blocked").click()
                fixture([{"tool": "close_ticket", "reads": False, "setting": "ask"}])
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.locator("p[role=alert]")).to_have_text("“Close ticket” was changed somewhere else. Check it and save again.")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()  # Add comment is still there
                checked(warden, "Add comment", "Blocked")
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                assert saves[-1] == {"changes": [{"tool": "add_comment", "reads": False, "from": None, "to": "block"}]}, saves[-1]

                # 10. A read that fails after a save: what was saved shows, and the page says it could not check. A draft stays
                #     through a failed read as well.
                fixture([])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["down"] = True
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(page.get_by_text("Could not check for newer settings.")).to_be_visible()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")
                shot("not-checked")
                asks["down"] = False
                page.get_by_role("button", name="Try again").click()
                expect(page.get_by_text("Could not check for newer settings.")).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")
                # A draft with a failed read: it stays, and so does the change it would save.
                radio(warden, "Add comment", "Blocked").click()
                asks["down"], asks["refuse"] = True, "setting_changed"
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(page.get_by_text("Could not check for newer settings.")).to_be_visible()
                checked(warden, "Add comment", "Blocked")
                asks["down"], asks["refuse"] = False, None
                page.get_by_role("button", name="Try again").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)

                # 11. No agent connected: the saved choices stay and can be made stricter; allow cannot be saved.
                fixture([{"tool": "add_comment", "reads": False, "setting": "ask"}])
                page.reload()
                warden = app()
                radio(warden, "Rename ticket", "Always allow").click()  # the list is there, so allow can be chosen
                fixture([{"tool": "add_comment", "reads": False, "setting": "ask"}], tools={"connected": False, "error": None, "tools": []})
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.locator("p[role=alert]")).to_have_text("Allowing can’t be saved: no agent is connected to Warden. Asking and blocking can be saved.")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                radio(warden, "Rename ticket", "Blocked").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                assert saves[-1] == {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "block"}]}, saves[-1]
                # Without a list: saved choices shown, allow off, and the sentence says what is missing.
                page.reload()
                warden = app()
                expect(warden.get_by_text("Connect an agent to Warden to see its actions. A saved choice can still be made stricter.")).to_be_visible()
                checked(warden, "add_comment", "Always ask")
                expect(radio(warden, "add_comment", "Always allow")).to_be_disabled()
                expect(radio(warden, "All changes", "Always allow")).to_be_disabled()
                radio(warden, "add_comment", "Blocked").click()
                warden.get_by_role("button", name="Save", exact=True).click()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                assert saves[-1] == {"changes": [{"tool": "add_comment", "reads": False, "from": "ask", "to": "block"}]}, saves[-1]

                # 12. The app does not answer: what was chosen is still there and can be made stricter.
                fixture([{"tool": "add_comment", "reads": False, "setting": "ask"}], tools={"connected": True, "error": "app_timeout", "tools": []})
                page.reload()
                warden = app()
                expect(warden.get_by_text("Warden didn’t answer, so some actions may be missing.")).to_be_visible()
                expect(warden.get_by_role("button", name="Try again")).to_be_visible()
                checked(warden, "add_comment", "Always ask")
                expect(radio(warden, "add_comment", "Always allow")).to_be_disabled()
                shot("no-answer")

                # 13. Leaving with unsaved changes asks.
                fixture([], tools={"connected": True, "error": None, "tools": WARDEN})
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                page.get_by_role("navigation", name="Approvals pages").get_by_role("link", name="Requests").click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to these approval settings. Leaving will discard them.")
                page.get_by_role("button", name="Stay").click()
                expect(page).to_have_url(origin + "/approvals/settings")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                page.get_by_role("navigation", name="Approvals pages").get_by_role("link", name="Requests").click()
                page.get_by_role("button", name="Discard and leave").click()
                expect(page).to_have_url(origin + "/approvals")
                page.goto(origin + "/approvals/settings")
                warden = app()
                expect(warden.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")

                # 14. Keyboard: one tab stop per group, arrow keys move and choose.
                rg(warden, "Close ticket").get_by_role("radio", name="Always allow", exact=True).focus()
                expect(rg(warden, "Close ticket").locator("[tabindex='0']")).to_have_count(1)
                page.keyboard.press("ArrowRight")
                checked(warden, "Close ticket", "Always ask")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                page.keyboard.press("ArrowRight")
                checked(warden, "Close ticket", "Blocked")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                page.keyboard.press("ArrowLeft")
                checked(warden, "Close ticket", "Always ask")
                warden.get_by_role("button", name="Discard").click()

                # 15. Search over the actions, and a name nobody has.
                page.get_by_label("Find an action").fill("Rename")
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(1)
                expect(warden.get_by_role("region", name="Reads")).to_have_count(0)
                page.get_by_label("Find an action").fill("nothing like this")
                expect(warden.get_by_text("No action with that name.")).to_be_visible()
                page.get_by_label("Find an action").fill("")

                # 16. Two apps, the second without an uploaded icon: the shared mark, a name as plain text, and the phone list first.
                asks["apps"] = [{"app": "field", "name": "Field \u202ework", "choices": []}, {"app": "warden", "name": "Warden", "choices": []}]
                asks["tools"]["field"] = {"connected": True, "error": None, "tools": [{"tool": "field_list", "title": "List sites", "kind": "reads"}]}
                page.goto(origin + "/approvals/settings")
                apps = page.get_by_role("navigation", name="Apps", exact=True).get_by_role("link")
                expect(apps).to_have_text(["Field ⟨U+202E⟩work", "Warden"])
                if phone:
                    expect(page.get_by_role("article")).to_have_count(0)
                apps.nth(1).click()
                expect(app()).to_be_visible()
                page.goto(origin + "/approvals/settings?app=field")
                expect(app("Field ⟨U+202E⟩work").locator("img")).to_have_count(0)
                expect(app("Field ⟨U+202E⟩work").locator("svg").first).to_be_visible()

                # 17. Auth's own actions are there: reads and changes, the lock on every change, its own mark.
                asks["apps"] = [{"app": "auth", "name": "Auth", "choices": [{"tool": "app_register", "reads": False, "setting": "block"}]}]
                asks["tools"]["auth"] = {"connected": True, "error": None, "tools": AUTH}
                page.goto(origin + "/approvals/settings")
                auth = app("Auth")
                expect(auth.locator("img")).to_have_count(0)
                expect(auth.locator('svg[viewBox="0 0 150.49 192.47"]').first).to_be_visible()
                checked(auth, "List the applications registered in Noovoleum Auth.", "Always allow")
                checked(auth, "Register an application.", "Blocked")
                expect(radio(auth, "Register an application.", "Always allow")).to_be_disabled()
                radio(auth, "Register an application.", "Always ask").click()
                auth.get_by_role("button", name="Save", exact=True).click()
                expect(auth.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == {"changes": [{"tool": "app_register", "reads": False, "from": "block", "to": "ask"}]}, saves[-1]
                auth.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(auth.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(auth, "Register an application.", "Always ask")
                shot("auth")

                # 18. No apps at all.
                asks["apps"] = []
                page.goto(origin + "/approvals/settings")
                expect(page.get_by_text("No apps yet")).to_be_visible()
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
print("approval settings page: reads and changes, three choices, stored blocks lifted, always-ask locked, shown, mixed, moved action, 409, failed read, no agent, leave guard, keyboard, auth")
