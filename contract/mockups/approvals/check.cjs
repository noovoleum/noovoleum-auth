"use strict";
// Self-check for the approvals + audit mockups: node check.cjs (.cjs because the repo package.json is type: module). No dependencies, no browser, no network.
// 1 fixture rules · 2 every state URL in index.html renders · 3 every link resolves to a real file and a known state
// 4 design-system rules (icons from the set, type floor, radii, local assets, banned names) · 5 text contrast in both themes.
const fs = require("fs"), path = require("path"), assert = require("assert");
const dir = __dirname, read = f => fs.readFileSync(path.join(dir, f), "utf8");
const load = () => { const module = { exports: {} }; new Function("module", read("approvals.js"))(module); return module.exports; };
const fx = load();
let checks = 0; const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// 1. Fixture rules (APPROVALS.md §2, §6, glossary).
const { ORGS, PEOPLE, ACTIONS, REQUESTS, EVENTS, SINKS, STORAGE, need, needOf, counted, canSee, waitingFor } = fx;
ok(Object.keys(ORGS).join() === "noovoleum,nusantara,bangchak", "orgs are Noovoleum, Nusantara, Bangchak");
ok(PEOPLE.raisal.role === "platform_owner" && PEOPLE.devi.role === "platform_approver" && PEOPLE.budi.role === "owner" && PEOPLE.budi.org === "nusantara" && PEOPLE.sari.role === "admin", "named personas");
ok(!PEOPLE.raisal.approver, "platform_owner does not inherit platform_approver (§6)");
ok(Object.values(PEOPLE).every(p => /@[a-z]+\.example$/.test(p.email)), "emails on .example");
ok(need("change", "platform").platform === 1 && need("destructive", "both").org === 2 && need("destructive", "both").platform === 2 && need("change", "org").platform === 0, "quorum: change 1, destructive 2 per bucket");
for (const r of REQUESTS) {
  const n = needOf(r);
  ok(ACTIONS[r.perm] && ORGS[r.org] && PEOPLE[r.by], `request ${r.id} references known fixtures`);
  ok(r.votes.every(v => v[0] !== r.by), `${r.id}: requester never votes`);
  ok(new Set(r.votes.map(v => v[0])).size === r.votes.length, `${r.id}: one person, one slot`);
  ok(r.votes.every(([v, b]) => b === "platform" ? PEOPLE[v].approver : PEOPLE[v].orgVoter && PEOPLE[v].org === r.org), `${r.id}: votes counted in the voter's own bucket`);
  ok(["org", "platform"].every(b => counted(r, b) <= n[b] || r.status !== "pending"), `${r.id}: pending never exceeds quorum`);
  if (["approved", "consumed", "applied", "not_applied", "outcome_unknown"].includes(r.status)) ok(["org", "platform"].every(b => counted(r, b) >= n[b]), `${r.id}: approved means quorum met`);
  if (r.status === "pending") ok(["org", "platform"].some(b => counted(r, b) < n[b]), `${r.id}: pending means quorum not met`);
  if (r.status === "denied") ok(r.votes.some(v => v[2] === "deny"), `${r.id}: denied has a deny`);
}
ok(REQUESTS.filter(r => waitingFor(PEOPLE.devi, r)).length === 3, "Devi has 3 requests waiting");
ok(REQUESTS.filter(r => canSee(PEOPLE.budi, r)).every(r => r.org === "nusantara"), "Nusantara owner sees Nusantara rows only");
ok(REQUESTS.every(r => !waitingFor(PEOPLE.agus, r)), "a requester is never waited on");
ok(EVENTS.every((e, i, a) => new Set(a.map(x => x.seq)).size === a.length), "event seq unique");
ok(SINKS.some(s => s.label === "Hop accepted") && SINKS.some(s => s.label === "Durable collector ingest"), "OTLP ack labels (§8.3)");
ok(STORAGE.budget === 2048 && STORAGE.high === 4096 && STORAGE.allowance === 1024, "storage budget, high-water, allowance");

