"""Members workspace against the built SPA with synthetic HTTP fixtures (no live accounts or secrets).

Covers adding an existing user, refusal draft preservation, hold-to-remove, several roles per person through the
searchable picker, app roles in the platform organization, role descriptions, 50-member long-name/long-role layout at desktop/breakpoint/phone
widths, light/dark themes, phone touch targets, and who may read what
(custom roles, the platform organization, an operator outside the organization). Screenshots are synthetic-fixture renders.
"""
import json
import os
import re
from copy import deepcopy
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, unquote, urlsplit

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

NAMES = {"nusantara": "Nusantara Energi", "brantika": "Brantika Refinery", "noovoleum": "Noovoleum"}
CAPS = {"platformOwner": False, "appRead": False, "appManage": False, "settingsRead": False, "auditRead": False, "orgRead": False,
        "orgManage": False, "userRead": False, "sessionRead": False, "platformRead": False}
PLATFORM_PERMISSIONS = {"orgRead": "auth:org:read", "orgManage": "auth:org:manage", "platformRead": "auth:platform:read"}
PEOPLE = {"ratna": ("Ratna Wibowo", "ratna@noovoleum.example"), "dewi": ("Dewi Anggraini", "dewi@noovoleum.example"),
          "devi": ("Devi Lestari", "devi@nusantara.example"), "budi": ("Budi Santoso", "budi@nusantara.example"),
          "sari": ("Sari Wulandari", "sari@nusantara.example"), "wulan": ("Wulan Pertiwi", "wulan@nusantara.example"),
          "tono": ("Tono Hartono", "tono@nusantara.example"), "putri": ("Putri Ayu", "putri@nusantara.example"),
          "somchai": ("Somchai Prasert", "somchai@brantika.example")}


def member(user, role):
    return {"id": f"m-{user}", "role": role, "createdAt": "2026-10-01T03:00:00Z", "user": {"id": user, "name": PEOPLE[user][0], "email": PEOPLE[user][1]}}


NUSANTARA = [member("ratna", "owner"), member("devi", "admin"), member("budi", "dispatcher"), member("sari", "member")]
ME = {"user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example", "platformAdmin": False}, **CAPS,
      "orgs": [{"id": "nusantara", "slug": "nusantara", "name": "Nusantara Energi", "role": "owner", "permissions": ["nexus:box:read"], "pinned": False, "eligible": True}]}

LARGE_ROLES = [
    {"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"},
    {"id": "r2", "role": "regional_station_operations_lead", "permission": {"nexus:box": ["read", "write", "dispatch"], "nexus:route": ["read", "assign"]}, "createdAt": "2026-11-22T11:30:00Z"},
    {"id": "r3", "role": "station_observer_readonly_audit", "permission": {}, "createdAt": "2026-11-22T11:30:00Z"},
]

_FIRST = ["Agung", "Hendra", "Kartika", "Nugroho", "Putri", "Rachmawati", "Setiawan", "Suryadi", "Wahyuni", "Wijaya"]
_LAST = ["Darmawan", "Kusuma", "Lestari", "Pratama", "Prawiranegara", "Santoso", "Suryaningtyas", "Wardana", "Wulandari", "Yulianto"]
_CYCLE = ["member", "dispatcher", "regional_station_operations_lead", "admin", "station_observer_readonly_audit"]
LARGE_MEMBERS = [
    {"id": "lm0", "role": "owner", "createdAt": "2026-10-01T03:00:00Z", "user": {"id": "ratna", "name": "Ratna Wibowo", "email": "ratna@noovoleum.example"}},
    {"id": "lm1", "role": "regional_station_operations_lead", "createdAt": "2026-10-02T03:00:00Z", "user": {"id": "raditya", "name": "Muhammad Raditya Kusumawijaya Prawiranegara", "email": "muhammad.raditya.kusumawijaya.prawiranegara@operations.nusantara.example"}},
    {"id": "lm2", "role": "dispatcher", "createdAt": "2026-10-03T03:00:00Z", "user": {"id": "hub0412", "name": "", "email": "jakarta.selatan.collection.hub.supervisor.0412@nusantara.example"}},
    {"id": "lm3", "role": "admin", "createdAt": "2026-10-04T03:00:00Z", "user": {"id": "devi", "name": "Devi Lestari-Suryaningtyas", "email": "devi.lestari-suryaningtyas@nusantara.example"}},
    {"id": "lm4", "role": "station_observer_readonly_audit", "createdAt": "2026-10-05T03:00:00Z", "user": {"id": "budi", "name": "Budi Santoso", "email": "budi@nusantara.example"}},
    {"id": "lm5", "role": "member", "createdAt": "2026-10-06T03:00:00Z", "user": {"id": "sari", "name": "Sari Wulandari", "email": "sari@nusantara.example"}},
    *[
        {"id": f"lm{i}", "role": _CYCLE[i % len(_CYCLE)], "createdAt": f"2026-10-{(i % 28) + 1:02d}T03:00:00Z",
         "user": {"id": f"lu{i}", "name": f"{_FIRST[i % len(_FIRST)]} {_LAST[(i // len(_FIRST)) % len(_LAST)]}" + (f" SW-JK-{10000 + i}" if i % 7 == 0 else ""),
                  "email": f"{_FIRST[i % len(_FIRST)].lower()}.{_LAST[(i // len(_FIRST)) % len(_LAST)].lower()}.{i}@nusantara.example"}}
        for i in range(6, 50)
    ],
]

