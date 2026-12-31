"""Audit log filters (time, type, class, actor, subject, action prefix, search), keyset load-more, list and detail,
empty/error states and stepped-up CSV export.

Synthetic HTTP fixtures against the built SPA; no live accounts or secrets. Screenshots at 1440/390, light/dark.
"""
import json
import os
from datetime import datetime, timedelta, timezone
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
    Path(screenshots).mkdir(parents=True, exist_ok=True)

ISSUER = "https://auth.noovoleum.example/api/auth"
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
ME = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True},
      "orgs": [ORG], "platformOwner": True, "auditRead": True, "auditExport": True, "auditPiiRead": False,
      "appRead": True, "orgRead": True, "userRead": True, "sessionRead": True, "mfaEnabled": True, "authenticator": True}
# Synthetic rows in the server's shape: `type` and `subject` are the semantic outbox type and subject of the same write.
ROWS: list[dict] = [
    {"at": "2026-11-24T09:12:00Z", "actor": "user:devi", "what": "member.role", "type": "org.member.role_changed", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "email": "b***@nusantara.example", "role": "dispatcher", "note": "changed from 198.51.100.x"}},
    {"at": "2026-11-24T08:40:00Z", "actor": "user:ratna", "what": "invitation.create", "type": "org.invitation.created", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "email": "s***@nusantara.example", "role": "member"}},
    {"at": "2026-11-23T16:05:00Z", "actor": "user:devi", "what": "app.registered", "type": "app.registered", "class": "audit", "subject": "app:nexus", "detail": {"orgId": "nusantara", "app": "nexus", "client": "nexus-web"}},
    {"at": "2026-11-23T09:30:00Z", "actor": "system:detections", "what": "security.alert", "type": "security.alert", "class": "audit", "subject": "detection:sink_lag:stdout", "detail": {"detection": "sink_lag", "detectionKey": "stdout", "sink": "stdout", "epoch": "1", "lagSeconds": 937, "firstSeq": 41812, "lastSeq": 42510}},
    {"at": "2026-11-22T10:15:00Z", "actor": "user:ratna", "what": "platform.elevation.self_approved", "type": "platform.elevation.self_approved", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "userId": "budi", "roles": ["platform_admin"], "previousRoles": []}},
    *[{"at": "2026-11-22T09:00:00Z", "actor": "user:devi", "what": action, "type": action, "class": "audit", "subject": "app:nexus", "detail": {"app": "nexus"}}
      for action in ("app.name_changed", "app.icon_changed", "app.enabled", "app.disabled")],
]
BOUNDARY_ROW = {"at": "2026-11-24T16:59:59.9995Z", "actor": "user:devi", "what": "member.boundary", "type": "member.boundary", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "note": "last-microsecond fixture"}}
ROWS.extend([{**ROWS[0], "what": name, "type": name, "at": "2026-11-21T10:00:00Z", "detail": {"userId": "devi"}}
             for name in ("mcp.refused", "mcp.connected")])
