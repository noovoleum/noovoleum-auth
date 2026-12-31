"""Console shell R5 against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers the app selector, breadcrumb, sidebar org selector, remembered org, account menu, sidebar order, OAuth and Permissions tabs,
the org audit page and the /registered-apps redirect. Screenshots are synthetic-fixture renders.
"""
import json
import os
import re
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

ISSUER = "https://auth.noovoleum.example/api/auth"
ORGS = [
    {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": ["nexus:box:read"]},
    {"id": "brantika", "slug": "bpp-th", "name": "Brantika Partners", "role": "member", "permissions": []},
]
ME = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True}, "orgs": ORGS,
      "platformOwner": True, "platformDeveloper": True, "appRead": True, "appManage": True, "settingsRead": True, "auditRead": True, "orgRead": True,
      "orgManage": True, "userRead": True, "sessionRead": True}
MEMBERS = [{"id": f"m{i}", "role": role, "createdAt": "2026-10-01T03:00:00Z", "user": {"id": u, "name": n, "email": f"{u}@nusantara.example"}}
           for i, (u, n, role) in enumerate([("ratna", "Ratna Wibowo", "owner"), ("devi", "Devi Lestari", "admin"), ("budi", "Budi Santoso", "dispatcher"), ("sari", "Sari Wulandari", "member")])]


def audit_rows(org):
    return [
        {"at": "2026-11-24T09:12:00Z", "actor": "user:ratna", "what": "member.role", "detail": {"orgId": org, "email": "budi@nusantara.example", "previousRole": "member", "role": "dispatcher"}},
        {"at": "2026-11-24T08:40:00Z", "actor": "user:ratna", "what": "invitation.create", "detail": {"orgId": org, "email": "sari@nusantara.example", "role": "member"}},
        {"at": "2026-11-23T16:05:00Z", "actor": "user:devi", "what": "member.add", "detail": {"orgId": org, "userId": "sari", "email": "sari@nusantara.example", "role": "member"}},
        {"at": "2026-11-22T11:30:00Z", "actor": "ratna@noovoleum.example", "what": "role.create", "detail": {"orgId": org, "role": "dispatcher", "permission": {"nexus:box": ["read"]}}},
        {"at": "2026-11-21T02:00:00Z", "actor": "user:ratna", "what": "ceiling", "detail": {"orgId": org, "permissions": {"nexus:box": ["read", "command"]}}},
    ]


