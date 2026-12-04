"""Security settings F3D against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers the one settings table (configured / effective / when-it-applies / source), the read-only
explanations, the editable SSO email domains flow (draft, validation before step-up, mailed code,
refusals keeping the draft) and the disabled control for a reader without the manage permission.
Screenshots are synthetic-fixture renders.
"""
import json
import os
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
DOMAINS = ["noovoleum.example", "staff.example"]
WRITTEN = ["nusantara.example", "noovoleum.example"]


def settings_items(domains, source, inactive=False):
    return [
        {"key": "issuer", "label": "Issuer", "type": "text", "configured": ISSUER, "effective": ISSUER,
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "The issuer is part of every issued token and is read when the authorization server starts."},
        {"key": "signin.password", "label": "Password sign-in", "type": "boolean", "configured": True, "effective": True,
         "applies": "restart", "editable": False, "pending": False, "source": "code",
         "note": "Password sign-in is compiled into this authentication stack; changing it requires a different server build."},
        {"key": "signin.passkeys", "label": "Passkey sign-in", "type": "boolean", "configured": True, "effective": True,
         "applies": "restart", "editable": False, "pending": False, "source": "code",
         "note": "Passkeys are compiled into this authentication stack; changing them requires a different server build."},
        {"key": "signin.email_code", "label": "Email code sign-in", "type": "boolean", "configured": True, "effective": True,
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "Email codes require a configured sender and are mounted when the server starts."},
        {"key": "signin.email_magic_link", "label": "Email magic-link sign-in", "type": "boolean", "configured": True, "effective": True,
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "Magic links require a configured sender and are mounted when the server starts."},
        {"key": "signin.sso", "label": "Noovoleum SSO", "type": "boolean", "configured": not inactive, "effective": not inactive,
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "The federated connection is mounted when the server starts."},
        {"key": "signin.sso_provider", "label": "SSO provider", "type": "text", "configured": "none" if inactive else "authentik", "effective": "none" if inactive else "authentik",
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "The provider issuer and credentials are deployment configuration."},
        {"key": "signin.sso_email_domains", "label": "SSO email domains", "type": "domains", "configured": domains, "effective": [] if inactive else domains,
         "applies": "live", "editable": not inactive, "pending": False, "source": source,
         "note": "Only controls which email domains see the SSO button. Empty means every address; it does not create or disable the SSO connection."},
        {"key": "signin.social_providers", "label": "Social sign-in providers", "type": "list", "configured": [], "effective": [],
         "applies": "restart", "editable": False, "pending": False, "source": "environment",
         "note": "Social providers are mounted when the server starts and can link existing accounts only."},
        {"key": "tokens.access_ttl_seconds", "label": "Access token lifetime", "type": "duration", "configured": 300, "effective": 300,
         "applies": "restart", "editable": False, "pending": False, "source": "default",
         "note": "The OAuth provider reads this lifetime when the server starts; it applies to tokens issued after that."},
        {"key": "tokens.refresh_ttl_seconds", "label": "Refresh token lifetime", "type": "duration", "configured": 2592000, "effective": 2592000,
         "applies": "restart", "editable": False, "pending": False, "source": "default",
         "note": "The OAuth provider reads this lifetime when the server starts; it applies to tokens issued after that."},
    ]


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            manage = theme == "light"  # dark runs cover the reader without the manage permission
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            me = {"user": {"id": "raisal", "name": "Raisal Wardana", "email": "raisal@noovoleum.example", "platformAdmin": False},
                  "orgs": [{"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": []}],
                  "platformOwner": False, "settingsRead": True, "auditRead": True,
                  **({"settingsManage": True} if manage else {})}
            state = {"domains": list(DOMAINS), "source": "environment"}
            sends, patches = [], []

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            fixture("**/v1/me", me)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": ISSUER, "sso": not state.get("inactive"), "ssoProvider": "authentik", "emailCode": True, "emailMagicLink": True,
                                   "ssoDomains": [] if state.get("inactive") else DOMAINS, "social": [], "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            page.route("**/v1/step-up/email-code", lambda r: (sends.append(r.request.method), r.fulfill(json={"ok": True})))

            def settings_route(r):
                if r.request.method == "GET":
                    return r.fulfill(json={"items": settings_items(state["domains"], state["source"], state.get("inactive", False)), "readAt": "2026-11-25T09:30:00Z"})
                body = r.request.post_data_json
                patches.append(body)
                if body.get("key") != "signin.sso_email_domains" or not isinstance(body.get("value"), list):
                    return r.fulfill(status=400, content_type="application/problem+json", body=json.dumps({"code": "invalid_setting"}))
                if any(not isinstance(d, str) or "." not in d or d == "xn--a.example" for d in body["value"]):
                    return r.fulfill(status=400, content_type="application/problem+json", body=json.dumps({"code": "invalid_setting_value"}))
                if "null-body.example" in body["value"]:
                    return r.fulfill(status=400, content_type="application/problem+json", body="null")
                if sorted(body.get("value", [])) == sorted(state["domains"]):
                    return r.fulfill(json={"unchanged": True})
                if body.get("expected") != state["domains"]:
                    return r.fulfill(status=409, content_type="application/problem+json",
                                     body=json.dumps({"code": "setting_changed", "current": state["domains"]}))
                if "code" not in body:  # the editor's proofless preflight: every check passed, a proof is required
                    return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "step_up_required"}))
                if body.get("method") != "email" or body.get("code") != "424242":
                    return r.fulfill(status=403, content_type="application/problem+json", body=json.dumps({"code": "step_up_failed"}))
                state["domains"], state["source"] = sorted(body["value"]), "database"
                return r.fulfill(json={"ok": True})

            page.route("**/v1/engine/settings", settings_route)

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")  # the code field's caret blinks forever
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/synthetic-{name}-{width}-{theme}.png", animations="disabled")

            def open_sidebar():
                if phone:
                    page.get_by_role("button", name="Toggle Sidebar").first.click()
                    expect(page.get_by_role("dialog", name="Sidebar")).to_be_visible()
                return page.get_by_role("dialog", name="Sidebar") if phone else page.locator("[data-slot=sidebar-container]")

            # 1. One row per setting with configured, effective, when-it-applies and the source note: a dense table
            # on desktop, stacked rows showing all four labelled values on the phone.
            page.goto(origin + "/system/settings")
            expect(page.get_by_role("heading", name="Security settings", exact=True)).to_be_visible()
            table = page.get_by_role("table")
            if phone:
                expect(table).to_have_count(0)
                cards = page.get_by_role("list", name="Security settings")
                expect(cards).to_be_visible()
                sso_card = cards.get_by_role("listitem").filter(has=page.get_by_text("signin.sso_email_domains", exact=True))
                expect(sso_card.get_by_text("Configured", exact=True)).to_be_visible()
                expect(sso_card.get_by_text("Effective", exact=True)).to_be_visible()
                expect(sso_card.get_by_text("Source", exact=True)).to_be_visible()
                expect(sso_card.get_by_text("When it applies", exact=True)).to_be_visible()
                expect(sso_card.get_by_text("Applies live", exact=True)).to_be_visible()  # the when-it-applies value is reachable at 390px
                expect(sso_card.get_by_text("noovoleum.example, staff.example", exact=True).first).to_be_visible()
                expect(cards.get_by_text("Applies after restart", exact=True).first).to_be_visible()
            else:
                expect(table).to_be_visible()
                assert [h.strip() for h in table.locator("th").all_inner_texts()] == ["Setting", "Configured", "Effective", "When it applies"]
                expect(table.get_by_text("signin.sso_email_domains", exact=True)).to_be_visible()
                expect(table.get_by_text("noovoleum.example, staff.example", exact=True).first).to_be_visible()
                expect(table.get_by_text("5 minutes", exact=True).first).to_be_visible()
                expect(table.get_by_text("30 days", exact=True).first).to_be_visible()
                expect(table.get_by_text("Applies live", exact=True)).to_be_visible()
                assert table.get_by_text("Applies after restart", exact=True).count() == 10
                expect(table.get_by_text("Source: environment", exact=True).first).to_be_visible()
                expect(table.get_by_text("Source: server default", exact=True).first).to_be_visible()
                expect(table.get_by_text("Source: this build", exact=True).first).to_be_visible()
                expect(table.get_by_text("compiled into this authentication stack", exact=False).first).to_be_visible()
            layout = page.get_by_role("list", name="Security settings") if phone else table
            shot("table")

            edit = page.get_by_role("button", name="Edit domains")
            if not manage:
                # 2. Reader without the manage permission: disabled control with a visible explanation (lesson 8).
                expect(edit).to_be_disabled()
                expect(layout.get_by_text("Requires the security settings management permission.").first).to_be_visible()
                described = edit.get_attribute("aria-describedby")
                assert described and page.locator(f'[id="{described}"]').inner_text().startswith("Requires"), described
                assert not errors, errors
                context.close()
                continue

            expect(edit).to_be_enabled()
            if phone:
                assert edit.bounding_box()["height"] >= 44, "phone edit button must be a 44px touch target"

            # 3. Edit: draft prefilled, client-side validation before any server write.
            edit.click()
            dialog = page.get_by_role("dialog")
            expect(dialog.get_by_role("heading", name="Edit SSO email domains")).to_be_visible()
            box = dialog.get_by_label("Email domains")
            expect(box).to_have_value("noovoleum.example, staff.example")
            box.fill("not a domain")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("alert")).to_have_text("Enter valid domain names such as noovoleum.example, separated by commas. IP addresses aren’t supported.")
            for ip_shaped in ["127.0.0.1", "mail.10", "accounts.0x7f"]:  # the server refuses these too: never ask for a code first
                box.fill(ip_shaped)
                dialog.get_by_role("button", name="Continue").click()
                expect(dialog.get_by_role("alert")).to_contain_text("IP addresses aren’t supported.")
                expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_have_count(0)
            box.fill("bücher.example")  # non-ASCII is rejected client-side before any server write
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("alert")).to_be_visible()
            assert patches == [], "non-ASCII input must never reach the server"
            assert patches == [], "invalid input must never reach the server"

            # 4. A server-side value refusal (a non-canonical A-label) is caught by the proofless preflight on Continue:
            # the draft stays editable and no code is ever offered or sent (lesson 7).
            box.fill("xn--a.example")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("alert")).to_have_text("Enter up to 100 valid domain names, separated by commas — ASCII only; use the punycode (xn--) form for internationalized names. Leave the list empty to show SSO for every address.")
            expect(box).to_have_value("xn--a.example")
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_have_count(0)
            assert sends == [], sends
            assert patches[-1] == {"key": "signin.sso_email_domains", "value": ["xn--a.example"], "expected": ["noovoleum.example", "staff.example"]}, patches

            # 5. A valid draft (a canonical A-label included) reaches the code step; a wrong code stays there (lesson 7).
            box.fill("xn--bcher-kva.example, noovoleum.example")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_be_visible()
            expect(dialog.get_by_text("We’ll email a 6-digit code to", exact=False)).to_be_visible()
            shot("confirm")
            dialog.get_by_role("button", name="Send code").click()
            expect(dialog.get_by_text("We emailed a 6-digit code to", exact=False)).to_be_visible()
            assert sends == ["POST"]
            dialog.get_by_label("Email code", exact=True).press_sequentially("000000")
            expect(dialog.get_by_role("alert").filter(has_text="That code isn’t right. Check it and try again.")).to_be_visible()
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_be_visible()

            # 5b. A 400 that is not a draft verdict — even with a null JSON body — closes generically instead of
            # blaming the input or hanging in the confirm step.
            dialog.get_by_role("button", name="Cancel").click()
            expect(dialog).to_have_count(0)
            page.get_by_role("button", name="Edit domains").click()
            dialog = page.get_by_role("dialog")
            box = dialog.get_by_label("Email domains")
            box.fill("null-body.example")
            dialog.get_by_role("button", name="Continue").click()  # the preflight gets the null-body 400
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Could not complete the request.").first).to_be_visible()
            assert not errors, errors  # in particular: no TypeError from decoding the null body

            # 6. The right code writes, refetches the table (database source) and closes with a toast.
            page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
            page.get_by_role("button", name="Edit domains").click()
            dialog = page.get_by_role("dialog")
            box = dialog.get_by_label("Email domains")
            box.fill("nusantara.example, noovoleum.example")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_be_visible()
            dialog.get_by_label("Email code", exact=True).press_sequentially("424242")
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("SSO email domains updated. Applies live.").first).to_be_visible()
            expect(layout.get_by_text("noovoleum.example, nusantara.example", exact=True).first).to_be_visible()  # the server normalizes the set to sorted order
            expect(layout.get_by_text("database" if phone else "Source: database", exact=True).first).to_be_visible()
            assert patches[-1] == {"key": "signin.sso_email_domains", "value": ["nusantara.example", "noovoleum.example"], "expected": ["noovoleum.example", "staff.example"], "method": "email", "code": "424242"}, patches
            shot("written")

            # 7. Optimistic concurrency: another operator writes behind this editor's back; the conflict names the
            # fresh value, keeps the draft, and the reseeded retry applies on top.
            page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
            page.get_by_role("button", name="Edit domains").click()
            dialog = page.get_by_role("dialog")
            box = dialog.get_by_label("Email domains")
            expect(box).to_have_value("noovoleum.example, nusantara.example")
            box.fill("gamma.example")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_be_visible()
            state["domains"] = ["other.example"]  # a second operator's write lands first
            dialog.get_by_label("Email code", exact=True).press_sequentially("424242")
            expect(dialog.get_by_role("alert")).to_contain_text("Someone else changed this setting. It is now: other.example")
            expect(box).to_have_value("gamma.example")  # back in the edit phase, draft intact
            shot("conflict")
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog.get_by_role("heading", name="Confirm it’s you", exact=True)).to_be_visible()
            dialog.get_by_label("Email code", exact=True).press_sequentially("424242")
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("SSO email domains updated. Applies live.").first).to_be_visible()
            assert patches[-1]["expected"] == ["other.example"], patches  # reseeded onto the fresh value
            expect(layout.get_by_text("gamma.example", exact=True).first).to_be_visible()

            # 7b. Another operator already saved exactly this draft: Continue's preflight says "Already up to date",
            # and the table is refreshed to show that value rather than the stale one.
            page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
            page.get_by_role("button", name="Edit domains").click()
            dialog = page.get_by_role("dialog")
            dialog.get_by_label("Email domains").fill("delta.example")
            state["domains"] = ["delta.example"]  # lands behind this editor's back
            sent = len(patches)
            dialog.get_by_role("button", name="Continue").click()
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Already up to date — nothing changed.").first).to_be_visible()
            expect(layout.get_by_text("delta.example", exact=True).first).to_be_visible()
            assert len(patches) == sent + 1 and "code" not in patches[-1], patches

            # 8. SSO off: the domains row is inactive. No effective domains, no pending badge, no edit control.
            state["inactive"] = True
            page.reload()
            row = layout.get_by_role("listitem" if phone else "row").filter(has=page.get_by_text("signin.sso_email_domains", exact=True))
            expect(row).to_have_count(1)
            expect(row.get_by_text("None", exact=True).first).to_be_visible()
            expect(row.get_by_text("Inactive until SSO is enabled", exact=True).first).to_be_visible()
            expect(row.get_by_text("Pending", exact=True)).to_have_count(0)
            expect(row.get_by_role("button", name="Edit domains")).to_have_count(0)
            # The neighbouring SSO rows agree: SSO is off, so no "Enabled" next to "Inactive until SSO is enabled".
            sso_row = layout.get_by_role("listitem" if phone else "row").filter(has=page.get_by_text("signin.sso", exact=True))
            expect(sso_row.get_by_text("Disabled", exact=True).first).to_be_visible()
            provider_row = layout.get_by_role("listitem" if phone else "row").filter(has=page.get_by_text("signin.sso_provider", exact=True))
            expect(provider_row.get_by_text("none", exact=True).first).to_be_visible()
            shot("inactive")

            assert not errors, errors
            context.close()
    print("security-settings browser suite passed")
