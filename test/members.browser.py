"""Members workspace against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers adding an existing user, refusal draft preservation, hold-to-remove, role descriptions and
custom-role permission counts, 50-member long-name/long-role layout at desktop/breakpoint/phone
widths, light/dark themes, phone touch targets, and who may read what
(custom roles, the platform organization, an operator outside the organization). Screenshots are synthetic-fixture renders.
"""
import json
import os
from copy import deepcopy
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import unquote, urlsplit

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

ORGS = [{"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": ["nexus:box:read"], "pinned": False}]
PLATFORM_ORG = {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_security", "permissions": [], "pinned": True}
ME = {"user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example", "platformAdmin": False}, "orgs": [ORGS[0], PLATFORM_ORG],
      "platformOwner": False, "appRead": False, "appManage": False, "settingsRead": False, "auditRead": False, "orgRead": False,
      "orgManage": False, "userRead": False, "sessionRead": False}
MEMBERS = [{"id": f"m{i}", "role": role, "createdAt": "2026-10-01T03:00:00Z", "user": {"id": u, "name": n, "email": f"{u}@nusantara.example"}}
           for i, (u, n, role) in enumerate([("raisal", "Raisal Wardana", "owner"), ("devi", "Devi Lestari", "admin"), ("budi", "Budi Santoso", "dispatcher"), ("sari", "Sari Wulandari", "member")])]

LARGE_ROLES = [
    {"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"},
    {"id": "r2", "role": "regional_station_operations_lead", "permission": {"nexus:box": ["read", "write", "dispatch"], "nexus:route": ["read", "assign"]}, "createdAt": "2026-11-22T11:30:00Z"},
    {"id": "r3", "role": "station_observer_readonly_audit", "permission": {}, "createdAt": "2026-11-22T11:30:00Z"},
]

