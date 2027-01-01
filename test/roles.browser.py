"""Roles list, role detail/create pages, and the shared permission picker against the built SPA with synthetic fixtures.

Covers:
- Display names (with ID disambiguation only on equal names, never title-casing hyphenated IDs)
- Published resource descriptions (2-line clamp on desktop + HoverCard, unclamped on touch, no title attribute, verbatim text)
- Locked permissions (outside org ceiling: visible, greyed, disabled, reason on hover, keyboard focus, and tap + Apps and features link; bulk never ticks)
- Vanished (unregistered), non-grantable registered, and stored `*` permissions (visible, removable, unified notice/badge/rows, never silently dropped on save)
- Wildcard (*) preservation in ceiling (Apps and features), including bulk select, single untick expansion, and Clear selection ending empty
- Bulk select ("Select all <action>", "Select everything", "Clear selection") and per-app count menus + search + folded app stays folded
- Unsaved sticky bottom bar (Permissions tab only; People tab carries indicator on Permissions tab; leave guard on link and browser back from both tabs)
- Name trimming (surrounding spaces alone are no change; saved name trims) and a role called "New" that opens on its own page
- Tabs in URL (?tab=permissions, ?tab=people) with AssignPicker
- Changed-meanwhile version conflict (platform 409 template_version + tenant concurrent change detection) with Reload role, and deleted-elsewhere without Reload
- Tenant page waits for slow/failed ceiling (read-only + error alert) and translates server refusals to plain sentences
- Hold-to-delete naming people count
- Dynamic 2-line permission chips vs "N of M" with HoverCard on desktop, resize, and phone (390px)
- Built-in and custom roles in the same list
"""
import base64
import json
import os
import re
from copy import deepcopy
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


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
            # A toast ("New deleted") lies over the bottom bar for a few seconds: close it when it is in the way of a click.
            page.add_locator_handler(page.locator("[data-slot=toast]").first, lambda: page.evaluate(
                "document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())"))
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
                    "uid": "u-portal_staff",
                    "name": "Portal staff",
                    "permissions": ["portal-admin-dev:staff:access", "portal-a:feed:read", "portal-b:feed:read"],
                    "version": 1,
                    "members": ["m-ratna"],
                },
                {
                    "id": "nexus_ops",
                    "uid": "u-nexus_ops",
                    "name": "Nexus operations",
                    "permissions": [
                        "nexus:alerts:view", "nexus:box:read", "nexus:inventory:view",
                        "nexus:tickets:view", "nexus:tickets:create", "nexus:tickets:assign",
                        "nexus:retired:old", "ghostapp:legacy:read",
                        "nexus:box:*", "ucoapp:station:restrict",
                    ],
                    "version": 2,
                    "members": ["m-ratna", "m-devi"],
                },
                {
                    "id": "nexus_manager",
                    "uid": "u-nexus_manager",
                    "name": "Nexus manager",
                    "permissions": list(MANY_NEXUS),
                    "version": 1,
                    "members": ["m-ratna"],
                },
                {
                    "id": "ticket_viewer",
                    "uid": "u-ticket_viewer",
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
            tenant_update_error = [None]
            fail_templates_get = [False]
            fail_members_get = [False]
            fail_tenant_roles_get = [False]
            templates_get_count = [0]
            members_override = [None]
            member_patches = []
            patch_refuse = [None]
            apps_mode = ["ok"]
            parked_apps = []
            ceiling_mode = ["ok"]
            parked_ceilings = []
            org_eligible = [True]

            def check(permission):
                return page.get_by_role("checkbox", name=permission, exact=True)

            def shot(name):
                page.evaluate("document.fonts.ready")
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} ({width}px {theme}): horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled", full_page=True)

            def reconnect():
                page.evaluate("() => { const now = Date.now; Date.now = () => now() + 60000 }")  # past the 30 s staleTime; reconnecting refetches stale reads
                ctx.set_offline(True)
                ctx.set_offline(False)

            def hold(button, ms=None):
                button.evaluate("e => e.scrollIntoView({ block: 'center' })")
                button.hover()
                page.mouse.down()
                if ms:
                    page.wait_for_timeout(ms)
                else:
                    expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)
                page.mouse.up()

            def handle_apps(r):
                if apps_mode[0] == "fail":
                    return r.fulfill(status=500, json={"code": "unavailable"})
                if apps_mode[0] == "hold":
                    parked_apps.append(r)
                    return
                r.fulfill(json=APPS)

            def handle_ceiling(r):
                org = urlsplit(r.request.url).path.split("/")[3]
                if r.request.method == "GET":
                    if ceiling_mode[0] == "fail":
                        return r.fulfill(status=500, json={"code": "unavailable"})
                    if ceiling_mode[0] == "hold":
                        parked_ceilings.append((r, org))
                        return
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
                if len(parts) == 3 and parts[1] == "roles":
                    name = parts[2]
                    tenant_updates.append((method, name, body))
                    if tenant_update_error[0]:
                        status, code = tenant_update_error[0]
                        tenant_update_error[0] = None
                        return r.fulfill(status=status, json={"code": code})
                    current = next((x for x in tenant_roles if x["role"] == name), None)
                    if method == "PUT" and body["was"] is None:
                        if current:
                            return r.fulfill(status=409, json={"code": "role_exists"})
                        current = {"id": "tr-" + name, "role": name}
                        tenant_roles.append(current)
                    elif not current:
                        return r.fulfill(status=404, json={"code": "not_found"})
                    elif method == "DELETE":
                        tenant_roles.remove(current)
                        return r.fulfill(json={"ok": True})
                    elif name == "assistant" and "team" in current["permission"]:
                        assert body["was"] == current["permission"], "was must preserve the entire stored map"
                    elif body["was"] != current["permission"]:
                        return r.fulfill(status=409, json={"code": "role_changed"})
                    assert method == "PUT" and set(body) == {"permission", "was"}
                    current["permission"] = body["permission"]
                    return r.fulfill(json={"id": current["id"]})
                if parts[1:] == ["members"] and method == "GET":
                    if fail_members_get[0]:
                        return r.fulfill(status=503, json={"code": "unavailable"})
                    cur_members = members_override[0] if members_override[0] is not None else members
                    return r.fulfill(json={"eligible": org_eligible[0], "more": len(cur_members) > 1000, "items": [
                        {"id": m["id"], "user_id": m["user"]["id"], "name": m["user"]["name"], "email": m["user"]["email"],
                         "role": m["role"], "created_at": m["createdAt"], **({"image": m["image"]} if m.get("image") else {})}
                        for m in cur_members[:1000]]})
                if parts[1:] == ["templates"] and method == "GET":
                    templates_get_count[0] += 1
                    if fail_templates_get[0]:
                        return r.fulfill(status=500, json={"code": "unavailable"})
                    return r.fulfill(json={"items": app_roles})
                if len(parts) == 3 and parts[1] == "templates":
                    tid = parts[2]
                    if method == "PUT":
                        template_puts.append((tid, body))
                        existing = next((x for x in app_roles if x["id"] == tid), None)
                        if existing and body.get("uid") != existing["uid"]:
                            return r.fulfill(status=409, content_type="application/problem+json", body=json.dumps({"code": "template_changed"}))
                        if force_version_conflict[0]:
                            force_version_conflict[0] = False
                            for item in app_roles:
                                if item["id"] == tid:
                                    item["version"] += 1
                                    item["name"] = "Nexus operations (updated)"
                            return r.fulfill(status=409, content_type="application/problem+json", body=json.dumps({"code": "template_version"}))
                        known_set = {p for a in APPS for p in a["permissions"]}
                        if reject_vanished_on_put[0]:
                            if any("*" in p or p == "ucoapp:station:restrict" or p.startswith(("auth:", "platform:", "system:")) for p in body["permissions"]):
                                return r.fulfill(status=400, content_type="application/problem+json", body=json.dumps({"code": "invalid_template"}))
                            if any(p not in known_set for p in body["permissions"]):
                                return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "outside_ceiling"}))
                        existing = next((x for x in app_roles if x["id"] == tid), None)
                        if existing:
                            existing["name"] = body["name"]
                            existing["permissions"] = body["permissions"]
                            existing["version"] = body["version"]
                        else:
                            app_roles.append({"id": tid, "uid": f"u-{tid}-{len(app_roles)}", "name": body["name"], "permissions": body["permissions"], "version": body["version"], "members": []})
                        return r.fulfill(json={"id": tid, "version": body["version"]})
                    if method == "DELETE":
                        app_roles[:] = [x for x in app_roles if x["id"] != tid]
                        return r.fulfill(json={"ok": True})
                if len(parts) == 4 and parts[1] == "members" and parts[3] == "roles" and method == "PATCH":
                    mid = parts[2]
                    member_patches.append((mid, body))
                    if patch_refuse[0] == mid:
                        return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "forbidden"}))
                    if org == "noovoleum":
                        for role in app_roles:
                            if role["id"] in body["add"] + body["remove"]:
                                assert body.get("uids", {}).get(role["id"]) == role["uid"], body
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
                        "pinned": org == "noovoleum", "eligible": org_eligible[0], "more_members": False,
                        "roles": [r["role"] for r in tenant_roles] if org == "nusantara" else [],
                        "members": [{**m["user"], "member_id": m["id"], "role": m["role"]} for m in members],
                    })
                return r.fulfill(status=404, json={"code": "not_found"})

            def handle_auth(r):
                url = urlsplit(r.request.url)
                if url.path.endswith("/organization/list-roles"):
                    if fail_tenant_roles_get[0]:
                        return r.fulfill(status=500, json={"message": "unavailable"})
                    return r.fulfill(json=tenant_roles)
                if r.request.method != "GET":
                    raise AssertionError(f"Unexpected provider write: {url.path}")
                return r.fulfill(json=None)

            staff = {"items": [{"id": "ratna", "name": "Ratna Wibowo", "roles": ["platform_owner"]},
                               {"id": "ari", "name": "Ari Example", "roles": ["platform_developer"]}], "more": False}
            page.route("**/v1/engine/staff", lambda r: r.fulfill(json=staff))
            page.route("**/api/auth/**", handle_auth)
            page.route("**/v1/me", lambda r: r.fulfill(json=me_state))
            page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
            page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
            page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
            page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
            page.route("**/v1/apps", handle_apps)
            page.route("**/v1/orgs/*/ceiling", handle_ceiling)
            page.route("**/v1/engine/orgs/**", handle_engine)
            page.route("**/v1/engine/users/*/avatar*", lambda r: r.fulfill(body=PNG, content_type="image/png"))

            def handle_usage(r):
                # Who uses what, from the same rows: owners and administrators hold everything allowed there, roles what the
                # limit leaves of their permissions, app roles only for those who may list them (always this reader).
                org = urlsplit(r.request.url).path.split("/")[4]
                here = ceilings.get(org, {"everything": False, "permissions": []})

                def inside(p):
                    return here["everything"] or p in here["permissions"] or f"{p.rpartition(':')[0]}:*" in here["permissions"]

                name = "Noovoleum" if org == "noovoleum" else "Nusantara Energi"
                items = []
                for word, label in (("owner", "Owners"), ("admin", "Administrators")) if org != "noovoleum" else ():  # there the words give nothing
                    holders = sorted(m["id"] for m in members if word in m["role"].split(","))
                    perms = sorted(p for a in APPS for p in a["permissions"] if inside(p) and not p.startswith(("auth:", "sso:")))
                    if holders and perms:  # like the read: a role that uses nothing there is not listed
                        items.append({"id": word, "name": label, "kind": "builtin", "org_id": org, "org_slug": org, "org_name": name,
                                      "permissions": perms, "holders": holders})
                for t in (app_roles if org == "noovoleum" else []):
                    granted = sorted(p for p in t["permissions"] if inside(p))
                    if granted:
                        items.append({"id": t["id"], "name": t["name"], "kind": "template", "org_id": org, "org_slug": org, "org_name": name, "permissions": granted, "holders": sorted(t["members"])})
                for role_ in (tenant_roles if org == "nusantara" else []):
                    granted = sorted(f"{res}:{a}" for res, acts in role_["permission"].items() for a in acts if inside(f"{res}:{a}"))
                    if granted:
                        items.append({"id": role_["role"], "name": role_["role"], "kind": "custom", "org_id": org, "org_slug": org, "org_name": name,
                                      "permissions": granted, "holders": sorted(m["id"] for m in members if role_["role"] in m["role"].split(","))})
                r.fulfill(json={"app_roles_included": True, "roles": {"total": len(items), "items": items}})
            page.route("**/v1/engine/orgs/*/usage", handle_usage)

            # 1. Platform Roles list: shared DataTable, display names, dynamic 2-line chips vs "23 of 24" HoverCard, no Built-in roles card.
            page.goto(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("heading", name="Roles", exact=True)).to_be_visible()
            expect(page.get_by_role("table", name="Roles", exact=True)).to_be_visible()
            expect(page.get_by_text("Built-in roles", exact=True)).to_have_count(0)
            instance = page.locator("tbody tr").filter(has_text="Instance owner")
            expect(instance.get_by_text("1 person", exact=True)).to_be_visible()
            expect(page.locator("tbody tr").filter(has_text="Developer").get_by_text("1 person", exact=True)).to_be_visible()
            manager_row = page.locator("tbody tr", has_text="Nexus manager")
            if phone:
                expect(manager_row.get_by_text("Nexus 23", exact=True)).to_be_visible()
            else:
                expect(page.get_by_text("Portal Admin (dev)", exact=True).first).to_be_visible()
                expect(page.get_by_text(re.compile(r"Portal-admin-dev"))).to_have_count(0)
                expect(page.get_by_text(re.compile(r"Legacy-tool"))).to_have_count(0)
                expect(page.get_by_text("Portal Sync (portal-a)", exact=True)).to_be_visible()
                expect(page.get_by_text("Portal Sync (portal-b)", exact=True)).to_be_visible()
                expect(page.get_by_text("Staff: access", exact=True)).to_be_visible()
                count_trigger = manager_row.get_by_role("button", name="23 of 24", exact=True)
                count_trigger.hover()
                expect(page.locator('[data-slot="hover-card-content"]').get_by_text("Alerts: view, manage")).to_be_visible()
                page.mouse.move(0, 0)
            shot("platform-roles-list")
            for role_name, destination in [("Developer", "Users"), ("Instance owner", "Instance admins")]:
                page.get_by_role("button", name="Actions for " + role_name, exact=True).click()
                expect(page.get_by_role("menuitem", name=re.compile(destination))).to_be_visible()
                page.keyboard.press("Escape")
            staff["more"] = True
            page.reload()
            expect(instance.get_by_text("1+ people", exact=True)).to_be_visible()
            expect(page.get_by_text("Counts cover only", exact=False)).to_be_visible()
            shot("staff-partial")
            staff["more"] = False
            me_state.update(platformRead=False, orgManage=False)
            page.reload()
            expect(instance.get_by_text("Not available", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Actions for Instance owner")).to_have_count(0)
            shot("staff-unavailable")
            me_state.update(platformRead=True, orgManage=True)
            page.reload()
            expect(count_trigger if not phone else manager_row).to_be_visible()

            if width == 1440 and theme == "light":
                ops_row = page.locator("tbody tr", has_text="Nexus operations")
                expect(ops_row.get_by_text("Tickets: view, create, assign", exact=True)).to_be_visible()
                page.set_viewport_size({"width": 390, "height": 900})
                expect(ops_row.get_by_text(re.compile("Nexus 6"))).to_be_visible()
                page.set_viewport_size({"width": 1440, "height": 900})
                expect(ops_row.get_by_text("Tickets: view, create, assign", exact=True)).to_be_visible()

            # 1b. Create page lives at /roles/-/new; a role named "New" (id "new") can be created, opened with both tabs, and deleted!
            page.get_by_role("link", name="New role", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/-/new")
            page.get_by_label("Name", exact=True).fill("New")
            page.get_by_role("button", name=re.compile(r"^Nexus:")).click()
            page.get_by_role("menuitem", name="Select all View", exact=True).click()
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/new?tab=permissions")
            expect(page.get_by_role("tab", name=re.compile(r"^Permissions"))).to_be_visible()
            expect(page.get_by_role("tab", name=re.compile(r"^People"))).to_be_visible()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(page.get_by_text("Choose who holds this role.", exact=False)).to_be_visible()
            hold(page.get_by_role("button", name="Delete New", exact=True))
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("link", name="New", exact=True)).to_have_count(0)

            # 2. Open role detail page (/orgs/noovoleum/roles/nexus_ops):
            #    S1 (unregistered + stored `*` + registered-not-grantable), M3 (description no title / unclamped on touch),
            #    M5 (folded app stays folded), Q8 (locked hover/focus/tap), bulk Select all + Clear, M1 (People tab),
            #    leave guard on browser back, S3 (trailing space), 409 conflict + Reload, hold delete.
            page.get_by_role("link", name="Nexus operations", exact=True).click()
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/nexus_ops(\?tab=permissions)?$"))
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # S1: unified alert counts (2 unregistered: retired + ghostapp; 2 not allowed in roles: nexus:box:* + ucoapp:station:restrict).
            expect(page.get_by_text("This role includes 2 permissions no longer registered and 2 that can’t be part of a role. Uncheck to remove before saving.", exact=True)).to_be_visible()
            vanished_nexus = page.get_by_role("checkbox", name="nexus:retired:old", exact=True)
            vanished_ghost = page.get_by_role("checkbox", name="ghostapp:legacy:read", exact=True)
            wildcard_box = page.get_by_role("checkbox", name="nexus:box:*", exact=True)
            nongrantable_restrict = page.get_by_role("checkbox", name="ucoapp:station:restrict", exact=True)
            for box in (vanished_nexus, vanished_ghost, wildcard_box, nongrantable_restrict):
                expect(box).to_be_visible()
                expect(box).to_be_checked()
            expect(page.get_by_text("Every action", exact=True)).to_be_visible()
            # Registered-but-not-grantable shows "Can’t be part of a role." and NEVER "No longer registered" or "unregistered".
            uco_section = page.locator('section[aria-label="UcoApp"]')
            expect(uco_section.get_by_text("Can’t be part of a role.", exact=True)).to_be_visible()
            expect(uco_section.get_by_text("1 not allowed in roles", exact=True)).to_be_visible()
            assert "No longer registered" not in (uco_section.text_content() or "")
            assert "unregistered" not in (uco_section.text_content() or "").lower()
            # Can only be unticked: once unticked, both not-grantable AND unregistered become disabled (Discard brings them back).
            nongrantable_restrict.click()
            expect(nongrantable_restrict).not_to_be_checked()
            expect(nongrantable_restrict).to_be_disabled()
            vanished_nexus.click()
            expect(vanished_nexus).not_to_be_checked()
            expect(vanished_nexus).to_be_disabled()
            page.get_by_role("button", name="Discard", exact=True).click()
            expect(nongrantable_restrict).to_be_checked()
            expect(vanished_nexus).to_be_checked()

            # M3: description has no title attribute; on phone it is unclamped (line-clamp: none).
            box_desc = page.get_by_role("button", name=re.compile(r"^Read: Inspect station list"))
            expect(box_desc).to_be_visible()
            assert box_desc.get_attribute("title") is None, "description trigger must not carry duplicate title"
            if phone:
                clamp = box_desc.evaluate("el => getComputedStyle(el).webkitLineClamp")
                assert clamp == "none", f"description must not be clamped on touch, got {clamp!r}"

            # Published verbatim "Old names, do not use" on portal-a + display names & collision IDs.
            page.get_by_role("button", name=re.compile(r"^Portal Sync\s*portal-a")).click()
            expect(page.get_by_text("Old names, do not use", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name=re.compile(r"^Portal Admin \(dev\)$"))).to_be_visible()
            expect(page.get_by_role("button", name=re.compile(r"^legacy-tool$"))).to_be_visible()

            # M5: folding an app with extra permissions stays folded even after toggling another app's checkbox!
            nexus_toggle = page.locator('section[aria-label="Nexus"] button[aria-expanded]').first
            nexus_toggle.click()
            expect(nexus_toggle).to_have_attribute("aria-expanded", "false")
            page.get_by_role("checkbox", name="portal-a:feed:read", exact=True).click()
            expect(nexus_toggle).to_have_attribute("aria-expanded", "false")
            page.get_by_role("button", name="Discard", exact=True).click()
            nexus_toggle.click()
            expect(nexus_toggle).to_have_attribute("aria-expanded", "true")

            # Locked permission (nexus:firmware:deploy): visible, disabled; explains why on hover, keyboard focus, AND tap!
            locked_box = page.get_by_role("checkbox", name="nexus:firmware:deploy", exact=True)
            expect(locked_box).to_be_visible()
            expect(locked_box).not_to_be_checked()
            expect(locked_box).to_be_disabled()
            why_btn = page.get_by_role("button", name="Why nexus:firmware:deploy is unavailable", exact=True)
            reason = page.get_by_text("This organization does not have this feature.", exact=True)
            if not phone:
                # Hover opens, moving away closes.
                why_btn.hover()
                expect(reason).to_be_visible()
                expect(page.get_by_role("link", name="Apps and features", exact=True)).to_have_attribute("href", "/system/organizations/noovoleum/apps")
                page.mouse.move(0, 0)
                expect(reason).to_be_hidden()
                # Keyboard focus (Tab) opens, Escape closes, returns focus to trigger, and does not re-open.
                page.get_by_role("button", name=re.compile(r"^Deploy: Roll out signed firmware")).focus()
                page.keyboard.press("Tab")
                expect(reason).to_be_visible()
                page.keyboard.press("Escape")
                expect(reason).to_be_hidden()
                expect(why_btn).to_be_focused()
            # Tap / click opens, Escape closes.
            why_btn.click()
            expect(reason).to_be_visible()
            expect(page.get_by_role("link", name="Apps and features", exact=True)).to_have_attribute("href", "/system/organizations/noovoleum/apps")
            page.keyboard.press("Escape")
            expect(reason).to_be_hidden()
            # A feature the organization may not use at all says so in a row of its own, readable without a hover, with the way
            # to the page that allows it for those who may open that page.
            nexus_section = page.locator('section[aria-label="Nexus"]')
            expect(nexus_section.get_by_text("Noovoleum may not use this.", exact=True)).to_be_visible()
            allow_link = nexus_section.get_by_role("link", name="Allow in Apps and features →", exact=True)
            expect(allow_link).to_have_attribute("href", "/system/organizations/noovoleum/apps")
            if width < 768:
                assert allow_link.bounding_box()["height"] >= 44
                assert why_btn.bounding_box()["height"] >= 44
            shot("platform-role-locked-feature")

            shot("platform-role-detail")

            # Bulk select: "Select all View", "Clear selection", and "Select everything" (never ticks locked or vanished).
            nexus_menu = page.get_by_role("button", name=re.compile(r"^Nexus: \d+ of 24 allowed\. Select several$"))
            nexus_menu.click()
            page.get_by_role("menuitem", name="Select all View", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:deployments:view", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:routes:view", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()
            nexus_menu.click()
            page.get_by_role("menuitem", name="Clear selection", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:deployments:view", exact=True)).not_to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).not_to_be_checked()
            # Clear selection leaves vanished/wildcard untouched (never silently dropped).
            expect(vanished_nexus).to_be_checked()
            expect(wildcard_box).to_be_checked()
            nexus_menu.click()
            page.get_by_role("menuitem", name="Select everything", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).to_be_checked()
            expect(locked_box).not_to_be_checked()
            unsaved = page.get_by_role("region", name="Unsaved changes", exact=True)
            expect(unsaved).to_be_visible()
            expect(unsaved).to_contain_text("17 added")
            expect(unsaved).to_contain_text("Reaches 2 people within 5 minutes.")
            shot("platform-role-unsaved")

            # M1: Switching to People tab hides UnsavedBar (only Save people shown), marks Permissions tab as unsaved,
            #     and leave guard still protects browser back from People tab!
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/nexus_ops?tab=people")
            expect(unsaved).to_have_count(0)
            expect(page.get_by_role("button", name="Save people", exact=True)).to_be_visible()
            expect(page.get_by_role("tab", name=re.compile(r"Permissions.*unsaved", re.I))).to_be_visible()
            expect(page.get_by_role("option", name=re.compile("^Devi"))).to_have_attribute("aria-checked", "true")
            shot("platform-role-people")
            # Browser Back from People tab is guarded!
            page.go_back()
            leave = page.get_by_role("alertdialog", name="Leave without saving?")
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/nexus_ops?tab=people")
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles/nexus_ops?tab=permissions")
            expect(unsaved).to_be_visible()

            # Leave guard on link click + Discard clears bar.
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            unsaved.get_by_role("button", name="Discard", exact=True).click()
            expect(unsaved).to_have_count(0)
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()

            # People tab unsaved picks survive switching to Permissions and back, and trigger the leave guard!
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            budi_opt = page.get_by_role("option", name=re.compile("^Budi"))
            expect(budi_opt).to_have_attribute("aria-checked", "false")
            budi_opt.click()
            expect(budi_opt).to_have_attribute("aria-checked", "true")
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(budi_opt).to_have_attribute("aria-checked", "true")
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            # A failed refresh of the role takes the picker off the page, not the picks: it still asks, and they are back after Retry.
            fail_templates_get[0] = True
            reconnect()
            expect(page.get_by_text("Could not load role", exact=True)).to_be_visible()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            fail_templates_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(budi_opt).to_have_attribute("aria-checked", "true")
            page.get_by_role("button", name="Undo", exact=True).click()
            expect(budi_opt).to_have_attribute("aria-checked", "false")
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()

            # Leave dialog is still rendered when the page switches to the roles.isError state!
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            budi_opt.click()
            fail_templates_get[0] = True
            page.get_by_role("button", name="Save people", exact=True).click()
            expect(page.get_by_text("Could not load role", exact=True)).to_be_visible()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            fail_templates_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            unsaved.get_by_role("button", name="Discard", exact=True).click()
            expect(unsaved).to_have_count(0)
            # Revert Budi membership so peopleCount stays 2 for the remaining checks.
            for item in app_roles:
                if item["id"] == "nexus_ops":
                    item["members"] = ["m-ratna", "m-devi"]
            page.reload()
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # A role deleted and made anew under the same id (new uid): the old draft and picks cannot be saved into it.
            nexus_ops = next(x for x in app_roles if x["id"] == "nexus_ops")
            original_role = deepcopy(nexus_ops)
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            page.get_by_role("option", name=re.compile("^Budi")).click()
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            template_puts.clear(); member_patches.clear()
            nexus_ops.update(uid="u-nexus_ops_2", name="Nexus operations", permissions=["nexus:tickets:view"], version=1, members=[])
            reconnect()
            expect(page.get_by_text("This role was deleted and made anew.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save people", exact=True)).to_be_disabled()
            expect(page.get_by_role("option", name=re.compile("^Budi"))).to_have_attribute("aria-disabled", "true")
            shot("role-made-anew")
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            expect(page.get_by_text("This role was deleted and made anew.", exact=True).filter(visible=True)).to_be_visible()
            expect(page.get_by_role("button", name="Delete Nexus operations", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Save role", exact=True)).to_be_disabled()
            page.get_by_role("button", name="Reload role", exact=True).filter(visible=True).click()
            expect(page.get_by_role("checkbox", name="nexus:tickets:view", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()
            expect(page.get_by_role("button", name="Delete Nexus operations", exact=True)).to_be_visible()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            expect(page.get_by_role("option", name=re.compile("^Budi"))).to_have_attribute("aria-checked", "false")
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            template_puts.clear(); member_patches.clear()
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_role("region", name="Unsaved changes", exact=True)).to_have_count(0)
            assert len(template_puts) == 1 and template_puts[0][1].get("uid") == "u-nexus_ops_2", template_puts
            assert member_patches == [], member_patches
            nexus_ops.clear(); nexus_ops.update(original_role)
            page.reload()
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # A role first read as gone, then made anew: the sentence keeps Reload role on Permissions.
            nexus_ops = next(x for x in app_roles if x["id"] == "nexus_ops")
            app_roles[:] = [x for x in app_roles if x["id"] != "nexus_ops"]
            reconnect()
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            expect(page.get_by_text("This role was deleted elsewhere.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Reload role", exact=True)).to_have_count(0)
            app_roles.append({"id": "nexus_ops", "uid": "u-nexus_ops_3", "name": "Nexus operations", "permissions": ["nexus:tickets:view"], "version": 1, "members": []})
            reconnect()
            expect(page.get_by_text("This role was deleted and made anew.", exact=True).filter(visible=True)).to_be_visible()
            expect(page.get_by_role("button", name="Reload role", exact=True).filter(visible=True)).to_be_visible()
            nexus_ops = next(x for x in app_roles if x["id"] == "nexus_ops")
            nexus_ops.clear(); nexus_ops.update(original_role)
            page.reload()
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # A save refused because the role was made anew on the server: the sentence and Reload role appear, nothing is written.
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            template_puts.clear()
            nexus_ops.update(uid="u-nexus_ops_4", permissions=["nexus:tickets:view"], version=1)
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("This role was deleted and made anew.", exact=True).filter(visible=True)).to_be_visible()
            expect(page.get_by_role("button", name="Reload role", exact=True).filter(visible=True)).to_be_visible()
            assert len(template_puts) == 1 and template_puts[0][1].get("uid") == "u-nexus_ops", template_puts
            assert nexus_ops["permissions"] == ["nexus:tickets:view"] and nexus_ops["version"] == 1, nexus_ops
            nexus_ops.clear(); nexus_ops.update(original_role)
            page.reload()
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # The people cannot be read, so the picker is off the page; meanwhile another administrator gives Budi the role.
            # The pick is true now and nothing is unsaved: leaving does not ask.
            nexus_ops = next(x for x in app_roles if x["id"] == "nexus_ops")
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            budi_opt.click()
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            fail_members_get[0] = True
            nexus_ops["members"] = ["m-ratna", "m-devi", "m-budi"]
            reconnect()
            expect(page.get_by_text("Could not load people", exact=True)).to_be_visible()
            expect(page.get_by_role("tab", name=re.compile(r"^People\s*3$"))).to_be_visible()  # the role was read again
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles")
            expect(leave).to_have_count(0)
            fail_members_get[0] = False
            nexus_ops["members"] = ["m-ratna", "m-devi"]
            page.goto(origin + "/orgs/noovoleum/roles/nexus_ops")
            expect(page.get_by_role("heading", name="Nexus operations", exact=True)).to_be_visible()

            # Vanished/extra permissions are NEVER silently dropped on save: saving while still checked sends them!
            # Real server answers 400 invalid_template for `*` / not-grantable, and 403 outside_ceiling for unregistered.
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            template_puts.clear()
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Some selected permissions can’t be part of a role. Remove them before saving.", exact=True)).to_be_visible()
            assert len(template_puts) == 1
            for extra_p in ("nexus:retired:old", "ghostapp:legacy:read", "nexus:box:*", "ucoapp:station:restrict"):
                assert extra_p in template_puts[0][1]["permissions"], template_puts

            # After removing * and not-grantable, saving while unregistered remain returns 403 outside_ceiling -> plain sentence!
            wildcard_box.click()
            nongrantable_restrict.click()
            template_puts.clear()
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Remove permissions that are no longer registered before saving: nexus:retired:old, ghostapp:legacy:read.", exact=True)).to_be_visible()
            assert len(template_puts) == 1
            for extra_p in ("nexus:retired:old", "ghostapp:legacy:read"):
                assert extra_p in template_puts[0][1]["permissions"], template_puts

            # Unchecking the remaining 2 unregistered permissions removes them; test changed-meanwhile (409 template_version) + Reload role!
            vanished_nexus.click()
            vanished_ghost.click()
            expect(unsaved).to_contain_text("1 added, 4 removed")
            force_version_conflict[0] = True
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("Someone else changed this role while you were editing.", exact=False)).to_be_visible()
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(page.get_by_role("heading", name="Nexus operations (updated)", exact=True)).to_be_visible()
            expect(unsaved).to_have_count(0)

            # S3: Surrounding spaces alone are no change; saving a name with trailing space trims it and clears UnsavedBar!
            name_in = page.get_by_label("Name", exact=True)
            name_in.fill("  Nexus operations (updated)  ")
            expect(unsaved).to_have_count(0)
            # Remove all 4 extra permissions + rename with trailing space -> save -> clean and trimmed!
            page.get_by_role("checkbox", name="nexus:retired:old", exact=True).click()
            page.get_by_role("checkbox", name="ghostapp:legacy:read", exact=True).click()
            page.get_by_role("checkbox", name="nexus:box:*", exact=True).click()
            page.get_by_role("checkbox", name="ucoapp:station:restrict", exact=True).click()
            name_in.fill("Nexus operations trimmed  ")
            template_puts.clear()
            unsaved.get_by_role("button", name="Save role", exact=True).click()
            expect(unsaved).to_have_count(0)
            expect(name_in).to_have_value("Nexus operations trimmed")
            assert len(template_puts) == 1 and template_puts[0][1]["name"] == "Nexus operations trimmed", template_puts
            for extra_p in ("nexus:retired:old", "ghostapp:legacy:read", "nexus:box:*", "ucoapp:station:restrict"):
                assert extra_p not in template_puts[0][1]["permissions"], template_puts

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
            del_btn = page.get_by_role("button", name="Delete Nexus operations trimmed", exact=True)
            desc_id = del_btn.get_attribute("aria-describedby")
            assert "People with this role now: 2" in page.locator(f"#{desc_id}").text_content()
            hold(del_btn, ms=250)
            page.wait_for_timeout(1300)
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/nexus_ops"))
            hold(del_btn)
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("link", name="Nexus operations trimmed")).to_have_count(0)

            # Platform role page: /v1/apps held/failed and ceiling held/failed never label stored permissions "No longer registered".
            apps_mode[0] = "hold"
            parked_apps.clear()
            page.goto(origin + "/orgs/noovoleum/roles/nexus_manager")
            expect(page.get_by_role("heading", name="Nexus manager", exact=True)).to_be_visible()
            expect(page.locator('[aria-label="Loading permissions"]')).to_be_visible()
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            while parked_apps:
                parked_apps.pop().fulfill(json=APPS)
            apps_mode[0] = "ok"
            expect(page.get_by_role("checkbox", name="nexus:box:edit", exact=True)).to_be_enabled()

            apps_mode[0] = "fail"
            page.reload()
            expect(page.get_by_text("Could not load the apps, so permissions can’t be edited. Reload the page to try again.", exact=True)).to_be_visible()
            expect(page.get_by_role("searchbox", name="Search permissions", exact=True)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            apps_mode[0] = "ok"

            ceiling_mode[0] = "hold"
            parked_ceilings.clear()
            page.reload()
            expect(page.get_by_role("heading", name="Nexus manager", exact=True)).to_be_visible()
            expect(page.locator('[aria-label="Loading permissions"]')).to_be_visible()
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_role("button", name="Bulk select", exact=True)).to_have_count(0)
            while parked_ceilings:
                req_c, org_c = parked_ceilings.pop()
                req_c.fulfill(json=ceilings[org_c])
            ceiling_mode[0] = "ok"
            expect(page.get_by_role("checkbox", name="nexus:box:edit", exact=True)).to_be_enabled()

            ceiling_mode[0] = "fail"
            page.reload()
            expect(page.get_by_text("Could not load the apps, so permissions can’t be edited. Reload the page to try again.", exact=True)).to_be_visible()
            expect(page.get_by_role("searchbox", name="Search permissions", exact=True)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            ceiling_mode[0] = "ok"

            # m1: Stored `*` alone renders with resource title "Every resource" and removable "Every action" checkbox.
            app_roles.append({"id": "star_only", "uid": "u-star_only", "name": "Star only", "permissions": ["*"], "version": 1, "members": []})
            page.goto(origin + "/orgs/noovoleum/roles/star_only")
            expect(page.get_by_role("heading", name="Star only", exact=True)).to_be_visible()
            star_sec = page.locator('section[aria-label="*"]')
            expect(star_sec.get_by_text("Every resource", exact=True)).to_be_visible()
            expect(star_sec.get_by_text("Can’t be part of a role.", exact=True)).to_be_visible()
            star_cb = star_sec.get_by_role("checkbox", name="*", exact=True)
            expect(star_cb).to_be_checked()
            expect(star_sec.get_by_text("Every action", exact=True)).to_be_visible()
            star_cb.click()
            expect(star_cb).not_to_be_checked()
            expect(star_cb).to_be_disabled()
            page.get_by_role("region", name="Unsaved changes").get_by_role("button", name="Discard", exact=True).click()
            app_roles[:] = [x for x in app_roles if x["id"] != "star_only"]

            # RolesTable search field stays visible while holding text even if rows drops to <= 5.
            extra_roles = [
                {"id": f"extra_{i}", "uid": f"u-extra_{i}", "name": f"Extra role {i}", "permissions": ["nexus:tickets:view"], "version": 1, "members": []}
                for i in range(3)
            ]
            app_roles.extend(extra_roles)
            page.goto(origin + "/orgs/noovoleum/roles")
            role_search = page.get_by_role("searchbox", name="Search roles", exact=True)
            expect(role_search).to_be_visible()
            role_search.fill("ticket")
            expect(page.get_by_role("link", name="Ticket viewer", exact=True)).to_be_visible()
            # Drop server role count to 5 (<= 5) and trigger reconnect refetch while search text is active.
            app_roles[:] = [x for x in app_roles if x["id"] != "extra_2"]
            before_gets = templates_get_count[0]
            reconnect()
            for _ in range(100):
                if templates_get_count[0] > before_gets:
                    break
                page.wait_for_timeout(50)
            assert templates_get_count[0] > before_gets, "roles list did not refetch"
            expect(role_search).to_be_visible()
            expect(role_search).to_have_value("ticket")
            role_search.fill("")
            expect(role_search).to_be_visible()
            app_roles[:] = [x for x in app_roles if not x["id"].startswith("extra_")]

            # App-role rows wait for the catalog too instead of calling permissions unregistered.
            for mode, key in [(apps_mode, "apps"), (ceiling_mode, "limit")]:
                for state in ("hold", "fail"):
                    mode[0] = state
                    page.goto(origin + "/orgs/noovoleum/roles")
                    row = page.locator("tbody tr", has_text="Portal staff")
                    expect(row.get_by_text("Loading access…" if state == "hold" else "Could not load access", exact=True).filter(visible=True)).to_be_visible()
                    expect(page.get_by_text("no longer registered", exact=False)).to_have_count(0)
                    expect(page.get_by_text("Unavailable", exact=False)).to_have_count(0)
                    shot(f"platform-roles-{key}-{state}")
                    mode[0] = "ok"
                    while parked_apps:
                        parked_apps.pop().fulfill(json=APPS)
                    while parked_ceilings:
                        r_c, org_c = parked_ceilings.pop()
                        r_c.fulfill(json=ceilings[org_c])

            # 3. Ordinary (tenant) organization: built-in rows stay, /v1/apps & ceiling held/failed, M9/m4 plain refusal,
            #    truncated 1,000-member list (no exact count, "—" for 0, no number in delete), role named "new",
            #    People unsaved leave guard, changed-meanwhile refusal, and M2 deleted elsewhere.
            page.goto(origin + "/orgs/nusantara/roles")
            role_list = origin + "/orgs/nusantara/roles"
            owner_row = page.locator("tbody tr").filter(has=page.get_by_role("link", name="owner", exact=True))
            expect(owner_row.get_by_text("Built-in", exact=True).filter(visible=True)).to_be_visible()
            if not phone:
                expect(owner_row.get_by_text("8 of 10", exact=True)).to_be_visible()
                expect(owner_row.get_by_role("button", name="Nexus 23 of 24", exact=True)).to_be_visible()
                assert owner_row.get_by_text(re.compile(r"\b0 of ")).count() == 0, "a built-in role names only the apps this organization has"
            expect(page.get_by_role("table", name="Roles", exact=True)).to_be_visible()
            full = page.locator("tbody tr", has_text="full_ops")
            expect(full.get_by_text("Nexus 23", exact=True) if phone else full.get_by_role("button", name="23 of 24", exact=True)).to_be_visible()
            shot("tenant-roles-list")
            if not phone:
                # At every width the line settles on chips or a count; it never goes back and forth between them.
                swings = owner_row.get_by_text("8 of 10", exact=True).evaluate("""async (count) => {
                    const line = count.parentElement.parentElement, chips = line.querySelector(":scope > div > span"), frame = () => new Promise(requestAnimationFrame)
                    const bad = [], seen = new Set()
                    for (let w = 700; w >= 160; w -= 6) {
                        line.style.width = w + "px"
                        for (let i = 0; i < 4; i++) await frame()
                        let turns = 0, was = chips.hidden
                        for (let i = 0; i < 8; i++) { await frame(); if (chips.hidden !== was) { turns++; was = chips.hidden } }
                        seen.add(was)
                        if (turns) bad.push([w, turns])
                    }
                    line.style.width = ""
                    return { bad, both: seen.size === 2 }
                }""")
                assert swings == {"bad": [], "both": True}, ("access line flickers", swings)
                owner_row.get_by_role("button", name="Members", exact=True).hover()
                expect(page.locator('[data-slot="hover-card-content"]')).to_contain_text("change roles")
                shot("role-hover")
                page.mouse.move(0, 0)
            owner_row.get_by_role("button", name="Actions for owner").click()
            expect(page.get_by_role("menuitem", name="People")).to_be_visible()
            shot("role-menu")
            page.keyboard.press("Escape")
            for state in ("loading", "failed", "empty", "unreadable"):
                parked = []
                if state == "unreadable":
                    page.route("**/v1/me", lambda r: r.fulfill(json={**me_state, "orgs": [], "orgRead": False, "orgManage": False}), times=1)
                else:
                    page.route("**/api/auth/organization/list-roles?*", lambda r: parked.append(r) if state == "loading" else r.fulfill(status=500 if state == "failed" else 200, json=[]), times=1)
                page.reload()
                expect(owner_row).to_be_visible()
                if state == "loading":
                    expect(page.get_by_role("status", name="Loading roles")).to_be_visible()
                else:
                    expect(page.get_by_text({"failed": "Could not load custom roles.", "empty": "No custom roles yet", "unreadable": "You can’t see custom roles here"}[state], exact=True)).to_be_visible()
                shot("custom-" + state)
                for r in parked:
                    r.fulfill(json=tenant_roles)
            for mode, key in [(apps_mode, "apps"), (ceiling_mode, "limit")]:
                for state in ("hold", "fail"):
                    mode[0] = state
                    page.reload()
                    expect(owner_row.get_by_text("Loading access…" if state == "hold" else "Could not load access", exact=True).filter(visible=True)).to_be_visible()
                    expect(full).to_be_visible()
                    assert full.get_by_text("Loading access…" if state == "hold" else "Could not load access", exact=True).filter(visible=True).is_visible(), "custom role access waits for the catalog"
                    shot(f"roles-{key}-{state}")
                    mode[0] = "ok"
                    while parked_apps:
                        parked_apps.pop().fulfill(json=APPS)
                    while parked_ceilings:
                        r, org = parked_ceilings.pop()
                        r.fulfill(json=ceilings[org])
            page.reload()
            expect(full).to_be_visible()

            tenant = me_state["orgs"][1]
            limit = ceilings["nusantara"]
            APPS.append({"app": "sso", "audience": "https://sso.example", "updatedAt": "2026-12-01T00:00:00Z",
                         "permissions": ["sso:connection:read", "sso:connection:manage"]})
            limit["permissions"].append("sso:connection:*")
            limit["blocked"] = ["nexus:box:edit"]
            for role in ("owner", "admin", "member"):
                page.goto(role_list + "/" + role)
                expect(page.get_by_text("Read-only.", exact=True)).to_be_visible()
                auth = page.locator('section[aria-label="NoovAuth"]')
                expect(auth.get_by_role("button", name="NoovAuth")).to_have_attribute("aria-expanded", "false" if role == "member" else "true")
                expect(page.get_by_role("button", name=re.compile("^Delete|Bulk select"))).to_have_count(0)
                if role == "member":
                    expect(page.get_by_role("checkbox")).to_have_count(0)
                else:
                    expect(auth.get_by_role("checkbox", checked=True)).to_have_count(10)
                    expect(check("nexus:box:read")).to_be_checked()
                    expect(check("nexus:box:edit")).not_to_be_checked()
                    expect(check("nexus:box:edit")).to_be_disabled()
                shot("role-" + role)
                page.get_by_role("tab", name=re.compile("^People")).click()
                expect(page.get_by_role("list", name="People with this role").get_by_role("listitem")).to_have_count(len(members) if role == "member" else 1)
                expect(page.get_by_role("option")).to_have_count(0)
                shot("role-" + role + "-people")
            limit["blocked"].extend(["sso:connection:read", "sso:connection:manage"])
            page.goto(role_list + "/owner")
            expect(auth.get_by_role("checkbox", checked=True)).to_have_count(8)
            expect(check("sso:connection:manage")).not_to_be_checked()
            shot("role-owner-no-sso")
            for mode, key in [(apps_mode, "apps"), (ceiling_mode, "limit")]:
                for state in ("hold", "fail"):
                    mode[0] = state
                    page.reload()
                    if state == "hold":
                        expect(page.locator('[aria-label="Loading permissions"]')).to_be_visible()
                    else:
                        expect(page.get_by_text("Could not load the apps", exact=False)).to_be_visible()
                    expect(page.get_by_role("checkbox")).to_have_count(0)
                    shot(f"owner-{key}-{state}")
                    mode[0] = "ok"
                    while parked_apps:
                        parked_apps.pop().fulfill(json=APPS)
                    while parked_ceilings:
                        r, org = parked_ceilings.pop()
                        r.fulfill(json=ceilings[org])
            limit["blocked"] = ["nexus:box:edit"]
            original = deepcopy(me_state)
            me_state.update(orgRead=False, orgManage=False)
            tenant.update(role="editor", permissions=["nexus:box:read", "sso:connection:read"])
            for right in ("member:create", "member:update"):
                tenant["may"] = ["ac:read", right]
                page.goto(role_list)
                expect(page.get_by_text(re.compile("^\\d+ roles · 3 built-in$|You can’t see custom roles here")).first).to_be_visible()
                assert page.get_by_role("link", name="dispatcher", exact=True).is_visible(), "custom role list: " + right
            # Only ac:create, and only ac:delete: each still reads the list.
            for right in ("ac:create", "ac:delete"):
                tenant["may"] = [right]
                page.goto(role_list)
                expect(page.get_by_role("link", name="dispatcher", exact=True)).to_be_visible()

            tenant["may"] = ["ac:read", "ac:update", "ac:delete", "member:create", "audit:read"]
            tenant_roles.append({"role": "assistant", "id": "ra", "permission": {"audit": ["read"], "nexus:box": ["read"]}})
            page.goto(role_list + "/assistant")
            expect(check("ac:read")).to_have_count(0)
            expect(check("ac:update")).to_be_enabled()
            assert check("member:delete").is_disabled(), "unheld member permission"
            assert check("sso:connection:manage").is_disabled(), "unheld single sign-on permission"
            expect(page.get_by_text("Whoever manages single sign-on", exact=False)).to_be_visible()
            expect(auth.get_by_text("You don’t have this yourself", exact=False).first).to_be_visible()
            expect(check("nexus:box:edit")).to_be_disabled()
            shot("role-custom")

            def refresh_role(permission):
                tenant_roles[-1]["permission"] = permission
                with page.expect_response("**/api/auth/organization/list-roles?*") as response:
                    reconnect()
                response.value.finished()
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))")

            changed = {"audit": ["read"], "member": ["create"], "nexus:box": ["read"]}
            refresh_role(changed)
            assert check("member:create").is_checked(), "clean editor must follow the latest role"
            check("ac:update").click()
            refresh_role({"audit": ["read"]})
            assert check("ac:update").is_checked() and check("member:create").is_checked(), "refresh replaced draft"
            save_role = page.get_by_role("button", name="Save role", exact=True)
            with page.expect_response(lambda r: r.request.method == "PUT" and "/roles/assistant" in r.url) as put_response:
                save_role.click()
            put_response.value.finished()
            assert tenant_updates[-1][2]["was"] == changed, "draft must keep its starting map"
            expect(page.get_by_text("Someone else changed this role", exact=False)).to_be_visible()
            assert check("ac:update").is_checked(), "role_changed"
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(check("member:create")).not_to_be_checked()

            stored = {"ac": ["read"], "audit": ["read"], "nexus:box": ["read", "command"], "team": ["update"],
                      "invitation": ["cancel"], "retired:thing": ["view"], "member": ["create"], "sso:connection": ["read"]}
            tenant_roles[-1]["permission"] = deepcopy(stored)
            limit["blocked"] = ["nexus:box:command"]
            page.reload()
            expect(check("nexus:box:command")).to_be_checked()
            assert check("nexus:box:command").is_disabled() and check("ac:update").is_disabled(), "stored grants must lock editor"
            expect(check("team:update")).to_be_disabled()
            assert not page.get_by_role("button", name="Delete assistant").is_visible(), "stored grants must block delete"
            expect(page.get_by_text("This role includes access you don’t have", exact=False)).to_be_visible()
            assert page.get_by_text("before saving", exact=False).count() == 0, "nothing to save for someone who cannot edit"
            shot("role-beyond-access")
            me_state.update(original)
            page.reload()
            check("nexus:box:command").click()
            expect(check("nexus:box:command")).to_be_disabled()
            for p in ("team:update", "invitation:cancel", "retired:thing:view"):
                expect(save_role).to_be_disabled()
                check(p).click()
                expect(check(p)).to_be_disabled()
            check("ac:update").click()
            save_role.click()
            expect(page.get_by_role("region", name="Unsaved changes")).to_have_count(0)
            assert tenant_updates[-1][0] == "PUT"
            assert tenant_updates[-1][2]["was"] == stored, "was must preserve the entire stored map"
            assert sorted(tenant_updates[-1][2]["permission"]["ac"]) == ["read", "update"]
            tenant_roles.pop()
            limit.pop("blocked")
            limit["permissions"].pop()
            APPS.pop()
            # A stored hidden ac:read survives when the owner changes an app permission.
            tenant_roles.append({"role": "reader", "id": "rr", "permission": {"ac": ["read"], "nexus:box": ["read"]}})
            page.goto(role_list + "/reader")
            expect(check("nexus:box:read")).to_be_checked()
            check("nexus:box:edit").click()
            save_role.click()
            expect(page.get_by_role("region", name="Unsaved changes")).to_have_count(0)
            sent = tenant_updates[-1][2]["permission"]
            assert sent.get("ac") == ["read"] and set(sent) == {"ac", "nexus:box"} and sorted(sent["nexus:box"]) == ["edit", "read"], "stored ac:read must survive a save"
            tenant_roles.pop()
            page.goto(role_list + "/-/new")
            page.get_by_label("Name", exact=True).fill("editor")
            check("ac:update").click()
            for code, words in [("role_exists", "already exists"), ("role_name_in_use", "still uses this name"), ("too_many_roles", "100 custom roles")]:
                tenant_update_error[0] = (409, code)
                save_role.click()
                expect(page.get_by_role("alert").filter(has_text=words)).to_be_visible()
                assert check("ac:update").is_checked() and page.get_by_label("Name", exact=True).input_value() == "editor", code
                shot(code)
            save_role.click()
            expect(page).to_have_url(role_list)
            assert tenant_updates[-1] == ("PUT", "editor", {"was": None, "permission": {"ac": ["update", "read"]}}), "ac:read required"
            page.get_by_role("link", name="editor", exact=True).click()
            expect(check("ac:update")).to_be_checked()
            check("member:create").click()
            tenant_update_error[0] = (409, "role_in_use")
            hold(page.get_by_role("button", name="Delete editor", exact=True))
            expect(page.get_by_role("alert").filter(has_text="still uses this role")).to_be_visible()
            assert check("member:create").is_checked(), "role_in_use"
            shot("role_in_use")
            page.evaluate("""() => {
              window.falseDeletion = false
              new MutationObserver(records => {
                for (const record of records) for (const node of record.addedNodes) {
                  if (node.textContent?.includes('This role was deleted elsewhere.')) window.falseDeletion = true
                }
              }).observe(document.body, {childList: true, subtree: true})
            }""")
            hold(page.get_by_role("button", name="Delete editor", exact=True))
            expect(page).to_have_url(role_list)
            assert tenant_updates[-1] == ("DELETE", "editor", None)
            expect(page.get_by_role("link", name="editor", exact=True)).to_have_count(0)
            assert not page.evaluate("window.falseDeletion"), "successful delete reported as external deletion"

            # ac:create alone offers a new role; ac:delete alone offers Delete on an existing role.
            me_state["orgs"][1]["may"] = ["ac:read", "ac:create"]
            page.goto(role_list)
            expect(page.get_by_role("link", name="New role", exact=True)).to_be_visible()
            page.goto(role_list + "/-/new")
            expect(page.get_by_label("Name", exact=True)).to_be_enabled()
            page.goto(role_list + "/full_ops")
            expect(page.get_by_role("button", name="Delete full_ops", exact=True)).to_have_count(0)
            expect(check("nexus:box:read")).to_be_disabled()
            me_state["orgs"][1]["may"] = ["ac:read", "ac:delete"]
            page.goto(role_list)
            expect(page.get_by_role("link", name="New role", exact=True)).to_have_count(0)
            page.goto(role_list + "/full_ops")
            expect(page.get_by_role("button", name="Delete full_ops", exact=True)).to_be_visible()
            expect(check("nexus:box:read")).to_be_disabled()
            shot("role-delete-only")
            # member:* alone stores the hidden ac:read the provider needs to list a custom role.
            me_state["orgs"][1]["may"] = ["ac:read", "ac:create"]
            page.goto(role_list + "/-/new")
            page.get_by_label("Name", exact=True).fill("inviter")
            check("member:create").click()
            save_role.click()
            expect(page).to_have_url(role_list)
            assert tenant_updates[-1] == ("PUT", "inviter", {"was": None, "permission": {"ac": ["read"], "member": ["create"]}}), "ac:read stored with member:*"
            tenant_roles[:] = [r for r in tenant_roles if r["role"] != "inviter"]
            me_state["orgs"][1].pop("may")

            # A role with access the viewer lacks says so only to people who may change roles.
            saved_viewer = deepcopy(me_state)
            me_state["orgs"][1].update(role="member", permissions=[], may=["ac:read"])
            page.goto(role_list + "/dispatcher")
            expect(check("nexus:box:read")).to_be_visible()
            assert page.get_by_text("This role includes access you don’t have", exact=False).count() == 0, "notice only for people who can change roles"
            assert page.get_by_role("button", name="Save role", exact=True).count() == 0 and page.get_by_role("button", name="Delete dispatcher", exact=True).count() == 0, "notice only for people who can change roles"
            me_state["orgs"][1].update(role="editor", permissions=[], may=["ac:read", "ac:create"], eligible=False)
            org_eligible[0] = False
            page.goto(role_list + "/dispatcher")
            expect(check("nexus:box:read")).to_be_visible()
            assert page.get_by_text("This role includes access you don’t have", exact=False).count() == 0, "notice only for people who can change roles"
            assert page.get_by_role("button", name="Save role", exact=True).count() == 0 and page.get_by_role("button", name="Delete dispatcher", exact=True).count() == 0, "notice only for people who can change roles"
            org_eligible[0] = True
            me_state.clear()
            me_state.update(saved_viewer)

            # An instance admin outside an inactive organization sees it inactive on the list and built-in pages.
            saved_me = deepcopy(me_state)
            me_state["orgs"] = [o for o in me_state["orgs"] if o["id"] != "nusantara"]
            me_state.update(orgRead=True, orgManage=True)
            org_eligible[0] = False
            page.goto(role_list)
            owner_out = page.locator("tbody tr").filter(has=page.get_by_role("link", name="owner", exact=True))
            expect(owner_out.get_by_text("Organization inactive", exact=True).filter(visible=True)).to_be_visible()
            for role in ("owner", "admin"):
                with page.expect_response("**/v1/engine/orgs/nusantara/members*"):
                    page.goto(role_list + "/" + role)
                expect(page.get_by_text("Read-only.", exact=True)).to_be_visible()
                page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
                assert page.get_by_text("This organization is inactive.", exact=True).is_visible(), "inactive organization must show as inactive outside it"
                expect(page.get_by_role("checkbox")).to_have_count(0)
            page.goto(role_list + "/dispatcher?tab=people")
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            assert page.get_by_text("Choose who holds this role.", exact=False).count() == 0, "inactive organization cannot change people"
            # Unknown is not active: while the member list is still being read, nobody is offered.
            org_eligible[0] = True
            parked_members = []
            page.route("**/v1/engine/orgs/nusantara/members", lambda r: parked_members.append(r), times=1)
            page.goto(role_list + "/dispatcher?tab=people")
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            assert page.get_by_text("Choose who holds this role.", exact=False).count() == 0, "unknown organization activity is not active"
            assert page.get_by_role("combobox", name="Search people", exact=True).count() == 0, "unknown organization activity is not active"
            while parked_members:
                parked_members.pop().fulfill(json={"eligible": True, "more": False, "items": [
                    {"id": m["id"], "user_id": m["user"]["id"], "name": m["user"]["name"], "email": m["user"]["email"],
                     "role": m["role"], "created_at": m["createdAt"]} for m in members[:1000]]})
            expect(page.get_by_role("combobox", name="Search people", exact=True)).to_be_visible()
            me_state.clear()
            me_state.update(saved_me)
            page.goto(role_list)

            # Tenant create page at /roles/-/new allows a role called "new", which opens with both tabs and can be deleted.
            page.get_by_role("link", name="New role", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles/-/new")
            page.get_by_label("Name", exact=True).fill("new")
            page.locator('section[aria-label="Nexus"] button[aria-expanded]').first.click()  # a new role starts with only the first app open
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            page.get_by_role("link", name="new", exact=True).click()
            expect(page).to_have_url(re.compile(r"/orgs/nusantara/roles/new(\?tab=permissions)?$"))
            expect(page.get_by_role("tab", name=re.compile(r"^Permissions"))).to_be_visible()
            expect(page.get_by_role("tab", name=re.compile(r"^People"))).to_be_visible()
            hold(page.get_by_role("button", name="Delete new", exact=True))
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            expect(page.get_by_role("link", name="new", exact=True)).to_have_count(0)

            # Truncated tenant members (more than 1,000): 0 holders -> "—" (not "Nobody"), N holders -> "N+ people",
            # People tab shows "N+" (never exact 0), UnsavedBar omits count, delete text names no number.
            members_override[0] = list(members) + [
                {"id": f"m-extra-{i}", "role": "member", "createdAt": "2026-10-05T00:00:00Z", "user": {"id": f"extra-{i}", "name": f"Member {i}", "email": f"m{i}@nusantara.example"}}
                for i in range(1001 - len(members))
            ]
            page.reload()
            expect(page.get_by_text("1,000+ people", exact=True)).to_be_visible()
            shot("roles-partial")
            full_ops_row = page.locator("tbody tr", has_text="full_ops")
            expect(full_ops_row.get_by_text("—", exact=True)).to_be_visible()
            expect(full_ops_row.get_by_text("Nobody", exact=True)).to_have_count(0)
            expect(page.locator("tbody tr", has_text="dispatcher").get_by_text("2+ people", exact=True)).to_be_visible()
            full_ops_row.get_by_role("link", name="full_ops", exact=True).click()
            expect(page.get_by_role("tab", name="People", exact=True)).to_be_visible()
            del_full = page.get_by_role("button", name="Delete full_ops", exact=True)
            del_full_desc = page.locator(f"#{del_full.get_attribute('aria-describedby')}").text_content() or ""
            assert "No member or pending invitation may have this role." in del_full_desc, del_full_desc
            assert "People with this role now:" not in del_full_desc, del_full_desc
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            expect(page.get_by_role("region", name="Unsaved changes")).to_contain_text("Changes reach members within 5 minutes.")
            page.get_by_role("region", name="Unsaved changes").get_by_role("button", name="Discard", exact=True).click()
            page.goto(origin + "/orgs/nusantara/roles/dispatcher")
            expect(page.get_by_role("tab", name="People 2+", exact=True)).to_be_visible()
            # A list that is not the whole list: the picker names no counts of what it loaded.
            page.get_by_role("tab", name="People 2+", exact=True).click()
            expect(page.get_by_role("button", name="All", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Selected", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name=re.compile(r"^All \d+$"))).to_have_count(0)
            expect(page.get_by_role("button", name=re.compile(r"^Selected \d+$"))).to_have_count(0)
            expect(page.get_by_text(re.compile(r"^\d+ of \d+$"))).to_have_count(0)
            shot("partial-picker")
            del_disp = page.get_by_role("button", name="Delete dispatcher", exact=True)
            del_disp_desc = page.locator(f"#{del_disp.get_attribute('aria-describedby')}").text_content() or ""
            assert "No member or pending invitation may have this role." in del_disp_desc, del_disp_desc
            assert "People with this role now:" not in del_disp_desc, del_disp_desc
            expect(del_disp).to_be_disabled()
            page.goto(role_list + "/member?tab=people")
            expect(page.get_by_role("tab", name="People 1,000+", exact=True)).to_be_visible()
            expect(page.get_by_text("Only the first 1,000 members are included here.")).to_be_visible()
            members_override[0] = None

            # 150 people, a pictured holder at place 140: the face in the Roles table, and the person with their
            # picture in the editable People tab.
            members_override[0] = [
                {"id": "m-ratna", "role": "owner", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example"}},
                *[{"id": f"m-p{i}", "role": "member", "createdAt": "2026-10-02T03:00:00Z", "user": {"id": f"u{i}", "name": f"Person {i:03d}", "email": f"person.{i:03d}@nusantara.example"}} for i in range(1, 140)],
                {"id": "m-p140", "role": "full_ops", "createdAt": "2026-10-02T03:00:00Z", "image": "/v1/engine/users/u140/avatar?v=1",
                 "user": {"id": "u140", "name": "Person 140", "email": "person.140@nusantara.example"}},
                *[{"id": f"m-p{i}", "role": "member", "createdAt": "2026-10-02T03:00:00Z", "user": {"id": f"u{i}", "name": f"Person {i:03d}", "email": f"person.{i:03d}@nusantara.example"}} for i in range(141, 150)],
            ]
            page.goto(origin + "/orgs/nusantara/roles")
            pic_row = page.locator("tbody tr", has_text="full_ops")
            expect(pic_row.locator('img[src="/v1/engine/users/u140/avatar?v=1"]')).to_be_visible()
            shot("role-face")
            pic_row.get_by_role("link", name="full_ops", exact=True).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            people_search = page.get_by_role("combobox", name="Search people", exact=True)
            expect(people_search).to_be_visible()
            people_search.fill("person.140")
            pic_option = page.get_by_role("option", name=re.compile("^Person 140"))
            expect(pic_option.locator('img[src="/v1/engine/users/u140/avatar?v=1"]')).to_be_visible()
            expect(pic_option.get_by_text("Person 140", exact=True)).to_be_visible()
            shot("role-people-face")
            members_override[0] = None

            # A pick somebody else has made true meanwhile is no longer unsaved: the picker says "No changes" and
            # leaving the page does not ask.
            page.goto(origin + "/orgs/nusantara/roles/dispatcher")
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            page.get_by_role("option", name=re.compile("^Sari")).click()
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            members[3]["role"] = "dispatcher"  # another administrator gives her the role
            reconnect()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save people", exact=True)).to_be_disabled()
            expect(page.get_by_role("button", name="Undo", exact=True)).to_be_disabled()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(page.get_by_role("alertdialog", name="Leave without saving?")).to_have_count(0)
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            members[3]["role"] = "member"

            # Losing membership and directory access also hides the role itself. Hold the member refresh so we can
            # tell whether the page actually left the old member query, not just whether the controls disappeared.
            page.goto(origin + "/orgs/nusantara/roles/dispatcher?tab=people")
            expect(page.get_by_role("tab", name="People 2", exact=True)).to_be_visible()
            delete = page.get_by_role("button", name="Delete dispatcher", exact=True)
            expect(delete).to_have_accessible_description(re.compile("People with this role now: 2"))
            page.get_by_role("option", name=re.compile("^Sari")).click()
            held_me, held_members = [], []
            page.route("**/v1/me", lambda r: held_me.append(r), times=1)
            page.route("**/v1/engine/orgs/nusantara/members", lambda r: held_members.append(r), times=1)
            page.evaluate("""() => {
                const send = window.fetch
                window.fetch = (url, init) => {
                    if (url === '/v1/engine/orgs/nusantara/members') window.memberRead = init.signal
                    return send(url, init)
                }
            }""")
            page.get_by_role("button", name="Save people", exact=True).click()
            for _ in range(100):
                if held_me and held_members:
                    break
                page.wait_for_timeout(50)
            assert held_me and held_members and not page.evaluate("window.memberRead.aborted")
            held_me.pop().fulfill(json={**me_state, "orgRead": False, "orgManage": False, "orgs": []})
            expect(page.get_by_text("You can’t see custom roles here", exact=True)).to_be_visible()
            expect(page.get_by_role("tab", name=re.compile(r"^People"))).to_have_count(0)
            expect(delete).to_have_count(0)
            expect(page.get_by_text("People with this role now:", exact=False)).to_have_count(0)
            assert page.evaluate("window.memberRead.aborted"), "the role kept the member read after access was lost"
            members[3]["role"] = "member"

            # A save that half succeeded leaves no pick behind: once the refresh shows A held, A's pick is gone for
            # good, so a later grant to C sends C alone.
            page.goto(origin + "/orgs/nusantara/roles/full_ops")
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            page.get_by_role("option", name=re.compile("^Devi")).click()
            page.get_by_role("option", name=re.compile(r"^Sari")).click()
            expect(page.get_by_text("2 added, not saved yet", exact=True)).to_be_visible()
            patch_refuse[0] = "m-sari"
            page.get_by_role("button", name="Save people", exact=True).click()
            expect(page.get_by_text("You don’t have access to this action.", exact=True)).to_be_visible()
            patch_refuse[0] = None
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()  # Devi is held now: her pick is gone
            page.get_by_role("option", name=re.compile(r"^Sari")).click()  # untick her
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            members[1]["role"] = "admin,dispatcher"  # another administrator takes Devi's new role away
            reconnect()
            member_patches.clear()
            page.get_by_role("option", name=re.compile(r"^Sari")).click()
            page.get_by_role("button", name="Save people", exact=True).click()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            assert [p[0] for p in member_patches] == ["m-sari"], member_patches
            shot("half-saved-picks")
            members[1]["role"] = "admin,dispatcher"
            members[3]["role"] = "member"

            # One of two picks gone, then no editable person left: the picker stays, nothing is sent, Save is off,
            # leaving asks and Undo works.
            members_override[0] = [
                {"id": "m-ratna", "role": "owner", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example"}},
                {"id": "m-devi", "role": "admin", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "devi", "name": "Devi Lestari", "email": "devi@nusantara.example"}},
                {"id": "m-budi", "role": "member", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "budi", "name": "Budi Santoso", "email": "budi@nusantara.example"}},
            ]
            page.goto(origin + "/orgs/nusantara/roles/full_ops")
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            page.get_by_role("option", name=re.compile("^Devi")).click()
            page.get_by_role("option", name=re.compile(r"^Budi")).click()
            expect(page.get_by_text("2 added, not saved yet", exact=True)).to_be_visible()
            member_patches.clear()
            members_override[0] = members_override[0][:2]  # Budi goes: one of the two picks is outside the list
            reconnect()
            expect(page.get_by_text("1 person you picked is no longer in this list. Undo to start again.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save people", exact=True)).to_be_disabled()
            members_override[0] = members_override[0][:1]  # no editable person left at all
            reconnect()
            expect(page.get_by_text("2 people you picked are no longer in this list. Undo to start again.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save people", exact=True)).to_be_disabled()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            leave = page.get_by_role("alertdialog", name="Leave without saving?")
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            shot("picks-with-nobody-left")
            page.get_by_role("button", name="Undo", exact=True).click()
            expect(page.get_by_text("Nobody holds this role yet.", exact=True)).to_be_visible()
            assert member_patches == [], member_patches
            members_override[0] = None

            # Tenant role page: /v1/apps held back -> skeleton, no "No longer registered", no checkbox, then picker arrives.
            apps_mode[0] = "hold"
            parked_apps.clear()
            page.goto(origin + "/orgs/nusantara/roles/dispatcher")
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            expect(page.locator('[aria-label="Loading permissions"]')).to_be_visible()
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            while parked_apps:
                parked_apps.pop().fulfill(json=APPS)
            apps_mode[0] = "ok"
            expect(page.get_by_role("checkbox", name="nexus:box:edit", exact=True)).to_be_enabled()

            # Tenant role page: /v1/apps failed -> error sentence only, no picker, no "No longer registered".
            apps_mode[0] = "fail"
            page.reload()
            expect(page.get_by_text("Could not load the apps, so permissions can’t be edited. Reload the page to try again.", exact=True)).to_be_visible()
            expect(page.get_by_role("searchbox", name="Search permissions", exact=True)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            apps_mode[0] = "ok"

            # S2/R1: Slow ceiling on tenant role page shows skeleton, no checkboxes, no "No longer registered", then picker arrives.
            ceiling_mode[0] = "hold"
            parked_ceilings.clear()
            page.reload()
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            expect(page.locator('[aria-label="Loading permissions"]')).to_be_visible()
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_role("button", name="Bulk select", exact=True)).to_have_count(0)
            while parked_ceilings:
                req_c, org_c = parked_ceilings.pop()
                req_c.fulfill(json=ceilings[org_c])
            ceiling_mode[0] = "ok"
            expect(page.get_by_role("checkbox", name="nexus:box:edit", exact=True)).to_be_enabled()

            # S2/R1: Failed ceiling on tenant role page shows error alert only, no picker, no "No longer registered".
            ceiling_mode[0] = "fail"
            page.reload()
            expect(page.get_by_text("Could not load the apps, so permissions can’t be edited. Reload the page to try again.", exact=True)).to_be_visible()
            expect(page.get_by_role("searchbox", name="Search permissions", exact=True)).to_have_count(0)
            expect(page.get_by_role("checkbox")).to_have_count(0)
            expect(page.get_by_role("button", name="Bulk select", exact=True)).to_have_count(0)
            expect(page.get_by_text("No longer registered", exact=False)).to_have_count(0)
            ceiling_mode[0] = "ok"

            # Locked permission when orgRead is False says "contact Noovoleum" instead of link.
            me_state["orgRead"] = False
            page.reload()
            expect(page.get_by_role("checkbox", name="nexus:firmware:deploy", exact=True)).to_be_disabled()
            page.get_by_role("button", name="Why nexus:firmware:deploy is unavailable", exact=True).click()
            popover = page.locator('[data-slot="popover-content"]')
            expect(popover.get_by_text("To add it, contact Noovoleum.", exact=True)).to_be_visible()
            expect(page.get_by_role("link", name="Apps and features", exact=True)).to_have_count(0)
            page.keyboard.press("Escape")
            expect(popover).to_have_count(0)
            # The row under the feature names this organization and, for somebody who may not open the page, only the way to ask.
            tenant_nexus = page.locator('section[aria-label="Nexus"]')
            expect(tenant_nexus.get_by_text("This organization does not have this.", exact=True).first).to_be_visible()
            expect(tenant_nexus.get_by_role("link", name="Allow in Apps and features →", exact=True)).to_have_count(0)
            me_state["orgRead"] = True

            # Tenant People tab unsaved picks survive switching to Permissions and back, and trigger the leave guard!
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            sari_opt = page.get_by_role("option", name=re.compile("^Sari"))
            expect(sari_opt).to_have_attribute("aria-checked", "false")
            sari_opt.click()
            expect(sari_opt).to_have_attribute("aria-checked", "true")
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            expect(sari_opt).to_have_attribute("aria-checked", "true")
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            # A failed refresh of the role keeps the picker and its picks on the page: it still asks, and they are back after Retry.
            fail_tenant_roles_get[0] = True
            reconnect()
            page.get_by_text("The role could not be read again", exact=False).or_(page.get_by_text("Could not load custom roles.", exact=True)).wait_for()
            assert page.get_by_text("The role could not be read again", exact=False).is_visible(), "background read failure must keep the draft and say so"
            assert page.get_by_text("Could not load custom roles.", exact=True).count() == 0, "background read failure must keep the draft and say so"
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            fail_tenant_roles_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(sari_opt).to_have_attribute("aria-checked", "true")
            page.get_by_role("button", name="Undo", exact=True).click()
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()

            # A background read failure keeps the permissions draft, says so, and holds Save until a read succeeds.
            page.goto(role_list + "/dispatcher")
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            check("nexus:box:edit").click()
            expect(save_role).to_be_enabled()
            fail_tenant_roles_get[0] = True
            reconnect()
            page.get_by_text("The role could not be read again", exact=False).or_(page.get_by_text("Could not load custom roles.", exact=True)).wait_for()
            assert page.get_by_text("The role could not be read again", exact=False).is_visible(), "background read failure must keep the draft and say so"
            expect(page.get_by_text("Your changes are still here", exact=False)).to_be_visible()
            assert check("nexus:box:edit").is_checked(), "background read failure lost draft"
            expect(save_role).to_be_disabled()
            shot("role-read-failed")
            fail_tenant_roles_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_text("The role could not be read again", exact=False)).to_have_count(0)
            expect(save_role).to_be_enabled()
            expect(check("nexus:box:edit")).to_be_checked()
            page.get_by_role("region", name="Unsaved changes").get_by_role("button", name="Discard", exact=True).click()
            # With no draft to keep, the failed read says only that it could not be read again.
            fail_tenant_roles_get[0] = True
            reconnect()
            page.get_by_text("The role could not be read again", exact=False).or_(page.get_by_text("Could not load custom roles.", exact=True)).wait_for()
            assert page.get_by_text("The role could not be read again", exact=False).is_visible(), "background read failure must keep the draft and say so"
            assert page.get_by_text("Your changes are still here", exact=False).count() == 0, "no draft to keep"
            fail_tenant_roles_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_text("The role could not be read again", exact=False)).to_have_count(0)

            # Tenant leave dialog still appears on roles.isError!
            page.get_by_role("checkbox", name="nexus:box:edit", exact=True).click()
            page.get_by_role("tab", name=re.compile(r"^People")).click()
            sari_opt.click()
            fail_tenant_roles_get[0] = True
            page.get_by_role("button", name="Save people", exact=True).click()
            expect(page.get_by_text("The role could not be read again", exact=False)).to_be_visible()
            page.get_by_role("main").get_by_role("link", name="Roles", exact=True).click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            fail_tenant_roles_get[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            page.get_by_role("tab", name=re.compile(r"^Permissions")).click()
            page.get_by_role("region", name="Unsaved changes").get_by_role("button", name="Discard", exact=True).click()
            for m in members:
                if m["id"] == "m-sari":
                    m["role"] = "member"
            page.reload()
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()

            # M9/m4: Tenant server refusals turn into plain sentences.
            page.get_by_role("checkbox", name="nexus:box:edit", exact=True).click()
            for status, code, text in [(403, "forbidden", "You can’t change this role"), (400, "unregistered_permission", "no longer registered before saving")]:
                tenant_update_error[0] = (status, code)
                save_role.click()
                expect(page.get_by_role("alert").filter(has_text=text)).to_be_visible()
                assert check("nexus:box:edit").is_checked(), code
                shot(code)

            before = deepcopy(tenant_roles[0]["permission"])
            tenant_roles[0]["permission"] = {"nexus:box": ["read"]}
            tenant_updates.clear()
            save_role.click()
            expect(page.get_by_text("Someone else changed this role while you were editing.", exact=False)).to_be_visible()
            assert check("nexus:box:edit").is_checked(), "role_changed"
            assert len(tenant_updates) == 1 and tenant_updates[0][2]["was"] == before, tenant_updates
            shot("role_changed")
            fail_tenant_roles_get[0] = True
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(page.get_by_text("Could not reload the role.", exact=False)).to_be_visible()
            assert check("nexus:box:edit").is_checked(), "reload failure lost draft"
            fail_tenant_roles_get[0] = False
            page.get_by_role("button", name="Reload role", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:box:command", exact=True)).not_to_be_checked()

            # M2: Tenant role deleted elsewhere shows deletion alert (NOT "Only members…") and NO Reload button!
            page.get_by_role("checkbox", name="nexus:box:edit", exact=True).click()
            tenant_roles[:] = [r for r in tenant_roles if r["role"] != "dispatcher"]
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page.get_by_text("This role was deleted elsewhere.", exact=True)).to_be_visible()
            expect(page.get_by_text("Only members of this organization can see its permissions.", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Reload role", exact=True)).to_have_count(0)

            # 4. Ceiling (Apps and features): shared PermissionPicker, wildcard (*) preserved across bulk select,
            #    untick expansion, "Select all View", and "Clear selection" under `*` ends empty!
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_role("heading", name="Apps and features", exact=True)).to_be_visible()
            shot("ceiling-picker")
            # Bulk select on Wellspring must keep nexus:box:* intact as a wildcard!
            page.get_by_role("button", name=re.compile(r"^Wellspring: 1 of 2 allowed\. Select several$")).click()
            page.get_by_role("menuitem", name="Select everything", exact=True).click()
            ceiling_puts.clear()
            ceiling_bar = page.get_by_role("region", name="Unsaved changes", exact=True)
            save_ceiling = page.get_by_role("button", name="Save", exact=True)
            save_ceiling.click()
            expect(ceiling_bar).to_have_count(0)  # saved: bar is gone
            assert len(ceiling_puts) == 1
            assert ceiling_puts[0][1]["permissions"]["nexus:box"] == ["*"], ceiling_puts
            assert ceiling_puts[0][1]["permissions"]["auth:org"] == ["read"], ceiling_puts
            assert sorted(ceiling_puts[0][1]["permissions"]["wellspring:report"]) == ["export", "read"], ceiling_puts

            # Unticking one action under nexus:box:* expands the wildcard to its remaining siblings.
            page.get_by_role("checkbox", name="nexus:box:command", exact=True).click()
            ceiling_puts.clear()
            save_ceiling.click()
            expect(ceiling_bar).to_have_count(0)  # saved: bar is gone
            assert len(ceiling_puts) == 1
            assert sorted(ceiling_puts[0][1]["permissions"]["nexus:box"]) == ["edit", "read"], ceiling_puts

            # "Clear selection" on Nexus (which still has nexus:alerts:*, nexus:routes:*, etc.) ends empty for Nexus while keeping auth:org!
            nexus_bulk = page.get_by_role("button", name=re.compile(r"^Nexus: \d+ of 24 allowed\. Select several$"))
            nexus_bulk.evaluate("el => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); }")
            nexus_bulk.click()
            page.get_by_role("menuitem", name="Clear selection", exact=True).click()
            ceiling_puts.clear()
            save_ceiling.click()
            expect(ceiling_bar).to_have_count(0)  # saved: bar is gone
            assert len(ceiling_puts) == 1
            assert not any(k.startswith("nexus:") for k in ceiling_puts[0][1]["permissions"]), ceiling_puts
            assert ceiling_puts[0][1]["permissions"]["auth:org"] == ["read"], ceiling_puts

            # "Select all View" on Nexus ticks every *:view permission in Nexus cleanly.
            nexus_bulk_zero = page.get_by_role("button", name=re.compile(r"^Nexus: 0 of 24 allowed\. Select several$"))
            nexus_bulk_zero.evaluate("el => { el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); }")
            nexus_bulk_zero.click()
            page.get_by_role("menuitem", name="Select all View", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:alerts:view", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:deployments:view", exact=True)).to_be_checked()
            expect(page.get_by_role("checkbox", name="nexus:alerts:manage", exact=True)).not_to_be_checked()

            assert not errors, errors
            ctx.close()
            print(f"PASS roles {width}px {theme}")
