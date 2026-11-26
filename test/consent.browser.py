"""Consent page regression (OIDC-PARITY §2.5). Run with Python Playwright and Chromium after building dist/web.

Fixture server: /consent serves the SPA; /v1/consent-context and /api/auth/oauth2/consent are stubbed per page.
Asserts the facts render, Allow and Deny post the signed query unchanged, busy state, the expired state and Not you?.
"""
import json
import os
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
    "client": "ucollect AppAdmin", "redirectHost": "appadmin.ucollect.noovoleum.com",
    "user": {"name": "Raisal Wardana", "email": "raisal.wardana@noovoleum.com"},
    "permissions": [
        {"scope": "profile", "title": "See your name and profile", "detail": "profile"},
        {"scope": "email", "title": "See your email address", "detail": "email"},
        {"scope": "resource", "title": "Act as you in ucollect AppAdmin", "detail": "Only what your organisation roles already allow there"},
    ],
}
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
    query = ("response_type=code&client_id=appadmin&redirect_uri=https%3A%2F%2Fappadmin.ucollect.noovoleum.com%2Fcb"
             "&scope=openid+profile+email&state=s%2Bt&resource=https%3A%2F%2Fappadmin.test&exp=1999999999&ba_iat=1"
             "&ba_param=ba_iat&ba_param=exp&sig=fixture-signature")
    try:
        with sync_playwright() as pw, pw.chromium.launch() as browser:
            for width, height, theme in [(1440, 900, "light"), (1440, 900, "dark"), (390, 844, "light"), (390, 844, "dark")]:
                tag = f"{width}-{theme}"
                page = browser.new_page(viewport={"width": width, "height": height}, color_scheme=theme)
                page.set_default_timeout(3500)
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(str(error)))
                context_requests = []
                page.route("**/v1/meta", lambda route: route.fulfill(json={
                    "issuer": origin + "/api/auth", "sso": False, "ssoProvider": "authentik",
                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 3600}))
                page.route("**/v1/setup", lambda route: route.fulfill(status=404, json={}))
                page.route("**/v1/consent-context?*", lambda route: (context_requests.append(route.request.url), route.fulfill(json=FACTS)))
                url = origin + "/consent?" + query

                # web state + Allow
                page.goto(url)
                expect(page).to_have_title("Noovoleum Auth")
                expect(page.get_by_text("Allow ucollect AppAdmin?", exact=True)).to_be_visible()
                assert context_requests[-1] == origin + "/v1/consent-context?" + query, context_requests
                for line in ["See your name and profile", "See your email address", "Act as you in ucollect AppAdmin",
                             "appadmin.ucollect.noovoleum.com", "Raisal Wardana", "raisal.wardana@noovoleum.com"]:
                    expect(page.get_by_text(line, exact=True)).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                assert page.locator("img").count() == 0  # no remote logos
                if shots:
                    page.screenshot(path=f"{shots}/consent-web-{tag}.png", full_page=True)
                posted, held = [], []

                def hold(route):
                    posted.append(route.request.post_data)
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
                held.pop().abort()

                # Deny follows the returned url
                page.unroute("**/api/auth/oauth2/consent")
                posted.clear()
                page.route("**/api/auth/oauth2/consent", hold)
                page.goto(url)
                with page.expect_navigation(url=origin + "/sign-in?denied=1"):
                    page.get_by_role("button", name="Deny", exact=True).click()
                assert [json.loads(p) for p in posted] == [{"accept": False, "oauth_query": query}], posted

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
                expect(page.get_by_text("This request has expired", exact=True)).to_be_visible()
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
                page.get_by_role("button", name="Allow", exact=True).click()
                expect(page.get_by_text("This request has expired", exact=True)).to_be_visible()

                # no session: back to sign-in with the same signed query
                page.unroute("**/v1/consent-context?*")
                page.route("**/v1/consent-context?*", lambda route: route.fulfill(status=401, json={}))
                page.goto(url)
                expect(page).to_have_url(origin + "/sign-in?" + query)
                assert not errors, errors
                page.close()
                print(f"PASS {width} {theme}: facts, Allow/Deny payload, busy, Not you?, expired, 401", flush=True)
    finally:
        server.shutdown()
        thread.join()