_FIRST = ["Agung", "Hendra", "Kartika", "Nugroho", "Putri", "Rachmawati", "Setiawan", "Suryadi", "Wahyuni", "Wijaya"]
_LAST = ["Darmawan", "Kusuma", "Lestari", "Pratama", "Prawiranegara", "Santoso", "Suryaningtyas", "Wardana", "Wulandari", "Yulianto"]
_CYCLE = ["member", "dispatcher", "regional_station_operations_lead", "admin", "station_observer_readonly_audit"]
LARGE_MEMBERS = [
    {"id": "lm0", "role": "owner", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@nusantara.example"}},
    {"id": "lm1", "role": "regional_station_operations_lead", "createdAt": "2026-10-02T03:00:00Z", "user": {"id": "raditya", "name": "Muhammad Raditya Kusumawijaya Prawiranegara", "email": "muhammad.raditya.kusumawijaya.prawiranegara@operations.nusantara.example"}},
    {"id": "lm2", "role": "dispatcher", "createdAt": "2026-10-03T03:00:00Z", "user": {"id": "hub0412", "name": "", "email": "jakarta.selatan.collection.hub.supervisor.0412@nusantara.example"}},
    {"id": "lm3", "role": "admin", "createdAt": "2026-10-04T03:00:00Z", "user": {"id": "devi", "name": "Devi Lestari-Suryaningtyas", "email": "devi.lestari-suryaningtyas@nusantara.example"}},
    {"id": "lm4", "role": "station_observer_readonly_audit", "createdAt": "2026-10-05T03:00:00Z", "user": {"id": "budi", "name": "Budi Santoso", "email": "budi@nusantara.example"}},
    {"id": "lm5", "role": "member", "createdAt": "2026-10-06T03:00:00Z", "user": {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example"}},
    *[
        {"id": f"lm{i}", "role": _CYCLE[i % len(_CYCLE)], "createdAt": f"2026-10-{(i % 28) + 1:02d}T03:00:00Z",
         "user": {"id": f"lu{i}", "name": f"{_FIRST[i % len(_FIRST)]} {_LAST[(i // len(_FIRST)) % len(_LAST)]}" + (f" SW-JK-{10000 + i}" if i % 7 == 0 else ""),
                  "email": f"{_FIRST[i % len(_FIRST)].lower()}.{_LAST[(i // len(_FIRST)) % len(_LAST)].lower()}.{i}@nusantara.example"}}
        for i in range(6, 50)
    ],
]

BUILTIN_DESCRIPTIONS = {
    "owner": "Full organization access up to the permission ceiling",
    "admin": "Manages members, roles and invitations; all app permissions within the ceiling",
    "member": "Organization member; no app permissions on its own",
}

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
            members = deepcopy(MEMBERS)
            posts, deletes = [], []
            refuse_sari = [True]

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            def refuse(r):
                r.fulfill(status=403, json={"message": "You are not allowed to list a role", "code": "YOU_ARE_NOT_ALLOWED_TO_LIST_A_ROLE"})

            fixture("**/api/auth/**", None)
            fixture("**/v1/me", ME)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            def full_org(r):
                org = urlsplit(r.request.url).query.split("organizationId=")[-1].split("&")[0]
                if org == "noovoleum":
                    return r.fulfill(json={**PLATFORM_ORG, "members": [{"id": "pm1", "role": "platform_security", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example"}}]})
                return r.fulfill(json={**ORGS[0], "members": members})
            page.route("**/api/auth/organization/get-full-organization?*", full_org)
            # Like the server: list-roles needs ac:read, which platform_* and custom roles never hold.
            page.route("**/api/auth/organization/list-roles?organizationId=noovoleum", refuse)
            fixture("**/api/auth/organization/list-roles?organizationId=nusantara", [{"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"}, {"id": "r2", "role": "platform_auditor", "permission": {}, "createdAt": "2026-11-22T11:30:00Z"}])

            def engine_members(r):
                method, path = r.request.method, urlsplit(r.request.url).path
                if method == "POST" and path.endswith("/v1/engine/orgs/nusantara/members"):
                    body = r.request.post_data_json
                    posts.append(body)
                    if body.get("email") == "missing@nusantara.example":
                        return r.fulfill(status=404, content_type="application/problem+json", body=json.dumps({"code": "user_not_found"}))
                    members.append({"id": "m-putri", "role": body["role"], "createdAt": "2026-11-24T09:00:00Z",
                                    "user": {"id": "putri", "name": "Putri Ayu", "email": "putri@nusantara.example"}})
                    return r.fulfill(status=201, json={"id": "m-putri"})
                if method == "DELETE" and "/v1/engine/orgs/nusantara/members/" in path:
                    member = unquote(path.rsplit("/", 1)[-1])
                    deletes.append(member)
                    if member == "m3" and refuse_sari[0]:
                        refuse_sari[0] = False
                        return r.fulfill(status=409, content_type="application/problem+json", body=json.dumps({"code": "last_owner"}))
                    members[:] = [m for m in members if m["id"] != member]
                    return r.fulfill(json={"ok": True})
                raise AssertionError(f"unexpected members engine call {method} {path}")

            page.route("**/v1/engine/orgs/nusantara/members**", engine_members)

            def hold(button, ms=1600):
                button.evaluate("e => e.scrollIntoView({ block: 'center' })")
                box = button.bounding_box()
                page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
                page.mouse.down()
                page.wait_for_timeout(ms)
                page.mouse.up()

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/members-{name}-{width}-{theme}.png", animations="disabled")

            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
            add = page.get_by_role("button", name="Add member", exact=True)
            expect(add).to_be_visible()
            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"
                assert add.bounding_box()["height"] >= 44
                assert page.get_by_role("button", name="Remove Devi Lestari", exact=True).bounding_box()["height"] >= 44
            shot("list")

            add.click()
            dialog = page.get_by_role("dialog", name="Add member")
            expect(dialog).to_be_visible()
            shot("add-open")
            email = dialog.get_by_label("Email", exact=True)
            email.fill("missing@nusantara.example")
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog.get_by_role("alert")).to_contain_text("No user account exists")
            expect(email).to_have_value("missing@nusantara.example")
            assert posts == [{"email": "missing@nusantara.example", "role": "member"}], posts
            shot("add-refused")

            email.fill("putri@nusantara.example")
            dialog.get_by_label("Role", exact=True).click()
            expect(page.get_by_role("option", name="owner", exact=True)).to_have_count(0)
            expect(page.get_by_role("option", name="platform_auditor", exact=True)).to_have_count(0)
            admin_opt = page.get_by_role("option", name="admin", exact=True)
            member_opt = page.get_by_role("option", name="member", exact=True)
            dispatcher_opt = page.get_by_role("option", name="dispatcher", exact=True)
            if phone:
                assert admin_opt.evaluate("e => parseFloat(getComputedStyle(e).height)") >= 44
            expect(admin_opt).to_contain_text(BUILTIN_DESCRIPTIONS["admin"])
            expect(member_opt).to_contain_text(BUILTIN_DESCRIPTIONS["member"])
            expect(dispatcher_opt).to_be_visible()
            expect(dispatcher_opt).to_contain_text("1 permission")
            admin_opt.click()
            expect(dialog.get_by_label("Role", exact=True)).to_have_text("admin")
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Putri Ayu", exact=True)).to_be_visible()
            assert posts[-1] == {"email": "putri@nusantara.example", "role": "admin"}, posts
            shot("added")

            devi_role = page.get_by_role("combobox", name="Role of devi@nusantara.example", exact=True)
            expect(devi_role).to_have_text("admin")
            devi_role.click()
            expect(page.get_by_role("option", name="owner", exact=True)).to_contain_text(BUILTIN_DESCRIPTIONS["owner"])
            expect(page.get_by_role("option", name="admin", exact=True)).to_contain_text(BUILTIN_DESCRIPTIONS["admin"])
            expect(page.get_by_role("option", name="member", exact=True)).to_contain_text(BUILTIN_DESCRIPTIONS["member"])
            expect(page.get_by_role("option", name="dispatcher", exact=True)).to_contain_text("1 permission")
            page.keyboard.press("Escape")

            sari = page.get_by_role("row").filter(has_text="Sari Wulandari")
            sari_remove = sari.get_by_role("button", name="Remove Sari Wulandari", exact=True)
            hold(sari_remove)
            expect(page.get_by_text("The last owner cannot be removed. Make another member an owner first.", exact=True)).to_be_visible()
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
            hold(sari_remove)
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_have_count(0)
            assert deletes[-1] == "m3", deletes

            budi = page.get_by_role("row").filter(has_text="Budi Santoso")
            expect(page.get_by_role("row").filter(has_text="Raisal Wardana").get_by_role("button", name="Remove Raisal Wardana", exact=True)).to_have_count(0)
            remove = budi.get_by_role("button", name="Remove Budi Santoso", exact=True)
            hold(remove, ms=300)
            page.wait_for_timeout(1300)
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
            assert deletes == ["m3", "m3"], deletes
            shot("remove-short")
            hold(remove)
            expect(page.get_by_text("Budi Santoso", exact=True)).to_have_count(0)
            assert deletes == ["m3", "m3", "m2"], deletes
            shot("removed")

            page.goto(origin + "/orgs/noovoleum/members")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.get_by_text("Raisal Wardana (you)", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Raisal Wardana", exact=True)).to_have_count(0)
            expect(page.locator("p[role=alert], [data-slot=alert]")).to_have_count(0)
            shot("platform-org")

            # Its Roles page: platform_security may not list roles (no ac:read, no org:read) and nobody edits roles there.
            page.goto(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_role("alert").filter(has_text="Could not load custom roles.")).to_be_visible()
            expect(page.get_by_role("button", name="New role", exact=True)).to_have_count(0)

            # A custom-role member reads the list; the refused list-roles is never asked for.
            asked = []
            page.on("request", lambda r: asked.append(r.url) if "list-roles" in r.url else None)
            fixture("**/v1/me", {**ME, "user": {**ME["user"], "id": "budi"}, "orgs": [{**ORGS[0], "role": "dispatcher"}]})
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            assert asked == [], asked

            # A platform operator who is not a member works through the engine: names only, and never on owners.
            patches = []
            directory = [{"id": "devi", "member_id": "m1", "name": "Devi Lestari", "email": "devi@nusantara.example", "role": "owner"},
                         {"id": "sari", "member_id": "m3", "name": "Sari Wulandari", "email": "sari@nusantara.example", "role": "member"}]

            def patch_member(r):
                patches.append((r.request.method, r.request.post_data_json))
                directory[1]["role"] = r.request.post_data_json["role"]
                r.fulfill(json={"ok": True})
            fixture("**/v1/me", {**ME, "orgs": [{**PLATFORM_ORG, "role": "platform_owner"}], "orgRead": True, "orgManage": True, "platformRead": True})
            page.route("**/api/auth/organization/*?organizationId=nusantara", lambda r: r.fulfill(status=403, json={"code": "USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION"}))
            page.route("**/v1/engine/orgs/nusantara", lambda r: r.fulfill(json={"id": "nusantara", "name": "Nusantara Energi", "slug": "nusantara", "kind": "partner", "status": "active",
                "pinned": False, "eligible": True, "members": directory, "more_members": False, "roles": ["dispatcher"]}))
            page.route("**/v1/engine/orgs/nusantara/members/m3", patch_member)
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_be_visible()
            expect(page.get_by_role("columnheader", name="Since")).to_have_count(0)
            expect(page.get_by_role("combobox", name="Role of devi@nusantara.example", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Devi Lestari", exact=True)).to_have_count(0)
            shot("operator")
            page.get_by_role("combobox", name="Role of sari@nusantara.example", exact=True).click()
            expect(page.get_by_role("option", name="owner", exact=True)).to_have_count(0)
            page.get_by_role("option", name="dispatcher", exact=True).click()
            expect(page.get_by_role("combobox", name="Role of sari@nusantara.example", exact=True)).to_have_text("dispatcher")
            assert patches == [("PATCH", {"role": "dispatcher"})], patches
            # Its Overview names the organization and leaves out the operator's own access, instead of a blank page.
            page.goto(origin + "/orgs/nusantara/overview")
            expect(page.get_by_role("heading", name="Nusantara Energi", exact=True)).to_be_visible()
            expect(page.get_by_text("Your access by app", exact=True)).to_have_count(0)
            page.unroute("**/api/auth/organization/*?organizationId=nusantara")
            fixture("**/v1/me", ME)

            # Empty states for org workspace pages: members, roles, and allowed permissions (ceiling).
            members[:] = []
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="No members yet", exact=True)).to_be_visible()
            expect(page.get_by_role("table")).to_have_count(0)
            add_empty = page.get_by_role("button", name="Add member", exact=True)
            expect(add_empty).to_be_visible()
            if phone:
                assert add_empty.bounding_box()["height"] >= 44
            add_empty.click()
            expect(page.get_by_role("dialog", name="Add member")).to_be_visible()
            page.get_by_role("dialog", name="Add member").get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_role("dialog", name="Add member")).to_have_count(0)

            fixture("**/api/auth/organization/list-roles?organizationId=nusantara", [])
            fixture("**/v1/apps", [])
            fixture("**/v1/orgs/*/ceiling", {"everything": False, "permissions": []})
            page.goto(origin + "/orgs/nusantara/roles")
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            new_role = page.get_by_role("button", name="New role", exact=True)
            expect(new_role).to_be_visible()
            if phone:
                assert new_role.bounding_box()["height"] >= 44
            new_role.click()
            expect(page.get_by_role("dialog", name="New role")).to_be_visible()
            page.get_by_role("dialog", name="New role").get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_role("dialog", name="New role")).to_have_count(0)

            page.goto(origin + "/orgs/nusantara/ceiling")
            expect(page.get_by_role("heading", name="No app permissions registered yet", exact=True)).to_be_visible()
            view_roles = page.get_by_role("link", name="View roles", exact=True)
            expect(view_roles).to_be_visible()
            if phone:
                assert view_roles.bounding_box()["height"] >= 44
            view_roles.click()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")

            assert not errors, errors
            context.close()
            print(f"PASS members {width}px {theme}: add refusal, add success, role descriptions, hold remove, touch targets")

        # 50-member realistic fixture with long names, long emails, and long custom role names at desktop, breakpoint, and phone widths.
        for width, theme in [(1440, "light"), (1440, "dark"), (768, "light"), (390, "light"), (390, "dark")]:
            phone = width < 768
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))

            def lfixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            lfixture("**/api/auth/**", None)
            lfixture("**/v1/me", ME)
            lfixture("**/v1/me/apps", [])
            lfixture("**/v1/me/apps/overview", [])
            lfixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            lfixture("**/v1/setup", {"code": "not_found"}, 404)
            lfixture("**/api/auth/organization/get-full-organization?*", {**ORGS[0], "members": LARGE_MEMBERS})
            lfixture("**/api/auth/organization/list-roles?*", LARGE_ROLES)

            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.locator("tbody tr")).to_have_count(50)
            page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")

            overflow = page.evaluate("""() => {
                const issues = [];
                if (document.documentElement.scrollWidth > innerWidth) {
                    issues.push(`page scrollWidth ${document.documentElement.scrollWidth} > innerWidth ${innerWidth}`);
                }
                const card = document.querySelector('[data-slot="card"]');
                const tc = document.querySelector('[data-slot="table-container"]');
                const cardRect = card?.getBoundingClientRect();
                if (tc && tc.scrollWidth > tc.clientWidth + 1) {
                    issues.push(`table-container scrollWidth ${tc.scrollWidth} > clientWidth ${tc.clientWidth}`);
                }
                document.querySelectorAll('tbody tr').forEach((tr, idx) => {
                    const trRect = tr.getBoundingClientRect();
                    if (cardRect && trRect.right > cardRect.right + 1) {
                        issues.push(`row ${idx} right ${trRect.right} > card right ${cardRect.right}`);
                    }
                    tr.querySelectorAll('td').forEach((td, ci) => {
                        if (td.scrollWidth > td.clientWidth + 1) {
                            issues.push(`row ${idx} col ${ci} td scrollWidth ${td.scrollWidth} > clientWidth ${td.clientWidth}`);
                        }
                        td.querySelectorAll('button').forEach((btn) => {
                            const br = btn.getBoundingClientRect();
                            if (cardRect && br.right > cardRect.right + 1) {
                                issues.push(`row ${idx} col ${ci} button right ${br.right} > card right ${cardRect.right}`);
                            }
                        });
                    });
                });
                return issues;
            }""")
            assert not overflow, f"large {width}px {theme} layout overflow: {overflow[:5]}"

            long_role_trigger = page.get_by_role("combobox", name="Role of muhammad.raditya.kusumawijaya.prawiranegara@operations.nusantara.example", exact=True)
            expect(long_role_trigger).to_have_attribute("title", "regional_station_operations_lead")
            expect(long_role_trigger).to_have_text("regional_station_operations_lead")
            val_style = long_role_trigger.locator("span").first.evaluate("e => ({ overflow: getComputedStyle(e).overflow, textOverflow: getComputedStyle(e).textOverflow })")
            assert val_style["overflow"] == "hidden" and val_style["textOverflow"] == "ellipsis", val_style
            if phone:
                assert long_role_trigger.bounding_box()["height"] >= 44
                assert page.get_by_role("button", name="Remove Muhammad Raditya Kusumawijaya Prawiranegara", exact=True).bounding_box()["height"] >= 44

            if screenshots and width in (1440, 390):
                page.screenshot(path=f"{screenshots}/members-large-{width}-{theme}.png", animations="disabled")

            long_role_trigger.click()
            page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
            expect(page.get_by_role("option", name="regional_station_operations_lead", exact=True)).to_contain_text("5 permissions")
            expect(page.get_by_role("option", name="dispatcher", exact=True)).to_contain_text("1 permission")
            expect(page.get_by_role("option", name="station_observer_readonly_audit", exact=True)).to_contain_text("0 permissions")
            expect(page.get_by_role("option", name="owner", exact=True)).to_contain_text(BUILTIN_DESCRIPTIONS["owner"])
            popup_box = page.evaluate("""() => {
                const lb = [...document.querySelectorAll('[role="listbox"]')].find(e => e.getBoundingClientRect().width > 0);
                if (!lb) return null;
                const r = lb.getBoundingClientRect();
                return { left: r.left, right: r.right, width: r.width, sw: lb.scrollWidth, cw: lb.clientWidth, innerWidth };
            }""")
            assert popup_box and popup_box["left"] >= 0 and popup_box["right"] <= width + 1 and popup_box["sw"] <= popup_box["cw"] + 1, f"large {width}px {theme} popup overflow: {popup_box}"
            if phone:
                assert page.get_by_role("option", name="regional_station_operations_lead", exact=True).evaluate("e => parseFloat(getComputedStyle(e).height)") >= 44
            if screenshots and width in (1440, 390):
                page.screenshot(path=f"{screenshots}/members-large-select-{width}-{theme}.png", animations="disabled")
            page.keyboard.press("Escape")

            assert not errors, errors
            context.close()
            print(f"PASS members-large {width}px {theme}: 50 rows, long names/roles, zero overflow, role descriptions")
