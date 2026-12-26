"""System page against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Deep-links /system/system at desktop and phone widths, light and dark. Covers capability gating, public-only
key metadata, fail-closed unknown state (missing fields, failed and held reads), the manage-only CLI rotation note,
rotation-request states, and the 1024 px layout with the sidebar expanded. Screenshots are synthetic-fixture renders.
"""
import json
import os
import re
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
IMAGE = "sha256:" + "f3e5" * 16
ES_KID = "2b7f1516-1b2a-4c9d-9e8f-001122334455"
RSA_KID = "6f9619ff-8b86-d011-b42d-00cf4fc964ff"


REPO = "https://github.com/noovoleum/noovoleum-auth/pull/"
BUILT = os.environ.get("VITE_CREATED")  # the build's, when the suite runs beside it
CHANGELOG = [{"at": at, "kind": kind, "title": title, "pr": pr, "url": pr and f"{REPO}{pr}"} for at, kind, title, pr in [
    (BUILT or "2026-12-23T23:16:04+07:00", "changed", "Platform settings as its own area, and a sidebar that stays still", 134),
    ("2026-12-23T23:16:01+07:00", "internal", "a merge in the same minute, so with the same version", 133),
    ("2026-12-23T16:00:24+07:00", "new", "app roles for staff in the Noovoleum organization, several roles per person", 130),
    ("2026-12-23T09:22:34+07:00", "fixed", "service name is the product name", 131),
    ("2026-12-22T12:35:35+07:00", "internal", "balance the server tests and skip them on UI-only PRs", 127),
    ("2026-11-02T17:15:00+07:00", "changed", "a commit without a pull request", None)]]


