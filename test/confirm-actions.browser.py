"""ConfirmButton gestures (type / hold / double) against the built design board — no live accounts.

The board bundle is self-contained (no /v1 calls), so this serves dist/ directly: the console SPA
falls back to /index.html while /developer/design/design.html is the private design bundle.
Covers: type stays disabled until the exact text; hold released early cancels and a full hold fires
once (pointer and keyboard); double needs two clicks within 3 s and resets after the window and after
firing. Screenshots of each mode mid-gesture at 1440/390, light/dark.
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
        path = urlsplit(self.path).path
        if not Path(path).suffix and not path.startswith("/developer/"):
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


dist = Path(os.environ.get("AUTH_DIST", "dist")).resolve()
assert (dist / "web" / "index.html").is_file(), "Build the Auth web bundle first"
assert (dist / "developer" / "design" / "design.html").is_file(), "Build the private design bundle first"
screenshots = os.environ.get("AUTH_SCREENSHOTS")
if screenshots:
    Path(screenshots).mkdir(parents=True, exist_ok=True)

BOARD = "/developer/design/design.html#confirm-button"

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=dist)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            page = context.new_page()
            page.set_default_timeout(5000)
            page.add_init_script(f"localStorage.theme = {json.dumps(theme)}")
            errors = []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))

            def shot(name, gesture=False):
                if not gesture:
                    page.wait_for_function("!document.querySelector('[data-starting-style],[data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')")
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name}: horizontal overflow"
                if screenshots:
                    page.screenshot(path=f"{screenshots}/confirm-{name}-{width}-{theme}.png", animations="allow" if gesture else "disabled")

            page.goto(origin + BOARD)
            expect(page.get_by_role("heading", name="ConfirmButton", exact=True)).to_be_visible()
            log = page.get_by_role("log", name="Fired actions")
            expect(log.get_by_text("Nothing fired yet — make a gesture above.", exact=True)).to_be_visible()

            # type: the confirm button stays disabled until the exact text is typed.
            trigger = page.get_by_role("button", name="Delete demo workspace", exact=True)
            trigger.click()
            dialog = page.get_by_role("alertdialog", name="Delete demo workspace")
            confirm = dialog.get_by_role("button", name="Confirm", exact=True)
            expect(confirm).to_be_disabled()
            field = dialog.get_by_label("Type demo-workspace")
            field.fill("demo")
            expect(confirm).to_be_disabled()
            field.fill("Demo-Workspace")
            expect(confirm).to_be_disabled()
            field.fill("demo-workspace")
            expect(confirm).to_be_enabled()
            shot("type-filled")
            confirm.click()
            expect(dialog).to_have_count(0)
            expect(log.get_by_text("workspace deleted", exact=True)).to_have_count(1)
            trigger.click()
            expect(page.get_by_role("alertdialog").get_by_role("button", name="Confirm", exact=True)).to_be_disabled()
            page.keyboard.press("Escape")
            expect(page.get_by_role("alertdialog")).to_have_count(0)

            # hold: releasing early cancels; a full press fires exactly once.
            hold_btn = page.get_by_role("button", name="Remove demo member", exact=True)
            hold_btn.scroll_into_view_if_needed()
            box = hold_btn.bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            page.mouse.move(x, y)
            page.mouse.down()
            page.wait_for_timeout(400)
            page.mouse.up()
            expect(page.get_by_role("status").filter(has_text="Hold to confirm")).to_be_visible()  # a short press says how, visibly
            assert hold_btn.bounding_box() == box, (hold_btn.bounding_box(), box)  # ...beside the button: the target never moves
            tip = page.get_by_role("status").filter(has_text="Hold to confirm").bounding_box()
            note_box = page.get_by_text("A progress fill sweeps the button while held.", exact=False).bounding_box()
            assert tip["y"] + tip["height"] <= note_box["y"], (tip, note_box)  # ...and never covers the text below
            page.wait_for_timeout(1200)  # past the deadline: an abandoned hold must never mature
            expect(log.get_by_text("member removed", exact=True)).to_have_count(0)
            # chorded release: primary up while another button stays down only sends pointermove, never pointerup
            page.mouse.down()
            page.wait_for_timeout(200)
            page.mouse.down(button="middle")
            page.mouse.up()
            page.wait_for_timeout(1300)
            page.mouse.up(button="middle")
            expect(log.get_by_text("member removed", exact=True)).to_have_count(0)
            if phone:
                # touch drift: the finger is captured to the button, so pointerleave never fires; moving off still cancels
                cdp = context.new_cdp_session(page)
                touch = lambda kind, px, py: cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [] if kind == "touchEnd" else [{"x": px, "y": py}]})
                touch("touchStart", x, y)
                page.wait_for_timeout(300)
                touch("touchMove", x, y + 200)
                touch("touchMove", x, y)
                page.wait_for_timeout(1300)
                touch("touchEnd", x, y)
                expect(log.get_by_text("member removed", exact=True)).to_have_count(0)
                b = hold_btn.bounding_box()  # a touch drag may scroll the page natively: re-aim at the button
                x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
                touch("touchStart", x, y)
                page.wait_for_timeout(1500)
                touch("touchEnd", x, y)
                expect(log.get_by_text("member removed", exact=True)).to_have_count(1)  # a full touch hold still fires
                page.wait_for_timeout(600)
                expect(log.get_by_text("member removed", exact=True)).to_have_count(1)
            # drifting off the button mid-hold cancels, even if the pointer comes back
            page.mouse.move(x, y)  # aim at the button where it is now (a touch drag above may have scrolled the page)
            page.mouse.down()
            expect(hold_btn.locator("span[aria-hidden]").first).to_have_class(re.compile(r"\bw-full\b"))  # the hold really started
            page.wait_for_timeout(300)
            page.mouse.move(x, y + 200)
            page.mouse.move(x, y)
            page.wait_for_timeout(1300)
            page.mouse.up()
            base = 1 if phone else 0  # the full touch hold above fired once on phones
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base)
            page.mouse.move(x, y)
            page.mouse.down()
            page.wait_for_timeout(500)
            shot("hold-mid", gesture=True)
            page.wait_for_timeout(1200)
            page.mouse.up()
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 1)
            page.wait_for_timeout(600)
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 1)

            # keyboard hold: Space works like the pointer; an early key-up cancels.
            hold_btn.focus()
            page.keyboard.down("Space")
            page.wait_for_timeout(300)
            page.keyboard.up("Space")
            page.wait_for_timeout(1200)
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 1)
            hold_btn.focus()
            page.keyboard.down("Space")
            page.wait_for_timeout(300)
            page.keyboard.press("Tab")  # focus leaves: the keyup will land elsewhere
            page.wait_for_timeout(1300)
            page.keyboard.up("Space")
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 1)
            hold_btn.focus()
            page.keyboard.press("Enter")  # a plain Enter press is not a hold
            page.wait_for_timeout(1300)
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 1)
            page.keyboard.down("Space")
            page.wait_for_timeout(1500)
            page.keyboard.up("Space")
            expect(log.get_by_text("member removed", exact=True)).to_have_count(base + 2)

            # double: two clicks within 3 s fire once; the arm resets after the window and after firing.
            dbl = page.get_by_role("button", name="Remove demo redirect", exact=True)
            dbl.scroll_into_view_if_needed()
            dbl.click()
            expect(dbl).to_contain_text("Click again to confirm")
            # Armed reads as destructive in both themes (the outline variant's dark:border-input must not win).
            dbl.evaluate("b => Promise.all(b.getAnimations().map(a => a.finished))")
            armed = dbl.evaluate("b => { const s = getComputedStyle(b), probe = document.createElement('i'); probe.style.color = 'var(--destructive)'; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return [s.borderTopColor, s.color, want] }")
            assert armed[0] == armed[2] and armed[1] == armed[2], armed
            shot("double-armed", gesture=True)
            page.wait_for_timeout(3200)
            expect(dbl).to_contain_text("Remove demo redirect")
            dbl.click()
            expect(dbl).to_contain_text("Click again to confirm")
            dbl.click()
            expect(log.get_by_text("redirect removed", exact=True)).to_have_count(1)
            expect(dbl).to_contain_text("Remove demo redirect")
            dbl.click()  # third click: arms again, does not fire
            expect(log.get_by_text("redirect removed", exact=True)).to_have_count(1)
            expect(dbl).to_contain_text("Click again to confirm")
            page.wait_for_timeout(3200)
            dbl.focus()
            page.keyboard.down("Enter")
            page.keyboard.down("Enter")  # trusted auto-repeat (repeat=true): must not fire a second activation
            page.wait_for_timeout(200)
            page.keyboard.up("Enter")
            expect(log.get_by_text("redirect removed", exact=True)).to_have_count(1)  # one held key = one activation

            assert not errors, errors
            context.close()
            print(f"PASS confirm-actions {width}px {theme}: type gate, hold cancel/fire-once, keyboard hold, double arm/reset")
