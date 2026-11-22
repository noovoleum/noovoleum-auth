"""Exercise the built console with synthetic HTTP fixtures; no live accounts or secrets."""
import json
import os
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
    Path(screenshots).mkdir(exist_ok=True)
with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            page = browser.new_page(viewport={"width": width, "height": 900}, color_scheme=theme)
            page.set_default_timeout(4000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(type(error).__name__))
            authority = {"platformOwner": True, "appRead": True, "appManage": True, "settingsRead": True, "auditRead": True}
            org = {"id": "cedar", "slug": "cedar", "name": "Cedar Logistics", "role": "admin", "permissions": []}
            page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "actor", "name": "Ayu Nara", "email": "ayu@cedar.example", "platformAdmin": False}, "orgs": [org], **authority}))
            page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
            page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example", "sso": True, "ssoProvider": "authentik", "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
            page.route("**/api/auth/organization/get-full-organization?*", lambda r: r.fulfill(json={**org, "members": []}))
            page.route("**/api/auth/organization/list-roles?*", lambda r: r.fulfill(json=[]))
            apps = {name: {"app": name, "client_id": f"54f636a{i}-a98d-4255-93e6-b46fe36cb892", "audience": f"https://api.{name}.example", "disabled": name == "reporting-export", "redirects": ["https://partner.example/auth/callback", "https://partner.example/integrations/identity/oidc/callback/long-path"]}
                    for i, name in enumerate(("dispatch-console", "inventory-sync", "partner-portal", "reporting-export"))}
            writes = []
            pending_registration = []
            flags = {"load_error": False, "uncertain": False}
            placeholder = "DEMO ONLY — NOT A CREDENTIAL"

            def engine(r):
                method = r.request.method
                app = urlsplit(r.request.url).path.split("/apps", 1)[1].strip("/")
                if method != "GET":
                    assert authority["appManage"], "Read-only UI dispatched a write"
                    payload = r.request.post_data_json
                    writes.append((method, app, payload))
                    if method == "PATCH":
                        apps[app].update(payload)
                        return r.fulfill(json={"ok": True})
                    if flags["uncertain"]:
                        return r.fulfill(status=503, json={"error": "fixture_unavailable"})
                    apps[app] = {"app": app, "client_id": "fixture-client-id", "disabled": False, **payload}
                    result = {"app": app, "audience": payload["audience"], "client_id": "fixture-client-id", "client_secret": placeholder}
                    pending_registration.append((r, result))
                    return
                if not authority["appRead"]:
                    return r.fulfill(status=403, json={"error": "forbidden"})
                if flags["load_error"]:
                    return r.fulfill(status=503, json={"error": "fixture_unavailable"})
                if not app:
                    return r.fulfill(json={"items": list(apps.values())})
                return r.fulfill(json=apps[app]) if app in apps else r.fulfill(status=404, json={"error": "not_found"})

            page.route("**/v1/engine/apps**", engine)

            def shot(name):
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png")

            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="Applications", exact=True)).to_be_visible()
            expect(page.get_by_text("System · all organizations", exact=True)).to_be_visible()
            partner = page.get_by_role("link", name="partner-portal", exact=True)
            expect(partner).to_be_visible()
            expect(page.get_by_text("Disabled", exact=True)).to_have_count(1)
            if width > 800:
                expect(page.get_by_text("Platform owner", exact=True)).to_be_visible()
            shot("applications")
            search = page.get_by_role("searchbox", name="Search by app ID or client ID")
            search.fill("absent")
            expect(page.get_by_text("No matching applications.")).to_be_visible()
            search.fill("54f636a2")
            expect(partner).to_be_visible()
            expect(page.get_by_role("link", name="inventory-sync", exact=True)).to_have_count(0)
            partner.click()
            expect(page.get_by_role("heading", name="partner-portal", exact=True)).to_be_visible()
            expect(page.get_by_text("Client secret", exact=True)).to_have_count(0)
            page.get_by_role("link", name="Redirect URIs", exact=True).click()
            edit = page.get_by_role("button", name="Edit redirect URIs", exact=True)
            expect(edit).to_be_visible()
            if width < 800:
                assert edit.bounding_box()["height"] >= 44
            shot("redirects")
            edit.click()
            page.get_by_label("Redirect URIs", exact=True).fill("https://partner.example/new/callback")
            page.get_by_role("button", name="Save redirects", exact=True).click()
            expect(page.get_by_text("https://partner.example/new/callback", exact=True)).to_be_visible()
            assert writes[-1] == ("PATCH", "partner-portal", {"redirects": ["https://partner.example/new/callback"]})
            page.get_by_role("main").get_by_role("link", name="Applications", exact=True).click()
            expect(search).to_have_value("54f636a2")
            page.get_by_role("link", name="Register application", exact=True).click()
            expect(page.get_by_role("heading", name="Register application", exact=True)).to_be_visible()
            page.get_by_label("App ID", exact=True).fill("sample-oauth")
            page.get_by_label("API audience", exact=True).fill("https://api.onboarding.example")
            page.get_by_label("Redirect URIs (optional)", exact=True).fill("https://sample.example/callback")
            shot("register")
            register = page.get_by_role("button", name="Register application", exact=True)
            with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/apps/sample-oauth")):
                register.click()
            expect(page.get_by_role("button", name="Registering…", exact=True)).to_be_disabled()
            registration_url = page.url
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Applications", exact=True).click()
            expect(page).to_have_url(registration_url)
            expect(page.get_by_text("Wait for registration to finish so you can copy the client secret.")).to_be_visible()
            assert page.evaluate("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))")
            route, result = pending_registration.pop()
            route.fulfill(status=201, json=result)
            expect(page.get_by_text("It won’t be shown again.", exact=True)).to_be_visible()
            expect(page.get_by_text(placeholder, exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "sample-oauth", {"audience": "https://api.onboarding.example", "redirects": ["https://sample.example/callback"]})
            assert page.evaluate("value => ![location.href, JSON.stringify(history.state), JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(s => s?.includes(value))", placeholder)
            shot("registered")
            page.get_by_role("link", name="Open client", exact=True).click()
            expect(page.get_by_role("heading", name="sample-oauth", exact=True)).to_be_visible()
            expect(page.get_by_text(placeholder, exact=True)).to_have_count(0)
            page.goto(origin + "/orgs/cedar/members")
            expect(page.get_by_text("Organization · Cedar Logistics", exact=True)).to_be_visible()
            expect(page.get_by_text("Your organization role: Admin", exact=True)).to_be_visible()
            shot("members")
            page.keyboard.press("Control+k")
            page.get_by_placeholder("Jump to an organisation or page…").fill("Allowed permissions")
            page.get_by_role("option", name="Allowed permissions", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/cedar/ceiling")
            page.goto(origin + "/system/settings")
            expect(page.get_by_text("https://auth.noovoleum.example", exact=True)).to_be_visible()
            shot("settings")
            if theme == "light":
                page.goto(origin + "/applications/register")
                page.get_by_label("App ID", exact=True).fill("uncertain-app")
                page.get_by_label("API audience", exact=True).fill("https://api.uncertain.example")
                flags["uncertain"] = True
                page.get_by_role("button", name="Register application", exact=True).click()
                expect(page.get_by_text("Could not confirm registration.", exact=False)).to_be_visible()
                expect(page.get_by_role("button", name="Register application", exact=True)).to_be_disabled()
                page.get_by_role("link", name="Check Applications", exact=True).click()
                assert parse_qs(urlsplit(page.url).query) == {"q": ["uncertain-app"]}
                flags["load_error"] = True
                page.goto(origin + "/applications")
                expect(page.get_by_text("Could not load applications.", exact=True)).to_be_visible()
                flags["load_error"] = False
                page.get_by_role("button", name="Retry", exact=True).click()
                expect(partner).to_be_visible()
                if width > 800:
                    page.get_by_role("button", name="Choose organization", exact=True).click()
                    page.get_by_role("menuitem", name="Cedar Logistics admin", exact=True).click()
                    expect(page.get_by_text("Organization · Cedar Logistics", exact=True)).to_be_visible()
                    page.go_back()
                    expect(page.get_by_text("System · all organizations", exact=True)).to_be_visible()
            authority.update(platformOwner=False, appManage=False)
            page.goto(origin + "/applications")
            expect(partner).to_be_visible()
            expect(page.get_by_role("link", name="Register application", exact=True)).to_have_count(0)
            expect(page.get_by_text("Platform owner", exact=True)).to_have_count(0)
            shot("applications-viewer")
            page.goto(origin + "/applications/clients/partner-portal/redirects")
            expect(page.get_by_text("https://partner.example/new/callback", exact=True)).to_be_visible()
            expect(edit).to_have_count(0)
            page.goto(origin + "/applications/register")
            expect(page.get_by_text("You don’t have permission to register applications.")).to_be_visible()
            authority.update(appRead=False, settingsRead=False)
            page.goto(origin + "/applications/clients/partner-portal")
            expect(page.get_by_text("You don’t have permission to view applications.")).to_be_visible()
            assert len(writes) == (3 if theme == "light" else 2)
            assert not errors, errors
            page.close()
            print(f"PASS console {width}px {theme}: registration, redirects, scope, writer/viewer and direct routes")
