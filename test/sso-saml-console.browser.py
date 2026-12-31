"""Organization single sign-on page, SAML path (design/sso-self-serve.md §5, §6.3), against the built SPA with synthetic
HTTP fixtures (no live accounts or secrets).

Covers the protocol choice in the connection dialog (OpenID Connect | SAML), the three SAML sources (metadata URL,
metadata XML by paste or upload, manual entity ID + sign-in URL + certificate by paste or upload), plain-words refusals
that hand the draft back, the exact create and edit bodies, and the read-only card: protocol badge, SP entity ID and
ACS URL with copy buttons, SP metadata copy and download. Both themes at desktop and phone width.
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
AUTH = "https://auth.noovoleum.example/api/auth"
PID = "acme-saml"
SP_ENTITY = f"{AUTH}/sso/saml2/sp/metadata?providerId={PID}"
ACS = f"{AUTH}/sso/saml2/sp/acs/{PID}"
SP_XML = (f'<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="{SP_ENTITY}"><md:SPSSODescriptor '
          f'WantAssertionsSigned="true"><md:AssertionConsumerService Location="{ACS}"/></md:SPSSODescriptor></md:EntityDescriptor>')
IDP_ENTITY = "https://idp.nusantara.example/saml"
IDP_SSO = "https://idp.nusantara.example/saml/sso"
# Not a certificate: the page never parses it, the server does (and the fixture stands in for the server).
CERT = "-----BEGIN CERTIFICATE-----\nREVNTyBPTkxZIC0gTk9UIEEgQ0VSVElGSUNBVEU=\n-----END CERTIFICATE-----"
# A metadata import can trust a rotation set; the edit dialog must preserve every stored certificate when untouched.
CERT2 = "-----BEGIN CERTIFICATE-----\nU0VDT05EIERJU1BPU0FCTEUgQ0VSVElGSUNBVEU=\n-----END CERTIFICATE-----"
IDP_XML = f'<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="{IDP_ENTITY}"/>'
MANAGE = ["sso:connection:read", "sso:connection:manage"]
ME_FLAGS = {"platformOwner": False, "appRead": False, "appManage": False, "settingsRead": False, "auditRead": False, "orgRead": False,
            "orgManage": False, "userRead": False, "sessionRead": False, "mfaEnabled": True, "authenticator": True}
CREATE_KEYS = {"organizationId", "providerId", "domain", "protocol", "idpEntityId", "ssoUrl", "certificate", "confirm", "method", "code"}
EDIT_KEYS = {"domain", "idpEntityId", "ssoUrl", "certificate", "confirm", "method", "code"}


def problem(status, code, **extra):
    return {"status": status, "content_type": "application/problem+json", "body": json.dumps({"code": code, "detail": code, **extra})}


ME = {"user": {"id": "ayu", "name": "Ayu Nara", "email": "ayu@nusantara.example", "platformAdmin": False},
      "orgs": [{"id": "nusantara", "slug": "nusantara", "name": ORG_NAME, "role": "owner", "permissions": MANAGE, "pinned": False}], **ME_FLAGS}

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            # The refusals the next writes meet, in order; an empty queue accepts.
            state = {"refusals": ["metadata_fetch_failed", "invalid_certificate"], "edit": "identity_conflict"}
            conns, posts, unproven = [], [], []  # writes with a proof, and the same writes as they went out first, with none

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            page.route("**/v1/me", lambda r: r.fulfill(json=ME))
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": AUTH, "sso": False, "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/api/auth/**", {})

            def connections(r):
                req = r.request
                tail = urlsplit(req.url).path.split("/v1/engine/sso/connections", 1)[1].strip("/")
                if req.method == "GET":
                    assert tail == "" and parse_qs(urlsplit(req.url).query) == {"orgId": ["nusantara"]}, req.url
                    return r.fulfill(json={"items": conns})
                body = req.post_data_json
                if "code" not in body:
                    # The confirm gesture's request goes out first with no proof (CONSOLE §3); with no confirmation from the last ten
                    # minutes the server asks before it looks at the change itself.
                    unproven.append((tail, body))
                    return r.fulfill(**problem(403, "step_up_required"))
                posts.append((tail, body))
                assert body["method"] == "totp" and body["code"] == CODE, body
                if tail == "":
                    if state["refusals"]:
                        return r.fulfill(**problem(400, state["refusals"].pop(0)))
                    assert set(body) == CREATE_KEYS and body["protocol"] == "saml", body
                    conns.append({"providerId": body["providerId"], "organizationId": "nusantara", "domain": body["domain"], "domainVerified": False,
                                  "domainVerificationToken": "", "issuer": SP_ENTITY, "links": 1, "protocol": "saml", "oidcConfig": None,
                                  "samlConfig": {"issuer": SP_ENTITY, "entryPoint": body["ssoUrl"],
                                                 "idpMetadata": {"entityID": body["idpEntityId"], "cert": [body["certificate"], CERT2]},
                                                 "spMetadata": {"metadata": SP_XML}, "wantAssertionsSigned": True},
                                  "saml": {"spEntityId": SP_ENTITY, "acsUrl": ACS, "idpEntityId": body["idpEntityId"], "ssoUrl": body["ssoUrl"]}})
                    return r.fulfill(status=201, json={"ok": True, "providerId": body["providerId"]})
                assert tail == PID and set(body) == EDIT_KEYS and body["confirm"] is True, (tail, body)
                if state["edit"]:
                    code, state["edit"] = state["edit"], ""
                    return r.fulfill(**problem(409, code))
                conns[0]["samlConfig"]["idpMetadata"]["entityID"] = body["idpEntityId"]
                conns[0]["saml"]["idpEntityId"] = body["idpEntityId"]
                return r.fulfill(json={"ok": True, "providerId": PID, "domainVerified": False})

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
                    page.screenshot(path=f"{screenshots}/sso-saml-{name}-{width}-{theme}.png", animations="disabled")

            def enter_code(title):
                confirm = page.get_by_role("dialog", name=title, exact=True)
                expect(confirm.get_by_text("Confirm it’s you", exact=True)).to_be_visible()
                confirm.get_by_label("Authenticator code", exact=True).press_sequentially(CODE)
                return confirm

            def tall(locator, name):
                if phone:
                    h = locator.evaluate("e => e.offsetHeight")  # not the box: a dialog may still be zooming in
                    assert h >= 44, f"{name}: {h}px"

            def verify_copy(button, value):
                page.evaluate("navigator.clipboard.writeText('')")
                button.click()
                page.wait_for_function("async value => (await navigator.clipboard.readText()) === value", arg=value)

            page.goto(origin + "/orgs/nusantara/sso")
            expect(page.get_by_text("No single sign-on connection yet", exact=True)).to_be_visible()
            page.get_by_role("button", name="Add connection", exact=True).click()
            form = page.get_by_role("dialog", name="Add connection", exact=True)
            expect(form).to_be_visible()

            # 1. The protocol choice: OpenID Connect by default; SAML swaps the OIDC fields for the IdP configuration.
            expect(form.get_by_role("radio", name="OpenID Connect", exact=True)).to_be_checked()
            expect(form.get_by_label("Discovery URL", exact=True)).to_be_visible()
            form.get_by_role("radio", name="SAML", exact=True).click()
            expect(form.get_by_role("radio", name="SAML", exact=True)).to_be_checked()
            for gone in ("Discovery URL", "Client ID", "Client secret"):
                expect(form.get_by_label(gone, exact=True)).to_have_count(0)
            expect(form.get_by_role("radio", name="Metadata URL", exact=True)).to_be_checked()
            create = form.get_by_role("button", name="Create connection", exact=True)
            form.get_by_label("Provider ID", exact=True).fill(PID)
            form.get_by_label("Email domain", exact=True).fill("nusantara.example")
            expect(create).to_be_disabled()
            form.get_by_role("textbox", name="Metadata URL", exact=True).fill("https://idp.nusantara.example/saml/metadata")
            expect(create).to_be_enabled()
            shot("create-dialog")
            tall(create, "Create connection")

            # 2. A metadata URL the server cannot fetch is refused in words; the draft comes back.
            hold(create)
            enter_code("Create connection")
            expect(form.get_by_role("alert").filter(has_text="We couldn’t fetch the metadata URL.")).to_be_visible()
            expect(form.get_by_role("textbox", name="Metadata URL", exact=True)).to_have_value("https://idp.nusantara.example/saml/metadata")
            assert posts[-1] == ("", {"organizationId": "nusantara", "providerId": PID, "domain": "nusantara.example", "protocol": "saml",
                                      "metadataUrl": "https://idp.nusantara.example/saml/metadata", "confirm": True, "method": "totp", "code": CODE}), posts[-1]
            shot("create-refused")

            # 3. Metadata XML: an uploaded file lands in the paste box, so what is sent is what is shown.
            form.get_by_role("radio", name="Metadata XML", exact=True).click()
            form.get_by_label("Upload metadata xml", exact=True).set_input_files({"name": "idp.xml", "mimeType": "application/xml", "buffer": IDP_XML.encode()})
            expect(form.get_by_role("textbox", name="Metadata XML", exact=True)).to_have_value(IDP_XML)

            # 4. Manual: entity ID, sign-in URL and the certificate (uploaded); a bad certificate is refused in words.
            form.get_by_role("radio", name="Enter manually", exact=True).click()
            expect(create).to_be_disabled()
            form.get_by_label("IdP entity ID", exact=True).fill(IDP_ENTITY)
            form.get_by_label("IdP sign-in URL", exact=True).fill(IDP_SSO)
            form.get_by_label("Upload signing certificate", exact=True).set_input_files({"name": "idp.pem", "mimeType": "application/x-pem-file", "buffer": CERT.encode()})
            expect(form.get_by_label("Signing certificate", exact=True)).to_have_value(CERT)
            expect(create).to_be_enabled()
            hold(create)
            enter_code("Create connection")
            expect(form.get_by_role("alert").filter(has_text="That isn’t an X.509 certificate.")).to_be_visible()
            expect(form.get_by_text("invalid_certificate", exact=False)).to_have_count(0)  # never the raw code
            hold(create)
            enter_code("Create connection")
            expect(page.get_by_role("dialog")).to_have_count(0)
            assert posts[-1] == ("", {"organizationId": "nusantara", "providerId": PID, "domain": "nusantara.example", "protocol": "saml",
                                      "idpEntityId": IDP_ENTITY, "ssoUrl": IDP_SSO, "certificate": CERT, "confirm": True,
                                      "method": "totp", "code": CODE}), posts[-1]

            # 5. The card: protocol badge, our SP side with copy buttons, SP metadata copy and download.
            item = page.get_by_role("listitem", name=PID, exact=True)
            expect(item).to_contain_text("SAML")
            expect(item).to_contain_text(IDP_ENTITY)
            expect(item).to_contain_text(SP_ENTITY)
            expect(item).to_contain_text(ACS)
            expect(item).not_to_contain_text("/v1/engine/sso/link/callback")  # the OIDC redirect URI is not a SAML field
            sp = item.get_by_role("group", name=f"SP metadata for {PID}", exact=True)
            verify_copy(sp.get_by_role("button", name=f"Copy SP metadata for {PID}", exact=True), SP_XML)
            verify_copy(item.get_by_role("button", name=f"Copy ACS URL for {PID}", exact=True), ACS)
            download = sp.get_by_role("link", name=f"Download SP metadata for {PID}", exact=True)
            expect(download).to_have_attribute("href", f"/v1/engine/sso/connections/{PID}/sp-metadata")
            expect(download).to_have_attribute("download", "")
            tall(download, "Download SP metadata")
            tall(sp.get_by_role("button", name=f"Copy SP metadata for {PID}", exact=True), "Copy SP metadata")
            shot("card")

            # 6. Edit keeps the protocol and the manual source, prefilled; linked accounts pin the IdP's identity.
            item.get_by_role("button", name=f"Edit {PID}", exact=True).click()
            edit = page.get_by_role("dialog", name=f"Edit {PID}", exact=True)
            expect(edit).to_contain_text("Protocol: SAML")
            expect(edit.get_by_role("radio", name="SAML", exact=True)).to_have_count(0)
            expect(edit.get_by_role("radio", name="Enter manually", exact=True)).to_be_checked()
            expect(edit.get_by_label("IdP entity ID", exact=True)).to_have_value(IDP_ENTITY)
            expect(edit.get_by_label("IdP sign-in URL", exact=True)).to_have_value(IDP_SSO)
            expect(edit.get_by_label("Signing certificate", exact=True)).to_have_value(CERT)
            expect(edit.get_by_text("trusts 2 signing certificates", exact=False)).to_be_visible()
            edit.get_by_label("IdP entity ID", exact=True).fill(IDP_ENTITY + "/moved")
            hold(edit.get_by_role("button", name="Save connection", exact=True))
            enter_code("Save connection")
            expect(edit.get_by_role("alert").filter(has_text="This connection has linked accounts")).to_be_visible()
            assert posts[-1][0] == PID and posts[-1][1]["idpEntityId"] == IDP_ENTITY + "/moved", posts[-1]
            assert posts[-1][1]["certificate"] == [CERT, CERT2], posts[-1]
            shot("edit-refused")
            # Saving an untouched certificate box keeps the complete stored rotation set, not just the first cert.
            edit.get_by_label("IdP entity ID", exact=True).fill(IDP_ENTITY)
            hold(edit.get_by_role("button", name="Save connection", exact=True))
            enter_code("Save connection")
            expect(page.get_by_role("dialog")).to_have_count(0)
            assert posts[-1][1]["certificate"] == [CERT, CERT2], posts[-1]
            assert posts[-1][1]["idpEntityId"] == IDP_ENTITY, posts[-1]

            # Every confirmed write went out once before with no proof, and was asked for.
            assert [tail for tail, _ in unproven] == [tail for tail, _ in posts], (unproven, posts)
            assert not errors, errors
            context.close()
            print(f"PASS sso-saml-console {width}px {theme}: protocol choice, three SAML sources, refusals, no proof first, card SP metadata, edit gate and stored certificate set")
