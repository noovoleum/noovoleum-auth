"""Roles list, role detail/create pages, and the shared permission picker against the built SPA with synthetic fixtures.

Covers:
- Display names (with ID disambiguation only on equal names, never title-casing hyphenated IDs)
- Published resource descriptions (2-line clamp + full on hover/focus, verbatim text)
- Locked permissions (outside org ceiling: visible, greyed, disabled, reason on hover/focus/tap + Apps and features link; bulk never ticks)
- Vanished (unregistered) stored permissions (visible, removable, never silently dropped on save)
- Wildcard (*) preservation in ceiling (Apps and features), including bulk select and single untick expansion
- Bulk select and per-app count menus + search
- Unsaved sticky bottom bar (added/removed/reach count, Discard, Save) + leave-with-unsaved confirmation
- Tabs in URL (?tab=permissions, ?tab=people) with AssignPicker
- Changed-meanwhile version conflict (platform 409 template_version + tenant concurrent change detection) with Reload role
- Hold-to-delete naming people count
- Dynamic 2-line permission chips vs "N of M" with HoverCard on desktop, resize, and phone (390px)
- Built-in roles explanation on ordinary orgs only
"""
import json
import os
import re
from copy import deepcopy
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, unquote, urlsplit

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

APPS = [
    {
        "app": "portal-admin-dev",
        "displayName": "Portal Admin (dev)",
        "audience": "https://portal-dev.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["portal-admin-dev:partner:access", "portal-admin-dev:staff:access"],
        "descriptions": {
            "partner": "Open Portal Admin as a partner. Shows only the partner linked to the organization.",
            "staff": "Open Portal Admin as staff. Regions and pages are configured in Portal Admin.",
        },
    },
    {
        "app": "portal-a",
        "displayName": "Portal Sync",
        "audience": "https://portal-a.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["portal-a:feed:read"],
        "descriptions": {"feed": "Old names, do not use"},
    },
    {
        "app": "portal-b",
        "displayName": "Portal Sync",
        "audience": "https://portal-b.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["portal-b:feed:read"],
        "descriptions": {"feed": "Read current sync feeds"},
    },
    {
        "app": "legacy-tool",
        "audience": "https://legacy.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["legacy-tool:batch:read"],
        "descriptions": {},
    },
    {
        "app": "nexus",
        "displayName": "Nexus",
        "audience": "https://nexus.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": [
            "nexus:alerts:manage",
            "nexus:alerts:view",
            "nexus:box:command",
            "nexus:box:edit",
            "nexus:box:read",
            "nexus:deployments:manage",
            "nexus:deployments:view",
            "nexus:firmware:deploy",
            "nexus:inventory:edit",
            "nexus:inventory:view",
            "nexus:routes:manage",
            "nexus:routes:view",
            "nexus:schedules:edit",
            "nexus:schedules:view",
            "nexus:sensors:read",
            "nexus:snapshots:create",
            "nexus:snapshots:view",
            "nexus:telemetry:read",
            "nexus:tickets:assign",
            "nexus:tickets:create",
            "nexus:tickets:view",
            "nexus:warehouses:edit",
            "nexus:warehouses:view",
            "nexus:webhooks:manage",
        ],
        "descriptions": {
            "alerts": "View: View active alarms; Manage: Acknowledge and resolve alarms and edit alert rules across all regions",
            "box": "Read: Inspect station list and status; Edit: Create, update and retire station records; Command: Send remote restart and lock commands",
            "deployments": "View: Inspect deployment rollouts; Manage: Trigger and pause rollouts",
            "firmware": "Deploy: Roll out signed firmware images to field units",
            "inventory": "View: View stock counts; Edit: Move and adjust stock items",
            "routes": "View: Inspect pickup routes; Manage: Create and change recurring routes",
            "schedules": "View: Read collection schedules; Edit: Update recurring schedules",
            "sensors": "Read: Read raw sensor calibrations",
            "snapshots": "View: List station snapshots; Create: Capture new diagnostic snapshots",
            "telemetry": "Read: Read live and historical sensor series",
            "tickets": "View: View tickets and comments; Create: Open tickets and post updates; Assign: Assign tickets to operators",
            "warehouses": "View: View warehouses; Edit: Manage warehouse locations",
            "webhooks": "Manage: Configure outbound webhook endpoints",
        },
    },
    {
        "app": "ucoapp",
        "displayName": "UcoApp",
        "audience": "https://ucoapp.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["ucoapp:payout:approve", "ucoapp:station:read", "ucoapp:station:restrict", "ucoapp:user:read"],
        "descriptions": {
            "payout": "Approve: Release pending partner payouts",
            "station": "Read: View station profiles; Restrict: Pause station intake",
            "user": "Read: View account directory",
        },
    },
    {
        "app": "wellspring",
        "displayName": "Wellspring",
        "audience": "https://wellspring.example",
        "updatedAt": "2026-11-20T00:00:00Z",
        "permissions": ["wellspring:report:export", "wellspring:report:read"],
        "descriptions": {"report": "Read: Open analytics dashboards; Export: Download CSV and Parquet exports"},
    },
]

