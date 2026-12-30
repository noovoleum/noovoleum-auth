"""Exercise the built console with synthetic HTTP fixtures; no live accounts or secrets.

Covers the org/user directory (list, re-parent, detail, member roles, suspend, delete → restore via the
step-up dialog, including the organization delete/restore frames), app entitlement pulls and design polish.
"""
import base64
import hashlib
import json
import os
import re
import time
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
            authority = {"platformOwner": True, "appRead": True, "appManage": True, "settingsRead": True, "auditRead": True, "orgRead": True, "orgManage": True, "userRead": True, "sessionRead": True}
            org = {"id": "cedar", "slug": "cedar", "name": "Cedar Logistics", "role": "admin", "permissions": []}
            page.route("**/v1/me", lambda r: r.fulfill(json={"user": {"id": "actor", "name": "Ayu Nara", "email": "ayu@cedar.example", "platformAdmin": False}, "orgs": [org], **authority}))
            page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
            META = {"issuer": "https://auth.noovoleum.example", "sso": True, "ssoProvider": "authentik", "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}
            page.route("**/v1/meta", lambda r: r.fulfill(json=META))
            settings_rows = [
                {"key": "issuer", "label": "Issuer", "type": "text", "configured": "https://auth.noovoleum.example/api/auth", "effective": "https://auth.noovoleum.example/api/auth",
                 "applies": "restart", "editable": False, "pending": False, "source": "environment",
                 "note": "The issuer is part of every issued token and is read when the authorization server starts."},
                {"key": "signin.sso_email_domains", "label": "SSO email domains", "type": "domains", "configured": ["cedar.example"], "effective": ["cedar.example"],
                 "applies": "live", "editable": True, "pending": False, "source": "environment",
                 "note": "A mailbox domain on this list is offered the federated sign-in."},
            ]
            page.route("**/v1/engine/settings", lambda r: r.fulfill(json={"items": settings_rows, "readAt": "2025-01-01T00:00:00Z"}))
            # An account with no password proves an authenticator enrolment with a code mailed to its session (step-up v2).
            def send_enrol_code(route):
                # The enrolment asks for its own code: a POST whose whole body is that purpose, nothing else.
                assert route.request.method == "POST" and route.request.post_data_json == {"purpose": "enroll"}, "enrolment code request"
                route.fulfill(json={"ok": True})

            page.route("**/v1/step-up/email-code", send_enrol_code)
            page.route("**/api/auth/organization/get-full-organization?*", lambda r: r.fulfill(json={**org, "members": []}))
            page.route("**/api/auth/organization/list-roles?*", lambda r: r.fulfill(json=[]))
            apps = {name: {"app": name, "client_id": f"54f636a{i}-a98d-4255-93e6-b46fe36cb892", "audience": f"https://api.{name}.example", "disabled": name == "reporting-export", "scopes": ["openid", "offline_access", "profile", "email"], "machine_scopes": ["apps:register", "decisions"], "grant_types": ["authorization_code", "refresh_token", "client_credentials"], "token_auth_method": "client_secret_basic", "require_pkce": True, "skip_consent": True, "redirects": ["https://partner.example/auth/callback", "https://partner.example/integrations/identity/oidc/callback/long-path"]}
                    for i, name in enumerate(("dispatch-console", "inventory-sync", "partner-portal", "reporting-export"))}
            writes = []
            pending_registration = []
            register_probes = []
            flags = {"load_error": False, "uncertain": False, "rotation_refresh_status": 0, "disable_replies": [503, 409], "agent_replies": [409, 503], "hold_detail": False, "after_scope_save": None, "skip_step_up": False, "hold_patch": False, "hold_usage": False}
            parked_detail = []
            parked_patch = []
            parked_usage = []
            rotation_refreshes = []
            registry_pulls = []
            rotation_failure = {(1440, "light"): 503, (1440, "dark"): 401, (390, "light"): 403, (390, "dark"): 404}[width, theme]
            for item in apps.values():
                item["agent_clients"] = []
            apps["partner-portal"].update(display_name="Partner Portal", has_icon=True, agent_clients=[
                {"client_id": "fixture-agent-active", "name": "Fixture CLI", "redirects": ["http://127.0.0.1/callback"], "disabled": False, "created_at": "2026-11-12T10:00:00Z", "updated_at": "2026-11-12T10:00:00Z", "registered_by": "Ratna Wibowo"},
                {"client_id": "fixture-agent-old", "name": "Old editor plugin", "redirects": ["http://127.0.0.1/legacy"], "disabled": True, "created_at": "2026-11-01T10:00:00Z", "updated_at": "2026-11-24T10:00:00Z", "registered_by": None},
            ])
            apps["partner-portal"].update(display_name="Partner Portal", has_icon=True,
                registry_url="https://registry.partner.example/.well-known/permissions.json", registry_hash="a" * 64,
                registry_fetched_at="2026-12-02T08:00:00.000Z", registry_error=None, registry_stale=False, registry_diff=None,
                manifest_permissions={"box": {"actions": ["read", "write"], "description": "Operate the box"}})
            apps["inventory-sync"].update(registry_url="https://registry.inventory.example/.well-known/permissions.json",
                registry_hash="c" * 64, registry_fetched_at="2026-12-01T08:00:00.000Z", registry_error="registry_timeout", registry_stale=True, registry_diff=None)
            icon_gets = []
            png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNw0AAAAASUVORK5CYII=")
            placeholder = "DEMO ONLY — NOT A CREDENTIAL"
            rotated_placeholder = "ROTATED DEMO — NOT A CREDENTIAL"
            page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)

            def verify_copy(button, value):
                page.evaluate("navigator.clipboard.writeText('')")
                button.click()
                page.wait_for_function("async value => (await navigator.clipboard.readText()) === value", arg=value)
                page.evaluate("navigator.clipboard.writeText('')")
                assert page.evaluate("value => ![location.href, JSON.stringify(history.state), JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(s => s?.includes(value))", value)

            def hold(button):
                # ConfirmButton fires after a 1.2 s press-and-hold; releasing early cancels.
                button.hover()  # waits until the button stands still
                page.mouse.down()
                expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)  # the fill goes when the hold fires, however slow the machine
                page.mouse.up()

            def engine(r):
                method = r.request.method
                app = urlsplit(r.request.url).path.split("/apps", 1)[1].strip("/")
                if app == "partner-portal/icon" and method == "GET":
                    icon_gets.append(r.request.url)
                    return r.fulfill(body=png, content_type="image/png", headers={"cache-control": "private, no-store"})
                if app == "partner-portal/icon" and method == "PUT":
                    assert authority["appManage"]
                    writes.append((method, app, None))
                    return r.fulfill(json={"ok": True})
                if method != "GET":
                    assert authority["appManage"], "Read-only UI dispatched a write"
                    payload = r.request.post_data_json
                    writes.append((method, app, payload))
                    if method == "PATCH":
                        if not payload.get("code") and not flags["skip_step_up"]:
                            return r.fulfill(status=403, json={"code": "step_up_required"})
                        flags["skip_step_up"] = False
                        if app == "partner-portal/agent-clients/fixture-agent-created":
                            assert payload == {"name": "Noovoleum test CLI", "redirects": ["http://[::1]:4545/oauth/callback"], "method": "totp", "code": "000000"}
                            apps["partner-portal"]["agent_clients"][0]["redirects"] = payload["redirects"]
                            return r.fulfill(json={"ok": True})
                        if payload.get("code"):
                            assert payload.get("method") in ("totp", "email") and len(str(payload.get("code", ""))) == 6, payload
                        fields = {k: v for k, v in payload.items() if k not in ("method", "code")}
                        apps[app].update({k: v for k, v in fields.items() if k != "display_name"})
                        if "display_name" in fields:
                            apps[app]["display_name_override"] = fields["display_name"]
                            apps[app]["display_name"] = fields["display_name"] or ("Partner Portal" if app == "partner-portal" else app)
                        if "scopes" in fields:
                            apps[app]["scopes"] = flags["after_scope_save"] if flags["after_scope_save"] is not None else ["openid", "offline_access", *fields["scopes"]]
                            flags["after_scope_save"] = None
                        if flags["hold_patch"]:
                            flags["hold_patch"] = False
                            parked_patch.append((r, {"ok": True}))
                            return
                        return r.fulfill(json={"ok": True})
                    if app == "partner-portal/agent-clients":
                        assert method == "POST" and payload["name"] == "Noovoleum test CLI"
                        assert payload["redirects"] == ["http://127.0.0.1/callback", "http://[::1]:4545/oauth/callback"]
                        if not payload.get("code"):
                            return r.fulfill(status=403, json={"code": "step_up_required"})
                        # The first confirmed try meets a refusal of the draft itself, the second gets no answer.
                        if flags["agent_replies"]:
                            return r.fulfill(status=flags["agent_replies"].pop(0), json={"code": "resource_disabled"})
                        assert {k: v for k, v in payload.items() if k not in ("name", "redirects")} == {"method": "totp", "code": "000000"}, payload
                        created = {"client_id": "fixture-agent-created", "name": payload["name"], "redirects": payload["redirects"], "disabled": False, "created_at": "2026-11-25T10:00:00Z", "updated_at": "2026-11-25T10:00:00Z", "registered_by": "Ratna Wibowo"}
                        apps["partner-portal"]["agent_clients"].insert(0, created)
                        return r.fulfill(status=201, json={"client_id": created["client_id"], "name": created["name"], "redirects": created["redirects"]})
                    if app == "partner-portal/agent-clients/fixture-agent-created/disable":
                        assert method == "POST" and payload == {}
                        if flags["disable_replies"]:
                            status = flags["disable_replies"].pop(0)
                            return r.fulfill(status=status, json={"error": "already_disabled" if status == 409 else "unavailable"})
                        apps["partner-portal"]["agent_clients"][0]["disabled"] = True
                        return r.fulfill(json={"ok": True})
                    if app == "partner-portal/rotate-secret":
                        assert method == "POST" and not apps["partner-portal"].get("rotation_pending")
                        if not payload.get("code"):
                            return r.fulfill(status=403, json={"code": "step_up_required"})
                        assert payload == {"method": "totp", "code": "000000"}, payload
                        apps["partner-portal"]["rotation_pending"] = True
                        flags["rotation_refresh_status"] = rotation_failure
                        return r.fulfill(json={"client_secret": rotated_placeholder})
                    if app == "partner-portal/revoke-old":
                        assert method == "POST"
                        if not payload.get("code"):
                            return r.fulfill(status=403, json={"code": "step_up_required"})
                        assert payload == {"method": "totp", "code": "000000"}, payload
                        # The revoke leaves one valid secret: a refreshed view must drop the pending-rotation copy.
                        apps["partner-portal"]["rotation_pending"] = False
                        return r.fulfill(json={"ok": True})
                    if app == "partner-portal/pull":
                        assert method == "POST" and payload == {}
                        registry_pulls.append(payload)
                        n = len(registry_pulls)
                        if n == 1:
                            diff = {"current_version": 1, "candidate_version": 2, "base_etag": "base-1", "display_name_changed": False, "stale": False,
                                "added": ["partner-portal:box:export"], "changed": ["partner-portal:box:read"],
                                "changed_descriptions": [{"permission": "partner-portal:box:read", "current": "Operate the box", "candidate": "Read boxes differently"}],
                                "removed": ["partner-portal:box:write"], "restores": []}
                            digest = "b" * 64
                        elif n == 2:
                            diff = {"current_version": 2, "candidate_version": 3, "base_etag": "base-2", "display_name_changed": False, "stale": False,
                                "added": ["partner-portal:box:scan"], "changed": [], "removed": [], "restores": []}
                            digest = "d" * 64
                        elif n == 3:
                            diff = {"current_version": 3, "candidate_version": 4, "base_etag": "base-3", "display_name_changed": False, "stale": False,
                                "added": ["partner-portal:box:write"], "changed": [], "removed": [], "restores": ["partner-portal:box:write"]}
                            digest = "e" * 64
                        else:
                            # A direct manifest write landed after staging: the server reports the review as stale.
                            diff = {"current_version": 5, "candidate_version": 5, "base_etag": "base-5", "display_name_changed": True, "candidate_display_name": "Partner Portal Next", "stale": True,
                                "added": [], "changed": [], "removed": ["partner-portal:box:scan"], "restores": []}
                            digest = "f" * 64
                        apps["partner-portal"].update(registry_hash=digest, registry_error=None, registry_stale=False, registry_diff=diff)
                        return r.fulfill(json={"ok": True})
                    if app == "partner-portal/pull/apply":
                        assert method == "POST"
                        if payload["candidate_hash"] == "b" * 64:
                            assert payload == {"candidate_hash": "b" * 64, "confirm_removals": ["partner-portal:box:write"], "base_etag": "base-1"}
                            apps["partner-portal"].update(registry_diff=None,
                                manifest_permissions={"box": {"actions": ["read", "export"], "description": "Read boxes differently"}})
                        elif payload["candidate_hash"] == "d" * 64:
                            assert payload == {"candidate_hash": "d" * 64, "base_etag": "base-2"}
                            apps["partner-portal"].update(registry_diff=None,
                                manifest_permissions={"box": {"actions": ["read", "export", "scan"], "description": "Read boxes differently"}})
                        else:
                            assert payload == {"candidate_hash": "e" * 64, "confirm_restores": ["partner-portal:box:write"], "base_etag": "base-3"}
                            apps["partner-portal"].update(registry_diff=None,
                                manifest_permissions={"box": {"actions": ["read", "export", "scan", "write"], "description": "Read boxes differently"}})
                        return r.fulfill(json={"etag": "fixture-etag"})
                    if flags["uncertain"]:
                        return r.fulfill(status=503, json={"error": "fixture_unavailable"})
                    if not payload.get("code"):
                        # Held, not answered: the test asserts the in-flight guard before it lets the code prompt appear.
                        register_probes.append(r)
                        return
                    assert payload.get("method") in ("totp", "email") and len(str(payload.get("code", ""))) == 6, payload
                    fields = {k: v for k, v in payload.items() if k not in ("method", "code")}
                    apps[app] = {"app": app, "client_id": "fixture-client-id", "disabled": False, **fields}
                    result = {"app": app, "audience": fields["audience"], "client_id": "fixture-client-id", "client_secret": placeholder}
                    pending_registration.append((r, result))
                    return
                if not authority["appRead"]:
                    return r.fulfill(status=403, json={"error": "forbidden"})
                if app == "partner-portal" and (status := flags["rotation_refresh_status"]):
                    rotation_refreshes.append(status)
                    return r.fulfill(status=status, json={"error": "fixture_refresh_failure"})
                if flags["load_error"]:
                    return r.fulfill(status=503, json={"error": "fixture_unavailable"})
                if not app:
                    return r.fulfill(json={"items": list(apps.values())})
                if app.endswith("/usage"):
                    target = app[:-len("/usage")]
                    if target not in apps:
                        return r.fulfill(status=404, json={"error": "not_found"})
                    body = {}
                    if authority.get("orgRead"):
                        body["organizations"] = {"total": 2, "items": [
                            {"id": "cedar", "slug": "cedar", "name": "Cedar Logistics", "allowed": 2, "total": 2},
                            {"id": "willow", "slug": "willow", "name": "Willow Services", "allowed": 1, "total": 2},
                        ]}
                        # As the server: an app role is named only to a caller who may manage organizations.
                        roles = [
                            {"id": "dispatcher", "name": "dispatcher", "kind": "custom", "org_id": "willow", "org_slug": "willow", "org_name": "Willow Services", "permissions": 1},
                            {"id": "portal_ops", "name": "Portal operator", "kind": "template", "org_id": "cedar", "org_slug": "cedar", "org_name": "Cedar Logistics", "permissions": 2},
                        ]
                        roles = [role for role in roles if role["kind"] == "custom" or authority.get("orgManage")]
                        body["roles"] = {"total": len(roles), "items": roles}
                    if authority.get("userRead"):
                        body["people"] = {"total": 3, "items": [
                            {"id": "user-1", "name": "Nara Putri", "email": "nara@willow.example", "org_name": "Willow Services", "org_count": 2},
                            {"id": "actor", "name": "Ayu Nara", "email": "ayu@cedar.example", "org_name": "Cedar Logistics", "org_count": 1},
                        ]}
                    if flags["hold_usage"]:
                        flags["hold_usage"] = False
                        parked_usage.append((r, body))
                        return
                    return r.fulfill(json=body)
                if app == "partner-portal" and flags["hold_detail"]:
                    flags["hold_detail"] = False
                    parked_detail.append((r, dict(apps[app])))
                    return
                return r.fulfill(json=apps[app]) if app in apps else r.fulfill(status=404, json={"error": "not_found"})

            def permission_catalog(r):
                items = []
                for app in apps.values():
                    permissions = []
                    for source in ("manifest_permissions", "custom_permissions"):
                        for resource, spec in (app.get(source) or {}).items():
                            permissions.extend(f"{app['app']}:{resource}:{action}" for action in spec["actions"])
                    items.append({"app": app["app"], "audience": app["audience"], "permissions": sorted(permissions), "updatedAt": "2026-12-02T08:00:00Z"})
                return r.fulfill(json=items)

            page.route("**/v1/apps", permission_catalog)
            page.route("**/v1/orgs/*/ceiling", lambda r: r.fulfill(json={"everything": False, "permissions": []}))
            page.route("**/v1/engine/apps**", engine)

            def dismiss_toasts():
                # Toasts pause while hovered, so close them instead of waiting; on phones they cover the Credentials buttons.
                # Stacked toasts sit behind each other, so press Close programmatically rather than with the pointer.
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                expect(page.locator("[data-slot=toast]")).to_have_count(0)

            def shot(name, full=False, allow_animations=False):
                # animations="disabled" finishes running transitions but cannot finish one ui-sdk has not started yet.
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="allow" if allow_animations else "disabled", full_page=full)

            page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[{"id": "partner-portal", "title": "Partner Portal", "href": None, "icon": None, "organizations": [{"id": "cedar", "name": "Cedar Logistics"}]}]))
            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="My apps", exact=True)).to_be_visible()
            expect(page.get_by_text("No launch link", exact=True)).to_be_visible()
            shot("my-apps")
            tenant = {"id": "willow", "name": "Willow Services", "slug": "willow", "kind": "partner", "status": "active", "eligible": True, "members": [{"id": "user-1", "member_id": "member-1", "name": "Nara Putri", "email": "nara@willow.example", "role": "admin"}], "roles": ["dispatcher"]}
            deleted_org = {"id": "nusantara-retired", "name": "Nusantara Retired", "slug": "nusantara-retired", "kind": "unit", "status": "active", "deleted_at": "2026-12-02T08:00:00Z"}
            far_org = {"id": "sunda-offsite", "name": "Sunda Offsite", "slug": "sunda-offsite", "kind": "unit", "status": "active"}
            user = {"id": "user-1", "name": "Nara Putri", "email": "nara@willow.example", "suspended": False, "memberships": [{**tenant, "role": "admin"}], "apps": [], "sessions": []}
            mode = {"v": "ok"}  # ok | fail (one 500) | stall (page 2 keeps answering the same cursor)
            served = [0]  # org-list requests the mock answered
            def org_list(route):
                served[0] += 1
                query = parse_qs(urlsplit(route.request.url).query)
                if mode["v"] == "fail":
                    mode["v"] = "stall"
                    route.fulfill(status=500, json={"code": "internal"})
                    return
                if query.get("after") == ["page-2"]:
                    route.fulfill(json={"items": [far_org], "next": "page-2" if mode["v"] == "stall" else None})
                    return
                items = [tenant] + ([deleted_org] if query.get("deleted") == ["true"] else [])
                # Two pages: a parent beyond the first page must still be selectable when re-parenting.
                route.fulfill(json={"items": items, "next": None if query.get("deleted") else "page-2"})
            page.route("**/v1/engine/orgs?*", org_list)
            page.route("**/v1/engine/orgs/willow", lambda r: r.fulfill(json=tenant))
            page.route("**/v1/engine/users?*", lambda r: r.fulfill(json={"items": [user], "next": None}))
            page.route("**/v1/engine/users/user-1", lambda r: r.fulfill(json=user))
            page.goto(origin + "/system/organizations")
            expect(page.get_by_role("link", name="Nusantara Retired")).to_have_count(0)
            page.get_by_role("button", name="Show deleted", exact=True).click()
            expect(page.get_by_role("link", name="Nusantara Retired").get_by_text("Deleted", exact=True)).to_be_visible()
            page.get_by_role("button", name="Show deleted", exact=True).click()
            expect(page.get_by_role("link", name="Nusantara Retired")).to_have_count(0)
            system_scope = page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Instance settings", exact=True)
            tenant_scope = page.get_by_role("navigation", name="Breadcrumb").get_by_text("Willow Services", exact=True)
            expect(system_scope).to_be_visible()
            mode["v"] = "fail"  # the detail page's first parent-options load fails, the retry meets a stalled cursor
            page.get_by_role("link", name="Willow Services willow active").click()
            expect(tenant_scope).to_be_visible()
            expect(page.get_by_text("Could not load organizations", exact=False)).to_be_visible()
            continue_button = page.get_by_role("button", name="Continue", exact=True)
            expect(continue_button).to_be_disabled()
            shot("reparent-load-failed")
            # A cursor that keeps answering itself is a failed load, not an endless fetch: the stalled page is
            # answered once and never asked for again, and the alert stays until the operator retries.
            before = served[0]
            with page.expect_response(lambda response: "after=page-2" in response.url):
                page.get_by_role("button", name="Retry", exact=True).click()
            page.wait_for_timeout(500)
            assert served[0] == before + 2, served[0] - before  # page 1, the stalled page 2, nothing more
            expect(page.get_by_text("Could not load organizations", exact=False)).to_be_visible()
            expect(continue_button).to_be_disabled()
            mode["v"] = "ok"
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_text("Could not load organizations", exact=False)).to_have_count(0)
            expect(continue_button).to_be_enabled()
            expect(page.get_by_text("Viewing as an instance admin · not a member of this organization", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Delete organization", exact=True)).to_be_visible()
            expect(page.get_by_role("heading", name="Re-parent organization", exact=True)).to_be_visible()
            parent_select = page.get_by_label("New parent organization", exact=True)
            expect(parent_select).to_be_visible()
            expect(parent_select.locator("option", has_text="Sunda Offsite")).to_have_count(1)
            page.go_back()
            expect(system_scope).to_be_visible()
            page.go_forward()
            expect(tenant_scope).to_be_visible()
            def remove_member(route):
                assert route.request.method == "DELETE"
                tenant["members"].clear()
                route.fulfill(json={"ok": True})
            page.route("**/v1/engine/orgs/willow/members/member-1", remove_member)
            edit_roles = page.get_by_role("link", name="Edit roles of Nara Putri", exact=True)
            expect(edit_roles).to_have_attribute("href", "/orgs/willow/members/member-1")
            shot("organization-detail")
            remove = page.get_by_role("button", name="Remove member", exact=True)
            before = remove.bounding_box()
            remove.click()  # a click is not a hold
            expect(page.get_by_role("status").filter(has_text="Hold to confirm")).to_be_visible()
            assert remove.bounding_box() == before, (remove.bounding_box(), before)  # the hint never moves the target
            page.mouse.move(before["x"] + before["width"] / 2, before["y"] + before["height"] / 2)
            page.mouse.down()  # retry: pressing again clears the hint; still the same target
            expect(page.get_by_role("status").filter(has_text="Hold to confirm")).to_have_count(0)
            assert remove.bounding_box() == before, (remove.bounding_box(), before)
            page.mouse.up()
            page.wait_for_timeout(1400)
            expect(edit_roles).to_have_count(1)
            hold(page.get_by_role("button", name="Remove member", exact=True))
            expect(edit_roles).to_have_count(0)
            user["apps"] = [{"id": "dispatch-console", "title": "Dispatch Console", "href": None, "icon": "/fixture-missing.png", "organizations": []}]
            page.route("**/fixture-missing.png", lambda r: r.fulfill(status=403))
            page.goto(origin + "/system/users")
            page.get_by_role("link", name="Nara Putri nara@willow.example Active").click()
            expect(page.get_by_role("heading", name="Active sessions", exact=True)).to_be_visible()
            app_row = page.get_by_role("list", name="Accessible apps").get_by_role("listitem")
            expect(app_row.locator("svg[aria-hidden=true]")).to_be_visible()
            expect(app_row.locator("img")).to_have_count(0)
            shot("user-detail")
            # Taking access away asks nothing (CONSOLE §3): the dialog says what happens, its button sends the request with no
            # proof, and no confirmation is asked for.
            def change_status(route):
                if route.request.method == "PATCH":
                    assert route.request.post_data_json == {"suspended": True}
                    user["suspended"] = True
                    route.fulfill(json={"ok": True, "failed": 0})
                else:
                    route.fulfill(json=user)
            page.route("**/v1/engine/users/user-1", change_status)
            authority.update(userManage=True, sessionRevoke=False, mfaEnabled=True)
            page.reload()
            expect(page.get_by_role("heading", name="Nara Putri", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Suspend user", exact=True)).to_have_count(0)
            authority["sessionRevoke"] = True
            page.reload()
            page.get_by_role("button", name="Suspend user", exact=True).click()
            confirm = page.get_by_role("dialog", name="Suspend Nara Putri")
            expect(confirm.get_by_text("Blocks sign-in", exact=False)).to_be_visible()
            expect(confirm.get_by_label("Your password")).to_have_count(0)  # step-up is a code, never a password
            expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_have_count(0)  # nothing asks: the server never does for this
            expect(confirm.get_by_role("button", name="Suspend", exact=True)).to_be_visible()
            shot("suspend-confirmation")
            confirm.get_by_role("button", name="Suspend", exact=True).click()
            expect(confirm).to_have_count(0)
            expect(page.get_by_role("button", name="Reactivate user", exact=True)).to_be_visible()
            # Deleting asks: the request goes out first with no proof, the server asks, and only then does the confirmation show.
            # A confirmation that was given starts ten minutes in which the same kind of action asks nothing.
            calls, recent = [], {"until": 0}
            def lifecycle(record, verb, target, deleted_at):
                def answer(route):
                    body = route.request.post_data_json
                    record.append((verb, body))
                    if "code" not in body and time.time() >= recent["until"]:
                        return route.fulfill(status=403, json={"code": "step_up_required"})
                    if "code" in body:
                        recent["until"] = time.time() + 600
                    if verb == "delete":
                        target["deleted_at"] = deleted_at
                    else:
                        del target["deleted_at"]
                    route.fulfill(json={"ok": True})
                return answer
            page.route("**/v1/engine/users/user-1/delete", lifecycle(calls, "delete", user, "2026-12-02T09:00:00Z"))
            page.route("**/v1/engine/users/user-1/restore", lifecycle(calls, "restore", user, None))
            page.get_by_role("button", name="Delete user", exact=True).click()
            delete_confirm = page.get_by_role("dialog", name="Delete Nara Putri")
            expect(delete_confirm.get_by_text("ends every Auth session", exact=False)).to_be_visible()
            expect(delete_confirm.get_by_text("Confirm it’s you", exact=True)).to_have_count(0)  # not before the server asks
            shot("user-delete-dialog")
            delete_confirm.get_by_role("button", name="Delete", exact=True).click()
            expect(delete_confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
            shot("user-delete-confirm")
            delete_confirm.get_by_label("Authenticator code", exact=True).press_sequentially("000001")
            expect(delete_confirm).to_have_count(0)
            assert calls == [("delete", {}), ("delete", {"method": "totp", "code": "000001"})], calls
            expect(page.get_by_role("button", name="Restore user", exact=True)).to_be_visible()
            shot("user-detail-deleted")
            # Within the ten minutes, putting the user back and deleting again ask nothing: the dialog's button is all it takes.
            page.get_by_role("button", name="Restore user", exact=True).click()
            page.get_by_role("dialog", name="Restore Nara Putri").get_by_role("button", name="Restore", exact=True).click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            expect(page.get_by_role("button", name="Delete user", exact=True)).to_be_visible()
            page.get_by_role("button", name="Delete user", exact=True).click()
            delete_confirm = page.get_by_role("dialog", name="Delete Nara Putri")
            expect(delete_confirm.get_by_text("ends every Auth session", exact=False)).to_be_visible()
            shot("user-delete-again-dialog")
            delete_confirm.get_by_role("button", name="Delete", exact=True).click()
            expect(delete_confirm).to_have_count(0)
            expect(page.get_by_role("button", name="Restore user", exact=True)).to_be_visible()
            assert calls[2:] == [("restore", {}), ("delete", {})], calls  # no proof either time
            shot("user-delete-again")
            # AUTH-13 D3: the organization delete → restore dialog on the org detail page. Ten minutes have passed since the last
            # confirmation, so the delete asks; the restore right after it does not.
            recent["until"] = 0
            org_calls = []
            page.route("**/v1/engine/orgs/willow/delete", lifecycle(org_calls, "delete", tenant, "2026-12-02T10:00:00Z"))
            page.route("**/v1/engine/orgs/willow/restore", lifecycle(org_calls, "restore", tenant, None))
            page.goto(origin + "/system/organizations/willow")
            expect(page.get_by_role("heading", name="Willow Services", exact=True)).to_be_visible()
            page.get_by_role("button", name="Delete organization", exact=True).click()
            org_confirm = page.get_by_role("dialog", name="Delete Willow Services")
            expect(org_confirm.get_by_text("no longer contribute access", exact=False)).to_be_visible()
            expect(org_confirm.get_by_text("does not remove members", exact=False)).to_be_visible()
            expect(org_confirm.get_by_label("Your password")).to_have_count(0)  # step-up is a code, never a password
            shot("organization-delete-dialog")
            org_confirm.get_by_role("button", name="Delete", exact=True).click()
            org_confirm.get_by_label("Authenticator code", exact=True).press_sequentially("000002")
            expect(org_confirm).to_have_count(0)
            assert org_calls == [("delete", {}), ("delete", {"method": "totp", "code": "000002"})], org_calls
            expect(page.get_by_text("partner · Deleted", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Restore organization", exact=True)).to_be_visible()
            shot("organization-detail-deleted")
            page.get_by_role("button", name="Restore organization", exact=True).click()
            restore_confirm = page.get_by_role("dialog", name="Restore Willow Services")
            expect(restore_confirm.get_by_text("Restores this organization", exact=False)).to_be_visible()
            shot("organization-restore-dialog")
            restore_confirm.get_by_role("button", name="Restore", exact=True).click()
            expect(restore_confirm).to_have_count(0)
            expect(page.get_by_text("partner · active", exact=False)).to_be_visible()
            expect(page.get_by_role("button", name="Delete organization", exact=True)).to_be_visible()
            assert org_calls[-1] == ("restore", {}), org_calls  # the confirmation just given still stands
            shot("organization-detail-restored")
            authority["mfaEnabled"] = False  # the enrolment form below needs an account without an authenticator
            # A failed Google/Microsoft link lands back here with ?error=…; the page says so.
            page.goto(origin + "/account/security?error=account_already_linked_to_different_user")
            expect(page.get_by_text("already linked to another Noovoleum user", exact=False)).to_be_visible()
            page.goto(origin + "/account/security?error=email_does_not_match")
            expect(page.get_by_text("Linking didn't finish", exact=False)).to_be_visible()
            page.goto(origin + "/account/security?error=unable_to_link_account")
            expect(page.get_by_text("didn't confirm your email address as verified", exact=False)).to_be_visible()
            expect(page.get_by_text("Use an account with the same email address", exact=False)).to_have_count(0)
            page.goto(origin + "/account/security")
            expect(page.get_by_role("heading", name="Security", exact=True)).to_be_visible()
            expect(page.get_by_text("Linking didn't finish", exact=False)).to_have_count(0)
            setup = page.get_by_role("button", name="Set up authenticator", exact=True)
            expect(setup).to_be_enabled()
            # SSO is linked from here too: one row for the configured staff IdP, here on an explicit match of this account's
            # own domain, not only on the open list. Link goes to that provider with this page as the way back, and the row
            # reads Linked once the account holds the provider.
            page.route("**/v1/meta", lambda r: r.fulfill(json={**META, "ssoDomains": ["cedar.example"]}))
            page.reload()  # the page reads the domains when it loads
            expect(setup).to_be_enabled()
            links = []
            page.route("**/api/auth/link-social", lambda r: (links.append(r.request.post_data_json), r.fulfill(json={"url": origin + "/provider/sso"})))
            page.route("**/provider/sso", lambda r: r.fulfill(body="<title>At the provider</title>", content_type="text/html"))
            sso_row = page.get_by_role("listitem").filter(has=page.get_by_text("SSO", exact=True))
            shot("account-security-sso")
            sso_row.get_by_role("button", name="Link", exact=True).click()
            expect(page).to_have_url(origin + "/provider/sso")
            assert links == [{"provider": "authentik", "callbackURL": "/account/security", "errorCallbackURL": "/account/security"}], links
            page.route("**/api/auth/list-accounts", lambda r: r.fulfill(json=[{"id": "acc-sso", "providerId": "authentik"}]))  # the row needs the account's id to offer Unlink
            page.goto(origin + "/account/security")
            expect(sso_row.get_by_text("Linked", exact=True)).to_be_visible()
            expect(sso_row.get_by_role("button", name="Link", exact=True)).to_have_count(0)
            expect(sso_row.get_by_role("button", name="Unlink SSO", exact=True)).to_be_visible()  # the same row template as Google and Microsoft
            shot("account-security-sso-linked")
            # The row follows the sign-in button's rule: an address outside the configured SSO domains is not offered a link.
            page.unroute("**/api/auth/list-accounts")
            page.route("**/api/auth/list-accounts", lambda r: r.fulfill(json=[]))
            page.unroute("**/v1/meta")
            page.route("**/v1/meta", lambda r: r.fulfill(json={**META, "ssoDomains": ["noovoleum.example"]}))
            page.reload()
            expect(page.get_by_role("button", name="Set up authenticator", exact=True)).to_be_enabled()
            expect(page.get_by_role("button", name="Link", exact=True)).to_have_count(0)  # the only Link here was the SSO row's
            expect(sso_row).to_have_count(0)
            # A link that already exists stays listed there, whatever the domains say now, so it can be unlinked.
            page.unroute("**/api/auth/list-accounts")
            page.route("**/api/auth/list-accounts", lambda r: r.fulfill(json=[{"id": "acc-sso", "providerId": "authentik"}]))
            page.reload()
            expect(sso_row.get_by_role("button", name="Unlink SSO", exact=True)).to_be_visible()
            expect(sso_row.get_by_role("button", name="Link", exact=True)).to_have_count(0)
            shot("account-security-sso-linked-outside-domain")
            page.unroute("**/v1/meta")
            page.route("**/v1/meta", lambda r: r.fulfill(json=META))
            page.unroute("**/api/auth/list-accounts")  # the enrolment below again sees an account that answers nothing
            page.unroute("**/api/auth/link-social")
            page.goto(origin + "/account/security")
            # This fixture account has no local password (/api/auth/list-accounts answers nothing): none is asked.
            expect(page.get_by_label("Your password", exact=True)).to_have_count(0)
            # It proves the enrolment with a code mailed to this session instead (x-auth-enroll-code on both steps).
            expect(page.get_by_text("We’ll email a code to ayu@cedar.example")).to_be_visible()
            shot("account-security")
            page.get_by_role("button", name="Send code", exact=True).click()
            expect(page.get_by_text("Code sent to ayu@cedar.example")).to_be_visible()
            fixture_codes = ["DEMO RECOVERY CODE — NOT A CREDENTIAL"]
            binding = hashlib.sha256(json.dumps(fixture_codes, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
            enables = []
            mailed_code = "530918"

            def enable(route):
                enables.append((route.request.post_data_json, route.request.headers.get("x-auth-enroll-code")))
                route.fulfill(json={"method": "totp", "totpURI": "otpauth://totp/Fixture?secret=NOT-A-CREDENTIAL", "backupCodes": fixture_codes})

            page.route("**/api/auth/two-factor/enable", enable)
            for status, confirmed in [(409, False), (200, False), (200, True)]:
                def verify_enrollment(route):
                    assert route.request.headers.get("x-auth-enrollment") == binding, "Enrollment binding missing or incorrect"
                    assert route.request.headers.get("x-auth-enroll-code") == mailed_code, "Emailed enrolment code missing on the confirm step"
                    route.fulfill(status=status, json={}, headers={"x-auth-enrollment-confirmed": "true"} if confirmed else {})
                page.route("**/api/auth/two-factor/verify-totp", verify_enrollment)
                expect(setup).to_be_enabled()
                # The mailed code is entered again for each attempt: the server spends it on the step that confirms the
                # enrolment, before the authenticator is written. The sixth digit submits.
                page.get_by_label("Email code", exact=True).press_sequentially(mailed_code)
                expect(page.get_by_label("Setup key", exact=True)).to_have_value("NOT-A-CREDENTIAL")
                page.get_by_label("Authenticator code", exact=True).fill("000000")
                expect(page.get_by_text(fixture_codes[0], exact=True)).to_have_count(0)
                page.get_by_role("button", name="Verify setup", exact=True).click()
                if confirmed:
                    expect(page.get_by_text(fixture_codes[0], exact=True)).to_be_visible()
                    shot("account-security-confirmed")
                    page.get_by_role("button", name="Done", exact=True).click()
                    expect(page.get_by_role("heading", name="My apps", exact=True)).to_be_visible()
                    expect(page.get_by_text(fixture_codes[0], exact=True)).to_have_count(0)
                else:
                    expect(page.get_by_role("alert").filter(has_text="Could not confirm these backup codes")).to_be_visible()
                    expect(page.get_by_text(fixture_codes[0], exact=True)).to_have_count(0)
                    shot("account-security-unconfirmed")
                page.unroute("**/api/auth/two-factor/verify-totp", verify_enrollment)
            assert enables == [({}, mailed_code)] * 3, enables  # an account with no local password enrols with the mailed code
            authority["mfaEnabled"] = True  # the operator just completed authenticator enrolment above
            page.goto(origin + "/applications")
            expect(page.get_by_role("heading", name="Applications", exact=True)).to_be_visible()
            expect(page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Instance settings", exact=True)).to_be_visible()
            partner = page.get_by_role("link", name="Partner Portal", exact=True)
            expect(partner).to_be_visible()
            expect(page.get_by_text("Disabled", exact=True)).to_have_count(1)
            expect(page.get_by_text("Registry error", exact=True)).to_have_count(1)
            expect(page.get_by_text("Registry stale", exact=True)).to_have_count(1)
            page.get_by_role("button", name="Account menu", exact=True).click()
            expect(page.get_by_role("menu").get_by_text("Instance owner", exact=True)).to_be_visible()
            page.keyboard.press("Escape")
            expect(page.get_by_role("menu")).to_have_count(0)
            shot("applications")
            search = page.get_by_role("searchbox", name="Search by app ID or client ID")
            search.fill("absent")
            expect(page.get_by_role("heading", name="No matching applications", exact=True)).to_be_visible()
            clear_search = page.get_by_role("button", name="Clear search", exact=True)
            expect(clear_search).to_be_visible()
            if width < 800:
                assert clear_search.bounding_box()["height"] >= 44
            clear_search.click()
            expect(partner).to_be_visible()
            search.fill("54f636a2")
            expect(partner).to_be_visible()
            expect(page.get_by_role("link", name="inventory-sync", exact=True)).to_have_count(0)
            partner.click()
            expect(page.get_by_role("heading", name="Partner Portal", exact=True)).to_be_visible()
            expect(page.get_by_text("Client secret", exact=True)).to_be_visible()
            expect(page.get_by_text(placeholder, exact=True)).to_have_count(0)
            app_tabs = page.get_by_role("navigation", name="Application sections")
            expect(app_tabs.get_by_role("link")).to_have_count(4)

            def check_facts_and_tabs(expected_audience, expected_address=None):
                facts = page.get_by_role("region", name="Application facts")
                expect(facts).to_be_visible()
                expect(facts.get_by_text("partner-portal", exact=True)).to_be_visible()
                expect(facts.get_by_text(apps["partner-portal"]["client_id"], exact=True)).to_be_visible()
                expect(facts.get_by_role("button", name="Copy client ID", exact=True)).to_be_visible()
                expect(facts.get_by_text("Enabled", exact=True)).to_be_visible()
                expect(facts.get_by_text(expected_audience, exact=True)).to_be_visible()
                if expected_address:
                    expect(facts.get_by_text(expected_address, exact=True)).to_be_visible()
                # No scrollbar on the tab selector at either 390 or 1440; on desktop all tabs fit without horizontal scroll.
                tab_metrics = app_tabs.evaluate("el => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, sb: getComputedStyle(el).scrollbarWidth })")
                assert tab_metrics["sh"] <= tab_metrics["ch"], tab_metrics
                assert tab_metrics["sb"] == "none", tab_metrics
                if width >= 1024:
                    assert tab_metrics["sw"] <= tab_metrics["cw"], tab_metrics
                facts_box = facts.bounding_box()
                tabs_box = app_tabs.bounding_box()
                assert facts_box and tabs_box
                if width >= 1024:
                    assert facts_box["x"] >= tabs_box["x"] + tabs_box["width"] - 2, (facts_box, tabs_box)
                else:
                    assert facts_box["y"] + facts_box["height"] <= tabs_box["y"] + 2, (facts_box, tabs_box)

            check_facts_and_tabs("https://api.partner-portal.example")
            # OAuth tab is the default: Connection details shows Client ID, Issuer and Discovery URL together.
            conn = page.get_by_role("region", name="Connection details")
            expect(conn).to_be_visible()
            expect(conn.get_by_text(apps["partner-portal"]["client_id"], exact=True)).to_be_visible()
            expect(conn.get_by_text(META["issuer"], exact=True)).to_be_visible()
            expect(conn.get_by_text(META["issuer"] + "/.well-known/openid-configuration", exact=True)).to_be_visible()
            verify_copy(page.get_by_role("region", name="Application facts").get_by_role("button", name="Copy client ID", exact=True), apps["partner-portal"]["client_id"])
            dismiss_toasts()
            verify_copy(conn.get_by_role("button", name="Copy all (.env)", exact=True),
                        f"AUTH_CLIENT_ID={apps['partner-portal']['client_id']}\nAUTH_ISSUER={META['issuer']}\nAUTH_DISCOVERY_URL={META['issuer']}/.well-known/openid-configuration")
            dismiss_toasts()
            behavior = page.get_by_role("region", name="Client behavior (read-only)")
            expect(behavior.get_by_text("authorization_code", exact=True)).to_be_visible()
            expect(behavior.get_by_text("client_secret_basic", exact=True)).to_be_visible()
            expect(behavior.get_by_text("PKCE S256", exact=True)).to_be_visible()
            # Where it is used in the side pane: orgs, roles and people with links to their pages.
            used = page.get_by_role("region", name="Where it is used")
            expect(used).to_be_visible()
            expect(used.get_by_role("button", name="Organizations with Partner Portal 2", exact=True)).to_be_visible()
            expect(used.get_by_role("button", name="Roles granting Partner Portal 2", exact=True)).to_be_visible()
            expect(used.get_by_role("button", name="People with access 3", exact=True)).to_be_visible()
            used.get_by_role("button", name="Organizations with Partner Portal 2", exact=True).click()
            org_dialog = page.get_by_role("dialog", name="Organizations with Partner Portal (2)")
            expect(org_dialog.get_by_role("link", name="Open", exact=True).first).to_have_attribute("href", "/system/organizations/cedar/apps")
            page.keyboard.press("Escape")
            expect(org_dialog).to_have_count(0)
            used.get_by_role("button", name="Roles granting Partner Portal 2", exact=True).click()
            role_dialog = page.get_by_role("dialog", name="Roles granting Partner Portal (2)")
            expect(role_dialog.get_by_role("link", name="Open", exact=True).first).to_have_attribute("href", "/orgs/willow/roles/dispatcher?tab=permissions")
            # An app role outside the platform organization has no page of its own: named, without a link.
            expect(role_dialog.get_by_text("Portal operator", exact=True)).to_be_visible()
            expect(role_dialog.get_by_role("link", name="Open", exact=True)).to_have_count(1)
            page.keyboard.press("Escape")
            expect(role_dialog).to_have_count(0)
            used.get_by_role("button", name="People with access 3", exact=True).click()
            people_dialog = page.get_by_role("dialog", name="People with access (3)")
            expect(people_dialog.get_by_role("link", name="Open", exact=True).first).to_have_attribute("href", "/system/users/user-1")
            expect(people_dialog.get_by_text("Showing 2 of 3 people with access.", exact=True)).to_be_visible()
            page.keyboard.press("Escape")
            expect(people_dialog).to_have_count(0)
            shot("client-management", full=True)
            # General tab: branding, launch URL, API audience and icon.
            app_tabs.get_by_role("link", name="General", exact=True).click()
            expect(page.get_by_role("heading", name="Branding and addresses", exact=True)).to_be_visible()
            check_facts_and_tabs("https://api.partner-portal.example")
            aud_input = page.get_by_label("API audience", exact=True)
            expect(aud_input).to_have_value("https://api.partner-portal.example")
            expect(page.get_by_text("Changing it breaks tokens and agent clients issued for the old audience; re-provision agent clients after.", exact=False)).to_be_visible()
            expect(page.get_by_text("until they expire (5 min).", exact=False)).to_be_visible()
            if width == 1440 and theme == "light":
                page.unroute("**/v1/meta")
                page.route("**/v1/meta", lambda r: r.fulfill(json={**META, "accessTokenTtlSeconds": 600}))
                page.reload()
                expect(page.get_by_text("until they expire (10 min).", exact=False)).to_be_visible()
                page.unroute("**/v1/meta")
                page.route("**/v1/meta", lambda r: r.fulfill(status=503, json={"error": "unavailable"}))
                page.reload()
                expect(page.get_by_text("stay valid until they expire.", exact=False)).to_be_visible()
                expect(page.get_by_text("5 min", exact=False)).to_have_count(0)
                page.unroute("**/v1/meta")
                page.route("**/v1/meta", lambda r: r.fulfill(json=META))
                page.reload()
                expect(page.get_by_text("until they expire (5 min).", exact=False)).to_be_visible()
            save_changes = page.get_by_role("button", name="Save changes", exact=True)
            if width < 800:
                assert aud_input.bounding_box()["height"] >= 44
                assert save_changes.bounding_box()["height"] >= 44
            aud_input.fill("https://api.partner-portal.noovoleum.example")
            save_changes = page.get_by_role("button", name="Save changes", exact=True)
            save_changes.scroll_into_view_if_needed()
            n = len(writes)
            aud_btn_before = save_changes.bounding_box()
            save_changes.click()  # changing the audience requires a full hold
            expect(page.get_by_role("status").filter(has_text="Hold to confirm")).to_be_visible()
            assert save_changes.bounding_box() == aud_btn_before, (save_changes.bounding_box(), aud_btn_before)
            page.wait_for_timeout(1400)
            assert len(writes) == n, writes[n:]
            aud_input.press("Enter")
            page.wait_for_timeout(150)
            assert len(writes) == n, writes[n:]
            hold(save_changes)
            step_up = page.get_by_role("dialog", name="Change API audience for Partner Portal")
            expect(step_up).to_be_visible()
            expect(step_up.get_by_role("button", name="Change", exact=True)).to_be_visible()
            page.wait_for_function("el => parseFloat(getComputedStyle(el).opacity) > 0.99 && !el.getAnimations({subtree: true}).some(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)", arg=step_up.element_handle())
            shot("app-audience-step-up", allow_animations=True)
            step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(step_up).to_have_count(0)
            expect(page.get_by_text("https://api.partner-portal.noovoleum.example", exact=True)).to_be_visible()
            assert writes[-2] == ("PATCH", "partner-portal", {"audience": "https://api.partner-portal.noovoleum.example"}), writes[-2]
            assert writes[-1] == ("PATCH", "partner-portal", {"audience": "https://api.partner-portal.noovoleum.example", "method": "totp", "code": "000000"}), writes[-1]
            dismiss_toasts()
            shot("app-audience")
            # Editing another general field (launch URL) keeps plain click (no hold), omits untouched audience (M1), and still steps up (B1).
            page.get_by_label("Environment address (Launch URL)", exact=True).fill("https://portal.partner.example")
            page.get_by_role("button", name="Save changes", exact=True).click()
            launch_step_up = page.get_by_role("dialog", name="Update Partner Portal")
            expect(launch_step_up).to_be_visible()
            launch_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(launch_step_up).to_have_count(0)
            assert writes[-2] == ("PATCH", "partner-portal", {"launch_url": "https://portal.partner.example"}), writes[-2]
            assert writes[-1] == ("PATCH", "partner-portal", {"launch_url": "https://portal.partner.example", "method": "totp", "code": "000000"}), writes[-1]
            dismiss_toasts()
            check_facts_and_tabs("https://api.partner-portal.noovoleum.example", "portal.partner.example")
            page.get_by_role("button", name="Upload icon", exact=True).scroll_into_view_if_needed()
            shot("client-branding")
            icon_input = page.get_by_label("App icon", exact=True)
            icon = page.get_by_role("region", name="Branding and addresses").locator("img")
            old_src = icon.get_attribute("src")
            icon_input.set_input_files({"name": "fixture.png", "mimeType": "image/png", "buffer": png})
            page.get_by_role("button", name="Upload icon", exact=True).click()
            expect(icon).not_to_have_attribute("src", old_src)
            page.wait_for_function("src => [...document.images].some(img => img.getAttribute('src') !== src && img.getAttribute('src')?.startsWith(src) && img.complete && img.naturalWidth > 0)", arg=old_src)
            assert len(set(icon_gets)) == 2
            dismiss_toasts()
            # Scopes, redirect URIs and credentials live on the OAuth tab.
            app_tabs.get_by_role("link", name="OAuth", exact=True).click()
            expect(page.get_by_role("heading", name="Connection details", exact=True)).to_be_visible()
            page.get_by_role("checkbox", name="Email address (email)", exact=True).uncheck()
            page.get_by_role("button", name="Save scopes", exact=True).click()
            scopes_step_up = page.get_by_role("dialog", name="Update user scopes for Partner Portal")
            expect(scopes_step_up).to_be_visible()
            scopes_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(scopes_step_up).to_have_count(0)
            expect(behavior.get_by_text("Sign-in identity, session renewal, and name and picture", exact=True)).to_be_visible()
            assert writes[-1] == ("PATCH", "partner-portal", {"scopes": ["profile"], "method": "totp", "code": "000000"})
            # On phones the "Application updated" toast sits over Secret and access below.
            dismiss_toasts()
            credentials = page.get_by_role("region", name="Secret and access")
            credentials.get_by_role("button", name="Rotate secret", exact=True).click()
            confirmation = credentials.get_by_role("group", name="Confirm credential change")
            expect(confirmation.get_by_text("The previous secret stays active", exact=False)).to_be_visible()
            detail_url = origin + "/v1/engine/apps/partner-portal"
            held_reads = []

            def hold_detail(route):
                held_reads.append(route)

            reconnect = """async () => {
              dispatchEvent(new Event('offline'))
              dispatchEvent(new Event('online'))
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
            }"""
            page.route(detail_url, hold_detail)
            with page.expect_request(detail_url):
                page.evaluate(reconnect)
            # The request event can come before the route handler has recorded it.
            for _ in range(50):
                if held_reads:
                    break
                page.wait_for_timeout(100)
            assert len(held_reads) == 1, f"Reconnect must start one independent detail read before rotation, not {len(held_reads)}"
            hold(credentials.get_by_role("button", name="Confirm", exact=True))
            rotate_step_up = page.get_by_role("dialog", name="Rotate the secret for Partner Portal")
            expect(rotate_step_up).to_be_visible()
            shot("app-rotate-step-up", allow_animations=True)
            rotate_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(rotate_step_up).to_have_count(0)
            expect(credentials.get_by_text(rotated_placeholder, exact=True)).to_be_visible()
            assert writes[-2] == ("POST", "partner-portal/rotate-secret", {}), writes[-2]
            assert writes[-1] == ("POST", "partner-portal/rotate-secret", {"method": "totp", "code": "000000"}), writes[-1]
            held_reads[0].fulfill(status=403, json={"error": "fixture_late_read"})
            page.evaluate(reconnect)
            assert len(held_reads) == 1, "Reconnect started a detail read during the secret handoff"
            page.unroute(detail_url, hold_detail)
            verify_copy(credentials.get_by_role("button", name="Copy secret", exact=True), rotated_placeholder)
            expect(page.get_by_role("button", name="Save scopes", exact=True)).to_be_disabled()
            credentials.scroll_into_view_if_needed()
            shot("rotation-copy")
            assert not rotation_refreshes, "Client detail refreshed before Copy/Done finished"
            dismiss_toasts()
            credentials.get_by_role("button", name="Done", exact=True).click()
            expect(page.get_by_text(rotated_placeholder, exact=True)).to_have_count(0)
            assert [action for _, action, _ in writes if action.endswith(('/rotate-secret', '/revoke-old'))] == ["partner-portal/rotate-secret", "partner-portal/rotate-secret"]
            if rotation_failure == 503:
                warning = page.get_by_role("alert").filter(has_text="Could not refresh this application.")
                expect(warning).to_be_visible()
                expect(credentials.get_by_text("Rotation status could not be refreshed.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Save scopes", exact=True)).to_be_disabled()
                flags["rotation_refresh_status"] = 0
                warning.get_by_role("button", name="Retry", exact=True).click()
                expect(warning).to_have_count(0)
            else:
                message = "Application not found." if rotation_failure == 404 else "You don’t have permission to view applications."
                expect(page.get_by_role("alert").filter(has_text=message)).to_be_visible()
                expect(credentials).to_have_count(0)
                flags["rotation_refresh_status"] = 0
                page.reload()
            assert rotation_refreshes == [rotation_failure]
            expect(credentials.get_by_role("button", name="Revoke previous secret", exact=True)).to_be_visible()
            credentials.get_by_role("button", name="Revoke previous secret", exact=True).click()
            revoke_confirm = credentials.get_by_role("group", name="Confirm credential change")
            expect(revoke_confirm.get_by_text("Integrations still using it will stop authenticating.", exact=False)).to_be_visible()
            hold(revoke_confirm.get_by_role("button", name="Confirm", exact=True))
            revoke_step_up = page.get_by_role("dialog", name="Revoke the previous secret for Partner Portal")
            expect(revoke_step_up).to_be_visible()
            shot("app-revoke-step-up", allow_animations=True)
            revoke_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(revoke_step_up).to_have_count(0)
            expect(page.get_by_label("Notifications").get_by_text("Previous secret revoked", exact=True)).to_be_visible()
            assert writes[-2] == ("POST", "partner-portal/revoke-old", {}), writes[-2]
            assert writes[-1] == ("POST", "partner-portal/revoke-old", {"method": "totp", "code": "000000"}), writes[-1]
            # The refresh after the revoke must land: one valid secret left, so the pending-rotation copy is gone.
            expect(credentials.get_by_text("No rotation in progress.", exact=False)).to_be_visible()
            dismiss_toasts()
            # Redirect URIs now live on the OAuth tab; old /oauth and /redirects addresses redirect here.
            edit = page.get_by_role("button", name="Edit redirect URIs", exact=True)
            edit.scroll_into_view_if_needed()
            expect(edit).to_be_visible()
            if width < 800:
                assert edit.bounding_box()["height"] >= 44
            shot("redirects")
            edit.click()
            # Adding only: a plain click saves.
            page.get_by_label("Allowed callback URLs (one per line)", exact=True).fill("https://partner.example/auth/callback\nhttps://partner.example/integrations/identity/oidc/callback/long-path\nhttps://partner.example/extra")
            page.get_by_role("button", name="Save redirects", exact=True).click()
            redir_step_up = page.get_by_role("dialog", name="Update redirect URIs for Partner Portal")
            expect(redir_step_up).to_be_visible()
            redir_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(redir_step_up).to_have_count(0)
            expect(page.get_by_text("https://partner.example/extra", exact=True)).to_be_visible()
            assert writes[-1][2]["redirects"][-1] == "https://partner.example/extra", writes[-1]
            assert writes[-1][2]["method"] == "totp" and writes[-1][2]["code"] == "000000", writes[-1]
            edit.click()
            # Replacing drops saved URIs: a click does nothing (the form refuses a plain submit too); only a full hold saves.
            n = len(writes)
            page.get_by_label("Allowed callback URLs (one per line)", exact=True).fill("https://partner.example/new/callback")
            page.get_by_role("button", name="Save redirects", exact=True).click()
            page.wait_for_timeout(1400)
            assert len(writes) == n, writes[n:]
            hold(page.get_by_role("button", name="Save redirects", exact=True))
            expect(redir_step_up).to_be_visible()
            redir_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(redir_step_up).to_have_count(0)
            expect(page.get_by_text("https://partner.example/new/callback", exact=True)).to_be_visible()
            assert writes[-1] == ("PATCH", "partner-portal", {"redirects": ["https://partner.example/new/callback"], "method": "totp", "code": "000000"})
            # Old addresses redirect to the merged OAuth tab while keeping ?q=.
            page.goto(origin + "/applications/clients/partner-portal/oauth?q=54f636a2")
            expect(page).to_have_url(origin + "/applications/clients/partner-portal?q=54f636a2")
            expect(page.get_by_role("heading", name="Connection details", exact=True)).to_be_visible()
            page.goto(origin + "/applications/clients/partner-portal/redirects?q=54f636a2")
            expect(page).to_have_url(origin + "/applications/clients/partner-portal?q=54f636a2#redirects")
            expect(page.get_by_role("heading", name="Redirect URIs", exact=True)).to_be_in_viewport()
            expect(page.get_by_text("https://partner.example/new/callback", exact=True)).to_be_visible()
            # An unsaved redirect draft and unsaved scope ticks survive a change of tab, then Discard drops them.
            edit.click()
            redirect_box = page.get_by_label("Allowed callback URLs (one per line)", exact=True)
            redirect_box.fill("https://partner.example/new/callback\nhttps://partner.example/draft-extra")
            email_tick = page.get_by_role("checkbox", name="Email address (email)", exact=True)
            email_tick.check()
            expect(page.get_by_role("button", name="Save scopes", exact=True)).to_be_enabled()
            tabs_nav = page.get_by_role("navigation", name="Application sections")
            dismiss_toasts()
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            expect(page).to_have_url(origin + "/applications/clients/partner-portal/general?q=54f636a2")
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            expect(redirect_box).to_have_value("https://partner.example/new/callback\nhttps://partner.example/draft-extra")
            expect(email_tick).to_be_checked()
            page.get_by_role("button", name="Cancel", exact=True).click()
            page.get_by_role("button", name="Discard", exact=True).click()
            expect(email_tick).not_to_be_checked()
            expect(page.get_by_role("button", name="Save scopes", exact=True)).to_be_disabled()
            # B3: a delayed detail read after a tab change disables Save redirects until the latest saved list lands;
            # if someone else added an address meanwhile, the page warns above the field and saving needs the hold.
            edit.click()
            redirect_box.fill("https://partner.example/new/callback\nhttps://partner.example/draft-b")
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            expect(page).to_have_url(origin + "/applications/clients/partner-portal/general?q=54f636a2")
            apps["partner-portal"]["redirects"] = ["https://partner.example/new/callback", "https://partner.example/other-c"]
            flags["hold_detail"] = True
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            for _ in range(100):
                if parked_detail:
                    break
                page.wait_for_timeout(50)
            assert parked_detail, "delayed detail GET was never asked for"
            save_redirects_btn = page.get_by_role("button", name="Save redirects", exact=True)
            expect(save_redirects_btn).to_be_disabled()
            req_d, body_d = parked_detail.pop(0)
            req_d.fulfill(json=body_d)
            drift_notice = page.get_by_role("status").filter(has_text="The saved redirect URIs changed while you were editing.")
            expect(drift_notice).to_be_visible()
            expect(drift_notice).to_contain_text("Added: https://partner.example/other-c")
            expect(save_redirects_btn).to_be_enabled()
            n_writes = len(writes)
            save_redirects_btn.click()  # plain click must not remove other-c without the hold
            page.wait_for_timeout(1400)
            assert len(writes) == n_writes, writes[n_writes:]
            page.get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_text("https://partner.example/other-c", exact=True)).to_be_visible()
            # Reordering alone does not trigger the drift notice.
            edit.click()
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            apps["partner-portal"]["redirects"] = ["https://partner.example/other-c", "https://partner.example/new/callback"]
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            expect(page.get_by_role("button", name="Save redirects", exact=True)).to_be_enabled()
            expect(drift_notice).to_have_count(0)
            page.get_by_role("button", name="Cancel", exact=True).click()
            apps["partner-portal"]["redirects"] = ["https://partner.example/new/callback"]
            # S5 + round 3: delayed detail GET after tab change disables Save scopes (button and Enter) and the PATCH
            # sent once settled omits the externally removed profile; ticks equal to saved clear across other tabs too;
            # saving scopes clears picks; waiting confirmations retire if saved values change on reconnect; a late
            # direct PATCH for app A never clears drafts on app B.
            profile_tick = page.get_by_role("checkbox", name="Name and picture (profile)", exact=True)
            save_scopes_btn = page.get_by_role("button", name="Save scopes", exact=True)
            email_tick.check()
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access"]  # external editor removed profile
            flags["hold_detail"] = True
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            for _ in range(100):
                if parked_detail:
                    break
                page.wait_for_timeout(50)
            assert parked_detail, "delayed detail GET for scopes was never asked for"
            expect(save_scopes_btn).to_be_disabled()
            n_writes = len(writes)
            email_tick.evaluate("el => el.closest('form').requestSubmit()")  # as Enter does, past the button
            page.wait_for_timeout(200)
            assert len(writes) == n_writes, writes[n_writes:]
            req_d, body_d = parked_detail.pop(0)
            req_d.fulfill(json=body_d)
            expect(profile_tick).not_to_be_checked()  # untouched tick followed saved value
            expect(email_tick).to_be_checked()  # touched tick kept its draft
            expect(save_scopes_btn).to_be_enabled()
            save_scopes_btn.click()
            scope_step_up = page.get_by_role("dialog", name="Update user scopes for Partner Portal")
            expect(scope_step_up).to_be_visible()
            assert writes[-1] == ("PATCH", "partner-portal", {"scopes": ["email"]}), writes[-1]  # profile omitted
            scope_step_up.get_by_role("button", name="Cancel", exact=True).click()
            expect(scope_step_up).to_have_count(0)
            email_tick.uncheck()  # back to saved -> clears picks
            expect(save_scopes_btn).to_be_disabled()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "email"]  # external editor turned on email
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            expect(email_tick).to_be_checked()  # followed saved because cleared picks were gone
            # Saved value changes to my tick while on General and back while on Permissions: no unsaved change on OAuth.
            profile_tick.check()
            expect(save_scopes_btn).to_be_enabled()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "profile", "email"]
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            expect(page.get_by_role("heading", name="Branding and addresses", exact=True)).to_be_visible()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "email"]
            tabs_nav.get_by_role("link", name="Permissions", exact=True).click()
            expect(page.get_by_role("heading", name="Permission source", exact=True)).to_be_visible()
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            expect(profile_tick).not_to_be_checked()
            expect(save_scopes_btn).to_be_disabled()
            # Saving scopes with step-up confirmation clears picks even if the post-save refresh already differs, and
            # even if the details are in long before the rest of that refresh: no part of what was sent stays behind.
            profile_tick.check()
            email_tick.uncheck()
            flags["after_scope_save"] = ["openid", "offline_access", "profile", "email"]
            save_scopes_btn.click()
            expect(scope_step_up).to_be_visible()
            flags["hold_usage"] = True
            with page.expect_response(lambda r: r.request.method == "GET" and urlsplit(r.url).path == "/v1/engine/apps/partner-portal"):
                scope_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            for _ in range(100):
                if parked_usage:
                    break
                page.wait_for_timeout(50)
            assert parked_usage, "usage was not read again after the save"
            page.wait_for_timeout(300)  # the new details are drawn while the usage is still out
            req_u, body_u = parked_usage.pop(0)
            req_u.fulfill(json=body_u)
            expect(scope_step_up).to_have_count(0)
            dismiss_toasts()
            expect(profile_tick).to_be_checked()
            expect(email_tick).to_be_checked()  # saved picks were cleared on save, so they do not override the refreshed value
            expect(save_scopes_btn).to_be_disabled()
            # Waiting confirmation retires if saved redirects change on reconnect: old action is not sent, draft stays, hold needed.
            edit.click()
            redirect_box.fill("https://partner.example/new/callback\nhttps://partner.example/my-b")
            save_redirects_btn.click()
            expect(redir_step_up).to_be_visible()
            apps["partner-portal"]["redirects"] = ["https://partner.example/new/callback", "https://partner.example/other-c"]
            # A proof that arrives in the very moment the changed list is drawn: the form is sent as soon as it is enabled again.
            flags["hold_detail"] = True
            page.context.set_offline(True)
            page.context.set_offline(False)
            for _ in range(100):
                if parked_detail:
                    break
                page.wait_for_timeout(50)
            assert parked_detail, "the details were not read again on reconnect"
            update_btn = redir_step_up.get_by_role("button", name="Update", exact=True)
            expect(update_btn).to_be_disabled()
            update_btn.evaluate("""el => {
                window.enabledAgain = 0
                new MutationObserver(() => {
                    if (el.disabled) return
                    window.enabledAgain++
                    el.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
                }).observe(el, { attributes: true, attributeFilter: ["disabled"] })
            }""")
            n_writes = len(writes)
            req_d, body_d = parked_detail.pop(0)
            req_d.fulfill(json=body_d)
            expect(redir_step_up).to_have_count(0)
            assert page.evaluate("window.enabledAgain") == 0, "the confirmation could be sent again after the list had changed"
            assert len(writes) == n_writes, writes[n_writes:]
            expect(page.get_by_text("The saved redirect URIs changed while you were confirming. Check them and save again.", exact=True)).to_be_visible()
            expect(redirect_box).to_have_value("https://partner.example/new/callback\nhttps://partner.example/my-b")
            n_writes = len(writes)
            save_redirects_btn.click()  # removing other-c now requires the hold
            page.wait_for_timeout(1400)
            assert len(writes) == n_writes, writes[n_writes:]
            page.get_by_role("button", name="Cancel", exact=True).click()
            apps["partner-portal"]["redirects"] = ["https://partner.example/new/callback"]
            # Same for scopes: waiting confirmation retires if saved scopes change on reconnect.
            email_tick.uncheck()
            save_scopes_btn.click()
            expect(scope_step_up).to_be_visible()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "email"]  # external editor dropped profile
            page.context.set_offline(True)
            page.context.set_offline(False)
            expect(scope_step_up).to_have_count(0)
            expect(page.get_by_text("The saved user scopes changed while you were confirming. Check them and save again.", exact=True)).to_be_visible()
            expect(email_tick).not_to_be_checked()
            expect(profile_tick).not_to_be_checked()
            page.get_by_role("button", name="Discard", exact=True).click()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "profile", "email"]
            # Cross-app late direct PATCH: A's PATCH held (no confirmation), edit redirects + scope on B, release A -> B's drafts stay.
            edit.click()
            redirect_box.fill("https://partner.example/new/callback\nhttps://partner.example/late-a")
            flags["skip_step_up"] = True
            flags["hold_patch"] = True
            save_redirects_btn.click()
            for _ in range(100):
                if parked_patch:
                    break
                page.wait_for_timeout(50)
            assert parked_patch, "held direct PATCH for A was never sent"
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Applications", exact=True).click()
            expect(page).to_have_url(re.compile(r"/applications(\?|$)"))
            search.fill("")
            page.get_by_role("link", name="dispatch-console", exact=True).click()
            expect(page.get_by_role("heading", name="dispatch-console", exact=True)).to_be_visible()
            edit.click()
            redirect_box.fill("https://partner.example/b-draft")
            email_tick.uncheck()
            expect(save_scopes_btn).to_be_enabled()
            req_p, body_p = parked_patch.pop(0)
            req_p.fulfill(json=body_p)
            page.wait_for_timeout(300)
            expect(redirect_box).to_have_value("https://partner.example/b-draft")
            expect(email_tick).not_to_be_checked()
            expect(save_scopes_btn).to_be_enabled()
            page.get_by_role("button", name="Cancel", exact=True).click()
            page.get_by_role("button", name="Discard", exact=True).click()
            dismiss_toasts()
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Applications", exact=True).click()
            search.fill("54f636a2")
            apps["partner-portal"]["redirects"] = ["https://partner.example/new/callback"]
            page.get_by_role("link", name=re.compile("^Partner Portal")).click()
            # Leaving the app drops both drafts immediately.
            edit.click()
            redirect_box.fill("https://partner.example/new/callback\nhttps://partner.example/should-clear")
            email_tick.uncheck()
            expect(save_scopes_btn).to_be_enabled()
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Applications", exact=True).click()
            expect(page).to_have_url(re.compile(r"/applications(\?|$)"))
            page.get_by_role("link", name=re.compile("^Partner Portal")).click()
            expect(edit).to_be_visible()  # redirect draft gone
            expect(email_tick).to_be_checked()  # scope draft gone
            expect(save_scopes_btn).to_be_disabled()
            apps["partner-portal"]["scopes"] = ["openid", "offline_access", "profile"]
            tabs_nav.get_by_role("link", name="General", exact=True).click()
            tabs_nav.get_by_role("link", name="OAuth", exact=True).click()
            expect(email_tick).not_to_be_checked()
            page.get_by_role("navigation", name="Application sections").get_by_role("link", name="Permissions", exact=True).click()
            expect(page.get_by_role("heading", name="Permission source", exact=True)).to_be_visible()
            check_facts_and_tabs("https://api.partner-portal.noovoleum.example", "portal.partner.example")
            fetch_permissions = page.get_by_role("button", name="Fetch permissions", exact=True)
            expect(fetch_permissions).to_be_visible()
            fetch_permissions.click()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("Version 1 → 2", exact=True)).to_be_visible()
            expect(staged.get_by_text("Added", exact=True)).to_be_visible()
            expect(staged.get_by_text("Changed", exact=True)).to_be_visible()
            expect(staged.get_by_text("Removed", exact=True)).to_be_visible()
            expect(staged.get_by_text("box:export", exact=True)).to_be_visible()
            expect(staged.get_by_text("box:read", exact=True)).to_be_visible()
            expect(staged.get_by_text("box:write", exact=True)).to_be_visible()
            expect(staged.get_by_text("Operate the box →", exact=False)).to_be_visible()
            expect(staged.get_by_text("Read boxes differently", exact=True)).to_be_visible()
            dismiss_toasts()
            shot("registry-staged-diff", full=True)
            apply_update = staged.get_by_role("button", name="Remove and apply", exact=True)
            write_count = len(writes)
            apply_update.click()  # a click is not the removal confirmation
            page.wait_for_timeout(1400)
            assert len(writes) == write_count, writes[write_count:]
            hold(apply_update)
            expect(staged).to_have_count(0)
            expect(page.get_by_role("list", name="Registered permissions").get_by_text("box:export", exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "partner-portal/pull/apply", {"candidate_hash": "b" * 64, "confirm_removals": ["partner-portal:box:write"], "base_etag": "base-1"})
            dismiss_toasts()
            shot("registry-applied", full=True)

            # Add-only apply is a plain click and needs no removal/restore confirmation.
            fetch_permissions.click()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("Version 2 → 3", exact=True)).to_be_visible()
            expect(staged.get_by_text("box:scan", exact=True)).to_be_visible()
            expect(staged.get_by_text("Removed", exact=True)).to_have_count(0)
            staged.get_by_role("button", name="Apply update", exact=True).click()
            expect(staged).to_have_count(0)
            expect(page.get_by_role("list", name="Registered permissions").get_by_text("box:scan", exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "partner-portal/pull/apply", {"candidate_hash": "d" * 64, "base_etag": "base-2"})
            dismiss_toasts()

            # Restore-only apply is explicit but not destructive; it sends the reviewed restore list.
            fetch_permissions.click()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("Version 3 → 4", exact=True)).to_be_visible()
            expect(staged.get_by_text("Restores previously removed permissions")).to_be_visible()
            staged.get_by_role("button", name="Restore and apply", exact=True).click()
            expect(staged).to_have_count(0)
            expect(page.get_by_role("list", name="Registered permissions").get_by_text("box:write", exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "partner-portal/pull/apply", {"candidate_hash": "e" * 64, "confirm_restores": ["partner-portal:box:write"], "base_etag": "base-3"})
            dismiss_toasts()

            # A stale staging base hides every apply control and says to pull again.
            fetch_permissions.click()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("The live permissions changed since this update was fetched. Pull again to review it.", exact=True)).to_be_visible()
            expect(staged.get_by_text("The app display name changes to “Partner Portal Next” when applied.", exact=True)).to_be_visible()
            for label in ("Apply update", "Remove and apply", "Restore and apply"):
                expect(staged.get_by_role("button", name=label, exact=True)).to_have_count(0)
            dismiss_toasts()
            shot("registry-stale-base", full=True)
            # r3 R4: a version-only candidate (no permission or name change) is still a reviewable update with Apply.
            apps["partner-portal"]["registry_diff"] = {"current_version": 4, "candidate_version": 5, "base_etag": "base-4", "display_name_changed": False, "stale": False,
                "added": [], "changed": [], "removed": [], "restores": []}
            page.reload()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("Version 4 → 5", exact=True)).to_be_visible()
            expect(staged.get_by_role("button", name="Apply update", exact=True)).to_be_visible()
            shot("registry-version-only", full=True)
            # Reset to a reviewable diff for the read-only checks below.
            apps["partner-portal"]["registry_diff"] = {"current_version": 4, "candidate_version": 5, "base_etag": "base-4", "display_name_changed": False, "stale": False,
                "added": ["partner-portal:box:audit"], "changed": [], "removed": ["partner-portal:box:scan"], "restores": []}
            page.get_by_role("navigation", name="Application sections").get_by_role("link", name="Agents", exact=True).click()
            expect(page.get_by_role("heading", name="Agent clients", exact=True)).to_be_visible()
            check_facts_and_tabs("https://api.partner-portal.noovoleum.example", "portal.partner.example")
            page.wait_for_function("() => { const el = document.querySelector('nav[aria-label=\"Application sections\"] [aria-current=page]'); if (!el) return false; const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth }")
            expect(page.get_by_text("Public client, PKCE required, no secret", exact=False)).to_be_visible()
            expect(page.get_by_text("No machine scopes or sensitive-action approval", exact=False)).to_be_visible()
            # #76: "by <display name>"; a registrant who is gone (null) shows no "by".
            expect(page.get_by_text("by Ratna Wibowo", exact=False).first).to_be_visible()
            expect(page.get_by_text("Old editor plugin", exact=True).locator("xpath=..")).not_to_contain_text(" by ")
            shot("agent-clients")
            page.get_by_role("button", name="Register agent client", exact=True).click()
            page.get_by_label("Name", exact=True).fill("Noovoleum test CLI")
            page.get_by_label("Redirect URIs", exact=True).fill("http://127.0.0.1/callback\nhttp://[::1]:4545/oauth/callback")
            expect(page.get_by_text("any port is allowed and everything else must match exactly", exact=False)).to_be_visible()
            shot("agent-register")
            page.get_by_role("button", name="Register agent client", exact=True).click()
            agent_step_up = page.get_by_role("dialog", name="Register Noovoleum test CLI")
            expect(agent_step_up.get_by_text("Creates an agent client for Partner Portal.", exact=True)).to_be_visible()
            shot("agent-register-step-up", allow_animations=True)
            # Cancel writes nothing and keeps the draft; so does a refusal of the draft after the confirmation.
            agent_step_up.get_by_role("button", name="Cancel", exact=True).click()
            expect(agent_step_up).to_have_count(0)
            expect(page.get_by_label("Name", exact=True)).to_have_value("Noovoleum test CLI")
            page.get_by_role("button", name="Register agent client", exact=True).click()
            agent_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(agent_step_up).to_have_count(0)
            expect(page.get_by_role("alert").filter(has_text="Check the name and redirect URIs")).to_be_visible()
            expect(page.get_by_label("Name", exact=True)).to_have_value("Noovoleum test CLI")
            page.get_by_role("button", name="Register agent client", exact=True).click()
            agent_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(agent_step_up).to_have_count(0)
            expect(page.get_by_role("alert").filter(has_text="Look in the list before you try again")).to_be_visible()
            page.get_by_role("button", name="Register agent client", exact=True).click()
            agent_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(page.get_by_role("heading", name="Agent client registered", exact=True)).to_be_visible()
            expect(page.get_by_text("There is no secret to copy.", exact=False)).to_be_visible()
            verify_copy(page.get_by_role("button", name="Copy agent client ID", exact=True), "fixture-agent-created")
            shot("agent-registered")
            page.get_by_role("button", name="Done", exact=True).click()
            created_row = page.get_by_role("list", name="Agent clients").get_by_role("listitem").filter(has_text="Noovoleum test CLI")
            expect(created_row.get_by_text("Enabled", exact=True)).to_be_visible()
            expect(created_row.get_by_text("by Ratna Wibowo", exact=False)).to_be_visible()
            created_row.get_by_role("button", name="Edit", exact=True).click()
            expect(page.get_by_role("heading", name="Edit Noovoleum test CLI", exact=True)).to_be_visible()
            page.get_by_label("Redirect URIs", exact=True).fill("http://[::1]:4545/oauth/callback")
            shot("agent-edit")
            n = len(writes)
            save_agent = page.get_by_role("button", name="Save agent client", exact=True)
            save_agent.click()
            page.wait_for_timeout(1400)
            assert len(writes) == n, writes[n:]
            page.get_by_label("Name", exact=True).press("Enter")
            page.wait_for_timeout(150)
            assert len(writes) == n, writes[n:]
            hold(save_agent)
            save_step_up = page.get_by_role("dialog", name="Save Noovoleum test CLI")
            shot("agent-save-step-up", allow_animations=True)
            save_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            expect(page.get_by_role("heading", name="Edit Noovoleum test CLI", exact=True)).to_have_count(0)
            expect(created_row.get_by_text("1 redirect", exact=False)).to_be_visible()
            created_row.get_by_role("button", name="Disable…", exact=True).click()
            disable_dialog = page.locator('[role="alertdialog"], [role="dialog"]').filter(has_text="within 5 minutes")
            expect(disable_dialog.get_by_text("within 5 minutes", exact=False)).to_be_visible()
            expect(disable_dialog.get_by_text("can't be undone", exact=False)).to_be_visible()
            page.wait_for_function("el => parseFloat(getComputedStyle(el).opacity) > 0.99 && !el.getAnimations({subtree: true}).some(a => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity)", arg=disable_dialog.element_handle())
            box = disable_dialog.bounding_box()
            assert box and box["y"] >= 0 and box["y"] + box["height"] <= 900
            shot("agent-disable-dialog", allow_animations=True)
            confirm = disable_dialog.get_by_role("button", name="Confirm", exact=True)
            expect(confirm).to_be_disabled()
            n = len(writes)
            confirm.evaluate("button => button.click()")
            page.wait_for_timeout(150)
            assert len(writes) == n, writes[n:]
            expect(disable_dialog.get_by_role("heading", name="Disable Noovoleum test CLI permanently?", exact=True)).to_be_visible()
            if width < 800:
                for control in [disable_dialog.locator("input"), confirm, disable_dialog.get_by_role("button", name="Cancel", exact=True)]:
                    assert control.bounding_box()["height"] >= 44, control
            disable_dialog.locator("input").fill("Noovoleum test CLI")
            confirm.click()
            # A 503 keeps the dialog open with the error inside it, and Cancel stays usable.
            expect(disable_dialog.get_by_role("alert")).to_contain_text("Could not disable this agent client")
            expect(disable_dialog.get_by_role("button", name="Cancel", exact=True)).to_be_enabled()
            shot("agent-disable-error")
            confirm.click()
            # The fixture's next 409 means the row is already disabled/gone server-side: the UI refetches and closes instead of sticking.
            expect(disable_dialog).to_have_count(0)
            expect(created_row.get_by_text("Enabled", exact=True)).to_be_visible()
            created_row.get_by_role("button", name="Disable…", exact=True).click()
            disable_dialog = page.locator('[role="alertdialog"], [role="dialog"]').filter(has_text="within 5 minutes")
            disable_dialog.locator("input").fill("Noovoleum test CLI")
            disable_dialog.get_by_role("button", name="Confirm", exact=True).click()
            expect(created_row.get_by_text("Disabled", exact=True)).to_be_visible()
            draft = {"name": "Noovoleum test CLI", "redirects": ["http://127.0.0.1/callback", "http://[::1]:4545/oauth/callback"]}
            saved, proof = {**draft, "redirects": ["http://[::1]:4545/oauth/callback"]}, {"method": "totp", "code": "000000"}
            create, change = "partner-portal/agent-clients", "partner-portal/agent-clients/fixture-agent-created"
            # Asked without a confirmation, cancelled; asked and refused; asked and no answer; asked and created. Then one edit, and disabling without one.
            assert [w for w in writes if w[1].startswith(create)] == [
                ("POST", create, draft), *[("POST", create, draft), ("POST", create, {**draft, **proof})] * 3,
                ("PATCH", change, saved), ("PATCH", change, {**saved, **proof}), *[("POST", f"{change}/disable", {})] * 3], writes
            shot("agent-disabled")
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Applications", exact=True).click()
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
            expect(page.locator("[data-slot=toast-title]").get_by_text("Wait for registration to finish so you can copy the client secret.")).to_be_visible()
            assert page.evaluate("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))")
            register_probes.pop().fulfill(status=403, json={"code": "step_up_required"})
            register_step_up = page.get_by_role("dialog", name="Register sample-oauth")
            expect(register_step_up).to_be_visible()
            shot("register-step-up", allow_animations=True)
            with page.expect_request(lambda r: r.method == "POST" and r.url.endswith("/apps/sample-oauth")):
                register_step_up.get_by_label("Authenticator code", exact=True).press_sequentially("000000")
            for _ in range(50):  # the request is announced just before its handler above holds it
                if pending_registration:
                    break
                page.wait_for_timeout(100)
            route, result = pending_registration.pop()
            route.fulfill(status=201, json=result)
            expect(register_step_up).to_have_count(0)
            expect(page.get_by_text("It won’t be shown again.", exact=True)).to_be_visible()
            expect(page.get_by_text(placeholder, exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "sample-oauth", {"audience": "https://api.onboarding.example", "redirects": ["https://sample.example/callback"], "method": "totp", "code": "000000"})
            verify_copy(page.get_by_role("button", name="Copy client secret", exact=True), placeholder)
            shot("registered")
            page.get_by_role("link", name="Open client", exact=True).click()
            expect(page.get_by_role("heading", name="sample-oauth", exact=True)).to_be_visible()
            expect(page.get_by_text(placeholder, exact=True)).to_have_count(0)
            page.goto(origin + "/orgs/cedar/members")
            expect(page.get_by_role("button", name="Switch organization (current: Cedar Logistics)", exact=True)).to_be_visible()
            expect(page.get_by_text("Your organization role: Admin", exact=True)).to_be_visible()
            shot("members")
            page.keyboard.press("Control+k")
            page.get_by_placeholder("Jump to an organisation or page…").fill("Roles")
            page.get_by_role("group", name="Cedar Logistics").get_by_role("option", name="Roles", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/cedar/roles")
            page.goto(origin + "/system/settings")
            expect(page.get_by_role("heading", name="Security policy", exact=True)).to_be_visible()
            # The issuer row is visible in this viewport's layout only: configured + effective, not the hidden layout's copies.
            expect(page.get_by_text("https://auth.noovoleum.example/api/auth", exact=True).filter(visible=True)).to_have_count(2)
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
                    # Applications belong to the platform, so there is no organization to switch here.
                    expect(page.get_by_role("button", name="Switch organization", exact=False)).to_have_count(0)
                    page.get_by_role("link", name="Back to app", exact=True).click()
                    expect(page).to_have_url(origin + "/")  # opened directly, so there is no page to go back to
                    page.get_by_role("button", name="Switch organization", exact=False).click()
                    page.get_by_role("option", name="Cedar Logistics admin", exact=True).click()
                    expect(page.get_by_role("button", name="Switch organization (current: Cedar Logistics)", exact=True)).to_be_visible()
            empty_apps = lambda r: r.fulfill(json={"items": []})
            page.route("**/v1/engine/apps", empty_apps)
            page.goto(origin + "/applications")
            expect(page.get_by_role("heading", name="No applications registered yet", exact=True)).to_be_visible()
            register_empty = page.get_by_role("link", name="Register application", exact=True)
            expect(register_empty).to_be_visible()
            expect(register_empty).to_have_attribute("href", "/applications/register?q=")
            if width < 800:
                assert register_empty.bounding_box()["height"] >= 44
            page.unroute("**/v1/engine/apps", empty_apps)
            empty_my_apps = lambda r: r.fulfill(json=[])
            page.route("**/v1/me/apps/overview", empty_my_apps)
            page.goto(origin + "/")
            expect(page.get_by_role("heading", name="No accessible apps yet", exact=True)).to_be_visible()
            view_org = page.get_by_role("link", name="View organization", exact=True)
            expect(view_org).to_be_visible()
            view_org.click()
            expect(page.get_by_role("heading", name="Cedar Logistics", exact=True)).to_be_visible()
            page.unroute("**/v1/me/apps/overview", empty_my_apps)
            empty_orgs = lambda r: r.fulfill(json={"items": [], "next": None})
            page.route("**/v1/engine/orgs?*", empty_orgs)
            page.goto(origin + "/system/organizations")
            expect(page.get_by_role("heading", name="No organizations yet", exact=True)).to_be_visible()
            create_org = page.get_by_role("button", name="Create organization", exact=True)
            expect(create_org).to_be_visible()
            create_org.click()
            expect(page.get_by_label("Organization name", exact=True)).to_be_visible()
            page.unroute("**/v1/engine/orgs?*", empty_orgs)
            authority.update(platformOwner=False, appManage=False)
            # Fresh pending rotation for the read-only visit: its two-secrets copy must come from current state.
            apps["partner-portal"]["rotation_pending"] = True
            page.goto(origin + "/applications")
            expect(partner).to_be_visible()
            expect(page.get_by_role("link", name="Register application", exact=True)).to_have_count(0)
            expect(page.get_by_text("Instance owner", exact=True)).to_have_count(0)
            shot("applications-viewer")
            page.goto(origin + "/applications/clients/partner-portal")
            expect(page.get_by_text("https://api.partner-portal.noovoleum.example", exact=True)).to_be_visible()
            expect(credentials.get_by_text("Two secrets are currently valid.", exact=False)).to_be_visible()
            for label in ("Rotate secret", "Revoke previous secret", "Copy secret"):
                expect(credentials.get_by_role("button", name=label, exact=True)).to_have_count(0)
            expect(credentials.get_by_text(rotated_placeholder, exact=True)).to_have_count(0)
            expect(page.get_by_text("https://partner.example/new/callback", exact=True)).to_be_visible()
            expect(edit).to_have_count(0)
            # Where it is used respects each right individually: orgs+roles need orgRead, people needs userRead.
            authority.update(orgRead=True, userRead=False)
            page.reload()
            expect(used.get_by_role("button", name="Organizations with Partner Portal 2", exact=True)).to_be_visible()
            expect(used.get_by_role("button", name="Roles granting Partner Portal 2", exact=True)).to_be_visible()
            expect(used.get_by_role("button", name="People with access", exact=False)).to_have_count(0)
            # An app role of the platform organization links to its page; without the right to manage it is not named at all.
            org["pinned"] = True
            page.reload()
            used.get_by_role("button", name="Roles granting Partner Portal 2", exact=True).click()
            expect(role_dialog.get_by_role("link", name="Open", exact=True).nth(1)).to_have_attribute("href", "/orgs/cedar/roles/portal_ops?tab=permissions")
            expect(role_dialog.get_by_text("App roles are not listed", exact=False)).to_have_count(0)
            page.keyboard.press("Escape")
            del org["pinned"]
            authority["orgManage"] = False
            page.reload()
            used.get_by_role("button", name="Roles granting Partner Portal 1", exact=True).click()
            custom_only = page.get_by_role("dialog", name="Roles granting Partner Portal (1)")
            expect(custom_only.get_by_text("App roles are not listed", exact=False)).to_be_visible()
            expect(custom_only.get_by_text("dispatcher", exact=True)).to_be_visible()
            expect(custom_only.get_by_text("Portal operator", exact=True)).to_have_count(0)
            page.keyboard.press("Escape")
            authority["orgManage"] = True
            authority.update(orgRead=False, userRead=True)
            page.reload()
            expect(used.get_by_role("button", name="People with access 3", exact=True)).to_be_visible()
            expect(used.get_by_role("button", name="Organizations with Partner Portal", exact=False)).to_have_count(0)
            expect(used.get_by_role("button", name="Roles granting Partner Portal", exact=False)).to_have_count(0)
            authority.update(orgRead=False, userRead=False)
            page.reload()
            expect(page.get_by_role("heading", name="Partner Portal", exact=True)).to_be_visible()
            expect(used).to_have_count(0)
            authority.update(orgRead=True, userRead=True)
            page.goto(origin + "/applications/clients/partner-portal/general")
            expect(page.get_by_text("https://api.partner-portal.noovoleum.example", exact=True)).to_be_visible()
            expect(page.get_by_label("API audience", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Save changes", exact=True)).to_have_count(0)
            # A reader sees the staged diff but no fetch or apply controls.
            page.get_by_role("navigation", name="Application sections").get_by_role("link", name="Permissions", exact=True).click()
            staged = page.get_by_role("group", name="Staged registry update")
            expect(staged.get_by_text("Version 4 → 5", exact=True)).to_be_visible()
            expect(staged.get_by_text("box:audit", exact=True)).to_be_visible()
            for label in ("Apply update", "Remove and apply", "Restore and apply"):
                expect(page.get_by_role("button", name=label, exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Fetch permissions", exact=True)).to_have_count(0)
            shot("registry-reader", full=True)
            page.goto(origin + "/applications/register")
            expect(page.get_by_text("You don’t have permission to register applications.")).to_be_visible()
            authority.update(appRead=False, settingsRead=False, userRead=False, orgRead=False, orgManage=False, auditRead=False, devDesignRead=True)
            page.route("**/v1/developer/design/**", lambda r: r.fulfill(path=web.parent / "developer/design" / ("design.html" if urlsplit(r.request.url).path.endswith("/index.html") else urlsplit(r.request.url).path.split("/design/", 1)[1])))
            page.goto(origin + "/dev/design-system#query-boundary")
            board = page.locator("design-playground")
            expect(board.get_by_text("With TanStack Query — useQuery", exact=True)).to_be_visible(timeout=30_000)  # a large page, slow on a loaded machine
            query_table = board.get_by_role("table").first
            expect(query_table.get_by_role("row").nth(1)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Playground controls overflow the page"
            board.get_by_role("button", name="empty", exact=True).first.click()
            expect(board.get_by_text("No members yet", exact=True)).to_be_visible()
            board.get_by_role("button", name="success", exact=True).first.click()
            expect(query_table.get_by_role("row").nth(1)).to_be_visible()
            if width < 768:
                page.get_by_role("button", name="Toggle sidebar", exact=True).click()
            expect(page.get_by_role("link", name="Integration", exact=True)).to_be_visible()  # the sidebar is really open
            expect(page.get_by_role("link", name="Internal docs", exact=True)).to_have_count(0)
            if width < 768:
                page.keyboard.press("Escape")
                expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)
            shot("design-playground")
            # The board is part of the page: its last section is reachable at every width and linkable from the console URL.
            if width < 1024:
                page.get_by_role("button", name="Sections, current: Query states & boundary", exact=True).click()
            page.get_by_role("navigation", name="Design sections").get_by_role("button", name="Charts", exact=True).click()
            expect(page).to_have_url(origin + "/dev/design-system#charts")
            expect(page.get_by_role("heading", name="Charts", exact=True)).to_be_visible()
            expect(page.get_by_role("dialog")).to_have_count(0)
            # A second visit must mount again: the bundle's module only runs once per document.
            page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Developer", exact=True).click()
            expect(board).to_have_count(0)
            page.get_by_role("main").get_by_role("link", name="Design system").click()
            expect(board.get_by_role("heading", name="Colors", exact=True)).to_be_visible()
            page.goto(origin + "/applications/clients/partner-portal")
            expect(page.get_by_text("You don’t have permission to view applications.")).to_be_visible()
            assert len(writes) == (43 if theme == "light" else 42), writes  # +7: agent client confirmations; +12: step-up preflight/confirm on audience, launch URL, scopes, redirects, stale-confirm probes and late direct PATCH; +4: preflight on rotate/register, preflight+confirm on revoke-old
            assert not errors, errors
            page.close()
            print(f"PASS console {width}px {theme}: My apps, directories, scopes, registration and rotation clipboard, redirects and read-only access")
