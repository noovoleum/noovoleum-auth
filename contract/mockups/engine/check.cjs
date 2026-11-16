"use strict";
// Self-check for the engine mockups: node check.cjs (.cjs because the repo package.json is type: module). No dependencies, no browser, no network.
// 1 fixture counts add up · 2 every state URL in index.html renders · 3 every link resolves to a real file and a known state
// 4 design-system rules (icons, type floor, radii, local assets) · 5 text contrast in both themes.
const fs = require("fs"), path = require("path"), assert = require("assert");
const dir = __dirname, read = f => fs.readFileSync(path.join(dir, f), "utf8");
// engine.js is a plain browser script; evaluate it as one, with a CommonJS-style module object for its exports.
const load = () => { const module = { exports: {} }; new Function("module", read("engine.js"))(module); return module.exports; };
const fx = load();
let checks = 0; const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// 1. Fixture arithmetic.
const { APPS, CATALOG, CEILING, TEMPLATES, UNLINKED, ADMINS, ORGS, EVENTS, DIFF, WARDEN_BEFORE, count, flat, inEffect, gated, runs, revisionOf, leaseLeft, LEASE } = fx;
ok(CATALOG.length === APPS.reduce((n, a) => n + count(a.catalog), 0) && new Set(CATALOG).size === CATALOG.length, "catalog total");
const warden = APPS.find(a => a.id === "warden"), was = flat("warden", WARDEN_BEFORE.catalog), now = flat("warden", warden.catalog);
ok(DIFF.added.every(([p]) => now.includes(p) && !was.includes(p)) && DIFF.removed.every(p => was.includes(p) && !now.includes(p)), "diff matches both catalogs");
ok(was.length + DIFF.added.length - DIFF.removed.length === now.length && now.filter(p => !was.includes(p)).length === DIFF.added.length, "diff arithmetic");
ok(WARDEN_BEFORE.version + 1 === warden.version, "catalog version steps by one");
ok([...CEILING].every(p => CATALOG.includes(p)), "ceiling is a subset of the catalog");
ok(CATALOG.filter(gated).length === 2 && [...CEILING].every(p => !gated(p)), "station and pricing writes are never grantable");
const agrinasAdmins = ADMINS.filter(a => a.from === "agrinas").map(a => a.name), linked = TEMPLATES.flatMap(t => t.members);
ok(new Set(fx.MEMBERS).size === ORGS.agrinas.members && fx.MEMBERS.length === agrinasAdmins.length + linked.length + UNLINKED.length, "Agrinas member count");
ok(TEMPLATES.some(t => t.permissions.some(p => !inEffect(p))) && TEMPLATES.find(t => t.id === "finance_read").permissions.includes(DIFF.removed[0]), "the removed action is the stale template action");
ok(EVENTS.every((e, i) => i === 0 || e.rev === EVENTS[i - 1].rev + 1), "revisions are contiguous");
ok(EVENTS.filter(e => e.kind === "acl_permission").length === was.length + now.length, "one catalog event per deleted and inserted action");
ok(runs().reduce((n, r) => n + r.n, 0) === EVENTS.length, "feed entries cover every revision");
ok(revisionOf("warden") === EVENTS.at(-1).rev && revisionOf("nexus") < revisionOf("warden"), "per-app revision");
ok(leaseLeft(EVENTS.at(-1).at) > 0 && leaseLeft(EVENTS.at(-1).at) <= LEASE && LEASE === 30, "latest change is inside the 30 second lease");

