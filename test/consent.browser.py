"""Consent page regression (OIDC-PARITY §2.5). Run with Python Playwright and Chromium after building dist/web.

Fixture server: /consent serves the SPA; /v1/consent-context and /api/auth/oauth2/consent are stubbed per page.
Asserts the facts render, Allow and Deny post the signed query unchanged with the account binding, busy state, the expired
state and its focused <h1>, Not you? (success and failed sign-out), an account switch reloading the facts, and that the
navigation sink follows only http(s) callbacks or same-origin continuations.
"""
import json
import os
import struct
import time
import zlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path in ("/sign-in", "/consent", "/"):
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


FACTS = {
    "client": "ucollect AppAdmin", "redirectHost": "appadmin.ucollect.example",
    "user": {"name": "Sari Wijaya", "email": "sari.wijaya@noovoleum.example"}, "binding": "user-sari",
    "permissions": [
        {"scope": "profile", "title": "See your name and profile", "detail": "profile"},
        {"scope": "email", "title": "See your email address", "detail": "email"},
        {"scope": "resource", "title": "Act as you in ucollect AppAdmin", "detail": "Only what your organisation roles already allow there"},
    ],
}
def resource(name, *actions):
    return {"name": name, "actions": [{"permission": p, "label": label, "view": p.split(":")[-1] in ("read", "view")} for p, label in actions]}


MCP_FACTS = {
    "client": "Hermes", "redirectHost": "127.0.0.1:43110", "user": FACTS["user"], "binding": "user-sari", "kind": "admin", "permissions": [], "until": "2027-03-24T05:00:00.000Z",
    "grants": [{"app": "auth", "name": "Noovoleum Auth", "resources": [
        resource("Apps", ("auth:app:read", "See"), ("auth:app:manage", "Register")),
        resource("Members and app roles", ("auth:org:read", "See"), ("auth:org:manage", "Change")),
        resource("Apps and features", ("auth:org.ceiling:manage", "Change")),
    ]}],
}
MCP_ME = {"user": {"id": "user-sari", **FACTS["user"], "platformAdmin": True}, "orgs": [], "mfaEnabled": True, "authenticator": True, "passkey": True}
# An MCP client for the person's apps.
APP_FACTS = {
    **MCP_FACTS, "kind": "app",
    "grants": [
        {"app": "warden", "name": "Warden", "resources": [
            resource("Tickets", ("warden:tickets:view", "View"), ("warden:tickets:create", "Create"), ("warden:tickets:assign", "Assign")),
            resource("Boxes", ("warden:box:view", "View")),
            resource("Alerts", ("warden:alerts:view", "View"), ("warden:alerts:manage", "Manage")),
            resource("Inventory", ("warden:inventory:view", "View"), ("warden:inventory:transfer", "Transfer")),
        ]},
        {"app": "field", "name": "Field work", "icon": "/v1/engine/apps/field/icon", "resources": [resource("Routes", ("field:routes:view", "View"), ("field:routes:edit", "Edit"))]},
        {"app": "example", "name": "Example app", "resources": [resource("Reports", ("example:reports:view", "View"), ("example:reports:export", "Export"))]},
    ],
}

# The agent asked for something: part of it is held, part is not, and there is an app of which nothing is held.
ASKED_FACTS = {
    **APP_FACTS, "client": "Executor", "redirectHost": "agents.example.com",
    "grants": [
        {"app": "warden", "name": "Warden", "resources": [
            resource("Alerts", ("warden:alerts:view", "View")),
            resource("Boxes", ("warden:box:edit", "Edit"), ("warden:box:view", "View")),
            resource("Tickets", ("warden:tickets:assign", "Assign"), ("warden:tickets:create", "Create"), ("warden:tickets:view", "View")),
        ]},
        {"app": "example", "name": "Example app", "resources": [resource("Reports", ("example:reports:view", "View"))]},
    ],
    "lacking": [
        {"app": "field", "name": "Field work", "resources": [resource("Routes", ("field:routes:edit", "Edit"), ("field:routes:view", "View"))]},
        {"app": "warden", "name": "Warden", "resources": [
            resource("Alerts", ("warden:alerts:manage", "Manage")),
            resource("Inventory", ("warden:inventory:transfer", "Transfer"), ("warden:inventory:view", "View")),
            resource("Tickets", ("warden:tickets:approve", "Approve transfers"), ("warden:tickets:delete", "Delete"), ("warden:tickets:restore", "Restore archived")),
        ]},
    ],
    "asked": ["warden:tickets:view", "warden:tickets:create", "warden:box:view", "warden:alerts:manage"],
}
LACKS = "You don’t have this permission in Warden"


def png(size, colour):
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress((b"\0" + bytes(colour) * size) * size)) + chunk(b"IEND", b"")


