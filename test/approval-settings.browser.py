"""Approval Settings page against the built SPA with synthetic HTTP fixtures (contract/designs/mcp-gateway.md, P11 to P16).

Each app has Reads and Changes, each with its number. Each action has a radio group of three (Always allow, Always ask, Blocked);
each group has three buttons, the one every action in the group shows is pressed, and "Mixed" when they differ. What every control
shows, "Not saved" at an action, the group's summary and the group's rule label come from `decide(applyChanges(rows, draft))`, the
same two functions the server uses. The draft is the list of changes itself: `from` is worked out when Save is pressed, `shown`
is fixed when a group is set to allow. The fixture does not compute with a copy of those rules: every save answers with the rows
written out here, and refuses what the server refuses (two choices for one group; a `from` that is not the stored row).
A stricter save goes out with no proof, a looser one asks; a confirmation counts for exactly the body it was opened for, closes
when the body changes and switches to the strong form when the server says so. A refused save reads again, keeps the draft and
names the action that changed. Leaving the page, or changing `?app=`, with unsaved changes asks, and the confirmation is not shown
while that question is open. Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
import json
import os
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

# Warden's actions, in its own order: fourteen reads, then two changes that ask and one that always asks.
READS = [{"tool": "list_tickets", "title": "List tickets", "kind": "reads"}, {"tool": "get_ticket", "title": "Get ticket", "kind": "reads"}] + [
    {"tool": f"read_{n:02}", "title": f"Read record {n}", "kind": "reads"} for n in range(1, 13)]
WARDEN = READS + [{"tool": "close_ticket", "title": "Close ticket", "kind": "asks"}, {"tool": "rename_ticket", "title": "Rename ticket", "kind": "asks"},
                  {"tool": "delete_ticket", "title": "Delete ticket", "kind": "always"}]
AUTH = [{"tool": "apps_list", "title": "List the applications registered in Noovoleum Auth.", "kind": "reads"},
        {"tool": "app_register", "title": "Register an application.", "kind": "always"}]


def R(tool, reads, setting):
    return {"tool": tool, "reads": reads, "setting": setting}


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
                errors, saves, asked = [], [], []
                asks: dict = {"apps": [{"app": "warden", "name": "Warden", "choices": []}],
                              "tools": {"warden": {"connected": True, "error": None, "tools": WARDEN}}, "plan": [], "down": False}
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
                    """The server's side, without its rules for what a save writes: every answer is scripted in the test."""
                    slug = urlsplit(r.request.url).path.split("/")[-1]
                    row = next((x for x in asks["apps"] if x["app"] == slug), None)
                    if r.request.method == "POST":
                        return r.fulfill(json=tools_of(slug))
                    if row is None:
                        return r.fulfill(status=404, json={"code": "not_found"})
                    body = r.request.post_data_json
                    saves.append(body)
                    step = asks["plan"].pop(0) if asks["plan"] else {}
                    # What the server refuses whatever the page sent: two choices for one group, and a `from` that is not the stored row.
                    for i, c in enumerate(body["changes"]):
                        if any(x["reads"] == c["reads"] and (not x["tool"] or not c["tool"]) for x in body["changes"][:i]):
                            return r.fulfill(status=400, json={"code": "invalid_request"})
                        if next((x["setting"] for x in row["choices"] if x["reads"] == c["reads"] and x["tool"] == c["tool"]), None) != c["from"]:
                            return r.fulfill(status=409, json={"code": "setting_changed"})
                    if "body" in step and body != step["body"]:
                        print("BODY MISMATCH", json.dumps(body), "!=", json.dumps(step["body"]), flush=True)
                        return r.fulfill(status=400, json={"code": "invalid_request"})
                    if "then" in step:
                        row["choices"] = [dict(x) for x in step["then"]]  # another person's save lands while this one is answered
                    if step.get("status", 200) != 200:
                        return r.fulfill(status=step["status"], json={"code": step["code"]})
                    row["choices"] = [dict(x) for x in step["choices"]]
                    r.fulfill(json={"ok": True, "choices": row["choices"]})

                page.route("**/v1/mcp/asks", lambda r: r.fulfill(status=503, json={"code": "unavailable"}) if asks["down"] else r.fulfill(json=asks["apps"]))
                page.route("**/v1/mcp/asks/*", choose)

                def state(choices, tools=None, plan=None, down=False, apps=None, slug="warden"):
                    """Saved rows and the scripted answers for one app; a fresh fixture for one step."""
                    asks["apps"] = apps or [{"app": slug, "name": "Auth" if slug == "auth" else "Warden", "choices": [dict(x) for x in choices]}]
                    asks["tools"][slug] = tools or {"connected": True, "error": None, "tools": AUTH if slug == "auth" else WARDEN}
                    asks["plan"], asks["down"] = list(plan or []), down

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

                def group(scope, name, word):
                    return scope.get_by_role("group", name=name, exact=True).get_by_role("button", name=word, exact=True)

                def pressed(scope, name, word):
                    expect(group(scope, name, word)).to_have_attribute("aria-pressed", "true")

                def save_btn(scope=None):
                    return (scope or page).get_by_role("button", name="Save", exact=True)

                # 1. The page: reads and changes apart with their numbers, three choices for every action, the lock on what always
                #    asks, the group controls pressed where every action agrees, and nothing to save.
                state([])
                page.goto(origin + "/approvals")
                page.get_by_role("navigation", name="Approvals pages").get_by_role("link", name="Approval Settings").click()
                expect(page).to_have_url(origin + "/approvals/settings")
                expect(page.get_by_role("heading", name="Approvals", exact=True)).to_be_visible()
                expect(page.get_by_role("navigation", name="Approvals pages").locator("[aria-current=page]")).to_have_text("Approval Settings")
                warden = app()
                expect(warden.get_by_role("heading", name="Warden")).to_be_visible()
                expect(warden.locator("img").first).to_have_attribute("src", "/v1/engine/apps/warden/icon")
                expect(warden.get_by_role("region", name="Reads").locator("h3 + span")).to_have_text(str(len(READS)))
                expect(warden.get_by_role("region", name="Changes").locator("h3 + span")).to_have_text("3")
                expect(warden.get_by_text("Always ask: you approve each time")).to_be_visible()
                expect(warden.get_by_text("Ask and block for a whole group also hold for actions the app adds later.")).to_have_count(1)
                checked(warden, "List tickets", "Always allow")
                checked(warden, "Close ticket", "Always ask")
                checked(warden, "Rename ticket", "Always ask")
                checked(warden, "Delete ticket", "Always ask")
                expect(radio(warden, "Delete ticket", "Always allow")).to_be_disabled()
                expect(warden.get_by_text("Always asks", exact=True)).to_have_count(1)
                pressed(warden, "All reads", "Always allow")
                pressed(warden, "All changes", "Always ask")
                expect(save_btn()).to_have_count(0)
                shot("list")

                # 2. Stricter saves go out at once, with no proof, in the order they were pressed: the three values the server takes.
                radio(warden, "Close ticket", "Blocked").click()
                radio(warden, "List tickets", "Always ask").click()
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_be_visible()
                shot("unsaved")
                two = [{"tool": "close_ticket", "reads": False, "from": None, "to": "block"}, {"tool": "list_tickets", "reads": True, "from": None, "to": "ask"}]
                asks["plan"] = [{"body": {"changes": two}, "choices": [R("close_ticket", False, "block"), R("list_tickets", True, "ask")]}]
                asked.clear()
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Blocked")
                checked(warden, "List tickets", "Always ask")
                assert asked == [] and saves[-1] == {"changes": two}, (asked, saves[-1])

                # 3. A reversed choice is no change at all.
                radio(warden, "Rename ticket", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                radio(warden, "Rename ticket", "Always ask").click()
                expect(save_btn(warden)).to_have_count(0)

                # 4. A group set to allow names the actions it covers, without the one that always asks. `shown` is fixed when it is
                #    pressed; every action it changes is marked; the group still reads Mixed while the always-ask action asks.
                state([])
                page.reload()
                warden = app()
                group(warden, "All changes", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_have_count(2)
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()
                expect(group(warden, "All changes", "Always allow")).to_have_attribute("aria-pressed", "false")
                checked(warden, "Delete ticket", "Always ask")
                expect(radio(warden, "Rename ticket", "Blocked")).to_be_disabled()  # the group choice holds the singles of its group
                shot("group")
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "allow", "shown": ["close_ticket", "rename_ticket"]}]},
                                 "choices": [R("close_ticket", False, "allow"), R("rename_ticket", False, "allow")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")
                checked(warden, "Delete ticket", "Always ask")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()

                # 5. A group to block: its rule is stored and the group says so; a stored rule shows before anything is changed.
                state([R("", True, "ask"), R("list_tickets", True, "allow")])
                page.reload()
                warden = app()
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Always ask")).to_be_visible()
                expect(warden.get_by_role("region", name="Reads").get_by_text("Mixed")).to_be_visible()
                checked(warden, "List tickets", "Always allow")
                group(warden, "All reads", "Blocked").click()
                pressed(warden, "All reads", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Blocked")).to_be_visible()
                checked(warden, "List tickets", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Not saved")).to_have_count(len(READS))
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": True, "from": "ask", "to": "block"}]}, "choices": [R("", True, "block")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Get ticket", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Blocked")).to_be_visible()

                # 6. A stored block of one action: shown as Blocked, lifted only with a confirmation, and the body carries the proof.
                state([R("close_ticket", False, "block")])
                page.reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                shot("block")
                radio(warden, "Close ticket", "Always ask").click()
                lifted = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}]}
                asks["plan"] = [{"status": 403, "code": "step_up_required"},
                                {"body": {**lifted, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}, "choices": [R("close_ticket", False, "ask")]}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == lifted, saves[-1]  # no proof yet
                expect(warden.get_by_role("button", name="Use an emailed code")).to_have_count(0)
                expect(save_btn(warden)).to_have_count(0)
                shot("confirm")
                asked.clear()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")
                assert asked == [None], asked  # the challenge carries nothing: it is bound to no list
                assert saves[-1] == {**lifted, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}, saves[-1]

                # 7. A PIN the server will not take for this switches the confirmation to the strong form; the passkey goes through.
                state([R("close_ticket", False, "block")])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                asks["plan"] = [{"status": 403, "code": "step_up_required"}, {"status": 403, "code": "step_up_strong_required"},
                                {"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "allow"}], "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}},
                                 "choices": [R("close_ticket", False, "allow")]}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Use your PIN", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Use your PIN", exact=True).click()
                warden.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(warden.get_by_role("alert")).to_have_text("This needs a passkey or an authenticator.")
                expect(warden.get_by_role("button", name="Use your PIN", exact=True)).to_have_count(0)
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")

                # 8. A confirmation counts for exactly the body it was opened for: a read that changes the body closes it.
                state([R("close_ticket", False, "block")])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"status": 403, "code": "step_up_required", "then": [R("close_ticket", False, "allow")]}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(save_btn(warden)).to_be_visible()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "allow", "to": "ask"}]}, "choices": [R("close_ticket", False, "ask")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")

                # 9. A 409 reads again, keeps the draft, names the action that changed, and closes the confirmation with the old body.
                state([R("close_ticket", False, "block")])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"status": 403, "code": "step_up_required"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                asks["apps"][0]["choices"] = [R("close_ticket", False, "allow")]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("alert")).to_have_text("“Close ticket” was changed somewhere else. Check it and save again.")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                shot("changed")
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "allow", "to": "ask"}]}, "choices": [R("close_ticket", False, "ask")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)

                # 10. Saved, but the read after it fails: the page shows the rows the save answered, and says it could not check.
                state([R("close_ticket", False, "block")])
                page.reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["down"] = True
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}]}, "choices": [R("close_ticket", False, "ask")]}]
                save_btn(warden).click()
                expect(page.get_by_text("Could not check for newer settings.")).to_be_visible()
                checked(warden, "Close ticket", "Always ask")
                expect(save_btn(warden)).to_have_count(0)
                shot("not-checked")
                asks["down"] = False
                page.get_by_role("button", name="Try again").click()
                expect(page.get_by_text("Could not check for newer settings.")).to_have_count(0)

                # 11. A single in one group and a group in the other go out together, in the order they were pressed; a group choice
                #     replaces the drafts of the single actions in its own group.
                state([])
                page.reload()
                warden = app()
                radio(warden, "Rename ticket", "Always allow").click()
                group(warden, "All reads", "Always ask").click()
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                expect(radio(warden, "List tickets", "Blocked")).to_be_disabled()
                both = {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "allow"}, {"tool": "", "reads": True, "from": None, "to": "ask"}]}
                asks["plan"] = [{"body": both, "choices": [R("", True, "ask"), R("rename_ticket", False, "allow")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "List tickets", "Always ask")
                checked(warden, "Rename ticket", "Always allow")
                radio(warden, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                group(warden, "All changes", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()  # the single choice was replaced, not added
                checked(warden, "Close ticket", "Always ask")
                expect(radio(warden, "Close ticket", "Blocked")).to_be_disabled()
                warden.get_by_role("button", name="Discard", exact=True).click()
                expect(save_btn(warden)).to_have_count(0)

                # 12. The bar stays in view on a long list, also on a phone.
                radio(warden, "Read record 12", "Blocked").click()
                expect(save_btn(warden)).to_be_in_viewport()
                expect(warden.get_by_role("button", name="Discard", exact=True)).to_be_in_viewport()
                shot("unsaved-long")
                warden.get_by_role("button", name="Discard", exact=True).click()

                # 13. A search narrows both groups, and the group buttons are off while it is typed.
                search = warden.get_by_label("Find an action")
                search.fill("Rename")
                expect(warden.get_by_role("region", name="Reads")).to_have_count(0)
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(1)
                expect(group(warden, "All changes", "Always ask")).to_be_disabled()
                expect(warden.get_by_title("Clear the search to change all of them")).to_be_visible()
                search.fill("nothing like this")
                expect(warden.get_by_text("No action with that name.")).to_be_visible()
                search.fill("")
                expect(warden.get_by_role("region", name="Reads").get_by_role("listitem")).to_have_count(len(READS))

                # 14. Changing ?app= with unsaved changes asks; the confirmation is not on screen with that question; the app list
                #     says nothing about drafts.
                state([], apps=[{"app": "warden", "name": "Warden", "choices": [R("close_ticket", False, "block")]},
                                {"app": "field", "name": "Field \u202ework", "choices": []}])
                page.goto(origin + "/approvals/settings?app=warden")
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                expect(page.get_by_role("navigation", name="Apps").get_by_text("Not saved")).to_have_count(0)
                asks["plan"] = [{"status": 403, "code": "step_up_required"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                # On a phone the app list is a step behind the article, so the article's own way back to the list is the link that changes ?app=.
                away = warden.get_by_role("link", name="Apps", exact=True) if phone else page.get_by_role("navigation", name="Apps").get_by_role("link", name="Field ⟨U+202E⟩work")
                away.click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                page.get_by_role("button", name="Stay", exact=True).click()
                expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                away.click()
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                if phone:
                    expect(page).to_have_url(origin + "/approvals/settings")
                    expect(page.get_by_role("navigation", name="Apps")).to_be_visible()
                else:
                    expect(page).to_have_url(origin + "/approvals/settings?app=field")
                    expect(app("Field ⟨U+202E⟩work")).to_be_visible()

                # 15. A stored block in the other group is shown where the action is now; an action that always asks can be blocked.
                state([R("close_ticket", True, "block")])
                page.reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "ask"}]}, "choices": [R("close_ticket", False, "ask")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Always ask")
                radio(warden, "Delete ticket", "Blocked").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "delete_ticket", "reads": False, "from": None, "to": "block"}]},
                                 "choices": [R("close_ticket", False, "ask"), R("delete_ticket", False, "block")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Delete ticket", "Blocked")

                # 16. A stored block in Reads on an action that moved to Changes: a group allow drops that block, and Blocked on the
                #     action still keeps it (a choice is judged by what the action would do with the other drafts applied).
                state([R("close_ticket", True, "block")])
                page.reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                group(warden, "All reads", "Always allow").click()
                checked(warden, "Close ticket", "Always ask")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_have_count(1)
                radio(warden, "Close ticket", "Blocked").click()
                checked(warden, "Close ticket", "Blocked")
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                shown_reads = ["list_tickets", "get_ticket"] + [f"read_{n:02}" for n in range(1, 13)]
                asks["plan"] = [{"body": {"changes": [
                    {"tool": "", "reads": True, "from": None, "to": "allow", "shown": shown_reads},
                    {"tool": "close_ticket", "reads": False, "from": None, "to": "block"}]},
                    "choices": [*[R(t, True, "allow") for t in shown_reads], R("close_ticket", False, "block")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Blocked")
                checked(warden, "List tickets", "Always allow")

                # 17. A saved choice for an action the app did not name stays under its own name; two actions with one title show
                #     their tool, in the control's name and in the message.
                state([R("old_action", False, "block")], tools={"connected": True, "error": None, "tools": [
                    {"tool": "close_ticket", "title": "Close", "kind": "runs"}, {"tool": "close_task", "title": "Close", "kind": "runs"}]})
                page.reload()
                warden = app()
                expect(warden.get_by_text("old_action", exact=True)).to_be_visible()
                expect(radio(warden, "old_action", "Always allow")).to_be_disabled()
                checked(warden, "old_action", "Blocked")
                checked(warden, "Close (close_ticket)", "Always allow")
                expect(warden.get_by_text("close_ticket", exact=True)).to_be_visible()
                radio(warden, "Close (close_ticket)", "Blocked").click()
                asks["apps"][0]["choices"] = [R("old_action", False, "block"), R("close_ticket", False, "ask")]
                save_btn(warden).click()
                expect(warden.get_by_role("alert")).to_have_text("“Close (close_ticket)” was changed somewhere else. Check it and save again.")
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "block"}]},
                                 "choices": [R("old_action", False, "block"), R("close_ticket", False, "block")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)

                # 18. No agent, and an app that does not answer: the saved choices stay, allow is off, ask and block can be saved.
                #     The list's own Try again is off while a draft waits.
                state([R("close_ticket", False, "ask")], tools={"connected": False, "error": None, "tools": []})
                page.reload()
                warden = app()
                expect(warden.get_by_text("Connect an agent to Warden to see its actions. A saved choice can still be made stricter.")).to_be_visible()
                checked(warden, "close_ticket", "Always ask")
                expect(radio(warden, "close_ticket", "Always allow")).to_be_disabled()
                shot("no-agent")
                radio(warden, "close_ticket", "Blocked").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "block"}]}, "choices": [R("close_ticket", False, "block")]}]
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "close_ticket", "Blocked")
                state([R("close_ticket", False, "block")], tools={"connected": True, "error": "app_timeout", "tools": []})
                page.reload()
                warden = app()
                expect(warden.get_by_text("Warden didn’t answer, so some actions may be missing.")).to_be_visible()
                again = warden.get_by_role("button", name="Try again")
                expect(again).to_be_enabled()
                radio(warden, "close_ticket", "Always ask").click()
                expect(again).to_be_disabled()
                expect(warden.get_by_title("Save or discard first")).to_be_visible()
                shot("no-answer")
                warden.get_by_role("button", name="Discard", exact=True).click()
                expect(again).to_be_enabled()

                # 19. Auth's own actions are there, and an app with no choices yet still opens.
                state([], apps=[{"app": "auth", "name": "Auth", "choices": []}], slug="auth")
                page.goto(origin + "/approvals/settings")
                auth = app("Auth")
                checked(auth, "List the applications registered in Noovoleum Auth.", "Always allow")
                checked(auth, "Register an application.", "Always ask")
                expect(radio(auth, "Register an application.", "Always allow")).to_be_disabled()
                shot("auth")
                state([], apps=[])
                page.goto(origin + "/approvals/settings")
                expect(page.get_by_text("No apps yet")).to_be_visible()

                # 20. Ctrl+K reaches the page from anywhere in Approvals.
                state([])
                page.goto(origin + "/approvals")
                expect(page.get_by_role("heading", name="Approvals", exact=True)).to_be_visible()
                page.keyboard.press("Control+k")
                page.get_by_role("option", name="Approval Settings", exact=True).click()
                expect(page).to_have_url(origin + "/approvals/settings")
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
print("approval settings page: reads and changes, three choices, group rules, shown, mixed, stored blocks, moved actions, proof and PIN, 409, failed reads, leave guard, no agent, Auth, Ctrl+K")
