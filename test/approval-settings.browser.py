"""Approval Settings page against the built SPA with synthetic HTTP fixtures (contract/designs/mcp-gateway.md, P11 to P16).

Each app has Reads and Changes, each with its number. Each action has a radio group of three (Always allow, Always ask, Blocked);
each group has three buttons, the one every action in the group shows is pressed, and "Mixed" when they differ. What every control
shows, "Not saved" at an action and the group's summary come from `decide(applyChanges(rows, draft))` for the actions the app named
now, and from the stored setting otherwise (never a default). The address says which app is open: `?app=X` opens X, without it a
wide screen goes to the first app's address and a phone with several apps shows the list. The editor is keyed by the app and
freezes what the person started from (the rows, their version, the app's list) at the first change, so a refresh cannot move the
ground under a draft; `from` and `version` come from that frozen copy, so the body changes only when the person changes something.
The fixture decides nothing by itself: every answer is scripted in the test with the exact body of the request it answers (refusals
too), a save nobody scripted or a body that differs fails loudly, and every case must use all of its scripted answers. A stricter
save goes out with no proof, a looser one asks; a confirmation counts for exactly the body it was opened for, and the editor keeps
sending the rows, the version and the app's list it started from after the page has read newer ones. `setting_changed` saves nothing,
reads both lists again and drops the draft; when that list no longer holds the app the page says so and goes to the app that is
left. Leaving the page or changing `?app=` with unsaved changes asks. Set AUTH_SCREENSHOTS=<dir> for 1440 and 390 captures, light
and dark; `confirm`, `changed`, `gone` and `group` are taken from the window, the rest of the page."""
import copy
import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63304e3b0300023501668a9244320000000049454e44ae426082")
EMAIL = "sari.wijaya@noovoleum.example"


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
shots = os.environ.get("AUTH_SCREENSHOTS")
if shots:
    Path(shots).mkdir(parents=True, exist_ok=True)

# Warden's actions, in its own order: fourteen reads, then two changes that ask and one that always asks.
READS = [{"tool": "list_tickets", "title": "List tickets", "kind": "reads"}, {"tool": "get_ticket", "title": "Get ticket", "kind": "reads"}] + [
    {"tool": f"read_{n:02}", "title": f"Read record {n}", "kind": "reads"} for n in range(1, 13)]
READ_TITLES = ["List tickets", "Get ticket"] + [f"Read record {n}" for n in range(1, 13)]
WARDEN = READS + [{"tool": "close_ticket", "title": "Close ticket", "kind": "asks"}, {"tool": "rename_ticket", "title": "Rename ticket", "kind": "asks"},
                  {"tool": "delete_ticket", "title": "Delete ticket", "kind": "always"}]
AUTH = [{"tool": "apps_list", "title": "List the applications registered in Noovoleum Auth.", "kind": "reads"},
        {"tool": "app_register", "title": "Register an application.", "kind": "always"}]
SHOWN_READS = ["list_tickets", "get_ticket"] + [f"read_{n:02}" for n in range(1, 13)]


def R(tool, reads, setting):
    return {"tool": tool, "reads": reads, "setting": setting}


