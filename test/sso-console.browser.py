"""Organization single sign-on page against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers the section for a manage holder and a reader-only member, the create dialog (hold to confirm, step-up code, a
plain-words refusal that hands the draft back), the TXT challenge panel, verify (no record yet / proved), edit
(identity conflict under links), the delete dialog's organization-name gate and the stranded-accounts refusal, and a
member with no SSO permission getting a plain refusal. Both themes at desktop and phone width.
Set AUTH_SCREENSHOTS=<dir> for captures.
"""
import json
import os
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

CODE = "481207"
ORG_NAME = "Nusantara Energi"
WHO = "Instance owners and instance managers, and members allowed to manage single sign-on, can change this connection."
NOT_INCLUDED = "Single sign-on isn’t included in this organization’s apps and features. An instance owner or instance manager can add it."
NO_PERMISSION = "You don’t have permission to view this organization’s single sign-on connections."
INACTIVE = "Single sign-on can’t be changed while this organization or a parent organization is inactive."
ORG_DETAIL = {"id": "nusantara", "slug": "nusantara", "name": ORG_NAME, "pinned": False, "eligible": True}
ISSUER = "https://idp.nusantara.example"
DISCOVERY = f"{ISSUER}/.well-known/openid-configuration"
TOKEN = "noovoleum-auth=DEMO-ONLY-NOT-A-CREDENTIAL"
MANAGE = ["sso:connection:read", "sso:connection:manage"]
ME_FLAGS = {"platformOwner": False, "appRead": False, "appManage": False, "settingsRead": False, "auditRead": False, "orgRead": False,
            "orgManage": False, "userRead": False, "sessionRead": False, "mfaEnabled": True, "authenticator": True}
CREATE_KEYS = {"organizationId", "providerId", "domain", "discoveryUrl", "clientId", "clientSecret", "pkce", "confirm", "method", "code"}
EDIT_KEYS = CREATE_KEYS - {"organizationId", "providerId"}


def problem(status, code, **extra):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code, **extra})}


