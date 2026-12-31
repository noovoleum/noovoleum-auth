"""Home against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers, for an instance owner, an organization admin and a member at 1440 and 390 in both themes: the app tiles by last
use and "Show all", what waits for this person (all counted, five shown; their own request left out), what needs
fixing, the newest activity each may read, the passkey line, nothing waiting, agents switched off, no apps, one part
failing while the others stay, and that a member never asks for the audit log, the applications or the access requests.
R-home P6..P10 are each one assertion of their own, so a removal check can find its rule by name in the red output.
Screenshots are synthetic-fixture renders, from the window.
"""
import json
import os
import re
from datetime import datetime, timedelta, timezone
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
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi"}


def me(role, orgs=True, **rights):
    """A person and their rights. An organization admin has nothing but the organization; a member nothing at all."""
    return {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@nusantara.example", "platformAdmin": False},
            "orgs": [{**ORG, "role": role, "permissions": ["nexus:box:read"] if role != "member" else []}] if orgs else [], **rights}


OWNER = me("owner", platformOwner=True, platformRead=True, elevationDecide=True, appRead=True, appManage=True, auditRead=True, auditPiiRead=True, orgRead=True, passkey=True)
ADMIN = me("admin", passkey=True)
MEMBER = me("member", passkey=False)


def apps():
    now = datetime.now(timezone.utc)
    at = lambda minutes: (now - timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def app(i, title, last, linked=True):
        return {"id": i, "title": title, "href": f"https://{i}.example" if linked else None, "icon": None, "last_used": last,
                "organizations": [{"id": "nusantara", "name": "Nusantara Energi"}]}
    # Three with a time, five without: latest first, then the rest by name. Field Tool has no launch link.
    return [app("zeta", "Zeta", None), app("warden", "Warden", at(4.5)), app("alpha", "Alpha", None), app("nexus", "Nexus", at(22)),
            app("field", "Field Tool", at(3 * 1440), linked=False), app("beta", "Beta", None), app("gamma", "Gamma", None), app("delta", "Delta", None)]


ORDER = ["Warden", "Nexus", "Field Tool", "Alpha", "Beta", "Delta", "Gamma", "Zeta"]


def proposals(extra=0):
    now = datetime.now(timezone.utc)
    at = lambda minutes: (now + timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def ask(i, app, agent, title, minutes, status="open"):
        return {"id": i, "app": app, "app_name": app.capitalize(), "tool": "run", "title": title, "agent": agent, "status": status,
                "created_at": at(-30), "expires_at": at(minutes), "finished_at": None, "locked": False}
    return [ask("p1", "warden", "Claude Code", "Assign ticket #4812 to Field Crew B", 12), ask("p2", "nexus", "Cursor", "Restart telemetry stream on box #104", 24),
            ask("p3", "nexus", None, "Export monthly report from Nexus", -5, "done"),
            *[ask(f"x{i}", "zeta", "Codex", f"Renew token number {i}", 40 + i) for i in range(extra)]]


def elevations():
    now = datetime.now(timezone.utc)
    at = lambda minutes: (now + timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def row(i, who, by, roles, minutes, status="pending", can_approve=True):
        return {"id": i, "subject": {"id": who.split()[0].lower(), "name": who, "email": f"{who.split()[0].lower()}@nusantara.example"},
                "requester": by, "roles": roles, "status": status, "created_at": at(-20), "decision_deadline": at(minutes), "decided_by": None,
                "decided_at": None, "self_approved": None, "closed_by": None, "closed_at": None, "can_approve": can_approve, "can_deny": can_approve, "can_cancel": False}
    return {"can_request": True, "items": [
        row("e1", "Sinta Wijaya", {"id": "devi", "name": "Devi Lestari"}, ["platform_auditor"], 18),
        # The person's own request: the server would even let them approve it, but it does not wait for them.
        row("e2", "Budi Santoso", {"id": "ratna", "name": "Ratna Wibowo"}, ["platform_support"], 30),
        row("e3", "Ayu Nara", {"id": "devi", "name": "Devi Lestari"}, ["platform_admin"], -60, "approved", False),
    ]}


def clients():
    def c(app, name, **extra):
        return {"app": app, "client_id": f"c-{app}", "audience": f"https://api.{app}.example", "disabled": False, "redirects": [], "display_name": name,
                "registry_error": None, "registry_stale": False, "registry_diff": None, **extra}
    return {"items": [
        c("nexus", "Nexus", registry_diff={"current_version": 1, "candidate_version": 2, "base_etag": "b1", "display_name_changed": False, "added": ["nexus:box:scan"], "changed": ["nexus:box:read"],
                                            "changed_descriptions": [{"permission": "nexus:box:read", "current": "Read boxes", "candidate": "Read boxes differently"}], "removed": ["nexus:box:write"], "restores": []}),
        c("partner-portal", "Partner Portal", registry_error="registry_timeout", registry_stale=True),
        c("warden", "Warden", rotation_pending=True),
        c("field", "Field Tool"),
    ]}


def events(org=False):
    now = datetime.now(timezone.utc)
    rows = [("member.role", "user:ratna", "Budi Santoso", {"orgId": "nusantara", "email": "budi@nusantara.example", "previousRole": "member", "role": "dispatcher"}),
            ("invitation.create", "user:ratna", None, {"orgId": "nusantara", "email": "sari@nusantara.example", "role": "member"}),
            ("role.create", "user:devi", None, {"orgId": "nusantara", "role": "dispatcher", "permission": {"nexus:box": ["read"]}}),
            ("app.registered", "client:partner-portal", None, {"app": "partner-portal"}),
            ("mcp.approved", "user:ratna", None, {"app": "warden", "mcpTool": "assign", "mcpClientName": "Claude Code"}),
            ("organization.rename", "user:ratna", None, {"orgId": "nusantara", "previousSlug": "nusantara", "slug": "nusantara"})]
    names = {"user:ratna": "Ratna Wibowo", "user:devi": "Devi Lestari"}
    out = []
    for i, (what, actor, person, detail) in enumerate(rows):
        e = {"at": (now - timedelta(minutes=19 * (i + 1))).isoformat(timespec="seconds").replace("+00:00", "Z"), "actor": actor, "what": what,
             "type": what.split(".")[0], "class": "audit", "subject": "", "detail": detail}
        if org:  # the organization view names current members
            e.update(actorName=names.get(actor), personName=person, personEmail=detail.get("email"))
        out.append(e)
    return out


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
            asked = []  # every /v1 request, for the member's "nothing asked for"
            page.on("request", lambda r: asked.append(urlsplit(r.url).path + ("?" + urlsplit(r.url).query if urlsplit(r.url).query else "")) if "/v1/" in r.url else None)
            state = {"me": OWNER, "apps": apps(), "proposals": proposals(), "proposals_status": 200, "elevations": elevations(), "clients": clients()}

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": True, "ssoProvider": "authentik", "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/mcp/connections", [])
            page.route("**/v1/me", lambda r: r.fulfill(json=state["me"]))
            page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=state["apps"]))
            page.route("**/v1/mcp/proposals", lambda r: r.fulfill(status=state["proposals_status"], json=state["proposals"]))
            page.route("**/v1/engine/elevation-requests", lambda r: r.fulfill(json=state["elevations"]))
            page.route("**/v1/engine/apps", lambda r: r.fulfill(json=state["clients"]))
            page.route("**/v1/audit**", lambda r: r.fulfill(json={"items": events(), "next": None}))
            page.route("**/v1/orgs/*/audit**", lambda r: r.fulfill(json={"items": events(org=True), "next": None}))
            page.route("**/v1/orgs/*/ceiling", lambda r: r.fulfill(json={"everything": False, "permissions": []}))
            page.route("**/v1/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": []}))

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:  # the window, never the whole page
                    page.screenshot(path=f"{screenshots}/home-{name}-{width}-{theme}.png", animations="disabled")

            def heading(name):
                return page.get_by_role("heading", name=name, exact=True)

            def tiles():
                return page.get_by_role("list", name="Your apps").get_by_role("listitem")

            def titles():
                # The name of each tile, in order: an assertion on it waits for the list to settle.
                return tiles().locator("span.font-medium")

            def waiting():
                return page.get_by_role("list", name="Waiting for you").get_by_role("listitem")

            def needs_you():
                return heading(re.compile("^Needs you"))

            def top(locator):
                return locator.bounding_box()["y"]

            # 1. An instance owner: everything, in its place. Apps and activity left, needs you right; fixing above.
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            expect(page.get_by_text("No passkey on your account yet.", exact=False)).to_have_count(0)  # a passkey is known: no line
            expect(heading(re.compile("^Needs fixing"))).to_be_visible()
            fixing = page.get_by_role("list", name="Applications that need fixing").get_by_role("listitem")
            expect(fixing).to_have_count(3)
            expect(fixing.nth(0).get_by_text("Review", exact=True)).to_be_visible()
            expect(fixing.nth(0).get_by_role("link", name="Nexus", exact=True)).to_have_attribute("href", "/applications/clients/nexus?q=")
            expect(fixing.nth(0)).to_contain_text("New permissions wait for review: 1 added, 1 changed, 1 removed, 1 description changed.")
            expect(fixing.nth(1)).to_contain_text("Not answering")
            expect(fixing.nth(1)).to_contain_text("Its permission list could not be read.")
            expect(fixing.nth(1).get_by_role("link", name="Partner Portal", exact=True)).to_have_attribute("href", "/applications/clients/partner-portal?q=")
            expect(fixing.nth(2)).to_contain_text("Old secret")
            expect(fixing.nth(2).get_by_role("link", name="Warden", exact=True)).to_have_attribute("href", "/applications/clients/warden?q=")
            expect(fixing.get_by_role("button")).to_have_count(0)  # no action here
            expect(page.get_by_role("link", name="Applications →", exact=True)).to_have_attribute("href", "/applications?q=")
            expect(heading(re.compile("^Your apps"))).to_contain_text("8")
            expect(titles()).to_have_text(ORDER[:6])
            expect(page.get_by_text("Showing 6 of 8", exact=True)).to_be_visible()
            expect(tiles().filter(has_text="Warden")).to_contain_text("Used 4 min ago")
            expect(tiles().filter(has_text="Warden").get_by_role("link")).to_have_attribute("href", "https://warden.example")
            expect(tiles().filter(has_text="Zeta")).to_have_count(0)
            field = tiles().filter(has_text="Field Tool")
            expect(field).to_contain_text("No launch link")  # shown, not clickable, and says so
            expect(field.get_by_role("link")).to_have_count(0)
            expect(field.locator("time, a, button")).to_have_count(0)
            expect(field).to_contain_text("Used ")  # a date, days later
            if not phone:  # the hover card names the organizations that give the access
                tiles().filter(has_text="Warden").hover()
                expect(page.get_by_text("Access through Nusantara Energi", exact=True)).to_be_visible()
                page.mouse.move(0, 0)
            # R-home P9: the person's own request is not counted as waiting for them, whoever may approve it.
            assert waiting().filter(has_text="Budi Santoso").count() == 0, "R-home P9: the person's own access request waits for them"
            assert page.get_by_role("button", name="Approve", exact=True).count() == 0, "R-home P4: a yes is offered before what would run is on screen"
            expect(needs_you()).to_contain_text("3")
            expect(waiting()).to_have_count(3)  # soonest first: 12 min, 18 min, 24 min
            expect(waiting().nth(0)).to_contain_text("Assign ticket #4812 to Field Crew B")
            expect(waiting().nth(0)).to_contain_text("Warden · Claude Code")
            expect(waiting().nth(0).get_by_role("link", name="Review Assign ticket #4812 to Field Crew B", exact=True)).to_have_attribute("href", "/approvals?id=p1")
            expect(waiting().nth(1)).to_contain_text("Sinta Wijaya requests Auditor")
            expect(waiting().nth(1).get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_have_attribute("href", "/system/staff")
            expect(waiting().nth(2).get_by_role("link", name="Review Restart telemetry stream on box #104", exact=True)).to_have_attribute("href", "/approvals?id=p2")
            expect(waiting().filter(has_text="Export monthly report")).to_have_count(0)  # decided: not waiting
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_attribute("href", "/approvals")
            expect(heading("Recent activity across Auth")).to_be_visible()
            activity = page.get_by_role("list", name="Recent activity").get_by_role("listitem")
            expect(activity).to_have_count(6)
            expect(activity.nth(0)).to_contain_text("changed the role of")
            expect(activity.nth(0)).to_contain_text("19 min ago")
            expect(page.get_by_role("link", name="Open audit log →", exact=True)).to_have_attribute("href", "/audit")
            if phone:  # one column: needs fixing, needs you, apps, activity
                assert top(heading(re.compile("^Needs fixing"))) < top(needs_you()) < top(heading(re.compile("^Your apps"))) < top(heading("Recent activity across Auth")), "phone order"
            else:  # apps and activity left, needs you right, fixing above
                assert top(heading(re.compile("^Needs fixing"))) < top(heading(re.compile("^Your apps"))) and top(heading("Recent activity across Auth")) > top(heading(re.compile("^Your apps")))
                assert needs_you().bounding_box()["x"] > heading(re.compile("^Your apps")).bounding_box()["x"] + 300
            shot("owner")
            # "Show all" on the same page, with the search field of today; fewer again.
            page.get_by_role("button", name="Show all 8", exact=True).click()
            expect(page.get_by_role("searchbox", name="Search your apps")).to_be_visible()
            expect(titles()).to_have_text(ORDER)
            page.get_by_role("button", name="Show fewer", exact=True).click()
            expect(page.get_by_role("searchbox", name="Search your apps")).to_have_count(0)
            expect(titles()).to_have_text(ORDER[:6])
            page.get_by_role("button", name="Show all 8", exact=True).click()
            page.get_by_role("searchbox", name="Search your apps").fill("gam")
            expect(titles()).to_have_text(["Gamma"])
            page.get_by_role("searchbox", name="Search your apps").fill("zz")
            expect(heading("No matching apps")).to_be_visible()
            page.get_by_role("button", name="Clear search", exact=True).click()
            expect(titles()).to_have_text(ORDER)
            # Every request is counted (six), five are shown.
            state["proposals"] = proposals(extra=3)
            page.reload()
            expect(waiting()).to_have_count(5)
            assert needs_you().inner_text().split()[-1] == "6", "R-home P10: the count is taken after the cut"
            # 2. One part fails: the others stay, nothing is counted while it is unknown, and Retry brings it back.
            state["proposals"] = proposals()
            state["proposals_status"] = 500
            page.reload()
            alert = page.get_by_role("alert").filter(has_text="Could not load approvals")
            expect(alert).to_be_visible()
            expect(alert.get_by_role("button", name="Retry", exact=True)).to_be_visible()
            expect(titles()).to_have_text(ORDER[:6])
            expect(activity).to_have_count(6)
            expect(waiting()).to_have_count(1)  # the access request still shows
            expect(needs_you()).to_have_text("Needs you")  # how many wait is not known: no count
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            state["proposals_status"] = 200
            alert.get_by_role("button", name="Retry", exact=True).click()
            expect(alert).to_have_count(0)
            expect(waiting()).to_have_count(3)
            expect(needs_you()).to_contain_text("3")
            # Agents switched off for the owner: the section stays for the access request, and "All approvals" leads
            # nowhere now, so it is not offered.
            state["proposals_status"] = 404
            page.reload()
            expect(waiting()).to_have_count(1)
            expect(needs_you()).to_contain_text("1")
            expect(page.get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_have_attribute("href", "/system/staff")
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            state["proposals_status"] = 200
            # 3. A member with agents switched off (the query answers null): apps and the passkey line only, and nothing
            #    else is even asked for. The asks come first, each its own assertion: a removal check finds its rule by name.
            state.update(me=MEMBER, proposals_status=404)
            asked.clear()
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            expect(titles()).to_have_text(ORDER[:6])
            page.wait_for_load_state("networkidle")
            assert not any("audit" in a for a in asked), "R-home P6: a member asked for the audit log"
            assert not any(a.startswith("/v1/engine/apps") for a in asked), "R-home P7: a member asked for the applications"
            assert not any(a.startswith("/v1/engine/elevation-requests") for a in asked), "R-home P8: a member asked for the access requests"
            assert any(a == "/v1/me/apps/overview" for a in asked), asked
            expect(needs_you()).to_have_count(0)  # no approvals to read and no access requests: the whole section is missing
            expect(page.get_by_text("Nothing waiting for your decision.", exact=True)).to_have_count(0)
            expect(page.get_by_text("No passkey on your account yet. Add one to sign in without email codes and confirm approvals faster.", exact=True)).to_be_visible()
            expect(page.get_by_role("link", name="Add passkey", exact=True)).to_have_attribute("href", "/account/security")
            expect(page.get_by_role("button", name="Later", exact=True)).to_have_count(0)
            for part in ("Needs fixing", "Recent activity"):
                expect(heading(re.compile("^" + part))).to_have_count(0)
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            # 4. The same member with agents on and nothing waiting: the section is back, as one quiet line.
            state.update(proposals_status=200, proposals=[])
            page.reload()
            expect(needs_you()).to_have_text("Needs you")
            expect(page.get_by_text("Nothing waiting for your decision.", exact=True)).to_be_visible()
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            if phone:  # the passkey line first, then needs you, then the apps
                assert top(page.get_by_text("No passkey on your account yet.", exact=True)) < top(needs_you()) < top(heading(re.compile("^Your apps"))), "phone order: passkey line, needs you, apps"
            shot("member")
            # 5. An organization admin: the organization's log, nothing of applications or access requests, nothing waiting.
            state.update(me=ADMIN, elevations={"can_request": False, "items": []})
            asked.clear()
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            page.wait_for_load_state("networkidle")
            assert any(a.startswith("/v1/orgs/nusantara/audit?limit=6") for a in asked), asked
            assert not any(a.startswith("/v1/audit") for a in asked), "R-home P6: the whole installation's log was asked for without auditRead"
            assert not any(a.startswith("/v1/engine/apps") for a in asked), "R-home P7: the applications were asked for without the right to read them"
            assert not any(a.startswith("/v1/engine/elevation-requests") for a in asked), "R-home P8: the access requests were asked for without platformRead"
            expect(heading(re.compile("^Needs fixing"))).to_have_count(0)
            expect(heading("Recent activity in Nusantara Energi")).to_be_visible()
            expect(activity.nth(0)).to_contain_text("Ratna Wibowo changed the role of Budi Santoso to dispatcher")
            expect(page.get_by_role("link", name="Open audit log →", exact=True)).to_have_attribute("href", "/orgs/nusantara/audit")
            expect(page.get_by_text("Nothing waiting for your decision.", exact=True)).to_be_visible()
            shot("admin")
            # 6. Nobody's apps: today's empty state with its three actions.
            state.update(apps=[])
            page.reload()
            expect(heading("No accessible apps yet")).to_be_visible()
            expect(page.get_by_role("link", name="View organization", exact=True)).to_have_attribute("href", "/orgs/nusantara/overview")
            state.update(me=me("member", orgs=False, passkey=False, appManage=True), apps=[])
            page.reload()
            expect(page.get_by_role("link", name="Register application", exact=True)).to_have_attribute("href", "/applications/register?q=")
            state.update(me=me("member", orgs=False, passkey=False))
            page.reload()
            expect(page.get_by_role("link", name="Account settings", exact=True)).to_have_attribute("href", "/account/security")
            assert not errors, errors
            context.close()
            print(f"PASS home {width}px {theme}: tiles and Show all, needs you (all counted, own request left out), agents off, needs fixing, activity by right, one part failing, member asks for nothing else, no apps")