with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
            for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
                phone = width < 800
                context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
                page = context.new_page()
                page.set_default_timeout(15000)  # a shared build machine: a render after a reload can take a few seconds
                page.add_init_script(f"localStorage.theme = {json.dumps(theme)}")
                page.add_init_script("""PublicKeyCredential.parseRequestOptionsFromJSON = (o) => o
                    navigator.credentials.get = async ({ publicKey }) => ({ toJSON: () => ({ id: 'key-1', challenge: publicKey.challenge }) })""")
                errors, saves, posts, asked, gets = [], [], [], [], []
                asks: dict = {"apps": [{"app": "warden", "name": "Warden", "version": "v1", "choices": []}],
                              "tools": {"warden": {"connected": True, "error": None, "tools": WARDEN}}, "plan": [], "down": False, "post": 0}
                hold = {"on": False, "held": [], "put": False, "put_held": [], "get": False, "get_held": []}
                org_fx = {"data": {}, "saves": [], "posts": [], "gets": [], "calls": []}
                me: dict = {}

                def as_me(orgs=None, **extra):
                    me.clear()
                    me.update({"user": {"id": "sari", "name": "Sari Wijaya", "email": EMAIL, "platformAdmin": False}, "passkey": True, "pin": True,
                               "orgs": [{"id": "noovoleum", "slug": "noovoleum", "name": "Noovoleum", "role": "member", "permissions": []}]})
                    me.update(extra)
                    if orgs is not None:
                        me["orgs"] = orgs
                as_me()

                def org_row(org, name, role="owner", eligible=True, pinned=False):
                    return {"id": org, "slug": org, "name": name, "role": role, "eligible": eligible, "pinned": pinned, "permissions": []}

                def L(org, name, choices, covers=None, can_manage=True):
                    return {"orgId": org, "name": name, "covers": copy.deepcopy(covers if covers is not None else [org]), "canManage": can_manage, "choices": copy.deepcopy(choices)}

                page.on("pageerror", lambda e: (errors.append(str(e)), print("PAGEERROR", str(e)[:400], flush=True)))
                page.route("**/v1/me", lambda r: r.fulfill(json=me))
                page.route("**/v1/meta", lambda r: r.fulfill(json={"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "ssoProvider": "authentik",
                                                                    "emailCode": True, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000}))
                page.route("**/v1/setup", lambda r: r.fulfill(status=404, json={"code": "not_found"}))
                page.route("**/v1/me/apps", lambda r: r.fulfill(json=[]))
                page.route("**/v1/me/apps/overview", lambda r: r.fulfill(json=[]))
                page.route("**/v1/mcp/proposals", lambda r: r.fulfill(json=[]))
                page.route("**/v1/step-up/passkey", lambda r: (asked.append(r.request.post_data), r.fulfill(json={"challenge": "challenge-1", "allowCredentials": []})))
                # The uploaded icon for Warden; every other app has none and shows its shared mark.
                page.route("**/v1/engine/apps/*/icon", lambda r: r.fulfill(status=200, content_type="image/png", body=PNG)
                           if "/apps/warden/icon" in r.request.url else r.fulfill(status=404, json={"code": "not_found"}))

                def tools_of(slug):
                    return asks["tools"].get(slug, {"connected": True, "error": None, "tools": []})

                def choose(r):
                    """The server's side without its rules: every answer is scripted in the test; an unscripted save, or a body that is
                    not the one scripted, fails loudly."""
                    slug = urlsplit(r.request.url).path.split("/")[-1]
                    if r.request.method == "POST":
                        posts.append(slug)
                        if hold["on"]:
                            hold["held"].append((r, slug))
                            return
                        return r.fulfill(status=asks["post"], json={"code": "unavailable"}) if asks["post"] else r.fulfill(json=tools_of(slug))
                    row = next((x for x in asks["apps"] if x["app"] == slug), None)
                    if hold["put"]:
                        hold["put_held"].append(r)
                        return
                    if row is None:
                        return r.fulfill(status=404, json={"code": "not_found"})
                    body = r.request.post_data_json
                    saves.append((slug, body))
                    if not asks["plan"]:
                        print("UNSCRIPTED PUT", slug, json.dumps(body), flush=True)
                        errors.append(f"unscripted PUT {slug}")
                        return r.fulfill(status=500, json={"code": "fixture_unscripted"})
                    step = asks["plan"].pop(0)
                    if "body" not in step or ("app" in step and step["app"] != slug) or body != step["body"]:
                        print("BODY MISMATCH", slug, json.dumps(body), "!=", json.dumps(step["body"]), flush=True)
                        errors.append(f"wrong body for {slug}")
                        return r.fulfill(status=400, json={"code": "invalid_request"})
                    if "then" in step:
                        row["choices"] = [dict(x) for x in step["then"]]  # another person's save lands while this one is answered
                        row["version"] = step.get("then_version", row["version"])
                    if "then_apps" in step:
                        asks["apps"] = copy.deepcopy(step["then_apps"])
                    if step.get("status", 200) != 200:
                        return r.fulfill(status=step["status"], json={"code": step["code"]})
                    row["choices"] = [dict(x) for x in step["choices"]]
                    row["version"] = step["version"]
                    r.fulfill(json={"ok": True, "choices": row["choices"], "version": row["version"]})

                def list_asks(r):
                    gets.append(1)
                    if hold["get"]:
                        hold["get_held"].append(r)
                        return
                    return r.fulfill(status=503, json={"code": "unavailable"}) if asks["down"] else r.fulfill(json=asks["apps"])
                page.route("**/v1/mcp/asks", list_asks)
                page.route("**/v1/mcp/asks/*", choose)

                def org_fixture(org):
                    return org_fx["data"].setdefault(org, {"apps": [], "tools": {}, "plan": [], "get_status": 200, "post": 0})

                def org_state(org, choices=None, tools=None, plan=None, apps=None, version="v1", slug="warden", get_status=200, post=0, post_code="unavailable"):
                    """The organization's own answer: its apps, the app's list and the scripted saves for one case."""
                    d = org_fixture(org)
                    d["apps"] = copy.deepcopy(apps) if apps is not None else [{"app": slug, "name": "Auth" if slug == "auth" else "Warden", "version": version, "choices": copy.deepcopy(choices or [])}]
                    d["tools"] = {slug: copy.deepcopy(tools) if tools is not None else {"connected": True, "error": None, "tools": AUTH if slug == "auth" else WARDEN}}
                    d["plan"], d["get_status"], d["post"], d["post_code"] = copy.deepcopy(list(plan or [])), get_status, post, post_code
                    return d

                def org_choose(r):
                    parts = urlsplit(r.request.url).path.split("/")
                    org, slug = parts[4], parts[5] if len(parts) > 5 else ""
                    org_fx["calls"].append((r.request.method, org))
                    d = org_fixture(org)
                    if r.request.method == "GET":
                        org_fx["gets"].append(org)
                        return r.fulfill(status=d["get_status"], json={"code": "forbidden", "status": d["get_status"]}) if d["get_status"] != 200 else r.fulfill(json=d["apps"])
                    if r.request.method == "POST":
                        org_fx["posts"].append((org, slug))
                        if d["post"]:
                            return r.fulfill(status=d["post"], json={"code": d.get("post_code", "unavailable")})
                        return r.fulfill(json=d["tools"].get(slug, {"connected": True, "error": None, "tools": []}))
                    body = r.request.post_data_json
                    org_fx["saves"].append((org, slug, body))
                    if not d["plan"]:
                        print("UNSCRIPTED ORG PUT", org, slug, json.dumps(body), flush=True)
                        errors.append(f"unscripted org PUT {org}/{slug}")
                        return r.fulfill(status=500, json={"code": "fixture_unscripted"})
                    step = d["plan"].pop(0)
                    if "body" not in step or body != step["body"]:
                        print("ORG BODY MISMATCH", org, slug, json.dumps(body), "!=", json.dumps(step.get("body")), flush=True)
                        errors.append(f"wrong org body for {org}/{slug}")
                        return r.fulfill(status=400, json={"code": "invalid_request"})
                    if step.get("status", 200) != 200:
                        return r.fulfill(status=step["status"], json={"code": step["code"]})
                    row = next((x for x in d["apps"] if x["app"] == slug), None)
                    if row is None:
                        return r.fulfill(status=404, json={"code": "not_found"})
                    row["choices"] = [dict(x) for x in step["choices"]]
                    row["version"] = step["version"]
                    return r.fulfill(json={"ok": True, "choices": row["choices"], "version": row["version"]})
                page.route(re.compile(r"/v1/mcp/limits/"), org_choose)

                def state(choices, tools=None, plan=None, down=False, apps=None, slug="warden", version="v1", post=0, limits=None, orgs=None):
                    """A fresh copy of the data for one step: saved rows, the app's list and the scripted answers. Every scripted answer
                    names the exact body of the request it answers, and the case before must have used all of its own."""
                    assert not asks["plan"], ("the case before left scripted answers", asks["plan"])
                    for d in org_fx["data"].values():
                        assert not d["plan"], ("the org case before left scripted answers", d["plan"])
                    for step in plan or []:
                        assert "body" in step, ("a scripted answer has no body", step)
                    row = {"app": slug, "name": "Auth" if slug == "auth" else "Warden", "version": version, "choices": copy.deepcopy(choices)}
                    if limits is not None:
                        row["limits"] = copy.deepcopy(limits)
                        row["orgs"] = copy.deepcopy(orgs) if orgs is not None else sorted({x for l in limits for x in [l["orgId"], *l["covers"]]})
                    asks["apps"] = copy.deepcopy(apps) if apps is not None else [row]
                    asks["tools"][slug] = copy.deepcopy(tools) if tools is not None else {"connected": True, "error": None, "tools": AUTH if slug == "auth" else WARDEN}
                    asks["plan"], asks["down"], asks["post"], hold["on"], hold["put"], hold["get"] = list(plan or []), down, post, False, False, False
                    hold["held"].clear()
                    hold["put_held"].clear()
                    hold["get_held"].clear()
                    org_fx["data"].clear(); org_fx["saves"].clear(); org_fx["posts"].clear(); org_fx["gets"].clear(); org_fx["calls"].clear()
                    as_me()

                def shot(name, full=True):
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
                    if phone:
                        for el in [*page.get_by_role("main").get_by_role("button").all(), *page.get_by_role("main").get_by_role("radio").all()]:
                            assert el.bounding_box()["height"] >= 44, (name, el.get_attribute("aria-label"), el.bounding_box())
                    if shots:
                        page.screenshot(path=f"{shots}/approval-settings-{name}-{width}-{theme}.png", full_page=full, animations="disabled")

                def sent(start, *bodies, slug="warden"):
                    """The whole sequence of (app, body) sent since `start`."""
                    assert saves[start:] == [(slug, b) for b in bodies], saves[start:]

                def reread(before):
                    """Waits for the page to have read the settings again (it does so at once after a refusal)."""
                    for _ in range(100):
                        if len(gets) > before:
                            break
                        page.wait_for_timeout(50)
                    assert len(gets) > before, "the page did not read the settings again"
                    page.wait_for_timeout(150)

                def app(name="Warden"):
                    return page.get_by_role("article", name=name)

                def rg(scope, name):
                    return scope.get_by_role("radiogroup", name=name, exact=True)

                def radio(scope, name, word):
                    return rg(scope, name).get_by_role("radio", name=word, exact=True)

                def checked(scope, name, word):
                    expect(radio(scope, name, word)).to_have_attribute("aria-checked", "true")

                def group(scope, name, word):
                    return scope.get_by_role("group", name=name, exact=True).get_by_role("button", name=word, exact=True)

                def pressed(scope, name, word):
                    expect(group(scope, name, word)).to_have_attribute("aria-pressed", "true")

                def save_btn(scope=None):
                    return (scope or page).get_by_role("button", name="Save", exact=True)

                def titles(scope, region):
                    return [li.locator("span").first.inner_text() for li in scope.get_by_role("region", name=region).get_by_role("listitem").all()]

                def closed(scope, what="Confirm with passkey"):
                    """Waits for the confirmation to go: while a confirmed save is in flight the bar is hidden, so only this says it landed."""
                    expect(scope.get_by_role("button", name=what, exact=True)).to_have_count(0)

                def clean(scope):
                    expect(scope.get_by_text("not saved")).to_have_count(0)
                    expect(scope.get_by_role("button", name="Save", exact=True)).to_have_count(0)
                    expect(scope.get_by_text("Confirm with passkey")).to_have_count(0)

                def refused():  # the only alert in the page, whether or not the app is still in the list (the UI library keeps an empty one outside)
                    expect(page.get_by_role("main").get_by_role("alert")).to_have_text("Nothing was saved: the settings or the actions of Warden changed meanwhile. Check them and choose again.")

                def two_apps():
                    return [{"app": "warden", "name": "Warden", "version": "v1", "choices": [R("close_ticket", False, "block")]},
                            {"app": "field", "name": "Field \u202ework", "version": "v1", "choices": []}]

                def reload():
                    """A fresh load of the page, once its own reads are answered: on a shared box a render can take seconds."""
                    page.reload(wait_until="networkidle")

                def open_app(slug="warden"):
                    page.goto(origin + f"/approvals/settings?app={slug}", wait_until="networkidle")

                def open_org(org="north", slug="warden", side="organization"):
                    qs = ([f"app={slug}"] if slug else []) + ([f"side={side}"] if side else []) + ([f"org={org}"] if org else [])
                    page.goto(origin + "/approvals/settings" + ("?" + "&".join(qs) if qs else ""), wait_until="networkidle")

                def params():
                    return {k: v[0] for k, v in parse_qs(urlsplit(page.url).query).items()}

                def switch_org(name):
                    btn = page.get_by_role("banner").get_by_role("button", name=re.compile("^Switch organization"))
                    if phone and btn.count() == 0:
                        page.get_by_role("button", name="Toggle sidebar", exact=True).click()
                        btn = page.get_by_role("dialog", name="Sidebar").get_by_role("button", name=re.compile("^Switch organization"))
                    btn.first.click()
                    page.get_by_role("option", name=re.compile(f"^{re.escape(name)}")).click()

                def side_btn(name):
                    return page.get_by_role("main").get_by_role("button", name=name, exact=True)

                # 1. The page: reads and changes apart with their numbers, the app's own order in both groups, three choices for
                #    every action, the lock on what always asks, the group controls pressed where every action agrees.
                state([])
                open_app()
                warden = app()
                expect(warden.get_by_role("heading", name="Warden")).to_be_visible()
                expect(page.get_by_role("navigation", name="Approvals pages").locator("[aria-current=page]")).to_have_text("Approval Settings")
                expect(warden.locator("img").first).to_have_attribute("src", "/v1/engine/apps/warden/icon")
                expect(warden.get_by_role("region", name="Reads").locator("h3 + span")).to_have_text(str(len(READS)))
                expect(warden.get_by_role("region", name="Changes").locator("h3 + span")).to_have_text("3")
                assert titles(warden, "Reads") == READ_TITLES, titles(warden, "Reads")
                assert titles(warden, "Changes") == ["Close ticket", "Rename ticket", "Delete ticket"], titles(warden, "Changes")
                expect(warden.get_by_text("Always ask: you approve each time")).to_be_visible()
                expect(warden.get_by_text("Ask and block for a whole group also hold for actions the app adds later.")).to_have_count(1)
                checked(warden, "List tickets", "Always allow")
                checked(warden, "Close ticket", "Always ask")
                checked(warden, "Delete ticket", "Always ask")
                expect(radio(warden, "Delete ticket", "Always allow")).to_be_disabled()
                expect(warden.get_by_text("Always asks", exact=True)).to_have_count(1)
                pressed(warden, "All reads", "Always allow")
                pressed(warden, "All changes", "Always ask")
                expect(save_btn()).to_have_count(0)
                shot("list")

                # 2. Stricter saves go out at once, with no proof, in the order they were pressed, with the version they were read
                #    at; arrow keys move and choose inside a radio group; the list is read again after every save.
                rg(warden, "Close ticket").get_by_role("radio", name="Always ask", exact=True).focus()
                page.keyboard.press("ArrowRight")
                checked(warden, "Close ticket", "Blocked")
                page.keyboard.press("ArrowLeft")
                checked(warden, "Close ticket", "Always ask")
                radio(warden, "Close ticket", "Blocked").click()
                radio(warden, "List tickets", "Always ask").click()
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_be_visible()
                shot("unsaved")
                two = [{"tool": "close_ticket", "reads": False, "from": None, "to": "block"}, {"tool": "list_tickets", "reads": True, "from": None, "to": "ask"}]
                asks["plan"] = [{"body": {"changes": two, "version": "v1"}, "choices": [R("close_ticket", False, "block"), R("list_tickets", True, "ask")], "version": "v2"}]
                asked.clear(); posts.clear()
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                clean(warden)
                checked(warden, "Close ticket", "Blocked")
                checked(warden, "List tickets", "Always ask")
                assert asked == [] and saves[-1] == ("warden", {"changes": two, "version": "v1"}), (asked, saves[-1])
                assert posts == ["warden"], posts

                # 3. A reversed choice is no change at all, and nothing is sent.
                before = len(saves)
                radio(warden, "Rename ticket", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                radio(warden, "Rename ticket", "Always ask").click()
                expect(save_btn(warden)).to_have_count(0)
                assert len(saves) == before

                # 4. A group set to allow names what it allows and, apart, what always asks beside it (`always`, never allowed).
                #    The list is fixed when it is pressed; every action it changes is marked; the group still reads Mixed while the
                #    always-ask action asks, and the Mixed text is the button group's own description.
                state([])
                reload()
                warden = app()
                group(warden, "All changes", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_have_count(2)
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()
                described = warden.get_by_role("group", name="All changes").get_attribute("aria-describedby")
                assert described and page.locator(f"[id='{described}']").inner_text() == "Mixed", described
                expect(group(warden, "All changes", "Always allow")).to_have_attribute("aria-pressed", "false")
                checked(warden, "Delete ticket", "Always ask")
                expect(radio(warden, "Rename ticket", "Blocked")).to_be_disabled()  # the group choice holds the singles of its group
                shot("group", full=False)
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "allow", "shown": ["close_ticket", "rename_ticket"], "always": ["delete_ticket"]}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "allow"), R("rename_ticket", False, "allow")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Close ticket", "Always allow")
                checked(warden, "Delete ticket", "Always ask")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()

                # 5. A group to block: its rule is stored and the group says so; a stored rule shows before anything is changed.
                state([R("", True, "ask"), R("list_tickets", True, "allow")])
                reload()
                warden = app()
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Always ask")).to_be_visible()
                expect(warden.get_by_role("region", name="Reads").get_by_text("Mixed")).to_be_visible()
                checked(warden, "List tickets", "Always allow")
                group(warden, "All reads", "Blocked").click()
                pressed(warden, "All reads", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Blocked")).to_be_visible()
                checked(warden, "List tickets", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Not saved")).to_have_count(len(READS))
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": True, "from": "ask", "to": "block"}], "version": "v1"}, "choices": [R("", True, "block")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Get ticket", "Blocked")
                expect(warden.get_by_role("region", name="Reads").get_by_text("Actions added later: Blocked")).to_be_visible()

                # 6. A stored block of one action: shown as Blocked, lifted only with a confirmation, and the proven body is exact.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                shot("block")
                radio(warden, "Close ticket", "Always ask").click()
                lifted = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                proven = {**lifted, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": lifted, "status": 403, "code": "step_up_required"}, {"body": proven, "choices": [R("close_ticket", False, "ask")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                assert saves[-1] == ("warden", lifted), saves[-1]  # no proof yet
                expect(warden.get_by_role("button", name="Use an emailed code")).to_have_count(0)
                expect(save_btn(warden)).to_have_count(0)
                shot("confirm", full=False)
                asked.clear()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Always ask")
                assert asked == [None], asked  # the challenge carries nothing: it is bound to no list
                sent(start, lifted, proven)

                # 7. A PIN the server will not take for this switches the confirmation to the strong form; the passkey goes through.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                asked7 = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                pin7 = {**asked7, "method": "pin", "code": "481207"}
                strong = {**asked7, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": asked7, "status": 403, "code": "step_up_required"}, {"body": pin7, "status": 403, "code": "step_up_strong_required"},
                                {"body": strong, "choices": [R("close_ticket", False, "allow")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Use your PIN", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Use your PIN", exact=True).click()
                warden.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(warden.get_by_role("alert")).to_have_text("This needs a passkey or an authenticator.")
                expect(warden.get_by_role("button", name="Use your PIN", exact=True)).to_have_count(0)
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Always allow")
                sent(start, asked7, pin7, strong)

                # 8. A PIN that is accepted goes through with the right body.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                plain8 = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                pinned = {**plain8, "method": "pin", "code": "481207"}
                asks["plan"] = [{"body": plain8, "status": 403, "code": "step_up_required"}, {"body": pinned, "choices": [R("close_ticket", False, "allow")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                warden.get_by_role("button", name="Use your PIN", exact=True).click()
                warden.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(warden.get_by_label("Enter your PIN", exact=True)).to_have_count(0)
                clean(warden)
                checked(warden, "Close ticket", "Always allow")
                sent(start, plain8, pinned)

                # 9. The editor keeps the rows it started from: the page reads the rows that changed while the confirmation is open,
                #     and still draws the frozen ones and sends the frozen `from` and version; the server refuses the old version,
                #     nothing is saved and the draft goes.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                frozen = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                proven = {**frozen, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": frozen, "status": 403, "code": "step_up_required", "then": [R("close_ticket", False, "allow")], "then_version": "v2"}]
                start, reads = len(saves), len(gets)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                reread(reads)  # the page has the new rows (Close allowed) and still draws the frozen ones: the mark is on the draft
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_be_visible()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                asks["plan"] = [{"body": proven, "status": 409, "code": "setting_changed"}]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                refused()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Close ticket", "Always allow")
                shot("changed", full=False)
                sent(start, frozen, proven)

                # 10. A block set in another tab while the confirmation is open: the page reads it, keeps drawing the frozen rows
                #     (Rename ticket still asks there) and sends the frozen version; the server refuses it and nothing is saved.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                frozen = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                proven = {**frozen, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": frozen, "status": 403, "code": "step_up_required",
                                 "then": [R("close_ticket", False, "block"), R("rename_ticket", False, "block")], "then_version": "v2"}]
                start, reads = len(saves), len(gets)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                reread(reads)  # the other tab's block is in the page now, and the editor still shows the rows it started from
                checked(warden, "Rename ticket", "Always ask")
                asks["plan"] = [{"body": proven, "status": 409, "code": "setting_changed"}]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                refused()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "Rename ticket", "Blocked")
                sent(start, frozen, proven)

                # 11. A new action under a blocked group while the confirmation is open: the group allow names only what the page
                #     showed, in both submissions, so the server refuses it rather than lifting the block in silence. The open
                #     editor keeps its list; after the refusal the page reads it again, shows the new action blocked, and the next
                #     group allow, which names it, goes through.
                state([R("", False, "block")], tools={"connected": True, "error": None, "tools": READS + [WARDEN[-2]]})
                reload()
                warden = app()
                group(warden, "All changes", "Always allow").click()
                first = {"changes": [{"tool": "", "reads": False, "from": "block", "to": "allow", "shown": ["rename_ticket"], "always": []}], "version": "v1"}
                proven = {**first, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": first, "status": 403, "code": "step_up_required"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                asks["tools"]["warden"] = {"connected": True, "error": None, "tools": WARDEN}  # Close ticket appears under the block
                asks["plan"] = [{"body": proven, "status": 409, "code": "setting_changed"}]
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                refused()
                expect(save_btn(warden)).to_have_count(0)
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(3)
                assert titles(warden, "Changes") == ["Close ticket", "Rename ticket", "Delete ticket"], titles(warden, "Changes")
                checked(warden, "Close ticket", "Blocked")
                sent(start, first, proven)
                # The person chooses again on the list they see now: every action of the group is named, and that save goes through.
                group(warden, "All changes", "Always allow").click()
                again = {"changes": [{"tool": "", "reads": False, "from": "block", "to": "allow", "shown": ["close_ticket", "rename_ticket"], "always": ["delete_ticket"]}], "version": "v1"}
                provenAgain = {**again, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": again, "status": 403, "code": "step_up_required"},
                                {"body": provenAgain, "choices": [R("close_ticket", False, "allow"), R("rename_ticket", False, "allow")], "version": "v2"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Always allow")
                sent(start, first, proven, again, provenAgain)

                # 12. An app that did not answer after the proof: nothing saved, the draft stays, and the same batch is retried
                #     with a PIN.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                retry = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                with_pin = {**retry, "method": "pin", "code": "481207"}
                asks["plan"] = [{"body": retry, "status": 403, "code": "step_up_required"}, {"body": with_pin, "status": 409, "code": "app_not_connected"},
                                {"body": with_pin, "choices": [R("close_ticket", False, "allow")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                warden.get_by_role("button", name="Use your PIN", exact=True).click()
                warden.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(warden.get_by_role("alert")).to_have_text("Allowing can’t be saved: no agent is connected to Warden. Asking and blocking can be saved.")
                expect(warden.get_by_label("Enter your PIN", exact=True)).to_be_visible()  # the confirmation is still open for the same body
                expect(warden.get_by_text("change not saved")).to_have_count(0)  # the bar is hidden while the confirmation is open
                warden.get_by_label("Enter your PIN", exact=True).fill("")
                warden.get_by_label("Enter your PIN", exact=True).fill("481207")
                expect(warden.get_by_label("Enter your PIN", exact=True)).to_have_count(0)
                clean(warden)
                checked(warden, "Close ticket", "Always allow")
                sent(start, retry, with_pin, with_pin)

                # 13. A proven save carries every change, in the order they were pressed.
                state([R("close_ticket", False, "block"), R("rename_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Rename ticket", "Always ask").click()
                radio(warden, "Close ticket", "Always ask").click()
                both = [{"tool": "rename_ticket", "reads": False, "from": "block", "to": "ask"}, {"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}]
                frozen = {"changes": both, "version": "v1"}
                proven = {**frozen, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": frozen, "status": 403, "code": "step_up_required"}, {"body": proven, "choices": [R("rename_ticket", False, "ask"), R("close_ticket", False, "ask")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Rename ticket", "Always ask")
                checked(warden, "Close ticket", "Always ask")
                sent(start, frozen, proven)

                # 14. A single in one group and a group in the other go out together, in the order they were pressed; a group choice
                #     replaces the drafts of the single actions in its own group, and that group choice is what is saved.
                state([])
                reload()
                warden = app()
                radio(warden, "Rename ticket", "Always allow").click()
                group(warden, "All reads", "Always ask").click()
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                expect(radio(warden, "List tickets", "Blocked")).to_be_disabled()
                both = {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "allow"}, {"tool": "", "reads": True, "from": None, "to": "ask"}], "version": "v1"}
                asks["plan"] = [{"body": both, "choices": [R("", True, "ask"), R("rename_ticket", False, "allow")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "List tickets", "Always ask")
                checked(warden, "Rename ticket", "Always allow")
                radio(warden, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                group(warden, "All changes", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()  # the single choice was replaced, not added
                checked(warden, "Close ticket", "Always ask")
                expect(radio(warden, "Close ticket", "Blocked")).to_be_disabled()
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "ask"}], "version": "v2"},
                                 "choices": [R("", True, "ask"), R("", False, "ask")], "version": "v3"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Rename ticket", "Always ask")  # the group's allow is gone with the group's rule

                # 15. A block in Reads on an action that moved to Changes is not named by a group allow to allow: it stays, and
                #     the action still shows Blocked.
                state([R("close_ticket", True, "block")])
                reload()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                group(warden, "All reads", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                checked(warden, "Close ticket", "Blocked")
                shot("moved-block")
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": True, "from": None, "to": "allow", "shown": SHOWN_READS, "always": []}], "version": "v1"},
                                 "choices": [*[R(t, True, "allow") for t in SHOWN_READS], R("close_ticket", True, "block")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Close ticket", "Blocked")
                checked(warden, "List tickets", "Always allow")

                # 16. An action the app does not name now is never given a default: a stored allow shows Always allow, and after a
                #     group allow dropped that allow it shows "Not set", not Always allow.
                state([R("old_block", False, "allow"), R("rename_ticket", False, "ask")], tools={"connected": True, "error": None, "tools": [WARDEN[-2]]})
                reload()
                warden = app()
                checked(warden, "old_block", "Always allow")
                expect(radio(warden, "old_block", "Always allow")).to_be_disabled()
                group(warden, "All changes", "Always allow").click()
                expect(warden.get_by_text("Not set")).to_be_visible()
                expect(radio(warden, "old_block", "Always allow")).to_have_attribute("aria-checked", "false")
                shot("not-set")
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "allow", "shown": ["rename_ticket"], "always": []}], "version": "v1"},
                                 "choices": [R("rename_ticket", False, "allow")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Rename ticket", "Always allow")

                # 17. A failed read: the app's old list is not used, only stored choices are listed, and none is given a default.
                #     The first change keeps that answer as it was: the page still says the app did not answer.
                state([R("close_ticket", False, "block")], tools={"connected": True, "error": "app_timeout", "tools": []})
                reload()
                warden = app()
                expect(warden.get_by_text("Warden didn’t answer, so some actions may be missing.")).to_be_visible()
                checked(warden, "close_ticket", "Blocked")
                expect(radio(warden, "close_ticket", "Always allow")).to_have_attribute("aria-checked", "false")
                expect(radio(warden, "close_ticket", "Always allow")).to_be_disabled()
                expect(radio(warden, "close_ticket", "Always ask")).to_be_enabled()  # a stored choice can still be made stricter
                expect(warden.get_by_role("button", name="Try again")).to_be_enabled()
                shot("no-answer")
                radio(warden, "close_ticket", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(warden.get_by_text("Warden didn’t answer, so some actions may be missing.")).to_be_visible()
                expect(warden.get_by_text("Connect an agent to Warden to see its actions. A saved choice can still be made stricter.")).to_have_count(0)
                expect(warden.get_by_role("button", name="Try again")).to_be_disabled()

                # 18. A warm list read that fails after a save with HTTP 503, so the tools the page had are still in its cache: they
                #     are not used, only stored choices are listed, Allow is off, and the save that was made stands. A stricter save
                #     after that still goes out with the version the page holds, and the page is clean afterwards.
                state([R("close_ticket", False, "ask")])
                reload()
                warden = app()
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(3)
                checked(warden, "Close ticket", "Always ask")
                asks["post"] = 503  # the read after the save fails
                asks["plan"] = [{"body": {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "block"}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "ask"), R("rename_ticket", False, "block")], "version": "v2"}]
                radio(warden, "Rename ticket", "Blocked").click()
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                expect(warden.get_by_text("Warden didn’t answer, so some actions may be missing.")).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(2)
                assert titles(warden, "Changes") == ["close_ticket", "rename_ticket"], titles(warden, "Changes")
                expect(warden.get_by_text("Delete ticket")).to_have_count(0)
                checked(warden, "close_ticket", "Always ask")
                checked(warden, "rename_ticket", "Blocked")
                expect(radio(warden, "close_ticket", "Always allow")).to_be_disabled()
                expect(radio(warden, "close_ticket", "Always ask")).to_be_enabled()
                clean(warden)
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "block"}], "version": "v2"},
                                 "choices": [R("close_ticket", False, "block"), R("rename_ticket", False, "block")], "version": "v3"}]
                radio(warden, "close_ticket", "Blocked").click()
                save_btn(warden).click()
                expect(save_btn(warden)).to_have_count(0)
                checked(warden, "close_ticket", "Blocked")
                clean(warden)

                # 19. A disconnected app: no actions are invented, a stored choice is listed, and Allow is off.
                state([R("close_ticket", False, "block")], tools={"connected": False, "error": None, "tools": []})
                reload()
                warden = app()
                expect(warden.get_by_text("Connect an agent to Warden to see its actions. A saved choice can still be made stricter.")).to_be_visible()
                checked(warden, "close_ticket", "Blocked")
                expect(radio(warden, "close_ticket", "Always allow")).to_be_disabled()
                shot("no-agent")

                # 20. A stored group rule shows without a single action: the buttons mark it, and it can be replaced.
                state([R("", False, "block")], tools={"connected": True, "error": None, "tools": []})
                reload()
                warden = app()
                expect(warden.get_by_role("region", name="Changes").locator("h3 + span")).to_have_text("0")
                pressed(warden, "All changes", "Blocked")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Actions added later: Blocked")).to_be_visible()
                expect(group(warden, "All changes", "Always allow")).to_be_disabled()
                shot("rule-only")
                group(warden, "All changes", "Always ask").click()
                pressed(warden, "All changes", "Always ask")
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}, "choices": [R("", False, "ask")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                pressed(warden, "All changes", "Always ask")

                # 21. The bar stays in view on a long list, also on a phone.
                state([])
                reload()
                warden = app()
                radio(warden, "Read record 12", "Blocked").click()
                expect(save_btn(warden)).to_be_in_viewport()
                expect(warden.get_by_role("button", name="Discard", exact=True)).to_be_in_viewport()
                shot("unsaved-long")
                warden.get_by_role("button", name="Discard", exact=True).click()
                clean(warden)

                # 22. A search narrows both groups, and the group buttons are off while it is typed.
                search = warden.get_by_label("Find an action")
                search.fill("Rename")
                expect(warden.get_by_role("region", name="Reads")).to_have_count(0)
                expect(warden.get_by_role("region", name="Changes").get_by_role("listitem")).to_have_count(1)
                expect(group(warden, "All changes", "Always ask")).to_be_disabled()
                expect(warden.get_by_title("Clear the search to change all of them")).to_be_visible()
                search.fill("nothing like this")
                expect(warden.get_by_text("No action with that name.")).to_be_visible()
                search.fill("")
                expect(warden.get_by_role("region", name="Reads").get_by_role("listitem")).to_have_count(len(READS))

                # 23. Leaving for another app asks; the confirmation is not in the page with that question; Stay keeps the draft;
                #     Discard and leave really discards, and the same app opens clean afterwards.
                state([], apps=two_apps())
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}, "status": 403, "code": "step_up_required"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                away = page.get_by_role("link", name="Apps", exact=True) if phone else page.get_by_role("navigation", name="Apps").get_by_role("link", name="Field ⟨U+202E⟩work")
                away.click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                expect(page.get_by_text("Confirm with passkey")).to_have_count(0)  # not in the page at all, not only hidden by the dialog
                page.get_by_role("button", name="Stay", exact=True).click()
                expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                away.click()
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                if phone:
                    expect(page).to_have_url(origin + "/approvals/settings")
                    expect(page.get_by_role("article")).to_have_count(0)  # the list of apps, no editor
                else:
                    expect(page).to_have_url(origin + "/approvals/settings?app=field")
                page.get_by_role("navigation", name="Apps").get_by_role("link", name="Warden").click()
                expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                warden = app()
                clean(warden)
                checked(warden, "Close ticket", "Blocked")

                # 24. Without ?app=: a wide screen lands on the first app's address, and Back does not come back to it; a phone
                #     with several apps shows the list.
                state([], apps=two_apps())
                page.goto(origin + "/approvals")
                page.get_by_role("navigation", name="Approvals pages").get_by_role("link", name="Approval Settings").click()
                if phone:
                    expect(page).to_have_url(origin + "/approvals/settings")
                    expect(page.get_by_role("article")).to_have_count(0)
                    expect(page.get_by_role("navigation", name="Apps").get_by_role("link")).to_have_count(2)
                    shot("apps")
                    page.get_by_role("navigation", name="Apps").get_by_role("link", name="Warden").click()
                    expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                    expect(app()).to_be_visible()
                else:
                    expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                    expect(app()).to_be_visible()
                    page.go_back()
                    expect(page).to_have_url(origin + "/approvals")

                # 25. The list sorted anew while an edit is open changes nothing: the editor keeps its app, draft and confirmation.
                state([], apps=two_apps())
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                frozen = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                proven = {**frozen, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": frozen, "status": 403, "code": "step_up_required", "then_apps": list(reversed(two_apps()))},
                                {"body": proven, "choices": [R("close_ticket", False, "ask")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                expect(app()).to_be_visible()
                expect(warden.get_by_role("region", name="Changes").get_by_text("Not saved")).to_be_visible()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Always ask")
                sent(start, frozen, proven)

                # 26. The app gone from the list while an edit is open: the editor stays (also on a phone) with the refusal and
                #     Discard; Discard then goes to the app that is left.
                state([R("close_ticket", False, "block")], apps=two_apps())
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"},
                                 "status": 404, "code": "not_found", "then_apps": [two_apps()[1]]}]
                reads26 = len(gets)
                save_btn(warden).click()
                expect(app()).to_be_visible()
                expect(warden.get_by_role("alert")).to_be_visible()
                expect(warden.get_by_role("button", name="Discard", exact=True)).to_be_visible()
                # The destination (the list that no longer holds Warden) is on screen, and the notice is still there.
                for _ in range(100):
                    if len(gets) > reads26:
                        break
                    page.wait_for_timeout(50)
                assert len(gets) > reads26, "the page did not read the settings again"
                expect(page.locator("nav[aria-label=Apps] a", has_text="Warden")).to_have_count(0)
                expect(warden.get_by_role("alert")).to_be_visible()
                shot("gone", full=False)
                warden.get_by_role("button", name="Discard", exact=True).click()
                expect(page).to_have_url(origin + "/approvals/settings?app=field")
                expect(app("Field ⟨U+202E⟩work")).to_be_visible()

                # 26a. A refusal together with a list that no longer holds the app: the notice names the app and says nothing was
                #      saved, and the page goes to the app that is left.
                state([R("close_ticket", False, "block")], apps=two_apps())
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"},
                                 "status": 409, "code": "setting_changed", "then_apps": [two_apps()[1]]}]
                save_btn(warden).click()
                refused()
                expect(page).to_have_url(origin + "/approvals/settings?app=field")
                expect(app("Field ⟨U+202E⟩work")).to_be_visible()
                refused()  # the notice is still there once the destination is on screen

                # 26b. The same with no app left: the notice stays on screen over the empty page.
                state([R("close_ticket", False, "block")])
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"},
                                 "status": 409, "code": "setting_changed", "then_apps": []}]
                save_btn(warden).click()
                refused()
                expect(page.get_by_text("No apps yet")).to_be_visible()
                refused()  # the notice is still there once the destination is on screen

                # 26c. A refusal whose list holds the app again: the editor was on a draft for an app the page had lost. The notice
                #      says nothing was saved, and the editor shows the app again with the rows the list has now.
                state([R("close_ticket", False, "block")], apps=two_apps())
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                frozen26 = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                asks["plan"] = [{"body": frozen26, "status": 404, "code": "not_found", "then_apps": [two_apps()[1]]},
                                {"body": frozen26, "status": 409, "code": "setting_changed"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Discard", exact=True)).to_be_visible()  # the editor stays on the draft
                expect(warden.get_by_role("alert")).to_be_visible()
                asks["apps"] = copy.deepcopy(two_apps())  # back on the server; the page has not read the list again
                save_btn(warden).click()
                refused()
                # The draft is gone, and the notice says nothing was saved. Which app is on screen after the
                # read (Warden again, or the first one) depends on how fast that read lands, so only one editor and a clean bar.
                expect(page.get_by_role("article")).to_have_count(1)
                clean(page.get_by_role("article"))
                sent(start, frozen26, frozen26)

                # 26d. An allow being confirmed while the app leaves the list at the 403's read and is back at the read after the
                #      409: the notice outlives the first editor, stands beside the new one, and goes with the next change.
                only_warden = [{**two_apps()[0], "choices": []}]  # only Warden, no stored rows
                state([], apps=only_warden)
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                allowed26 = {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "allow"}], "version": "v1"}
                proven26 = {**allowed26, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": allowed26, "status": 403, "code": "step_up_required", "then_apps": []},
                                {"body": proven26, "status": 409, "code": "setting_changed"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                # The 403's read returns no apps: Warden's link has left the DOM (not only hidden on a phone).
                expect(page.locator("nav[aria-label=Apps] a", has_text="Warden")).to_have_count(0)
                asks["apps"] = copy.deepcopy(only_warden)  # back on the server; the page has not read the list again
                hold["get"] = True  # hold the read after the 409
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                refused()
                # While that read is held the page has no list at all, so the editor was mounted anew: "No apps yet" shows.
                expect(page.get_by_text("No apps yet")).to_be_visible()
                assert hold["get_held"], hold["get_held"]
                hold["get"] = False
                hold["get_held"].pop(0).fulfill(json=asks["apps"])
                expect(page.get_by_role("article", name="Warden")).to_be_visible()
                clean(page.get_by_role("article"))
                refused()
                sent(start, allowed26, proven26)
                radio(app(), "Close ticket", "Blocked").click()
                expect(page.get_by_role("main").get_by_role("alert")).to_have_count(0)  # gone with the next change
                app().get_by_role("button", name="Discard", exact=True).click()

                # 27. The app's list is read again after a save: while that read is out no choice is possible, also after the save
                #     is over and the settings read has failed; and a save under way blocks leaving without asking.
                state([], apps=[{**two_apps()[0], "choices": []}, two_apps()[1]])  # a second app, so there is somewhere to go
                open_app()
                warden = app()
                radio(warden, "Rename ticket", "Always allow").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "allow"}], "version": "v1"},
                                 "choices": [R("rename_ticket", False, "allow")], "version": "v2"}]
                hold["on"] = True
                asks["down"] = True  # the settings read after the save fails
                save_btn(warden).click()
                expect(page.get_by_text("Could not check for newer settings.")).to_be_visible()
                retry = page.get_by_role("button", name="Try again", exact=True)
                expect(retry).to_be_enabled()
                expect(save_btn(warden)).to_have_count(0)  # the save is over, the bar is gone, and still no choice is possible
                expect(radio(warden, "Close ticket", "Blocked")).to_be_disabled()
                expect(group(warden, "All changes", "Always ask")).to_be_disabled()
                asks["down"] = False
                retry.click()
                expect(page.get_by_text("Could not check for newer settings.")).to_have_count(0)
                assert hold["held"] and hold["held"][0][1] == "warden", hold["held"]
                hold["on"] = False
                for held_route, held_slug in hold["held"]:
                    held_route.fulfill(json=tools_of(held_slug))
                hold["held"].clear()
                expect(radio(warden, "Close ticket", "Blocked")).to_be_enabled()
                checked(warden, "Rename ticket", "Always allow")
                radio(warden, "Close ticket", "Blocked").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "block"}], "version": "v2"},
                                 "choices": [R("rename_ticket", False, "allow"), R("close_ticket", False, "block")], "version": "v3"}]
                hold["put"] = True
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Saving…")).to_be_visible()
                (page.get_by_role("link", name="Apps", exact=True) if phone else page.get_by_role("navigation", name="Apps").get_by_role("link", name="Field ⟨U+202E⟩work")).click()
                expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                expect(page.get_by_role("alertdialog")).to_have_count(0)  # a save under way is no question, it is a wait
                assert len(hold["put_held"]) == 1, hold["put_held"]
                hold["put"] = False
                choose(hold["put_held"].pop())
                clean(warden)
                checked(warden, "Close ticket", "Blocked")

                # 28. A confirmation belongs to one body for good: editing closes it, going back to that body does not bring it
                #     back, and the next Save asks the server again with no proof first.
                state([R("close_ticket", False, "block"), R("rename_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always ask").click()
                frozen = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"}
                proven = {**frozen, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": frozen, "status": 403, "code": "step_up_required"}, {"body": frozen, "status": 403, "code": "step_up_required"},
                                {"body": proven, "choices": [R("close_ticket", False, "ask"), R("rename_ticket", False, "block")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                radio(warden, "Rename ticket", "Always ask").click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                expect(warden.get_by_text("2 changes not saved")).to_be_visible()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_have_count(0)
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Always ask")
                sent(start, frozen, frozen, proven)

                # 29. A failed read of the settings after a refusal keeps the draft and says so; Try again clears it, and a
                #     stricter choice then saves.
                state([R("close_ticket", False, "block")])
                reload()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                allow29 = {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                proven29 = {**allow29, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                asks["plan"] = [{"body": allow29, "status": 403, "code": "step_up_required"}, {"body": proven29, "status": 409, "code": "app_not_connected"},
                                {"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "ask")], "version": "v2"}]
                start = len(saves)
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                asks["down"] = True
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                expect(warden.get_by_role("alert")).to_have_text("Allowing can’t be saved: no agent is connected to Warden. Asking and blocking can be saved.")
                expect(page.get_by_text("Could not check for newer settings.")).to_be_visible()
                asks["down"] = False
                page.get_by_role("button", name="Try again", exact=True).click()
                expect(page.get_by_text("Could not check for newer settings.")).to_have_count(0)
                warden.get_by_role("button", name="Back", exact=True).click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                radio(warden, "Close ticket", "Always ask").click()
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Close ticket", "Always ask")
                sent(start, allow29, proven29, {"changes": [{"tool": "close_ticket", "reads": False, "from": "block", "to": "ask"}], "version": "v1"})

                # 30. Auth's own actions are there, and an app with no choices yet still opens.
                state([], apps=[{"app": "auth", "name": "Auth", "version": "v1", "choices": []}], slug="auth")
                open_app("auth")
                auth = app("Auth")
                checked(auth, "List the applications registered in Noovoleum Auth.", "Always allow")
                checked(auth, "Register an application.", "Always ask")
                expect(radio(auth, "Register an application.", "Always allow")).to_be_disabled()
                shot("auth")

                # 31. No apps at all, and Ctrl+K reaches the page from anywhere in Approvals.
                state([], apps=[])
                page.goto(origin + "/approvals/settings")
                expect(page.get_by_text("No apps yet")).to_be_visible()
                state([])
                page.goto(origin + "/approvals")
                expect(page.get_by_role("heading", name="Approvals", exact=True)).to_be_visible()
                page.keyboard.press("Control+k")
                page.get_by_role("option", name="Approval Settings", exact=True).click()
                expect(page).to_have_url(origin + "/approvals/settings?app=warden")
                # 32. Two connections that disagree about one action: it stands in both groups, each with its own decision;
                #     a group allow names what it may allow and, apart, what always asks.
                both_tools = {"connected": True, "error": None, "tools": READS + [
                    {"tool": "close_ticket", "title": "Close ticket", "kind": "runs", "kinds": ["reads", "runs"]},
                    {"tool": "update_ticket", "title": "Update ticket", "kind": "asks"},
                    {"tool": "rename_ticket", "title": "Rename ticket", "kind": "runs", "kinds": ["reads", "always"]}]}
                state([], tools=both_tools)
                open_app()
                warden = app()
                reads, changes = warden.get_by_role("region", name="Reads"), warden.get_by_role("region", name="Changes")
                expect(reads.get_by_role("listitem")).to_have_count(len(READS) + 2)
                expect(changes.get_by_role("listitem")).to_have_count(3)
                checked(reads, "Close ticket", "Always allow")
                checked(reads, "Rename ticket", "Always allow")
                checked(changes, "Close ticket", "Always allow")
                checked(changes, "Update ticket", "Always ask")
                checked(changes, "Rename ticket", "Always ask")
                expect(radio(changes, "Rename ticket", "Always allow")).to_be_disabled()
                group(changes, "All changes", "Always allow").click()
                expect(changes.get_by_text("Not saved")).to_have_count(1)
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "allow", "shown": ["close_ticket", "update_ticket"], "always": ["rename_ticket"]}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "allow"), R("update_ticket", False, "allow")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(changes, "Close ticket", "Always allow")
                checked(changes, "Update ticket", "Always allow")
                checked(changes, "Rename ticket", "Always ask")
                expect(radio(changes, "Rename ticket", "Always allow")).to_be_disabled()
                # Blocking Changes decides there; Reads still allows what the read connection runs; blocking Reads too blocks both.
                group(changes, "All changes", "Blocked").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": False, "from": None, "to": "block"}], "version": "v2"},
                                 "choices": [R("", False, "block")], "version": "v3"}]
                save_btn(warden).click()
                clean(warden)
                checked(changes, "Close ticket", "Blocked")
                checked(changes, "Rename ticket", "Blocked")
                checked(reads, "Close ticket", "Always allow")
                checked(reads, "Rename ticket", "Always allow")
                group(reads, "All reads", "Blocked").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "", "reads": True, "from": None, "to": "block"}], "version": "v3"},
                                 "choices": [R("", False, "block"), R("", True, "block")], "version": "v4"}]
                save_btn(warden).click()
                clean(warden)
                checked(changes, "Close ticket", "Blocked")
                checked(reads, "Close ticket", "Blocked")
                checked(reads, "Rename ticket", "Blocked")

                # 33. One action chosen in both groups: the later choice replaces the draft of the same tool in BOTH groups,
                #     so one change goes out, and both rows show what decide gives.
                both_close = READS + [{"tool": "close_ticket", "title": "Close ticket", "kind": "runs", "kinds": ["reads", "runs"]}]
                state([], tools={"connected": True, "error": None, "tools": both_close})
                open_app()
                warden = app()
                reads, changes = warden.get_by_role("region", name="Reads"), warden.get_by_role("region", name="Changes")
                radio(changes, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                radio(reads, "Close ticket", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()  # replaced, not added
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": True, "from": None, "to": "ask"}], "version": "v1"},
                                 "choices": [R("close_ticket", True, "ask")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(changes, "Close ticket", "Always ask")
                checked(reads, "Close ticket", "Always ask")

                # 34. Who may set limits for the chosen organization: the switch appears only for its active owner or admin, or
                #     instance staff with auth:org:manage (only the latter for the platform organization), and an address
                #     without the right stays on the personal side without asking the limits route.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_be_visible()
                expect(side_btn("Personal")).to_have_attribute("aria-pressed", "true")
                expect(side_btn("Organization")).to_have_attribute("aria-pressed", "false")
                assert org_fx["calls"] == [], org_fx["calls"]
                side_btn("Organization").click()
                warden = app()
                expect(warden.get_by_role("heading", name="Warden")).to_be_visible()
                assert params() == {"app": "warden", "side": "organization", "org": "north"}, params()
                assert org_fx["gets"] == ["north"], org_fx["gets"]
                shot("org-side")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "admin")])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_be_visible()

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "member")])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                org_state("north", [])
                open_org("north")
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                assert org_fx["calls"] == [], org_fx["calls"]
                shot("no-switch")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "member")], orgManage=True)
                org_state("north", [])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_be_visible()
                side_btn("Organization").click()
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                assert org_fx["gets"] == ["north"], org_fx["gets"]

                state([])
                as_me(orgs=[org_row("platform", "Noovoleum", "owner", pinned=True)])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                open_org("platform")
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                assert org_fx["calls"] == [], org_fx["calls"]
                org_state("platform", [])
                as_me(orgs=[org_row("platform", "Noovoleum", "platform_admin", pinned=True)], orgManage=True)
                reload()
                expect(page.get_by_role("group", name="Whose settings")).to_be_visible()

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner", eligible=False)])
                open_app()
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                open_org("north")
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                assert org_fx["calls"] == [], org_fx["calls"]

                # An organization named in the address that this person cannot find is never replaced by the remembered one.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("close_ticket", False, "block")])
                open_org("ghost")
                expect(page.get_by_text("This organization cannot be opened here.", exact=True)).to_be_visible()
                expect(page.get_by_role("group", name="Whose settings")).to_have_count(0)
                expect(page.get_by_role("banner").get_by_text("Northstar Ops", exact=False)).to_have_count(0)
                assert org_fx["calls"] == [], org_fx["calls"]
                shot("org-unknown")
                page.get_by_role("link", name="Personal", exact=True).click()
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                assert params() == {"app": "warden"}, params()
                assert org_fx["calls"] == [], org_fx["calls"]

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [], get_status=403)
                open_org("north")
                expect(page.get_by_text("You don’t have permission to change the limits for Northstar Ops.", exact=True)).to_be_visible()
                expect(page.get_by_role("group", name="Whose settings")).to_be_visible()
                assert org_fx["gets"] == ["north"], org_fx["gets"]
                shot("org-denied")

                # 35. Personal side with organization limits: an ask locks the looser choice; a block locks only when no kept
                #     organization is left, else it is a note; several organizations count by the strictest.
                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "ask")])])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_app()
                warden = app()
                expect(radio(warden, "Close ticket", "Always allow")).to_be_disabled()
                checked(warden, "Close ticket", "Always ask")
                expect(radio(warden, "Close ticket", "Blocked")).to_be_enabled()
                expect(warden.get_by_text("Set by Northstar Ops", exact=True)).to_be_visible()
                expect(rg(warden, "Close ticket")).to_have_attribute("aria-describedby", warden.get_by_text("Set by Northstar Ops", exact=True).get_attribute("id"))
                expect(warden.get_by_role("link", name="Northstar Ops", exact=True)).to_be_visible()
                shot("personal-ask")
                radio(warden, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "allow", "to": "block"}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "block")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Close ticket", "Blocked")

                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "block")], can_manage=False)])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                open_app()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                expect(radio(warden, "Close ticket", "Always allow")).to_be_disabled()
                expect(radio(warden, "Close ticket", "Always ask")).to_be_disabled()
                expect(warden.get_by_text("Set by Northstar Ops", exact=True)).to_be_visible()
                expect(warden.get_by_role("link", name="Northstar Ops", exact=True)).to_have_count(0)
                shot("personal-block")

                # The block covers one organization and another is kept: it is a note. The name is not a link when the person
                # is not a member of that organization, even when the server says they may manage it.
                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "block")])], orgs=["north", "south"])
                open_app()
                warden = app()
                checked(warden, "Close ticket", "Always allow")
                expect(radio(warden, "Close ticket", "Always allow")).to_be_enabled()
                expect(warden.get_by_text("Blocked in Northstar Ops", exact=True)).to_be_visible()
                expect(warden.get_by_text("Set by Northstar Ops", exact=True)).to_have_count(0)
                expect(warden.get_by_role("link", name="Northstar Ops", exact=True)).to_have_count(0)
                shot("personal-block-note")
                radio(warden, "Close ticket", "Always ask").click()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "allow", "to": "ask"}], "version": "v1"},
                                 "choices": [R("close_ticket", False, "ask")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                checked(warden, "Close ticket", "Always ask")

                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "ask")], can_manage=False),
                                                                   L("south", "Southwind Ops", [R("close_ticket", False, "ask")], can_manage=False),
                                                                   L("east", "Eastfield Ops", [R("close_ticket", False, "ask")], can_manage=False)])
                open_app()
                warden = app()
                expect(warden.get_by_text("Set by Northstar Ops, Southwind Ops +1", exact=True)).to_be_visible()
                expect(warden.get_by_title("Northstar Ops, Southwind Ops, Eastfield Ops")).to_have_count(1)
                expect(radio(warden, "Close ticket", "Always allow")).to_be_disabled()
                checked(warden, "Close ticket", "Always ask")
                shot("personal-several")
                # An ask of an organization that a block covers away does not count.
                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "ask")], covers=["north"]),
                                                                   L("south", "Southwind Ops", [R("close_ticket", False, "block")], covers=["north"])], orgs=["north", "east"])
                open_app()
                warden = app()
                checked(warden, "Close ticket", "Always allow")
                expect(radio(warden, "Close ticket", "Always allow")).to_be_enabled()
                expect(warden.get_by_text("Blocked in Southwind Ops", exact=True)).to_be_visible()
                expect(warden.get_by_text("Set by Northstar Ops", exact=True)).to_have_count(0)
                # Two blocks that each cover one organization leave none kept: Blocked and locked.
                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "block")], covers=["north"]),
                                                                   L("south", "Southwind Ops", [R("close_ticket", False, "block")], covers=["south"])], orgs=["north", "south"])
                open_app()
                warden = app()
                checked(warden, "Close ticket", "Blocked")
                expect(radio(warden, "Close ticket", "Always allow")).to_be_disabled()
                expect(radio(warden, "Close ticket", "Always ask")).to_be_disabled()
                expect(warden.get_by_text("Set by Northstar Ops, Southwind Ops", exact=True)).to_be_visible()
                expect(warden.get_by_text("Blocked in ", exact=False)).to_have_count(0)
                shot("personal-two-blocks")
                # An ask that covers a kept organization locks; a block beside the kept one is a note.
                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "ask")], covers=["north"]),
                                                                   L("south", "Southwind Ops", [R("close_ticket", False, "block")], covers=["east"])], orgs=["north", "east"])
                open_app()
                warden = app()
                checked(warden, "Close ticket", "Always ask")
                expect(radio(warden, "Close ticket", "Always allow")).to_be_disabled()
                expect(warden.get_by_text("Set by Northstar Ops", exact=True)).to_be_visible()
                expect(warden.get_by_text("Blocked in Southwind Ops", exact=True)).to_be_visible()

                state([R("close_ticket", False, "allow")], limits=[L("north", "Northstar Ops", [R("close_ticket", False, "ask")])])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                warden.get_by_role("link", name="Northstar Ops", exact=True).click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                page.get_by_role("button", name="Stay", exact=True).click()
                assert params() == {"app": "warden"}, params()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                warden.get_by_role("link", name="Northstar Ops", exact=True).click()
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                expect(page.get_by_text("The most any agent may do here, for everyone in Northstar Ops. People can be stricter for themselves, never looser.", exact=True)).to_be_visible()
                assert params() == {"app": "warden", "side": "organization", "org": "north"}, params()
                assert org_fx["gets"] == ["north"], org_fx["gets"]

                # Auth has no app entries; a platform limit still reaches the person's page as the platform organization.
                state([], slug="auth", limits=[L("platform", "Noovoleum", [R("", True, "ask")], covers=["platform"])], orgs=["platform"])
                open_app("auth")
                auth = app("Auth")
                checked(auth, "List the applications registered in Noovoleum Auth.", "Always ask")
                expect(radio(auth, "List the applications registered in Noovoleum Auth.", "Always allow")).to_be_disabled()
                shot("personal-auth-ask")
                state([], slug="auth", limits=[L("platform", "Noovoleum", [R("", True, "block")], covers=["platform"])], orgs=["platform"])
                open_app("auth")
                auth = app("Auth")
                checked(auth, "List the applications registered in Noovoleum Auth.", "Blocked")
                expect(radio(auth, "List the applications registered in Noovoleum Auth.", "Always ask")).to_be_disabled()
                shot("personal-auth-block")

                # 36. Organization side: its words, "Members choose" on an action that always asks (with confirmation), a group
                #     and an exception under it, 409 and 403 said plainly, and a loosened group with nothing connected.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("delete_ticket", False, "block")])
                open_org("north")
                warden = app()
                expect(warden.get_by_text("The most any agent may do here, for everyone in Northstar Ops. People can be stricter for themselves, never looser.", exact=True)).to_be_visible()
                expect(warden.get_by_text("Members choose: no limit", exact=True)).to_be_visible()
                expect(warden.get_by_text("Always ask: the person approves each time", exact=True)).to_be_visible()
                expect(warden.get_by_text("Blocked: never", exact=True)).to_be_visible()
                expect(warden.get_by_text("The list shows the actions your own access here lets you see; a group choice covers the rest.", exact=True)).to_be_visible()
                expect(warden.get_by_text("Not set", exact=True)).to_have_count(0)
                checked(warden, "Close ticket", "Members choose")
                checked(warden, "Delete ticket", "Blocked")
                expect(radio(warden, "Delete ticket", "Members choose")).to_be_enabled()
                shot("org-editor")
                radio(warden, "Delete ticket", "Members choose").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                first = {"changes": [{"tool": "delete_ticket", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                proven = {**first, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                org_fx["data"]["north"]["plan"] = [{"body": first, "status": 403, "code": "step_up_required"},
                                                    {"body": proven, "choices": [R("delete_ticket", False, "allow")], "version": "v2"}]
                start_org = len(org_fx["saves"])
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                shot("org-confirm", full=False)
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Delete ticket", "Members choose")
                assert org_fx["saves"][start_org:] == [("north", "warden", first), ("north", "warden", proven)], org_fx["saves"][start_org:]

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_org("north")
                warden = app()
                group(warden, "All changes", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                gb = {"changes": [{"tool": "", "reads": False, "from": None, "to": "block"}], "version": "v1"}
                org_fx["data"]["north"]["plan"] = [{"body": gb, "choices": [R("", False, "block")], "version": "v2"}]
                save_btn(warden).click()
                clean(warden)
                pressed(warden, "All changes", "Blocked")
                checked(warden, "Close ticket", "Blocked")
                radio(warden, "Close ticket", "Members choose").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                ex = {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "allow"}], "version": "v2"}
                exp = {**ex, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                org_fx["data"]["north"]["plan"] = [{"body": ex, "status": 403, "code": "step_up_required"},
                                                    {"body": exp, "choices": [R("", False, "block"), R("close_ticket", False, "allow")], "version": "v3"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                checked(warden, "Close ticket", "Members choose")
                expect(warden.get_by_role("region", name="Changes").get_by_text("Mixed")).to_be_visible()
                shot("org-group")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("close_ticket", False, "block")])
                open_org("north")
                warden = app()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                org_fx["data"]["north"]["plan"] = [{"body": {"changes": [{"tool": "rename_ticket", "reads": False, "from": None, "to": "block"}], "version": "v1"},
                                                     "status": 409, "code": "setting_changed"}]
                save_btn(warden).click()
                refused()
                clean(warden)
                checked(warden, "Rename ticket", "Members choose")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_org("north")
                warden = app()
                radio(warden, "Close ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                org_fx["data"]["north"]["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "block"}], "version": "v1"},
                                                     "status": 403, "code": "forbidden"}]
                save_btn(warden).click()
                expect(warden.get_by_role("alert")).to_have_text("You don’t have permission to change the limits for Northstar Ops.")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                shot("org-denied-save", full=False)
                warden.get_by_role("button", name="Discard", exact=True).click()
                clean(warden)

                # A 403 too_much_access is not a refusal of the right: it gets its own true sentence.
                org_fx["data"]["north"]["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": None, "to": "block"}], "version": "v1"},
                                                     "status": 403, "code": "too_much_access"}]
                radio(warden, "Close ticket", "Blocked").click()
                save_btn(warden).click()
                expect(warden.get_by_role("alert")).to_have_text("Your access to this app is too large to fit in one token, so its actions can’t be checked. Asking and blocking still work.")
                expect(warden.get_by_text("You don’t have permission to change the limits", exact=False)).to_have_count(0)
                warden.get_by_role("button", name="Discard", exact=True).click()
                clean(warden)

                # The personal side says the same for too_much_access.
                state([R("close_ticket", False, "ask")])
                open_app()
                warden = app()
                radio(warden, "Close ticket", "Always allow").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                asks["plan"] = [{"body": {"changes": [{"tool": "close_ticket", "reads": False, "from": "ask", "to": "allow"}], "version": "v1"},
                                "status": 403, "code": "too_much_access"}]
                save_btn(warden).click()
                expect(warden.get_by_role("alert")).to_have_text("Your access to this app is too large to fit in one token, so its actions can’t be checked. Asking and blocking still work.")
                expect(warden.get_by_text("You don’t have access to this action.", exact=True)).to_have_count(0)
                warden.get_by_role("button", name="Discard", exact=True).click()
                clean(warden)

                # A 403 on the Organization side's actions request is said plainly and asks nothing of the list.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("", False, "block"), R("close_ticket", False, "block")], post=403, post_code="forbidden")
                open_org("north")
                expect(page.get_by_text("You don’t have permission to change the limits for Northstar Ops.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Try again", exact=True)).to_have_count(0)
                warden = app()
                expect(radio(warden, "close_ticket", "Members choose")).to_have_attribute("title", "You don’t have permission to change the limits for Northstar Ops.")
                shot("org-actions-denied")

                # A failed actions request says the app didn't answer, not that no agent is connected.
                state([R("", False, "block"), R("close_ticket", False, "block")], post=503)
                open_app()
                warden = app()
                expect(radio(warden, "close_ticket", "Members choose")).to_have_attribute("title", "Warden didn’t answer")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("", False, "block"), R("close_ticket", False, "block")], tools={"connected": False, "error": None, "tools": []})
                open_org("north")
                warden = app()
                pressed(warden, "All changes", "Blocked")
                expect(radio(warden, "close_ticket", "Members choose")).to_be_disabled()
                expect(group(warden, "All changes", "Members choose")).to_be_enabled()
                shot("org-no-agent")
                group(warden, "All changes", "Members choose").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                ga = {"changes": [{"tool": "", "reads": False, "from": "block", "to": "allow"}], "version": "v1"}
                gap = {**ga, "method": "passkey", "code": {"id": "key-1", "challenge": "challenge-1"}}
                org_fx["data"]["north"]["plan"] = [{"body": ga, "status": 403, "code": "step_up_required"},
                                                    {"body": gap, "choices": [], "version": "v2"}]
                save_btn(warden).click()
                expect(warden.get_by_role("button", name="Confirm with passkey", exact=True)).to_be_visible()
                warden.get_by_role("button", name="Confirm with passkey", exact=True).click()
                closed(warden)
                clean(warden)
                expect(warden.get_by_text("Connect an agent to Warden to see its actions. A saved choice can still be made stricter.")).to_be_visible()
                assert org_fx["saves"][-2][2] == ga, org_fx["saves"][-2]

                # No agent and one stored row, no group rule: "Members choose" drops it and the row still shows Members choose.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [R("close_ticket", False, "block")], tools={"connected": False, "error": None, "tools": []})
                open_org("north")
                warden = app()
                radio(warden, "close_ticket", "Members choose").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                checked(warden, "close_ticket", "Members choose")
                warden.get_by_role("button", name="Discard", exact=True).click()
                clean(warden)

                # Without a group rule, "Members choose" removes a draft and needs no list.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_org("north")
                warden = app()
                radio(warden, "Rename ticket", "Always ask").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(radio(warden, "Rename ticket", "Members choose")).to_be_enabled()
                radio(warden, "Rename ticket", "Members choose").click()
                clean(warden)
                checked(warden, "Rename ticket", "Members choose")

                # 37. A draft on the Organization side: changing the organization, the side or the app asks; leaving switches.
                # On the Personal side the top bar's organization is not part of the page: changing it keeps the draft and
                # asks neither the list nor the app.
                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner"), org_row("south", "Southwind Ops", "owner")])
                open_app()
                warden = app()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                n_get, n_post = len(gets), len(posts)
                switch_org("Southwind Ops")
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                expect(page.get_by_role("alertdialog")).to_have_count(0)
                assert len(gets) == n_get and len(posts) == n_post, (gets[n_get:], posts[n_post:])
                assert params().get("org") == "south", params()
                expect(page.get_by_role("banner").get_by_role("button", name="Switch organization (current: Southwind Ops)", exact=True)).to_be_visible()

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner"), org_row("south", "Southwind Ops", "owner")])
                org_state("north", [R("close_ticket", False, "block")])
                org_state("south", [R("rename_ticket", False, "block")])
                open_org("north")
                warden = app()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                switch_org("Southwind Ops")
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                page.get_by_role("button", name="Stay", exact=True).click()
                assert params()["org"] == "north", params()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                switch_org("Southwind Ops")
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                assert params() == {"app": "warden", "side": "organization", "org": "south"}, params()
                warden = app()
                checked(warden, "Rename ticket", "Blocked")
                checked(warden, "Close ticket", "Members choose")
                expect(page.get_by_role("banner").get_by_role("button", name="Switch organization (current: Southwind Ops)", exact=True)).to_be_visible()

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", [])
                open_org("north")
                warden = app()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                side_btn("Personal").click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                expect(app().get_by_role("heading", name="Warden")).to_be_visible()
                assert params() == {"app": "warden"}, params()
                expect(side_btn("Personal")).to_have_attribute("aria-pressed", "true")

                state([])
                as_me(orgs=[org_row("north", "Northstar Ops", "owner")])
                org_state("north", apps=[{"app": "warden", "name": "Warden", "version": "v1", "choices": []},
                                          {"app": "field", "name": "Field Work", "version": "v1", "choices": []}])
                org_fx["data"]["north"]["tools"]["field"] = {"connected": True, "error": None, "tools": []}
                open_org("north")
                warden = app()
                radio(warden, "Rename ticket", "Blocked").click()
                expect(warden.get_by_text("1 change not saved")).to_be_visible()
                away = page.get_by_role("link", name="Apps", exact=True) if phone else page.get_by_role("navigation", name="Apps").get_by_role("link", name="Field Work")
                away.click()
                expect(page.get_by_role("alertdialog")).to_contain_text("You have unsaved changes to the approval settings for Warden.")
                page.get_by_role("button", name="Discard and leave", exact=True).click()
                if phone:
                    expect(page.get_by_role("navigation", name="Apps").get_by_role("link")).to_have_count(2)
                    page.get_by_role("navigation", name="Apps").get_by_role("link", name="Field Work").click()
                expect(app("Field Work").get_by_role("heading", name="Field Work")).to_be_visible()
                assert params() == {"app": "field", "side": "organization", "org": "north"}, params()

                assert not asks["plan"], ("scripted answers left over", asks["plan"])
                for d in org_fx["data"].values():
                    assert not d["plan"], ("org scripted answers left over", d["plan"])
                assert not errors, errors
                context.close()
    finally:
        server.shutdown()
print("approval settings page: reads and changes, three choices, group rules, shown, mixed, stored blocks, moved actions, proof and PIN, version, 409, failed reads, leave guard, no agent, Auth, Ctrl+K")