shots = os.environ.get("AUTH_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)
web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    # Repeated keys, an encoded value and an order the client must not normalise: the body must carry it byte for byte.
    query = ("response_type=code&client_id=appadmin&redirect_uri=https%3A%2F%2Fappadmin.ucollect.example%2Fcb"
             "&scope=openid+profile+email&state=s%2Bt&resource=https%3A%2F%2Fappadmin.test&exp=1999999999&ba_iat=1"
             "&ba_param=ba_iat&ba_param=exp&sig=fixture-signature")
    try:
        with sync_playwright() as pw, pw.chromium.launch() as browser:
            for width, height, theme in [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark"), (375, 667, "light"), (375, 667, "dark")]:
                tag = f"{width}-{theme}"
                page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                page.set_default_timeout(3500)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                # The browser's passkey prompt, answered by the test (as in step-up.browser.py; e2e/journeys.spec.ts runs the real one).
                page.add_init_script("""PublicKeyCredential.parseRequestOptionsFromJSON = (o) => o
                    navigator.credentials.get = async ({ publicKey }) => ({ toJSON: () => ({ id: 'key-1', challenge: publicKey.challenge }) })""")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                context_requests = []
                page.route("**/v1/meta", lambda route: route.fulfill(json={
                    "issuer": origin + "/api/auth", "sso": False, "ssoProvider": "authentik", "emailCode": True,
                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600}))
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={}))
                page.route("**/v1/consent-context?*", lambda route: (context_requests.append(route.request.url), route.fulfill(json=FACTS)))
                url = origin + "/consent?" + query

                # web state + Allow
                page.goto(url)
                expect(page).to_have_title("Noovoleum Auth")
                heading = page.get_by_role("heading", level=1, name="Allow ucollect AppAdmin?")
                expect(heading).to_be_visible()
                expect(heading).to_be_focused()
                assert context_requests[-1] == origin + "/v1/consent-context?" + query, context_requests
                for line in ["See your name and profile", "See your email address", "Act as you in ucollect AppAdmin",
                             "appadmin.ucollect.example", "Sari Wijaya", "sari.wijaya@noovoleum.example"]:
                    expect(page.get_by_text(line, exact=True)).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                assert page.locator("img").count() == 0  # no remote logos
                if shots:
                    page.screenshot(path=f"{shots}/consent-web-{tag}.png", full_page=True)
                posted, held, bound = [], [], []

                def hold(route):
                    posted.append(route.request.post_data)
                    bound.append(route.request.headers.get("x-noov-consent-user"))
                    if json.loads(route.request.post_data)["accept"]:
                        held.append(route)  # leave Allow pending so the busy state can be captured
                        return
                    route.fulfill(json={"redirect": True, "url": origin + "/sign-in?denied=1"})
                page.route("**/api/auth/oauth2/consent", hold)
                page.get_by_role("button", name="Allow", exact=True).click()
                busy = page.get_by_role("button", name="Returning…", exact=True)
                expect(busy).to_have_attribute("aria-busy", "true")
                expect(page.get_by_role("button", name="Deny", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Deny", exact=True)).to_have_css("opacity", "0.5")
                expect(page.get_by_text("Not you?", exact=True)).to_have_count(0)
                if shots:
                    page.wait_for_timeout(300)  # let transition-all settle the disabled/busy opacity before capture
                    page.screenshot(path=f"{shots}/consent-busy-{tag}.png", full_page=True)
                busy.click()  # a second click while busy sends nothing
                page.wait_for_timeout(200)
                assert [json.loads(p) for p in posted] == [{"accept": True, "oauth_query": query}], posted
                assert bound == ["user-sari"], bound
                held.pop().abort()
                expect(page.get_by_role("button", name="Allow", exact=True)).to_be_enabled()  # a failed Allow is retryable

                # Deny follows the returned url
                page.unroute("**/api/auth/oauth2/consent")
                posted.clear()
                page.route("**/api/auth/oauth2/consent", hold)
                page.goto(url)
                with page.expect_navigation(url=origin + "/sign-in?denied=1"):
                    page.get_by_role("button", name="Deny", exact=True).click()
                assert [json.loads(p) for p in posted] == [{"accept": False, "oauth_query": query}], posted
                assert bound == ["user-sari", "user-sari"], bound

                # Allow follows a legitimate cross-origin callback
                page.unroute("**/api/auth/oauth2/consent")
                page.route("**/api/auth/oauth2/consent", lambda route: route.fulfill(json={"redirect": True, "url": "https://rp.test/cb?code=c1&state=s"}))
                page.route("https://rp.test/**", lambda route: route.fulfill(content_type="text/html", body="<title>rp</title>"))
                page.goto(url)
                with page.expect_navigation(url="https://rp.test/cb?code=c1&state=s"):
                    page.get_by_role("button", name="Allow", exact=True).click()

                # r2 M2: a browser without URL.canParse (Safari < 17, Firefox < 115) still returns to the app
                cp = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                cp.add_init_script("delete URL.canParse")
                cp.route("**/v1/consent-context?*", lambda route: route.fulfill(json=FACTS))
                cp.route("**/api/auth/oauth2/consent", lambda route: route.fulfill(json={"redirect": True, "url": "https://rp.test/cb?code=c2"}))
                cp.route("https://rp.test/**", lambda route: route.fulfill(content_type="text/html", body="<title>rp</title>"))
                cp.goto(url)
                assert cp.evaluate("typeof URL.canParse") == "undefined"
                with cp.expect_navigation(url="https://rp.test/cb?code=c2"):
                    cp.get_by_role("button", name="Allow", exact=True).click()
                cp.close()

                # the navigation sink refuses a non-http(s), protocol-relative, base-ambiguous (same scheme, no //), malformed or missing url: error state, no navigation
                def reply(bad):
                    return lambda route: route.fulfill(json={"redirect": True, **({"url": bad} if bad else {})})
                for bad in ["javascript:alert(1)", "//evil.test/x", "data:text/html,x", "not a url", "http:evil.test/x", None]:
                    page.unroute("**/api/auth/oauth2/consent")
                    page.route("**/api/auth/oauth2/consent", reply(bad))
                    page.goto(url)
                    page.get_by_role("button", name="Allow", exact=True).click()
                    expect(page.get_by_text("Could not continue. Try again.", exact=True)).to_be_visible()
                    assert page.url == url, (bad, page.url)
                    expect(page.get_by_role("button", name="Allow", exact=True)).to_be_enabled()

                # another tab switched the account: the decision is refused and the page reloads the facts for the new account
                switched = {**FACTS, "user": {"name": "Devi Lestari", "email": "devi@noovoleum.example"}, "binding": "user-devi"}
                page.unroute("**/v1/consent-context?*")
                served = [FACTS, switched]
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=served.pop(0) if served else switched))
                page.unroute("**/api/auth/oauth2/consent")
                bound.clear()

                def switch(route):
                    bound.append(route.request.headers.get("x-noov-consent-user"))
                    if bound[-1] == "user-devi":
                        return route.fulfill(json={"redirect": True, "url": origin + "/sign-in?allowed=devi"})
                    route.fulfill(status=409, json={"error": "account_changed"})
                page.route("**/api/auth/oauth2/consent", switch)
                page.goto(url)
                page.get_by_role("button", name="Allow", exact=True).click()
                expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
                expect(page.get_by_text("Sari Wijaya", exact=True)).to_have_count(0)
                expect(page.get_by_role("heading", level=1, name="Allow ucollect AppAdmin?")).to_be_focused()
                assert page.url == url
                with page.expect_navigation(url=origin + "/sign-in?allowed=devi"):
                    page.get_by_role("button", name="Allow", exact=True).click()
                assert bound == ["user-sari", "user-devi"], bound
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=FACTS))

                # Not you? with a failing sign-out: stays on the offer with a retryable error; nothing else can run meanwhile
                page.unroute("**/api/auth/oauth2/consent")
                posted.clear()
                page.route("**/api/auth/oauth2/consent", hold)
                outs = []

                def failing(route):
                    outs.append(route)  # held: the in-flight sign-out must lock Allow and Deny
                page.route("**/api/auth/sign-out", failing)
                page.goto(url)
                page.get_by_role("button", name="Not you?", exact=True).click()
                page.wait_for_timeout(200)
                expect(page.get_by_role("button", name="Allow", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Deny", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Not you?", exact=True)).to_be_disabled()
                assert len(outs) == 1 and posted == [], (outs, posted)
                outs.pop().fulfill(status=500, json={})
                expect(page.get_by_text("Could not sign out. Try again.", exact=True)).to_be_visible()
                assert page.url == url, page.url
                expect(page.get_by_text("Sari Wijaya", exact=True)).to_be_visible()
                page.unroute("**/api/auth/sign-out")
                page.route("**/api/auth/sign-out", lambda route: route.abort())  # transport failure: same
                page.get_by_role("button", name="Not you?", exact=True).click()
                expect(page.get_by_text("Could not sign out. Try again.", exact=True)).to_be_visible()
                assert page.url == url, page.url
                expect(page.get_by_role("button", name="Not you?", exact=True)).to_be_enabled()
                page.unroute("**/api/auth/sign-out")

                # signed out in another tab after the facts loaded: a decision's 401 resumes sign-in with the same offer
                page.unroute("**/api/auth/oauth2/consent")
                page.route("**/api/auth/oauth2/consent", lambda route: route.fulfill(status=401, json={"code": "UNAUTHORIZED"}))
                page.goto(url)
                page.get_by_role("button", name="Deny", exact=True).click()
                expect(page).to_have_url(origin + "/sign-in?" + query)
                page.unroute("**/api/auth/oauth2/consent")

                # Not you? signs out and returns to sign-in with the same signed query
                page.route("**/api/auth/sign-out", lambda route: route.fulfill(json={"success": True}))
                page.goto(url)
                with page.expect_request("**/api/auth/sign-out"):
                    page.get_by_role("button", name="Not you?", exact=True).click()
                expect(page).to_have_url(origin + "/sign-in?" + query)

                # expired state: the context refuses the offer; nothing about the client is shown
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(status=400, content_type="application/problem+json",
                    body=json.dumps({"type": "about:blank", "title": "Bad Request", "status": 400, "code": "invalid_request"})))
                page.goto(url)
                expect(page.get_by_role("heading", level=1, name="This request has expired")).to_be_focused()
                expect(page.get_by_text("Nothing was shared.", exact=True)).to_be_visible()
                icon, text = page.evaluate("[...['[role=alert] svg', '[role=alert]'].map((s) => getComputedStyle(document.querySelector(s)).color)]")
                assert icon != text, f"warning icon must carry the tone colour, got {icon}"
                expect(page.get_by_role("button", name="Allow", exact=True)).to_have_count(0)
                expect(page.get_by_text("ucollect AppAdmin", exact=False)).to_have_count(0)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/consent-expired-{tag}.png", full_page=True)

                # a signature refusal at decision time also lands on the expired state
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=FACTS))
                page.unroute("**/api/auth/oauth2/consent")
                page.route("**/api/auth/oauth2/consent", lambda route: route.fulfill(status=400, json={"error": "invalid_signature"}))
                page.goto(url)
                page.get_by_role("button", name="Allow", exact=True).focus()
                page.keyboard.press("Enter")  # keyboard-only: Allow -> expired moves focus to the new heading
                expect(page.get_by_role("heading", level=1, name="This request has expired")).to_be_focused()

                # an MCP client for Auth itself: Allow goes out first with no proof, the server asks, and only a confirmed connection allows (CONSOLE §3)
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=MCP_FACTS))
                page.route("**/v1/me", lambda route: route.fulfill(json=MCP_ME))
                page.unroute("**/api/auth/oauth2/consent")
                order, mails = [], []
                recent = {"until": 0}  # a confirmed connection stands for ten minutes
                page.route("**/v1/step-up/passkey", lambda route: route.fulfill(json={"challenge": "challenge-1", "allowCredentials": []}))
                page.route("**/v1/step-up/email-code", lambda route: (mails.append(route.request.post_data_json), route.fulfill(json={"ok": True})))

                def confirmed(route):
                    body = json.loads(route.request.post_data)
                    order.append(("confirm", body, route.request.headers.get("x-noov-consent-user")))
                    # As the server does (CONSOLE §3): with no proof it asks, unless a confirmation was given in the last ten minutes; one given now starts them.
                    if "code" not in body and time.time() >= recent["until"]:
                        return route.fulfill(status=403, json={"code": "step_up_required"})
                    if "code" in body:
                        recent["until"] = time.time() + 600
                    if body.get("code") == "000000":
                        return route.fulfill(status=403, json={"code": "step_up_failed"})
                    route.fulfill(json={"ok": True})
                page.route("**/v1/mcp/connections", confirmed)
                page.route("**/api/auth/oauth2/consent", lambda route: (order.append(("consent", json.loads(route.request.post_data), None)),
                                                                        route.fulfill(json={"redirect": True, "url": "https://rp.test/cb?code=mcp"})))
                page.goto(url)
                expect(page.get_by_role("heading", level=1, name="Allow Hermes to manage Noovoleum Auth?")).to_be_focused()
                # An admin client's connection outlives the sign-in too: the page says so, and where it can be ended.
                expect(page.get_by_text("Stays connected after you sign out, until March 24 at the latest. Disconnect it any time in Account › Connections.")).to_be_visible()
                expect(page.get_by_text("until you sign out here")).to_have_count(0)
                expect(page.get_by_text("Returns to this computer")).to_be_visible()
                expect(page.get_by_text("127.0.0.1:43110")).to_be_visible()
                lines = "e => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size }"
                assert page.get_by_text(MCP_FACTS["user"]["email"], exact=True).evaluate(lines) == 1  # the address is not broken
                expect(page.get_by_role("link", name="API and integration guide")).to_have_count(0)
                # an app's name is never broken inside a word, also on a phone
                assert page.get_by_text("Noovoleum Auth", exact=True).evaluate("e => { const r = document.createRange(); r.setStart(e.firstChild, 0); r.setEnd(e.firstChild, 9); return r.getClientRects().length }") == 1
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/mcp-1-allow-{tag}.png", full_page=True)
                # it starts with nothing, which cannot be allowed; a level sets every box, a box makes the level Custom
                access = page.get_by_role("group", name="Access to Noovoleum Auth")
                level = lambda name: access.get_by_role("radio", name=name, exact=True)
                box = lambda name: page.get_by_role("checkbox", name=name, exact=True)
                def hinted(x, hint):  # said once: in the description, not in the name too
                    expect(x).to_have_accessible_description(hint)
                    return x
                allow = page.get_by_role("button", name="Allow", exact=True)
                expect(level("No access")).to_be_checked()
                expect(allow).to_be_disabled()
                expect(allow).to_have_accessible_description("Choose access for at least one app")
                for name in ("No access", "View", "Full", "Custom"):
                    size = access.locator("label", has_text=name).bounding_box()
                    assert width > 768 or min(size["width"], size["height"]) >= 44, (name, size)
                level("No access").focus()
                page.keyboard.press("ArrowRight")  # the keyboard moves through the levels
                expect(level("View")).to_be_checked()
                expect(allow).to_be_enabled()
                expect(allow).to_have_accessible_description("")
                page.keyboard.press("ArrowRight")
                page.keyboard.press("ArrowRight")  # Custom changes nothing by itself: it opens the exact permissions
                expect(level("Custom")).to_be_checked()
                expect(box("Members and app roles: Change")).to_be_checked()
                level("View").click()
                expect(box("Apps: See")).to_be_checked()
                expect(box("Apps: Register")).not_to_be_checked()
                level("Full").click()
                for name in ("Apps: See", "Apps: Register", "Members and app roles: See", "Members and app roles: Change", "Apps and features: Change"):
                    expect(box(name)).to_be_checked()
                box("Members and app roles: Change").click()
                box("Apps and features: Change").click()
                expect(level("Custom")).to_be_checked()
                given = ["auth:app:read", "auth:app:manage", "auth:org:read"]
                def allow_pressed(asks=True):
                    """Press Allow and wait for what the server does with the request that carries no proof: the confirmation, or the way back to the app."""
                    page.get_by_role("button", name="Allow", exact=True).click()
                    if asks:
                        expect(page.get_by_role("heading", name="Confirm it’s you")).to_be_visible()
                    else:
                        with page.expect_navigation(url="https://rp.test/cb?code=mcp"):
                            pass

                # The confirmation shows once the server has asked for it; nothing is allowed before it is given.
                allow_pressed()
                passkey = page.get_by_role("button", name="Confirm with passkey", exact=True)
                expect(passkey).to_be_visible()  # the first choice for an account that has one
                order[0][1]["permissions"].sort()
                assert order == [("confirm", {"oauth_query": query, "permissions": sorted(given)}, "user-sari")], order  # the first request carried no proof
                if shots:
                    page.wait_for_timeout(200)
                    page.screenshot(path=f"{shots}/mcp-2-confirm-{tag}.png", full_page=True)
                page.get_by_role("button", name="Back", exact=True).click()
                expect(page.get_by_role("heading", level=1, name="Allow Hermes to manage Noovoleum Auth?")).to_be_focused()
                order.clear()
                allow_pressed()
                with page.expect_navigation(url="https://rp.test/cb?code=mcp"):
                    passkey.click()
                for sent in order[:2]:
                    sent[1]["permissions"].sort()
                assert order == [("confirm", {"oauth_query": query, "permissions": sorted(given)}, "user-sari"),
                                 ("confirm", {"oauth_query": query, "permissions": sorted(given), "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}, "user-sari"),
                                 ("consent", {"accept": True, "oauth_query": query}, None)], order

                # Within the ten minutes after that confirmation, connecting asks nothing: Allow returns to the app at once.
                order.clear()
                page.goto(url)
                level("View").click()
                held = []

                def hold_confirm(route):
                    order.append(("confirm", route.request.post_data_json, route.request.headers.get("x-noov-consent-user")))
                    held.append(route)

                page.unroute("**/v1/mcp/connections")
                page.route("**/v1/mcp/connections", hold_confirm)
                with page.expect_request("**/v1/mcp/connections") as first_request:
                    allow.click()
                assert "code" not in first_request.value.post_data_json, first_request.value.post_data_json  # no proof is sent
                expect(page.get_by_role("heading", name="Confirm it’s you")).to_have_count(0)  # and none is asked for
                expect(page.get_by_role("button", name="Returning…", exact=True)).to_have_attribute("aria-busy", "true")
                if shots:
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]')")
                    page.screenshot(path=f"{shots}/mcp-2b-recent-{tag}.png", full_page=True)
                with page.expect_navigation(url="https://rp.test/cb?code=mcp"):
                    held[0].fulfill(json={"ok": True})
                order[0][1]["permissions"].sort()
                assert order == [("confirm", {"oauth_query": query, "permissions": ["auth:app:read", "auth:org:read"]}, "user-sari"),
                                 ("consent", {"accept": True, "oauth_query": query}, None)], order
                page.unroute("**/v1/mcp/connections")
                page.route("**/v1/mcp/connections", confirmed)

                # the same with an authenticator code, when the person asks for that instead; ten minutes have passed
                order.clear()
                recent["until"] = 0
                page.goto(url)
                level("View").click()
                allow_pressed()
                page.get_by_role("button", name="Use your authenticator", exact=True).click()
                page.get_by_label("Authenticator code").first.click()
                page.keyboard.type("000000")
                expect(page.get_by_role("alert").filter(has_text="Wrong code. Try again.")).to_be_visible()
                assert [o[0] for o in order] == ["confirm", "confirm"], order  # a refused confirmation never reaches consent
                page.get_by_label("Authenticator code").first.click()
                with page.expect_navigation(url="https://rp.test/cb?code=mcp"):
                    page.keyboard.type("123456")
                order[2][1]["permissions"].sort()
                assert order[2:] == [("confirm", {"oauth_query": query, "permissions": ["auth:app:read", "auth:org:read"], "method": "totp", "code": "123456"}, "user-sari"),
                                     ("consent", {"accept": True, "oauth_query": query}, None)], order

                # who is signed in cannot be read: the step says so, and offers another try and a way back (ten minutes after the last confirmation)
                recent["until"] = 0
                page.unroute("**/v1/me")
                page.route("**/v1/me", lambda route: route.fulfill(status=500, json={}))
                page.goto(url)
                level("View").click()
                page.get_by_role("button", name="Allow", exact=True).click()
                expect(page.get_by_role("alert").filter(has_text="Could not load your account.")).to_be_visible()
                if shots:
                    page.screenshot(path=f"{shots}/mcp-5-no-account-{tag}.png", full_page=True)
                page.get_by_role("button", name="Back", exact=True).click()
                expect(level("No access")).to_be_checked()  # the account may be another one now, so nothing stays chosen
                level("View").click()
                page.get_by_role("button", name="Allow", exact=True).click()
                expect(page.get_by_role("alert").filter(has_text="Could not load your account.")).to_be_visible()
                page.unroute("**/v1/me")
                page.route("**/v1/me", lambda route: route.fulfill(json=MCP_ME))
                page.get_by_role("button", name="Try again", exact=True).click()
                expect(passkey).to_be_visible()

                # another tab switched the account: the confirmation is refused and the page asks again for the new account
                page.unroute("**/v1/mcp/connections")
                page.route("**/v1/mcp/connections", lambda route: route.fulfill(status=409, json={"code": "account_changed"}))
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json={**MCP_FACTS, "user": switched["user"], "binding": "user-devi"}))
                passkey.click()
                expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
                expect(page.get_by_role("heading", level=1, name="Allow Hermes to manage Noovoleum Auth?")).to_be_focused()

                # signed out in another tab: asking for the passkey leads to sign-in, with the same signed query
                page.unroute("**/v1/mcp/connections")
                page.route("**/v1/mcp/connections", lambda route: route.fulfill(status=403, json={"code": "step_up_required"}))
                page.unroute("**/v1/me")
                page.route("**/v1/me", lambda route: route.fulfill(json={**MCP_ME, "passkey": True}))
                page.route("**/v1/step-up/passkey", lambda route: route.fulfill(status=401, json={"code": "unauthorized"}))
                page.goto(url)
                level("View").click()
                page.get_by_role("button", name="Allow", exact=True).click()
                expect(page.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(status=401, json={}))
                page.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(page).to_have_url(origin + "/sign-in?" + query)

                # an MCP client for apps: each app is chosen on its own
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=APP_FACTS))
                page.route("**/v1/engine/apps/field/icon", lambda route: route.fulfill(body=png(32, (22, 120, 140)), content_type="image/png"))
                page.goto(url)
                expect(page.get_by_role("heading", level=1, name="Allow Hermes to use your apps?")).to_be_focused()
                expect(allow).to_be_disabled()
                # An app's ID stands beside its name only when the name says something else.
                expect(page.get_by_text("field", exact=True)).to_be_visible()
                expect(page.get_by_text("warden", exact=True)).to_have_count(0)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                page.wait_for_function("document.querySelector('img[src$=\"/field/icon\"]')?.naturalWidth === 32")  # its own picture
                if shots:
                    page.screenshot(path=f"{shots}/mcp-3-apps-{tag}.png", full_page=True)
                warden, field, example = (page.get_by_role("group", name=f"Access to {x}") for x in ("Warden", "Field work", "Example app"))
                edges = lambda: [(b["x"], b["width"]) for b in (x.bounding_box() for x in (warden, field, example))]
                before = edges()
                field.get_by_role("radio", name="View").click()
                example.get_by_role("radio", name="Full").click()
                warden.get_by_role("radio", name="View").click()
                page.get_by_role("button", name="Exact permissions in Warden").click()
                box("Tickets: Create").click()
                expect(warden.get_by_role("radio", name="Custom")).to_be_checked()
                expect(field.get_by_role("radio", name="View")).to_be_checked()
                expect(example.get_by_role("radio", name="Full")).to_be_checked()
                assert len(set(before)) == 1 and edges() == before, (before, edges())  # the rows line up, in every state
                exact = page.get_by_role("list", name="Exact permissions in Warden")
                assert exact.evaluate("e => e.scrollWidth <= e.clientWidth")
                for x in exact.get_by_role("checkbox").all():  # compact, as the owner chose for this list alone
                    size = x.bounding_box()
                    assert size["height"] >= (24 if width > 768 else 32) and size["width"] >= 44, size
                page.mouse.move(0, 0)
                page.wait_for_timeout(300)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/mcp-4-apps-custom-{tag}.png", full_page=True)
                # Nothing asked for: no mark, no key.
                expect(page.get_by_text("Requested by agents")).to_have_count(0)

                # The agent said what it needs: open, ticked and marked where the person holds it, greyed where they do not.
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json=ASKED_FACTS))
                page.goto(url)
                expect(page.get_by_role("heading", level=1, name="Allow Executor to use your apps?")).to_be_focused()
                expect(allow).to_be_enabled()
                expect(warden.get_by_role("radio", name="Custom")).to_be_checked()
                assert exact.get_by_role("listitem").evaluate_all("l => l.map((x) => x.firstElementChild.textContent)") == ["Alerts", "Boxes", "Tickets", "Inventory"]
                tickets = exact.get_by_role("listitem").filter(has_text="Tickets").get_by_role("checkbox")
                assert tickets.evaluate_all("l => l.map((x) => x.textContent)") == ["View", "Assign", "Create", "Approve transfers", "Delete", "Restore archived"]
                asked = "Requested by agents"
                for name in ("Tickets: View", "Tickets: Create", "Boxes: View"):
                    expect(hinted(box(name), asked)).to_be_checked()
                for name in ("Tickets: Assign", "Boxes: Edit", "Alerts: View"):
                    expect(box(name)).not_to_be_checked()
                missing, both = hinted(box("Tickets: Delete"), LACKS), hinted(box("Alerts: Manage"), f"{asked}. {LACKS}")
                for x in (missing, both):
                    expect(x).not_to_be_checked()
                    expect(x).to_have_attribute("aria-disabled", "true")
                # No key and no open hint: the words are the hint alone. (A closed hint stays in the page, hidden.)
                assert page.get_by_text(asked).locator("visible=true").count() == 0
                expect(page.get_by_role("list", name="Exact permissions in Example app")).to_have_count(0)  # only the app that was asked for is open
                if width > 768:  # Allow stays below who is asking, however long the list gets
                    returns = page.get_by_text("Returns to").bounding_box()
                    assert allow.bounding_box()["y"] - returns["y"] - returns["height"] < 60
                # The columns are the same in every row, and no name is cut or lies over another.
                left = "l => [...new Set(l.map((x) => Math.round(x.getBoundingClientRect().left)))].length"
                assert exact.get_by_role("checkbox").evaluate_all(left) == (3 if width > 768 else 2)
                assert exact.get_by_role("checkbox").evaluate_all("l => l.every((x) => x.scrollWidth <= x.clientWidth)")
                page.mouse.move(0, 0)
                page.wait_for_timeout(300)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if shots:
                    page.screenshot(path=f"{shots}/mcp-7-apps-asked-{tag}.png", full_page=True)
                if width <= 768:  # on every phone width the longest name still fits on one line
                    assert box("Tickets: Approve transfers").bounding_box()["height"] == 32
                # The hint: on hover, on focus and on a press of what cannot be chosen, which stays unchosen.
                tip = page.get_by_role("tooltip")
                square = lambda x: x.locator("[aria-hidden] > span")
                middle = lambda x: (lambda b: b["x"] + b["width"] / 2)(x.bounding_box())
                both.hover()
                expect(tip).to_contain_text(f"{asked}. {LACKS}")
                page.wait_for_timeout(300)
                assert abs(middle(tip.locator("> :last-child")) - middle(square(both))) < 2  # it points at the box, not at the word
                if shots:
                    page.screenshot(path=f"{shots}/mcp-8-apps-hint-{tag}.png", full_page=True)
                page.mouse.move(0, 0)
                expect(tip).to_have_count(0)
                # A box looks the same whoever asked for it; what was asked has an outline around it, also unticked and greyed.
                look = lambda x: square(x).evaluate("e => [getComputedStyle(e.firstElementChild).backgroundColor, getComputedStyle(e.firstElementChild).borderColor, e.querySelectorAll('svg').length]")
                outlined = lambda x: square(x).evaluate("e => { const s = getComputedStyle(e); return s.outlineStyle === 'dashed' && s.outlineOffset === '2px' && s.outlineColor !== getComputedStyle(e.firstElementChild).borderColor }")
                ticked = look(box("Tickets: View"))
                box("Tickets: Assign").click()
                box("Tickets: Create").click()
                assert look(box("Tickets: Assign")) == ticked != look(box("Tickets: Create")) == look(box("Boxes: Edit"))
                assert look(both) == look(missing)
                assert [outlined(box(x)) for x in ("Tickets: View", "Tickets: Create", "Alerts: Manage", "Tickets: Assign", "Boxes: Edit", "Tickets: Delete")] == [True] * 3 + [False] * 3
                box("Tickets: View").hover()
                expect(tip).to_have_text(asked)
                page.wait_for_timeout(300)
                assert abs(middle(tip.locator("> :last-child")) - middle(square(box("Tickets: View")))) < 2
                if shots:
                    page.screenshot(path=f"{shots}/mcp-10-apps-asked-changed-{tag}.png", full_page=True)
                page.mouse.move(0, 0)
                expect(tip).to_have_count(0)
                box("Tickets: Assign").click()
                box("Tickets: Create").click()
                # Tabbing scrolls the page, and a pointer left on a box then opens the hint of whatever box comes under it.
                page.mouse.move(0, 0)
                expect(tip).to_have_count(0)
                # With the keyboard, as a person does: Tab to the greyed box, its hint opens; Tab on to the next, that hint closes
                # and the next opens. Focus moved by a script is not keyboard input, and Tabbing on at once leaves the first
                # hint's opening delay running, so it opened after focus had moved on.
                for n in range(6):
                    if box("Tickets: Delete").evaluate("e => e === document.activeElement"):
                        break
                    page.keyboard.press("Tab")
                expect(box("Tickets: Delete")).to_be_focused()
                expect(tip).to_have_count(1)
                expect(tip).to_contain_text(LACKS)
                page.keyboard.press("Tab")
                expect(box("Tickets: Restore archived")).to_be_focused()
                page.wait_for_timeout(700)  # longer than the close delay of the hint that lost focus
                expect(tip).to_have_count(1)
                expect(tip).to_contain_text(LACKS)
                assert tip.get_attribute("id") == box("Tickets: Restore archived").get_attribute("aria-describedby")  # its own hint: the neighbour's has the same words
                assert abs(middle(tip.locator("> :last-child")) - middle(square(box("Tickets: Restore archived")))) < 2  # on focus too
                page.keyboard.press("Space")
                expect(box("Tickets: Restore archived")).not_to_be_checked()
                page.keyboard.press("Escape")
                # An app of which nothing is held: every level but "No access" is greyed, with the same reason.
                for name in ("View", "Full", "Custom"):
                    greyed = hinted(field.get_by_role("radio", name=name, exact=True), "You don’t have this permission in Field work")
                    expect(greyed).to_have_attribute("aria-disabled", "true")
                    greyed.click(force=True)
                    expect(field.get_by_role("radio", name="No access")).to_be_checked()
                page.keyboard.press("Escape")
                # Full is everything held, never what is greyed; two levels that give the same can both be chosen.
                warden.get_by_role("radio", name="Full").click()
                for name in ("Tickets: Assign", "Boxes: Edit", "Alerts: View"):
                    expect(box(name)).to_be_checked()
                expect(missing).not_to_be_checked()
                example.get_by_role("radio", name="Full").click()
                expect(example.get_by_role("radio", name="Full")).to_be_checked()
                example.get_by_role("radio", name="View").click()
                expect(example.get_by_role("radio", name="View")).to_be_checked()
                example.get_by_role("radio", name="No access").click()
                # What was asked can be unticked, keeps its mark, and is then not granted.
                box("Tickets: Create").click()
                box("Boxes: Edit").click()
                expect(warden.get_by_role("radio", name="Custom")).to_be_checked()
                sent = []
                page.unroute("**/v1/step-up/passkey")
                page.route("**/v1/step-up/passkey", lambda route: route.fulfill(json={"challenge": "challenge-1", "allowCredentials": []}))
                # The server asks for the proof-less request; the confirmed one does not get through here.
                def unavailable(route):
                    sent.append(route.request.post_data_json)
                    return route.fulfill(**({"status": 403, "json": {"code": "step_up_required"}} if "code" not in route.request.post_data_json else {"status": 503, "json": {"code": "unavailable"}}))
                page.route("**/v1/mcp/connections", unavailable)
                allow.click()
                expect(passkey).to_be_visible()
                with page.expect_response("**/v1/mcp/connections"):
                    passkey.click()
                assert "code" not in sent[0] and "code" in sent[-1], sent  # asked first, then confirmed
                assert [sorted(x["permissions"]) for x in sent] == [["warden:alerts:view", "warden:box:view", "warden:tickets:assign", "warden:tickets:view"]] * 2, sent
                if width <= 768:  # a real tap, on a screen without hover
                    with browser.new_context(viewport={"width": width, "height": height}, color_scheme=theme, has_touch=True, is_mobile=True) as phone:
                        tp = phone.new_page()
                        tp.set_default_timeout(3500)
                        tp.route("**/v1/consent-context?*", lambda route: route.fulfill(json=ASKED_FACTS))
                        tp.goto(url)
                        greyed = tp.get_by_role("checkbox", name="Tickets: Delete", exact=True)
                        greyed.tap(force=True)
                        expect(tp.get_by_role("tooltip")).to_contain_text(LACKS)
                        expect(greyed).not_to_be_checked()
                        if shots:
                            tp.wait_for_timeout(300)
                            tp.screenshot(path=f"{shots}/mcp-9-apps-tap-{tag}.png", full_page=True)
                        held = tp.get_by_role("checkbox", name="Tickets: View", exact=True)
                        held.tap()  # what is held is only ticked and unticked
                        expect(held).not_to_be_checked()
                # Nothing held of what was asked: nothing is ticked, and Allow waits for a choice.
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json={**ASKED_FACTS, "asked": ["warden:alerts:manage"]}))
                page.goto(url)
                expect(both).to_be_visible()
                expect(allow).to_be_disabled()
                expect(warden.get_by_role("radio", name="No access")).to_be_checked()

                # Where the person chose that an action runs without asking, the page says so by the app's name.
                expect(page.get_by_text("Changes that can’t be undone always ask you first.")).to_be_visible()
                expect(page.get_by_text("Stays connected after you sign out, until March 24 at the latest. Disconnect it any time in Account › Connections.")).to_be_visible()
                expect(page.get_by_text("until you sign out here")).to_have_count(0)
                expect(page.get_by_text("run without asking")).to_have_count(0)
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(json={**APP_FACTS, "unasked": ["warden", "gone"]}))
                page.goto(url)
                expect(page.get_by_text("Some others in Warden run without asking, because you chose so.")).to_be_visible()
                if shots:
                    page.screenshot(path=f"{shots}/mcp-6-apps-unasked-{tag}.png", full_page=True)
                field.get_by_role("radio", name="View").click()
                # an emailed code connects no agent: it is not offered, and none is sent
                allow.click()
                expect(page.get_by_role("button", name="Use your authenticator", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Use an emailed code", exact=True)).to_have_count(0)
                assert mails == [], mails

                # no session: back to sign-in with the same signed query
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(status=401, json={}))
                page.goto(url)
                expect(page).to_have_url(origin + "/sign-in?" + query)
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: facts, Allow/Deny payload+binding, busy, sink, account switch, Not you? ok/fail, expired focus, 401", flush=True)
    finally:
        server.shutdown()
        thread.join()
