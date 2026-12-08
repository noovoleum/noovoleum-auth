"use strict";
// Self-check and PNG renderer for AUTH-46 console consolidation mockups.
// Usage:
//   node check.cjs            — zero-dependency static self-check (fixtures, states, links, CSP, % widths, WCAG AA)
//   node check.cjs --render   — static self-check + renders png/*.png at 1440x900 and 390x844 (light & dark)
//                               using Playwright Chromium from the lane's .browser venv (run on MacBook, never Linux).
const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const crypto = require("crypto");
const { spawn } = require("child_process");

const dir = __dirname;
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
const load = () => {
  const mod = { exports: {} };
  new Function("module", read("console.js"))(mod);
  return mod.exports;
};
const fx = load();

let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks++;
};

// 1. Fixture & IA rules
ok(fx.SYSTEM_NAV.length === 8, "Option A System sidebar has 8 items");
ok(
  fx.SYSTEM_NAV.map((n) => n.label).join(",") ===
    "Platform overview,Organizations,Users,Platform staff,Sessions,Applications,Audit log,Settings",
  "System sidebar items match Option A order"
);
ok(!fx.SYSTEM_NAV.some((n) => n.label === "System"), "redundant System item removed from System group");
ok(fx.ORG_NAV.length === 5, "Org sidebar retains 5 items");
ok(fx.USERS.every((u) => /@[a-z]+\.example$/.test(u.email)), "user emails use .example");
ok(fx.ORG_MEMBERS.every((m) => /@[a-z]+\.example$/.test(m.email)), "org member emails use .example");