def key(alg, kid, eligible, age_seconds):
    return {"alg": alg, "kid": kid, "not_before": "2026-12-01T12:00:00Z" if eligible else "2026-12-03T12:00:00Z",
            "created_at": "2026-11-30T12:00:00Z", "age_seconds": age_seconds, "eligible": eligible}


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (1024, "light"), (1024, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            me = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": True}, "orgs": [],
                  "platformOwner": True, "systemRead": True, "systemManage": True, "settingsRead": True, "platformRead": True, "mfaEnabled": True, "authenticator": True}
            system = {"image_sha": IMAGE, "migration_version": 1, "checked_at": "2026-12-02T12:00:00Z",
                      "keys": [key("ES256", ES_KID, True, 90000), key("RS256", RSA_KID, False, 3600)],
                      "rotation_requests": [
                          {"id": "req-pending", "requester": "user-pending", "alg": "ES256", "created_at": "2026-12-02T11:00:00Z",
                           "state": "pending", "done_at": None, "failed_at": None, "error": None, "kid": None},
                          {"id": "req-done", "requester": "user-done", "alg": "RS256", "created_at": "2026-12-01T10:00:00Z",
                           "state": "done", "done_at": "2026-12-01T10:05:00Z", "failed_at": None, "error": None, "kid": RSA_KID},
                          {"id": "req-failed", "requester": "user-failed", "alg": "ES256", "created_at": "2026-11-30T09:00:00Z",
                           "state": "failed", "done_at": None, "failed_at": "2026-11-30T09:05:00Z", "error": "Error", "kid": None},
                      ],
                      "changelog": CHANGELOG}
            mode = {"next": "ok"}  # ok | fail | hold
            held = []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            page.route("**/v1/me", lambda r: r.fulfill(json=me))
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": False, "ssoProvider": "authentik", "emailCode": True,
                                    "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)

            def engine_system(r):
                if mode["next"] == "fail":
                    mode["next"] = "ok"
                    return r.fulfill(status=503, content_type="application/problem+json", body=json.dumps({"code": "unavailable", "detail": "unavailable"}))
                if mode["next"] == "hold":
                    return held.append(r)
                return r.fulfill(json=system)

            page.route("**/v1/engine/system", engine_system)
            page.route("**/v1/engine/system/**", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
            page.route("**/v1/engine/settings", lambda r: r.fulfill(json={"items": [], "readAt": None}))

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                # F11: every key row's content stays inside the card at every width.
                spill = page.evaluate("""() => { const card = document.querySelector('ul[aria-label="Signing keys"]')?.parentElement
                    if (!card) return []; const edge = card.getBoundingClientRect().right
                    return [...card.querySelectorAll('li *')].map(e => e.getBoundingClientRect().right - edge).filter(d => d > 0.5) }""")
                assert not spill, f"{name}: key row overflows its card by {max(spill)}px"
                if screenshots:
                    # Full height without full_page=True: that resets the mobile emulation and drops pointer: coarse.
                    page.set_viewport_size({"width": width, "height": max(900, page.evaluate("document.documentElement.scrollHeight"))})
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")
                    page.set_viewport_size({"width": width, "height": 900})
                    assert page.evaluate("matchMedia('(pointer: coarse)').matches") == phone, f"{name}: pointer emulation changed"

            page.clock.install()  # time flows; lets case 4b make the read stale and refetch it on reconnect
            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

            # 1. Read state: algorithm, kid, not-before, age and eligibility are visible; build facts name their sources.
            page.goto(origin + "/system/system")
            expect(page).to_have_url(origin + "/system/settings?section=keys")
            expect(page.get_by_role("heading", name="General", exact=True)).to_be_visible()
            expect(page.get_by_text("IMAGE_SHA, GIT_SHA or SOURCE_SHA environment", exact=True)).to_be_visible()
            expect(page.get_by_text("noov_schema_version table", exact=True)).to_be_visible()
            # The version at the foot of the sidebar opens the changelog for people who may read it.
            if not phone:
                expect(page.locator("[data-slot=app-sidebar]").get_by_role("link", name=re.compile(r"^(v\d{4}\.\d{4}\.\d{4}|Development build)$"))).to_have_attribute("href", "/system/settings?section=changelog")
            expect(page.get_by_text(IMAGE, exact=True)).to_be_visible()
            expect(page.get_by_text("Private key material never leaves the server.", exact=False)).to_be_visible()
            key_inventory = page.get_by_role("list", name="Signing keys")
            for text in ("ES256", "RS256"):
                expect(key_inventory.get_by_text(text, exact=True).first).to_be_visible()
            expect(key_inventory.get_by_text(RSA_KID, exact=True)).to_be_visible()
            for text in (ES_KID, "Eligible now", "Published · not eligible yet", "25 hours", "1 hour"):
                expect(page.get_by_text(text, exact=True).first).to_be_visible()
            assert "private_jwk" not in page.locator("body").inner_text()
            # Manage capability: choose an algorithm and open the step-up dialog; requests never write a key directly.
            expect(page.get_by_label("Requested algorithm")).to_be_visible()
            expect(page.get_by_role("button", name="Request rotation", exact=True)).to_be_visible()
            expect(page.get_by_text("cli key rotate --requests", exact=True)).to_be_visible()
            for text in ("Rotation requests", "Pending", "Done", "Failed", "Waiting for operator", "user-pending", "user-done", "user-failed"):
                expect(page.get_by_text(text, exact=True).first).to_be_visible()
            page.get_by_role("button", name="Request rotation", exact=True).click()
            expect(page.get_by_role("heading", name="Request ES256 key rotation", exact=True)).to_be_visible()
            expect(page.get_by_text("Create an audited request. The operator CLI publishes the key when it processes the request. The key can sign 24 hours after publication.", exact=True)).to_be_visible()
            # The request goes out only from the dialog's own button, with no proof; the confirmation shows when the server asks (CONSOLE §3).
            expect(page.get_by_text("Confirm it’s you", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Request", exact=True)).to_be_visible()
            page.get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_role("heading", name="Request ES256 key rotation", exact=True)).to_have_count(0)
            if width == 1024:
                assert page.locator("[data-slot=app-sidebar]").bounding_box()["width"] == 224
            shot("system-page")

            # 1c. The section nav actually navigates: to Security policy and back, ending on keys.
            page.get_by_role("button", name="Security policy").click()
            expect(page).to_have_url(origin + "/system/settings?section=security")
            page.get_by_role("button", name="Signing keys & build").click()
            expect(page).to_have_url(origin + "/system/settings?section=keys")
            expect(page.get_by_role("heading", name="Signing keys & build", exact=True)).to_be_visible()

            # 1d. The changelog: every release with its version (UTC), kind, title and pull request; a build without one says so.
            if phone:
                page.get_by_role("button", name="Changelog", exact=True).click()
            else:
                page.locator("[data-slot=app-sidebar]").get_by_role("link", name=re.compile(r"^(v\d|Development build)")).click()
            expect(page).to_have_url(origin + "/system/settings?section=changelog")
            expect(page.get_by_role("heading", name="Changelog", exact=True)).to_be_visible()
            rows = page.get_by_role("list", name="Releases").get_by_role("listitem")
            expect(rows).to_have_count(len(CHANGELOG))
            for text in ("v2026.1223.0900", "New", "app roles for staff in the Noovoleum organization, several roles per person"):
                expect(rows.nth(2).get_by_text(text, exact=True)).to_be_visible()
            pull = rows.nth(2).get_by_role("link", name="Pull request 130", exact=True)
            expect(pull).to_have_attribute("href", REPO + "130")
            if phone:
                assert pull.bounding_box()["height"] >= 44, pull.bounding_box()
            expect(rows.nth(5).get_by_role("link")).to_have_count(0)
            expect(page.get_by_text("This version", exact=True)).to_have_count(1 if BUILT else 0)
            shot("system-changelog")
            system["changelog"] = []
            page.reload()
            expect(page.get_by_role("heading", name="No changelog in this build", exact=True)).to_be_visible()
            # Opened from a link, the last section's own tab is in view, on a phone too.
            expect(page.get_by_role("navigation", name="Settings sections").get_by_role("button", name="Changelog", exact=True)).to_be_in_viewport(ratio=1)
            page.goto(origin + "/system/settings?section=keys")

            # 2. Missing fields read Unknown, never "NaN days", a blank or an eligibility claim.
            system["image_sha"] = None
            del system["migration_version"]
            system["keys"] = [{k: v for k, v in key("ES256", ES_KID, True, 90000).items() if k not in ("age_seconds", "eligible", "not_before")}]
            page.reload()
            expect(page.get_by_text(ES_KID, exact=True)).to_be_visible()
            text = page.locator("main").inner_text()
            assert "NaN" not in text and "Eligible now" not in text and "not eligible yet" not in text, text
            assert "Invalid Date" not in text, text
            expect(page.get_by_text("Unknown", exact=True)).to_have_count(5)  # image SHA, migration version, not before, age, eligibility
            shot("system-unknown")

            # 3. Failed read: the error and Retry only (44 px on phone); Retry recovers.
            system.update({"image_sha": IMAGE, "migration_version": 1, "keys": [key("ES256", ES_KID, True, 90000), key("RS256", RSA_KID, False, 3600)]})
            mode["next"] = "fail"
            page.reload()
            alert = page.get_by_role("alert").filter(has_text="Could not load system state.")
            expect(alert).to_be_visible()
            expect(page.get_by_text(ES_KID, exact=True)).to_have_count(0)
            retry = alert.get_by_role("button", name="Retry", exact=True)
            if phone:
                assert retry.bounding_box()["height"] >= 44, retry.bounding_box()
            shot("system-error")
            retry.click()
            expect(key_inventory.get_by_text(RSA_KID, exact=True)).to_be_visible()
            expect(alert).to_have_count(0)

            # 4. Loading: a skeleton and zero key rows while the read is held.
            mode["next"] = "hold"
            page.reload()
            expect(page.get_by_label("Loading system state")).to_be_visible()
            expect(page.get_by_role("list", name="Signing keys")).to_have_count(0)
            expect(page.get_by_text(ES_KID, exact=True)).to_have_count(0)
            mode["next"] = "ok"
            for r in held:
                r.fulfill(json=system)
            expect(page.get_by_text(ES_KID, exact=True)).to_be_visible()

            # 4b. A background refresh of a settled read claims no eligibility until it settles; a failed one shows the error.
            expect(page.get_by_text("Eligible now", exact=True)).to_be_visible()
            for outcome in ("ok", "fail"):
                mode["next"] = "hold"
                page.clock.fast_forward("00:31")  # past the 30 s staleTime; reconnecting refetches stale reads
                context.set_offline(True)
                context.set_offline(False)
                expect(page.get_by_role("status").filter(has_text="Refreshing")).to_be_visible()
                expect(page.get_by_text(ES_KID, exact=True)).to_be_visible()
                expect(page.get_by_text("Eligible now", exact=True)).to_have_count(0)
                expect(page.get_by_text("Published · not eligible yet", exact=True)).to_have_count(0)
                if outcome == "ok":
                    shot("system-refreshing")
                mode["next"] = "ok"
                request = held.pop()
                if outcome == "ok":
                    request.fulfill(json=system)
                    expect(page.get_by_text("Eligible now", exact=True)).to_be_visible()
                    expect(page.get_by_role("status").filter(has_text="Refreshing")).to_have_count(0)
                else:
                    request.fulfill(status=503, content_type="application/problem+json", body=json.dumps({"code": "unavailable", "detail": "unavailable"}))
                    expect(page.get_by_role("alert").filter(has_text="Could not load system state.")).to_be_visible()
                    expect(page.get_by_text("Eligible now", exact=True)).to_have_count(0)
            # 4c. Empty signing keys: explains what is missing and offers Refresh; the only rotate-named control is the
            # request (step-up, audited), never a button that rotates a key itself.
            prev_keys = system["keys"]
            system["keys"] = []
            page.reload()
            expect(page.get_by_role("heading", name="No signing keys stored", exact=True)).to_be_visible()
            shot("keys-empty")
            rotate_named = page.get_by_role("button", name=re.compile("rotat", re.I))
            expect(rotate_named).to_have_count(1)
            expect(rotate_named).to_have_text("Request rotation")
            refresh_empty = page.get_by_role("button", name="Refresh", exact=True)
            expect(refresh_empty).to_be_visible()
            if phone:
                assert refresh_empty.bounding_box()["height"] >= 44
            system["keys"] = prev_keys
            refresh_empty.click()
            expect(key_inventory.get_by_text(RSA_KID, exact=True)).to_be_visible()

            # 5. Read without manage: the inventory and request state stay visible, without the CLI note and without the write
            # control; no read capability says so instead of exposing data.
            me["systemManage"] = False
            page.reload()
            expect(key_inventory.get_by_text(RSA_KID, exact=True)).to_be_visible()
            expect(page.get_by_text("Pending", exact=True).first).to_be_visible()
            expect(page.get_by_role("button", name="Request rotation", exact=True)).to_have_count(0)
            expect(page.get_by_text("cli key rotate --requests", exact=True)).to_be_visible()
            me["systemRead"] = False
            me["settingsRead"] = False
            me["platformRead"] = False
            page.reload()
            expect(page.get_by_role("alert").filter(has_text="You don’t have permission to view any system settings.")).to_be_visible()
            expect(page.get_by_text(RSA_KID, exact=True)).to_have_count(0)

            assert not errors, errors
            context.close()