// 2 + 3. Render every state URL listed in index.html with a stub document, then follow every link it produces.
const files = new Set(fs.readdirSync(dir));
const hrefs = html => [...html.matchAll(/href="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, "&"));
const BAD = /undefined|NaN|\[object|>null<| null |\$\{/;
const GLYPH = /[\u2190-\u21ff\u2713-\u2718\u2715\u2630\u2315\u2304\u25b6-\u25c0\u2022\u2026\u00d7]/;
const iconNames = Object.keys(fx.ICONS);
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
const allRendered = [];
while (queue.length) {
  const href = queue.pop().split("#")[0];
  if (!href || seen.has(href) || href.startsWith("?")) continue; // local design notes
  seen.add(href);
  const [file, query = ""] = href.split("?");
  ok(files.has(file), `missing file ${file} (${href})`);
  if (file === "index.html" || !file.endsWith(".html")) continue;
  const q = new URLSearchParams(query), state = q.get("state");
  ok(!state || fx.STATES[file.replace(".html", "")].includes(state), `unknown state in ${href}`);
  const html = render(file, query); rendered++; allRendered.push(html);
  ok(!BAD.test(html.replace(/<svg.*?<\/svg>/g, "")), `broken interpolation in ${href}: ${(html.match(BAD) || [])[0]}`);
  ok(!GLYPH.test(html), `unicode glyph used as an icon in ${href}`);
  ok(/<h1>/.test(html) && html.includes('id="main"'), `no heading in ${href}`);
  ok(!/https?:\/\//.test(hrefs(html).join(" ")), `absolute link in ${href}`);
  ok(!/ style="/.test(html), `inline style (blocked by the CSP) in ${href}`);
  if (q.get("theme") === "dark") ok(hrefs(html.replace(/<a class="icon-button" id="theme-toggle"[^>]*>/, "")).filter(h => /^(approvals|approval|activation|audit)\.html/.test(h)).every(h => h.includes("theme=dark")), `dark theme dropped by a link in ${href}`);
  queue.push(...hrefs(html));
}
for (const [page, states] of Object.entries(fx.STATES)) for (const s of states) ok([...seen].some(h => h.startsWith(page + ".html") && new URLSearchParams(h.split("?")[1] || "").get("state") === s), `state ${page}:${s} is not reachable from index.html`);

// Spec regressions.
const auditor = render("approvals.html", "state=auditor");
ok(!auditor.includes("Described by") && auditor.includes("Metadata only"), "auditor never sees a preview (§6)");
const owner = render("approvals.html", "state=owner");
ok(!owner.includes("Bangchak</td>"), "org owner never sees another org's rows");
const vote = render("approval.html", "state=pending-can-vote");
ok(vote.includes("Described by ucollect AppAdmin") && vote.includes("<blockquote>") && vote.includes(">Approve</a>"), "preview is quoted and labelled; approver can vote");
ok(!render("approval.html", "state=requester-readonly").includes(">Approve</a>"), "requester cannot vote");
const stepup = render("approval.html", "state=stepup-dialog");
ok(/apr_7q2k9m/.test(stepup) && /sha256:9c1f4e2b7a30/.test(stepup) && stepup.includes("Approve with your passkey"), "step-up names request + digest + decision");
ok(render("approval.html", "state=stepup-dialog&decision=deny").includes("Deny with your passkey"), "deny step-up bound to deny");
ok(render("approval.html", "state=outcome-unknown").includes("never retried automatically"), "outcome unknown is never retried");
ok(render("approval.html", "id=apr_nope").includes("No request here") && render("approval.html", "as=budi&id=apr_5m2x8n").includes("No request here"), "unknown and out-of-scope both 404");
ok(render("activation.html", "state=wizard-confirm").includes('id="activate-go" href="activation.html?state=wizard-stepup" aria-disabled="true"'), "attestation gates the step-up");
ok(render("audit.html", "state=floor").includes("1 GiB") && render("audit.html", "state=recovery").includes("503"), "floor allowance and recovery closure shown");
ok(render("audit.html", "state=org-admin").includes("Nusantara audit only") && !render("audit.html", "state=org-admin").includes(">Sinks<"), "org owner sees own events, no platform monitoring");

// 4. Design-system rules.
const css = read("approvals.css"), js = read("approvals.js"), allHtml = [...files].filter(f => f.endsWith(".html")).map(read).join("\n");
const sha = f => require("crypto").createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex");
ok(sha("suite.css") === "b182b4c4ef3d0b1b8080b718e4ead6c5f6e254b38e9b9497ab343095b7a08f73", "suite.css is the unmodified Suite V5 stylesheet");
ok(sha("fonts/inter-latin-var.woff2") === "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62", "Inter is the bundled Suite V5 font file");
ok(!GLYPH.test(js) && !GLYPH.test(allHtml), "unicode glyph in source");
for (const m of js.matchAll(/icon\("([a-zA-Z]+)"/g)) ok(iconNames.includes(m[1]), `icon outside the set: ${m[1]}`);
for (const m of css.matchAll(/font-size:(\d+)px/g)) ok(Number(m[1]) >= 12, `type below 12px: ${m[0]}`);
for (const m of css.matchAll(/border-radius:([^;}]+)/g)) ok(["var(--r-sm)", "var(--r-lg)", "999px", "50%", "4px"].includes(m[1]), `radius outside the V5 set: ${m[1]}`);
ok(!/url\(/.test(css) && !/(src|href)="(https?:)?\/\//.test(allHtml) && !/fetch\(|XMLHttpRequest|WebSocket/.test(js), "no network assets or requests");
ok(!/#[0-9a-f]{3,8}\b/i.test(js.replace(/&#\d+;/g, "")), "hard-coded colour in approvals.js");
const everything = [js, css, allHtml, read("NOTES.md"), ...allRendered].join("\n");
ok(!/agrinas/i.test(everything), "banned name Agrinas appears");
ok(!/\b(SW|AGR)-[A-Z]{2}-\d/.test(everything) && /NS-JK-01042/.test(everything), "station IDs use the NS- prefix");

// 5. Contrast: every text token on every surface it sits on, both themes (WCAG AA 4.5:1 for 12-13px text).
const tokens = block => Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):(#[0-9a-f]{3,8})/gi)].map(m => [m[1], m[2]]));
const light = { ...tokens(read("suite.css").match(/:root\{[^}]*\}/)[0]), ...tokens(css.match(/:root\{[^}]*\}/)[0]) };
const dark = { ...light, ...tokens(css.match(/:root\[data-theme=dark\]\{[^}]*\}/)[0]) };
const lum = hex => { const h = hex.slice(1), f = h.length === 3 ? [...h].map(x => x + x).join("") : h; return [0, 2, 4].map(i => parseInt(f.slice(i, i + 2), 16) / 255).map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
ok(light.primary === "#0a5914" && dark.primary === "#5cc26a" && dark["primary-fg"] === "#06240f", "brand primary exact in both themes");
const worst = {};
for (const [name, t] of [["light", light], ["dark", dark]]) {
  let min = [99];
  for (const fg of ["text", "text-2", "text-3", "warning", "positive", "danger", "info"]) for (const bg of ["bg", "canvas", "card", "subtle", "selected"]) {
    const r = ratio(t[fg], t[bg]);
    ok(r >= 4.5, `${name}: --${fg} on --${bg} is ${r.toFixed(2)}:1`);
    if (r < min[0]) min = [r, `--${fg} on --${bg}`];
  }
  ok(ratio(t["primary-fg"], t.primary) >= 4.5 && ratio("#ffffff", t["danger-fill"]) >= 4.5, `${name}: button text on primary and danger fill`);
  ok(ratio(t.danger, t["danger-soft"]) >= 4.5 && ratio(t.warning, t["env-bg"]) >= 4.5, `${name}: tinted notices`);
  worst[name] = `${min[0].toFixed(2)}:1 (${min[1]})`;
}
ok(ratio(dark.primary, dark.bg) >= 3 && ratio(dark.focus, dark.bg) >= 3 && ratio(light.primary, light.bg) >= 3, "primary and focus ring visible on the page");

console.log(`PASS ${checks} checks · ${listed} index links · ${rendered} distinct views rendered · ${seen.size} links followed`);
console.log(`lowest text contrast: light ${worst.light} · dark ${worst.dark}`);
