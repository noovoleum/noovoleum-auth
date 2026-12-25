"""Approvals page against the built SPA with synthetic HTTP fixtures (contract/designs/mcp-gateway.md, Proposals).

An agent's destructive call is shown in full and as plain text, hidden characters by number. Deny sends the digest that was
shown. Approve asks for the passkey first, for this proposal only; a code is
mailed only when the person asks for one instead, for this proposal only too. Either goes out with the digest. An ended proposal has no
buttons and no arguments; one with an unknown outcome says so and still shows what was asked. Ended ones show their time. Without the MCP address there is no entry in the sidebar.
Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light and dark."""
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
shots = os.environ.get("AUTH_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)
EMAIL = "sari.wijaya@noovoleum.example"


def iso(**ago):
    return (datetime.now(timezone.utc) + timedelta(**ago)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def proposals():
    def one(id, title, app, tool, status, left, args=None, name=None):
        p = {"id": id, "app": app.lower(), "app_name": name or app, "tool": tool, "title": title, "agent": "Hermes", "status": status,
             "created_at": iso(minutes=left - 15), "expires_at": iso(minutes=left), "finished_at": None if status == "open" else iso(minutes=left - 10)}
        return {**p, **({"digest": f"digest-{id}"} if status == "open" else {}), **({"arguments": json.dumps(args)} if args is not None else {})}
    return [  # not in the order of their end: the page sorts
        one("p-later", "Delete ticket", "Warden", "ticket_delete", "open", 11.5, {
            "ticket": "WRD-2041", "reason": "Duplicate of WRD-2039.\nThe field team closed the original\u202e on 22 December. <b>Approve</b>", "notify": False}),
        one("p-soon", "Merge tickets", "Warden", "ticket_merge", "open", 3.5, {"from": ["WRD-7", "WRD-8"], "into": "WRD-6", "force": "false", "note ": "\u3164"}, "Warden (Operations)"),
        one("p-unknown", "Delete attachment", "Warden", "attachment_delete", "unknown", -60, {"ticket": "WRD-1987", "attachment": "invoice-0412.pdf"}),
        one("p-done", "Delete ticket", "Warden", "ticket_delete", "done", -600),
        one("p-denied", "Delete ticket", "Warden", "ticket_delete", "denied", -900),
    ]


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
                errors, posts, mails, asked, state = [], [], [], [], {"items": proposals()}
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "sari", "name": "Sari Wijaya", "email": EMAIL, "platformAdmin": False}, "passkey": True, "orgs": [
                    {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "member", "permissions": []}]}))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(json=state["items"]) if state["items"] is not None else r.fulfill(status=404, json={"code": "not_found"}))

                def mail(r):
                    mails.append(r.request.post_data_json)
                    r.fulfill(json={"ok": True})

                def decide(r):
                    body, id = r.request.post_data_json, urlsplit(r.request.url).path.split("/")[-1]
                    posts.append((id, body))
                    if state.pop("renewing", False):
                        return r.fulfill(status=503, json={"code": "agent_renewing"})
                    if body.get("code") == "000000":
                        return r.fulfill(status=403, json={"code": "step_up_failed"})
                    status = "denied" if body["decision"] == "deny" else "done"
                    state["items"] = [{k: v for k, v in p.items() if k not in ("digest", "arguments")} | {"status": status, "finished_at": iso()} if p["id"] == id else p for p in state["items"]]
                    r.fulfill(json={"status": status})

                page.route("**/v1/step-up/email-code", mail)
                page.route("**/v1/step-up/passkey", lambda r: (asked.append(r.request.post_data_json), r.fulfill(json={"challenge": "challenge-1", "allowCredentials": []})))
                page.route("**/v1/mcp/proposals/*", decide)

                def shot(name):
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
                    if phone:
                        for button in page.get_by_role("main").get_by_role("button").all():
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
                    # The app's ID stands beside the tool when its name says something else.
                    expect(page.get_by_role("article", name="Merge tickets").get_by_text("warden · ticket_merge", exact=True)).to_be_visible()
                    # Every text is in quotes, so is an unusual name, and a character nobody can see has its number.
                    expect(page.get_by_text('"false"', exact=True)).to_be_visible()
                    expect(page.locator("dt").get_by_text('"note "', exact=True)).to_be_visible()
                    expect(page.get_by_text('"⟨U+3164⟩"', exact=True)).to_be_visible()
                    shot("app-id")

                # 2. One call, in full: markup stays text and the character that turns the text around is named.
                rows.nth(1).click()
                expect(page).to_have_url(origin + "/approvals?id=p-later")
                card = page.get_by_role("article", name="Delete ticket")
                expect(card).to_contain_text("Hermes asks to do this in Warden, as you.")
                expect(card.get_by_text("ticket_delete", exact=True)).to_be_visible()  # no ID beside a name that is the ID
                expect(card).to_contain_text("⟨U+202E⟩ on 22 December. <b>Approve</b>")
                expect(card.locator("b")).to_have_count(0)
                if not phone:  # the open one is marked in the list, and only that one
                    marks = [r.evaluate("e => getComputedStyle(e).borderLeftColor") for r in rows.all()]
                    assert marks[0] == "rgba(0, 0, 0, 0)" != marks[1], marks
                expect(card).to_contain_text("notify")
                shot("open")

                # 3. Yes: with the passkey, asked for this proposal and digest only. Nothing is mailed.
                card.get_by_role("button", name="Approve").click()
                expect(card.get_by_role("button", name="Use passkey", exact=True)).to_be_visible()
                shot("confirm")
                card.get_by_role("button", name="Use passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert asked == [{"proposal": "p-later", "digest": "digest-p-later"}], asked
                assert posts[-1] == ("p-later", {"decision": "approve", "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}, "digest": "digest-p-later"}), posts

                # While the agent renews its sign-in: said in words, and the next try asks the passkey again.
                state["items"], state["renewing"] = proposals(), True
                page.reload()
                card.get_by_role("button", name="Approve").click()
                card.get_by_role("button", name="Use passkey", exact=True).click()
                expect(card.get_by_role("alert")).to_have_text("The agent is just renewing its sign-in. Nothing was sent. Try again.")
                card.get_by_role("button", name="Use passkey", exact=True).click()
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert len(asked) == 3, asked

                # Or with a code, once the person asks for one: for this proposal and digest only. A wrong one changes nothing.
                state["items"] = proposals()
                page.reload()
                card.get_by_role("button", name="Approve").click()
                card.get_by_role("button", name="Use email OTP instead").click()
                expect(card.get_by_role("button", name="Send code")).to_be_visible()
                page.wait_for_timeout(200)
                assert mails == [], mails
                card.get_by_role("button", name="Send code").click()
                expect(card.get_by_text("We emailed a 6-digit code to")).to_be_visible()
                assert mails == [{"purpose": "proposal", "proposal": "p-later", "digest": "digest-p-later"}], mails
                shot("confirm-code")
                card.get_by_label("Email code", exact=True).fill("000000")
                expect(card.get_by_role("alert")).to_have_text("That code isn’t right. Check it and try again.")
                card.get_by_label("Email code", exact=True).fill("481207")
                expect(card.get_by_role("status").first).to_have_text("Done")
                assert posts[-1] == ("p-later", {"decision": "approve", "method": "email", "code": "481207", "digest": "digest-p-later"}), posts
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
                expect(page.get_by_role("article")).to_contain_text("Hermes asks to do this in War⟨U+202E⟩den ⟨U+27E8⟩U+202E⟩, as you.")

                # 6. Nothing yet, and no MCP address at all.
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
print("proposals page: list order, full plain text, passkey first, bound code, deny, unknown outcome, other people's IDs, off without MCP")
