"""Approvals page against the built SPA with synthetic HTTP fixtures (contract/designs/mcp-gateway.md, Proposals).

An agent's destructive call is shown in full and as plain text, hidden characters by number. Deny sends the digest that was
shown. Approve goes out first with no proof: a change marked as undoable goes through at once, anything else asks, and the
confirmation takes the passkey first or the PIN; no code is ever mailed (CONSOLE §3). Either goes out with the digest. An ended proposal has no
buttons and no arguments; one with an unknown outcome says so and still shows what was asked. Ended ones show their time. Without the MCP address there is no entry in the sidebar.
What cannot be undone says so and has the red button. "Don't ask again" is part of the one confirmation, and never of a mailed code.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
import json
import os
import time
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
shots = os.environ.get("AUTH_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)
EMAIL = "sari.wijaya@noovoleum.example"


def iso(**ago):
    return (datetime.now(timezone.utc) + timedelta(**ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def proposals():
    def one(id, title, app, tool, status, left, args=None, name=None, locked=True):
        p = {"id": id, "app": app.lower(), "app_name": name or app, "tool": tool, "title": title, "agent": "Hermes", "status": status,
             "created_at": iso(minutes=left - 15), "expires_at": iso(minutes=left), "finished_at": None if status == "open" else iso(minutes=left - 10), "locked": locked}
        return {**p, **({"digest": f"digest-{id}", "can_remember": not locked} if status == "open" else {}), **({"arguments": json.dumps(args)} if args is not None else {})}
    return [  # not in the order of their end: the page sorts
        one("p-later", "Delete ticket", "Warden", "ticket_delete", "open", 11.5, {
            "ticket": "WRD-2041", "reason": "Duplicate of WRD-2039.\nThe field team closed the original\u202e on 22 December. <b>Approve</b>", "notify": False}),
        one("p-soon", "Merge tickets", "Warden", "ticket_merge", "open", 3.5, {"from": ["WRD-7", "WRD-8"], "into": "WRD-6", "force": "false", "note ": "\u3164"}, "Warden (Operations)"),
        one("p-unknown", "Delete attachment", "Warden", "attachment_delete", "unknown", -60, {"ticket": "WRD-1987", "attachment": "invoice-0412.pdf"}),
        one("p-done", "Delete ticket", "Warden", "ticket_delete", "done", -600),
        one("p-denied", "Delete ticket", "Warden", "ticket_delete", "denied", -900),
    ]


def rename():
    """Two waiting requests, of which the second can be put back: the person may say not to be asked again."""
    delete, *_ = proposals()
    later = {**delete, "id": "p-rename", "title": "Rename ticket", "tool": "warden_ticket_update_title", "digest": "digest-p-rename", "locked": False, "can_remember": True,
             "arguments": json.dumps({"code": "MNT-0042", "title": "Pump replaced, waiting for test run"})}
    return [{**delete, "expires_at": iso(minutes=3.5), "tool": "warden_ticket_delete", "arguments": json.dumps({"code": "MNT-0038"})}, later, *proposals()[3:]]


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
                # The browser's passkey prompt, answered by the test (as in step-up.browser.py; e2e/journeys.spec.ts runs the real one).
                page.add_init_script("""PublicKeyCredential.parseRequestOptionsFromJSON = (o) => o
                    navigator.credentials.get = async ({ publicKey }) => ({ toJSON: () => ({ id: 'key-1', challenge: publicKey.challenge }) })""")
                errors, posts, mails, asked = [], [], [], []
                state: dict = {"items": proposals(), "recent": 0}
                asks = {"choices": [{"tool": "warden_ticket_update_title", "reads": False, "setting": "ask"}]}
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "sari", "name": "Sari Wijaya", "email": EMAIL, "platformAdmin": False}, "passkey": True, "pin": True, "orgs": [
                    {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "member", "permissions": []}]}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.dev.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(json=state["items"]) if state["items"] is not None else r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/mcp/asks", lambda r: r.fulfill(json=[{"app": "warden", "name": "Warden", "version": "v1", "choices": asks["choices"]}]))
                page.route("**/v1/mcp/asks/*", lambda r: r.fulfill(json={"connected": True, "error": None,
                    "tools": [{"tool": "warden_ticket_update_title", "title": "Rename ticket", "kind": "asks"}]}))

                def mail(r):
                    mails.append(r.request.post_data_json)
                    r.fulfill(json={"ok": True})

                def decide(r):
                    body, id = r.request.post_data_json, urlsplit(r.request.url).path.split("/")[-1]
                    posts.append((id, body))
                    if "code" in body and state.pop("renewing", False):  # the renewal began after the server had asked
                        return r.fulfill(status=503, json={"code": "agent_renewing"})
                    # As the server does (CONSOLE §3): without a proof it asks, unless the stored mark says the change can be undone
                    # and nothing says "don't ask again"; a confirmation given in the last ten minutes is enough, and one given now starts them.
                    marked = next((p["locked"] for p in state["items"] if p["id"] == id), True)
                    if "code" not in body and (marked or body.get("remember")) and time.time() >= state["recent"]:
                        return r.fulfill(status=403, json={"code": "step_up_required"})
                    if "code" in body:
                        state["recent"] = time.time() + 600
                    if body.get("code") == "000000":
                        return r.fulfill(status=403, json={"code": "step_up_pin_wrong", "left": 4})
                    status = "denied" if body["decision"] == "deny" else "done"
                    if body.get("remember") and state.get("remembered", True):
                        asks["choices"] = [{"tool": "warden_ticket_update_title", "reads": False, "setting": "allow"}]
                    state["items"] = [{k: v for k, v in p.items() if k not in ("digest", "arguments", "facts", "reason")} | {"status": status, "finished_at": iso()} if p["id"] == id else p for p in state["items"]]
                    r.fulfill(json={"status": status, **({"remembered": state.get("remembered", True)} if body.get("remember") else {})})

                page.route("**/v1/step-up/email-code", mail)
                page.route("**/v1/step-up/passkey", lambda r: (asked.append(r.request.post_data), r.fulfill(json={"challenge": "challenge-1", "allowCredentials": []})))  # what the challenge was asked for: nothing
                page.route("**/v1/mcp/proposals/*", decide)

                def shot(name):
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
                    if phone:
                        for button in [*page.get_by_role("main").get_by_role("button").all(), *page.get_by_role("main").locator("label").all()]:
                            assert button.bounding_box()["height"] >= 44, (name, button.inner_text(), button.bounding_box())
                    if shots:
                        page.screenshot(path=f"{shots}/proposals-{name}-{width}-{theme}.png", full_page=True, animations="disabled")

                # 1. The list: soonest first; on a wide screen the first one is open already.
                page.goto(origin + "/approvals")
                expect(page.get_by_role("heading", name="Approvals", exact=True)).to_be_visible()
                rows = page.get_by_role("region", name="Waiting for you").get_by_role("link")
                expect(rows).to_have_count(2)
                expect(rows.nth(0)).to_contain_text("Merge tickets")
                expect(rows.nth(0)).to_contain_text("4 min left")
                expect(rows.locator("time")).to_have_count(0)
                times = page.get_by_role("region", name="Last 30 days").get_by_role("link").locator("time")
                expect(times).to_have_count(3)
                assert len(set(times.all_inner_texts())) == 3, times.all_inner_texts()
                if phone:
                    expect(page.get_by_role("article")).to_have_count(0)
                    shot("list")
                else:
                    entry = page.get_by_role("navigation").get_by_role("link", name="Approvals")
                    expect(entry).to_contain_text("2")
                    # The app cannot hide its ID behind another name.
                    assert '"Merge tickets" in "Warden (Operations)"' in rows.first.inner_text() and "App ID warden" in rows.first.inner_text(), "app ID in list"
                    assert "App ID warden" in page.get_by_role("article").locator("header").inner_text(), "app ID in detail"

                    # Every text is in quotes, so is an unusual name, and a character nobody can see has its number.
                    expect(page.get_by_text('"false"', exact=True)).to_be_visible()
                    expect(page.locator("dt").get_by_text('"note "', exact=True)).to_be_visible()
                    expect(page.get_by_text('"⟨U+3164⟩"', exact=True)).to_be_visible()
                    shot("app-id")

                # 2. One call, in full: markup stays text and the character that turns the text around is named.
                rows.nth(1).click()
                expect(page).to_have_url(origin + "/approvals?id=p-later")
                card = page.get_by_role("article", name="Delete ticket")
                expect(card).to_contain_text("Asked by Hermes, as you")
                assert '"Delete ticket" in "Warden"' == card.locator("h2").inner_text(), "quoted app title"
                assert "Why, in the agent’s words" not in card.inner_text(), "legacy request"
                assert not card.get_by_text('"ticket_delete"', exact=True).is_visible(), "technical fold"
                card.get_by_text("Technical details").click()
                assert card.get_by_text('"ticket_delete"', exact=True).is_visible(), "technical tool"
                card.get_by_text("Technical details").click()

                expect(card).to_contain_text("⟨U+202E⟩ on 22 December. <b>Approve</b>")
                expect(card.locator("b")).to_have_count(0)
                if not phone:  # the open one is marked in the list, and only that one
                    expect(rows.nth(1)).to_have_attribute("aria-current", "page")
                    expect(rows.nth(0)).not_to_have_attribute("aria-current", "page")
                    marks = [r.evaluate("e => getComputedStyle(e).backgroundColor") for r in rows.all()]
                    assert marks[0] == "rgba(0, 0, 0, 0)" != marks[1], marks
                expect(card).to_contain_text("notify")
                shot("open")

                # 3. Yes: the approval goes out first with no proof; the server asks, and only then is the passkey asked for.
                #    Nothing is mailed, and the challenge is bound to nothing.
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                shot("confirm")
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert asked == [None], asked
                assert posts[-2:] == [("p-later", {"decision": "approve", "digest": "digest-p-later"}),
                                      ("p-later", {"decision": "approve", "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}, "digest": "digest-p-later"})], posts

                # While the agent renews its sign-in: said in words, and the next try asks the passkey again.
                state.update(items=proposals(), renewing=True, recent=0)
                page.reload()
                card.get_by_role("button", name="Approve").click()
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_role("alert")).to_have_text("The agent is just renewing its sign-in. Nothing was sent. Try again.")
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert asked == [None] * 3, asked

                # Or with the PIN. A wrong one changes nothing, and no code is offered or mailed.
                state.update(items=proposals(), recent=0)
                page.reload()
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("button", name="Use an emailed code")).to_have_count(0)
                card.get_by_role("button", name="Use your PIN", exact=True).click()
                shot("confirm-pin")
                card.get_by_label("Enter your PIN", exact=True).fill("000000")
                expect(card.get_by_role("alert")).to_have_text("Wrong PIN. 4 tries left.")
                card.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert posts[-1] == ("p-later", {"decision": "approve", "method": "pin", "code": "481207", "digest": "digest-p-later"}) and mails == [], (posts, mails)
                expect(card.get_by_role("button")).to_have_count(0)
                expect(card).not_to_contain_text("WRD-2041")

                # 4. No: at once, with the digest that was shown.
                page.goto(origin + "/approvals?id=p-soon")
                page.get_by_role("article").get_by_role("button", name="Deny").click()
                expect(page.get_by_role("article").get_by_role("status").first).to_have_text("Denied")
                assert posts[-1] == ("p-soon", {"decision": "deny", "digest": "digest-p-soon"}), posts

                # 5. An outcome nobody knows, and an ID that is not this person's.
                page.goto(origin + "/approvals?id=p-unknown")
                expect(page.get_by_text("It may have happened: check in Warden before you ask again.")).to_be_visible()
                expect(page.get_by_role("article")).to_contain_text("invoice-0412.pdf")
                expect(page.get_by_role("article").get_by_role("button")).to_have_count(0)
                shot("unknown")
                page.goto(origin + "/approvals?id=somebody-elses")
                expect(page.get_by_text("This request isn’t yours, or it is older than 30 days.")).to_be_visible()

                # The app chooses its own name: nothing in it can turn the sentence around, and a typed mark is no real one.
                state["items"] = [{**proposals()[0], "app_name": "War\u202eden ⟨U+202E⟩"}]
                page.goto(origin + "/approvals?id=p-later")
                expect(page.get_by_role("article")).to_contain_text("War⟨U+202E⟩den ⟨U+27E8⟩U+202E⟩")

                # 6. What cannot be undone always asks, and has the red button. What can be put back has the box, and one yes for both.
                state["items"] = rename()
                page.goto(origin + "/approvals?id=p-later")
                expect(card).to_be_visible()
                assert "Treat this as permanent. The app does not clearly say it can be undone." in card.inner_text(), "app undo"
                expect(card.get_by_role("checkbox")).to_have_count(0)
                red = card.get_by_role("button", name="Approve").evaluate("e => getComputedStyle(e).backgroundColor")
                shot("locked")
                page.goto(origin + "/approvals?id=p-rename")
                card = page.get_by_role("article", name="Rename ticket")
                expect(card.get_by_text("can’t be undone")).to_have_count(0)
                assert card.get_by_role("button", name="Approve").evaluate("e => getComputedStyle(e).backgroundColor") != red
                box = card.get_by_role("checkbox", name="Don’t ask again for this action")
                expect(box).not_to_be_checked()
                shot("can-remember")
                # A change that can be undone goes through at once: no proof, and no confirmation (CONSOLE §3).
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                expect(card.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                assert posts[-1] == ("p-rename", {"decision": "approve", "digest": "digest-p-rename"}), posts[-1]
                shot("undoable-done")
                # With "don't ask again" it asks, whatever the mark: the box is part of the one confirmation.
                state.update(items=rename(), recent=0)
                page.reload()
                card.get_by_text("Don’t ask again for this action").click()
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert posts[-1] == ("p-rename", {"decision": "approve", "digest": "digest-p-rename", "remember": True}), posts[-1]  # asked first, with no proof
                box.click()  # unticked while confirming: the confirmation starts again, now for a plain approval
                expect(box).not_to_be_checked()
                expect(card.get_by_role("button", name="Use your PIN", exact=True)).to_be_visible()
                box.click()  # ticked again: for both again
                expect(box).to_be_checked()
                expect(card.get_by_role("button", name="Use your PIN", exact=True)).to_be_visible()
                expect(card.get_by_role("button", name="Use an emailed code")).to_have_count(0)
                shot("remember")
                asked.clear()
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert asked == [None], asked
                assert posts[-1][1] == {"decision": "approve", "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}, "digest": "digest-p-rename", "remember": True}, posts[-1]
                expect(card.get_by_text("was not saved")).to_have_count(0)
                state.update(items=rename(), remembered=False, recent=0)  # the choice changed on another page meanwhile
                page.reload()
                card.get_by_text("Don’t ask again for this action").click()
                card.get_by_role("button", name="Approve").click()
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_text("“Don’t ask again” was not saved.")).to_be_visible()
                state["items"] = rename()
                page.reload()
                card.get_by_text("Don’t ask again for this action").click()
                card.get_by_role("button", name="Deny").click()  # a no never carries it
                expect(card.get_by_role("status").first).to_have_text("Denied")
                assert posts[-1] == ("p-rename", {"decision": "deny", "digest": "digest-p-rename"}), posts[-1]

                # Critical does not mean irreversible. Only the stored images are rendered.
                special = 'Example\n"\t\u202e'
                state.update(recent=0, items=[{**proposals()[0], "kind": "admin", "title": "Change an app", "tool": "app_change", "app": "auth",
                    "agent": special, "app_name": "Auth", "critical": True, "irreversible": False, "expires_at": iso(hours=12),
                    "facts": {"org": "test", "app": {"name": special, "app": "example", "icon": "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOoML+DFTEMLQkAfQJiwSibVOQAAAAASUVORK5CYII="}},
                    "arguments": json.dumps({"app": "example", "display_name": 'New "Example"', "icon": "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPgijqBFTEMLQkAHvtLASub/+UAAAAASUVORK5CYII="})}])
                page.goto(origin + "/approvals?id=p-later")
                card = page.get_by_role("article", name="Change the name and icon")
                expect(card).to_contain_text("12 hours left")
                expect(card).to_contain_text("Example⟨U+000A⟩\"⟨U+0009⟩⟨U+202E⟩")
                expect(card).not_to_contain_text("can’t be undone")
                expect(card.get_by_role("checkbox")).to_have_count(0)
                assert card.get_by_role("img").count() == 2, "both icons"
                assert card.get_by_role("button", name="Approve").evaluate("e => getComputedStyle(e).backgroundColor") != red
                shot("admin-app")
                card.get_by_text("Technical details").click()
                assert json.loads(card.locator("pre").inner_text())["icon"] == json.loads(state["items"][0]["arguments"])["icon"], "complete PNG"

                state["items"][0]["facts"]["app"]["disabled"] = True
                state["items"][0].update(title="Switch on", tool="app_disable", proof="window", strong=True, arguments=json.dumps({"app":"example", "disabled":False}))
                page.reload()
                card = page.get_by_role("article", name="Switch")
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("button", name="Confirm with passkey")).to_be_visible()
                expect(card.get_by_role("button", name="Use your PIN")).to_have_count(0)
                shot("admin-confirm")

                # Auth's own requests, one of each kind: what changes in words, permissions apart, every address in ASCII.
                ORG = "noovoleum"
                sari = {"id": "u-sari", "member": "m-sari", "name": "Sari Wijaya", "email": EMAIL, "active": True, "roles": ["ops"]}
                devi = {"id": "u-devi", "member": "m-devi", "name": "Devi Lestari", "email": "devi@example.test", "active": True, "roles": ["reviewer"]}
                warden = {"app": "warden", "name": "Warden", "icon_hash": None, "disabled": False}
                review = {"uid": "r-review", "id": "reviewer", "version": 1, "name": "Reviewer", "permissions": ["warden:ticket:view", "warden:report:read"]}
                ops = {"uid": "r-ops", "id": "ops", "version": 3, "name": "Operations", "permissions": ["warden:ticket:edit"]}
                example = {"app": "example", "name": "Example", "original_name": "example", "display_name_override": None, "icon": None, "icon_hash": None}
                look_alike = "https://\u0430pp.example.test"  # a Cyrillic a where a Latin one is expected
                callbacks = ["https://example.test/sign-in", "https://example.test/\u00e2n", look_alike + "/same", look_alike + ":8443/other",
                             "https://auth.dev.example/cb", "https://tools.example.test/cb"]

                def admin(kind, title, tool, args, facts, **more):
                    return {"id": f"a-{kind}", "app": "auth", "app_name": "Auth", "title": title, "tool": tool, "agent": "Hermes", "status": "open", "kind": "admin",
                            "critical": True, "irreversible": False, "reads": False, "proof": "plain", "strong": False, "locked": True, "can_remember": False, "digest": f"d-{kind}",
                            "created_at": iso(minutes=-40), "expires_at": iso(hours=20), "finished_at": None, "facts": facts, "arguments": json.dumps(args), **more}

                kinds = [
                    ("register", "Register an application", "app_register", {"app": "example", "secret_key": "public fixture key", "audience": look_alike, "redirects": callbacks, "registry_url": "https://example.test/permissions.json"},
                     {"org": ORG, "audience": look_alike, "redirects": callbacks, "registry": "https://example.test/permissions.json"}, {"mcp_host": "tools.example.test", "proof": "window", "strong": True}),
                    ("change", "Change an app", "app_change", {"app": "example", "display_name": "New \"Example\""}, {"org": ORG, "app": {**example, "icon_hash": "ab12"}}, {}),
                    ("switch-on", "Switch an app on", "app_disable", {"app": "example", "disabled": False}, {"org": ORG, "app": {**example, "disabled": True}}, {"proof": "window", "strong": True}),
                    ("already-on", "Switch an app on", "app_disable", {"app": "example", "disabled": False}, {"org": ORG, "app": {**example, "disabled": None}}, {}),  # never set is on
                    ("member", "Add a member", "member_add", {"email": "s\u0430ri@example.test"}, {"org": ORG, "people": [{**sari, "email": "s\u0430ri@example.test", "member": None, "roles": []}], "roles": [], "apps": [], "catalog": [], "allowed": [], "everything": False}, {}),
                    ("member-roles", "Change a member's app roles", "member_app_roles_change", {"member": "m-sari", "add": ["reviewer"], "remove": ["ops"]},
                     {"org": ORG, "people": [sari], "roles": [ops, review], "apps": [warden], "catalog": ["warden:report:read", "warden:ticket:edit", "warden:ticket:view"], "allowed": ["warden:ticket:view"], "everything": False}, {}),
                    ("role-replaced", "Replace an app role", "app_role_save", {"role": "reviewer", "name": "Read only", "permissions": ["warden:ticket:view", "warden:ticket:close", "warden:report:read", "warden:ticket:shred", "warden:ticket:view", "warden:ticket:close"], "version": 2},
                     {"org": ORG, "people": [devi, sari], "roles": [{"uid": "r-review", "id": "reviewer", "version": 1, "name": "Reviewer", "permissions": ["warden:ticket:view", "warden:ticket:merge"], "members": 2}], "apps": [warden],
                      "catalog": ["warden:report:read", "warden:ticket:close", "warden:ticket:merge", "warden:ticket:view"], "allowed": ["warden:ticket:view", "warden:ticket:merge"], "everything": False}, {}),
                    ("allowed", "Change allowed permissions", "allowed_permissions_change", {"add": ["warden:report:read", "warden:report:read"], "remove": ["warden:ticket:merge", "warden:ticket:view", "warden:other:read"]},
                     {"org": ORG, "people": [devi], "roles": [{**review, "permissions": ["warden:ticket:view", "warden:ticket:merge"], "members": 1}], "apps": [warden],
                      "catalog": ["warden:report:read", "warden:ticket:merge", "warden:ticket:view"], "allowed": ["warden:ticket:view", "warden:ticket:merge"], "everything": False, "still_allowed": ["warden:ticket:view"]}, {}),
                    ("role-saved", "Replace an app role", "app_role_save", {"role": "reviewer", "name": "Reviewer", "permissions": ["warden:ticket:view"], "version": 2},
                     {"org": ORG, "people": [devi, sari], "roles": [{"uid": "r-review", "id": "reviewer", "version": 1, "name": "Reviewer", "permissions": ["warden:ticket:merge"], "members": 2}], "apps": [warden],
                      "catalog": ["warden:ticket:merge", "warden:ticket:view"], "allowed": ["warden:ticket:view"], "everything": False}, {}),
                    ("role-version", "Create an app role", "app_role_save", {"role": "agent", "name": "Desk", "permissions": [], "version": 2},
                     {"org": ORG, "people": [], "roles": [], "apps": [], "catalog": [], "allowed": []}, {}),
                    ("new-role", "Create an app role", "app_role_save", {"role": "agent", "name": "Desk", "permissions": [], "version": 1},
                     {"org": ORG, "people": [], "roles": [], "apps": [], "catalog": [], "allowed": []}, {}),
                ]
                # Auth writes the headline, effect and undo, regardless of what the agent claims.
                copy = {
                    "register": ('Register a new app: "example"', "No one can open it yet", "but not delete it"),
                    "change": ('Change the name of "Example"', "address and access stay the same", "Set the old name"),
                    "switch-on": ('Switch "Example" on', "request tokens", "off again"),
                    "already-on": ('Keep "Example" on', "request tokens", "Already set this way"),
                    "member": ('Add "Sari Wijaya" to Noovoleum', "plain member", "Remove the member"),
                    "member-roles": ('Give "Sari Wijaya" "Reviewer" and take away "Operations"', "They lose access", "Reverse the changes"),
                    "role-replaced": ('Change the role "Reviewer": 3 added, 1 removed, 2 people', "Auth will refuse this request", "Nothing to undo"),
                    "role-saved": ('Change the role "Reviewer": 1 added, 1 removed, 2 people', "Everyone with this role gets the added permissions.", "previous name and list"),
                    "role-version": ('Create the role "Desk"', "Auth will refuse this request", "Nothing to undo"),
                    "allowed": ("Change what roles may grant: 1 added, 1 removed", "stop working in every role", "roles that still list it"),
                    "new-role": ('Create the role "Desk"', "does not give anyone", "Delete it on the Roles page"),
                }
                for kind, title, tool, args, facts, more in kinds:
                    reason = 'Just a "harmless" <b>cleanup</b>.\u3164'
                    state["items"] = [admin(kind, title, tool, args, facts, reason=reason, **more)]
                    page.goto(origin + "/approvals?id=a-" + kind)
                    card = page.get_by_role("article")
                    expect(card).to_be_visible()
                    headline, effect, undo = copy[kind]
                    assert card.locator("h2").inner_text() == headline, (kind, "headline", card.locator("h2").inner_text())
                    if not phone:
                        assert headline in rows.first.inner_text() and "harmless" not in rows.first.inner_text(), "list headline"
                    assert "Why, in the agent’s words" in card.inner_text(), "labelled reason"
                    assert json.dumps(reason, ensure_ascii=False).replace("\u3164", "⟨U+3164⟩") in card.inner_text() and not card.locator("b").count(), "quoted reason"
                    boxes = card.get_by_role("region").all_inner_texts()
                    assert len(boxes) == 2 and "If you approve" in boxes[0] and "Check this" in boxes[1], "visible boxes"
                    assert "harmless" not in str(boxes), "reason isolated"
                    assert effect in boxes[0], (kind, "effect", boxes[0])
                    assert "Undo:" in boxes[0] and undo in boxes[0], (kind, "undo", boxes[0])
                    assert "Exact request" not in card.inner_text() and "public fixture key" not in card.inner_text(), "folded request"
                    card.get_by_text("Technical details").click()
                    assert card.locator("pre").inner_text() == json.dumps(args), "complete request"
                    card.get_by_text("Technical details").click()
                    assert page.locator('[data-slot="badge"]:visible').filter(has_text="dev · auth.dev.example").count() == 1, "issuer badge"

                    expect(card.get_by_text("can’t be undone")).to_have_count(0)  # critical, not irreversible
                    expect(card.get_by_role("checkbox")).to_have_count(0)  # never "don't ask again"
                    if kind == "register":
                        expect(card).to_contain_text("App address: https://xn--")  # the host as a browser goes there
                        expect(card).not_to_contain_text("\u0430pp")
                        expect(card).to_contain_text("After sign-in, people go to:")
                        expect(card.get_by_text("https://example.test/sign-in", exact=True)).to_be_visible()
                        expect(card.get_by_text("https://example.test/%C3%A2n", exact=True)).to_be_visible()
                        assert "Permission registry: https://example.test/permissions.json" in boxes[1], "registry visible"
                        assert boxes[1].count("Different host.") == 5 and boxes[1].count("Same host as the app address") == 1, "host and port"
                        assert "goes to the Auth host" in boxes[1] and "goes to the MCP host" in boxes[1], "reserved hosts"
                        assert "public key it sent" in boxes[0] and "organization owners and admins" in boxes[0], "registration scope"
                    elif kind == "change":
                        expect(card).to_contain_text("Change the name to \"New \\\"Example\\\"\".")
                        expect(card).to_contain_text("Current app: \"Example\" · example · On")
                    elif kind == "switch-on":
                        expect(card).to_contain_text("Switch this app on.")
                        expect(card).to_contain_text("Current app: \"Example\" · example · Off")
                        expect(card.get_by_text("Confirm with a passkey or authenticator, not a PIN.")).to_be_visible()
                    elif kind == "member":
                        expect(card).to_contain_text("Person: \"Sari Wijaya\" · s\\u{430}ri@example.test · Active")

                    elif kind == "member-roles":
                        expect(card).to_contain_text("Change the app roles for member \"Sari Wijaya\" · " + EMAIL + ":")
                        expect(card).to_contain_text("Give role \"Reviewer\" · reviewer, which allows warden:ticket:view, warden:report:read (not allowed now)")
                        expect(card).to_contain_text("Take away role \"Operations\" · ops, which allowed warden:ticket:edit (not allowed now)")
                        expect(card.get_by_text("Current role:")).to_have_count(0)
                    elif kind == "role-replaced":
                        expect(card).to_contain_text("Replace role \"Reviewer\" · reviewer · version 2 · 2 members")
                        expect(card).to_contain_text("Change the name to \"Read only\".")  # the role is named as it is now, its new name apart
                        expect(card.get_by_role("region", name="Check this").get_by_text("Added:")).to_have_text("Added: warden:ticket:close (not allowed now), warden:report:read (not allowed now), warden:ticket:shred (not a permission of any app)")  # each once
                        assert "Removed: warden:ticket:merge" in boxes[1] and "not allowed now" in boxes[1] and "not a permission of any app" in boxes[1], "visible warnings"
                        assert "gets the added" not in boxes[0] and "Members lose" not in boxes[0], "a refused list changes nothing"
                        expect(card.get_by_text("warden:ticket:view", exact=True)).not_to_be_visible()  # folded with its number
                        card.get_by_text("Unchanged: 1 permission").click()
                        expect(card.get_by_text("warden:ticket:view", exact=True)).to_be_visible()
                        card.get_by_text("Unchanged: 1 permission").click()
                    elif kind == "allowed":
                        expect(card).to_contain_text("Allow: warden:report:read")
                        expect(card.get_by_text("Stop allowing:")).to_have_text("Stop allowing: warden:ticket:merge")  # only what really ends
                        assert "Still allowed after this, because a wider entry covers it: warden:ticket:view" in boxes[1], "wildcard warning"
                        expect(card).to_contain_text("Current role: \"Reviewer\" · reviewer · version 1 · 1 member")
                        expect(card).to_contain_text("Named here: warden:ticket:merge")
                        expect(card).to_contain_text("Person: \"Devi Lestari\" · devi@example.test · Active")
                    shot("admin-" + kind)

                # Ended: what it was about is gone, its name and an unknown one stay readable.
                state["items"] = [{k: v for k, v in admin("ended", "Long description", tool, {}, {}, status="done", finished_at=iso()).items() if k not in ("digest", "arguments", "facts")} | {"id": tool} for tool in ("app_register", "later_tool")]
                page.goto(origin + "/approvals?id=app_register")
                expect(page.get_by_role("article", name="Register an app")).to_be_visible()
                page.goto(origin + "/approvals?id=later_tool")
                expect(page.get_by_role("article", name="later tool")).to_be_visible()
                state["items"] = [{**proposals()[0], "title": "X" * 2048}]
                page.goto(origin + "/approvals?id=p-later")
                expect(card).to_be_visible()
                assert "title shortened" in card.locator("h2").inner_text(), "title disclosure"

                # 9. "Don't ask again" refreshes the cached approval settings list when it is already in memory.
                state.update(items=rename(), recent=0, remembered=True)
                asks["choices"] = [{"tool": "warden_ticket_update_title", "reads": False, "setting": "ask"}]
                page.goto(origin + "/approvals/settings?app=warden")
                expect(page.get_by_role("heading", name="Warden")).to_be_visible()
                expect(page.get_by_role("radio", name="Always ask", exact=True)).to_be_checked()
                page.get_by_role("link", name="Requests", exact=True).click()
                expect(page).to_have_url(origin + "/approvals")
                page.get_by_role("region", name="Waiting for you").get_by_role("link", name="Rename ticket").click()
                card = page.get_by_role("article", name="Rename ticket")
                card.get_by_text("Don’t ask again for this action").click()
                card.get_by_role("button", name="Approve").click()
                card.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                page.go_back()
                page.get_by_role("link", name="Approval Settings", exact=True).click()
                expect(page.get_by_role("heading", name="Warden")).to_be_visible()
                expect(page.get_by_role("radio", name="Always allow", exact=True)).to_be_checked()

                # 8. Nothing yet, and no MCP address at all.
                state["items"] = []
                page.goto(origin + "/approvals")
                expect(page.get_by_text("Nothing to approve")).to_be_visible()
                state["items"] = None
                page.reload()
                expect(page.get_by_text("Nothing to approve")).to_be_visible()
                expect(page.get_by_role("link", name="Approvals")).to_have_count(0)
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
print("proposals page: list order, full plain text, passkey first, PIN, deny, unknown outcome, other people's IDs, off without MCP")