BUILTIN_DESCRIPTIONS = {
    "owner": "Full control of this organization, with every app it has",
    "admin": "Manages members, roles and invitations, and can use every app it has",
    "member": "Organization member; no app permissions on its own",
}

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
            # One small stand-in for the server: who is signed in, who is in which organization, and the rules of the routes
            # this page uses. /v1/me, the native reads and the engine all answer from the same rows.
            rosters = {"nusantara": deepcopy(NUSANTARA), "brantika": [member("somchai", "owner")],
                       "noovoleum": [member("dewi", "platform_owner"), member("ratna", "platform_security")]}
            custom_roles = [{"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"}]
            brantika_roles = []
            app_roles = [{"id": "nexus_viewer", "name": "Nexus viewer", "permissions": ["nexus:box:read"], "version": 1, "members": []},
                         {"id": "warden_user", "name": "Warden user", "permissions": ["warden:app:open"], "version": 1, "members": []}]
            closed, viewer = set(), {"id": "ratna"}
            writes, reads, refused = [], [], []
            # `hold` names what to keep waiting ("me", or the nth directory read); `parked` keeps the answer as it was when asked.
            hold_next, parked, down = [None], [], [False]

            def answer(r, name, body):
                if hold_next[0] == name:
                    hold_next[0] = None
                    parked.append((r, deepcopy(body)))
                else:
                    r.fulfill(json=body)

            def wait_parked(what):
                for _ in range(100):
                    if parked:
                        return
                    page.wait_for_timeout(50)
                raise AssertionError(f"{what} was never asked for")

            def release():
                r, body = parked.pop()
                try:
                    r.fulfill(json=body)
                except Exception:
                    pass  # the page gave up on this read, which is allowed

            def role_in(org):
                return next((m["role"] for m in rosters[org] if m["user"]["id"] == viewer["id"]), None)

            def sign_in_as(user, **caps):
                viewer.clear()
                viewer.update(id=user, **caps)

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            def refuse(r, status, code):
                if r.request.method == "GET":
                    refused.append(r.request.url)
                r.fulfill(status=status, content_type="application/problem+json", body=json.dumps({"code": code}))

            def me(r):
                name, email = PEOPLE[viewer["id"]]
                caps = {**CAPS, **{k: v for k, v in viewer.items() if k != "id"}}
                staff = [p for cap, p in PLATFORM_PERMISSIONS.items() if caps[cap]]
                orgs = [{"id": o, "slug": o, "name": NAMES[o], "role": role_in(o), "permissions": staff if o == "noovoleum" else [] if o in closed else ["nexus:box:read"],
                         "pinned": o == "noovoleum", "eligible": o not in closed} for o in sorted(rosters, key=NAMES.get) if role_in(o)]
                answer(r, "me", {"user": {"id": viewer["id"], "name": name, "email": email, "platformAdmin": caps["platformRead"]}, "orgs": orgs, **caps})

            def native(r):
                url = urlsplit(r.request.url)
                org, route = parse_qs(url.query)["organizationId"][0], url.path.rsplit("/", 1)[-1]
                role = role_in(org)
                if role is None:
                    return refuse(r, 403, "USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION")
                if route == "get-full-organization":
                    return r.fulfill(json={"id": org, "slug": org, "name": NAMES[org], "members": rosters[org]})
                assert route == "list-roles", route
                # Needs ac:read, which platform_* and custom roles never hold.
                if not {"owner", "admin", "member"} & set(role.split(",")):
                    return refuse(r, 403, "YOU_ARE_NOT_ALLOWED_TO_LIST_A_ROLE")
                if down[0]:
                    return r.fulfill(status=503, json={"message": "unavailable"})
                answer(r, "roles", custom_roles if org == "nusantara" else brantika_roles if org == "brantika" else [])

            def engine(r):
                method, parts = r.request.method, [unquote(p) for p in urlsplit(r.request.url).path.split("/")[4:]]
                org, body = parts[0], r.request.post_data_json if r.request.post_data else None
                if method == "GET" and parts[1:] == ["templates"]:
                    assert org == "noovoleum", parts
                    return r.fulfill(json={"items": app_roles}) if viewer.get("orgManage") else refuse(r, 403, "forbidden")
                if method == "GET":
                    assert len(parts) == 1, parts
                    reads.append(org)
                    if org not in rosters:
                        return r.fulfill(status=404, content_type="application/problem+json", body=json.dumps({"code": "not_found"}))
                    if not viewer.get("orgRead"):
                        return refuse(r, 403, "forbidden")
                    if down[0]:
                        return r.fulfill(status=503, content_type="application/problem+json", body=json.dumps({"code": "unavailable"}))
                    return answer(r, len(reads), {"id": org, "name": NAMES[org], "slug": org, "kind": "partner", "status": "suspended" if org in closed else "active", "pinned": org == "noovoleum",
                        "eligible": org not in closed, "more_members": False, "roles": [c["role"] for c in (custom_roles if org == "nusantara" else brantika_roles if org == "brantika" else [])],
                        "members": [{**m["user"], "member_id": m["id"], "role": m["role"]} for m in rosters[org]]})
                writes.append((method, "/".join(parts), body))
                operator, tenant = viewer.get("orgManage"), bool({"owner", "admin"} & set((role_in(org) or "").split(","))) and org not in closed and org != "noovoleum"
                if len(parts) == 1:  # the organization itself: its status
                    assert operator and method == "PATCH", writes[-1]
                    (closed.add if body["status"] == "suspended" else closed.discard)(org)
                    return answer(r, "save", {"ok": True})
                if parts[-1] == "roles":
                    assert method == "PATCH" and set(body) == {"add", "remove"} and body["add"] + body["remove"], writes[-1]
                    if not operator and not tenant:
                        return refuse(r, 403, "forbidden")
                    if org in closed:
                        return refuse(r, 409, "inactive_org")
                    target = next(m for m in rosters[org] if m["id"] == parts[2])
                    if org == "noovoleum":
                        for role in app_roles:
                            role["members"] = [m for m in role["members"] if not (m == parts[2] and role["id"] in body["remove"])] + ([parts[2]] if role["id"] in body["add"] else [])
                        return r.fulfill(json={"ok": True})
                    held, mine = target["role"].split(","), (role_in(org) or "").split(",")
                    if target["user"]["id"] == viewer["id"] or any(t.startswith("platform_") for t in held) or ("owner" in held + body["add"] and "owner" not in mine):
                        return refuse(r, 403, "protected_member")
                    target["role"] = ",".join([t for t in held if t not in body["remove"]] + [t for t in body["add"] if t not in held]) or "member"
                    return r.fulfill(json={"ok": True})
                if (not operator and not (tenant and method != "PATCH")) or (org == "noovoleum" and (method == "PATCH" or (method == "POST" and body["role"] != "member"))):
                    return refuse(r, 403, "forbidden")
                if org in closed:
                    return refuse(r, 409, "inactive_org")
                if method == "POST":
                    user = next((u for u, (_, email) in PEOPLE.items() if email == body["email"]), None)
                    if user is None:
                        return refuse(r, 404, "user_not_found")
                    rosters[org].append(member(user, body["role"]))
                    return r.fulfill(status=201, json={"id": f"m-{user}"})
                target = next(m for m in rosters[org] if m["id"] == parts[2])
                held = target["role"].split(",")
                if any(t.startswith("platform_") for t in held) or (operator and not tenant and target["user"]["id"] == viewer["id"]) or ("owner" in held and "owner" not in (role_in(org) or "").split(",")):
                    return refuse(r, 403, "protected_member")
                if method == "PATCH":
                    target["role"] = body["role"]
                elif "owner" in held and sum("owner" in m["role"].split(",") for m in rosters[org]) <= 1:
                    return refuse(r, 409, "last_owner")
                else:
                    rosters[org].remove(target)
                r.fulfill(json={"ok": True})

            fixture("**/api/auth/**", None)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/me/apps/overview", [])
            fixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)
            fixture("**/v1/apps", [{"app": "warden", "audience": "https://warden.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": ["warden:device:commissioning", "warden:device:decommission"]}])
            fixture("**/v1/orgs/*/ceiling", {"everything": False, "permissions": []})
            fixture("**/v1/engine/orgs?*", {"items": [], "next": None})
            page.route("**/v1/me", me)
            page.route("**/api/auth/organization/*?organizationId=*", native)
            page.route("**/v1/engine/orgs/**", engine)

            def edit_roles(name):
                """A link while it can be used, a disabled button while access is being checked."""
                return page.get_by_label(f"Edit roles of {name}", exact=True)

            def held_by(name):
                return page.get_by_role("list", name=f"Roles of {name}", exact=True).get_by_role("listitem")

            def visit(path):
                """An in-app navigation: the query cache and the browser history survive it, unlike page.goto."""
                page.evaluate("path => history.pushState(null, '', path)", path)

            def hold(button, ms=None):
                button.evaluate("e => e.scrollIntoView({ block: 'center' })")
                button.hover()  # waits until the button stands still
                page.mouse.down()
                if ms:
                    page.wait_for_timeout(ms)
                else:
                    expect(button.locator("span[aria-hidden].w-full")).to_have_count(0)  # the fill goes when the hold fires, however slow the machine
                page.mouse.up()

            def shot(name):
                page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/members-{name}-{width}-{theme}.png", animations="disabled")

            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
            add = page.get_by_role("button", name="Add member", exact=True)
            expect(add).to_be_visible()
            if phone:
                assert page.evaluate("matchMedia('(pointer: coarse)').matches"), "phone run must emulate a coarse pointer"
                assert add.bounding_box()["height"] >= 44
                assert page.get_by_role("button", name="Remove Devi Lestari", exact=True).bounding_box()["height"] >= 44
            shot("list")

            add.click()
            dialog = page.get_by_role("dialog", name="Add member")
            expect(dialog).to_be_visible()
            shot("add-open")
            email = dialog.get_by_label("Email", exact=True)
            email.fill("missing@nusantara.example")
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog.get_by_role("alert")).to_contain_text("No user account exists")
            expect(email).to_have_value("missing@nusantara.example")
            assert writes == [("POST", "nusantara/members", {"email": "missing@nusantara.example", "role": "member"})], writes
            shot("add-refused")

            email.fill("putri@nusantara.example")
            dialog.get_by_label("Role", exact=True).click()
            expect(page.get_by_role("option", name="owner", exact=True)).to_have_count(0)
            admin_opt = page.get_by_role("option", name="admin", exact=True)
            member_opt = page.get_by_role("option", name="member", exact=True)
            dispatcher_opt = page.get_by_role("option", name="dispatcher", exact=True)
            if phone:
                assert admin_opt.evaluate("e => parseFloat(getComputedStyle(e).height)") >= 44
            expect(admin_opt).to_contain_text(BUILTIN_DESCRIPTIONS["admin"])
            expect(member_opt).to_contain_text(BUILTIN_DESCRIPTIONS["member"])
            expect(dispatcher_opt).to_be_visible()
            expect(dispatcher_opt).to_contain_text("1 permission")
            admin_opt.click()
            expect(dialog.get_by_label("Role", exact=True)).to_have_text("admin")
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog).to_have_count(0)
            expect(page.get_by_text("Putri Ayu", exact=True)).to_be_visible()
            assert writes[-1] == ("POST", "nusantara/members", {"email": "putri@nusantara.example", "role": "admin"}), writes
            shot("added")

            expect(held_by("Devi Lestari")).to_have_text(["admin"])
            expect(edit_roles("Ratna Wibowo")).to_have_count(0)  # nobody changes their own
            edit_roles("Devi Lestari").click()
            expect(page.get_by_role("heading", name="Devi Lestari", exact=True)).to_be_visible()
            search, option = page.get_by_role("combobox", name="Search roles", exact=True), lambda name: page.get_by_role("option", name=re.compile(f"^{name}"))
            expect(option("owner")).to_contain_text(BUILTIN_DESCRIPTIONS["owner"])
            expect(option("admin")).to_have_attribute("aria-checked", "true")
            expect(option("dispatcher")).to_contain_text("nexus:box:read")
            expect(option("dispatcher")).to_have_attribute("aria-checked", "false")
            save = page.get_by_role("button", name="Save roles", exact=True)
            expect(save).to_be_disabled()  # saved: nothing left to save
            if phone:
                assert option("dispatcher").bounding_box()["height"] >= 44
            shot("roles")
            writes.clear()
            search.fill("box:read")  # by what a role allows, not only by its name
            expect(page.get_by_role("option")).to_have_count(1)
            page.keyboard.press("Enter")
            search.fill("no such role")
            expect(page.get_by_text("No roles match.", exact=True)).to_be_visible()
            search.fill("")
            expect(option("dispatcher")).to_have_attribute("aria-checked", "true")
            expect(page.get_by_text("1 added, not saved yet", exact=True)).to_be_visible()
            page.get_by_role("button", name="Undo", exact=True).click()
            expect(option("dispatcher")).to_have_attribute("aria-checked", "false")
            assert writes == [], writes
            option("dispatcher").click()
            option("admin").click()
            expect(page.get_by_text("1 added, 1 removed, not saved yet", exact=True)).to_be_visible()
            shot("roles-changed")
            save.click()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            assert writes == [("PATCH", "nusantara/members/m-devi/roles", {"add": ["dispatcher"], "remove": ["admin"]})], writes
            page.get_by_role("button", name=re.compile("^Selected")).click()
            expect(page.get_by_role("option")).to_have_count(1)
            # Refused by the server: the choice stays, with the reason.
            page.get_by_role("button", name=re.compile("^All")).click()
            closed.add("nusantara")
            option("admin").click()
            save.click()
            expect(page.get_by_text("You don’t have access to this action.", exact=True)).to_be_visible()
            expect(option("admin")).to_have_attribute("aria-checked", "true")
            closed.clear()
            page.get_by_role("link", name="All members", exact=True).click()
            expect(held_by("Devi Lestari")).to_have_text(["dispatcher"])
            visit("/orgs/nusantara/members/m-ratna")
            expect(page.get_by_text("Another administrator has to change your own roles.", exact=True)).to_be_visible()
            visit("/orgs/nusantara/members/m-nobody")
            expect(page.get_by_role("heading", name="This person isn’t in the list", exact=True)).to_be_visible()
            visit("/orgs/nusantara/members")

            writes.clear()
            hold(page.get_by_role("button", name="Remove Sari Wulandari", exact=True))
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_have_count(0)
            assert writes == [("DELETE", "nusantara/members/m-sari", None)], writes

            expect(page.get_by_role("button", name="Remove Ratna Wibowo", exact=True)).to_have_count(0)
            remove = page.get_by_role("button", name="Remove Budi Santoso", exact=True)
            hold(remove, ms=300)
            page.wait_for_timeout(1300)
            expect(page.get_by_text("Budi Santoso", exact=True)).to_be_visible()
            assert len(writes) == 1, writes
            shot("remove-short")
            hold(remove)
            expect(page.get_by_text("Budi Santoso", exact=True)).to_have_count(0)
            assert writes[1:] == [("DELETE", "nusantara/members/m-budi", None)], writes
            shot("removed")

            # The platform organization is read-only for platform_security, who may not read its roles either: the page says so.
            page.goto(origin + "/orgs/noovoleum/members")
            expect(page.get_by_text("Ratna Wibowo (you)", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Dewi Anggraini", exact=True)).to_have_count(0)
            expect(page.locator("p[role=alert], [data-slot=alert]")).to_have_count(0)
            shot("platform-org")
            page.goto(origin + "/orgs/noovoleum/roles")
            expect(page.get_by_text("Your access doesn’t include managing roles here.", exact=True)).to_be_visible()
            expect(page.get_by_role("main").get_by_text(re.compile("Auth roles|Instance owner|Auditor"))).to_have_count(0)  # who runs Auth is not this page's subject
            expect(page.get_by_role("button", name="New role", exact=True)).to_have_count(0)
            expect(page.locator("p[role=alert], [data-slot=card-content][role=alert]")).to_have_count(0)
            shot("roles-not-readable")
            page.goto(origin + "/orgs/noovoleum/overview")
            expect(page.get_by_text("Your access doesn’t include these.", exact=True)).to_be_visible()

            # With auth:org:manage it takes plain members, for app access: no role to choose or change, and platform staff stay.
            rosters["noovoleum"][1]["role"] = "platform_admin"
            sign_in_as("ratna", platformRead=True, orgRead=True, orgManage=True)
            writes.clear()
            page.goto(origin + "/orgs/noovoleum/members")
            page.get_by_role("button", name="Add member", exact=True).click()
            joining = page.get_by_role("dialog", name="Add member")
            expect(joining.get_by_role("combobox")).to_have_count(0)
            joining.get_by_label("Email", exact=True).fill("sari@nusantara.example")
            shot("platform-org-add")
            joining.get_by_role("button", name="Add member", exact=True).click()
            expect(joining).to_have_count(0)
            assert writes == [("POST", "noovoleum/members", {"email": "sari@nusantara.example", "role": "member"})], writes
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
            expect(page.get_by_role("combobox")).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Dewi Anggraini", exact=True)).to_have_count(0)
            shot("platform-org-manage")
            # Roles, for instance admins and for yourself too. What someone administers in Auth is not shown here.
            expect(held_by("Dewi Anggraini")).to_have_count(0)
            expect(page.get_by_role("row").filter(has_text="Dewi Anggraini")).to_contain_text("No roles")
            expect(page.get_by_role("main").get_by_text(re.compile("platform_|Instance owner"))).to_have_count(0)
            writes.clear()
            for who, name in (("m-sari", "Sari Wulandari"), ("m-ratna", "Ratna Wibowo")):
                edit_roles(name).click()
                expect(page.get_by_role("heading", name=name, exact=True)).to_be_visible()
                expect(page.get_by_role("option", name=re.compile("^(owner|admin|platform_)"))).to_have_count(0)
                page.get_by_role("option", name=re.compile("^Warden user")).click()
                page.get_by_role("button", name="Save roles", exact=True).click()
                expect(page.get_by_text("No changes", exact=True)).to_be_visible()
                assert writes.pop() == ("PATCH", f"noovoleum/members/{who}/roles", {"add": ["warden_user"], "remove": []})
                page.get_by_role("link", name="All members", exact=True).click()
            expect(held_by("Sari Wulandari")).to_have_text(["Warden user"])
            expect(held_by("Ratna Wibowo")).to_have_text(["Warden user"])
            visit("/orgs/noovoleum/roles")
            expect(page.get_by_role("link", name="Warden user", exact=True)).to_be_visible()
            shot("platform-roles")
            page.get_by_role("button", name="Actions for Warden user", exact=True).click()
            page.get_by_role("menuitem", name="People", exact=True).click()
            expect(page).to_have_url(re.compile(r"/orgs/noovoleum/roles/warden_user\?tab=people$"))
            expect(page.get_by_role("option", name=re.compile("^Sari"))).to_have_attribute("aria-checked", "true")
            shot("role-people")
            page.get_by_role("option", name=re.compile("^Sari")).click()
            page.get_by_role("option", name=re.compile("^Dewi")).click()
            page.get_by_role("button", name="Save people", exact=True).click()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            assert [w[1:] for w in writes] == [("noovoleum/members/m-dewi/roles", {"add": ["warden_user"], "remove": []}), ("noovoleum/members/m-sari/roles", {"add": [], "remove": ["warden_user"]})], writes
            page.get_by_role("link", name="Roles", exact=True).last.click()
            expect(page).to_have_url(origin + "/orgs/noovoleum/roles")
            visit("/orgs/noovoleum/members")
            hold(page.get_by_role("button", name="Remove Sari Wulandari", exact=True))
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_have_count(0)
            rosters["noovoleum"][1]["role"] = "platform_security"
            writes.clear()

            # A custom-role member reads the list and changes nothing.
            rosters["nusantara"][:] = deepcopy(NUSANTARA)
            sign_in_as("budi")
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("Budi Santoso (you)", exact=True)).to_be_visible()
            expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)

            # An admin neither changes nor removes an owner, and staff rows are never removed.
            rosters["nusantara"][:] = [*deepcopy(NUSANTARA), member("wulan", "owner,dispatcher"), member("tono", "platform_admin")]
            rosters["nusantara"][1]["role"] = "admin,dispatcher"
            sign_in_as("devi")
            page.goto(origin + "/orgs/nusantara/members")
            expect(edit_roles("Budi Santoso")).to_be_visible()
            for owner in ("Ratna Wibowo", "Wulan Pertiwi"):
                expect(edit_roles(owner)).to_have_count(0)
                expect(page.get_by_role("button", name=f"Remove {owner}", exact=True)).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Budi Santoso", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Remove Tono Hartono", exact=True)).to_have_count(0)
            shot("admin")

            # A suspended organization is read-only for its owner.
            rosters["nusantara"][:] = deepcopy(NUSANTARA)
            sign_in_as("ratna")
            closed.add("nusantara")
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("This organization is not active, so its members can’t be changed.", exact=True)).to_be_visible()
            expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
            for control in (page.get_by_role("button", name="Add member", exact=True), page.get_by_role("button", name="Remove Devi Lestari", exact=True), edit_roles("Devi Lestari")):
                expect(control).to_have_count(0)
            shot("inactive")
            closed.clear()

            # Browser Back to another organization drops the draft; both lists are cached, so nothing else would.
            rosters["brantika"].append(member("ratna", "owner"))
            writes.clear()
            page.goto(origin + "/orgs/brantika/members")
            expect(page.get_by_text("Somchai Prasert", exact=True)).to_be_visible()
            visit("/orgs/nusantara/members")
            expect(page.get_by_text("Devi Lestari", exact=True)).to_be_visible()
            page.get_by_role("button", name="Add member", exact=True).click()
            page.get_by_role("dialog", name="Add member").get_by_label("Email", exact=True).fill("putri@nusantara.example")
            page.go_back()
            expect(page.get_by_text("Somchai Prasert", exact=True)).to_be_visible()
            expect(page.get_by_role("dialog")).to_have_count(0)
            visit("/orgs/brantika/roles")
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            visit("/orgs/nusantara/roles")
            page.get_by_role("link", name="dispatcher", exact=True).click()
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            # Long action labels never overlap or overflow the viewport.
            expect(page.get_by_role("checkbox", name="warden:device:commissioning", exact=True)).to_be_visible()
            expect(page.get_by_role("checkbox", name="warden:device:decommission", exact=True)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "role page overflows horizontally"
            page.go_back()
            expect(page.get_by_role("link", name="dispatcher", exact=True)).to_be_visible()
            page.go_back()
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            assert writes == [], writes
            rosters["brantika"].pop()

            # A role is edited from a fresh copy only: saving from an old one would bring back a permission just removed.
            page.goto(origin + "/orgs/nusantara/roles")
            dispatcher_link = page.get_by_role("link", name="dispatcher", exact=True)
            expect(dispatcher_link).to_be_visible()

            park_create = [False]
            parked_creates = []

            def handle_create_role(r):
                if park_create[0]:
                    park_create[0] = False
                    parked_creates.append(r)
                    return
                r.fulfill(json=None)

            page.route("**/api/auth/organization/create-role", handle_create_role)

            def create_role(name):
                page.get_by_role("link", name="New role", exact=True).click()
                page.get_by_label("Name", exact=True).fill(name)
                page.get_by_role("button", name="Save role", exact=True).click()

            # While creating a role, Save and Name stay disabled until the write finishes, then list stays loading until fresh.
            park_create[0] = True
            hold_next[0] = "roles"
            create_role("loader")
            for _ in range(100):
                if parked_creates:
                    break
                page.wait_for_timeout(50)
            assert parked_creates, "create-role was never sent"
            expect(page.get_by_role("button", name="Saving…", exact=True)).to_be_disabled()
            expect(page.get_by_label("Name", exact=True)).to_be_disabled()
            parked_creates.pop().fulfill(json=None)
            wait_parked("the roles")
            page.wait_for_timeout(200)
            expect(page.get_by_role("status", name="Loading roles", exact=True)).to_be_visible()
            expect(dispatcher_link).to_have_count(0)
            release()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            expect(dispatcher_link).to_be_visible()
            # After a failed read the next save does not bring the old copy back either.
            failed = page.get_by_text("Could not load custom roles.")
            down[0] = True
            visit("/orgs/nusantara/roles/-/new")
            page.get_by_label("Name", exact=True).fill("sorter")
            page.get_by_role("button", name="Save role", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            expect(failed).to_be_visible()
            expect(dispatcher_link).to_have_count(0)
            down[0], hold_next[0] = False, "roles"
            visit("/orgs/nusantara/roles/-/new")
            page.get_by_label("Name", exact=True).fill("packer")
            page.get_by_role("button", name="Save role", exact=True).click()
            wait_parked("the roles")
            page.wait_for_timeout(200)
            expect(page.get_by_role("status", name="Loading roles", exact=True)).to_be_visible()
            expect(dispatcher_link).to_have_count(0)
            release()
            expect(page).to_have_url(origin + "/orgs/nusantara/roles")
            expect(dispatcher_link).to_be_visible()
            page.unroute("**/api/auth/organization/create-role", handle_create_role)
            # Nor does leaving the page via browser back before the new copy is in, and going forward again.
            rosters["brantika"].append(member("ratna", "owner"))
            page.goto(origin + "/orgs/brantika/roles")
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            visit("/orgs/nusantara/roles")
            dispatcher_link.click()
            expect(page.get_by_role("heading", name="dispatcher", exact=True)).to_be_visible()
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            park_after_update = [True]

            def handle_update_role(r):
                if park_after_update[0]:
                    park_after_update[0] = False
                    hold_next[0] = "roles"
                r.fulfill(json=None)

            page.route("**/api/auth/organization/update-role", handle_update_role)
            page.get_by_role("button", name="Save role", exact=True).click()
            wait_parked("the roles")
            page.go_back()
            page.go_back()
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            release()
            hold_next[0] = "roles"
            page.go_forward()
            wait_parked("the roles")
            expect(page.get_by_role("button", name="dispatcher", exact=True)).to_be_disabled()
            release()
            expect(dispatcher_link).to_be_visible()
            page.unroute("**/api/auth/organization/update-role", handle_update_role)
            rosters["brantika"].pop()

            # A platform operator who is not a member works through the engine: names only, and never on owners.
            operator = {"platformOwner": True, "platformRead": True, "orgRead": True, "orgManage": True}
            sign_in_as("dewi", **operator)
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_be_visible()
            expect(page.get_by_role("columnheader", name="Since")).to_have_count(0)
            expect(edit_roles("Ratna Wibowo")).to_have_count(0)
            expect(page.get_by_role("button", name="Remove Ratna Wibowo", exact=True)).to_have_count(0)
            shot("operator")
            before = len(reads)
            sari_role = edit_roles("Sari Wulandari")
            sari_role.click()
            expect(page.get_by_role("option", name=re.compile("^admin"))).to_be_visible()
            expect(page.get_by_role("option", name=re.compile("^owner"))).to_have_count(0)
            page.get_by_role("option", name=re.compile("^dispatcher")).click()
            page.get_by_role("button", name="Save roles", exact=True).click()
            expect(page.get_by_text("No changes", exact=True)).to_be_visible()
            assert writes == [("PATCH", "nusantara/members/m-sari/roles", {"add": ["dispatcher"], "remove": []})], writes
            assert len(reads) > before, "the list is read again after a change"
            # Its Overview names the organization and leaves out the operator's own access.
            visit("/orgs/nusantara/overview")
            expect(page.get_by_role("heading", name="Nusantara Energi", exact=True)).to_be_visible()
            expect(page.get_by_text("Your access by app", exact=True)).to_have_count(0)
            reads.clear()
            page.goto(origin + "/orgs/nusantara/overview")
            expect(page.get_by_role("link").filter(has_text="Members").filter(has_text="4")).to_be_visible()
            assert reads == ["nusantara"], f"one directory answer serves the page: {reads}"
            shot("operator-overview")
            # A failed read is recovered whole by Retry, counts included.
            down[0] = True
            page.goto(origin + "/orgs/nusantara/overview")
            expect(page.get_by_text("Could not load this organization", exact=True)).to_be_visible()
            settled = len(reads)
            page.wait_for_timeout(1500)
            assert len(reads) == settled, f"a failed read is not repeated by itself: {len(reads) - settled} more"
            down[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_role("link").filter(has_text="Members").filter(has_text="4")).to_be_visible()
            expect(page.get_by_role("link").filter(has_text="Custom roles").filter(has_text="1")).to_be_visible()
            # An organization that does not exist is an error, not a page of zeros.
            page.goto(origin + "/orgs/no-such-org/overview")
            expect(page.get_by_text("Could not load this organization", exact=True)).to_be_visible()
            expect(page.get_by_text("Your permissions", exact=True)).to_have_count(0)
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_text("Sari Wulandari", exact=True)).to_be_visible()
            # Suspending it on its system page reaches the list this browser already holds.
            visit("/system/organizations/nusantara")
            page.get_by_role("button", name="Edit organization", exact=True).click()
            page.locator("select[name=status]").select_option("suspended")
            page.get_by_role("button", name="Save organization", exact=True).click()
            expect(page.get_by_role("button", name="Edit organization", exact=True)).to_be_visible()
            # Nor does the page open on its old copy while the new answer is under way. By way of another page: straight from
            # here, this page's own fresh answer would stand in for it.
            visit("/system/organizations")
            expect(page.get_by_role("heading", name="Organizations", exact=True)).to_be_visible()
            hold_next[0] = len(reads) + 1
            visit("/orgs/nusantara/members")
            wait_parked("the member list")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            release()
            expect(page.get_by_text("This organization is not active, so its members can’t be changed.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            closed.clear()

            # Back on Members before the save is through: the list on screen says nothing about your access until it is read
            # again, also when /v1/me is in first, and nothing at all when that read fails.
            for failing in (False, True):
                page.goto(origin + "/orgs/nusantara/members")
                expect(page.get_by_role("button", name="Add member", exact=True)).to_be_enabled()
                visit("/system/organizations/nusantara")
                page.get_by_role("button", name="Edit organization", exact=True).click()
                page.locator("select[name=status]").select_option("suspended")
                hold_next[0] = "save"
                page.get_by_role("button", name="Save organization", exact=True).click()
                wait_parked("the save")
                visit("/orgs/nusantara/members")
                expect(page.get_by_role("button", name="Add member", exact=True)).to_be_enabled()
                down[0], hold_next[0] = failing, None if failing else len(reads) + 1
                with page.expect_response("**/v1/me"):
                    release()
                if failing:
                    expect(page.get_by_text("Could not load members", exact=True)).to_be_visible()
                    expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
                    down[0] = False
                    page.get_by_role("button", name="Retry", exact=True).click()
                else:
                    wait_parked("the member list")
                    page.wait_for_timeout(200)
                    expect(page.get_by_role("button", name="Add member", exact=True)).to_be_disabled()
                    expect(page.get_by_role("button", name="Remove Sari Wulandari", exact=True)).to_be_disabled()
                    expect(sari_role).to_be_disabled()
                    release()
                expect(page.get_by_text("This organization is not active, so its members can’t be changed.", exact=True)).to_be_visible()
                expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
                closed.clear()

            # The organization form is filled from a fresh copy only: an old one would save it back to active.
            page.goto(origin + "/system/organizations/nusantara")
            edit_org = page.get_by_role("button", name="Edit organization", exact=True)
            edit_org.click()
            page.locator("select[name=status]").select_option("suspended")
            hold_next[0] = len(reads) + 1
            page.get_by_role("button", name="Save organization", exact=True).click()
            wait_parked("the organization")
            visit("/system/organizations")
            expect(page.get_by_role("heading", name="Organizations", exact=True)).to_be_visible()
            release()
            hold_next[0] = len(reads) + 1
            visit("/system/organizations/nusantara")
            wait_parked("the organization")
            expect(edit_org).to_be_disabled()
            release()
            edit_org.click()
            expect(page.locator("select[name=status]")).to_have_value("suspended")
            closed.clear()

            # Suspending an organization you administer: the save is done, and nothing is offered until the console knows your access again.
            rosters["nusantara"].append(member("dewi", "admin"))
            page.goto(origin + "/system/organizations/nusantara")
            page.get_by_role("button", name="Edit organization", exact=True).click()
            page.locator("select[name=status]").select_option("suspended")
            hold_next[0] = "me"
            page.get_by_role("button", name="Save organization", exact=True).click()
            wait_parked("/v1/me")
            expect(page.get_by_role("button", name="Edit organization", exact=True)).to_be_visible()
            visit("/orgs/nusantara/members")
            expect(page.get_by_text("Dewi Anggraini (you)", exact=True)).to_be_visible()
            expect(page.get_by_text("Checking your access…", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_be_disabled()
            expect(page.get_by_role("button", name="Remove Sari Wulandari", exact=True)).to_be_disabled()
            expect(sari_role).to_be_disabled()
            shot("checking")
            release()
            expect(page.get_by_text("This organization is not active, so its members can’t be changed.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Add member", exact=True)).to_have_count(0)
            closed.clear()
            rosters["nusantara"].pop()

            # Adding yourself changes who you are here at once: the page moves to the member's view.
            page.goto(origin + "/orgs/nusantara/members")
            page.get_by_role("button", name="Add member", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add member")
            dialog.get_by_label("Email", exact=True).fill("dewi@noovoleum.example")
            dialog.get_by_label("Role", exact=True).click()
            page.get_by_role("option", name="admin", exact=True).click()
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(page.get_by_text("Dewi Anggraini (you)", exact=True)).to_be_visible()
            expect(page.get_by_text("Your organization role: Admin", exact=True)).to_be_visible()

            # Manage without read: the server takes the add, so the button stays, and nothing it refuses is asked for.
            rosters["nusantara"][:] = deepcopy(NUSANTARA)
            sign_in_as("dewi", platformOwner=True, orgManage=True)
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="You can’t see this organization’s members", exact=True)).to_be_visible()
            shot("manage-only")
            page.get_by_role("button", name="Add member", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add member")
            dialog.get_by_label("Email", exact=True).fill("putri@nusantara.example")
            dialog.get_by_role("button", name="Add member", exact=True).click()
            expect(dialog).to_have_count(0)
            assert writes[-1] == ("POST", "nusantara/members", {"email": "putri@nusantara.example", "role": "member"}), writes

            # Empty states for org workspace pages: members, roles, and allowed permissions (ceiling).
            # Only an operator can meet an empty list: anyone else reading it is on it.
            sign_in_as("dewi", **operator)
            rosters["nusantara"][:] = []
            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="No members yet", exact=True)).to_be_visible()
            expect(page.get_by_role("table")).to_have_count(0)
            add_empty = page.get_by_role("button", name="Add member", exact=True)
            expect(add_empty).to_be_visible()
            if phone:
                assert add_empty.bounding_box()["height"] >= 44
            add_empty.click()
            expect(page.get_by_role("dialog", name="Add member")).to_be_visible()
            page.get_by_role("dialog", name="Add member").get_by_role("button", name="Cancel", exact=True).click()
            expect(page.get_by_role("dialog", name="Add member")).to_have_count(0)

            rosters["nusantara"][:] = deepcopy(NUSANTARA)
            custom_roles.clear()
            fixture("**/v1/apps", [])
            sign_in_as("ratna")
            page.goto(origin + "/orgs/nusantara/roles")
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()
            new_role = page.get_by_role("link", name="New role", exact=True)
            expect(new_role).to_be_visible()
            if phone:
                assert new_role.bounding_box()["height"] >= 44
            new_role.click()
            expect(page.get_by_role("heading", name="New role", exact=True)).to_be_visible()
            page.get_by_role("link", name="Roles", exact=True).last.click()
            expect(page.get_by_role("heading", name="No custom roles yet", exact=True)).to_be_visible()

            # Apps and features, in Instance settings. Nothing to choose until an app publishes something.
            ceilings, saved = {"nusantara": {"everything": False, "permissions": ["auth:org:read", "warden:device:*"]}}, []
            refusal = []

            hold_ceiling_get, parked_ceiling = [False], []

            def ceiling(r):
                org = urlsplit(r.request.url).path.split("/")[3]
                if r.request.method == "PUT" and refusal:
                    return r.fulfill(status=403, json={"_tag": "Forbidden", "message": refusal.pop()})
                if r.request.method == "PUT":
                    saved.append(r.request.post_data_json)
                    ceilings[org] = {"everything": False, "permissions": sorted(f"{res}:{a}" for res, acts in saved[-1]["permissions"].items() for a in acts)}
                elif hold_ceiling_get[0]:
                    hold_ceiling_get[0] = False
                    parked_ceiling.append((r, deepcopy(ceilings.get(org, {"everything": False, "permissions": []}))))
                    return
                r.fulfill(json=ceilings.get(org, {"everything": False, "permissions": []}))
            page.route("**/v1/orgs/*/ceiling", ceiling)

            # Who uses what, answered from the same rows as everything else here: the roles of the organization, of the
            # one below it (Brantika), and any subtree custom role from an ancestor above, the people holding them, the
            # owners and administrators, and the app roles of the platform organization for those who may list them.
            catalog = []
            below = {"nusantara": ["brantika"]}
            above = {"brantika": ["nusantara"]}
            ceilings["brantika"] = {"everything": False, "permissions": ["nexus:box:read"]}
            custom_roles[:] = [
                {"id": "r1", "role": "dispatcher", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"},
                {"id": "r2", "role": "box_operator", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"},
                {"id": "r4", "role": "warden_ops", "permission": {"warden:device": ["decommission"]}, "createdAt": "2026-11-22T11:30:00Z"},
            ]
            brantika_roles[:] = [{"id": "b1", "role": "partner_view", "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"}]
            rosters["nusantara"][:] = [member("ratna", "owner"), member("devi", "member,dispatcher,box_operator"), member("budi", "member,box_operator"), member("sari", "member,warden_ops")]
            rosters["brantika"].append(member("tono", "member,partner_view"))
            hold_usage, parked_usage, usage_fail = [False], [], [False]

            def inside(perm, ceiling_):
                res, _, act = perm.rpartition(":")
                return ceiling_["everything"] or perm in ceiling_["permissions"] or f"{res}:*" in ceiling_["permissions"] or f"*:{act}" in ceiling_["permissions"]

            def dismiss_toasts():
                # "Saved" lies over the bar at the end for a few seconds: close it before the bar is used again.
                page.evaluate("document.querySelectorAll('[data-slot=toast] button[aria-label=Close]').forEach(b => b.click())")
                expect(page.locator("[data-slot=toast]")).to_have_count(0)

            def wait_parked_usage(count=1):
                for _ in range(100):
                    if len(parked_usage) >= count:
                        return
                    page.wait_for_timeout(50)
                raise AssertionError(f"usage read ({count}) was never asked for")

            def release_usage():
                req_u, body = parked_usage.pop(0)
                try:
                    req_u.fulfill(json=body)
                except Exception as err:
                    msg = str(err).lower()
                    if not any(w in msg for w in ("already handled", "aborted", "route", "target", "request")):
                        raise

            def usage(r):
                org = urlsplit(r.request.url).path.split("/")[4]
                if not viewer.get("orgRead"):
                    return refuse(r, 403, "forbidden")
                if usage_fail[0]:
                    return r.fulfill(status=500, json={"code": "unavailable"})
                items = []
                ancestors = above.get(org, [])
                for o in sorted([org] + below.get(org, []), key=NAMES.get):
                    # As the server: a permission counts only where every organization on the way up allows it too.
                    path_orgs = {o, org, *ancestors}
                    allowed = lambda p, path_orgs=path_orgs: all(inside(p, ceilings.get(x, {"everything": False, "permissions": []})) for x in path_orgs)
                    for word, name in (("owner", "Owners"), ("admin", "Administrators")) if o != "noovoleum" else ():  # there the words give nothing
                        holders = sorted(m["user"]["id"] for m in rosters[o] if word in m["role"].split(","))
                        perms = sorted(p for p in catalog if not p.startswith(("auth:", "sso:")) and allowed(p))
                        if holders and perms:  # like the read: a role that uses nothing there is not listed
                            items.append({"id": word, "name": name, "kind": "builtin", "org_id": o, "org_slug": o, "org_name": NAMES[o],
                                          "permissions": perms, "holders": holders})
                    for role_ in (custom_roles if o == "nusantara" else brantika_roles if o == "brantika" else []):
                        granted = sorted(f"{res}:{a}" for res, acts in role_["permission"].items() for a in acts if allowed(f"{res}:{a}"))
                        if granted:
                            items.append({"id": role_["role"], "name": role_["role"], "kind": "custom", "org_id": o, "org_slug": o, "org_name": NAMES[o],
                                          "permissions": granted, "holders": sorted(m["user"]["id"] for m in rosters[o] if role_["role"] in m["role"].split(","))})
                    if o == "noovoleum" and viewer.get("orgManage"):
                        for t in app_roles:
                            granted = sorted(p for p in t["permissions"] if allowed(p))
                            if granted:
                                items.append({"id": t["id"], "name": t["name"], "kind": "template", "org_id": o, "org_slug": o, "org_name": NAMES[o],
                                              "permissions": granted, "holders": sorted(t["members"])})
                root_allowed = lambda p: all(inside(p, ceilings.get(x, {"everything": False, "permissions": []})) for x in {org, *ancestors})
                for anc in ancestors:
                    for role_ in (custom_roles if anc == "nusantara" else []):
                        if not role_.get("appliesToDescendants"):
                            continue
                        granted = sorted(f"{res}:{a}" for res, acts in role_["permission"].items() for a in acts if root_allowed(f"{res}:{a}"))
                        if granted:
                            items.append({"id": role_["role"], "name": role_["role"], "kind": "custom", "org_id": anc, "org_slug": anc, "org_name": NAMES[anc],
                                          "from_above": True, "permissions": granted, "holders": sorted(m["user"]["id"] for m in rosters[anc] if role_["role"] in m["role"].split(","))})
                body = {"app_roles_included": bool(viewer.get("orgManage")), "roles": {"total": len(items), "items": items}}
                if hold_usage[0]:
                    hold_usage[0] = False
                    parked_usage.append((r, deepcopy(body)))
                    return
                r.fulfill(json=body)
            page.route("**/v1/engine/orgs/*/usage", usage)

            sign_in_as("dewi", **operator)
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_role("heading", name="No app permissions registered yet", exact=True)).to_be_visible()
            catalog[:] = ["auth:org:read", "nexus:box:read", "warden:device:commissioning", "warden:device:decommission"]
            fixture("**/v1/apps", [{"app": app, "audience": f"https://{app}.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": permissions} for app, permissions in
                                   (("auth", ["auth:org:read"]), ("nexus", ["nexus:box:read"]), ("warden", ["warden:device:commissioning", "warden:device:decommission"]))])
            # Seeing it is not changing it: no Save, and every box is off.
            page.goto(origin + "/system/organizations/nusantara")
            apps = page.get_by_role("list", name="Apps and features")
            expect(apps.get_by_role("listitem")).to_have_text(["NexusNot included", "WardenAll features"])  # nothing that administers Auth
            page.get_by_role("link", name="View", exact=True).click()
            expect(page.get_by_role("checkbox", name="nexus:box:read", exact=True)).to_be_disabled()
            expect(page.get_by_role("button", name="Save", exact=True)).to_have_count(0)
            # Who uses what is read with the page, for a viewer too: per app the roles and the people (each counted once), per
            # feature the roles; the roles stand behind the badge (accessible name names app/feature) and open on hover, tap, and Enter.
            nexus = page.get_by_role("region", name="Nexus", exact=True)
            expect(nexus.get_by_text("0 roles", exact=True)).to_be_visible()  # Nexus is not included
            warden_use = page.get_by_role("button", name="Warden: 2 roles, 2 people", exact=True)
            warden_dev_use = page.get_by_role("button", name="Warden, Device: 2 roles, 2 people", exact=True)
            expect(warden_use).to_be_visible()
            expect(warden_dev_use).to_be_visible()
            card = page.locator('[data-slot="hover-card-content"]')
            if phone:
                assert warden_use.bounding_box()["height"] >= 44
                warden_use.tap()
                expect(card.get_by_role("link", name="warden_ops", exact=True)).to_have_attribute("href", "/orgs/nusantara/roles/warden_ops?tab=permissions")
                card.evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
                assert card.get_by_role("link", name="warden_ops", exact=True).bounding_box()["height"] >= 44
                expect(card.get_by_text("Owners of Nusantara Energi", exact=True)).to_be_visible()
                warden_use.tap()
                expect(card).to_have_count(0)
            else:
                warden_use.hover()
                expect(card.get_by_role("link", name="warden_ops", exact=True)).to_have_attribute("href", "/orgs/nusantara/roles/warden_ops?tab=permissions")
                expect(card.get_by_text("Owners of Nusantara Energi", exact=True)).to_be_visible()
                expect(card.get_by_role("link", name="Owners of Nusantara Energi", exact=True)).to_have_count(0)  # no page for a built-in role
                page.mouse.move(0, 0)
                expect(card).to_have_count(0)
                warden_use.focus()
                warden_use.press("Enter")
                expect(card.get_by_role("link", name="warden_ops", exact=True)).to_be_visible()
                page.keyboard.press("Escape")
                expect(card).to_have_count(0)
            shot("org-apps-read")
            # App roles are counted only by those who may list them, and the page says when they are left out.
            sign_in_as("ratna", orgRead=True)
            page.reload()
            expect(page.get_by_text("App roles are not listed: your access doesn’t include them.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save", exact=True)).to_have_count(0)
            sign_in_as("dewi", **operator, ceilingManage=True)
            page.goto(origin + "/system/organizations/nusantara")
            shot("org-detail-apps")
            change = page.get_by_role("link", name="Change", exact=True)
            if phone:
                assert change.bounding_box()["height"] >= 44
            # B2 + round 3: hold the FIRST usage answer (Nexus excluded), add Nexus (pure addition still says unknown
            # while usage is reading), hold both the post-save ceiling GET (picker read-only) and post-save usage read
            # (old pre-save response never flashes stale numbers while the new answer is held).
            hold_usage[0] = True
            change.click()
            wait_parked_usage()
            bar = page.get_by_role("region", name="Unsaved changes", exact=True)
            save = page.get_by_role("button", name="Save", exact=True)  # the bar's: the page has no other while nothing changed
            commissioning = page.get_by_role("checkbox", name="warden:device:commissioning", exact=True)
            decommission = page.get_by_role("checkbox", name="warden:device:decommission", exact=True)
            nexus_read = page.get_by_role("checkbox", name="nexus:box:read", exact=True)
            expect(decommission).to_be_checked()  # by the stored wildcard
            expect(page.get_by_role("checkbox", name=re.compile("^auth:"))).to_have_count(0)
            expect(save).to_have_count(0)  # nothing changed yet, so nothing to save
            if phone:
                assert page.get_by_role("button", name="Warden: 2 of 2 allowed. Select several", exact=True).bounding_box()["height"] >= 44
            nexus_read.click()
            expect(bar).to_contain_text("Still reading who uses these features, so the effect is unknown.")
            expect(bar.get_by_text("No existing role loses access", exact=False)).to_have_count(0)
            shot("org-apps")
            hold_usage[0] = True
            hold_ceiling_get[0] = True
            save.click()
            expect(bar).to_have_count(0)  # saved: bar is gone
            for _ in range(100):
                if parked_ceiling:
                    break
                page.wait_for_timeout(50)
            assert parked_ceiling, "post-save ceiling GET was never asked for"
            expect(commissioning).to_be_disabled()  # picker stays read-only while saved limit reloads
            req_c, body_c = parked_ceiling.pop(0)
            req_c.fulfill(json=body_c)
            expect(commissioning).to_be_enabled()
            wait_parked_usage(2)
            release_usage()  # pre-save response arrives late: must be ignored, no numbers while new answer is held
            expect(page.get_by_role("button", name=re.compile(r": \d+ roles?, \d+ (?:person|people)$"))).to_have_count(0)
            expect(page.get_by_text("0 roles", exact=True)).to_have_count(0)
            release_usage()  # post-save usage answer lands
            # A wildcard nobody touched stays one: it also covers what the app adds later.
            assert saved == [{"permissions": {"auth:org": ["read"], "nexus:box": ["read"], "warden:device": ["*"]}}], saved
            saved.clear()
            expect(page.get_by_label("Notifications").get_by_text("Apps and features saved.", exact=False)).to_be_visible()
            dismiss_toasts()
            # The numbers follow the saved limit: Nexus is used by five roles held by five people, two of them in Brantika below: its owner and one with a role.
            expect(page.get_by_role("button", name="Nexus: 5 roles, 5 people", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Nexus, Box: 5 roles, 5 people", exact=True)).to_be_visible()
            expect(warden_use).to_be_visible()
            expect(warden_dev_use).to_be_visible()
            shot("org-apps-usage")
            # Taking away a feature only the owners have: one role, one person, named as owners and without a link.
            commissioning.click()
            expect(bar).to_contain_text("Taking away 1 feature affects 1 role (1 person)")
            expect(bar.get_by_text("Owners of Nusantara Energi", exact=True)).to_be_visible()
            expect(bar).to_contain_text("(1 person) lose Device: commissioning")
            expect(bar.get_by_role("link", name="Owners of Nusantara Energi", exact=True)).to_have_count(0)
            expect(bar).to_contain_text("1 removed")
            shot("org-apps-warning-one")
            # Discard brings the limit back and the bar goes.
            bar.get_by_role("button", name="Discard", exact=True).click()
            expect(bar).to_have_count(0)
            expect(commissioning).to_be_checked()
            expect(save).to_have_count(0)  # saved: nothing left to save
            # Two roles lose the other feature: the owners and one custom role, whose name opens the role.
            decommission.click()
            expect(bar).to_contain_text("Taking away 1 feature affects 2 roles (2 people)")
            expect(bar.get_by_role("link", name="warden_ops", exact=True)).to_have_attribute("href", "/orgs/nusantara/roles/warden_ops?tab=permissions")
            if phone:
                assert bar.get_by_role("link", name="warden_ops", exact=True).bounding_box()["height"] >= 44
            expect(bar).to_contain_text("warden_ops (1 person) loses Device: decommission")
            expect(bar).to_contain_text("Owners of Nusantara Energi (1 person) lose Device: decommission")
            shot("org-apps-warning")
            save.click()
            expect(bar).to_have_count(0)  # saved: bar is gone
            # Saving replaces the whole ceiling, so what this page does not show has to go back with it.
            assert saved == [{"permissions": {"auth:org": ["read"], "nexus:box": ["read"], "warden:device": ["commissioning"]}}], saved
            expect(page.get_by_label("Notifications").get_by_text("Apps and features saved.", exact=False)).to_be_visible()
            dismiss_toasts()
            # A limit counts for the organizations below too: the role in Brantika is named with its organization.
            # Discard in place restores Nexus; then S2 + M3: leaving asks first, staying keeps draft, discarding follows child role link.
            nexus_read.click()
            expect(bar).to_contain_text("Taking away 1 feature affects 5 roles (5 people)")
            child_link = bar.get_by_role("link", name="partner_view (Brantika Refinery)", exact=True)
            expect(child_link).to_have_attribute("href", "/orgs/brantika/roles/partner_view?tab=permissions")
            expect(bar).to_contain_text("partner_view (Brantika Refinery) (1 person) loses Box: read")
            expect(bar).to_contain_text("box_operator (2 people) loses Box: read")  # two people, each with two roles, each counted once
            shot("org-apps-warning-below")
            bar.get_by_role("button", name="Discard", exact=True).click()
            expect(bar).to_have_count(0)
            expect(nexus_read).to_be_checked()
            nexus_read.click()
            child_link.click()
            leave = page.get_by_role("alertdialog", name="Leave without saving?")
            expect(leave).to_be_visible()
            expect(leave).to_contain_text("You have unsaved changes to apps and features.")
            leave.get_by_role("button", name="Stay", exact=True).click()
            expect(leave).to_have_count(0)
            expect(nexus_read).not_to_be_checked()
            child_link.click()
            expect(leave).to_be_visible()
            leave.get_by_role("button", name="Discard and leave", exact=True).click()
            expect(page).to_have_url(origin + "/orgs/brantika/roles/partner_view?tab=permissions")
            expect(page.get_by_role("heading", name="partner_view", exact=True)).to_be_visible()
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_role("button", name="Nexus: 5 roles, 5 people", exact=True)).to_be_visible()
            # B2: holding a reconnect refresh (without any clock hack) makes the effect unknown, never "No existing role loses access".
            hold_usage[0] = True
            context.set_offline(True)
            context.set_offline(False)
            wait_parked_usage()
            commissioning.click()
            expect(bar).to_contain_text("unknown")
            expect(bar.get_by_text("No existing role loses access", exact=False)).to_have_count(0)
            expect(page.get_by_role("button", name=re.compile(r": \d+ roles?, \d+ (?:person|people)$"))).to_have_count(0)
            release_usage()
            expect(bar).to_contain_text("Taking away 1 feature affects 1 role (1 person)")
            bar.get_by_role("button", name="Discard", exact=True).click()
            expect(bar).to_have_count(0)
            # When who uses the features could not be read, the bar says the effect is unknown; it never says nobody.
            usage_fail[0] = True
            context.set_offline(True)
            context.set_offline(False)
            expect(page.get_by_text("Could not load who uses these features.", exact=True)).to_be_visible()
            commissioning.click()
            expect(bar).to_contain_text("Could not read who uses these features, so the effect is unknown.")
            expect(bar.get_by_text("Taking away", exact=False)).to_have_count(0)
            expect(page.get_by_role("button", name=re.compile(r": \d+ roles?, \d+ (?:person|people)$"))).to_have_count(0)  # no number while unknown
            expect(page.get_by_text("0 roles", exact=True)).to_have_count(0)
            shot("org-apps-unknown")
            bar.get_by_role("button", name="Discard", exact=True).click()
            expect(bar).to_have_count(0)
            usage_fail[0] = False
            page.get_by_role("button", name="Retry", exact=True).click()
            expect(page.get_by_role("button", name="Nexus: 5 roles, 5 people", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Nexus, Box: 5 roles, 5 people", exact=True)).to_be_visible()
            expect(page.get_by_text("Could not load who uses these features.", exact=True)).to_have_count(0)
            # B1 UI: a subtree custom role on the parent above appears on the child's page as losing access here (not ending).
            custom_roles.append({"id": "r_sub", "role": "regional_ops", "appliesToDescendants": True, "permission": {"nexus:box": ["read"]}, "createdAt": "2026-11-22T11:30:00Z"})
            rosters["nusantara"][3]["role"] = "member,warden_ops,regional_ops"
            page.goto(origin + "/system/organizations/brantika/apps")
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            expect(bar).to_contain_text("regional_ops (Nusantara Energi) (1 person) loses access here to Box: read.")
            bar.get_by_role("button", name="Discard", exact=True).click()
            custom_roles.pop()
            rosters["nusantara"][3]["role"] = "member,warden_ops"
            # M1 + S3 + S6: disambiguated same-name features across two apps, long role name wrapping in card, and scrollable warning list.
            long_role = "very_long_custom_role_name_for_wrapping_check_inside_the_card"
            saved_catalog = list(catalog)
            saved_ceiling_n = deepcopy(ceilings["nusantara"])
            saved_roles_n = deepcopy(custom_roles)
            catalog[:] = ["auth:org:read", "nexus:box:read", "warden:box:read", "warden:device:commissioning", "warden:device:decommission"]
            fixture("**/v1/apps", [{"app": app, "audience": f"https://{app}.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": permissions} for app, permissions in
                                   (("auth", ["auth:org:read"]), ("nexus", ["nexus:box:read"]), ("warden", ["warden:box:read", "warden:device:commissioning", "warden:device:decommission"]))])
            ceilings["nusantara"]["permissions"] = sorted(set(ceilings["nusantara"]["permissions"]) | {"warden:box:read"})
            custom_roles.append({"id": "r_long", "role": long_role, "permission": {"warden:box": ["read"], "warden:device": ["commissioning"]}, "createdAt": "2026-11-22T11:30:00Z"})
            for idx in range(12):
                custom_roles.append({"id": f"r_many_{idx}", "role": f"ops_team_{idx:02d}", "permission": {"warden:device": ["commissioning"]}, "createdAt": "2026-11-22T11:30:00Z"})
            page.goto(origin + "/system/organizations/nusantara/apps")
            warden_box_btn = page.get_by_role("button", name="Warden, Box: 2 roles, 1 person", exact=True)
            expect(warden_box_btn).to_be_visible()
            if phone:
                warden_box_btn.tap()
            else:
                warden_box_btn.focus()
                warden_box_btn.press("Enter")
            long_link = card.get_by_role("link", name=long_role, exact=True)
            expect(long_link).to_be_visible()
            card.evaluate("el => Promise.all(el.getAnimations().map(a => a.finished))")
            card_box, link_box = card.bounding_box(), long_link.bounding_box()
            assert link_box["x"] + link_box["width"] <= card_box["x"] + card_box["width"] + 2, (link_box, card_box)
            if phone:
                warden_box_btn.tap()
            else:
                page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            page.get_by_role("checkbox", name="nexus:box:read", exact=True).click()
            page.get_by_role("checkbox", name="warden:box:read", exact=True).click()
            expect(bar).to_contain_text("Nexus — Box: read")
            expect(bar).to_contain_text("Warden — Box: read")
            page.get_by_role("checkbox", name="warden:device:commissioning", exact=True).click()
            warn_list = bar.locator("ul")
            assert warn_list.evaluate("el => el.scrollHeight > el.clientHeight"), "long affected-roles list must scroll inside the bar"
            discard_btn = bar.get_by_role("button", name="Discard", exact=True)
            save_btn = bar.get_by_role("button", name="Save", exact=True)
            expect(discard_btn).to_be_in_viewport()
            expect(save_btn).to_be_in_viewport()
            assert save_btn.bounding_box()["x"] + save_btn.bounding_box()["width"] <= width, (save_btn.bounding_box(), width)
            discard_btn.click()
            catalog[:] = saved_catalog
            ceilings["nusantara"] = saved_ceiling_n
            custom_roles[:] = saved_roles_n
            fixture("**/v1/apps", [{"app": app, "audience": f"https://{app}.example", "updatedAt": "2026-11-20T00:00:00Z", "permissions": permissions} for app, permissions in
                                   (("auth", ["auth:org:read"]), ("nexus", ["nexus:box:read"]), ("warden", ["warden:device:commissioning", "warden:device:decommission"]))])
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_role("button", name="Nexus: 5 roles, 5 people", exact=True)).to_be_visible()
            # A refusal says why, and keeps the choice.
            refusal.append("This would remove access from the people who run Auth")
            nexus_read.click()
            save.click()
            expect(page.get_by_label("Notifications").get_by_text("This would remove access from the people who run Auth", exact=True)).to_be_visible()
            expect(nexus_read).not_to_be_checked()
            expect(bar).to_contain_text("Taking away 1 feature affects 5 roles (5 people)")
            nexus_read.click()
            expect(save).to_have_count(0)  # back to what is saved
            dismiss_toasts()
            if not phone:
                page.get_by_role("navigation", name="Breadcrumb").get_by_role("link", name="Nusantara Energi", exact=True).click()
                expect(apps.get_by_role("listitem").first).to_have_text("NexusAll features")
            # Nobody listed loses anything, but this reader does not see the app roles: the page does not promise that nobody does.
            rosters["nusantara"][0]["role"] = "member"
            sign_in_as("dewi", orgRead=True, ceilingManage=True)
            page.goto(origin + "/system/organizations/nusantara/apps")
            commissioning.click()
            expect(bar).to_contain_text("No role listed here loses access. App roles are not listed, so the effect on them is unknown.")
            bar.get_by_role("button", name="Discard", exact=True).click()
            expect(bar).to_have_count(0)
            rosters["nusantara"][0]["role"] = "owner"
            # The organization's own view names its apps and where more come from.
            sign_in_as("ratna")
            page.goto(origin + "/orgs/nusantara/roles")
            expect(page.get_by_text("This organization has Nexus and Warden. To add more, contact Noovoleum.", exact=True)).to_be_visible()
            # A ceiling that could not be read is never offered for saving: that would replace it with nothing.
            page.route("**/v1/orgs/*/ceiling", lambda r: r.fulfill(status=500, json={"code": "unavailable"}))
            sign_in_as("dewi", **operator, ceilingManage=True)
            page.goto(origin + "/system/organizations/nusantara/apps")
            expect(page.get_by_text("Could not load apps and features.", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Save", exact=True)).to_have_count(0)

            assert not refused, f"reads the server refuses: {refused}"
            assert not errors, errors
            context.close()
            print(f"PASS members {width}px {theme}: add refusal, add success, role descriptions, hold remove, touch targets")

        # 50-member realistic fixture with long names, long emails, and long custom role names at desktop, breakpoint, and phone widths.
        for width, theme in [(1440, "light"), (1440, "dark"), (768, "light"), (390, "light"), (390, "dark")]:
            phone = width < 768
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"if (location.origin === {json.dumps(origin)}) localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))

            def lfixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            lfixture("**/api/auth/**", None)
            lfixture("**/v1/me", ME)
            lfixture("**/v1/me/apps", [])
            lfixture("**/v1/me/apps/overview", [])
            lfixture("**/v1/meta", {"issuer": "https://auth.noovoleum.example/api/auth", "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            lfixture("**/v1/setup", {"code": "not_found"}, 404)
            lfixture("**/api/auth/organization/get-full-organization?*", {**ME["orgs"][0], "members": LARGE_MEMBERS})
            lfixture("**/api/auth/organization/list-roles?*", LARGE_ROLES)

            page.goto(origin + "/orgs/nusantara/members")
            expect(page.get_by_role("heading", name="Members", exact=True)).to_be_visible()
            expect(page.locator("tbody tr")).to_have_count(50)
            page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")

            overflow = page.evaluate("""() => {
                const issues = [];
                if (document.documentElement.scrollWidth > innerWidth) {
                    issues.push(`page scrollWidth ${document.documentElement.scrollWidth} > innerWidth ${innerWidth}`);
                }
                const card = document.querySelector('[data-slot="card"]');
                const tc = document.querySelector('[data-slot="table-container"]');
                const cardRect = card?.getBoundingClientRect();
                if (tc && tc.scrollWidth > tc.clientWidth + 1) {
                    issues.push(`table-container scrollWidth ${tc.scrollWidth} > clientWidth ${tc.clientWidth}`);
                }
                document.querySelectorAll('tbody tr').forEach((tr, idx) => {
                    const trRect = tr.getBoundingClientRect();
                    if (cardRect && trRect.right > cardRect.right + 1) {
                        issues.push(`row ${idx} right ${trRect.right} > card right ${cardRect.right}`);
                    }
                    tr.querySelectorAll('td').forEach((td, ci) => {
                        if (td.scrollWidth > td.clientWidth + 1) {
                            issues.push(`row ${idx} col ${ci} td scrollWidth ${td.scrollWidth} > clientWidth ${td.clientWidth}`);
                        }
                        td.querySelectorAll('button').forEach((btn) => {
                            const br = btn.getBoundingClientRect();
                            if (cardRect && br.right > cardRect.right + 1) {
                                issues.push(`row ${idx} col ${ci} button right ${br.right} > card right ${cardRect.right}`);
                            }
                        });
                    });
                });
                return issues;
            }""")
            assert not overflow, f"large {width}px {theme} layout overflow: {overflow[:5]}"
            if phone:
                for control in (page.get_by_label("Edit roles of Muhammad Raditya Kusumawijaya Prawiranegara", exact=True), page.get_by_role("button", name="Remove Muhammad Raditya Kusumawijaya Prawiranegara", exact=True)):
                    assert control.bounding_box()["height"] >= 44
            if screenshots and width in (1440, 390):
                page.screenshot(path=f"{screenshots}/members-large-{width}-{theme}.png", animations="disabled")
            finding = page.get_by_role("searchbox", name="Search members", exact=True)
            finding.fill("regional_station raditya")
            expect(page.locator("tbody tr")).to_have_count(1)
            finding.fill("nobody at all")
            expect(page.get_by_text("No members match.", exact=True)).to_be_visible()
            finding.fill("raditya")
            page.get_by_label("Edit roles of Muhammad Raditya Kusumawijaya Prawiranegara", exact=True).click()
            expect(page.get_by_role("option", name=re.compile("^regional_station_operations_lead"))).to_have_attribute("aria-checked", "true")
            expect(page.get_by_role("option", name=re.compile("^station_observer_readonly_audit"))).to_contain_text("0 permissions")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"large {width}px {theme}: the picker overflows"
            if screenshots and width in (1440, 390):
                page.screenshot(path=f"{screenshots}/members-large-roles-{width}-{theme}.png", animations="disabled")

            assert not errors, errors
            context.close()
            print(f"PASS members-large {width}px {theme}: 50 rows, long names/roles, zero overflow, role descriptions")
