"""System page against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Deep-links /system/system at desktop and phone widths, light and dark. Covers capability gating, public-only
key metadata, fail-closed unknown build state, and the step-up rotation dialog. Screenshots are synthetic-fixture renders.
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
CODE = "481207"
ES_KID = "2b7f1516-1b2a-4c9d-9e8f-001122334455"
RSA_KID = "6f9619ff-8b86-d011-b42d-00cf4fc964ff"
NEW_KID = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"


def key(alg, kid, eligible, age_seconds):
    return {"alg": alg, "kid": kid, "not_before": "2026-12-01T12:00:00Z" if eligible else "2026-12-03T12:00:00Z",
            "created_at": "2026-11-30T12:00:00Z", "age_seconds": age_seconds, "eligible": eligible}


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
            me = {"user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example", "platformAdmin": True}, "orgs": [],
                  "platformOwner": True, "systemRead": True, "systemManage": True, "mfaEnabled": True, "authenticator": True}
            system = {"image_sha": IMAGE, "migration_version": 1, "checked_at": "2026-12-02T12:00:00Z",
                      "keys": [key("ES256", ES_KID, True, 90000), key("RS256", RSA_KID, False, 3600)]}
            posts, reads = [], []
            fail_once = {"status": 403, "content_type": "application/problem+json", "body": json.dumps({"code": "step_up_failed", "detail": "step_up_failed"})}
            fail_next = []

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
                reads.append(r.request.method)
                return r.fulfill(json=system)

            def rotate(r):
                body = r.request.post_data_json
                posts.append(body)
                if fail_next:
                    return r.fulfill(**fail_next.pop(0))
                system["keys"].insert(0, {**key(body["alg"], NEW_KID, False, 2), "not_before": "2026-12-03T12:00:00Z"})
                system["image_sha"] = None  # the refresh also proves an absent source reads as Unknown, never healthy
                return r.fulfill(status=201, json={"kid": NEW_KID, "alg": body["alg"], "not_before": "2026-12-03T12:00:00Z"})

            page.route("**/v1/engine/system", engine_system)
            page.route("**/v1/engine/system/keys", rotate)

            def shot(name):
                page.wait_for_function("document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"

            # 1. Read state: algorithm, kid, not-before, age and eligibility are visible; build facts name their sources.
            page.goto(origin + "/system/system")
            expect(page.get_by_role("heading", name="System", exact=True)).to_be_visible()
            expect(page.get_by_text("IMAGE_SHA, GIT_SHA or SOURCE_SHA environment", exact=True)).to_be_visible()
            expect(page.get_by_text("noov_schema_version table", exact=True)).to_be_visible()
            expect(page.get_by_text(IMAGE, exact=True)).to_be_visible()
            expect(page.get_by_text("Private key material never leaves the server.", exact=False)).to_be_visible()
            for text in ("ES256", "RS256", ES_KID, RSA_KID, "Eligible now", "Published · not eligible yet"):
                expect(page.get_by_text(text, exact=True).first).to_be_visible()
            assert "private_jwk" not in page.locator("body").inner_text()
            rotate_button = page.get_by_role("button", name="Schedule key rotation", exact=True)
            expect(rotate_button).to_be_visible()
            if phone:
                assert rotate_button.bounding_box()["height"] >= 44, rotate_button.bounding_box()
            shot("system-page")

            # 2. Step-up rotation: no password, a wrong code is a plain retryable error, then RS256 schedules and refreshes.
            rotate_button.click()
            dialog = page.get_by_role("dialog", name="Schedule key rotation")
            expect(dialog.get_by_text("eligible for signing 24 hours later", exact=False)).to_be_visible()
            expect(dialog.get_by_label("Your password")).to_have_count(0)
            expect(dialog.get_by_role("button", name="ES256", exact=True)).to_have_attribute("aria-pressed", "true")
            expect(dialog.get_by_role("button", name="Authenticator app", exact=True)).to_have_attribute("aria-pressed", "true")
            expect(dialog.get_by_text("Enter the 6-digit code from your authenticator app.")).to_be_visible()
            shot("system-rotate-dialog")
            if phone:
                for label in ("Cancel", "Verify and schedule", "Authenticator app"):
                    assert dialog.get_by_role("button", name=label, exact=True).bounding_box()["height"] >= 44, label
            fail_next.append(fail_once)
            code = dialog.get_by_label("Authenticator code", exact=True)
            code.press_sequentially("000000")
            expect(dialog.get_by_role("alert").filter(has_text="That code isn’t right. Check it and try again.")).to_be_visible()
            assert posts[-1] == {"alg": "ES256", "method": "totp", "code": "000000"}, posts
            dialog.get_by_role("button", name="RS256", exact=True).click()
            expect(dialog.get_by_role("button", name="RS256", exact=True)).to_have_attribute("aria-pressed", "true")
            dialog.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
            expect(dialog).to_have_count(0)
            assert posts[-1] == {"alg": "RS256", "method": "totp", "code": CODE}, posts
            expect(page.get_by_text(NEW_KID, exact=True)).to_be_visible()
            expect(page.get_by_text("Unknown", exact=True).first).to_be_visible()
            shot("system-rotated-unknown")

            # 3. Read-only keeps the inventory but no write action; no read capability says so instead of exposing data.
            me["systemManage"] = False
            page.reload()
            expect(page.get_by_role("heading", name="System", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Schedule key rotation", exact=True)).to_have_count(0)
            expect(page.get_by_text(RSA_KID, exact=True)).to_be_visible()
            me["systemRead"] = False
            page.reload()
            expect(page.get_by_role("alert").filter(has_text="You don’t have permission to view system state.")).to_be_visible()
            expect(page.get_by_text(RSA_KID, exact=True)).to_have_count(0)

            assert not errors, errors
            context.close()
