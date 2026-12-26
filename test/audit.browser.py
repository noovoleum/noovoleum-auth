"""Audit log filters (time, type, class, actor, subject, action prefix, search), keyset load-more, detail expansion,
empty/error states and stepped-up CSV export.

Synthetic HTTP fixtures against the built SPA; no live accounts or secrets. Screenshots at 1440/390, light/dark.
"""
import json
import os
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
    Path(screenshots).mkdir(parents=True, exist_ok=True)

ISSUER = "https://auth.noovoleum.example/api/auth"
ORG = {"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}
ME = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True},
      "orgs": [ORG], "platformOwner": True, "auditRead": True, "auditExport": True, "auditPiiRead": False,
      "appRead": True, "orgRead": True, "userRead": True, "sessionRead": True, "mfaEnabled": True, "authenticator": True}
# Synthetic rows in the server's shape: `type` and `subject` are the semantic outbox type and subject of the same write.
ROWS = [
    {"at": "2026-11-24T09:12:00Z", "actor": "user:devi", "what": "member.role", "type": "org.member.role_changed", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "email": "b***@nusantara.example", "role": "dispatcher", "note": "changed from 198.51.100.x"}},
    {"at": "2026-11-24T08:40:00Z", "actor": "user:ratna", "what": "invitation.create", "type": "org.invitation.created", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "email": "s***@nusantara.example", "role": "member"}},
    {"at": "2026-11-23T16:05:00Z", "actor": "user:devi", "what": "app.registered", "type": "app.registered", "class": "audit", "subject": "app:nexus", "detail": {"orgId": "nusantara", "app": "nexus", "client": "nexus-web"}},
    {"at": "2026-11-23T09:30:00Z", "actor": "system:detections", "what": "security.alert", "type": "security.alert", "class": "audit", "subject": "detection:sink_lag:stdout", "detail": {"detection": "sink_lag", "detectionKey": "stdout", "sink": "stdout", "epoch": "1", "lagSeconds": 937, "firstSeq": 41812, "lastSeq": 42510}},
    {"at": "2026-11-22T10:15:00Z", "actor": "user:ratna", "what": "platform.elevation.self_approved", "type": "platform.elevation.self_approved", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "userId": "budi", "roles": ["platform_admin"], "previousRoles": []}},
]
BOUNDARY_ROW = {"at": "2026-11-24T16:59:59.9995Z", "actor": "user:devi", "what": "member.boundary", "type": "member.boundary", "class": "audit", "subject": "org:nusantara", "detail": {"orgId": "nusantara", "note": "last-microsecond fixture"}}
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
            state = {"fail": False, "empty": False}
            requests, exports, mailed = [], [], []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            fixture("**/v1/me", ME)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": True, "ssoProvider": "authentik", "emailCode": True,
                                   "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/me/orgs", {"items": []})
            page.route("**/v1/step-up/email-code", lambda r: (mailed.append(r.request.method), r.fulfill(json={"ok": True})))

            def audit(r):
                requests.append(r.request.url)
                if state["fail"]:
                    return r.fulfill(status=503, content_type="application/problem+json", body=json.dumps({"code": "unavailable"}))
                query = {k: v[0] for k, v in parse_qs(urlsplit(r.request.url).query).items()}
                if state["empty"]:
                    return r.fulfill(json={"items": [], "next": None})
                rows = ROWS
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

            page.route("**/api/auth/organization/get-full-organization?*", lambda r: r.fulfill(json={**ORG, "members": []}))
            page.route("**/api/auth/organization/list-roles?*", lambda r: r.fulfill(json=[]))
            page.route("**/v1/orgs/*/audit**", audit)
            page.route("**/v1/audit**", lambda r: export_csv(r) if urlsplit(r.request.url).path.endswith("/audit/export") else audit(r))

            def event_row(what):
                return page.locator(f'[data-audit-row="{what}"]:visible').first

            def apply(sends=True):
                """Apply, then wait for the request it causes: under load it can come a moment after the click.
                `sends=False`: these are the filters the page already has, so it fetches nothing and the last request stays."""
                before, until = len(requests), time.monotonic() + 5
                page.get_by_role("button", name="Apply", exact=True).click()
                if not sends:
                    return
                while len(requests) == before:
                    assert time.monotonic() < until, "Apply sent no request"
                    page.wait_for_timeout(20)

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/audit-{name}-{width}-{theme}.png", animations="disabled")

            page.goto(origin + "/audit")
            expect(page.get_by_role("heading", name="Audit log", exact=True)).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            expect(event_row("invitation.create")).to_be_visible()
            expect(page.get_by_role("button", name="Export CSV", exact=True)).to_be_visible()
            assert "limit=50" in requests[-1]

            # A failed keyset page keeps already-loaded rows visible and offers inline retry.
            state["fail"] = True
            page.get_by_role("button", name="Load more", exact=True).click()
            expect(page.get_by_role("alert").filter(has_text="Couldn’t load more audit activity")).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            state["fail"] = False
            page.get_by_role("alert").filter(has_text="Couldn’t load more audit activity").get_by_role("button", name="Retry", exact=True).click()

            # Keyset load-more appends the cursor page instead of replacing the table.
            expect(event_row("app.registered")).to_be_visible()
            # A self-approved elevation keeps the (Self Approved) label on the Audit page too.
            expect(event_row("platform.elevation.self_approved").get_by_text("Access request approved (Self Approved)", exact=True)).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            assert "before=cursor-2" in requests[-1], requests[-1]
            shot("main")

            # Expandable detail JSON on the row named by its visible action; the app selector stays closed.
            row = page.locator('[data-audit-row="member.role"]:visible').first
            detail_button = row.locator("[data-detail-toggle]")
            detail_button.click()
            expect(detail_button).to_have_attribute("aria-expanded", "true")
            expect(row.locator("pre")).to_be_visible()
            expect(row.locator("pre")).to_contain_text('"role": "dispatcher"')
            expect(row.locator("pre")).to_contain_text("b***@nusantara.example")
            # The row names its event by the semantic type the Type filter matches, not by the internal evidence name.
            expect(row.get_by_text("org.member.role_changed", exact=True)).to_be_visible()
            expect(page.get_by_label("Switch app", exact=False)).to_have_attribute("aria-expanded", "false")
            shot("detail")

            # Filters are applied as query parameters and can be cleared.
            page.get_by_label("Action prefix", exact=True).fill("member.")
            page.get_by_label("Actor", exact=True).fill("user:devi")
            apply()
            expect(event_row("invitation.create")).to_have_count(0)
            expect(event_row("member.role")).to_be_visible()
            latest = urlsplit(requests[-1]).query
            assert "action=member." in latest and "actor=" in latest and "before=" not in latest, latest
            # Exact filters go out as typed and cut like the server: an app-subject row is not an org subject.
            page.get_by_label("Action prefix", exact=True).fill("")
            page.get_by_label("Actor", exact=True).fill("")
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
            expect(event_row("member.role").get_by_text("org.member.role_changed", exact=True)).to_be_visible()
            expect(event_row("member.role").get_by_text("org:nusantara", exact=True).first).to_be_visible()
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
            page.get_by_label("Actor", exact=True).fill("user:devi")
            apply(sends=False)  # the filters of two Applies ago, which the page still has
            expect(event_row("invitation.create")).to_have_count(0)
            expect(event_row("member.role")).to_be_visible()
            page.get_by_label("From", exact=True).fill("2026-11-23")
            page.get_by_label("To", exact=True).fill("2026-11-24")
            apply()
            converted = {k: v[0] for k, v in parse_qs(urlsplit(requests[-1]).query).items()}
            assert "T" in converted["from"] and converted["from"].endswith("Z"), converted
            assert "T" in converted["to"] and converted["to"].endswith(".999999Z"), converted
            expect(event_row("member.boundary")).to_be_visible()
            page.get_by_label("Search", exact=True).fill("nothing-matches-this")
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
            assert frozen.get("action") == "member." and frozen.get("type") == "org.member.role_changed" and frozen.get("subject") == "org:nusantara", frozen
            assert "before=" not in frozen and "class=" not in exports[-1]["url"], exports[-1]["url"]
            shot("export-complete")

            # The same component drives organization audit.
            page.goto(origin + "/orgs/nusantara/audit")
            expect(page.get_by_role("heading", name="Audit log", exact=True)).to_be_visible()
            expect(event_row("member.role")).to_be_visible()
            assert any("/v1/orgs/nusantara/audit" in url for url in requests), requests
            shot("org-main")

            assert not errors, errors
            context.close()
            print(f"PASS audit {width}px {theme}: filters (prefix, actor, type, class, subject, dates, search), cursor paging, detail, states, stepped-up export")
