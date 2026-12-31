"""Organization templates against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers the list (loading, failed with Retry, empty with the button, rows with each app's share and the organizations that
have the same features now, who may only read), one template (new, change, only the description, a conflict, delete, the
leave question, read-only), and on an organization's Apps and features page: Start from template (the counts, the draft
replaced, nothing to change, the impact warning after a load, the exact body saved from a `*:read` limit with hidden Auth
rows), Save as template, the "same features" line and its absence when that read fails. 1440 and 390, light and dark.
Set AUTH_SCREENSHOTS=<dir> for captures."""
import json
import os
import re
from copy import deepcopy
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

OPERATOR = "ratna@noovoleum.example"
PARTNER = "11111111-1111-4111-8111-111111111111"
REPORTING = "22222222-2222-4222-8222-222222222222"
EXACT = "33333333-3333-4333-8333-333333333333"
FULL_BOX = "44444444-4444-4444-8444-444444444444"
WARDEN_ONLY = "66666666-6666-4666-8666-666666666666"
NUSANTARA = {"id": "nusantara", "name": "Nusantara Energi", "slug": "nusantara"}
BRANTIKA = {"id": "brantika", "name": "Brantika Refinery", "slug": "brantika"}
# Eleven organizations behind one count: the card must reach its last one by keyboard and by touch.
MANY = {n: {"id": f"many-{n:02d}", "name": f"Organization {n:02d}", "slug": f"many-{n:02d}"} for n in range(1, 12)}
APPS = [
    {"app": "auth", "audience": "https://auth.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": ["auth:org:read"]},
    {"app": "nexus", "audience": "https://nexus.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": ["nexus:box:read", "nexus:box:write"]},
    {"app": "warden", "audience": "https://warden.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": ["warden:device:commissioning", "warden:device:decommission"]},
]


def template(id_, name, permissions, version=1, description="", organizations=(), updated="2026-12-12T08:00:00Z"):
    return {"id": id_, "name": name, "description": description, "permissions": list(permissions), "version": version,
            "updated_at": updated, "organizations": list(organizations)}


def fresh_templates():
    return [
        template(PARTNER, "Field partner", ["nexus:box:read", "warden:device:commissioning"], 3, "Standard field operations: Warden tickets & boxes, Nexus telemetry.", [NUSANTARA], "2026-12-12T08:00:00Z"),
        template(REPORTING, "Reporting only", ["nexus:box:read"], 1, organizations=[BRANTIKA], updated="2026-12-04T08:00:00Z"),
    ]


def usage(roles):
    return {"app_roles_included": True, "roles": {"total": len(roles), "items": roles}}


REGISTERED = [p for a in APPS for p in a["permissions"] if not p.startswith(("auth:", "platform:", "system:"))]


def covers(perms, p):
    res, _, act = p.rpartition(":")
    return p in perms or f"{res}:*" in perms or f"*:{act}" in perms


def same_now(templates, ceiling):
    """As the server works it out: the organizations that allow exactly the template's registered features, without what
    administers Auth; one that has everything is never listed."""
    if ceiling["everything"] or "*:*" in ceiling["permissions"]:
        return [{**t, "organizations": []} for t in templates]
    features = {p for p in REGISTERED if covers(ceiling["permissions"], p)}
    return [{**t, "organizations": [NUSANTARA] if set(t["permissions"]) == features else []} for t in templates]


WARDEN_OPS = usage([{"id": "warden_ops", "name": "warden_ops", "kind": "custom", "org_id": "nusantara", "org_slug": "nusantara", "org_name": "Nusantara Energi",
                     "permissions": ["warden:device:commissioning", "warden:device:decommission"], "holders": ["sari"]}])