// 2. Render every state listed in index.html & follow links
const files = new Set(fs.readdirSync(dir));
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const BAD = /undefined|NaN|\[object|>null<| null |\$\{/;
const GLYPH = /[\u2190-\u21ff\u2713-\u2718\u2715\u2630\u2315\u2304\u25b6-\u25c0\u2022\u2026\u00d7]/;

const indexHtml = read("index.html");
const seen = new Set();
const queue = hrefs(indexHtml).filter((h) => /^(system-|org-).*\.html/.test(h));
const listed = queue.length;
const renderedDocs = [];

while (queue.length) {
  const href = queue.pop().split("#")[0];
  if (!href || seen.has(href)) continue;
  seen.add(href);
  const [file, query = ""] = href.split("?");
  ok(files.has(file), `missing HTML shell ${file} (${href})`);
  const page = file.replace(".html", "");
  const q = new URLSearchParams(query);
  const state = q.get("state") || "data";
  ok(fx.STATES[page] && fx.STATES[page].includes(state), `unknown state ${page}:${state}`);
  const html = fx.render(page, query ? "?" + query : "");
  renderedDocs.push({ href, html });
  ok(!BAD.test(html.replace(/<svg[\s\S]*?<\/svg>/g, "")), `broken interpolation in ${href}`);
  ok(!GLYPH.test(html), `unicode glyph icon in ${href}`);
  ok(/<h1>/.test(html) && html.includes('id="main"'), `missing h1/main in ${href}`);
  ok(!/ style="/.test(html), `inline style attribute (blocked by CSP) in ${href}`);
  ok(!/https?:\/\//.test(hrefs(html).join(" ")), `external link in ${href}`);

  // Verify every table's explicit percentage column classes sum to 100%.
  for (const thead of html.matchAll(/<thead><tr>([\s\S]*?)<\/tr><\/thead>/g)) {
    const pcts = [...thead[1].matchAll(/\bcol-(\d+)\b/g)].map((m) => Number(m[1]));
    ok(pcts.length >= 2, `table missing explicit col-% classes in ${href}`);
    ok(
      pcts.reduce((a, b) => a + b, 0) === 100,
      `table column percentages in ${href} sum to ${pcts.reduce((a, b) => a + b, 0)}, expected 100`
    );
  }

  if (q.get("theme") === "dark") {
    const withoutToggle = html.replace(/<a class="icon-btn" id="theme-toggle"[^>]*>/, "");
    const pageLinks = hrefs(withoutToggle).filter((h) => /^(system-|org-).*\.html/.test(h));
    ok(pageLinks.every((h) => h.includes("theme=dark")), `dark theme dropped by link in ${href}`);
  }
  for (const next of hrefs(html)) {
    if (/^(system-|org-).*\.html/.test(next) && !seen.has(next.split("#")[0])) queue.push(next);
  }
}

for (const [page, states] of Object.entries(fx.STATES)) {
  for (const req of ["data", "loading", "empty", "error"]) {
    ok(states.includes(req), `${page} defines required state ${req}`);
  }
  for (const s of states) {
    ok(
      [...seen].some((h) => h.startsWith(page + ".html") && (new URLSearchParams(h.split("?")[1] || "").get("state") || "data") === s),
      `state ${page}:${s} is not reachable from index.html`
    );
  }
}

// 3. Static asset, font, CSS & naming hygiene
const css = read("console.css");
const js = read("console.js");
const allHtml = [...files].filter((f) => f.endsWith(".html")).map(read).join("\n");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex");
ok(
  sha("fonts/inter-latin-var.woff2") === "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62",
  "Inter variable font matches bundled Suite font"
);
ok(!GLYPH.test(js) && !GLYPH.test(allHtml), "unicode glyph in source");
for (const m of css.matchAll(/font-size:\s*(\d+)px/g)) {
  ok(Number(m[1]) >= 12, `font-size below 12px: ${m[0]}`);
}
ok(!/url\(["']?https?:/.test(css) && !/(src|href)="(https?:)?\/\//.test(allHtml) && !/fetch\(|XMLHttpRequest|WebSocket/.test(js), "no network requests or external URLs");
ok(!/#[0-9a-f]{3,8}\b/i.test(js), "hard-coded hex colour in console.js");

const everything = [js, css, allHtml, read("NOTES.md"), ...renderedDocs.map((d) => d.html)].join("\n");
ok(!/agrinas/i.test(everything), "banned org name must not appear");
ok(!/(?:entelechia\.cloud|nevrlabs\.(?:group|com))/i.test(everything), "personal domain must not appear");

// 4. WCAG AA contrast in both themes (4.5:1 floor) + exact @noovoleum/ui brand tokens
const parseTokens = (block) =>
  Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{3,8})/gi)].map((m) => [m[1], m[2]]));
const light = parseTokens(css.match(/:root\s*\{[^}]*\}/)[0]);
const dark = { ...light, ...parseTokens(css.match(/:root\[data-theme="dark"\]\s*\{[^}]*\}/)[0]) };
const lum = (hex) => {
  const h = hex.slice(1);
  const f = h.length === 3 ? [...h].map((x) => x + x).join("") : h;
  return [0, 2, 4]
    .map((i) => parseInt(f.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

ok(light.primary === "#0a5914" && dark.primary === "#5cc26a" && dark["primary-foreground"] === "#06240f", "exact @noovoleum/ui brand primary in both themes");

const worst = {};
for (const [name, t] of [["light", light], ["dark", dark]]) {
  let min = [99, ""];
  for (const fg of ["foreground", "muted-foreground", "tone-success", "tone-warning", "tone-error", "tone-info", "tone-violet"]) {
    for (const bg of ["background", "card", "sidebar", "muted", "accent"]) {
      const r = ratio(t[fg], t[bg]);
      ok(r >= 4.5, `${name}: --${fg} on --${bg} is ${r.toFixed(2)}:1 (< 4.5:1)`);
      if (r < min[0]) min = [r, `--${fg} on --${bg}`];
    }
  }
  ok(ratio(t["primary-foreground"], t.primary) >= 4.5, `${name}: primary button contrast`);
  ok(ratio(t["tone-success"], t["tone-success-soft"]) >= 4.5, `${name}: success badge contrast`);
  ok(ratio(t["tone-warning"], t["tone-warning-soft"]) >= 4.5, `${name}: warning badge contrast`);
  ok(ratio(t["tone-error"], t["tone-error-soft"]) >= 4.5, `${name}: error badge contrast`);
  ok(ratio(t["tone-info"], t["tone-info-soft"]) >= 4.5, `${name}: info badge contrast`);
  ok(ratio(t["tone-violet"], t["tone-violet-soft"]) >= 4.5, `${name}: violet badge contrast`);
  worst[name] = `${min[0].toFixed(2)}:1 (${min[1]})`;
}

console.log(`PASS ${checks} checks · ${listed} index links · ${renderedDocs.length} distinct views verified`);
console.log(`lowest text contrast: light ${worst.light} · dark ${worst.dark}`);

// 5. Optional Playwright PNG capture (--render, MacBook lane only)
const RENDERS = [
  // Core Option A screens at 1440 and 390, light and dark
  ...["light", "dark"].flatMap((theme) =>
    [1440, 390].flatMap((w) => [
      { name: `system-overview-data-${w}-${theme}.png`, url: `system-overview.html?state=data${theme === "dark" ? "&theme=dark" : ""}`, w, theme },
      { name: `system-users-data-${w}-${theme}.png`, url: `system-users.html?state=data${theme === "dark" ? "&theme=dark" : ""}`, w, theme },
      { name: `system-settings-security-${w}-${theme}.png`, url: `system-settings.html?state=data${theme === "dark" ? "&theme=dark" : ""}`, w, theme },
      { name: `system-settings-keys-${w}-${theme}.png`, url: `system-settings.html?state=keys${theme === "dark" ? "&theme=dark" : ""}`, w, theme },
      { name: `org-members-data-${w}-${theme}.png`, url: `org-members.html?state=data${theme === "dark" ? "&theme=dark" : ""}`, w, theme },
    ])
  ),
  // Phone list-only view before drill-down
  { name: "system-users-list-390-light.png", url: "system-users.html?state=list-phone", w: 390, theme: "light" },
  { name: "system-users-list-390-dark.png", url: "system-users.html?state=list-phone&theme=dark", w: 390, theme: "dark" },
  // Partial / loading / empty / error state coverage
  { name: "system-overview-partial-1440-light.png", url: "system-overview.html?state=partial", w: 1440, theme: "light" },
  { name: "system-overview-partial-1440-dark.png", url: "system-overview.html?state=partial&theme=dark", w: 1440, theme: "dark" },
  { name: "system-overview-loading-1440-light.png", url: "system-overview.html?state=loading", w: 1440, theme: "light" },
  { name: "system-overview-empty-1440-light.png", url: "system-overview.html?state=empty", w: 1440, theme: "light" },
  { name: "system-overview-error-1440-light.png", url: "system-overview.html?state=error", w: 1440, theme: "light" },
  { name: "system-users-loading-1440-light.png", url: "system-users.html?state=loading", w: 1440, theme: "light" },
  { name: "system-users-empty-1440-light.png", url: "system-users.html?state=empty", w: 1440, theme: "light" },
  { name: "system-users-error-1440-light.png", url: "system-users.html?state=error", w: 1440, theme: "light" },
  { name: "system-settings-dirty-1440-light.png", url: "system-settings.html?state=dirty", w: 1440, theme: "light" },
  { name: "system-settings-loading-1440-light.png", url: "system-settings.html?state=loading", w: 1440, theme: "light" },
  { name: "system-settings-empty-1440-light.png", url: "system-settings.html?state=empty", w: 1440, theme: "light" },
  { name: "system-settings-error-1440-light.png", url: "system-settings.html?state=error", w: 1440, theme: "light" },
  { name: "org-members-loading-1440-light.png", url: "org-members.html?state=loading", w: 1440, theme: "light" },
  { name: "org-members-empty-1440-light.png", url: "org-members.html?state=empty", w: 1440, theme: "light" },
  { name: "org-members-error-1440-light.png", url: "org-members.html?state=error", w: 1440, theme: "light" },
  { name: "org-members-error-390-light.png", url: "org-members.html?state=error", w: 390, theme: "light" },
];

if (process.argv.includes("--render")) {
  const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".woff2": "font/woff2", ".md": "text/markdown; charset=utf-8" };
  const server = http.createServer((req, res) => {
    const clean = (req.url || "/").split("?")[0].replace(/^\/+/, "") || "index.html";
    const fp = path.resolve(dir, clean);
    if (!fp.startsWith(dir) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(fp)] || "application/octet-stream" });
    fs.createReadStream(fp).pipe(res);
  });

  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    const outDir = path.join(dir, "png");
    fs.mkdirSync(outDir, { recursive: true });
    const py = process.env.PYTHON_BIN || (fs.existsSync(path.resolve(dir, "../../../.browser/bin/python3")) ? path.resolve(dir, "../../../.browser/bin/python3") : "python3");
    const pyScript = [
      "import json, os, sys",
      "from playwright.sync_api import sync_playwright",
      "origin, out_dir = sys.argv[1], sys.argv[2]",
      "items = json.loads(sys.argv[3])",
      "with sync_playwright() as pw, pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH')) as browser:",
      "    for it in items:",
      "        phone = it['w'] < 768",
      "        ctx = browser.new_context(viewport={'width': it['w'], 'height': 844 if phone else 900}, color_scheme=it['theme'], has_touch=phone, is_mobile=phone)",
      "        page = ctx.new_page()",
      "        errs = []",
      "        page.on('pageerror', lambda e: errs.append(str(e)))",
      "        page.goto(f\"{origin}/{it['url']}\", wait_until='networkidle')",
      "        page.evaluate('document.fonts.ready')",
      "        assert not errs, f\"{it['name']}: pageerror {errs}\"",
      "        overflow = page.evaluate('document.documentElement.scrollWidth - window.innerWidth')",
      "        assert overflow <= 0, f\"{it['name']}: horizontal overflow {overflow}px\"",
      "        if phone:",
      "            small = page.evaluate('''() => {",
      "                const bad = [];",
      "                for (const el of document.querySelectorAll('main a, main button, main input, main select, header button, header a')) {",
      "                    const r = el.getBoundingClientRect();",
      "                    if (r.width > 0 && r.height > 0 && r.height < 43.5) bad.push({tag: el.tagName, text: (el.innerText || el.getAttribute('aria-label') || '').trim(), h: Math.round(r.height * 10) / 10});",
      "                }",
      "                return bad;",
      "            }''')",
      "            assert not small, f\"{it['name']}: touch targets < 44px: {small}\"",
      "        page.screenshot(path=os.path.join(out_dir, it['name']), full_page=True, animations='disabled')",
      "        ctx.close()",
      "print(f'RENDERED {len(items)} PNGs to {out_dir}')",
    ].join("\n");

    const child = spawn(py, ["-c", pyScript, `http://127.0.0.1:${port}`, outDir, JSON.stringify(RENDERS)], { stdio: "inherit" });
    child.on("close", (code) => {
      server.close();
      process.exit(code || 0);
    });
  });
}
