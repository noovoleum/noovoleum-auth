"""Members workspace against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers adding an existing user, refusal draft preservation, hold-to-remove, desktop/phone layouts,
light/dark themes, and phone touch targets. Screenshots are synthetic-fixture renders.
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
PLATFORM_ORG = {"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "platform_auditor", "permissions": [], "pinned": True}
ME = {"user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example", "platformAdmin": False}, "orgs": [ORGS[0], PLATFORM_ORG],
      "platformOwner": False, "appRead": False, "appManage": False, "settingsRead": False, "auditRead": False, "orgRead": False,
      "orgManage": False, "userRead": False, "sessionRead": False}
MEMBERS = [{"id": f"m{i}", "role": role, "createdAt": "2026-10-01T03:00:00Z", "user": {"id": u, "name": n, "email": f"{u}@nusantara.example"}}
           for i, (u, n, role) in enumerate([("raisal", "Raisal Wardana", "owner"), ("devi", "Devi Lestari", "admin"), ("budi", "Budi Santoso", "dispatcher"), ("sari", "Sari Wulandari", "member")])]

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

            fixture("**/api/auth/**", None)
            fixture("**/v1/me", ME)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            def full_org(r):
                org = urlsplit(r.request.url).query.split("organizationId=")[-1].split("&")[0]
                if org == "noovoleum":
                    return r.fulfill(json={**PLATFORM_ORG, "members": [{"id": "pm1", "role": "platform_auditor", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example"}}]})
                return r.fulfill(json={**ORGS[0], "members": members})
            page.route("**/api/auth/organization/get-full-organization?*", full_org)
            fixture("**/api/auth/organization/list-roles?*", [{"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"}, {"id": "r2", "role": "platform_auditor", "permission": {}, "createdAt": "2026-11-22T11:30:00Z"}])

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
                button.scroll_into_view_if_needed()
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
            if phone:
                assert page.get_by_role("option", name="admin", exact=True).evaluate("e => parseFloat(getComputedStyle(e).height)") >= 44
            expect(page.get_by_role("option", name="dispatcher", exact=True)).to_be_visible()
            page.get_by_role("option", name="admin", exact=True).click()
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Putri Ayu", exact=True)).to_be_visible()
            assert posts[-1] == {"email": "putri@nusantara.example", "role": "admin"}, posts
            shot("added")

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
            shot("platform-org")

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

            fixture("**/api/auth/organization/list-roles?*", [])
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
            print(f"PASS members {width}px {theme}: add refusal, add success, hold remove, touch targets")