BOX_READER = usage([{"id": "box_reader", "name": "box_reader", "kind": "custom", "org_id": "nusantara", "org_slug": "nusantara", "org_name": "Nusantara Energi",
                     "permissions": ["nexus:box:read"], "holders": ["sari"]}])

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
                page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
                errors = []
                page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                state = {"orgRead": True, "manage": True, "templates": fresh_templates(), "list_fail": False, "list_hold": False, "parked": [], "parked_ceiling": [], "parked_writes": [], "recompute": False,
                         "ceiling": {"everything": False, "permissions": ["nexus:box:read", "warden:device:commissioning", "warden:device:decommission"]},
                         "usage": WARDEN_OPS, "put_status": 200, "put_code": None, "deleted": []}
                saves, ceiling_saves = [], []

                def fixture(pattern, body, status=200):
                    page.route(pattern, lambda r: r.fulfill(status=status, json=body))

                def problem(r, status, code):
                    r.fulfill(status=status, content_type="application/problem+json", body=json.dumps({"code": code}))

                def me(r):
                    caps = {"orgRead": state["orgRead"], "ceilingManage": state["manage"]}
                    r.fulfill(json={"user": {"id": "ratna", "name": "Ratna Wibowo", "email": OPERATOR, "platformAdmin": False}, "orgs": [], **caps, "mfaEnabled": True, "authenticator": True})

                def templates_list(r):
                    if state["list_hold"]:
                        state["list_hold"] = False
                        state["parked"].append(r)
                        return
                    if state["list_fail"]:
                        return problem(r, 503, "unavailable")
                    items = same_now(state["templates"], state["ceiling"]) if state["recompute"] else state["templates"]
                    r.fulfill(json={"items": deepcopy(items)})

                def template_write(r):
                    id_ = urlsplit(r.request.url).path.rsplit("/", 1)[-1]
                    if r.request.method == "DELETE":
                        state["deleted"].append(id_)
                        state["templates"] = [t for t in state["templates"] if t["id"] != id_]
                        return r.fulfill(json={"ok": True})
                    body = r.request.post_data_json
                    saves.append((id_, body))
                    if state.get("put_hold"):
                        state["put_hold"] = False
                        state["parked_writes"].append(r)
                        return
                    if state["put_status"] != 200:
                        return problem(r, state["put_status"], state["put_code"])
                    old = next((t for t in state["templates"] if t["id"] == id_), None)
                    state["templates"] = [t for t in state["templates"] if t["id"] != id_] + [template(id_, body["name"], body["permissions"], body["version"], body["description"], old["organizations"] if old else [], "2026-12-20T08:00:00Z")]
                    return r.fulfill(json={"id": id_, "version": body["version"]})

                def ceiling(r):
                    if r.request.method == "PUT":
                        ceiling_saves.append(r.request.post_data_json)
                        if state.get("ceiling_conflict") and "was" in ceiling_saves[-1]:
                            state["ceiling_conflict"] = False
                            state["ceiling"] = {"everything": False, "permissions": ["nexus:box:read", "warden:device:decommission"]}
                            return r.fulfill(status=409, json={"_tag": "Conflict", "message": "Somebody else changed the apps and features of this organization. Nothing was saved.", "code": "ceiling_changed"})
                        state["ceiling"] = {"everything": False, "permissions": sorted(f"{res}:{a}" for res, acts in ceiling_saves[-1]["permissions"].items() for a in acts)}
                        return r.fulfill(json=state["ceiling"])
                    if state.get("ceiling_hold"):
                        state["ceiling_hold"] = False
                        state["parked_ceiling"].append(r)
                        return
                    if state.get("ceiling_fail"):
                        return problem(r, 503, "unavailable")
                    r.fulfill(json=state["ceiling"])

                def apps(r):
                    return problem(r, 503, "unavailable") if state.get("apps_fail") else r.fulfill(json=APPS)

                def engine_orgs(r):
                    parts = urlsplit(r.request.url).path.split("/")[4:]
                    if parts[1:] == ["usage"]:
                        return r.fulfill(json=state["usage"])
                    assert len(parts) == 1, parts
                    org = {"nusantara": NUSANTARA, "brantika": BRANTIKA}.get(parts[0]) or (MANY[int(parts[0][5:])] if parts[0].startswith("many-") else None)
                    return r.fulfill(json={**org, "kind": "partner", "status": "active", "pinned": False, "eligible": True, "more_members": False, "roles": [], "members": []}) if org else problem(r, 404, "not_found")

                fixture("**/api/auth/**", {})
                fixture("**/v1/me/apps", [])
                fixture("**/v1/me/apps/overview", [])
                fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 25600000})
                fixture("**/v1/setup", {"code": "not_found"}, 404)
                page.route("**/v1/apps", apps)
                page.route("**/v1/me", me)
                page.route("**/v1/engine/org-templates/*", template_write)
                page.route("**/v1/engine/org-templates", templates_list)
                page.route("**/v1/orgs/*/ceiling", ceiling)
                page.route("**/v1/engine/orgs/**", engine_orgs)

                def shot(name):
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                    dialog = page.get_by_role("dialog")
                    if dialog.count():
                        box = dialog.bounding_box()
                        assert box["x"] >= 0 and box["x"] + box["width"] <= width and box["height"] <= 900, (name, box)
                    if screenshots:
                        page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

                def bar():
                    return page.get_by_role("region", name="Unsaved changes", exact=True)

                if phone:
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

                # ---- the list ---------------------------------------------------------------------------------------
                state["list_hold"] = True
                page.goto(origin + "/system/organization-templates")
                expect(page.get_by_role("heading", name="Organization templates", exact=True)).to_be_visible()
                expect(page.get_by_role("status", name="Loading templates", exact=True)).to_be_visible()
                expect(page.get_by_role("link", name="New template", exact=True).first).to_be_visible()  # the strip's, for who may write
                state["parked"].pop(0).fulfill(json={"items": state["templates"]})
                table = page.get_by_role("table", name="Organization templates")
                rows = table.locator("tbody tr[data-slot=table-row]")
                expect(rows).to_have_count(2)
                partner = rows.filter(has_text="Field partner")
                expect(partner.get_by_role("link", name="Field partner", exact=True)).to_have_attribute("href", f"/system/organization-templates/{PARTNER}")
                expect(partner).to_contain_text("Standard field operations: Warden tickets & boxes, Nexus telemetry.")
                expect(partner.get_by_text("Nexus · 1/2", exact=True)).to_be_visible()
                expect(partner.get_by_text("Warden · 1/2", exact=True)).to_be_visible()
                same = partner.get_by_role("button", name="Organizations with exactly the features of Field partner: 1 organization", exact=True)
                if not phone:
                    expect(partner.get_by_text(re.compile(r"^\d{1,2} Dec 2026$"))).to_be_visible()
                    expect(table.get_by_role("columnheader", name="Same features now", exact=True)).to_be_visible()
                else:
                    # Two lines: the chips under the name, the count under the date, side by side with the chips and never over them.
                    chips, count_button, date = (partner.get_by_text("Nexus · 1/2", exact=True).bounding_box(), same.bounding_box(), partner.get_by_text(re.compile(r"^\d{1,2} Dec 2026$")).bounding_box())
                    assert count_button["y"] >= date["y"] + date["height"] and chips["y"] >= date["y"] + date["height"], (chips, count_button, date)
                    assert chips["x"] + chips["width"] <= count_button["x"] + 1, (chips, count_button)
                reporting = rows.filter(has_text="Reporting only")
                expect(reporting.get_by_text("1 organization", exact=True)).to_be_visible()
                expect(partner.get_by_text("1 organization", exact=True)).to_be_visible()
                # The organizations behind the count: a hover, a focus or a tap lists them, linked to their Apps and features page.
                card = page.locator('[data-slot="hover-card-content"]')
                if phone:
                    assert same.bounding_box()["height"] >= 44
                    same.tap()
                    expect(card.get_by_role("link", name="Nusantara Energi", exact=True)).to_have_attribute("href", "/system/organizations/nusantara/apps")
                    same.tap()
                else:
                    same.hover()
                    expect(card.get_by_role("link", name="Nusantara Energi", exact=True)).to_have_attribute("href", "/system/organizations/nusantara/apps")
                    page.mouse.move(0, 0)
                    expect(card).to_have_count(0)
                    same.hover()
                    expect(card).to_be_visible()
                    same.click()  # a press on the hovered card pins it: it stays when the pointer leaves
                    page.mouse.move(0, 0)
                    page.wait_for_timeout(600)  # longer than the card's own delay to close
                    expect(card).to_be_visible()  # pinned stays
                    page.keyboard.press("Escape")
                    expect(card).to_have_count(0)
                    partner.get_by_role("link", name="Field partner", exact=True).focus()  # the keyboard: Tab lands on the count, which opens the card
                    page.keyboard.press("Tab")
                    expect(same).to_be_focused()
                    expect(same).to_have_attribute("aria-expanded", "true")
                    expect(card.get_by_text("Same features as Field partner now", exact=True)).to_be_visible()
                    same.press("Enter")  # a press pins it; it stays open
                    expect(card.get_by_text("Same features as Field partner now", exact=True)).to_be_visible()
                    expect(same).to_have_attribute("aria-expanded", "true")
                    page.keyboard.press("Escape")
                    expect(same).to_have_attribute("aria-expanded", "false")
                expect(card).to_have_count(0)
                # Eleven organizations: the card lists them all, in a list that scrolls; the last link is reached with Tab and by touch.
                state["templates"] = [dict(t, organizations=list(MANY.values())) if t["id"] == PARTNER else t for t in state["templates"]]
                page.reload()
                eleven = partner.get_by_role("button", name="Organizations with exactly the features of Field partner: 11 organizations", exact=True)
                expect(eleven).to_be_visible()
                expect(card).to_have_count(0)
                last_link = card.get_by_role("link", name="Organization 11", exact=True)
                if phone:
                    eleven.tap()
                    last_link.scroll_into_view_if_needed()
                    expect(last_link).to_be_visible()
                    assert last_link.evaluate("el => el.offsetHeight") >= 44
                    last_link.tap()
                    expect(page).to_have_url(origin + "/system/organizations/many-11/apps")
                    page.goto(origin + "/system/organization-templates")
                    expect(page.get_by_role("link", name="Field partner", exact=True)).to_be_visible()
                else:
                    partner.get_by_role("link", name="Field partner", exact=True).focus()
                    page.keyboard.press("Tab")
                    eleven.press("Enter")  # pinned: Tab now moves into the card
                    for _ in range(12):  # one per link, and one more in case the trigger counts
                        if last_link.evaluate("el => el === document.activeElement"):
                            break
                        page.keyboard.press("Tab")
                    expect(last_link).to_be_focused()
                    expect(card.get_by_text("And 1 more", exact=False)).to_have_count(0)
                    page.keyboard.press("Escape")
                    expect(card).to_have_count(0)
                state["templates"] = fresh_templates()
                page.reload()
                expect(partner.get_by_role("button", name="Organizations with exactly the features of Field partner: 1 organization", exact=True)).to_be_visible()
                expect(page.get_by_text("Templates are copied when applied.", exact=False)).to_be_visible()
                tabs = page.get_by_role("navigation", name="Organizations pages")
                expect(tabs.get_by_role("link", name="Templates", exact=True)).to_have_attribute("aria-current", "page")
                expect(tabs.get_by_role("link", name="Organizations", exact=True)).to_have_attribute("href", "/system/organizations")
                if not phone:
                    crumbs = page.get_by_role("navigation", name="Breadcrumb")
                    expect(crumbs.get_by_role("link", name="Organizations", exact=True)).to_have_attribute("href", "/system/organizations")
                    expect(crumbs.get_by_text("Templates", exact=True)).to_be_visible()
                shot("org-templates")
                # Empty: one sentence and the button.
                state["templates"], keep = [], state["templates"]
                page.goto(origin + "/system/organization-templates")
                empty = page.get_by_role("heading", name="No templates yet", exact=True)
                expect(empty).to_be_visible()
                expect(page.get_by_text("Create a named set of apps and features to copy onto an organization when setting it up.", exact=True)).to_be_visible()
                new_button = page.get_by_role("link", name="New template", exact=True).last  # the empty state's
                expect(new_button).to_have_attribute("href", "/system/organization-templates/new")
                if phone:
                    assert new_button.bounding_box()["height"] >= 44
                shot("org-templates-empty")
                state["templates"], state["list_fail"] = keep, True
                page.reload()
                expect(page.get_by_text("Could not load templates", exact=True)).to_be_visible()
                retry = page.get_by_role("button", name="Retry", exact=True)
                if phone:
                    assert retry.bounding_box()["height"] >= 44
                shot("org-templates-failed")
                state["list_fail"] = False
                retry.click()
                expect(rows).to_have_count(2)
                # Who may only read sees the same list and no button.
                state["manage"] = False
                page.reload()
                expect(rows).to_have_count(2)
                expect(page.get_by_role("link", name="New template", exact=True)).to_have_count(0)
                expect(partner.get_by_text("1 organization", exact=True)).to_be_visible()
                # Without the read right, nothing.
                state["orgRead"] = False
                page.reload()
                expect(page.get_by_text("You don’t have access to this directory.", exact=True)).to_be_visible()
                expect(table).to_have_count(0)
                state["orgRead"], state["manage"] = True, True

                # ---- one template -----------------------------------------------------------------------------------
                page.goto(origin + "/system/organization-templates/new")
                expect(page.get_by_role("heading", name="New template", exact=True)).to_be_visible()
                expect(page.get_by_role("checkbox", name=re.compile("^auth:"))).to_have_count(0)  # nothing that administers Auth
                expect(bar()).to_have_count(0)
                name_field = page.get_by_label("Name", exact=True)
                name_field.fill("  Warehouse crew  ")
                page.get_by_label("Description", exact=True).fill("Boxes and nothing else")
                expect(bar()).to_contain_text("New template")  # a new one without features yet
                expect(bar()).to_contain_text("Applies to new setups only.")
                expect(bar().get_by_role("button", name="Save template", exact=True)).to_be_disabled()
                # Leaving with unsaved changes asks first; staying keeps them.
                page.get_by_role("link", name="Templates", exact=True).first.click()
                leave = page.get_by_role("alertdialog", name="Leave without saving?")
                expect(leave).to_contain_text("You have unsaved changes to this template. Leaving will discard them.")
                leave.get_by_role("button", name="Stay", exact=True).click()
                expect(name_field).to_have_value("  Warehouse crew  ")
                page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
                expect(bar()).to_contain_text("1 permission selected")
                shot("org-template-new")
                bar().get_by_role("button", name="Save template", exact=True).click()
                page.wait_for_url(re.compile(rf"{re.escape(origin)}/system/organization-templates/[0-9a-f-]{{36}}$"))
                expect(page.get_by_role("heading", name="Warehouse crew", exact=True)).to_be_visible()
                expect(bar()).to_have_count(0)
                assert saves[-1][1] == {"name": "Warehouse crew", "description": "Boxes and nothing else", "permissions": ["nexus:box:read"], "version": 1}, saves[-1][1]
                assert page.url.endswith(saves[-1][0]) and re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", saves[-1][0]), saves[-1][0]
                expect(page.get_by_label("Notifications").get_by_text("Warehouse crew saved", exact=False)).to_be_visible()
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                shot("org-template-saved")
                # Read-only on /new: a refusal. On a template: no controls.
                state["manage"] = False
                page.goto(origin + "/system/organization-templates/new")
                expect(page.get_by_text("Creating a template needs the Instance manager or Instance owner role.", exact=True)).to_be_visible()
                page.goto(origin + f"/system/organization-templates/{PARTNER}")
                expect(page.get_by_role("heading", name="Field partner", exact=True)).to_be_visible()
                expect(page.get_by_text("You can view this. Changing it needs the Instance manager or Instance owner role.", exact=True)).to_be_visible()
                expect(name_field).to_be_disabled()
                expect(page.get_by_role("checkbox", name="nexus:box:write", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Delete Field partner", exact=True)).to_have_count(0)
                expect(bar()).to_have_count(0)
                shot("org-template-readonly")
                state["manage"] = True
                # Change: one feature added; only the description: "details changed".
                page.goto(origin + f"/system/organization-templates/{PARTNER}")
                expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).to_be_checked()
                expect(page.get_by_role("checkbox", name="warden:device:commissioning", exact=True)).to_be_checked()
                page.get_by_role("checkbox", name="nexus:box:write", exact=True).click()
                expect(bar()).to_contain_text("1 added")
                expect(bar()).to_contain_text("Applies to new setups only.")
                bar().get_by_role("button", name="Save template", exact=True).click()
                expect(bar()).to_have_count(0)
                assert saves[-1] == (PARTNER, {"name": "Field partner", "description": "Standard field operations: Warden tickets & boxes, Nexus telemetry.", "permissions": ["nexus:box:read", "nexus:box:write", "warden:device:commissioning"], "version": 4}), saves[-1]
                page.get_by_label("Description", exact=True).fill("Now with boxes written too")
                expect(bar()).to_contain_text("details changed")
                expect(bar().get_by_text("added", exact=False)).to_have_count(0)
                shot("org-template-details")
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")  # a toast lies over the bar on a phone
                # A conflict: somebody else saved first. Delete is off meanwhile. A reload that fails keeps the edit and the
                # conflict; one that succeeds shows their version.
                state["put_status"], state["put_code"] = 409, "org_template_version"
                bar().get_by_role("button", name="Save template", exact=True).click()
                assert saves[-1] == (PARTNER, {"name": "Field partner", "description": "Now with boxes written too", "permissions": ["nexus:box:read", "nexus:box:write", "warden:device:commissioning"], "version": 5}), saves[-1]
                alert = page.get_by_role("alert").filter(has_text="Someone else changed this template while you were editing.")
                expect(alert).to_be_visible()
                expect(alert).to_contain_text("Reloading shows the latest version and discards your changes.")
                expect(page.get_by_label("Description", exact=True)).to_be_disabled()
                expect(page.get_by_role("button", name="Delete Field partner", exact=True)).to_be_disabled()
                shot("org-template-conflict")
                state["list_fail"] = True
                alert.get_by_role("button", name="Reload template", exact=True).click()
                expect(page.get_by_text("Could not read the template again. Your changes are still here.", exact=True)).to_be_visible()
                expect(alert).to_be_visible()
                expect(page.get_by_label("Description", exact=True)).to_have_value("Now with boxes written too")
                expect(bar().get_by_role("button", name="Save template", exact=True)).to_be_disabled()  # the edit stays, but nothing saves over a conflict
                state["list_fail"] = False
                state["templates"] = [template(PARTNER, "Field partner", ["nexus:box:read"], 5, "Changed elsewhere", [NUSANTARA])] + [t for t in state["templates"] if t["id"] != PARTNER]
                state["put_status"], state["put_code"] = 200, None
                alert.get_by_role("button", name="Reload template", exact=True).click()
                expect(alert).to_have_count(0)
                expect(page.get_by_text("Could not read the template again. Your changes are still here.", exact=True)).to_have_count(0)
                expect(page.get_by_label("Description", exact=True)).to_have_value("Changed elsewhere")
                expect(page.get_by_role("checkbox", name="nexus:box:write", exact=True)).not_to_be_checked()
                expect(bar()).to_have_count(0)
                # Renamed, and the read after the save fails: that is said, and Delete is off, which would still carry the old name.
                state["list_fail"] = True
                name_field.fill("Field crew")
                bar().get_by_role("button", name="Save template", exact=True).click()
                expect(bar()).to_have_count(0)
                assert saves[-1][1]["name"] == "Field crew" and saves[-1][1]["version"] == 6, saves[-1]
                unread = page.get_by_role("alert").filter(has_text="Could not read this template again, so it may not be the latest version.")
                expect(unread).to_be_visible()
                expect(name_field).to_have_value("Field crew")
                expect(page.get_by_role("button", name=re.compile("^Delete "))).to_be_disabled()  # no delete after a failed read
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                shot("org-template-unread")
                state["list_fail"] = False
                unread.get_by_role("button", name="Retry", exact=True).click()
                expect(unread).to_have_count(0)
                # Delete, with the existing confirmation: a short press only hints, a press held to the end deletes.
                delete = page.get_by_role("button", name="Delete Field crew", exact=True)
                expect(delete).to_be_enabled()
                delete.click()
                expect(page.get_by_role("status").filter(has_text="Hold to confirm")).to_be_visible()
                if phone:
                    assert delete.bounding_box()["height"] >= 44
                shot("org-template-delete")
                # Our own delete is never reported as somebody else's, not even for a moment.
                page.evaluate("""() => { window.__elsewhere = false; new MutationObserver(() => {
                    if (document.body.innerText.includes("deleted elsewhere")) window.__elsewhere = true
                }).observe(document.body, { subtree: true, childList: true, characterData: true }) }""")
                delete.hover()  # waits until the button stands still
                page.mouse.down()
                expect(delete.locator("span[aria-hidden].w-full")).to_have_count(0)  # the fill goes when the hold fires
                page.mouse.up()
                expect(page).to_have_url(origin + "/system/organization-templates")
                expect(page.get_by_role("heading", name="No templates yet", exact=True)).to_have_count(0)
                expect(rows).to_have_count(2)
                assert PARTNER in state["deleted"], state["deleted"]
                assert page.evaluate("window.__elsewhere") is False, "own delete reported as deleted elsewhere"
                expect(page.get_by_label("Notifications").get_by_text("Field crew deleted", exact=False)).to_be_visible()
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                # Not found.
                page.goto(origin + "/system/organization-templates/55555555-5555-4555-8555-555555555555")
                expect(page.get_by_role("heading", name="Template not found", exact=True)).to_be_visible()
                expect(page.get_by_role("link", name="Back to templates", exact=True)).to_have_attribute("href", "/system/organization-templates")
                # An existing template while the apps could not be read: that error at once, not a loading state that never ends.
                state["apps_fail"] = True
                page.goto(origin + f"/system/organization-templates/{saves[0][0]}")
                expect(page.get_by_role("heading", name="Warehouse crew", exact=True)).to_be_visible()
                expect(page.get_by_text("Could not load the apps, so the features can’t be edited. Reload the page to try again.", exact=True)).to_be_visible()
                expect(page.get_by_role("status", name="Loading template", exact=True)).to_have_count(0)
                state["apps_fail"] = False

                # ---- Apps and features of one organization ------------------------------------------------------------
                state["recompute"] = True
                state["ceiling"] = {"everything": False, "permissions": ["nexus:box:read", "warden:device:commissioning", "warden:device:decommission"]}
                state["templates"] = fresh_templates() + [template(EXACT, "Exact now", ["nexus:box:read", "warden:device:commissioning", "warden:device:decommission"]),
                                                          template(FULL_BOX, "Full box", ["nexus:box:read", "nexus:box:write"]),
                                                          template(WARDEN_ONLY, "Warden only", ["warden:device:commissioning"])]
                apps_page = origin + "/system/organizations/nusantara/apps"
                start = page.get_by_role("button", name="Start from template", exact=True)
                save_as = page.get_by_role("button", name="Save as template", exact=True)
                # The limit held back: no buttons, nothing to load. Then it fails, and Retry works.
                state["ceiling_hold"] = True
                page.goto(apps_page)
                expect(page.get_by_label("Loading apps and features")).to_be_visible()
                expect(start).to_have_count(0)
                expect(save_as).to_have_count(0)
                state["parked_ceiling"].pop(0).fulfill(json=state["ceiling"])
                expect(start).to_be_visible()
                expect(save_as).to_be_visible()
                state["ceiling_fail"] = True
                page.goto(apps_page)
                expect(page.get_by_text("Could not load apps and features.", exact=True)).to_be_visible()
                expect(start).to_have_count(0)
                expect(save_as).to_have_count(0)
                state["ceiling_fail"] = False
                page.get_by_role("button", name="Retry", exact=True).click()
                expect(start).to_be_visible()
                page.goto(apps_page)
                expect(page.get_by_role("heading", name="Apps and features", exact=True)).to_be_visible()
                # The organization allows exactly "Exact now": one line says so, linked.
                same_line = page.get_by_text("Same features as the template", exact=False)
                expect(same_line).to_be_visible()
                expect(same_line.get_by_role("link", name="Exact now", exact=True)).to_have_attribute("href", f"/system/organization-templates/{EXACT}")
                expect(same_line).to_contain_text("Same features as the template Exact now.")
                shot("org-apps-same-features")
                # Nothing would change: said, and Load is off.
                start.click()
                dialog = page.get_by_role("dialog", name="Start from template")
                dialog.get_by_label("Exact now", exact=True).check()
                expect(dialog.get_by_text("This organization already has exactly these features.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                shot("org-apps-start-same")
                # The list is read again when the dialog opens, and it changes under the dialog: the chosen template is gone as
                # it was chosen, and Load is off until another is chosen.
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                state["list_hold"] = True
                start.click()
                dialog.get_by_label("Reporting only", exact=True).check()  # from what was read last
                expect(dialog.get_by_text("The templates are being read again. Load is off until that is done.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                state["templates"] = [dict(t, version=t["version"] + 1) if t["id"] == REPORTING else t for t in state["templates"]]
                state["parked"].pop(0).fulfill(json={"items": state["templates"]})
                expect(dialog.get_by_label("Reporting only", exact=True)).not_to_be_checked()
                expect(dialog.get_by_text("That template is no longer in the list as it was chosen. Choose again.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                dialog.get_by_label("Reporting only", exact=True).check()  # the new version, chosen again
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_enabled()
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                expect(start).to_be_focused()  # the focus comes back to what opened the dialog
                # Offline the read waits for the network: a template deleted meanwhile is on screen, and never loads.
                context.set_offline(True)
                start.click()
                dialog.get_by_label("Reporting only", exact=True).check()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()  # no load while offline
                expect(dialog.get_by_text("The templates are being read again. Load is off until that is done.", exact=True)).to_be_visible()
                kept = state["templates"]
                state["templates"] = [t for t in kept if t["id"] != REPORTING]
                context.set_offline(False)
                expect(dialog.get_by_text("That template is no longer in the list as it was chosen. Choose again.", exact=True)).to_be_visible()
                expect(dialog.get_by_label("Reporting only", exact=True)).to_have_count(0)
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                state["templates"] = kept
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                # The list fails while the dialog opens: said, and nothing can be loaded.
                state["list_fail"] = True
                start.click()
                expect(dialog.get_by_text("Could not read the templates again, so none can be loaded. Close this and try again.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                state["list_fail"] = False
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                expect(start).to_be_focused()
                # A template that takes features away from a role somebody holds: the counts, then the impact warning after the load.
                start.click()
                dialog.get_by_label("Reporting only", exact=True).check()
                expect(dialog.get_by_text("+0 added, −2 removed", exact=True)).to_be_visible()
                expect(dialog.get_by_text("will be replaced", exact=False)).to_have_count(0)
                dialog.get_by_role("button", name="Load into editor", exact=True).click()
                expect(dialog).to_have_count(0)
                expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).to_be_checked()
                expect(page.get_by_role("checkbox", name="warden:device:decommission", exact=True)).not_to_be_checked()
                expect(bar()).to_contain_text("2 removed")
                expect(bar()).to_contain_text("Taking away 2 features affects 1 role (1 person)")
                expect(bar()).to_contain_text("warden_ops (1 person) loses Device: commissioning, Device: decommission")
                shot("org-apps-template-loaded")
                # A draft is replaced: the dialog says so, and the load starts from the stored rows.
                bar().get_by_role("button", name="Discard", exact=True).click()
                expect(bar()).to_have_count(0)
                page.get_by_role("checkbox", name="warden:device:decommission", exact=True).click()  # a draft of our own
                expect(bar()).to_contain_text("1 removed")
                start.click()
                dialog.get_by_label("Reporting only", exact=True).check()
                expect(dialog.get_by_role("status")).to_have_text("+0 added, −1 removed Your unsaved changes below will be replaced.")
                dialog.get_by_role("button", name="Load into editor", exact=True).click()
                expect(bar()).to_contain_text("2 removed")  # counted from the stored rows, not from the draft
                # After the save the limit is read again, and that read is held back: Start opens, but nothing loads until it lands.
                state["ceiling_hold"] = True
                bar().get_by_role("button", name="Save", exact=True).click()
                expect(bar()).to_have_count(0)
                assert ceiling_saves[-1] == {"permissions": {"nexus:box": ["read"]}, "was": ["nexus:box:read", "warden:device:commissioning", "warden:device:decommission"]}, ceiling_saves[-1]
                start.click()
                dialog.get_by_label("Warden only", exact=True).check()
                # Counted against what the page still holds from before the save; Load is off until the limit has landed.
                expect(dialog.get_by_text("+0 added, −2 removed", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_disabled()
                state["parked_ceiling"].pop(0).fulfill(json=state["ceiling"])
                expect(dialog.get_by_text("+1 added, −1 removed", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Load into editor", exact=True)).to_be_enabled()
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                # A limit of one `*` row, with what administers Auth hidden under it: the load replaces the `*` by the feature it
                # covered that administers Auth, and the save sends exactly that, never the `*` itself.
                state["ceiling"] = {"everything": False, "permissions": ["*:read"]}
                state["usage"] = BOX_READER
                page.goto(apps_page)
                # What `*:read` covers here is one Nexus feature: that is "Reporting only", and nothing else.
                expect(same_line.get_by_role("link", name="Reporting only", exact=True)).to_have_attribute("href", f"/system/organization-templates/{REPORTING}")
                start.click()
                dialog.get_by_label("Warden only", exact=True).check()
                expect(dialog.get_by_text("+1 added, −1 removed", exact=True)).to_be_visible()
                if phone:
                    # The layout height: the dialog may still be zooming in, which makes the box on screen smaller.
                    assert dialog.get_by_role("button", name="Load into editor", exact=True).evaluate("e => e.offsetHeight") >= 44
                dialog.get_by_role("button", name="Load into editor", exact=True).click()
                expect(bar()).to_contain_text("1 added, 1 removed")
                expect(bar()).to_contain_text("Taking away 1 feature affects 1 role (1 person)")
                expect(bar()).to_contain_text("box_reader (1 person) loses Box: read")
                bar().get_by_role("button", name="Save", exact=True).click()
                expect(bar()).to_have_count(0)
                assert ceiling_saves[-1] == {"permissions": {"auth:org": ["read"], "warden:device": ["commissioning"]}, "was": ["*:read"]}, ceiling_saves[-1]
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                # Save as template: the registered features on screen, with a name and a description.
                state["ceiling"] = {"everything": False, "permissions": ["nexus:box:read", "auth:org:read", "legacy:old:thing"]}
                page.goto(apps_page)
                page.get_by_role("checkbox", name="nexus:box:write", exact=True).click()  # on screen now: two Nexus features
                save_as.click()
                dialog = page.get_by_role("dialog", name="Save as template")
                expect(dialog.get_by_text("2 registered features on screen will be in it.", exact=True)).to_be_visible()
                expect(dialog.get_by_role("button", name="Save template", exact=True)).to_be_disabled()  # no name yet
                dialog.get_by_label("Name", exact=True).fill("  Box reader  ")
                dialog.get_by_label("Description", exact=True).fill("Nexus boxes, read and written")
                shot("org-apps-save-as")
                sent = len(saves)
                state["put_hold"] = True
                dialog.get_by_role("button", name="Save template", exact=True).dblclick()  # two presses, one request
                # Held back: the fields are off and the dialog stays, Escape and Cancel included.
                expect(dialog.get_by_label("Name", exact=True)).to_be_disabled()
                expect(dialog.get_by_label("Description", exact=True)).to_be_disabled()
                expect(dialog.get_by_role("button", name="Cancel", exact=True)).to_be_disabled()
                page.keyboard.press("Escape")
                expect(dialog).to_be_visible()
                assert len(saves) == sent + 1, saves[sent:]
                held = state["parked_writes"].pop(0)
                held.fulfill(json={"id": urlsplit(held.request.url).path.rsplit("/", 1)[-1], "version": 1})
                expect(dialog).to_have_count(0)
                id_, body = saves[-1]
                assert body == {"name": "Box reader", "description": "Nexus boxes, read and written", "permissions": ["nexus:box:read", "nexus:box:write"], "version": 1}, body
                assert re.fullmatch(r"[0-9a-f-]{36}", id_), id_
                expect(page.get_by_label("Notifications").get_by_text("Box reader saved as a template", exact=False)).to_be_visible()
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                # A refusal keeps the dialog and its draft.
                state["put_status"], state["put_code"] = 409, "org_template_name"
                save_as.click()
                dialog.get_by_label("Name", exact=True).fill("Box reader")
                dialog.get_by_role("button", name="Save template", exact=True).click()
                expect(dialog.get_by_role("alert")).to_have_text("Another template has this name. Choose a different one.")
                expect(dialog.get_by_label("Name", exact=True)).to_have_value("Box reader")
                dialog.get_by_role("button", name="Cancel", exact=True).click()
                state["put_status"], state["put_code"] = 200, None
                # When that read fails, the line is missing and nothing else: no Start (there is no list to choose from), Save as before.
                state["list_fail"] = True
                page.goto(apps_page)
                expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).to_be_visible()
                expect(page.get_by_text("Same features as the template", exact=False)).to_have_count(0)
                expect(page.get_by_text("Could not load templates", exact=True)).to_have_count(0)
                expect(start).to_have_count(0)
                expect(save_as).to_be_visible()
                state["list_fail"] = False
                # A stale `was` (another person changed the list meanwhile): nothing is saved, the draft stays, the notice
                # says so and offers to load the current list.
                state["ceiling"] = {"everything": False, "permissions": ["nexus:box:read"]}
                page.goto(apps_page)
                commission = page.get_by_role("checkbox", name="warden:device:commissioning", exact=True)
                decommission = page.get_by_role("checkbox", name="warden:device:decommission", exact=True)
                commission.click()
                expect(bar()).to_contain_text("1 added")
                state["ceiling_conflict"] = True
                bar().get_by_role("button", name="Save", exact=True).click()
                notice = page.get_by_role("alert").filter(has_text="Somebody else changed the apps and features of this organization. Nothing was saved.")
                expect(notice).to_be_visible()
                assert ceiling_saves[-1] == {"permissions": {"nexus:box": ["read"], "warden:device": ["commissioning"]}, "was": ["nexus:box:read"]}, ceiling_saves[-1]
                expect(commission).to_be_checked()  # the draft stays
                expect(bar()).to_contain_text("1 added")
                expect(bar().get_by_role("button", name="Save", exact=True)).to_be_disabled()  # it would only be refused again
                shot("ceiling-conflict-notice")
                # Load with the answer held: nothing can be edited or saved while it loads, and the draft stays.
                state["ceiling_hold"] = True
                notice.get_by_role("button", name="Load the current list", exact=True).click()
                expect(notice.get_by_role("button", name="Loading…", exact=True)).to_be_disabled()
                expect(commission).to_be_checked()
                expect(commission).to_be_disabled()
                expect(bar()).to_contain_text("1 added")
                expect(bar().get_by_role("button", name="Save", exact=True)).to_be_disabled()  # nothing is saved while it loads
                for _ in range(100):
                    if state["parked_ceiling"]:
                        break
                    page.wait_for_timeout(50)
                assert state["parked_ceiling"], "the ceiling read did not start"
                state["parked_ceiling"].pop(0).fulfill(json=state["ceiling"])
                expect(notice).to_have_count(0)
                expect(decommission).to_be_checked()  # the current list
                expect(commission).not_to_be_checked()
                expect(bar()).to_have_count(0)
                shot("ceiling-conflict-loaded")
                # A refused Load keeps the draft and the notice; Retry brings the picker back with the draft, and Load works.
                state["ceiling"] = {"everything": False, "permissions": ["nexus:box:read"]}
                page.goto(apps_page)
                commission = page.get_by_role("checkbox", name="warden:device:commissioning", exact=True)
                decommission = page.get_by_role("checkbox", name="warden:device:decommission", exact=True)
                commission.click()
                state["ceiling_conflict"] = True
                bar().get_by_role("button", name="Save", exact=True).click()
                expect(notice).to_be_visible()
                expect(commission).to_be_checked()
                state["ceiling_fail"] = True
                notice.get_by_role("button", name="Load the current list", exact=True).click()
                expect(notice.get_by_text("Could not load the current list. Try again.", exact=True)).to_be_visible()
                expect(notice.get_by_role("button", name="Load the current list", exact=True)).to_be_enabled()
                # A failed read leaves the draft guarded: leaving asks first; Stay keeps it, and Retry brings the editor back.
                # The breadcrumb's organization link is on screen in every viewport; the sidebar is closed on a phone.
                page.get_by_role("navigation", name="Breadcrumb").get_by_role("link").last.click()
                leave = page.get_by_role("alertdialog", name="Leave without saving?")
                expect(leave).to_contain_text("You have unsaved changes to apps and features. Leaving will discard them.")
                leave.get_by_role("button", name="Stay", exact=True).click()
                expect(leave).to_have_count(0)
                expect(notice).to_be_visible()
                state["ceiling_fail"] = False
                page.get_by_role("button", name="Retry", exact=True).click()
                expect(commission).to_be_checked()
                expect(bar()).to_contain_text("1 added")
                expect(notice).to_be_visible()
                notice.get_by_role("button", name="Load the current list", exact=True).click()
                expect(notice).to_have_count(0)
                expect(decommission).to_be_checked()
                expect(commission).not_to_be_checked()
                expect(bar()).to_have_count(0)
                # Who may only read, and an organization with everything: no buttons.
                state["manage"] = False
                page.goto(apps_page)
                expect(start).to_have_count(0)
                expect(save_as).to_have_count(0)
                state["manage"] = True
                state["ceiling"] = {"everything": True, "permissions": ["*:*"]}
                page.goto(apps_page)
                expect(start).to_have_count(0)
                expect(save_as).to_have_count(0)
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