def me(role, permissions) -> dict:
    org = {"id": "nusantara", "slug": "nusantara", "name": ORG_NAME, "role": role, "permissions": permissions, "pinned": False}
    return {"user": {"id": "ayu", "name": "Ayu Nara", "email": "ayu@nusantara.example", "platformAdmin": False}, "orgs": [org], **ME_FLAGS}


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
            # What the server would answer now: who is asking, what is stored, and which refusal the next write meets.
            state: dict = {"me": me("owner", MANAGE), "claimable": False, "dns": False, "identity_conflict": True, "stranded": ["devi@nusantara.example", "budi@nusantara.example"],
                           "org_detail": dict(ORG_DETAIL), "hold_org": [], "hold": False, "org_fail": False}
            conns, posts, unproven = [], [], []  # writes with a proof, and the same writes as they went out first, with none

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            page.route("**/v1/me", lambda r: r.fulfill(json=state["me"]))
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/api/auth/**", {})

            def org_detail(r):
                # A held answer is parked in a list and answered later by the test itself: a route handler must never block.
                if state["hold"]:
                    return state["hold_org"].append(r)
                if state["org_fail"]:
                    return r.fulfill(status=500, json={"code": "internal"})
                return r.fulfill(json=state["org_detail"])
            page.route("**/v1/engine/orgs/nusantara", org_detail)

            def connections(r):
                req = r.request
                tail = urlsplit(req.url).path.split("/v1/engine/sso/connections", 1)[1].strip("/")
                if req.method == "GET":
                    if state.get("platform"):
                        assert tail == "" and parse_qs(urlsplit(req.url).query) == {"orgId": ["central"]}, req.url
                        return r.fulfill(json={"items": []})
                    assert tail == "" and parse_qs(urlsplit(req.url).query) == {"orgId": ["nusantara"]}, req.url
                    # What the server decides; "reads" is for when it knows more, or something newer, than this person's own entry.
                    if not state.get("reads", state["me"]["orgRead"] or bool(state["me"]["orgs"][0]["permissions"])):
                        return r.fulfill(**problem(403, "forbidden"))
                    return r.fulfill(json={"items": conns})
                body = req.post_data_json
                assert not state.get("platform") and (state["me"]["orgManage"] or MANAGE[1] in state["me"]["orgs"][0]["permissions"]), "a reader's page dispatched a write"
                if "code" not in body:
                    # The confirm gesture's request goes out first with no proof (CONSOLE §3); with no confirmation from the last ten
                    # minutes the server asks before it looks at the change itself.
                    unproven.append((tail, body))
                    return r.fulfill(**problem(403, "step_up_required"))
                posts.append((tail, body))
                assert body["method"] == "totp" and body["code"] == CODE, body
                row = conns[0] if conns else None
                if tail == "":
                    assert set(body) == CREATE_KEYS, body
                    # Table-driven refusal pass (review F10): one code per loop iteration, answered here.
                    if state.get("refusal"):
                        return r.fulfill(**problem(state.pop("refusal_status", 409), state.pop("refusal")))
                    if not state["claimable"]:
                        return r.fulfill(**problem(409, "domain_unclaimable"))
                    conns.append({"providerId": body["providerId"], "organizationId": "nusantara", "domain": body["domain"], "domainVerified": False,
                                  "domainVerificationToken": "", "issuer": ISSUER, "links": 2,
                                  "linkCallbackUrl": ISSUER + "/v1/engine/sso/link/callback",
                                  "oidcConfig": {"discoveryEndpoint": body["discoveryUrl"], "clientId": body["clientId"], "pkce": body["pkce"]}})
                    return r.fulfill(status=201, json={"ok": True, "providerId": body["providerId"]})
                assert row and tail.split("/")[0] == row["providerId"], tail
                action = tail.split("/")[1] if "/" in tail else ""
                if action == "challenge":
                    assert set(body) == {"confirm", "method", "code"} and body["confirm"] is True, body
                    row["domainVerificationToken"] = TOKEN
                    return r.fulfill(json={"ok": True, "domain": row["domain"], "txtHost": f"_noovoleum-auth.{row['domain']}", "token": TOKEN})
                if action == "verify":
                    assert set(body) == {"method", "code"}, body
                    if not state["dns"]:
                        return r.fulfill(**problem(409, "domain_not_proved"))
                    row.update(domainVerified=True)
                    return r.fulfill(json={"ok": True, "providerId": row["providerId"], "domainVerified": True})
                if action == "delete":
                    assert set(body) == {"confirm", "method", "code"}, body
                    if body["confirm"] != ORG_NAME:
                        return r.fulfill(**problem(409, "confirm_mismatch"))
                    if state["stranded"]:
                        return r.fulfill(**problem(409, "account_stranded", accounts=state["stranded"]))
                    conns.clear()
                    return r.fulfill(json={"ok": True, "links": 2})
                assert action == "" and set(body) == EDIT_KEYS and body["confirm"] is True, (tail, body)
                if state["identity_conflict"]:
                    return r.fulfill(**problem(409, "identity_conflict"))
                row.update(domain=body["domain"])
                return r.fulfill(json={"ok": True, "providerId": row["providerId"], "domainVerified": row["domainVerified"]})

            page.route("**/v1/engine/sso/connections**", connections)

            def hold(button):
                button.evaluate("e => e.scrollIntoView({ block: 'center' })")
                button.hover()  # waits until the button stands still
                page.mouse.down()
                expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)  # the fill goes when the hold fires, however slow the machine
                page.mouse.up()

            def shot(name):
                # Settle finite transitions only: the code field's caret blinks forever.
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/sso-{name}-{width}-{theme}.png", animations="disabled")

            def wait_until(check, what):
                # Waits on the state itself, pumping the driver so the route handler runs; never a fixed time.
                for _ in range(400):
                    if check():
                        return
                    page.wait_for_timeout(25)
                raise AssertionError(f"timed out waiting for {what}")

            def enter_code(title):
                confirm = page.get_by_role("dialog", name=title, exact=True)
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                return confirm

            def touch_targets(scope, names):
                if phone:
                    for name in names:
                        h = scope.get_by_role("button", name=name, exact=True).evaluate("e => e.offsetHeight")  # not the box: a dialog may still be zooming in
                        assert h >= 44, f"{name}: {h}px"

            def fill_create(form):
                form.get_by_label("Provider ID", exact=True).fill("acme-sso")
                form.get_by_label("Email domain", exact=True).fill("nusantara.example")
                form.get_by_label("Discovery URL", exact=True).fill(DISCOVERY)
                form.get_by_label("Client ID", exact=True).fill("noovoleum-auth")
                form.get_by_label("Client secret", exact=True).fill("DEMO ONLY — NOT A CREDENTIAL")

            # Instance admin: the only membership is the platform organization. The tenant name for deletion
            # comes from the directory, not a made-up membership.
            staff = me("platform_admin", ["auth:org:read", "auth:org:manage"])
            staff["orgs"][0].update(id="central", slug="central", name="Central", pinned=True, eligible=True)
            staff.update(orgRead=True, orgManage=True)
            state.update(me=staff, platform=True)
            page.goto(origin + "/orgs/central/sso")
            expect(page.get_by_text("No single sign-on connection yet", exact=True)).to_be_visible()
            add = page.get_by_role("button", name="Add connection", exact=True)
            expect(add).to_have_count(0)
            expect(page.get_by_text("Staff sign-in is set up on the server, not here.", exact=True)).to_be_visible()
            shot("platform")
            state.update(platform=False, claimable=True)
            page.goto(origin + "/orgs/nusantara/sso")
            expect(add).to_be_visible()
            add.click()
            form = page.get_by_role("dialog", name="Add connection", exact=True)
            fill_create(form)
            hold(form.get_by_role("button", name="Create connection", exact=True))
            enter_code("Create connection")
            card = page.get_by_role("listitem", name="acme-sso", exact=True)
            for action in ("Challenge domain for", "Edit", "Delete"):
                expect(card.get_by_role("button", name=f"{action} acme-sso", exact=True)).to_be_visible()
            assert posts[-1][0] == "" and posts[-1][1]["organizationId"] == "nusantara" and posts[-1][1]["confirm"] is True
            shot("instance-admin")
            card.get_by_role("button", name="Delete acme-sso", exact=True).click()
            gate = page.get_by_role("alertdialog", name="Delete acme-sso", exact=True)
            gate.get_by_role("textbox").fill(ORG_NAME)
            expect(gate.get_by_role("button", name="Confirm", exact=True)).to_be_enabled()
            state["stranded"] = []
            gate.get_by_role("button", name="Confirm", exact=True).click()
            enter_code("Delete acme-sso")
            expect(add).to_be_visible()
            assert posts[-1][0] == "acme-sso/delete" and posts[-1][1]["confirm"] == ORG_NAME
            state.update(me=me("owner", MANAGE), claimable=False, stranded=["devi@nusantara.example", "budi@nusantara.example"])
            page.goto(origin + "/orgs/nusantara/sso")

            # 1. Manage holder, nothing registered yet: the empty state offers the create dialog.
            expect(page.get_by_role("heading", name="Single sign-on", exact=True)).to_be_visible()
            expect(page.get_by_text("No single sign-on connection yet", exact=True)).to_be_visible()
            if not phone:
                expect(page.get_by_role("link", name="Single sign-on", exact=True).first).to_be_visible()
            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"
            shot("empty")
            page.get_by_role("button", name="Add connection", exact=True).click()
            form = page.get_by_role("dialog", name="Add connection", exact=True)
            expect(form).to_be_visible()
            create = form.get_by_role("button", name="Create connection", exact=True)
            expect(create).to_be_disabled()  # nothing to confirm until every field is filled
            expect(form.get_by_role("switch", name="Use PKCE", exact=True)).to_be_checked()  # PKCE is on by default
            if phone:
                shot("create-dialog")  # settle the dialog's entry animation before measuring
                touch_targets(form, ["Cancel", "Create connection"])  # the 44px rule is a coarse-pointer rule
            form.get_by_label("Provider ID", exact=True).fill("acme-sso")
            form.get_by_label("Email domain", exact=True).fill("nusantara.example")
            form.get_by_label("Discovery URL", exact=True).fill(DISCOVERY)
            form.get_by_label("Client ID", exact=True).fill("noovoleum-auth")
            expect(create).to_be_disabled()
            form.get_by_label("Client secret", exact=True).fill("DEMO ONLY — NOT A CREDENTIAL")
            expect(create).to_be_enabled()

            # 2. Hold, then the code: the server refuses the domain in words, and the draft comes back untouched.
            hold(create)
            enter_code("Create connection")
            expect(form.get_by_role("alert").filter(has_text="That domain belongs to Noovoleum’s own staff sign-in, so an organization can’t claim it.")).to_be_visible()
            expect(form.get_by_label("Provider ID", exact=True)).to_have_value("acme-sso")
            expect(form.get_by_label("Client secret", exact=True)).to_have_value("DEMO ONLY — NOT A CREDENTIAL")
            expect(form.get_by_role("switch", name="Use PKCE", exact=True)).to_be_checked()
            shot("create-refused")
            state["claimable"] = True
            hold(create)
            enter_code("Create connection")
            expect(page.get_by_role("dialog")).to_have_count(0)
            assert posts[-1] == ("", {"organizationId": "nusantara", "providerId": "acme-sso", "domain": "nusantara.example", "discoveryUrl": DISCOVERY,
                                      "clientId": "noovoleum-auth", "clientSecret": "DEMO ONLY — NOT A CREDENTIAL", "pkce": True, "confirm": True,
                                      "method": "totp", "code": CODE}), posts[-1]
            item = page.get_by_role("listitem", name="acme-sso", exact=True)
            expect(item).to_contain_text("Domain not verified")
            expect(item).to_contain_text("2 linked accounts")
            # The redirect URI the org admin must register at their IdP (review F1/MAJOR): shown and copyable.
            expect(item).to_contain_text("/v1/engine/sso/link/callback")
            expect(item).to_contain_text(ISSUER)
            expect(item).to_contain_text("Closed: nobody can sign in through this connection until the domain is proved.")
            expect(item.get_by_role("group")).to_have_count(0)  # no challenge yet, so no TXT record to show
            expect(item.get_by_role("button", name="Verify domain for acme-sso", exact=True)).to_have_count(0)

            # 3. A reader sees the same list and none of the actions; a member with no SSO permission is refused in words.
            written = len(posts)
            state["me"] = me("member", ["sso:connection:read"])
            page.goto(origin + "/orgs/nusantara/sso")
            item = page.get_by_role("listitem", name="acme-sso", exact=True)
            expect(item).to_contain_text("Domain not verified")
            expect(page.get_by_text(WHO, exact=True)).to_be_visible()
            expect(page.get_by_text(MANAGE[1], exact=False)).to_have_count(0)
            expect(page.get_by_role("button", name="Add connection", exact=True)).to_have_count(0)
            for gone in ("Challenge domain for acme-sso", "Verify domain for acme-sso", "Edit acme-sso", "Delete acme-sso"):
                expect(page.get_by_role("button", name=gone, exact=True)).to_have_count(0)
            shot("reader")
            for role in ("owner", "admin"):
                state["me"] = me(role, [])
                page.goto(origin + "/orgs/nusantara/sso")
                expect(page.get_by_text(NOT_INCLUDED, exact=True)).to_be_visible()
                expect(add).to_have_count(0)
                expect(item).to_have_count(0)
                if not phone:
                    expect(page.get_by_role("link", name="Single sign-on", exact=True).first).to_be_visible()
                shot(f"limited-{role}")
            # The sentence follows the server's answer: an owner or admin who can read sees who may change it, also when the right
            # comes from an organization above; one refused with an older entry has no permission; so has a member of an inactive one.
            for role, permissions, reads, eligible, sentence in (("owner", ["sso:connection:read"], True, True, WHO), ("admin", [], True, True, WHO),
                    ("owner", ["sso:connection:read"], False, True, NO_PERMISSION), ("member", [], False, False, NO_PERMISSION), ("owner", [], False, False, INACTIVE)):
                state.update(me=me(role, permissions), reads=reads)
                state["me"]["orgs"][0]["eligible"] = eligible
                page.goto(origin + "/orgs/nusantara/sso")
                expect(page.get_by_text(sentence, exact=True)).to_be_visible()
                for other in {WHO, NOT_INCLUDED, INACTIVE, NO_PERMISSION} - {sentence}:
                    expect(page.get_by_text(other, exact=True)).to_have_count(0)
                expect(item).to_have_count(1 if reads else 0)
                for gone in ("Add connection", "Challenge domain for acme-sso", "Edit acme-sso", "Delete acme-sso"):
                    expect(page.get_by_role("button", name=gone, exact=True)).to_have_count(0)
            del state["reads"]
            state["me"] = me("member", [])
            page.goto(origin + "/orgs/nusantara/sso")
            expect(page.get_by_text(NO_PERMISSION, exact=True)).to_be_visible()
            expect(page.get_by_text("forbidden", exact=False)).to_have_count(0)  # never the raw code
            expect(page.get_by_role("listitem", name="acme-sso", exact=True)).to_have_count(0)
            if not phone:
                expect(page.get_by_role("link", name="Single sign-on", exact=True)).to_have_count(0)
            shot("member-refused")
            assert len(posts) == written and len(unproven) == written, "read-only views must not write"

            # 3b. An instance admin who is no member: the directory answer decides the sentence and the buttons. Held back,
            # the page says nothing about who may change it and shows no write button; released, both are right.
            state.update(me={**staff, "orgRead": True, "orgManage": False}, hold=True)
            with page.expect_request("**/v1/engine/orgs/nusantara"):
                page.goto(origin + "/orgs/nusantara/sso")
            wait_until(lambda: len(state["hold_org"]) == 1, "the held organization read")
            expect(page.get_by_text("Loading organization…", exact=True)).to_be_visible()
            expect(page.get_by_text(WHO, exact=True)).to_have_count(0)
            expect(add).to_have_count(0)
            shot("outsider-held")
            state["hold_org"].pop().fulfill(json=state["org_detail"])
            state["hold"] = False
            item = page.get_by_role("listitem", name="acme-sso", exact=True)
            expect(item).to_be_visible()
            expect(page.get_by_text(WHO, exact=True)).to_be_visible()
            expect(add).to_have_count(0)
            for gone in ("Challenge domain for acme-sso", "Edit acme-sso", "Delete acme-sso"):
                expect(page.get_by_role("button", name=gone, exact=True)).to_have_count(0)
            shot("outsider-reader")

            # The directory read fails: the page says so and Retry asks again. While the retry is held back, still
            # nothing about who may change it and no write button; released, both are right.
            state.update(me=staff, org_fail=True)
            page.goto(origin + "/orgs/nusantara/sso")
            expect(page.get_by_text("Could not load this organization", exact=True)).to_be_visible()
            expect(page.get_by_text(WHO, exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Edit acme-sso", exact=True)).to_have_count(0)
            shot("org-failed")
            state.update(org_fail=False, hold=True)
            page.get_by_role("button", name="Retry", exact=True).click()
            wait_until(lambda: len(state["hold_org"]) == 1, "the held organization retry")
            expect(page.get_by_text("Could not load this organization", exact=True)).to_have_count(0)
            expect(page.get_by_text(WHO, exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Edit acme-sso", exact=True)).to_have_count(0)
            shot("org-retry-held")
            state["hold_org"].pop().fulfill(json=state["org_detail"])
            state["hold"] = False
            expect(page.get_by_role("button", name="Edit acme-sso", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Delete acme-sso", exact=True)).to_be_visible()

            # An instance manager on an organization that is not active: no write button, and the page says why.
            state.update(me=staff, org_detail={**ORG_DETAIL, "eligible": False})
            page.goto(origin + "/orgs/nusantara/sso")
            expect(page.get_by_text(INACTIVE, exact=True)).to_be_visible()
            expect(add).to_have_count(0)
            for gone in ("Edit acme-sso", "Delete acme-sso"):
                expect(page.get_by_role("button", name=gone, exact=True)).to_have_count(0)
            shot("instance-manager-inactive")
            state["org_detail"] = dict(ORG_DETAIL)
            assert len(posts) == written and len(unproven) == written, "read-only views must not write"

            # 4. Manager again: challenge shows the TXT record; verify says so until DNS has it.
            state["me"] = me("owner", MANAGE)
            page.goto(origin + "/orgs/nusantara/sso")
            item = page.get_by_role("listitem", name="acme-sso", exact=True)
            touch_targets(item, ["Edit acme-sso"])
            hold(item.get_by_role("button", name="Challenge domain for acme-sso", exact=True))
            enter_code("Challenge domain")
            panel = item.get_by_role("group", name="DNS record for acme-sso", exact=True)
            expect(panel).to_contain_text("_noovoleum-auth.nusantara.example")
            expect(panel).to_contain_text(TOKEN)
            expect(panel.get_by_role("button", name="Copy TXT host", exact=True)).to_be_visible()
            expect(panel.get_by_role("button", name="Copy TXT value", exact=True)).to_be_visible()
            shot("challenge-panel")
            hold(item.get_by_role("button", name="Verify domain for acme-sso", exact=True))
            enter_code("Verify domain")
            expect(page.get_by_role("alert").filter(has_text="No TXT record found yet — DNS can take a few minutes")).to_be_visible()
            expect(item).to_contain_text("Domain not verified")
            shot("verify-pending")
            state["dns"] = True
            hold(item.get_by_role("button", name="Verify domain for acme-sso", exact=True))
            enter_code("Verify domain")
            expect(item).to_contain_text("Domain verified")
            expect(item).to_contain_text("Open: people at nusantara.example can sign in through this connection.")
            expect(item.get_by_role("group")).to_have_count(0)
            assert [tail for tail, _ in posts[-3:]] == ["acme-sso/challenge", "acme-sso/verify", "acme-sso/verify"], posts

            # 5. Edit: the secret is write-only, and linked accounts pin the issuer and endpoints.
            item.get_by_role("button", name="Edit acme-sso", exact=True).click()
            edit = page.get_by_role("dialog", name="Edit acme-sso", exact=True)
            expect(edit.get_by_label("Provider ID", exact=True)).to_be_disabled()
            expect(edit.get_by_label("Email domain", exact=True)).to_have_value("nusantara.example")
            expect(edit.get_by_label("Discovery URL", exact=True)).to_have_value(DISCOVERY)
            expect(edit.get_by_label("Client secret", exact=True)).to_have_value("")
            save = edit.get_by_role("button", name="Save connection", exact=True)
            expect(save).to_be_disabled()
            edit.get_by_label("Client secret", exact=True).fill("ROTATED DEMO — NOT A CREDENTIAL")
            hold(save)
            enter_code("Save connection")
            expect(edit.get_by_role("alert").filter(has_text="This connection has linked accounts: its issuer and sign-in endpoints cannot change. Delete and re-register instead.")).to_be_visible()
            shot("edit-refused")
            edit.get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_role("dialog")).to_have_count(0)

            # 6. Delete: the organization's exact name opens the code step; accounts left without a way in refuse it.
            item.get_by_role("button", name="Delete acme-sso", exact=True).click()
            gate = page.get_by_role("alertdialog", name="Delete acme-sso", exact=True)
            expect(gate).to_be_visible()
            confirm_delete = gate.get_by_role("button", name="Confirm", exact=True)
            expect(confirm_delete).to_be_disabled()
            gate.get_by_role("textbox").fill("Nusantara")  # not the whole name: the gate stays shut
            expect(confirm_delete).to_be_disabled()
            gate.get_by_role("textbox").fill(ORG_NAME.lower())  # exact means exact
            expect(confirm_delete).to_be_disabled()
            shot("delete-gate")
            gate.get_by_role("textbox").fill(ORG_NAME)
            expect(confirm_delete).to_be_enabled()
            confirm_delete.click()
            enter_code("Delete acme-sso")
            expect(page.get_by_role("alert").filter(has_text="These accounts would keep no way to sign in: devi@nusantara.example, budi@nusantara.example.")).to_be_visible()
            expect(item).to_be_visible()
            assert posts[-1][0] == "acme-sso/delete" and posts[-1][1]["confirm"] == ORG_NAME, posts[-1]
            shot("delete-refused")
            state["stranded"] = []
            item.get_by_role("button", name="Delete acme-sso", exact=True).click()
            gate.get_by_role("textbox").fill(ORG_NAME)
            confirm_delete.click()
            enter_code("Delete acme-sso")
            expect(page.get_by_text("No single sign-on connection yet", exact=True)).to_be_visible()
            expect(page.get_by_role("listitem", name="acme-sso", exact=True)).to_have_count(0)

            # F10: every remaining refusal the create dialog can show, table-driven — the sentence must be the
            # mapped one, never the generic 409 wording or a raw code.
            REFUSAL_TEXT = {
                "conflict": "already has a connection", "discovery_failed": "couldn’t fetch the discovery URL",
                "discovery_incomplete": "missing endpoints", "endpoint_not_allowed": "must be a public https:// address", "invalid_domain": "bare name",
                "invalid_discovery_url": "starting with https://", "invalid_client_id": "client ID from your identity",
                "invalid_client_secret": "never shown again", "provider_id_reserved": "reserved for another sign-in method",
                "confirm_required": "press-and-hold button", "no_challenge": "Challenge the domain first",
                "challenge_changed": "challenge changed while verifying"}
            for code, fragment in REFUSAL_TEXT.items():
                state["refusal"] = code
                page.get_by_role("button", name="Add connection", exact=True).click()
                loop_form = page.get_by_role("dialog", name="Add connection", exact=True)
                fill_create(loop_form)
                hold(loop_form.get_by_role("button", name="Create connection", exact=True))
                enter_code("Create connection")
                alert = loop_form.get_by_role("alert")
                expect(alert).to_be_visible()
                text = alert.inner_text()
                assert fragment in text and code not in text, (code, text)
                loop_form.get_by_role("button", name="Cancel", exact=True).click()
                expect(loop_form).to_have_count(0)

            # A refused confirmation stays in its own dialog, in the shared words, and the same draft can be confirmed again.
            for code, status, text in (("step_up_rate_limit", 429, "Too many attempts. Try again in five minutes."),
                                       ("step_up_replayed", 409, "That authenticator code was already used. Wait for the next one.")):
                state.update(refusal=code, refusal_status=status)
                page.get_by_role("button", name="Add connection", exact=True).click()
                form = page.get_by_role("dialog", name="Add connection", exact=True)
                fill_create(form)
                hold(form.get_by_role("button", name="Create connection", exact=True))
                confirm = enter_code("Create connection")
                expect(confirm.get_by_role("alert").filter(has_text=text)).to_be_visible()
                state["refusal"] = "conflict"
                enter_code("Create connection")
                expect(confirm).to_have_count(0)
                expect(form.get_by_role("alert").filter(has_text="already has a connection")).to_be_visible()
                form.get_by_role("button", name="Cancel", exact=True).click()
                expect(form).to_have_count(0)

            # Every confirmed write went out once before with no proof, and was asked for. The two refused confirmations at the end were
            # answered again in the same dialog, so those creations have one more proof each.
            assert [tail for tail, _ in unproven] + ["", ""] == [tail for tail, _ in posts], (unproven, posts)
            assert not errors, errors
            context.close()
            print(f"PASS sso-console {width}px {theme}: manage + reader + member views, create/challenge/verify/edit/delete gates, no proof first, and refusals")
