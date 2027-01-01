"""Account settings, an organization's General page, and readable addresses. AUTH_SCREENSHOTS=<dir> also saves a picture of each page."""
import base64
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist" / "web"
OUT = os.environ.get("AUTH_SCREENSHOTS")
UID, OID, OUTSIDE = "0193e8a2-6c1f-7d44-9b0e-3f5a1c2277b0", "0193f2c4-5b7e-7a10-8d26-91be04d3a41c", "0193f2c4-0000-7a10-8d26-91be04d3a41d"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


def org(**extra):
    return {"id": OID, "slug": "nusantara", "aliases": ["nusantara-old"], "name": "Nusantara Energi", "role": "owner", "permissions": [], "eligible": True, **extra}


def run(browser, origin, width, theme):
    context = browser.new_context(viewport={"width": width, "height": 860}, color_scheme=theme, has_touch=width < 800, is_mobile=width < 800)
    page = context.new_page()
    page.set_default_timeout(10_000)
    page.add_init_script(f"localStorage.theme={json.dumps(theme)}")
    errors, writes = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    user = {"id": UID, "name": "Devi Lestari", "email": "devi@nusantara.example", "username": "devi-lestari-4f2a", "usernamesUsed": 4, "platformAdmin": False}
    me = {"user": user, "orgs": [org()], "mfaEnabled": True, "authenticator": True}
    taken = {"slug": False}

    def fixture(pattern, body):
        page.route(pattern, lambda r: r.fulfill(json=body() if callable(body) else body))

    def record(r):
        q = r.request
        body = None if q.method == "DELETE" or "image/png" in q.headers.get("content-type", "") else q.post_data_json
        writes.append((q.method, urlsplit(q.url).path, body))
        return body

    def own(r):
        body = record(r)
        if body["username"] == "taken":
            return r.fulfill(status=409, json={"code": "username_taken"})
        user.update(body)
        r.fulfill(json={"ok": True})

    def own_name(r):
        user.update(record(r))
        r.fulfill(json={"status": True})

    def picture_of(target, url):
        def handle(r):
            if r.request.method == "GET":
                return r.fulfill(body=PNG, content_type="image/png")
            record(r)
            if r.request.method == "PUT":
                assert r.request.post_data_buffer[:8] == PNG[:8], "an upload is sent as PNG"
                target["image"] = f"{url}?v={len(writes)}"
            else:
                target.pop("image")
            r.fulfill(json={"ok": True})
        return handle

    def org_native(r):
        me["orgs"][0].update(record(r)["data"])
        r.fulfill(json={})

    def directory(r):
        ref = urlsplit(r.request.url).path.rsplit("/", 1)[1]
        if r.request.method == "PATCH":
            body = record(r)
            if taken["slug"]:
                return r.fulfill(status=409, json={"code": "slug_taken"})
            if "slug" in body:
                me["orgs"][0]["aliases"] = [me["orgs"][0]["slug"]]
            me["orgs"][0].update(body)
            return r.fulfill(json={"ok": True})
        if ref in (OUTSIDE, "cendana", "cendana-old"):
            return r.fulfill(json={"id": OUTSIDE, "slug": "cendana", "name": "Cendana Partners", "kind": "partner", "status": "active", "eligible": True, "members": [], "roles": []})
        if ref in (OID, "nusantara", "nusantara-old"):
            return r.fulfill(json={**me["orgs"][0], "kind": "partner", "status": "active", "members": [], "roles": []})
        r.fulfill(status=404, json={"code": "not_found"})

    fixture("**/api/auth/**", None)
    fixture("**/v1/**", {"items": [], "next": None})
    fixture("**/v1/me", lambda: me)
    fixture("**/v1/me/apps", [])
    fixture("**/v1/apps", [])
    fixture("**/v1/orgs/*/ceiling", {"everything": False, "permissions": []})
    fixture("**/v1/engine/orgs/*/usage", {"app_roles_included": False, "roles": {"total": 0, "items": []}})
    fixture("**/v1/meta", {"issuer": origin + "/api/auth", "sso": False, "ssoProvider": "authentik", "emailCode": True, "social": [], "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
    fixture("**/v1/engine/orgs/*/members", {"eligible": True, "more": False, "items": []})
    fixture("**/api/auth/organization/list-roles?*", [])
    fixture("**/v1/engine/me/sessions", [{"id": "s1", "current": True, "created_at": "2026-12-24T01:00:00Z", "expires_at": "2027-01-23T01:00:00Z", "browser": "Chrome on Linux"}])
    fixture("**/api/auth/list-accounts", [])
    fixture("**/api/auth/passkey/list-user-passkeys", [])
    fixture("**/v1/mcp/connections", [])
    fixture("**/v1/mcp/proposals", [])
    page.route("**/v1/engine/orgs/*", directory)
    page.route("**/v1/engine/me", own)
    page.route("**/api/auth/update-user", own_name)
    page.route("**/api/auth/organization/update", org_native)
    page.route("**/v1/engine/me/avatar*", picture_of(user, "/v1/engine/me/avatar"))
    page.route("**/v1/engine/orgs/*/avatar*", picture_of(me["orgs"][0], f"/v1/engine/orgs/{OID}/avatar"))
    fixture(f"**/v1/engine/users/{UID}", {"id": UID, "name": "Devi Lestari", "email": user["email"], "username": "devi-lestari-4f2a", "memberships": [], "apps": [], "sessions": None})
    fixture("**/v1/engine/users/devi-lestari-4f2a", {"id": UID, "name": "Devi Lestari", "email": user["email"], "username": "devi-lestari-4f2a", "memberships": [], "apps": [], "sessions": None})

    def heading(name):
        expect(page.get_by_role("heading", level=1, name=name, exact=True)).to_be_visible()

    def shot(name):
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} overflows at {width}px"
        if OUT:
            page.wait_for_timeout(300)
            page.screenshot(path=f"{OUT}/{name}-{width}-{theme}.png", animations="disabled")

    save = page.get_by_role("button", name="Save changes", exact=True)

    # Account: a taken username says so and keeps the draft; only what changed is sent.
    page.goto(origin + "/account")
    heading("General")
    expect(save).to_be_disabled()
    username = page.get_by_role("textbox", name="Username", exact=True)
    dialog = page.get_by_role("dialog", name="Change username?")
    change = dialog.get_by_role("button", name="Change username", exact=True)
    username.fill("taken")
    save.click()
    expect(dialog).to_contain_text("devi-lestari-4f2a to taken")
    expect(dialog).to_contain_text("Links with your old username will keep working")
    expect(dialog).to_contain_text("4 of 10 usernames used")
    expect(dialog).not_to_contain_text("Confirm it’s you")
    shot("account-rename")
    dialog.get_by_role("button", name="Cancel").click()
    expect(dialog).to_have_count(0)
    expect(username).to_have_value("taken")
    assert not writes, writes
    save.click()
    change.click()
    expect(page.locator("p[role=alert]")).to_contain_text("That username is taken")
    expect(username).to_have_value("taken")
    username.fill("devi")
    save.click()
    expect(dialog).to_contain_text("devi-lestari-4f2a to devi")
    change.click()
    expect(page.get_by_text("Saved.", exact=True)).to_be_visible()
    page.get_by_label("Display name").fill("Devi L")
    save.click()
    expect(dialog).to_have_count(0)
    expect(save).to_be_disabled()
    assert writes == [("PATCH", "/v1/engine/me", {"username": "taken"}), ("PATCH", "/v1/engine/me", {"username": "devi"}), ("POST", "/api/auth/update-user", {"name": "Devi L"})], writes

    # A picture: uploaded as PNG, shown, removed.
    page.get_by_label("Choose a picture").set_input_files({"name": "me.png", "mimeType": "image/png", "buffer": PNG})
    expect(page.locator("main img[src*='/v1/engine/me/avatar']")).to_be_visible()
    shot("account-general")
    page.get_by_role("button", name="Remove", exact=True).click()
    expect(page.get_by_role("button", name="Upload", exact=True)).to_be_visible()
    page.get_by_label("Choose a picture").set_input_files({"name": "x.png", "mimeType": "image/png", "buffer": b"not a picture"})
    expect(page.get_by_text("isn’t a picture", exact=False).first).to_be_visible()
    assert [w[0] for w in writes[3:]] == ["PUT", "DELETE"], writes[3:]
    for path, title in (("/account/security", "Security"), ("/account/devices", "Devices")):
        page.goto(origin + path)
        heading(title)
        shot("account-" + title.lower())

    # An id and an earlier slug both end on the slug in use, with the rest of the address kept.
    for ref in (OID, "nusantara-old"):
        page.goto(origin + f"/orgs/{ref}/settings?from=mail#kept")
        expect(page).to_have_url(origin + "/orgs/nusantara/settings?from=mail#kept")
        heading("General")

    # Only the record's own part of the address changes, also when a slug is a word the console uses.
    me["orgs"][0]["aliases"].append("orgs")
    page.goto(origin + "/orgs/orgs/settings")
    expect(page).to_have_url(origin + "/orgs/nusantara/settings")

    # An owner changes the name; the slug is only shown.
    writes.clear()
    expect(page.locator("#org-slug")).to_have_count(0)
    assert page.get_by_label("Name", exact=True).is_enabled(), "organization:update should enable Name"
    page.get_by_label("Name", exact=True).fill("Nusantara")
    save.click()
    expect(save).to_be_disabled()
    assert writes == [("POST", "/api/auth/organization/update", {"organizationId": OID, "data": {"name": "Nusantara"}})], writes
    shot("org-general")

    # A plain member reads it.
    me["orgs"][0]["role"] = "member"
    page.goto(origin + "/orgs/nusantara/settings")
    expect(page.get_by_label("Name", exact=True)).to_be_disabled()
    expect(save).to_have_count(0)
    expect(page.get_by_role("button", name="Upload", exact=True)).to_have_count(0)

    me["orgs"][0].update(role="editor", may=["organization:update"])
    page.goto(origin + "/orgs/nusantara/settings")
    heading("General")
    assert page.get_by_label("Name", exact=True).is_enabled(), "organization:update should enable Name"
    expect(page.get_by_role("button", name="Upload", exact=True)).to_be_visible()
    expect(page.locator("#org-slug")).to_have_count(0)
    writes.clear()
    page.get_by_label("Name", exact=True).fill("Nusantara Baru")
    save.click()
    expect(save).to_be_disabled()
    assert writes == [("POST", "/api/auth/organization/update", {"organizationId": OID, "data": {"name": "Nusantara Baru"}})], writes
    me["orgs"][0].pop("may")

    # An instance admin changes the slug too, and the address follows it.
    me["orgs"][0]["role"] = "owner"
    me.update(orgRead=True, orgManage=True, userRead=True, platformRead=True)
    page.goto(origin + "/orgs/nusantara/settings")
    writes.clear()
    taken["slug"] = True
    page.locator("#org-slug").fill("cendana")
    save.click()
    expect(page.locator("p[role=alert]")).to_contain_text("used it before")
    taken["slug"] = False
    page.locator("#org-slug").fill("nusantara-energi")
    shot("org-general-instance-admin")
    save.click()
    expect(page).to_have_url(origin + "/orgs/nusantara-energi/settings")
    assert writes[-1] == ("PATCH", f"/v1/engine/orgs/{OID}", {"slug": "nusantara-energi"}), writes

    # Somebody else's organization and people, by id or by an old slug.
    for start, end, title in ((f"/orgs/{OUTSIDE}/overview", "/orgs/cendana/overview", None), ("/system/organizations/cendana-old", "/system/organizations/cendana", "Cendana Partners"),
                              (f"/system/organizations/{OUTSIDE}/apps", "/system/organizations/cendana/apps", "Apps and features"), (f"/system/users/{UID}", "/system/users/devi-lestari-4f2a", "Devi Lestari")):
        page.goto(origin + start)
        expect(page).to_have_url(origin + end)
        if title:
            heading(title)
    # While the organization behind an address is read, the page says so.
    held, reads = [], f"**/v1/engine/orgs/{OUTSIDE}"
    page.route(reads, lambda r: held.append(r))
    page.goto(origin + f"/system/organizations/{OUTSIDE}/apps")
    expect(page.get_by_text("Loading organization…", exact=True)).to_be_visible()
    page.unroute(reads)
    for r in held:
        directory(r)
    heading("Apps and features")
    page.goto(origin + "/orgs/nobody/overview")
    expect(page).to_have_url(origin + "/orgs/nobody/overview")
    assert not errors, errors
    context.close()
    print(f"PASS settings {width}px {theme}")


if OUT:
    os.makedirs(OUT, exist_ok=True)
with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=str(DIST))) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw, pw.chromium.launch() as browser:
        for size, look in ((1280, "light"), (1280, "dark"), (390, "light")):
            run(browser, f"http://127.0.0.1:{server.server_port}", size, look)
    server.shutdown()