// 2 + 3. Render every state URL listed in index.html with a stub document, then follow every link it produces.
const files = new Set(fs.readdirSync(dir));
const hrefs = html => [...html.matchAll(/href="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, "&"));
const BAD = /undefined|NaN|\[object|>null<| null |\$\{/;
const GLYPH = /[\u2190-\u21ff\u2713-\u2718\u2715\u2630\u2315\u2304\u25b6-\u25c0\u2022\u2026\u2192\u00d7]/; // arrows, checks, crosses, menu, bullets, ellipsis
function render(file, query) {
  const page = file.replace(".html", "");
  global.location = { search: query ? "?" + query : "" };
  global.document = { documentElement: { dataset: {} }, currentScript: { dataset: { page } }, addEventListener() {} };
  global.matchMedia = () => ({ matches: false });
  const html = load().render();
  delete global.document; delete global.location;
  return html;
}
const seen = new Set(), queue = hrefs(read("index.html")).filter(h => h.includes(".html"));
const listed = queue.length;
let rendered = 0;
while (queue.length) {
  const href = queue.pop().split("#")[0];
  if (!href || seen.has(href) || href.startsWith("?")) continue; // in-page anchors and local design notes
  seen.add(href);
  const [file, query = ""] = href.split("?");
  ok(files.has(file), `missing file ${file} (${href})`);
  if (file === "index.html" || !file.endsWith(".html")) continue;
  const q = new URLSearchParams(query), state = q.get("state");
  ok(!state || fx.STATES[file.replace(".html", "")].includes(state), `unknown state in ${href}`);
  const html = render(file, query); rendered++;
  ok(!BAD.test(html.replace(/<svg.*?<\/svg>/g, "")), `broken interpolation in ${href}: ${(html.match(BAD) || [])[0]}`);
  ok(!GLYPH.test(html), `unicode glyph used as an icon in ${href}`);
  ok(/<h1>/.test(html) && html.includes('id="main"'), `no heading in ${href}`);
  ok(!/https?:\/\//.test(hrefs(html).join(" ")), `absolute link in ${href}`);
  if (q.get("theme") === "dark") ok(hrefs(html.replace(/<a class="icon-button" id="theme-toggle"[^>]*>/, "")).filter(h => /^(apps|app|templates|delegated|feed)\.html/.test(h)).every(h => h.includes("theme=dark")), `dark theme dropped by a link in ${href}`);
  queue.push(...hrefs(html));
}
for (const [page, states] of Object.entries(fx.STATES)) for (const s of states) ok([...seen].some(h => h.startsWith(page + ".html") && h.includes("state=" + s)), `state ${page}:${s} is not reachable from index.html`);

// Review regressions: state precedence and notices only; no design approval claim.
const disabledFresh = render("app.html", "app=wellspring&fresh=1&state=disabled");
ok(disabledFresh.includes("This app is disabled") && disabledFresh.includes(">Enable app</a>"), "explicit disable overrides fresh registration");
const enableLink = hrefs(render("app.html", "app=wellspring")).find(h => h.includes("state=enabled"));
ok(enableLink && enableLink.includes("app=wellspring"), "enable retains selected app and explicit destination");
const enabled = render("app.html", enableLink.split("?")[1]);
ok(enabled.includes(">Disable app</a>") && !enabled.includes("This app is disabled"), "enable actually enables disabled fixture");
for (const state of ["edit", "outside-ceiling", "version-conflict"]) {
  const html = render("templates.html", "tpl=finance_read&state=" + state);
  ok(html.includes("will be dropped"), "stale-action warning retained in " + state);
  if (state !== "edit") ok(html.includes("Not saved"), "state error retained beside stale warning in " + state);
}

// 4. Design-system rules.
const css = read("engine.css"), js = read("engine.js"), allHtml = [...files].filter(f => f.endsWith(".html")).map(read).join("\n");
const sha = f => require("crypto").createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex");
ok(sha("suite.css") === "b182b4c4ef3d0b1b8080b718e4ead6c5f6e254b38e9b9497ab343095b7a08f73", "suite.css is the unmodified Suite V5 stylesheet");
ok(sha("fonts/inter-latin-var.woff2") === "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62", "Inter is the bundled Suite V5 font file");
ok(!GLYPH.test(js) && !GLYPH.test(allHtml), "unicode glyph in source");
for (const m of css.matchAll(/font-size:(\d+)px/g)) ok(Number(m[1]) >= 12, `type below 12px: ${m[0]}`);
for (const m of css.matchAll(/border-radius:([^;}]+)/g)) ok(["var(--r-sm)", "var(--r-lg)", "999px", "50%", "4px"].includes(m[1]), `radius outside the V5 set: ${m[1]}`);
ok(!/url\(/.test(css) && !/(src|href)="(https?:)?\/\//.test(allHtml) && !/fetch\(|XMLHttpRequest|WebSocket/.test(js), "no network assets or requests");
ok(!/#[0-9a-f]{3,8}\b/i.test(js.replace(/&#\d+;/g, "")), "hard-coded colour in engine.js");
ok(/hard lease of \$\{LEASE\} seconds or less/.test(js), "lease copy");

// 5. Contrast: every text token on every surface it sits on, both themes (WCAG AA 4.5:1 for 12-13px text).
const tokens = block => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):(#[0-9a-f]{3,8})/gi)].map(m => [m[1], m[2]]));
const light = { ...tokens(read("suite.css").match(/:root\{[^}]*\}/)[0]), ...tokens(css.match(/:root\{[^}]*\}/)[0]) };
const dark = { ...light, ...tokens(css.match(/:root\[data-theme=dark\]\{[^}]*\}/)[0]) };
const lum = hex => { const h = hex.slice(1), f = h.length === 3 ? [...h].map(x => x + x).join("") : h; return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
const worst = {};
for (const [name, t] of [["light", light], ["dark", dark]]) {
  let min = [99];
  for (const fg of ["text", "text-2", "text-3", "warning", "positive", "danger"]) for (const bg of ["bg", "canvas", "card", "subtle", "selected"]) {
    const r = ratio(t[fg], t[bg]);
    ok(r >= 4.5, `${name}: --${fg} on --${bg} is ${r.toFixed(2)}:1`);
    if (r < min[0]) min = [r, `--${fg} on --${bg}`];
  }
  ok(ratio("#ffffff", t.primary) >= 4.5, `${name}: white on primary`);
  ok(ratio(t.danger, t["danger-soft"]) >= 4.5 && ratio(t.warning, t["env-bg"]) >= 4.5, `${name}: tinted notices`);
  worst[name] = `${min[0].toFixed(2)}:1 (${min[1]})`;
}
ok(ratio(dark.primary, dark.bg) >= 3 && ratio(dark.focus, dark.bg) >= 3 && ratio(light.primary, light.bg) >= 3, "primary and focus ring visible on the page");

console.log(`PASS ${checks} checks · ${listed} index links · ${rendered} distinct views rendered · ${seen.size} links followed`);
console.log(`lowest text contrast: light ${worst.light} · dark ${worst.dark}`);