SYSTEM_AUDIT = audit_rows("nusantara")[:2] + [
    {"at": "2026-11-24T07:00:00Z", "actor": "client:partner-portal", "what": "register", "detail": {"app": "partner-portal", "removed": [], "restored": []}},
    {"at": "2026-11-20T00:00:00Z", "actor": "user:ratna", "what": "organization.status", "detail": {"orgId": "brantika", "previousStatus": "active", "status": "active"}},
    {"at": "2026-11-19T00:00:00Z", "actor": "system", "what": "boot", "detail": {"version": "0.2.0"}},
]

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
            catalog = [{"app": "partner-portal", "audience": "https://api.partner.example", "updatedAt": "2026-11-20T00:00:00Z", "launchUrl": None,
                        "permissions": ["partner-portal:exports:run", "partner-portal:orders:delete", "partner-portal:orders:read", "partner-portal:orders:write", "partner-portal:reports:read"]},
                       {"app": "nexus", "audience": "https://api.nexus.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": ["nexus:box:command", "nexus:box:read"]}]
            client = {"app": "partner-portal", "client_id": "54f636a2-a98d-4255-93e6-b46fe36cb892", "audience": "https://api.partner.example", "disabled": False,
                      "display_name": "Partner Portal", "scopes": ["openid", "offline_access", "profile", "email"], "machine_scopes": ["apps:register", "decisions"],
                      "grant_types": ["authorization_code", "refresh_token", "client_credentials"], "token_auth_method": "client_secret_basic",
                      "require_pkce": True, "skip_consent": True, "redirects": ["https://partner.example/auth/callback"], "has_manifest": True,
                      "registry_url": "https://partner.example/.well-known/permissions.json", "registry_hash": "9f2c1e7a4b3d" + "0" * 52,
                      "registry_fetched_at": "2026-11-20T00:00:00Z",
                      "manifest_permissions": {"orders": {"actions": ["delete", "read", "write"]}, "reports": {"actions": ["read"]}},
                      "custom_permissions": {"exports": {"actions": ["run"], "description": "Run CSV exports"}, "orders": {"actions": ["read"]}}}
            pulls, applies, patches, sign_outs, customs = [], [], [], [], []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            page.route("**/api/auth/sign-out", lambda r: (sign_outs.append(r.request.method), r.fulfill(json={"success": True})))
            fixture("**/v1/me", ME)
            fixture("**/v1/me/apps", [{"id": "nexus", "title": "Nexus", "href": "https://nexus.example"}, {"id": "warden", "title": "Warden", "href": "https://warden.example"}])
            fixture("**/v1/me/apps/overview", [{"id": "nexus", "title": "Nexus", "href": "https://nexus.example", "icon": None, "organizations": [{"id": "nusantara", "name": "Nusantara Energi"}]}])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": True, "ssoProvider": "authentik", "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/mcp/connections", [])
            fixture("**/v1/mcp/proposals", {"code": "not_found"}, 404)
            page.route("**/v1/apps", lambda r: r.fulfill(json=catalog))
            fixture("**/v1/orgs/*/ceiling", {"everything": False, "permissions": ["nexus:box:read"]})
            page.route("**/v1/orgs/*/audit**", lambda r: r.fulfill(json={"items": audit_rows(urlsplit(r.request.url).path.split("/")[3]), "next": None}))
            fixture("**/v1/audit**", {"items": SYSTEM_AUDIT, "next": None})
            page.route("**/v1/engine/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": [
                {"id": m["id"], "user_id": m["user"]["id"], "name": m["user"]["name"], "email": m["user"]["email"], "role": m["role"], "created_at": m["createdAt"]} for m in MEMBERS]}))
            fixture("**/api/auth/organization/list-roles?*", [{"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"}])

            def engine(r):
                method, path = r.request.method, urlsplit(r.request.url).path.split("/apps", 1)[1].strip("/")
                if (method, path) == ("GET", ""):
                    return r.fulfill(json={"items": [client]})
                if (method, path) == ("GET", "partner-portal"):
                    return r.fulfill(json=client)
                if (method, path) == ("GET", "partner-portal/usage"):
                    return r.fulfill(json={
                        "organizations": {"total": 1, "items": [{"id": "org-1", "slug": "nusantara", "name": "Nusantara Ops", "allowed": 2, "total": 3}]},
                        "roles": {"total": 1, "items": [{"id": "dispatcher", "name": "dispatcher", "kind": "custom", "org_id": "org-1", "org_slug": "nusantara", "org_name": "Nusantara Ops", "permissions": 1}]},
                        "people": {"total": 1, "items": [{"id": "u1", "name": "Ayu Nara", "email": "ayu@example.org", "org_name": "Nusantara Ops", "org_count": 1}]},
                    })
                body = r.request.post_data_json
                if (method, path) == ("POST", "partner-portal/pull"):
                    assert body == {}, body
                    pulls.append(body)
                    client.update(registry_hash="4be1d07c55aa" + "1" * 52, registry_fetched_at="2026-11-25T02:30:00Z",
                                  registry_error=None, registry_stale=False,
                                  registry_diff={"current_version": 8, "candidate_version": 9, "base_etag": "base-8", "display_name_changed": False, "stale": False,
                                                 "added": ["partner-portal:invoices:read"], "changed": [],
                                                 "removed": ["partner-portal:orders:delete"], "restores": []})
                    return r.fulfill(json={"ok": True, "hash": client["registry_hash"]})
                if (method, path) == ("POST", "partner-portal/pull/apply"):
                    applies.append(body)
                    assert body == {"candidate_hash": "4be1d07c55aa" + "1" * 52, "confirm_removals": ["partner-portal:orders:delete"], "base_etag": "base-8"}, body
                    catalog[0]["permissions"] = sorted([p for p in catalog[0]["permissions"] if p != "partner-portal:orders:delete"] + ["partner-portal:invoices:read"])
                    client.update(registry_diff=None,
                                  manifest_permissions={"invoices": {"actions": ["read"]}, "orders": {"actions": ["read", "write"]}, "reports": {"actions": ["read"]}})
                    return r.fulfill(json={"etag": "\"fixture\""})
                if (method, path) == ("PUT", "partner-portal/custom-permissions"):
                    customs.append(body)
                    have = {f"partner-portal:{res}:{a}" for res, p in client["custom_permissions"].items() for a in p["actions"]}
                    want = {f"partner-portal:{res}:{a}" for res, p in body["permissions"].items() for a in p["actions"]}
                    app = {f"partner-portal:{res}:{a}" for res, p in client["manifest_permissions"].items() for a in p["actions"]}
                    # exports:run is still granted by a role in this fixture, so its removal needs confirmation.
                    if "partner-portal:exports:run" in have - want - app and "partner-portal:exports:run" not in body.get("confirm_removals", []):
                        return r.fulfill(status=409, content_type="application/problem+json",
                                         body=json.dumps({"code": "removal_unconfirmed", "permissions": ["partner-portal:exports:run"]}))
                    client["custom_permissions"] = body["permissions"]
                    catalog[0]["permissions"] = sorted(app | want)
                    return r.fulfill(json={"app": "partner-portal", "permissions": sorted(app | want), "manifest_permissions": sorted(app), "custom_permissions": sorted(want)})
                if (method, path) == ("PATCH", "partner-portal"):
                    patches.append(body)
                    return r.fulfill(status=400, content_type="application/problem+json", body=json.dumps({"code": "unsafe_registry"}))
                raise AssertionError(f"unexpected engine call {method} {path}")

            page.route("**/v1/engine/apps**", engine)

            def hold(button, ms=None):
                # ConfirmButton fires after a 1.2 s press-and-hold; releasing early cancels.
                button.hover()  # waits until the button stands still
                page.mouse.down()
                if ms:
                    page.wait_for_timeout(ms)
                else:
                    expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)  # the fill goes when the hold fires, however slow the machine
                page.mouse.up()

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/synthetic-{name}-{width}-{theme}.png", animations="disabled")

            def dismiss_toasts():
                # Stacked toasts intercept pointer clicks (and cover controls on phones); close them programmatically.
                for _ in range(20):  # one may still be on its way in
                    page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                    page.wait_for_timeout(100)
                    if not page.locator("[data-slot=toast]").count():
                        break
                expect(page.locator("[data-slot=toast]")).to_have_count(0)

            def badge(perm):
                return page.get_by_role("list", name="Registered permissions").get_by_role("listitem").filter(has=page.get_by_text(perm, exact=True))

            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

            def open_sidebar():
                if phone:
                    page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                    expect(page.get_by_role("dialog", name="Sidebar")).to_be_visible()
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")  # it slides in
                return page.get_by_role("dialog", name="Sidebar") if phone else page.locator("[data-slot=app-sidebar]")

            def close_sidebar():
                if phone:
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

            def open_switcher():
                page.get_by_role("button", name=re.compile("^Switch organization")).click()

            def expect_org(name):
                expect(page.get_by_role("banner").get_by_role("button", name=f"Switch organization (current: {name})", exact=True)).to_be_visible()

            crumbs = page.get_by_role("navigation", name="Breadcrumb")

            # 1. Home with no remembered org: first membership. The sidebar holds that organization's pages, and one way
            # into the platform's and into Developer at its foot; nothing of either is mixed in.
            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="Home", exact=True)).to_be_visible()
            expect_org("Nusantara Energi")
            nav = open_sidebar()
            org_items = ["Home", "Overview", "Members", "Roles", "Audit log", "General", "Single sign-on", "Developer", "Instance settings"]  # Home leads, from the Personal group
            expect(nav.get_by_role("link")).to_have_text(org_items)
            # The version, at the foot. The build behind it is for instance admins, so here it is not a link (system suite: it is).
            built = os.environ.get("VITE_CREATED")  # the build's, when the suite runs beside it
            version = datetime.fromisoformat(built).astimezone(timezone.utc).strftime("v%Y.%m%d.%H%M") if built else "Development build"
            expect(nav.get_by_text(version, exact=True)).to_be_visible()
            if not phone:  # app, organization, breadcrumb
                spots = [page.get_by_role("button", name=re.compile("^Switch app")), page.get_by_role("button", name=re.compile("^Switch organization")), crumbs]
                spots = [s.bounding_box()["x"] for s in spots]
                assert spots == sorted(spots), spots
            expect(nav.get_by_role("link", name="Overview", exact=True)).to_have_attribute("href", "/orgs/nusantara/overview")
            expect(nav.get_by_role("link", name="Audit log", exact=True)).to_have_attribute("href", "/orgs/nusantara/audit")
            close_sidebar()
            if phone:
                for name in ("Account menu", "Switch app (current: Auth)", "Switch organization (current: Nusantara Energi)", "Toggle sidebar", "Open search"):
                    assert page.get_by_role("button", name=name, exact=True).bounding_box()["height"] >= 44, name

            # 1c. The list is the same, in the same place, on every page of the organization.
            spots = []
            for path, current in (("overview", "Overview"), ("members", "Members"), ("roles", "Roles"), ("audit", "Audit log"), ("settings", "General")):
                page.goto(origin + f"/orgs/nusantara/{path}")
                nav = open_sidebar()
                expect(nav.get_by_role("link")).to_have_text(org_items)
                expect(nav.locator("[aria-current=page]")).to_have_text([current])
                spots.append([nav.get_by_role("link", name=n, exact=True).bounding_box() for n in org_items])
                if phone:
                    assert spots[-1][0]["height"] >= 44
                close_sidebar()
            assert all(s == spots[0] for s in spots), spots

            # 1f. What the organization has is not a page of its own: the old address leads to Roles, which names the apps.
            page.goto(origin + "/orgs/nusantara/ceiling")
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            expect(page.get_by_text("This organization has Nexus.", exact=False)).to_be_visible()
            shot("org-roles")

            # 1d. Instance settings is an area of its own: other pages, no organization in the bar, and a way back to where you were.
            page.goto(origin + "/orgs/nusantara/members?from=test#kept")
            open_sidebar().get_by_role("link", name="Instance settings", exact=True).click()
            expect(page).to_have_url(origin + "/system/organizations")
            if not phone:
                expect(page.get_by_role("main")).to_be_focused()  # the link that led here went with the organization's sidebar
                # Once only: when nothing has focus later, drawing the shell again leaves it that way.
                page.evaluate("document.activeElement.blur()")
                page.keyboard.press("Control+b")
                page.keyboard.press("Control+b")
                page.wait_for_timeout(200)
                assert page.evaluate("document.activeElement === document.body")
            expect(page.get_by_role("button", name=re.compile("^Switch organization"))).to_have_count(0)
            expect(crumbs.get_by_role("listitem")).to_have_count(2)
            expect(crumbs).to_contain_text("Instance settings")
            nav = open_sidebar()
            expect(nav.get_by_role("link")).to_have_text(["Back to app", "Organizations", "Users", "Applications", "Audit log", "General"])
            shot("platform")
            nav.get_by_role("link", name="Users", exact=True).click()
            expect(page.get_by_role("navigation", name="Users pages").get_by_role("link")).to_have_text(["Users", "Sessions"])
            open_sidebar().get_by_role("link", name="Audit log", exact=True).click()
            expect(page).to_have_url(origin + "/audit")
            open_sidebar().get_by_role("link", name="Back to app", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/members?from=test#kept")
            expect_org("Nusantara Energi")

            # 1g. Developer, from the foot of the sidebar, is separate too. Back to app returns to the page it was opened from.
            page.goto(origin + "/orgs/nusantara/members?from=test#kept")
            open_sidebar().get_by_role("link", name="Developer", exact=True).click()
            expect(page).to_have_url(origin + "/dev")
            if not phone:
                expect(page.get_by_role("main")).to_be_focused()  # the link that led here went with the console's shell
            nav = open_sidebar()
            expect(nav.get_by_role("link")).to_have_text(["Back to app", "Developer tools", "Integration", "API docs"])
            shot("developer")
            nav.get_by_role("link", name="Integration", exact=True).click()
            expect(page).to_have_url(origin + "/dev/integration")
            open_sidebar().get_by_role("link", name="Back to app", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/members?from=test#kept")

            # The same from Connections, an account page that is not in every menu.
            page.route("**/v1/mcp/proposals", with_mcp := lambda r: r.fulfill(json=[]))
            page.goto(origin + "/account/connections")
            expect(page.get_by_role("heading", level=1, name="Connections", exact=True)).to_be_visible()
            page.keyboard.press("Control+k")
            page.get_by_role("dialog").get_by_role("option", name="Developer tools", exact=True).click()
            expect(page).to_have_url(origin + "/dev")
            open_sidebar().get_by_role("link", name="Back to app", exact=True).click()
            expect(page).to_have_url(origin + "/account/connections")
            page.unroute("**/v1/mcp/proposals", with_mcp)

            # 1e. Neither the breadcrumb nor Back to app leads to a page this person cannot open.
            page.route("**/v1/me", limited := lambda r: r.fulfill(json={**ME, "appRead": False, "userRead": False}))
            for path, step in (("/applications/register", "Applications"), ("/system/users/devi", "Users")):
                page.goto(origin + path)
                expect(crumbs.get_by_text(step, exact=True)).to_be_visible()
                expect(crumbs.get_by_role("link", name=step, exact=True)).to_have_count(0)
            page.keyboard.press("Control+k")
            page.get_by_role("dialog").get_by_role("option", name="Developer tools", exact=True).click()
            expect(page).to_have_url(origin + "/dev")
            expect(open_sidebar().get_by_role("link", name="Back to app", exact=True)).to_have_attribute("href", "/")
            close_sidebar()
            page.unroute("**/v1/me", limited)

            # Only local audit access: sidebar and quick search lead to the same page.
            observer = {**ORGS[1], "role": "observer", "may": ["audit:read"]}
            page.route("**/v1/me", local := lambda r: r.fulfill(json={"user": ME["user"], "orgs": [observer]}))
            page.goto(origin + "/orgs/bpp-th/overview")
            expect(open_sidebar().get_by_role("link", name="Audit log", exact=True)).to_have_attribute("href", "/orgs/bpp-th/audit")
            close_sidebar()
            page.keyboard.press("Control+k")
            page.get_by_placeholder("Jump to an organisation or page…").fill("Brantika Partners audit")
            page.get_by_role("option", name="Audit log", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/bpp-th/audit")
            page.unroute("**/v1/me", local)
            page.goto(origin + "/orgs/nusantara/overview")
            page.wait_for_function("localStorage.getItem('noov.auth.lastOrg.ratna') === 'nusantara'")

            # 1h. Nobody without platform access is offered it, and a direct link there shows none of its pages.
            page.route("**/v1/me", tenant := lambda r: r.fulfill(json={"user": ME["user"], "orgs": ORGS}))
            page.goto(origin + "/")
            nav = open_sidebar()
            expect(nav.get_by_role("link", name="Members", exact=True)).to_be_visible()
            for name in ("Instance settings", "Developer"):
                expect(nav.get_by_role("link", name=name, exact=True)).to_have_count(0)
            close_sidebar()
            page.goto(origin + "/system/users")
            expect(open_sidebar().get_by_role("link")).to_have_text(["Back to app"])
            close_sidebar()
            page.unroute("**/v1/me", tenant)
            # Part of the platform: the link opens the first page this person can read, and nothing else is offered.
            # Managing organizations without reading them opens no page at all.
            for grant, pages in (({"sessionRead": True}, ["Sessions"]), ({"orgManage": True}, [])):
                page.route("**/v1/me", partly := lambda r: r.fulfill(json={"user": ME["user"], "orgs": ORGS, **grant}))
                page.goto(origin + "/")
                nav = open_sidebar()
                expect(nav.get_by_role("link", name="Members", exact=True)).to_be_visible()
                way_in = nav.get_by_role("link", name="Instance settings", exact=True)
                expect(way_in).to_have_count(len(pages))
                if pages:
                    way_in.click()
                    expect(page).to_have_url(origin + "/system/sessions")
                    nav = open_sidebar()
                    expect(nav.get_by_role("link")).to_have_text(["Back to app", *pages])
                close_sidebar()
                page.unroute("**/v1/me", partly)
            page.goto(origin + "/")

            # 1a. A phone's bar shows the selectors without arrows. Its drawer has them in full above the pages, and a close button.
            if phone:
                toggle = page.get_by_role("button", name="Toggle sidebar", exact=True)
                expect(toggle).to_have_attribute("aria-expanded", "false")
                expect(page.get_by_role("banner").locator("svg.lucide-chevron-down").filter(visible=True)).to_have_count(0)
                drawer = open_sidebar()
                expect(drawer.get_by_role("button")).to_have_text(["Auth", "", re.compile("Nusantara Energi")])
                expect(drawer.locator("svg.lucide-chevron-down").filter(visible=True)).to_have_count(2)
                shot("drawer")
                drawer.get_by_role("button", name=re.compile("^Switch organization")).click()
                expect(page.get_by_role("combobox", name="Find organization")).to_be_visible()
                page.keyboard.press("Escape")  # closes the list, not the drawer
                expect(page.get_by_role("combobox", name="Find organization")).to_have_count(0)
                drawer.get_by_role("button", name="Close sidebar", exact=True).click()
                expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

            # 1b. App selector: this app first and marked, the others as links, and Home at the foot.
            page.get_by_role("button", name="Switch app (current: Auth)", exact=True).click()
            launcher = page.get_by_role("navigation", name="Noovoleum apps")
            expect(launcher.locator("[aria-current=true]")).to_contain_text("Auth")
            assert launcher.get_by_role("link").evaluate_all("links => links.map(l => l.getAttribute('href'))") == ["https://nexus.example", "https://warden.example"]
            expect(page.get_by_role("dialog", name="Noovoleum apps").get_by_role("link", name="Home", exact=True)).to_be_visible()  # at the foot of the selector, outside its list; the sidebar's Home is another link
            shot("app-selector")
            page.keyboard.press("Escape")
            expect(launcher).to_have_count(0)

            # 2. Switcher: search + select from a non-org page lands on that org's overview and is remembered.
            open_switcher()
            finder = page.get_by_role("combobox", name="Find organization")
            expect(finder).to_be_focused()
            expect(page.get_by_role("option")).to_have_count(2)  # organizations only, nothing of the platform
            finder.fill("bpp")  # by slug
            expect(page.get_by_role("option", name="Nusantara Energi owner", exact=True)).to_have_count(0)
            page.get_by_role("option", name="Brantika Partners member", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/bpp-th/overview")
            if not phone:  # a phone's bar has no room for a single step, which the page heading repeats
                expect(crumbs.locator("[aria-current=page]")).to_have_text("Overview")
            expect_org("Brantika Partners")
            assert page.evaluate("localStorage.getItem('noov.auth.lastOrg.ratna')") == "brantika"

            # 3. Last org survives reload and drives Home's Organization nav.
            page.goto(origin + "/")
            page.reload()
            expect(page.get_by_role("heading", name="Home", exact=True)).to_be_visible()
            expect_org("Brantika Partners")
            nav = open_sidebar()
            expect(nav.get_by_role("link", name="Overview", exact=True)).to_have_attribute("href", "/orgs/bpp-th/overview")
            close_sidebar()
            shot("home")
            # A stale or foreign remembered id falls back to the first membership.
            page.evaluate("localStorage.setItem('noov.auth.lastOrg.ratna', 'not-a-member')")
            page.reload()
            expect_org("Nusantara Energi")

            # 4. Switching keeps the current page; org overview with the switcher open.
            page.goto(origin + "/orgs/brantika/audit")
            expect(page.get_by_role("heading", name="Audit log", exact=True)).to_be_visible()
            open_switcher()
            page.get_by_role("option", name="Nusantara Energi owner", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/audit")
            page.goto(origin + "/orgs/nusantara/overview")
            expect(page.get_by_role("heading", name="Nusantara Energi", exact=True)).to_be_visible()
            open_switcher()
            expect(page.get_by_role("option", name=re.compile(r"^Nusantara Energi owner"))).to_be_visible()
            shot("org-switcher-open")
            page.keyboard.press("Escape")

            # 4b. Desktop: the sidebar collapses to icons that keep their names, and stays that way after a reload.
            if not phone:
                members = page.locator("[data-slot=app-sidebar]").get_by_role("link", name="Members", exact=True)
                members.focus()
                page.keyboard.press("Control+b")
                expect(members).to_be_focused()  # collapsing keeps your place
                page.reload()
                rail = page.locator("[data-slot=app-sidebar][data-rail]")
                assert rail.bounding_box()["width"] == 48
                rail.get_by_role("link", name="Members", exact=True).hover()
                expect(page.get_by_role("tooltip")).to_have_text("Members")
                shot("rail")
                # The button is at the foot of the sidebar, not in the bar.
                rail.get_by_role("button", name="Expand sidebar", exact=True).click()
                expect(rail).to_have_count(0)
                collapse = page.locator("[data-slot=app-sidebar]").get_by_role("button", name="Collapse sidebar", exact=True)
                assert collapse.bounding_box()["y"] > 840
                expect(collapse).to_have_text("")
                at = collapse.bounding_box()
                collapse.click()
                expect(rail).to_have_count(1)
                now = rail.get_by_role("button", name="Expand sidebar", exact=True).bounding_box()
                assert now["y"] == at["y"] and abs(now["x"] + now["width"] / 2 - at["x"] - at["width"] / 2) <= 2, (at, now)  # it stays under the pointer
                page.keyboard.press("Control+b")
                expect(rail).to_have_count(0)

            # 5. Account menu.
            page.get_by_role("button", name="Account menu", exact=True).click()
            menu = page.get_by_role("menu")
            for text in ("Ratna Wibowo", "ratna@noovoleum.example", "Instance owner"):
                expect(menu.get_by_text(text, exact=True)).to_be_visible()
            expect(menu.get_by_role("menuitem", name="Account settings")).to_be_visible()
            expect(menu.get_by_role("menuitem", name="Sign out")).to_be_visible()
            shot("account-menu")
            menu.get_by_role("menuitem", name="Account settings").click()
            expect(page).to_have_url(origin + "/account")
            expect(open_sidebar().get_by_role("link")).to_have_text(["Back to app", "General", "Security", "Devices"])
            close_sidebar()

            # 5b. No launchable app yet: the app selector is still there, with this app in it.
            page.route("**/v1/me/apps", no_apps := lambda r: r.fulfill(json=[]))
            page.goto(origin + "/")
            page.get_by_role("button", name="Switch app (current: Auth)", exact=True).click()
            expect(launcher.get_by_role("button")).to_have_count(1)
            expect(launcher.get_by_role("link")).to_have_count(0)
            page.unroute("**/v1/me/apps", no_apps)

            # 5c. An organization this person has nothing to do with is not viewed as an instance admin, and with no
            # memberships there is no selector to point at.
            for orgs in (ORGS[:1], []):
                page.route("**/v1/me", outsider := lambda r: r.fulfill(json={"user": ME["user"], "orgs": orgs}))
                page.goto(origin + "/orgs/elsewhere/overview")
                expect(page.get_by_role("heading", name="You’re not in this organization", exact=True)).to_be_visible()
                bar = page.get_by_role("banner")
                expect(bar.get_by_text("Viewing as instance admin", exact=True)).to_have_count(0)
                expect(bar.get_by_text("Not a member", exact=True)).to_have_count(len(orgs))
                expect(page.get_by_role("main").get_by_role("link", name="Home", exact=True)).to_have_count(0 if orgs else 1)
                page.unroute("**/v1/me", outsider)

            # 5d. Public developer pages do not wait for the session lookup.
            held = []
            page.route("**/v1/me", stalled := lambda r: held.append(r))
            page.goto(origin + "/dev/integration")
            expect(crumbs.locator("[aria-current=page]")).to_have_text("Integration")
            expect(page.get_by_role("main").get_by_role("heading").first).to_be_visible()
            page.get_by_role("button", name="Switch app (current: Auth)", exact=True).click()
            expect(page.get_by_role("link", name="Open the console", exact=True)).to_have_attribute("href", "/")
            page.keyboard.press("Escape")
            expect(open_sidebar().get_by_role("link", name="Back to app", exact=True)).to_have_attribute("href", "/")
            close_sidebar()
            # Skip to content moves focus and leaves the address alone.
            page.get_by_role("link", name="Skip to content", exact=True).focus()
            page.keyboard.press("Enter")
            expect(page.get_by_role("main")).to_be_focused()
            expect(page).to_have_url(origin + "/dev/integration")
            # The session arriving late adds the account and leaves the page as it was. The open document is in the address.
            guide = page.get_by_role("main").get_by_role("link", name="Consumer SDK", exact=True)
            guide.click()
            expect(page).to_have_url(origin + "/dev/integration?doc=sdk")
            expect(guide).to_have_attribute("aria-current", "page")
            for r in held:
                r.fulfill(json=ME)
            expect(page.get_by_role("button", name="Account menu", exact=True)).to_be_visible()
            expect(guide).to_have_class(re.compile("font-medium"))
            page.unroute("**/v1/me", stalled)

            # 6. Applications → OAuth tab (default; issuer, discovery and client ID together, scopes, credentials).
            page.goto(origin + "/applications/clients/partner-portal?q=part")
            tabs = page.get_by_role("navigation", name="Application sections")
            expect(tabs.get_by_role("link")).to_have_text(["OAuth", "General", "Permissions", "Agents"])
            expect(page.get_by_role("heading", name="Connection details", exact=True)).to_be_visible()
            expect(page.get_by_role("heading", name="Branding and addresses", exact=True)).to_have_count(0)
            expect(page.get_by_text(ISSUER, exact=True)).to_be_visible()
            expect(page.get_by_text(ISSUER + "/.well-known/openid-configuration", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save scopes", exact=True)).to_be_visible()
            expect(page.get_by_role("region", name="Secret and access").get_by_role("button", name="Rotate secret", exact=True)).to_be_visible()
            shot("oauth-tab")
            tabs.get_by_role("link", name="General", exact=True).click()
            expect(page).to_have_url(origin + "/applications/clients/partner-portal/general?q=part")
            expect(page.get_by_role("heading", name="Branding and addresses", exact=True)).to_be_visible()

            # 7. Permissions tab: confirm-removal flow, then a successful refetch, then unsafe_registry.
            tabs.get_by_role("link", name="Permissions", exact=True).click()
            expect(page).to_have_url(origin + "/applications/clients/partner-portal/permissions?q=part")
            perms = page.get_by_role("list", name="Registered permissions")
            expect(perms.get_by_text("orders:delete", exact=True)).to_be_visible()
            expect(page.get_by_text("sha256:9f2c1e7a4b3d", exact=True)).to_be_visible()
            expect(page.get_by_text("Optional. If the app serves")).to_be_visible()
            # Source badges: manifest only, admin custom only, both.
            for perm, source in (("orders:delete", "App"), ("exports:run", "Custom"), ("orders:read", "App + Custom"), ("reports:read", "App")):
                expect(badge(perm)).to_have_text(perm + source)
            page.get_by_role("button", name="Fetch permissions", exact=True).click()
            confirm = page.get_by_role("group", name="Staged registry update")
            expect(confirm.get_by_text("Version 8 → 9", exact=True)).to_be_visible()
            expect(confirm.get_by_text("invoices:read", exact=True)).to_be_visible()
            expect(confirm.get_by_text("orders:delete", exact=True)).to_be_visible()
            confirm.get_by_role("button", name="Remove and apply", exact=True).click()  # a click is not a hold
            page.wait_for_timeout(1400)
            assert pulls == [{}], pulls
            assert applies == [], applies
            hold(confirm.get_by_role("button", name="Remove and apply", exact=True))
            expect(confirm).to_have_count(0)
            expect(perms.get_by_text("invoices:read", exact=True)).to_be_visible()
            expect(perms.get_by_text("orders:delete", exact=True)).to_have_count(0)
            expect(page.get_by_text("sha256:4be1d07c55aa", exact=True)).to_be_visible()
            assert applies == [{"candidate_hash": "4be1d07c55aa" + "1" * 52, "confirm_removals": ["partner-portal:orders:delete"], "base_etag": "base-8"}], applies
            # The refetch kept the admin's custom permissions.
            expect(badge("exports:run")).to_have_text("exports:runCustom")
            expect(badge("invoices:read")).to_have_text("invoices:readApp")
            shot("permissions-refetched")

            # 7b. Custom permissions: validation, add, remove with the confirm step, badges.
            dismiss_toasts()
            customs_region = page.get_by_role("region", name="Custom permissions")
            custom_list = customs_region.get_by_role("list", name="Custom permissions")
            expect(custom_list.get_by_text("exports:run", exact=True)).to_be_visible()
            expect(custom_list.get_by_text("Run CSV exports", exact=True)).to_be_visible()
            customs_region.get_by_label("Resource", exact=True).fill("Orders")
            customs_region.get_by_label("Action", exact=True).fill("read")
            customs_region.get_by_role("button", name="Add", exact=True).click()
            expect(customs_region.get_by_role("alert").filter(has_text="Resource: start with a lowercase letter")).to_be_visible()
            customs_region.get_by_label("Resource", exact=True).fill("audit.logs")
            customs_region.get_by_label("Action", exact=True).fill("Export!")
            customs_region.get_by_role("button", name="Add", exact=True).click()
            expect(customs_region.get_by_role("alert").filter(has_text="Action: start with a lowercase letter")).to_be_visible()
            customs_region.get_by_label("Action", exact=True).fill("export")
            customs_region.get_by_label("Description (optional)", exact=True).fill("Download audit logs")
            customs_region.get_by_role("button", name="Add", exact=True).click()
            expect(custom_list.get_by_text("audit.logs:export", exact=True)).to_be_visible()
            expect(customs_region.get_by_text("Unsaved changes.", exact=True)).to_be_visible()
            assert customs == []
            customs_region.get_by_role("button", name="Save custom permissions", exact=True).click()
            expect(badge("audit.logs:export")).to_have_text("audit.logs:exportCustom")
            expect(customs_region.get_by_text("Unsaved changes.", exact=True)).to_have_count(0)
            assert customs[-1] == {"permissions": {"audit.logs": {"actions": ["export"], "description": "Download audit logs"},
                                                   "exports": {"actions": ["run"], "description": "Run CSV exports"}, "orders": {"actions": ["read"]}}}, customs
            dismiss_toasts()
            page.evaluate("scrollTo(0, document.documentElement.scrollHeight)")  # custom list + badges under the sticky top bar
            shot("permissions-custom")
            # Removing a custom permission a role still grants asks first, like registry removal.
            customs_region.get_by_role("button", name="Remove exports:run", exact=True).click()  # first click only arms
            expect(custom_list.get_by_text("exports:run", exact=True)).to_have_count(1)
            customs_region.get_by_role("button", name="Remove exports:run", exact=True).click()
            expect(custom_list.get_by_text("exports:run", exact=True)).to_have_count(0)
            customs_region.get_by_role("button", name="Save custom permissions", exact=True).click()
            confirm = customs_region.get_by_role("group", name="Confirm permission changes")
            expect(confirm.get_by_text("exports:run", exact=True)).to_be_visible()
            expect(page.get_by_role("group", name="Confirm permission changes")).to_have_count(1)
            expect(badge("exports:run")).to_have_text("exports:runCustom")  # nothing applied yet
            expect(customs_region.get_by_role("button", name="Save custom permissions", exact=True)).to_have_count(0)  # one way forward
            confirm.evaluate("e => e.scrollIntoView({ block: 'center' })")
            shot("permissions-confirm-removal")
            n = len(customs)
            hold(confirm.get_by_role("button", name="Remove and save", exact=True), ms=400)  # a short press is not a hold
            page.wait_for_timeout(1200)
            assert len(customs) == n, customs[n:]
            hold(confirm.get_by_role("button", name="Remove and save", exact=True))
            expect(confirm).to_have_count(0)
            expect(badge("exports:run")).to_have_count(0)
            assert customs[-2:] == [{"permissions": {"audit.logs": {"actions": ["export"], "description": "Download audit logs"}, "orders": {"actions": ["read"]}}},
                                    {"permissions": {"audit.logs": {"actions": ["export"], "description": "Download audit logs"}, "orders": {"actions": ["read"]}},
                                     "confirm_removals": ["partner-portal:exports:run"]}], customs
            # Dropping the custom copy of an app permission keeps it, now from the app only.
            dismiss_toasts()
            customs_region.get_by_role("button", name="Remove orders:read", exact=True).dblclick()
            customs_region.get_by_role("button", name="Save custom permissions", exact=True).click()
            expect(badge("orders:read")).to_have_text("orders:readApp")
            expect(customs_region.get_by_role("group", name="Confirm permission changes")).to_have_count(0)
            dismiss_toasts()
            page.get_by_role("button", name="Edit registry URL", exact=True).click()
            url = page.get_by_label("Registry URL", exact=True)
            url.fill("https://partner.example/other.json")
            page.get_by_role("button", name="Save registry URL", exact=True).click()
            expect(page.get_by_role("alert").filter(has_text="Use exactly https://<host>/.well-known/permissions.json")).to_be_visible()
            assert patches == []
            url.fill("https://unpinned.example/.well-known/permissions.json")
            page.get_by_role("button", name="Save registry URL", exact=True).click()
            expect(page.get_by_role("alert").filter(has_text="an operator must add the host’s egress pin")).to_be_visible()
            assert patches == [{"registry_url": "https://unpinned.example/.well-known/permissions.json"}]
            crumbs.get_by_role("link", name="Applications", exact=True).click()
            expect(page.get_by_role("searchbox", name="Search by app ID or client ID")).to_have_value("part")

            # 7c. Read-only (appRead without appManage): both sources and badges, no controls.
            def read_only(r):
                return r.fulfill(json={**ME, "appManage": False})
            page.route("**/v1/me", read_only)
            page.goto(origin + "/applications/clients/partner-portal/permissions")
            customs_region = page.get_by_role("region", name="Custom permissions")
            expect(customs_region.get_by_role("list", name="Custom permissions").get_by_text("audit.logs:export", exact=True)).to_be_visible()
            expect(badge("audit.logs:export")).to_have_text("audit.logs:exportCustom")
            expect(badge("orders:write")).to_have_text("orders:writeApp")
            expect(page.get_by_text("https://partner.example/.well-known/permissions.json", exact=True)).to_be_visible()
            for name in ("Add", "Remove audit.logs:export", "Save custom permissions", "Fetch permissions", "Edit registry URL"):
                expect(page.get_by_role("button", name=name, exact=True)).to_have_count(0)
            expect(page.get_by_label("Resource", exact=True)).to_have_count(0)
            page.unroute("**/v1/me", read_only)

            # 8. Org audit and System audit.
            page.goto(origin + "/orgs/nusantara/audit")
            for what in ("member.role", "invitation.create", "member.add", "role.create", "ceiling"):
                expect(page.locator(f'[data-audit-row="{what}"]:visible').first).to_be_visible()
            shot("org-audit")
            page.goto(origin + "/audit")
            expect(page.locator('[data-audit-row="register"]:visible').first).to_be_visible()
            expect(page.locator('[data-audit-row="organization.status"]:visible').first).to_be_visible()
            shot("system-audit")

            # 9. ⌘K follows the new nav; /registered-apps is gone.
            page.keyboard.press("Control+k")
            palette = page.get_by_role("dialog")
            expect(palette.get_by_role("group", name="Instance settings").get_by_role("option", name="Audit log", exact=True)).to_be_visible()
            expect(palette.get_by_role("option", name="App permissions", exact=True)).to_have_count(0)
            page.get_by_placeholder("Jump to an organisation or page…").fill("Brantika Partners audit")
            palette.get_by_role("option", name="Audit log", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/bpp-th/audit")
            assert page.evaluate("localStorage.getItem('noov.auth.lastOrg.ratna')") == "brantika"
            page.goto(origin + "/registered-apps")
            expect(page.get_by_role("heading", name="Applications", exact=True)).to_be_visible()
            assert urlsplit(page.url).path == "/applications", page.url
            assert page.locator("a[href*='registered-apps']").count() == 0

            # 9b. Developer links close the phone sidebar on navigation.
            if phone:
                for name, path in (("Developer tools", "/dev"), ("API docs", "/dev/api")):
                    page.goto(origin + "/dev/integration")
                    open_sidebar().get_by_role("link", name=name, exact=True).click()
                    expect(page).to_have_url(origin + path)
                    expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)
                page.goto(origin + "/")

            # 10. Sign out from the account menu.
            page.get_by_role("button", name="Account menu", exact=True).click()
            page.get_by_role("menuitem", name="Sign out").click()
            expect(page).to_have_url(re.compile(r"/sign-in$"))
            assert sign_outs == ["POST"], sign_outs
            assert not errors, errors
            context.close()
            print(f"PASS console-shell {width}px {theme}: app selector, org selector, breadcrumb, remembered org, account menu, nav order, OAuth/Permissions tabs, audits, redirect")