ORG_ROWS: list[dict] = [
    {**ROWS[0], "actorName": "Devi Example", "actorEmail": "devi@example.test", "personName": "Rina Example", "personEmail": "rina@example.test",
     "detail": {"orgId": "nusantara", "userId": "rina", "previousRole": "member", "role": "admin", "ip": "203.0.113.x"}},
    {**ROWS[1], "actorName": "Someone outside this organization", "personEmail": "guest@example.test", "detail": {"orgId": "nusantara", "role": "member"}},
    {**ROWS[0], "at": "2026-11-23T16:59:59Z", "actorName": "Devi Example", "actorEmail": "devi@example.test", "what": "role.create", "type": "org.role.created", "detail": {"role": "editor", "orgId": "nusantara", "permission": {"records": ["read"]}}},
    {**ROWS[0], "at": "2026-11-22T10:05:00Z", "actorName": "Devi Example", "what": "member.add", "type": "org.member.added", "detail": {"orgId": "nusantara", "userId": "a-very-long-member-identifier-for-testing-the-copy-button"}},
]
CODE = "481207"

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone, accept_downloads=True, timezone_id="Asia/Jakarta")
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            held = []
            state = {"fail": False, "empty": False}
            requests, exports, mailed = [], [], []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            me = ME.copy()
            fixture("**/v1/me", me)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": True, "ssoProvider": "authentik", "emailCode": True,
                                   "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/me/orgs", {"items": []})
            page.route("**/v1/step-up/email-code", lambda r: (mailed.append(r.request.method), r.fulfill(json={"ok": True})))

            def audit(r):
                requests.append(r.request.url)
                if state.get("hold"):
                    held.append(r)
                    return
                if state.get("denied"):
                    return r.fulfill(status=403, json={"code": "forbidden"})
                if state["fail"]:
                    return r.fulfill(status=503, content_type="application/problem+json", body=json.dumps({"code": "unavailable"}))
                query = {k: v[0] for k, v in parse_qs(urlsplit(r.request.url).query).items()}
                if state["empty"]:
                    return r.fulfill(json={"items": [], "next": None})
                rows = ORG_ROWS if "/orgs/" in r.request.url else ROWS
                if query.get("group") == "people":
                    rows = [row for row in rows if row["what"] in ("member.role", "invitation.create", "member.add")]
                if query.get("to", "").endswith(".999999Z"):
                    rows = [BOUNDARY_ROW] + rows
                if query.get("action"):
                    rows = [row for row in rows if row["what"].startswith(query["action"])]
                if query.get("type"):
                    rows = [row for row in rows if row["type"] == query["type"]]
                if query.get("class") and query["class"] != "audit":
                    rows = []  # the evidence log holds audit-class rows only
                if query.get("subject"):
                    rows = [row for row in rows if row["subject"] == query["subject"]]
                if query.get("actor"):
                    rows = [row for row in rows if row["actor"] == query["actor"]]
                if query.get("q"):
                    needle = query["q"]
                    rows = [row for row in rows if needle in row["what"] or needle in json.dumps(row["detail"])]
                if query.get("before") == "cursor-2":
                    return r.fulfill(json={"items": rows[2:], "next": None})
                return r.fulfill(json={"items": rows[:2], "next": "cursor-2" if len(rows) > 2 else None})

            def export_csv(r):
                exports.append({"url": r.request.url, "method": r.request.method, "body": r.request.post_data_json})
                if r.request.method == "GET":
                    return r.fulfill(status=405, headers={"Allow": "POST"}, body="")
                # As the server does (CONSOLE §3): without a proof, and with no confirmation in the last ten minutes, it asks.
                if "code" not in (r.request.post_data_json or {}):
                    return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "step_up_required"}))
                return r.fulfill(status=200, content_type="text/csv; charset=utf-8",
                                 headers={"content-disposition": 'attachment; filename="system-audit.csv"'},
                                 body='id,at,actor,what,detail\n"3","2026-11-24T09:12:00Z","r***@noovoleum.example","member.role","{}"\n')

            # 150 people: the 140th is Person 140, and Devi and Rina are there too.
            page.route("**/v1/engine/orgs/*/members", lambda r: r.fulfill(json={"eligible": True, "more": False, "items": [
                *[{"id": f"m-p{i}", "user_id": f"u{i}", "name": f"Person {i:03d}", "email": f"person.{i:03d}@example.test",
                   "role": "member", "created_at": "2026-10-01T03:00:00Z"} for i in range(1, 149)],
                {"id": "m-devi", "user_id": "devi", "name": "Devi Example", "email": "devi@example.test", "role": "member", "created_at": "2026-10-01T03:00:00Z"},
                {"id": "m-rina", "user_id": "rina", "name": "Rina Example", "email": "rina@example.test", "role": "member", "created_at": "2026-10-01T03:00:00Z"}]}))
            page.route("**/api/auth/organization/list-roles?*", lambda r: r.fulfill(json=[]))
            page.route("**/v1/orgs/*/audit**", audit)
            page.route("**/v1/audit**", lambda r: export_csv(r) if urlsplit(r.request.url).path.endswith("/audit/export") else audit(r))

            def event_row(what):
                return page.locator(f'[data-audit-row="{what}"]:visible').first

            def button(name):
                return page.get_by_role("button", name=name, exact=True)

            def choose(name, label):
                page.get_by_role("combobox", name=name, exact=True).click()
                page.get_by_role("option", name=label, exact=True).click()

            def apply():
                with page.expect_response("**/v1/audit**"):
                    button("Apply").click()

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/audit-{name}-{width}-{theme}.png", animations="disabled")

            page.goto(origin + "/audit")
            expect(page.get_by_role("heading", name="Audit log", exact=True)).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            expect(event_row("invitation.create")).to_be_visible()
            expect(button("Agents")).to_be_visible()
            expect(page.get_by_role("button", name="Export CSV", exact=True)).to_be_visible()
            assert "limit=50" in requests[-1]
            # A first load moves no focus: the page opens where the browser left it.
            assert page.evaluate("!document.activeElement || document.activeElement === document.body"), page.evaluate("document.activeElement?.outerHTML?.slice(0, 120)")
            # Nothing is marked chosen until a row is tapped: the detail beside the list does not mark the first row.
            expect(page.locator('[data-audit-row][aria-current="true"]')).to_have_count(0)
            if phone:
                # Apply stands with More filters, never alone on a line of its own.
                apply_box, more_box = button("Apply").bounding_box(), button("More filters").bounding_box()
                assert abs((apply_box["y"] + apply_box["height"] / 2) - (more_box["y"] + more_box["height"] / 2)) <= 2, f"Apply stands alone on its line: {apply_box} vs {more_box}"

            # A failed keyset page keeps already-loaded rows visible and offers inline retry.
            state["fail"] = True
            page.get_by_role("button", name="Load more", exact=True).click()
            failed = page.get_by_role("alert").filter(has_text="Couldn’t load more audit activity")
            expect(failed).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            # The button that was pressed is gone with its page: the focus lands on Retry, never on the document.
            expect(failed.get_by_role("button", name="Retry", exact=True)).to_be_focused()
            state["fail"] = False
            failed.get_by_role("button", name="Retry", exact=True).click()

            # Keyset load-more appends the cursor page instead of replacing the table.
            expect(event_row("app.registered")).to_be_visible()
            # A self-approved elevation keeps the (Self Approved) label on the Audit page too.
            expect(event_row("platform.elevation.self_approved")).to_contain_text("Self Approved")
            expect(event_row("mcp.refused")).to_contain_text("Blocked")
            expect(event_row("mcp.connected").locator('[data-slot="badge"]')).to_have_count(0)
            for action, label in [("app.name_changed", "changed an app’s name"), ("app.icon_changed", "changed an app’s icon"),
                                  ("app.enabled", "enabled an app"), ("app.disabled", "disabled an app")]:
                expect(event_row(action)).to_contain_text(label)
            expect(event_row("member.role")).to_be_visible()
            assert "before=cursor-2" in requests[-1], requests[-1]
            shot("main")

            # Apply with unchanged defaults remounts the toolbar but keeps the query. The old Load more must not
            # take focus back, whether its answer adds rows or offers Retry.
            for fails in (True, False):
                page.goto(origin + "/audit")
                expect(event_row("member.role")).to_be_visible()
                state["hold"] = True
                button("Load more").click()
                for _ in range(100):
                    if held:
                        break
                    page.wait_for_timeout(50)
                assert held, "the next page was never asked for"
                button("More filters").click()
                button("Apply").click()
                expect(button("More filters")).to_have_attribute("aria-expanded", "false")
                assert page.evaluate("document.activeElement === document.body")
                state["hold"] = False
                for waiting in held:
                    if fails:
                        waiting.fulfill(status=503, json={"code": "unavailable"})
                    else:
                        waiting.fulfill(json={"items": ROWS[2:], "next": "cursor-3"})
                held.clear()
                expect(button("Loading…")).to_have_count(0)
                expect(failed.get_by_role("button", name="Retry", exact=True) if fails else event_row("app.registered")).to_be_visible()
                assert page.evaluate("document.activeElement === document.body"), page.evaluate("document.activeElement?.outerHTML?.slice(0, 120)")
            # A control the person has focused is left alone too.
            if not page.get_by_label("Action prefix", exact=True).is_visible():
                button("More filters").click()
            state["hold"] = True
            page.get_by_role("button", name="Load more", exact=True).click()
            for _ in range(100):
                if held:
                    break
                page.wait_for_timeout(50)
            assert held, "the next page was never asked for"
            page.get_by_label("Action prefix", exact=True).focus()
            state["hold"] = False
            for waiting in held:
                waiting.fulfill(json={"items": [], "next": None})
            held.clear()
            expect(page.get_by_role("button", name="Loading…", exact=True)).to_have_count(0)  # the page has drawn
            expect(page.get_by_label("Action prefix", exact=True)).to_be_focused()
            page.goto(origin + "/audit")
            expect(event_row("member.role")).to_be_visible()

            panel = page.get_by_role("complementary", name="Event")
            row = event_row("member.role")
            row.click()
            if not phone:  # a phone swaps the list for the detail, so the row is out of sight until Back
                expect(row).to_have_attribute("aria-current", "true")
            expect(panel.get_by_text("org.member.role_changed", exact=True)).to_be_visible()
            expect(panel.locator("pre")).to_be_hidden()
            panel.locator("summary").click()
            expect(panel.locator("pre")).to_be_visible()
            assert json.loads(panel.locator("pre").inner_text()) == ROWS[0]
            expect(page.get_by_label("Switch app", exact=False)).to_have_attribute("aria-expanded", "false")
            shot("detail")
            if phone:
                button("Back to list").click()
                expect(row).to_be_focused()

            button("More filters").click()
            # Filters are applied as query parameters and can be cleared.
            page.get_by_label("Action prefix", exact=True).fill("member.")
            page.get_by_label("Person", exact=True).fill("user:devi")
            apply()
            expect(event_row("invitation.create")).to_have_count(0)
            expect(event_row("member.role")).to_be_visible()
            # Apply reloads the list without moving the focus to a row.
            assert page.evaluate("!document.activeElement?.matches('[data-audit-row]')"), page.evaluate("document.activeElement?.outerHTML?.slice(0, 120)")
            latest = urlsplit(requests[-1]).query
            assert "action=member." in latest and "actor=" in latest and "before=" not in latest, latest
            # Exact filters go out as typed and cut like the server: an app-subject row is not an org subject.
            page.get_by_label("Action prefix", exact=True).fill("")
            page.get_by_label("Person", exact=True).fill("")
            page.get_by_label("Type", exact=True).fill("org.member.role_changed")
            page.get_by_label("Subject", exact=True).fill("org:nusantara")
            class_trigger = page.get_by_role("combobox", name="Class", exact=True)
            if phone:
                assert class_trigger.bounding_box()["height"] >= 44, class_trigger.bounding_box()
            class_trigger.click()
            expect(page.get_by_role("option", name="Audit", exact=True)).to_be_visible()
            # The two delivery classes exist but are not rows of this log: offered, and not selectable.
            expect(page.get_by_role("option", name="Contract (not in this log)", exact=True)).to_be_disabled()
            expect(page.get_by_role("option", name="Approval (not in this log)", exact=True)).to_be_disabled()
            shot("class-open")
            page.get_by_role("option", name="Audit", exact=True).click()
            apply()
            exact = {k: v[0] for k, v in parse_qs(urlsplit(requests[-1]).query).items()}
            assert exact.get("type") == "org.member.role_changed" and exact.get("class") == "audit" and exact.get("subject") == "org:nusantara", exact
            assert "action=" not in exact and "actor=" not in exact, exact
            expect(event_row("member.role")).to_be_visible()
            if phone:
                event_row("member.role").click()
            expect(panel.get_by_text("org.member.role_changed", exact=True)).to_be_visible()
            expect(panel.get_by_text("org:nusantara", exact=True)).to_be_visible()
            if phone:
                button("Back to list").click()
            expect(event_row("app.registered")).to_have_count(0)
            expect(event_row("invitation.create")).to_have_count(0)
            shot("filtered")
            # A detection alert is listed like any other audit-class row, by its own type and keyed subject.
            page.get_by_label("Type", exact=True).fill("security.alert")
            page.get_by_label("Subject", exact=True).fill("detection:sink_lag:stdout")
            apply()
            expect(event_row("security.alert")).to_be_visible()
            expect(event_row("member.role")).to_have_count(0)
            shot("alert")
            page.get_by_role("combobox", name="Class", exact=True).click()
            page.get_by_role("option", name="All classes", exact=True).click()
            page.get_by_label("Type", exact=True).fill("")
            page.get_by_label("Subject", exact=True).fill("")
            page.get_by_label("Action prefix", exact=True).fill("member.")
            page.get_by_label("Person", exact=True).fill("user:devi")
            apply()
            expect(event_row("invitation.create")).to_have_count(0)
            expect(event_row("member.role")).to_be_visible()
            choose("Period", "Own dates")
            page.get_by_label("From", exact=True).fill("2026-11-23")
            page.get_by_label("To", exact=True).fill("2026-11-24")
            apply()
            converted = {k: v[0] for k, v in parse_qs(urlsplit(requests[-1]).query).items()}
            assert "T" in converted["from"] and converted["from"].endswith("Z"), converted
            assert "T" in converted["to"] and converted["to"].endswith(".999999Z"), converted
            expect(event_row("member.boundary")).to_be_visible()
            page.get_by_label("Search event names", exact=True).fill("nothing-matches-this")
            apply()
            expect(page.get_by_role("heading", name="No matching audit events", exact=True)).to_be_visible()
            clear_filters = page.get_by_role("button", name="Clear filters", exact=True)
            expect(clear_filters).to_be_visible()
            if phone:
                assert clear_filters.bounding_box()["height"] >= 44
            shot("empty")
            clear_filters.click()
            expect(event_row("member.role")).to_be_visible()

            state["empty"] = True
            page.reload()
            expect(page.get_by_role("heading", name="No audit events yet", exact=True)).to_be_visible()
            refresh_empty = page.get_by_role("button", name="Refresh", exact=True)
            expect(refresh_empty).to_be_visible()
            if phone:
                assert refresh_empty.bounding_box()["height"] >= 44
            state["empty"] = False
            refresh_empty.click()
            expect(event_row("member.role")).to_be_visible()

            # Error state is explicit and retryable.
            state["fail"] = True
            button("More filters").click()
            page.get_by_label("Action prefix", exact=True).fill("member.")
            apply()
            expect(page.get_by_role("alert").filter(has_text="Couldn’t load audit activity")).to_be_visible()
            state["fail"] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(event_row("member.role")).to_be_visible()

            # Export is a POST carrying the frozen filters (the exact ones too): it goes out first with no proof, the server
            # asks, and the confirmed POST downloads the CSV (CONSOLE §3).
            page.get_by_label("Action prefix", exact=True).fill("member.")
            page.get_by_label("Type", exact=True).fill("org.member.role_changed")
            page.get_by_label("Subject", exact=True).fill("org:nusantara")
            apply()
            expect(event_row("member.role")).to_be_visible()
            button("People").click()
            expect(button("People")).to_have_attribute("aria-pressed", "true")
            expect(event_row("member.role")).to_be_visible()
            page.get_by_role("button", name="Export CSV", exact=True).click()
            expect(page.get_by_role("heading", name="Confirm export", exact=True)).to_be_visible()
            expect(page.get_by_text("The CSV keeps the filters on this page.", exact=False)).to_be_visible()
            expect(page.get_by_label("Authenticator code", exact=True)).to_have_count(0)  # not before the server asks
            page.get_by_role("dialog").get_by_role("button", name="Export", exact=True).click()
            with page.expect_download() as download_info:
                page.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
            download = download_info.value
            assert download.suggested_filename == "system-audit.csv"
            with open(download.path(), "rb") as f:
                assert f.readline().decode().strip() == "id,at,actor,what,detail"
            expect(page.get_by_role("heading", name="Confirm export", exact=True)).to_have_count(0)
            assert exports, "export was not requested"
            assert [e["body"] for e in exports[-2:]] == [{}, {"method": "totp", "code": CODE}] and exports[-1]["method"] == "POST" and mailed == [], (exports, mailed)
            frozen = {k: v[0] for k, v in parse_qs(urlsplit(exports[-1]["url"]).query).items()}
            assert frozen.get("group") == "people", frozen
            assert frozen.get("action") == "member." and frozen.get("type") == "org.member.role_changed" and frozen.get("subject") == "org:nusantara", frozen
            assert "before=" not in frozen and "class=" not in exports[-1]["url"], exports[-1]["url"]
            shot("export-complete")

            me.update(auditPiiRead=True)
            page.goto(origin + "/audit")
            person = page.get_by_placeholder("User ID or email")
            person.fill("devi@example.test")
            page.get_by_label("Search event names and details", exact=True).fill("Rina")
            apply()
            sent = parse_qs(urlsplit(requests[-1]).query)
            assert sent["actor"] == ["devi@example.test"] and sent["q"] == ["Rina"], sent
            # Neither reaches the page address, which ends up in history and copied links; the fields keep them.
            page.wait_for_url(lambda url: "period=" in url)
            assert "example.test" not in page.url and "Rina" not in page.url, page.url
            expect(person).to_have_value("devi@example.test")
            with page.expect_response("**/v1/audit**"):
                button("Clear filters").click()
            expect(event_row("member.role")).to_be_visible()
            expect(person).to_have_value("")
            assert "actor=" not in requests[-1] and "q=" not in requests[-1], requests[-1]
            # Without the full view an address is stopped in the field: the server would only refuse it.
            me.update(auditPiiRead=False)
            page.goto(origin + "/audit")
            expect(event_row("member.role")).to_be_visible()
            person = page.get_by_label("Person", exact=True)
            count = len(requests)
            person.fill("devi@example.test")
            button("Apply").click()
            assert person.evaluate("e => e.validity.patternMismatch") and len(requests) == count and "example.test" not in page.url, page.url
            me.update(auditPiiRead=False, auditExport=False, auditRead=False, platformOwner=False)
            org_url = origin + "/orgs/nusantara/audit"
            me["orgs"] = [{**ORG, "role": "observer", "may": []}]
            page.goto(org_url)
            expect(page.get_by_role("heading", name="No permission")).to_be_visible()
            me["orgs"][0]["may"] = ["audit:read"]
            state["hold"] = True
            page.goto(org_url)
            denied = page.get_by_role("heading", name="No permission")
            expect(denied.or_(page.get_by_role("status", name="Loading audit activity"))).to_be_visible()
            assert not denied.is_visible(), "audit:read should open the organization log"
            expect(page.get_by_role("status", name="Loading audit activity")).to_be_visible()
            state["hold"] = False
            assert held, "no pending audit request"
            held.pop().fulfill(json={"items": ORG_ROWS[:2], "next": "cursor-2"})
            expect(button("Agents")).to_have_count(0)
            expect(button("Export CSV")).to_have_count(0)
            expect(event_row("member.role")).to_contain_text("Devi Example changed the role of Rina Example to admin")
            expect(event_row("member.role")).to_contain_text("Gives access")
            expect(event_row("invitation.create")).to_contain_text("Someone outside this organization invited guest@example.test")
            button("Load more").click()
            expect(event_row("member.add")).to_be_visible()
            # The last page takes the Load more button with it: the focus moves to the first row that came in, not to the document.
            expect(event_row("role.create")).to_be_focused()
            assert page.evaluate("document.activeElement && document.activeElement !== document.body"), "Load more left the focus on the document"
            events = page.get_by_role("region", name="Audit events")
            assert events.get_by_role("heading").all_text_contents() == ["24 November 2026", "23 November 2026", "22 November 2026"]
            assert "/v1/orgs/nusantara/audit" in requests[-1] and "before=cursor-2" in requests[-1]
            shot("org-main")
            # Tab into the first event, then activate another using the keyboard only.
            button("Apply").focus()
            page.keyboard.press("Tab")
            expect(event_row("member.role")).to_be_focused()
            if not phone:
                card = page.locator("[data-slot=hover-card-content]")
                expect(card.get_by_text("devi@example.test", exact=True)).to_be_visible()
                expect(card.locator("time")).to_contain_text("16:12:00")
                page.keyboard.press("Escape")
                expect(card).to_have_count(0)
            page.keyboard.press("Tab")
            page.keyboard.press("Enter")
            expect(panel.get_by_role("heading")).to_contain_text("Invited guest@example.test")
            if phone:
                expect(events).to_be_hidden()
                expect(button("Back to list")).to_be_focused()
                page.keyboard.press("Enter")
                expect(event_row("invitation.create")).to_be_focused()
            page.evaluate("window.copied = null; navigator.clipboard.writeText = async value => { window.copied = value }")
            event_row("member.add").click()
            long_id = ORG_ROWS[-1]["detail"]["userId"]
            expect(panel.get_by_role("heading")).to_contain_text(long_id)
            if not phone:
                panel.locator("code").filter(has_text=long_id).hover()
                expect(card.locator("code")).to_have_text(long_id)
                page.mouse.move(0, 0)
                page.keyboard.press("Escape")
                expect(card).to_have_count(0)
            panel.get_by_role("button", name="Copy User ID", exact=True).click()
            assert page.evaluate("window.copied") == long_id
            # On a phone the "copied" message lies over the list of people that is opened below.
            expect(page.locator("[data-slot=toast]").first).to_be_visible()
            page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
            expect(page.locator("[data-slot=toast]")).to_have_count(0)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if phone:
                button("Back to list").click()
                expect(event_row("member.add")).to_be_focused()
            event_row("member.role").click()
            for label in ["rina@example.test", "devi@example.test", "203.0.113.x", "Previous role"]:
                expect(panel.get_by_text(label, exact=True)).to_be_visible()
            button("Only this person").click()
            expect(event_row("invitation.create")).to_have_count(0)
            expect(event_row("member.role")).to_be_visible()
            assert parse_qs(urlsplit(page.url).query)["actor"] == ["user:devi"]
            choose("Person", "Anyone")
            expect(event_row("invitation.create")).to_be_visible()
            with page.expect_response("**/v1/orgs/*/audit**"):
                choose("Person", "Devi Example")
            assert parse_qs(urlsplit(requests[-1]).query).get("actor") == ["user:devi"]
            expect(event_row("invitation.create")).to_have_count(0)
            # Person 140, the 140th of 150, is offered and sends that person's actor.
            with page.expect_response("**/v1/orgs/*/audit**"):
                choose("Person", "Person 140")
            assert parse_qs(urlsplit(requests[-1]).query).get("actor") == ["user:u140"], requests[-1]
            with page.expect_response("**/v1/orgs/*/audit**"):
                choose("Person", "Devi Example")
            for period in [7, 90, 30]:
                with page.expect_response("**/v1/orgs/*/audit**"):
                    choose("Period", f"Last {period} days")
                expect(event_row("member.role")).to_be_visible()
                start = datetime.now(timezone(timedelta(hours=7))).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=period-1)
                assert datetime.fromisoformat(parse_qs(urlsplit(requests[-1]).query)["from"][0].replace("Z", "+00:00")) == start
            page.get_by_label("Search event names", exact=True).fill("member.")
            button("People").click()
            expect(button("People")).to_have_attribute("aria-pressed", "true")
            page.reload()
            expect(event_row("member.role")).to_be_visible()
            for url in [page.url, requests[-1]]:
                params = parse_qs(urlsplit(url).query)
                assert params.get("actor") == ["user:devi"] and params.get("q") == ["member."] and params.get("group") == ["people"], params
            expect(page.get_by_label("Search event names", exact=True)).to_have_value("member.")
            expect(button("People")).to_have_attribute("aria-pressed", "true")
            state["denied"] = True
            page.reload()
            expect(page.get_by_role("heading", name="No permission")).to_be_visible()
            expect(events).to_have_count(0)
            shot("no-permission")

            assert not errors, errors
            context.close()
            print(f"PASS audit {width}px {theme}: filters (prefix, actor, type, class, subject, dates, search), cursor paging, detail, states, stepped-up export")
