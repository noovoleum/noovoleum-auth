"""Home against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers, for an instance owner, an organization admin and a member at 1440 and 390 in both themes: the app tiles by last
use and "Show all", what waits for this person (all counted, five shown, by the server's can_approve and the deadline),
what needs fixing, the newest activity each may read, the passkey line, nothing waiting, agents switched off, a right
that went, a failed refresh, time passing, no apps, and that a member never asks for the audit log, the applications or
the access requests. R-home P6..P15 are each one assertion of their own, so a removal check can find its rule by name in
the red output; a request to anything but a file of the bundle or a route named below fails the test.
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
CLOCK = {"ahead": timedelta(0)}  # how far the page's clock has been moved: the fixtures' times follow it
stamp = lambda: datetime.now(timezone.utc) + CLOCK["ahead"]
DEVI, RATNA = {"id": "devi", "name": "Devi Lestari"}, {"id": "ratna", "name": "Ratna Wibowo"}


def me(role, orgs=True, **rights):
    """A person and their rights. An organization admin has nothing but the organization; a member nothing at all."""
    return {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@nusantara.example", "platformAdmin": False},
            "orgs": [{**ORG, "role": role, "permissions": ["nexus:box:read"] if role != "member" else []}] if orgs else [], **rights}


OWNER = me("owner", platformOwner=True, platformRead=True, elevationDecide=True, appRead=True, appManage=True, auditRead=True, auditPiiRead=True, orgRead=True, passkey=True)
ADMIN = me("admin", passkey=True)
MEMBER = me("member", passkey=False)


def apps():
    now = stamp()
    at = lambda minutes: (now - timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def app(i, title, last, linked=True):
        return {"id": i, "title": title, "href": f"https://{i}.example" if linked else None, "icon": None, "last_used": last,
                "organizations": [{"id": "nusantara", "name": "Nusantara Energi"}]}
    # Three with a time, five without: latest first, then the rest by name. Field Tool has no launch link.
    return [app("zeta", "Zeta", None), app("warden", "Warden", at(4.5)), app("alpha", "Alpha", None), app("nexus", "Nexus", at(22)),
            app("field", "Field Tool", at(3 * 1440), linked=False), app("beta", "Beta", None), app("gamma", "Gamma", None), app("delta", "Delta", None)]


ORDER = ["Warden", "Nexus", "Field Tool", "Alpha", "Beta", "Delta", "Gamma", "Zeta"]


def proposals(extra=0):
    now = stamp()
    at = lambda minutes: (now + timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def ask(i, app, agent, title, minutes, status="open"):
        return {"id": i, "app": app, "app_name": app.capitalize(), "tool": "run", "title": title, "agent": agent, "status": status,
                "created_at": at(-30), "expires_at": at(minutes), "finished_at": None, "locked": False}
    return [ask("p1", "warden", "Claude Code", "Assign ticket #4812 to Field Crew B", 12), ask("p2", "nexus", "Cursor", "Restart telemetry stream on box #104", 24),
            ask("p3", "nexus", None, "Export monthly report from Nexus", -5, "done"),
            *[ask(f"x{i}", "zeta", "Codex", f"Renew token number {i}", 40 + i) for i in range(extra)]]


def elevations():
    now = stamp()
    at = lambda minutes: (now + timedelta(minutes=minutes)).isoformat(timespec="seconds").replace("+00:00", "Z")

    def row(i, who, by, roles, minutes, status="pending", can_approve=True):
        return {"id": i, "subject": {"id": who.split()[0].lower(), "name": who, "email": f"{who.split()[0].lower()}@nusantara.example"},
                "requester": by, "roles": roles, "status": status, "created_at": at(-20), "decision_deadline": at(minutes), "decided_by": None,
                "decided_at": None, "self_approved": None, "closed_by": None, "closed_at": None, "can_approve": can_approve, "can_deny": can_approve, "can_cancel": False}
    return {"can_request": True, "items": [
        row("e1", "Sinta Wijaya", DEVI, ["platform_auditor"], 18),
        # The person's own requests wait for them exactly when the server says they may approve: can_approve is the rule.
        row("e2", "Budi Santoso", RATNA, ["platform_support"], 30, can_approve=False),
        row("e3", "Ayu Nara", DEVI, ["platform_admin"], -60, "approved", False),
        # A pending request of others this person may not approve, and one past its deadline that they may.
        row("e4", "Citra Halim", DEVI, ["platform_developer"], 25, can_approve=False),
        row("e5", "Dewi Puspita", DEVI, ["platform_support"], -5),
        row("e6", "Eko Prasetyo", RATNA, ["platform_support"], 45),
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
    now = stamp()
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
            CLOCK["ahead"] = timedelta(0)  # the fixtures follow the page's clock, which a moved one leaves ahead
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            asked = []  # every read the page makes, for the member's "nothing asked for"
            unknown = []  # every request that was neither a file of the bundle nor a route named below
            state = {"me": OWNER, "apps": apps(), "proposals": proposals(), "proposals_status": 200, "elevations": elevations(), "clients": clients()}
            known = re.compile(r"^(?:/api/auth/.*|/v1/meta|/v1/setup|/v1/mcp/connections|/v1/me/apps|/v1/me/apps/overview|/v1/me|/v1/mcp/proposals"
                               r"|/v1/engine/elevation-requests|/v1/engine/apps|/v1/audit|/v1/orgs/nusantara/(?:audit|ceiling|members))$")

            def trap(route):  # registered last, so it sees each request first; a null organization's log would end here
                url = urlsplit(route.request.url)
                if url.path.startswith(("/v1/", "/api/")) and not known.match(url.path):
                    unknown.append(route.request.url)
                    return route.fulfill(status=500, json={"code": "unexpected"})
                route.fallback()

            def fixed(body, status=200):  # a handler of one parameter: Playwright hands a second one the request, not the body
                return lambda route: route.fulfill(status=status, json=body)

            def wire(p):  # the answers a page gets: fixed ones, the state, then the trap over everything
                p.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
                p.on("request", lambda r: asked.append(urlsplit(r.url).path + ("?" + urlsplit(r.url).query if urlsplit(r.url).query else "")) if r.resource_type in ("fetch", "xhr") else None)  # whatever its address: "/null?limit=6" would show here too
                for pattern, body, status in [("**/api/auth/**", None, 200), ("**/v1/me/apps", [], 200),
                                              ("**/v1/meta", {"issuer": ISSUER, "sso": True, "ssoProvider": "authentik", "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}, 200),
                                              ("**/v1/setup", {"code": "not_found"}, 404), ("**/v1/mcp/connections", [], 200)]:
                    p.route(pattern, fixed(body, status))
                p.route("**/v1/me", lambda r: r.fulfill(json=state["me"]))
                p.route("**/v1/me/apps/overview", lambda r: r.fulfill(status=state.get("apps_status", 200), json=state["apps"]))
                p.route("**/v1/mcp/proposals", lambda r: r.fulfill(status=state["proposals_status"], json=state["proposals"]))
                p.route("**/v1/engine/elevation-requests", lambda r: r.fulfill(json=state["elevations"]))
                p.route("**/v1/engine/apps", lambda r: r.fulfill(json=state["clients"]))
                p.route("**/v1/audit**", lambda r: r.fulfill(json={"items": events(), "next": None}))
                p.route("**/v1/orgs/*/audit**", lambda r: r.fulfill(json={"items": events(org=True), "next": None}))
                p.route("**/v1/orgs/*/ceiling", lambda r: r.fulfill(json={"everything": False, "permissions": []}))
                p.route("**/v1/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": []}))
                p.route(f"{origin}/**", trap)

            wire(page)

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

            def fresh_asks():  # let the page on its way out finish its requests, then count from the next load
                page.wait_for_load_state("networkidle")
                asked.clear()

            def open_sidebar():
                if phone:
                    page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                    expect(page.get_by_role("dialog", name="Sidebar")).to_be_visible()
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")  # it slides in
                    return page.get_by_role("dialog", name="Sidebar")
                return page.locator("[data-slot=app-sidebar]")

            def close_sidebar():
                if phone:
                    page.keyboard.press("Escape")
                    expect(page.get_by_role("dialog", name="Sidebar")).to_have_count(0)

            def same_line(a, b):
                pa, pb = a.bounding_box(), b.bounding_box()
                assert abs((pa["y"] + pa["height"] / 2) - (pb["y"] + pb["height"] / 2)) < 6, f"not on one line: {pa} vs {pb}"

            # 1. An instance owner: everything, in its place. Apps and activity left, needs you right; fixing above.
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            # Home leads the Personal group in the sidebar, and is the current page only here.
            nav = open_sidebar()
            personal = nav.get_by_role("list", name="Personal").get_by_role("link")
            expect(personal).to_have_count(2)
            expect(personal.nth(0)).to_have_text("Home")
            expect(personal.nth(1)).to_contain_text("Approvals")
            home_link = nav.get_by_role("link", name="Home", exact=True)
            expect(home_link).to_have_attribute("href", "/")
            expect(home_link).to_have_attribute("aria-current", "page")
            close_sidebar()
            expect(page.get_by_text("No passkey on your account yet.", exact=False)).to_have_count(0)  # a passkey is known: no line
            expect(heading(re.compile("^Needs fixing"))).to_be_visible()
            fixing = page.get_by_role("list", name="Applications that need fixing").get_by_role("listitem")
            expect(fixing).to_have_count(3)
            expect(fixing.nth(0).get_by_text("Review", exact=True)).to_be_visible()
            expect(fixing.nth(0).get_by_role("link", name="Nexus", exact=True)).to_have_attribute("href", "/applications/clients/nexus?q=")
            expect(fixing.nth(0)).to_contain_text("Changes wait for review: 1 added, 1 removed, 1 description changed.")
            expect(fixing.nth(1)).to_contain_text("Not answering")
            expect(fixing.nth(1)).to_contain_text("Its permission list could not be read.")
            expect(fixing.nth(1).get_by_role("link", name="Partner Portal", exact=True)).to_have_attribute("href", "/applications/clients/partner-portal?q=")
            expect(fixing.nth(2)).to_contain_text("Old secret")
            expect(fixing.nth(2).get_by_role("link", name="Warden", exact=True)).to_have_attribute("href", "/applications/clients/warden?q=")
            expect(fixing.get_by_role("button")).to_have_count(0)  # no action here
            # Each part's link stands on the line of its heading, and nothing is decided on this page.
            same_line(heading(re.compile("^Needs fixing")), page.get_by_role("link", name="Applications →", exact=True))
            expect(page.get_by_role("link", name="Applications →", exact=True)).to_have_attribute("href", "/applications?q=")
            if phone:  # one line per row on top, the text under it
                for i in range(3):
                    assert top(fixing.nth(i).locator("span.basis-full")) > top(fixing.nth(i).get_by_role("link")), "a needs-fixing text beside its name on the phone"
            same_line(heading(re.compile("^Your apps")), page.get_by_text("Latest used first", exact=True))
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
            expect(field).to_contain_text(re.compile(r"Used \d{1,2} [A-Z][a-z]{2,3} \d{4}"))  # "Dec" or "Sept"
            no_link = field.get_by_text("No launch link", exact=True)
            expect(no_link).to_be_visible()  # under the time, where the small print of the tile stands
            assert top(no_link) > top(field.get_by_text(re.compile("^Used "))), "No launch link beside the time"
            if not phone:  # the hover card names the organizations that give the access
                tiles().filter(has_text="Warden").hover()
                expect(page.get_by_text("Access through Nusantara Energi", exact=True)).to_be_visible()
                page.mouse.move(0, 0)
                expect(page.get_by_text("Access through Nusantara Energi", exact=True)).to_have_count(0)  # gone before the tiles are counted again
            expect(waiting().get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_be_visible()  # the list is in
            # Each rule its own assertion, before the counts, so that a removal check finds its rule and not a count.
            assert waiting().filter(has_text="Budi Santoso").count() == 0, "R-home P9: the person's own request waits for them although can_approve is false"
            assert waiting().filter(has_text="Eko Prasetyo").count() == 1, "R-home P9: the person's own request does not wait for them although can_approve is true"
            assert waiting().filter(has_text="Citra Halim").count() == 0, "R-home P11: a pending request this person may not approve waits for them"
            assert waiting().filter(has_text="Dewi Puspita").count() == 0, "R-home P12: a request past its deadline waits for them"
            assert page.get_by_role("button", name="Approve", exact=True).count() == 0, "R-home P4: a yes is offered before what would run is on screen"
            expect(needs_you()).to_contain_text("4")
            expect(waiting()).to_have_count(4)  # soonest first: 12 min, 18 min, 24 min, 45 min
            expect(waiting().nth(0)).to_contain_text("Assign ticket #4812 to Field Crew B")
            expect(waiting().nth(0)).to_contain_text("Claude Code")
            expect(waiting().nth(0).get_by_role("link", name='Review "Assign ticket #4812 to Field Crew B" in "Warden"', exact=True)).to_have_attribute("href", "/approvals?id=p1")
            expect(waiting().nth(1)).to_contain_text("Auditor for Sinta Wijaya")
            expect(waiting().nth(1)).to_contain_text("Requested by Devi Lestari")
            expect(waiting().nth(1).get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_have_attribute("href", "/system/staff")
            expect(waiting().nth(2).get_by_role("link", name='Review "Restart telemetry stream on box #104" in "Nexus"', exact=True)).to_have_attribute("href", "/approvals?id=p2")
            expect(waiting().nth(3)).to_contain_text("Support for Eko Prasetyo")
            expect(waiting().nth(3)).to_contain_text("Requested by Ratna Wibowo")
            expect(waiting().filter(has_text="Export monthly report")).to_have_count(0)  # decided: not waiting
            expect(page.get_by_role("link", name=re.compile(r"^\d+ more access requests?$"))).to_have_count(0)  # nothing beyond the five
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_attribute("href", "/approvals")
            same_line(needs_you(), page.get_by_role("link", name="All approvals →", exact=True))
            expect(heading("Recent activity across Auth")).to_be_visible()
            same_line(heading("Recent activity across Auth"), page.get_by_role("link", name="Open audit log →", exact=True))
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
            # Every request is counted (seven), five are shown, and the access request beyond them has its own way there.
            state["proposals"] = proposals(extra=3)
            page.reload()
            expect(waiting()).to_have_count(5)
            expect(waiting().get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_be_visible()  # both reads are in: the count is known
            assert needs_you().inner_text().split()[-1] == "7", "R-home P10: the count is taken after the cut"
            expect(waiting().filter(has_text="Eko Prasetyo")).to_have_count(0)
            more = page.get_by_role("link", name="1 more access request", exact=True)
            expect(more).to_have_attribute("href", "/system/staff")
            assert top(more) > top(waiting().nth(4)), "the link to the hidden access requests is not below the list"
            # 2. One part fails cold: the others stay, nothing is counted while it is unknown, and Retry brings it back.
            state.update(proposals=proposals(), elevations=elevations(), proposals_status=500)
            page.reload()
            alert = page.get_by_role("alert").filter(has_text="Could not load approvals")
            expect(alert).to_be_visible()
            expect(alert.get_by_role("button", name="Retry", exact=True)).to_be_visible()
            expect(titles()).to_have_text(ORDER[:6])
            expect(activity).to_have_count(6)
            expect(waiting()).to_have_count(2)  # the access requests still show
            expect(needs_you()).to_have_text("Needs you")  # how many wait is not known: no count
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            state["proposals_status"] = 200
            alert.get_by_role("button", name="Retry", exact=True).click()
            expect(alert).to_have_count(0)
            expect(waiting()).to_have_count(4)
            expect(needs_you()).to_contain_text("4")
            # Agents switched off for the owner: the section stays for the access requests, and "All approvals" leads
            # nowhere now, so it is not offered.
            state["proposals_status"] = 404
            page.reload()
            expect(waiting()).to_have_count(2)
            expect(needs_you()).to_contain_text("2")
            expect(page.get_by_role("link", name="Review access request for Sinta Wijaya", exact=True)).to_have_attribute("href", "/system/staff")
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            # 3. A member with agents switched off (the query answers null): apps and the passkey line only, and nothing
            #    else is even asked for. The asks come first, each its own assertion: a removal check finds its rule by name.
            state.update(me=MEMBER, proposals_status=404)
            fresh_asks()
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            expect(titles()).to_have_text(ORDER[:6])
            page.wait_for_load_state("networkidle")
            assert not any("audit" in a or a.startswith("/null") for a in asked), "R-home P6: a member asked for the audit log"
            assert not any(a.startswith("/v1/engine/apps") for a in asked), "R-home P7: a member asked for the applications"
            assert not any(a.startswith("/v1/engine/elevation-requests") for a in asked), "R-home P8: a member asked for the access requests"
            assert any(a == "/v1/me/apps/overview" for a in asked), asked
            nav = open_sidebar()  # Home is in the sidebar with agents off too, alone in its group
            expect(nav.get_by_role("list", name="Personal").get_by_role("link")).to_have_text(["Home"])
            expect(nav.get_by_role("link", name="Home", exact=True)).to_have_attribute("aria-current", "page")
            close_sidebar()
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
            # 4b. An owner whose decide right is gone, with agents on: the access requests are neither read nor shown. Gone
            #     with agents off: no section at all. (After the member, whose own rule of not asking comes first.)
            state.update(me={**OWNER, "elevationDecide": False}, proposals=proposals(), elevations=elevations(), proposals_status=200)
            fresh_asks()
            page.goto(origin + "/")
            expect(waiting().get_by_role("link", name='Review "Restart telemetry stream on box #104" in "Nexus"', exact=True)).to_be_visible()  # the list is in
            assert not any(a.startswith("/v1/engine/elevation-requests") for a in asked), "R-home P13: access requests were read without elevationDecide"
            assert waiting().filter(has_text="Eko Prasetyo").count() == 0, "R-home P13: an access request is shown without elevationDecide"
            expect(waiting()).to_have_count(2)  # the two agent asks
            state["proposals_status"] = 404
            page.reload()
            expect(needs_you()).to_have_count(0)
            state["proposals_status"] = 200
            # 5. An organization admin: the organization's log, nothing of applications or access requests, nothing waiting.
            state.update(me=ADMIN, proposals=[], elevations={"can_request": False, "items": []})
            fresh_asks()
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
            page.wait_for_load_state("networkidle")
            assert any(a.startswith("/v1/orgs/nusantara/audit?limit=6") for a in asked), asked
            assert not any(a.startswith("/v1/audit") or a.startswith("/null") for a in asked), "R-home P6: the whole installation's log was asked for without auditRead"
            assert not any(a.startswith("/v1/engine/apps") for a in asked), "R-home P7: the applications were asked for without the right to read them"
            assert not any(a.startswith("/v1/engine/elevation-requests") for a in asked), "R-home P8: the access requests were asked for without platformRead"
            expect(heading(re.compile("^Needs fixing"))).to_have_count(0)
            expect(heading("Recent activity in Nusantara Energi")).to_be_visible()
            expect(activity.nth(0)).to_contain_text("Ratna Wibowo changed the role of Budi Santoso to dispatcher")
            expect(page.get_by_role("link", name="Open audit log →", exact=True)).to_have_attribute("href", "/orgs/nusantara/audit")
            same_line(heading("Recent activity in Nusantara Energi"), page.get_by_role("link", name="Open audit log →", exact=True))  # the long name wraps, the link stays on its line
            expect(page.get_by_text("Nothing waiting for your decision.", exact=True)).to_be_visible()
            shot("admin")
            # The same admin of an inactive organization, then of the pinned one, without auditRead: the server refuses
            # the log (acl.ts tenantAdmin), so there is no heading, no request and no sidebar entry.
            for org, rule in (({**ORG, "role": "admin", "eligible": False, "permissions": []}, "R-home P15: the log of an inactive organization was asked for"),
                              ({**ORG, "role": "admin", "pinned": True, "permissions": []}, "R-home P14: the log of the pinned organization was asked for")):
                state.update(me={**ADMIN, "orgs": [org]})
                fresh_asks()
                page.goto(origin + "/")
                expect(heading("Home")).to_be_visible()
                expect(titles()).to_have_text(ORDER[:6])
                page.wait_for_load_state("networkidle")
                assert not any("audit" in a or a.startswith("/null") for a in asked), rule
                expect(heading(re.compile("^Recent activity"))).to_have_count(0)
                nav = open_sidebar()
                expect(nav.get_by_role("link", name="Audit log", exact=True)).to_have_count(0)
                close_sidebar()
            # A custom role holds the organization's log through its own right (role-permissions.ts may): "editor" with
            # audit:read sees the activity, and without it nothing is asked for.
            for rights, sees in ((["audit:read"], True), (None, False)):
                state.update(me={**ADMIN, "orgs": [{**ORG, "role": "editor", "permissions": [], **({"may": rights} if rights else {})}]})
                fresh_asks()
                page.goto(origin + "/")
                expect(heading("Home")).to_be_visible()
                page.wait_for_load_state("networkidle")
                if sees:
                    assert any(a.startswith("/v1/orgs/nusantara/audit?limit=6") for a in asked), asked
                    expect(heading("Recent activity in Nusantara Energi")).to_be_visible()
                else:
                    assert not any("audit" in a or a.startswith("/null") for a in asked), "R-home P17: the log of an organization was asked for by a role without audit:read"
                    expect(heading(re.compile("^Recent activity"))).to_have_count(0)
            state.update(me=ADMIN)
            # Another page: Home stays in the sidebar and is no longer the current one.
            page.goto(origin + "/approvals")
            nav = open_sidebar()
            expect(nav.get_by_role("link", name="Home", exact=True)).not_to_have_attribute("aria-current", "page")
            expect(nav.get_by_role("link", name=re.compile("^Approvals"))).to_have_attribute("aria-current", "page")
            close_sidebar()
            page.goto(origin + "/")
            expect(heading("Home")).to_be_visible()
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
            # 7. Last, on a page of its own with the clock: a read made again, a refresh that fails, time passing, a failed
            #    refresh of the apps. Under the installed clock a page's transitions wait as long as the page is old, so
            #    nothing that waits for one, and no drawer, comes on this page.
            page = context.new_page()  # the helpers above look at this one from here on
            page.clock.install()  # time flows; lets the steps below move it instead of waiting
            CLOCK["ahead"] = timedelta(0)  # a fresh page starts at the real time; the fixtures follow it
            page.set_default_timeout(5000)
            wire(page)
            state.update(me=OWNER, apps=apps(), elevations=elevations(), proposals=proposals(extra=3), proposals_status=200, apps_status=200)
            page.goto(origin + "/")
            expect(waiting()).to_have_count(5)
            expect(needs_you()).to_contain_text("7")
            if not phone:  # the sidebar's count: the five agent asks that are open
                nav = open_sidebar()
                expect(nav.get_by_role("link", name="Approvals 5", exact=True)).to_have_attribute("href", "/approvals")
            # 7a. The access requests are read again every fifteen seconds: a request the answer no longer lists, though
            #     it is open and long before its deadline, leaves the list and the count.
            state["elevations"] = {**elevations(), "items": elevations()["items"][1:]}  # without Sinta Wijaya's
            page.clock.fast_forward(60_000)
            CLOCK["ahead"] += timedelta(minutes=1)
            page.wait_for_load_state("networkidle")  # the reads the interval made are back
            assert needs_you().inner_text().split()[-1] == "6", "R-home P16: the access requests are not read again: the count still has the request the answer lost"
            expect(waiting().filter(has_text="Sinta Wijaya")).to_have_count(0)
            expect(waiting()).to_have_count(5)
            # 7b. A refresh that fails: the rows of that read go, with the count here and in the sidebar; the others stay;
            #     Retry brings them back.
            state["proposals_status"] = 500
            page.clock.fast_forward(60_000)
            CLOCK["ahead"] += timedelta(minutes=1)
            alert = page.get_by_role("alert").filter(has_text="Could not load approvals")
            expect(alert).to_be_visible()
            expect(waiting()).to_have_count(1)  # the access request: stale agent rows do not push it out
            expect(needs_you()).to_have_text("Needs you")  # how many wait is not known: no count
            if not phone:
                nav = open_sidebar()
                expect(nav.get_by_role("link", name="Approvals", exact=True)).to_be_visible()  # the link stays, without a count
            expect(page.get_by_role("link", name="All approvals →", exact=True)).to_have_count(0)
            expect(page.get_by_role("link", name=re.compile(r"^\d+ more access requests?$"))).to_have_count(0)
            state["proposals_status"], state["proposals"], state["elevations"] = 200, proposals(extra=3), elevations()
            alert.get_by_role("button", name="Retry", exact=True).click()
            expect(alert).to_have_count(0)
            # The access requests come with their next reading, fifteen seconds at most: the clock goes past it.
            page.clock.fast_forward(60_000)
            CLOCK["ahead"] += timedelta(minutes=1)
            expect(waiting()).to_have_count(5)
            expect(needs_you()).to_contain_text("7")
            if not phone:
                nav = open_sidebar()
                expect(nav.get_by_role("link", name="Approvals 5", exact=True)).to_be_visible()  # the count is back with the read
            # The two beyond the five: one agent ask and one access request, which has its way to the page that lists them.
            expect(page.get_by_role("link", name="1 more access request", exact=True)).to_have_attribute("href", "/system/staff")
            # 7c. Time passes: a row whose deadline passes leaves the list and the count, agent or access request alike.
            #     From a fresh page, so that only the jump below is at play.
            state.update(proposals=proposals(extra=3), elevations=elevations())
            page.goto(origin + "/")
            expect(waiting()).to_have_count(5)
            expect(needs_you()).to_contain_text("7")
            page.clock.fast_forward(19 * 60_000)
            CLOCK["ahead"] += timedelta(minutes=19)
            expect(waiting()).to_have_count(5)  # p2, x0, x1, x2, e6
            expect(waiting().filter(has_text="Assign ticket #4812")).to_have_count(0)
            expect(waiting().filter(has_text="Sinta Wijaya")).to_have_count(0)
            assert needs_you().inner_text().split()[-1] == "5", needs_you().inner_text()
            expect(page.get_by_role("link", name=re.compile(r"^\d+ more access requests?$"))).to_have_count(0)
            # 7d. The same for the apps: a refresh that fails drops the answer and the count, and Retry brings them back.
            state["apps_status"] = 500
            context.set_offline(True)  # reconnecting reads a stale answer again
            context.set_offline(False)
            apps_alert = page.get_by_role("alert").filter(has_text="Could not load your apps")
            expect(apps_alert).to_be_visible()
            expect(apps_alert.get_by_role("button", name="Retry", exact=True)).to_be_visible()
            expect(titles()).to_have_count(0)  # the read failed: the answer it had is not shown as current
            expect(heading(re.compile("^Your apps"))).to_have_text(re.compile(r"^Your apps\s*$"))  # not known: no count
            state["apps_status"] = 200
            apps_alert.get_by_role("button", name="Retry", exact=True).click()
            expect(apps_alert).to_have_count(0)
            expect(titles()).to_have_text(ORDER[:6])
            expect(heading(re.compile("^Your apps"))).to_contain_text("8")
            assert not unknown, unknown
            assert not errors, errors
            context.close()
            print(f"PASS home {width}px {theme}: tiles and Show all, needs you (all counted, can_approve and deadline, refresh failing, time passing, hidden requests), agents off, a right gone, needs fixing, activity by right (inactive and pinned left out), member asks for nothing else, no apps")
