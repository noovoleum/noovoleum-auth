"""Drive every ui-sdk-backed primitive in the built private design playground; synthetic content only."""
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class Site(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


design = Path(os.environ.get("AUTH_DESIGN", "dist/developer/design")).resolve()
assert (design / "design.html").is_file(), "Build the private design bundle first (bun run build)"
screenshots = os.environ.get("AUTH_SCREENSHOTS")
AUTH_THEME = os.environ.get("AUTH_THEME")
assert AUTH_THEME in (None, "", "1440-light", "1440-dark", "390-light", "390-dark"), f"AUTH_THEME names no combination: {AUTH_THEME}"
if screenshots:
    Path(screenshots).mkdir(exist_ok=True)

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=design)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}/design.html"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        # AUTH_THEME="390-light" runs one combination only (mutation checks); CI runs all four.
        for width, theme in [c for c in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")] if not os.environ.get("AUTH_THEME") or f"{c[0]}-{c[1]}" == os.environ["AUTH_THEME"]]:
            page = browser.new_page(viewport={"width": width, "height": 900}, color_scheme=theme)
            page.set_default_timeout(4000)
            page.add_init_script(f"localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))

            def settle():
                page.wait_for_function("() => !document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)")

            def shot(name):
                settle()
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png")

            def section(anchor):
                page.goto(f"{base}#{anchor}")
                page.wait_for_load_state("networkidle")

            # Dialog: opens modal in the top layer, traps focus, Escape closes and returns focus to the trigger.
            section("overlays")
            trigger = page.get_by_role("button", name="Form dialog", exact=True)
            trigger.click()
            dialog = page.get_by_role("dialog", name="Create organization")
            expect(dialog).to_be_visible()
            assert dialog.get_attribute("aria-modal") == "true", "Dialog is not modal"
            r = page.locator('[data-slot="dialog-backdrop"]').bounding_box()
            assert r and r["width"] >= width - 1 and r["height"] >= 899, f"dialog-backdrop does not cover the viewport: {r}"
            assert page.locator("button", has_text="Side sheet").evaluate("el => !!el.closest('[inert]')"), "Page behind the dialog is still interactive"
            shot("dialog")
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(0)
            expect(trigger).to_be_focused()

            # AlertDialog: Cancel closes it.
            page.get_by_role("button", name="Confirm dialog", exact=True).click()
            alert = page.get_by_role("alertdialog", name="Remove member?")
            expect(alert).to_be_visible()
            alert.get_by_role("button", name="Cancel", exact=True).click()
            expect(alert).to_have_count(0)

            # Sheet (ui-sdk Drawer): opens from the right edge, close button dismisses it.
            page.get_by_role("button", name="Side sheet", exact=True).click()
            sheet = page.get_by_role("dialog", name="Member detail")
            expect(sheet).to_be_visible()
            # Wait for the slide-in to settle, then it must sit flush against the right edge.
            page.wait_for_function("w => { const r = document.querySelector('[data-slot=drawer-content]')?.getBoundingClientRect(); return r && Math.abs(r.right - w) < 2 }", arg=width, timeout=3000)
            box = sheet.bounding_box()
            assert box and box["x"] >= 0 and box["width"] <= width, f"Sheet overflows the viewport: {box}"
            shot("sheet")
            for slot in ("drawer-backdrop",):
                r = page.locator(f'[data-slot="{slot}"]').bounding_box()
                assert r and r["width"] >= width - 1 and r["height"] >= 899, f"{slot} does not cover the viewport: {r}"
            sheet.get_by_role("button", name="Close", exact=True).click()
            expect(sheet).to_have_count(0)

            # Popover: anchored below its trigger.
            pop_trigger = page.get_by_role("button", name="Popover", exact=True)
            pop_trigger.click()
            pop = page.get_by_text("Ceiling raise", exact=True)
            expect(pop).to_be_visible()
            settle()
            assert pop.bounding_box()["y"] > pop_trigger.bounding_box()["y"], "Popover not anchored below trigger"
            page.keyboard.press("Escape")
            expect(pop).to_be_hidden()

            # DropdownMenu: keyboard navigation over menu items.
            page.get_by_role("button", name="Actions", exact=True).click()
            menu = page.get_by_role("menu")
            expect(menu).to_be_visible()
            expect(menu.get_by_role("menuitem")).to_have_count(3)
            shot("menu")
            page.keyboard.press("Escape")
            expect(menu).to_have_count(0)

            # Select, Switch, Checkbox.
            section("forms")
            trigger = page.get_by_role("combobox", name="Select", exact=True)
            expect(trigger).to_contain_text("Pick a role…")
            trigger.click()
            page.get_by_role("option", name="Admin", exact=True).click()
            expect(trigger).to_contain_text("Admin")
            switch = page.get_by_role("switch", name="Require MFA for admins (on)")
            switch.click()
            off = page.get_by_role("switch", name="Require MFA for admins (off)")
            expect(off).not_to_be_checked()
            settle()
            assert off.evaluate("el => el.hasAttribute('data-unchecked') && !el.hasAttribute('data-checked')"), "Switch styling hooks disagree with aria-checked"
            mixed = page.get_by_role("checkbox", name="Tri-state checkbox")
            expect(mixed).to_have_attribute("aria-checked", "mixed")
            shot("forms")

            # Tabs, Collapsible.
            section("navigation")
            page.get_by_role("tab", name="Clients", exact=True).click()
            expect(page.get_by_role("tab", name="Clients", exact=True)).to_have_attribute("aria-selected", "true")
            page.get_by_role("button", name="Org scopes").click()
            expect(page.get_by_role("button", name="Org scopes")).to_have_attribute("aria-expanded", "true")

            # Radio group: arrow keys move the selection.
            section("radio-group")
            email = page.get_by_role("radio", name="Email", exact=True)
            expect(email).to_be_checked()
            email.focus()
            page.keyboard.press("ArrowDown")
            expect(page.get_by_role("radio", name="Push (ucollect app)", exact=True)).to_be_checked()

            # Toggle group: single keeps one, multiple keeps several.
            section("toggle-group")
            rng = page.get_by_role("group", name="Range default")
            rng.get_by_role("button", name="30d", exact=True).click()
            expect(rng.get_by_role("button", name="30d", exact=True)).to_have_attribute("aria-pressed", "true")
            expect(rng.get_by_role("button", name="7d", exact=True)).to_have_attribute("aria-pressed", "false")

            # Tooltip on hover.
            if width > 400:
                section("kbd-tooltips")
                page.get_by_role("button", name="top", exact=True).hover()
                expect(page.get_by_role("tooltip").filter(has_text="Opens on the top")).to_be_visible()

            # Command palette: filters and runs an item.
            section("command-menu")
            box = page.get_by_role("combobox", name="Type a command or station id…")
            box.fill("export")
            expect(page.get_by_role("option").filter(has_text="Export members").first).to_be_visible()
            assert page.locator('[data-slot="command-empty"]').first.evaluate("el => el.getBoundingClientRect().height === 0"), "Empty slot takes space while results show"
            shot("command")

            # Toasts render with their type.
            section("feedback")
            page.get_by_role("button", name="Success", exact=True).click()
            toast = page.locator('[data-slot="toast"][data-type="success"]').filter(has_text="Member invited")
            expect(toast).to_be_visible()
            shot("toast")

            # AppShell (@noovoleum/ui): picking an app or an organization changes the live specimen and closes the popup.
            section("app-shell")
            page.get_by_role("button", name="Switch app").first.click()
            expect(page.get_by_text("Noovoleum apps", exact=True)).to_be_visible()
            page.get_by_role("button", name="Warden Field operations").click()
            expect(page.get_by_text("Noovoleum apps", exact=True)).to_be_hidden()
            expect(page.get_by_role("button", name="Switch app (current: Warden)", exact=True)).to_be_visible()
            page.get_by_role("button", name="Switch organization", exact=False).click()
            page.get_by_role("option", name="Nusantara admin", exact=True).click()
            expect(page.get_by_text("Warden for Nusantara", exact=True)).to_be_visible()
            page.get_by_role("button", name="Dago Atas", exact=True).click()
            expect(page.get_by_role("navigation", name="Breadcrumb").locator("[aria-current=page]")).to_have_text("Dago Atas")

            # Data table (@noovoleum/ui/table): the column titles sort, and the sort is named.
            section("data-table")
            if width >= 400:  # column titles sort where they are drawn; a phone sorts through its own tools, not here
                member = page.get_by_role("table", name="Members").get_by_role("columnheader", name="Member")
                member.get_by_role("button").click()
                expect(member).to_have_attribute("aria-sort", "ascending")
                expect(page.get_by_role("table", name="Members").get_by_role("row").nth(1)).to_contain_text("Ari Pratama")
                member.get_by_role("button").click()
                expect(member).to_have_attribute("aria-sort", "descending")

            # Person (@noovoleum/ui): picture or initials, name, email below; without a name the email stands in with
            # "No name set"; "(you)" marks the signed-in person; a picture address replaces the initials once it loads.
            section("person")
            expect(page.get_by_text("BH", exact=True)).to_be_visible()
            expect(page.get_by_text("Budi Halim", exact=True)).to_be_visible()
            expect(page.get_by_text("budi.halim@example.com", exact=True)).to_be_visible()
            expect(page.get_by_text("indah.kusuma@example.com", exact=True)).to_be_visible()
            expect(page.locator('[data-slot="person"]').get_by_text("No name set", exact=True)).to_be_visible()
            expect(page.get_by_text("Ratna Wibowo (you)")).to_be_visible()
            pictured = page.locator('[data-slot="person"] img')
            expect(pictured).to_have_count(1)
            assert (pictured.get_attribute("src") or "").startswith("data:image/svg+xml"), pictured.get_attribute("src")
            expect(pictured).to_be_visible()
            shot("person")

            # Rows that open in place: sorted by a column, opened under itself, the row menu, Load more, the phone form,
            # and every state a list needs: loading, failed, nothing yet, no result, and one this person may only see.
            section("rows-open")
            table = page.get_by_role("table", name="Connections")
            rows = table.locator("tbody tr[data-slot=table-row]")
            names = lambda: [t.strip() for t in table.locator("tr[data-slot=table-row] [data-slot=row-toggle]").all_inner_texts()]
            expect(rows).to_have_count(4)
            assert names()[:4] == ["Hermes", "Executor", "Claude Code", "Monthly stock report"], names()  # the latest use first, four of six
            expect(table.locator("tr[data-agent=agt_7f3a9c21d4e8]")).to_be_visible()  # a page's own row attributes land on its rows
            expect(page.get_by_text("4 of 6 shown", exact=True)).to_be_visible()
            expect(table.get_by_text("Can register", exact=True)).to_have_css("padding-left", "8px")  # a toned badge keeps the badge's padding
            extents = page.get_by_role("group", name="Show").evaluate('g => [...g.children].map((b) => { const range = document.createRange(); range.selectNodeContents(b); const words = range.getBoundingClientRect(); return { box: b.getBoundingClientRect().width, words: words.right - words.left, left: words.left, right: words.right } })')
            assert all(e["box"] - e["words"] <= 2 for e in extents), extents  # each view as wide as its words
            assert all(extents[i]["right"] < extents[i + 1]["left"] for i in range(len(extents) - 1)), extents  # no overlap
            page.get_by_role("button", name="Load more", exact=True).click()
            expect(rows).to_have_count(6)
            expect(page.get_by_role("button", name="Load more", exact=True)).to_have_count(0)
            if width >= 400:
                table.get_by_role("columnheader", name="Connection").get_by_role("button").click()
                assert names()[:2] == ["Claude Code", "Claude Code"], names()
            toggle = table.get_by_role("button", name="Claude Code", exact=True).first
            toggle.click()
            expect(toggle).to_have_attribute("aria-expanded", "true")
            expect(toggle.locator("xpath=ancestor::tr[1]")).to_have_attribute("aria-current", "true")
            detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
            expect(detail.get_by_text("See everything in Warden", exact=True)).to_be_visible()
            expect(detail.get_by_text("See everything in Nexus", exact=True)).to_be_visible()
            shot("rows-open-detail")
            table.get_by_role("button", name="Actions for Executor", exact=True).click()
            menu = page.get_by_role("menu")
            expect(menu.get_by_role("menuitem", name="Copy connection ID", exact=True)).to_be_visible()
            if width < 400:
                for item in menu.get_by_role("menuitem").all():
                    assert item.bounding_box()["height"] >= 40, (item, item.bounding_box())
            page.keyboard.press("Escape")
            expect(menu).to_have_count(0)
            detail.get_by_role("button", name="Disconnect", exact=True).focus()
            page.keyboard.press("Escape")  # inside the open row: it closes and the focus returns to its name
            expect(detail).to_have_count(0)
            expect(toggle).to_be_focused()
            if width < 400:  # two lines per row, no heading row, and the actions still at hand
                expect(table.get_by_role("columnheader")).to_have_count(0)
                expect(toggle.get_by_text("Claude Code", exact=True)).to_be_visible()  # the name leads the first line, whatever width its column has on desktop
                for b in (toggle, table.get_by_role("button", name="Actions for Executor", exact=True)):
                    assert b.bounding_box()["height"] >= 40, (b, b.bounding_box())
                row = toggle.locator("xpath=ancestor::tr[1]")
                assert row.get_by_text("See only", exact=True).bounding_box()["y"] > toggle.bounding_box()["y"], "the second line is under the first"
            shot("rows-open")
            state = page.get_by_role("group", name="Table state")
            state.get_by_role("button", name="loading", exact=True).click()
            expect(page.get_by_role("status", name="Loading connections", exact=True)).to_be_visible()
            shot("rows-loading")
            state.get_by_role("button", name="failed", exact=True).click()
            failed = page.get_by_role("alert").filter(has_text="Could not load your connections")
            expect(failed).to_be_visible()
            shot("rows-failed")
            failed.get_by_role("button", name="Retry", exact=True).click()
            expect(table).to_be_visible()
            state.get_by_role("button", name="nothing", exact=True).click()
            expect(page.get_by_role("heading", name="Nothing is connected.", exact=True)).to_be_visible()
            shot("rows-nothing")
            state.get_by_role("button", name="no-result", exact=True).click()
            expect(page.get_by_role("heading", name="No connection matches", exact=True)).to_be_visible()
            if width >= 1024:
                expect(page.get_by_role("searchbox", name="Search connections")).to_be_visible()  # the toolbar stays; only the table gave way
            page.get_by_role("button", name="Clear search", exact=True).click()
            expect(table).to_be_visible()
            state.get_by_role("button", name="read-only", exact=True).click()
            notice = page.get_by_role("status").filter(has_text="only the person who approved them can end them")
            expect(notice).to_be_visible()
            toggle.click()  # the row still opens, but nothing in it or in its menu ends the connection
            detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
            expect(detail.get_by_text("See everything in Warden", exact=True)).to_be_visible()
            expect(detail.get_by_role("button", name="Disconnect", exact=True)).to_have_count(0)
            table.get_by_role("button", name="Actions for Executor", exact=True).click()
            expect(page.get_by_role("menu").get_by_role("menuitem", name="Disconnect", exact=True)).to_have_count(0)
            page.keyboard.press("Escape")
            shot("rows-read-only")
            # Ending one from the opened row: the question stays until Cancel, Escape or Disconnect.
            state.get_by_role("button", name="ready", exact=True).click()
            if toggle.get_attribute("aria-expanded") != "true":
                toggle.click()  # the row that was open under read-only stayed open
            detail = page.locator(f"[id='{toggle.get_attribute('aria-controls')}']")
            detail.get_by_role("button", name="Disconnect", exact=True).click()
            ask = detail.get_by_role("group", name="Disconnect Claude Code?", exact=True)
            expect(ask.get_by_role("button", name="Cancel", exact=True)).to_be_focused()
            page.keyboard.press("Escape")
            expect(ask).to_have_count(0)
            detail.get_by_role("button", name="Disconnect", exact=True).click()
            ask.get_by_role("button", name="Disconnect", exact=True).click()
            expect(rows).to_have_count(5)
            expect(detail).to_have_count(0)

            assert not errors, errors
            page.close()
            print(f"PASS primitives {width}px {theme}: dialog, alert dialog, sheet, popover, menu, select, switch, tabs, collapsible, radio, toggle group, tooltip, command, toast, app shell, data table, rows that open in place")