MEMBERS = [
    {"id": "m-ratna", "role": "owner", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example"}},
    {"id": "m-devi", "role": "admin,dispatcher", "createdAt": "2026-10-02T03:00:00Z", "user": {"id": "devi", "name": "Devi Lestari", "email": "devi@nusantara.example"}},
    {"id": "m-budi", "role": "dispatcher", "createdAt": "2026-10-03T03:00:00Z", "user": {"id": "budi", "name": "Budi Santoso", "email": "budi@nusantara.example"}},
    {"id": "m-sari", "role": "member", "createdAt": "2026-10-04T03:00:00Z", "user": {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example"}},
]

MANY_NEXUS = [
    "nexus:alerts:view", "nexus:alerts:manage",
    "nexus:box:read", "nexus:box:edit", "nexus:box:command",
    "nexus:deployments:view", "nexus:deployments:manage",
    "nexus:inventory:view", "nexus:inventory:edit",
    "nexus:routes:view", "nexus:routes:manage",
    "nexus:schedules:view", "nexus:schedules:edit",
    "nexus:sensors:read",
    "nexus:snapshots:view", "nexus:snapshots:create",
    "nexus:telemetry:read",
    "nexus:tickets:view", "nexus:tickets:create", "nexus:tickets:assign",
    "nexus:warehouses:view", "nexus:warehouses:edit",
    "nexus:webhooks:manage",
]

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            ctx = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = ctx.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda err: errors.append(f"{type(err).__name__}: {err}"))

            me_state = {
                "user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True},
                "platformOwner": True, "appRead": True, "appManage": True, "settingsRead": True, "auditRead": True,
                "orgRead": True, "orgManage": True, "ceilingManage": True, "userRead": True, "sessionRead": True, "platformRead": True,
                "orgs": [
                    {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_owner", "permissions": ["auth:org:read", "auth:org:manage"], "pinned": True, "eligible": True},
                    {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": ["nexus:box:read"], "pinned": False, "eligible": True},
                ],
            }

            app_roles = [
                {
                    "id": "portal_staff",
                    "name": "Portal staff",
                    "permissions": ["portal-admin-dev:staff:access"],
                    "version": 1,
                    "members": ["m-ratna"],
                },
                {
                    "id": "nexus_ops",
                    "name": "Nexus operations",
                    "permissions": ["nexus:alerts:view", "nexus:box:read", "nexus:inventory:view", "nexus:tickets:view", "nexus:tickets:create", "nexus:tickets:assign", "nexus:retired:old", "ghostapp:legacy:read"],
                    "version": 2,
                    "members": ["m-ratna", "m-devi"],
                },
                {
                    "id": "nexus_manager",
                    "name": "Nexus manager",
                    "permissions": list(MANY_NEXUS),
                    "version": 1,
                    "members": ["m-ratna"],
                },
                {
                    "id": "ticket_viewer",
                    "name": "Ticket viewer",
                    "permissions": ["nexus:tickets:view"],
                    "version": 1,
                    "members": [],
                },
            ]

            tenant_roles = [
                {
                    "id": "tr1",
                    "role": "dispatcher",
                    "permission": {"nexus:box": ["read", "command"], "nexus:telemetry": ["read"]},
                    "createdAt": "2026-11-22T11:30:00Z",
                },
                {
                    "id": "tr2",
                    "role": "full_ops",
                    "permission": {
                        "nexus:alerts": ["view", "manage"],
                        "nexus:box": ["read", "edit", "command"],
                        "nexus:deployments": ["view", "manage"],
                        "nexus:inventory": ["view", "edit"],
                        "nexus:routes": ["view", "manage"],
                        "nexus:schedules": ["view", "edit"],
                        "nexus:sensors": ["read"],
                        "nexus:snapshots": ["view", "create"],
                        "nexus:telemetry": ["read"],
                        "nexus:tickets": ["view", "create", "assign"],
                        "nexus:warehouses": ["view", "edit"],
                        "nexus:webhooks": ["manage"],
                    },
                    "createdAt": "2026-11-22T11:30:00Z",
                },
            ]

            # Note: nexus:firmware:deploy and ucoapp:payout:approve are NOT in the ceiling (locked!).
            ceilings = {
                "noovoleum": {
                    "everything": False,
                    "permissions": [
                        "portal-admin-dev:partner:*", "portal-admin-dev:staff:*",
                        "portal-a:feed:*", "portal-b:feed:*", "legacy-tool:batch:*",
                        "nexus:alerts:*", "nexus:box:*", "nexus:deployments:*", "nexus:inventory:*", "nexus:routes:*",
                        "nexus:schedules:*", "nexus:sensors:*", "nexus:snapshots:*",
                        "nexus:telemetry:*", "nexus:tickets:*", "nexus:warehouses:*", "nexus:webhooks:*",
                        "ucoapp:station:*", "ucoapp:user:read", "wellspring:report:*",
                    ],
                },
                "nusantara": {
                    "everything": False,
                    "permissions": [
                        "auth:org:read",
                        "nexus:alerts:*", "nexus:box:*", "nexus:deployments:*", "nexus:inventory:*", "nexus:routes:*",
                        "nexus:schedules:*", "nexus:sensors:*", "nexus:snapshots:*",
                        "nexus:telemetry:*", "nexus:tickets:*", "nexus:warehouses:*", "nexus:webhooks:*",
                        "wellspring:report:read",
                    ],
                },
            }

            members = deepcopy(MEMBERS)
            template_puts = []
            tenant_updates = []
            ceiling_puts = []
            force_version_conflict = [False]
            reject_vanished_on_put = [True]

            def settle():
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")

            def shot(name):
                settle()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} ({width}px {theme}): horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

            def hold(button, ms=None):
                button.evaluate("e => e.scrollIntoView({ block: 'center' })")
                button.hover()
                page.mouse.down()
                if ms:
                    page.wait_for_timeout(ms)
                else:
                    expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)
                page.mouse.up()

            def handle_ceiling(r):
                org = urlsplit(r.request.url).path.split("/")[3]
                if r.request.method == "PUT":
                    body = r.request.post_data_json
                    ceiling_puts.append((org, body))
                    ceilings[org] = {
                        "everything": False,
                        "permissions": sorted(f"{res}:{act}" for res, acts in body["permissions"].items() for act in acts),
                    }
                r.fulfill(json=ceilings[org])

            def handle_engine(r):
                method = r.request.method
                parts = [unquote(p) for p in urlsplit(r.request.url).path.split("/")[4:]]
                org = parts[0]
                body = r.request.post_data_json if r.request.post_data else None
                if parts[1:] == ["templates"] and method == "GET":
                    return r.fulfill(json={"items": app_roles})
                if len(parts) == 3 and parts[1] == "templates":
                    tid = parts[2]
                    if method == "PUT":
                        template_puts.append((tid, body))
                        if force_version_conflict[0]:
                            force_version_conflict[0] = False
                            # Simulate someone else bumping version on the server meanwhile.
                            for item in app_roles:
                                if item["id"] == tid:
                                    item["version"] += 1
                                    item["name"] = "Nexus operations (updated)"
                            return r.fulfill(status=409, content_type="application/problem+json", body=json.dumps({"code": "template_version"}))
                        known_set = {p for a in APPS for p in a["permissions"]}
                        if reject_vanished_on_put[0] and any(p not in known_set for p in body["permissions"]):
                            return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "outside_ceiling"}))
                        existing = next((x for x in app_roles if x["id"] == tid), None)
                        if existing:
                            existing["name"] = body["name"]
                            existing["permissions"] = body["permissions"]
                            existing["version"] = body["version"]
                        else:
                            app_roles.append({"id": tid, "name": body["name"], "permissions": body["permissions"], "version": body["version"], "members": []})
                        return r.fulfill(json={"id": tid, "version": body["version"]})
                    if method == "DELETE":
                        app_roles[:] = [x for x in app_roles if x["id"] != tid]
                        return r.fulfill(json={"ok": True})
                if len(parts) == 4 and parts[1] == "members" and parts[3] == "roles" and method == "PATCH":
                    mid = parts[2]
                    if org == "noovoleum":
                        for role in app_roles:
                            role["members"] = [m for m in role["members"] if not (m == mid and role["id"] in body["remove"])] + ([mid] if role["id"] in body["add"] and mid not in role["members"] else [])
                    else:
                        target = next(m for m in members if m["id"] == mid)
                        held = target["role"].split(",")
                        target["role"] = ",".join([t for t in held if t not in body["remove"]] + [t for t in body["add"] if t not in held]) or "member"
                    return r.fulfill(json={"ok": True})
                if len(parts) == 1 and method == "GET":
                    return r.fulfill(json={
                        "id": org, "name": "Noovoleum" if org == "noovoleum" else "Nusantara Energi", "slug": org,
                        "kind": "platform" if org == "noovoleum" else "partner", "status": "active",
                        "pinned": org == "noovoleum", "eligible": True, "more_members": False,
                        "roles": [r["role"] for r in tenant_roles] if org == "nusantara" else [],
                        "members": [{**m["user"], "member_id": m["id"], "role": m["role"]} for m in members],
                    })
                return r.fulfill(status=404, json={"code": "not_found"})

            def handle_auth(r):
                url = urlsplit(r.request.url)
                if url.path.endswith("/organization/get-full-organization"):
                    org = parse_qs(url.query)["organizationId"][0]
                    return r.fulfill(json={"id": org, "slug": org, "name": "Nusantara Energi", "members": members})
                if url.path.endswith("/organization/list-roles"):
                    return r.fulfill(json=tenant_roles)
                if url.path.endswith("/organization/update-role"):
                    body = r.request.post_data_json
                    tenant_updates.append(body)
                    for item in tenant_roles:
                        if item["role"] == body["roleName"]:
                            item["permission"] = body["data"]["permission"]
                    return r.fulfill(json={"ok": True})
                if url.path.endswith("/organization/create-role"):
                    body = r.request.post_data_json
                    tenant_roles.append({"id": f"tr-{body['role']}", "role": body["role"], "permission": body["permission"], "createdAt": "2026-11-22T11:30:00Z"})
                    return r.fulfill(json={"ok": True})
                if url.path.endswith("/organization/delete-role"):
                    body = r.request.post_data_json
                    tenant_roles[:] = [x for x in tenant_roles if x["role"] != body["roleName"]]
                    return r.fulfill(json={"ok": True})
                return r.fulfill(json=None)

            page.route("**/api/auth/**", handle_auth)
            page.route("**/v1/me", lambda r: r.fulfill(json=me_state))
            page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
            page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
            page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
            page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
            page.route("**/v1/apps", lambda r: r.fulfill(json=APPS))
            page.route("**/v1/orgs/*/ceiling", handle_ceiling)
            page.route("**/v1/engine/orgs/**", handle_engine)

            # 1. Platform Roles list: shared DataTable, display names, dynamic 2-line chips vs "15 of 16" HoverCard, no Built-in roles card.
            page.goto(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("heading", name="Roles", exact=True)).to_be_visible()
            expect(page.get_by_role("table", name="Roles", exact=True)).to_be_visible()
            expect(page.get_by_text("Built-in roles", exact=True)).to_have_count(0)
            # Display name used (never "Portal-admin-dev"), collision ID shown only for Portal Sync.
            expect(page.get_by_text("Portal Admin (dev)", exact=True).first).to_be_visible()
            expect(page.get_by_text(re.compile(r"Portal-admin-dev"))).to_have_count(0)
            expect(page.get_by_text(re.compile(r"Legacy-tool"))).to_have_count(0)
            expect(page.get_by_text("Portal Sync (portal-a)")).to_be_visible()
            expect(page.get_by_text("Portal Sync (portal-b)")).to_be_visible()

            # Small role fits in <= 2 lines as chips; large role ("Nexus manager", 23 of 24) collapses to "23 of 24" with HoverCard.
            expect(page.get_by_text("Staff: access", exact=True)).to_be_visible()
            manager_row = page.locator("tbody tr", has_text="Nexus manager")
            count_trigger = manager_row.get_by_role("button", name="23 of 24", exact=True)
            expect(count_trigger).to_be_visible()
            if not phone:
                count_trigger.hover()
                expect(page.locator('[data-slot="hover-card-content"]').get_by_text("Alerts: view, manage")).to_be_visible()
                page.mouse.move(0, 0)
            shot("platform-roles-list")

            # Dynamic resize check (1440 -> 390 -> 1440): a medium role switches cleanly when resized.
            if width == 1440 and theme == "light":
                ops_row = page.locator("tbody tr", has_text="Nexus operations")
                expect(ops_row.get_by_text("Box: read", exact=True)).to_be_visible()
                page.set_viewport_size({"width": 390, "height": 900})
                expect(ops_row.get_by_role("button", name="6 of 24", exact=True)).to_be_visible()
                page.set_viewport_size({"width": 1440, "height": 900})
                expect(ops_row.get_by_text("Box: read", exact=True)).to_be_visible()

            # 2. Open role detail page (/orgs/noovoleum/roles/nexus_ops): picker, descriptions, locked, vanished, bulk, unsaved, leave guard, version conflict, delete.
            page.get_by_role("link", name="Nexus operations", exact=True).click()
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/nexus_ops(\?tab=permissions)?$"))
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # Vanished permissions (both on Nexus and on ghostapp) are visible, checked, and removable.
            vanished_nexus = page.get_by_role("checkbox", name="nexus:retired:old", exact=True)
            vanished_ghost = page.get_by_role("checkbox", name="ghostapp:legacy:read", exact=True)
            expect(vanished_nexus).to_be_visible()
            expect(vanished_nexus).to_be_checked()
            expect(vanished_ghost).to_be_visible()
            expect(vanished_ghost).to_be_checked()

            # Published description shown (2-line clamp) + verbatim "Old names, do not use" on portal-a.
            expect(page.get_by_text("View: View active alarms;", exact=False)).to_be_visible()
            page.get_by_role("button", name=re.compile(r"^Portal Sync\s*portal-a")).click()
            expect(page.get_by_text("Old names, do not use", exact=True)).to_be_visible()
            # Uniquely named apps do not show their ID beside the name.
            expect(page.get_by_role("button", name=re.compile(r"^Portal Admin \(dev\)$"))).to_be_visible()
            expect(page.get_by_role("button", name=re.compile(r"^legacy-tool$"))).to_be_visible()

            # Locked permission (nexus:firmware:deploy): visible, disabled, greyed; explains why on hover/focus/tap with Apps and features link.
            locked_box = page.get_by_role("checkbox", name="nexus:firmware:deploy", exact=True)
            expect(locked_box).to_be_visible()
            expect(locked_box).not_to_be_checked()
            expect(locked_box).to_be_disabled()
            why_btn = page.get_by_role("button", name="Why nexus:firmware:deploy is unavailable", exact=True)
            why_btn.click()
            expect(page.get_by_text("This organization does not have this feature.", exact=True)).to_be_visible()
            expect(page.get_by_role("link", name="Apps and features", exact=True)).to_have_attribute("href", "/system/organizations/noovoleum/apps")
            page.keyboard.press("Escape")
            expect(page.get_by_text("This organization does not have this feature.", exact=True)).to_be_hidden()

            shot("platform-role-detail")

            # Bulk select (per-app count menu) NEVER ticks locked permissions.
            page.get_by_role("button", name=re.compile(r"^Nexus: \d+ of 24 allowed\. Select several$")).click()
            page.get_by_role("menuitem", name="Select everything", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).to_be_checked()
            expect(locked_box).not_to_be_checked()
            # Sticky bottom unsaved bar shows added count and reach.
            unsaved = page.get_by_role("region", name="Unsaved changes", exact=True)
            expect(unsaved).to_be_visible()
            expect(unsaved).to_contain_text("17 added")
            expect(unsaved).to_contain_text("Reaches 2 people within 5 minutes.")
            shot("platform-role-unsaved")

            # Switching to People tab keeps unsaved changes AND updates URL (?tab=people) without asking to leave!
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/nexus_ops?tab=people")
            expect(page.get_by_role("region", name="Unsaved changes", exact=True)).to_be_visible()
            expect(page.get_by_role("option", name=re.compile("^Devi"))).to_have_attribute("aria-checked", "true")
            shot("platform-role-people")
            page.get_by_role("tab", name="Permissions", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/nexus_ops?tab=permissions")

            # Leaving the page with unsaved changes asks first; Stay keeps draft; Discard clears bar.
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            leave = page.get_by_role("alertdialog", name="Leave without saving?")
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/nexus_ops"))
            unsaved.get_by_role("button", name="Discard", exact=True).click()
            expect(unsaved).to_have_count(0)
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()

            # Vanished permissions are NEVER silently dropped on save: saving while still checked sends them in the payload!
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            template_puts.clear()
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Remove permissions that are no longer registered before saving", exact=False)).to_be_visible()
            assert len(template_puts) == 1 and "nexus:retired:old" in template_puts[0][1]["permissions"] and "ghostapp:legacy:read" in template_puts[0][1]["permissions"], template_puts

            # Unchecking both vanished permissions removes them cleanly; test changed-meanwhile (409 template_version) + Reload role!
            vanished_nexus.click()
            vanished_ghost.click()
            expect(unsaved).to_contain_text("1 added, 2 removed")
            force_version_conflict[0] = True
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Someone else changed this role while you were editing.", exact=False)).to_be_visible()
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(page.get_by_role("heading", name="Nexus operations (updated)", exact=True)).to_be_visible()
            expect(unsaved).to_have_count(0)

            # Now uncheck both vanished permissions and save cleanly!
            page.get_by_role("checkbox", name="nexus:retired:old", exact=True).click()
            page.get_by_role("checkbox", name="ghostapp:legacy:read", exact=True).click()
            template_puts.clear()
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(unsaved).to_have_count(0)
            assert len(template_puts) == 1 and "nexus:retired:old" not in template_puts[0][1]["permissions"] and "ghostapp:legacy:read" not in template_puts[0][1]["permissions"], template_puts

            # Search + Global Bulk select: only affects filtered grantable permissions.
            search_box = page.get_by_role("searchbox", name="Search permissions", exact=True)
            search_box.fill("report")
            expect(page.get_by_role("checkbox", name="wellspring:report:read", exact=True)).to_be_visible()
            page.get_by_role("button", name="Bulk select", exact=True).click()
            page.get_by_role("menuitem", name="Select everything", exact=True).click()
            expect(page.get_by_role("checkbox", name="wellspring:report:read", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="wellspring:report:export", exact=True)).to_be_checked()
            expect(unsaved).to_contain_text("2 added")
            unsaved.get_by_role("button", name="Discard", exact=True).click()
            search_box.fill("")

            # Hold-to-delete names the number of people and requires holding.
            del_btn = page.get_by_role("button", name="Delete Nexus operations (updated)", exact=True)
            desc_id = del_btn.get_attribute("aria-describedby")
            assert "People with this role now: 2" in page.locator(f"#{desc_id}").text_content()
            hold(del_btn, ms=250)
            page.wait_for_timeout(1300)
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/nexus_ops"))
            hold(del_btn)
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("link", name="Nexus operations (updated)")).to_have_count(0)

            # 3. Ordinary (tenant) organization: Built-in roles card stays, role detail page + People tab + changed-meanwhile refusal!
            page.goto(origin + "/orgs/nusantara/roles")
            expect(page.get_by_text("Built-in roles", exact=True)).to_be_visible()
            expect(page.get_by_text("full control, with every app it has", exact=False)).to_be_visible()
            expect(page.get_by_role("table", name="Roles", exact=True)).to_be_visible()
            expect(page.locator("tbody tr", has_text="full_ops").get_by_role("button", name="23 of 24", exact=True)).to_be_visible()
            shot("tenant-roles-list")

            page.get_by_role("link", name="dispatcher", exact=True).click()
            expect(page).to_have_url(re.compile(r"/orgs/nusantara/roles/dispatcher"))
            expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).to_be_checked()
            # Locked permission when orgRead is False says "contact Noovoleum" instead of link.
            me_state["orgRead"] = False
            page.reload()
            expect(page.get_by_role("checkbox", name="nexus:firmware:deploy", exact=True)).to_be_disabled()
            page.get_by_role("button", name="Why nexus:firmware:deploy is unavailable", exact=True).click()
            expect(page.get_by_text("To add it, contact Noovoleum.", exact=True)).to_be_visible()
            expect(page.get_by_role("link", name="Apps and features", exact=True)).to_have_count(0)
            page.keyboard.press("Escape")
            me_state["orgRead"] = True

            # Changed-meanwhile on tenant role: mutate server copy before clicking Save -> refused, never calls update-role!
            page.get_by_role("checkbox", name="nexus:box:edit", exact=True).click()
            tenant_roles[0]["permission"] = {"nexus:box": ["read"]}
            tenant_updates.clear()
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Someone else changed this role while you were editing.", exact=False)).to_be_visible()
            assert tenant_updates == [], f"update-role must not be called on conflict: {tenant_updates}"
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()

            # 4. Ceiling (Apps and features): shared PermissionPicker, wildcard (*) preserved across bulk select + untick expansion!
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_role("heading", name="Apps and features", exact=True)).to_be_visible()
            shot("ceiling-picker")
            # Bulk select on Wellspring must keep nexus:box:* intact as a wildcard!
            page.get_by_role("button", name=re.compile(r"^Wellspring: 1 of 2 allowed\. Select several$")).click()
            page.get_by_role("menuitem", name="Select everything", exact=True).click()
            ceiling_puts.clear()
            save_ceiling = page.get_by_role("button", name="Save", exact=True)
            save_ceiling.click()
            expect(save_ceiling).to_be_disabled()
            assert len(ceiling_puts) == 1
            assert ceiling_puts[0][1]["permissions"]["nexus:box"] == ["*"], ceiling_puts
            assert ceiling_puts[0][1]["permissions"]["auth:org"] == ["read"], ceiling_puts
            assert sorted(ceiling_puts[0][1]["permissions"]["wellspring:report"]) == ["export", "read"], ceiling_puts

            # Unticking one action under nexus:box:* expands the wildcard to its remaining siblings.
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            ceiling_puts.clear()
            save_ceiling.click()
            expect(save_ceiling).to_be_disabled()
            assert len(ceiling_puts) == 1
            assert sorted(ceiling_puts[0][1]["permissions"]["nexus:box"]) == ["edit", "read"], ceiling_puts

            assert not errors, errors
            ctx.close()
            print(f"PASS roles {width}px {theme}")
