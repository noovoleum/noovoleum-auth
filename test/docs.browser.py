"""Developer documents against the built bundles with synthetic HTTP fixtures (no live accounts or secrets).

Opens every document, public (dist/web) and internal (the private build in dist/developer/docs, served here the way the
server serves it to a reader holding the permission), and checks the rendering against the sources: as many tables, code
blocks, nested list items and ordered lists as the source has; no Markdown syntax left in the text; ordered lists count
on; every link leads somewhere; nothing scrolls sideways at 390 px; light and dark. Then the address (?doc=), back and
forward, "On this page", headings reachable with #, and the documents loading only when their page is opened.
"""
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parents[1]
web = Path(os.environ.get("AUTH_WEB", "dist/web")).resolve()
private = Path(os.environ.get("AUTH_DEVELOPER", web.parent / "developer")).resolve()
assert (web / "index.html").is_file(), "Build the Auth web bundle first"
assert (private / "docs" / "docs.html").is_file(), "Build the private docs bundle too (bun run build)"
screenshots = os.environ.get("AUTH_SCREENSHOTS")
if screenshots:
    Path(screenshots).mkdir(parents=True, exist_ok=True)


class Site(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not Path(urlsplit(self.path).path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def log_message(self, *_):
        pass


def documents(manifest):
    """slug → repository file, and the slugs the list shows, read from the page's own manifest."""
    entries = re.findall(r"(\{[^{}]*slug: \"([^\"]+)\"[^{}]*\})", (root / manifest).read_text())
    files = {slug: re.search(r'file: "([^"]+)"', body)[1] for body, slug in entries}
    listed = [slug for body, slug in entries if "listed: false" not in body]
    return files, listed


PUBLIC, PUBLIC_LISTED = documents("web/src/console/dev/docs/public.ts")
INTERNAL, INTERNAL_LISTED = documents("web/src/console/dev/internal-docs.ts")
assert len(PUBLIC_LISTED) == 3 and len(PUBLIC) == 4 and len(INTERNAL_LISTED) == 5, (PUBLIC, INTERNAL)


def source(path):
    """What a document's source says its page must have."""
    lines = (root / path).read_text().split("\n")
    counts = {"table": 0, "pre": 0, "li li": 0, "ol": []}  # ol: the first number of each ordered list
    fence, ordered, panel, hidden = False, {}, 0, False
    for i, line in enumerate(lines):
        stripped = line.lstrip()
        if stripped.startswith(("<Tabs ", "<Tabs>")):
            panel = 0
        if stripped.startswith("<TabsContent"):
            panel += 1
            hidden = panel > 1  # an .mdx page shows one tab panel at a time: the others are not on the page
        if stripped.startswith("</TabsContent"):
            hidden = False
        if hidden:
            continue
        if line.startswith("```"):
            if not fence:
                counts["pre"] += 1
            fence, ordered = not fence, {}
            continue
        if fence:
            continue
        if line.lstrip().startswith("|") and i + 1 < len(lines) and re.fullmatch(r"\|[\s:|-]+\|", lines[i + 1].strip()):
            counts["table"] += 1
        if re.match(r"^\s{2,}(?:[-*+]|\d+[.)])\s", line):
            counts["li li"] += 1
        item = re.match(r"^(\s*)(\d+)[.)]\s", line)
        if item:
            depth = len(item[1])
            if depth not in ordered:
                counts["ol"].append(int(item[2]))
            ordered[depth] = True
        elif line.strip() and not line[0].isspace():
            ordered = {}  # a paragraph, a heading or a table ends every open list; a blank line does not
    return counts


def placeholders(path):
    """Angle-bracket names a plain Markdown file writes in its prose (a path or a field). They are text and must stay visible."""
    prose = re.sub(r"(?ms)^```.*?^```[^\n]*\n?", "", (root / path).read_text())
    return sorted(set(re.findall(r"<[A-Za-z][A-Za-z0-9-]*>", prose))) if path.endswith(".md") else []


PAGE_COUNTS = "el => ({ table: el.querySelectorAll('table').length, pre: el.querySelectorAll('pre').length, 'li li': el.querySelectorAll('li li').length, ol: [...el.querySelectorAll('ol')].map(o => o.start) })"
TEXT = "el => [...el.querySelectorAll('*')].filter(n => n.children.length === 0 && !n.closest('pre, script, style')).map(n => n.textContent).join('\\n')"
HREFS = "el => [...el.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))"
HEADINGS = "el => [...el.querySelectorAll('h1[id], h2[id], h3[id], h4[id]')].map(h => [h.id, h.tagName, !!h.querySelector('a[aria-label=\"Link to this section\"]')])"
# The browser numbers a list's items from its `start` (compared with the source above); this says the numbers show.
NUMBERED = "el => [...el.querySelectorAll('ol > li')].every(li => { const s = getComputedStyle(li); return s.display === 'list-item' && ['decimal', 'lower-alpha', 'lower-roman'].includes(s.listStyleType) && !li.hasAttribute('value') })"

ISSUER = "https://auth.noovoleum.example/api/auth"
ME = {"user": {"id": "reader", "name": "Raka Pratama", "email": "raka@noovoleum.example", "platformAdmin": True}, "orgs": [],
      "platformOwner": True, "platformDeveloper": True, "devDocsRead": True, "devDesignRead": True, "appRead": True}

with ThreadingHTTPServer(("127.0.0.1", 0), lambda *a: Site(*a, directory=web)) as server:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}"
    with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH")) as browser:
        colours = {}
        for width, theme in [(1440, "light"), (1440, "dark"), (390, "light"), (390, "dark")]:
            phone = width < 800
            context = browser.new_context(viewport={"width": width, "height": 900}, color_scheme=theme, has_touch=phone, is_mobile=phone)
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin=origin)
            page = context.new_page()
            page.set_default_timeout(10_000)
            page.add_init_script(f"if (location.origin === {origin!r}) localStorage.theme = {theme!r}")
            errors, requests = [], []
            page.on("pageerror", lambda error: errors.append(f"{type(error).__name__}: {error}"))
            page.on("request", lambda r: requests.append(urlsplit(r.url).path))

            def fixture(pattern, body, status=200):
                page.route(pattern, lambda r: r.fulfill(status=status, json=body))

            fixture("**/api/auth/**", None)
            fixture("**/v1/me", ME)
            fixture("**/v1/me/apps", [])
            fixture("**/v1/meta", {"issuer": ISSUER, "sso": False, "accessTokenTtlSeconds": 300, "refreshTokenTtlSeconds": 2592000})
            fixture("**/v1/setup", {"code": "not_found"}, 404)

            def private_build(route):
                # What server/developer.ts does for a reader holding auth:developer.docs:read, file by file.
                name = urlsplit(route.request.url).path.split("/docs/", 1)[1]
                file = private / "docs" / ("docs.html" if name == "index.html" else name)
                return route.fulfill(path=str(file)) if file.is_file() else route.fulfill(status=404, body="")

            page.route("**/v1/developer/docs/**", private_build)

            def shot(name):
                if screenshots:
                    page.screenshot(path=f"{screenshots}/{name}-{width}-{theme}.png", animations="disabled")

            def open_document(base, slug):
                page.goto(f"{origin}{base}?doc={slug}")
                article = page.locator("internal-docs article" if base == "/dev/docs" else "main article")
                expect(article.locator("h1").first).to_be_visible(timeout=30_000)  # a lazy chunk, slow on a loaded machine
                return article

            for base, docs in (("/dev/integration", PUBLIC), ("/dev/docs", INTERNAL)):
                for slug, file in docs.items():
                    article = open_document(base, slug)
                    expect(page).to_have_url(f"{origin}{base}?doc={slug}")
                    assert article.evaluate(PAGE_COUNTS) == source(file), (slug, article.evaluate(PAGE_COUNTS), source(file))
                    text = article.evaluate(TEXT)
                    for residue in ("|---", "**", "```", "##"):
                        assert residue not in text, (slug, residue)
                    for token in placeholders(file):
                        assert token in text, (slug, token)
                    assert article.evaluate(NUMBERED), (slug, "an ordered list without its numbers")
                    for href in article.evaluate(HREFS):
                        if href.startswith("#"):
                            assert page.evaluate("id => !!document.getElementById(decodeURIComponent(id))", href[1:]), (slug, href)
                        elif href.startswith("/dev/integration?doc="):
                            assert href.split("doc=")[1] in PUBLIC, (slug, href)
                        elif href.startswith("/dev/docs?doc="):
                            assert href.split("doc=")[1] in INTERNAL, (slug, href)
                        elif href.startswith("https://github.com/noovoleum/noovoleum-auth/blob/main/"):
                            assert (root / unquote(href.split("/blob/main/")[1].split("#")[0])).is_file(), (slug, href)
                        else:
                            assert href.startswith("https://"), (slug, href)
                    for heading_id, tag, linked in article.evaluate(HEADINGS):
                        assert linked, (slug, heading_id)
                        # github-slugger's shape: letters, digits, underscores and runs of hyphens (a removed slash leaves two).
                        assert re.fullmatch(r"[a-z0-9_]+(?:-+[a-z0-9_]+)*", heading_id), (slug, heading_id)
                    assert page.evaluate("document.documentElement.scrollWidth - innerWidth") <= 1, (slug, "scrolls sideways")
                    assert page.evaluate("document.documentElement.classList.contains('dark')") == (theme == "dark")
                    if slug == "contract":
                        colours[width, theme] = article.locator(".shiki span").first.evaluate("s => getComputedStyle(s).color")
                        # The copy button writes the block, and says so.
                        code = article.locator("pre").first
                        article.get_by_role("button", name="Copy code").first.click()
                        expect(article.get_by_role("status").filter(has_text="Copied")).to_have_count(1)
                        assert page.evaluate("navigator.clipboard.readText()") == code.text_content(), slug
                    if slug == "mdx-check":
                        expect(article.get_by_role("tab", name="Go", exact=True)).to_be_visible()
                        article.get_by_role("tab", name="Go", exact=True).click()
                        expect(article.get_by_role("tabpanel").filter(has_text="noovauth.Can")).to_be_visible()
                        expect(article.get_by_role("complementary")).to_have_count(2)  # the note and the warning
                        assert article.locator("input[type=checkbox]").count() == 2
                    if slug in ("contract", "sdk", "console", "mdx-check"):
                        shot(f"docs-{slug}")
                        if slug == "contract":
                            article.locator("table").first.scroll_into_view_if_needed()
                            shot("docs-contract-table")
                    if phone:
                        # The list is one row above the text, so the document starts on the first screen.
                        assert article.locator("h1").first.bounding_box()["y"] < 450, slug
                        expect(page.get_by_role("complementary", name="On this page")).to_have_count(0)
                    else:
                        toc = page.get_by_role("complementary", name="On this page")
                        expect(toc).to_be_visible()
                        ids = [h[0] for h in article.evaluate(HEADINGS) if h[1] in ("H2", "H3")]
                        assert [h.split("#")[1] for h in toc.evaluate(HREFS)] == ids, (slug, ids)
                        # A long list stays inside the window and scrolls, so its last entry can always be reached.
                        assert toc.locator("ul").evaluate("e => e.getBoundingClientRect().height <= innerHeight - 96"), slug

            # 1. Finding the way: the list moves the address, back and forward return, `#part` opens at a heading.
            article = open_document("/dev/integration", "contract")
            part = re.sub(r"[^\w\- ]", "", re.search(r"(?m)^## (.+)$", (root / PUBLIC["contract"]).read_text())[1].lower()).replace(" ", "-")
            nav = page.get_by_role("navigation", name="Documents")
            expect(nav.get_by_role("link", name="Wire contract (draft)", exact=True)).to_have_attribute("aria-current", "page")
            nav.get_by_role("link", name="Consumer SDK", exact=True).click()
            expect(page).to_have_url(f"{origin}/dev/integration?doc=sdk")
            expect(page.locator("main article h1")).to_have_text("Consumer packages (wire major 1)")
            page.go_back()
            expect(page).to_have_url(f"{origin}/dev/integration?doc=contract")
            expect(page.locator("main article h1")).to_have_text("noovoleum-auth contract v1 (DRAFT R1)")
            page.go_forward()
            expect(page.locator("main article h1")).to_have_text("Consumer packages (wire major 1)")
            page.goto(f"{origin}/dev/integration?doc=contract#{part}")
            heading = page.locator(f"main article [id='{part}']")
            expect(heading).to_be_visible()
            assert 0 <= heading.bounding_box()["y"] < 900, (part, heading.bounding_box())
            # A broken escape in the address is only a part that does not exist.
            page.goto(f"{origin}/dev")
            page.goto(f"{origin}/dev/integration?doc=contract#%")
            expect(page.locator("main article h1")).to_have_text("noovoleum-auth contract v1 (DRAFT R1)")
            # A relative link to a listed document opens it here; one to any other file goes to GitHub.
            page.goto(f"{origin}/dev/integration?doc=mdx-check")
            article = page.locator("main article")
            article.get_by_role("link", name="The wire contract", exact=True).click()
            expect(page).to_have_url(f"{origin}/dev/integration?doc=contract")
            page.goto(f"{origin}/dev/integration?doc=mdx-check")
            licence = page.locator("main article").get_by_role("link", name="The licence")  # its name also carries the mark
            expect(licence).to_have_attribute("href", "https://github.com/noovoleum/noovoleum-auth/blob/main/LICENSE")
            expect(licence).to_have_attribute("target", "_blank")
            # An unknown document shows the first one.
            page.goto(f"{origin}/dev/integration?doc=nothing-here")
            expect(page.locator("main article h1")).to_have_text("Noovoleum Auth")

            # 2. Internal documents: the private build loads behind its permission, and nothing of it is refused quietly.
            page.goto(f"{origin}/dev/docs")
            expect(page.locator("internal-docs article h1")).to_have_text("noovoleum-auth")
            # The private build brings no stylesheet of its own: the console's styles reach it (the element map's classes
            # and the documents' CSS are in the public build).
            styled = page.locator("internal-docs article").evaluate("a => [getComputedStyle(a.querySelector('h1')).fontWeight, getComputedStyle(a.querySelector('p')).maxWidth]")
            assert styled[0] == "600" and styled[1].endswith("px"), styled
            page.unroute("**/v1/developer/docs/**")
            page.route("**/v1/developer/docs/**", lambda r: r.fulfill(status=403, body=""))
            page.goto(f"{origin}/dev/docs?doc=console")
            expect(page.get_by_role("alert").filter(has_text="access to the internal docs")).to_have_text("You don’t have access to the internal docs.")
            page.unroute("**/v1/developer/docs/**")
            page.route("**/v1/developer/docs/**", private_build)
            page.goto(f"{origin}/dev/docs?doc=engine")
            expect(page.locator("internal-docs article h1")).to_have_text("Authorization engine implementation")
            # The element asks the page to move; the page owns the address.
            page.locator("internal-docs nav").get_by_role("link", name="Console contract", exact=True).click()
            expect(page).to_have_url(f"{origin}/dev/docs?doc=console")
            expect(page.locator("internal-docs article h1")).to_have_text("noovoleum-auth system console (DRAFT R1.4)")

            # 3. The documents load only when their page is opened: none of their chunks is the entry's, and the
            #    Developer index requests none of them.
            entry = re.search(r'src="(/assets/[\w.-]+\.js)"', (web / "index.html").read_text())[1]
            with_text = [f"/assets/{f.name}" for f in (web / "assets").glob("*.js") if b"Boot registration" in f.read_bytes()]
            assert len(with_text) == 1 and with_text[0] != entry, (entry, with_text)
            requests.clear()
            page.goto(f"{origin}/dev")
            expect(page.get_by_role("heading", name="Dev", exact=True)).to_be_visible()
            assert not any(r in with_text for r in requests), requests
            page.goto(f"{origin}/dev/integration?doc=sdk")
            expect(page.locator("main article h1")).to_have_text("Consumer packages (wire major 1)")
            assert any(r in with_text for r in requests), requests

            assert not errors, errors
            context.close()
            print(f"PASS docs {width}px {theme}: {len(PUBLIC) + len(INTERNAL)} documents against their sources, links, numbering, address, back and forward, on-this-page, lazy load")
        assert colours[1440, "light"] == colours[390, "light"] != colours[1440, "dark"] == colours[390, "dark"], colours
        print(f"PASS docs: code colours follow the theme ({colours[1440, 'light']} light, {colours[1440, 'dark']} dark)")
