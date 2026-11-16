"use strict";
// Static mockup for the noovoleum-auth engine-management screens. Synthetic data only, no network.
// Every screen state is a URL: <page>.html?state=<name>[&app=|tpl=|who=|rev=][&theme=dark]. Selection is a link, not hidden JS state.
const HAS_DOM = typeof document !== "undefined";
const params = new URLSearchParams(HAS_DOM ? location.search : "");
const DARK = params.get("theme") === "dark";
if (HAS_DOM && DARK) document.documentElement.dataset.theme = "dark"; // set before first paint: this script loads in <head>

// ---- fixture -------------------------------------------------------------------------------------------------------
const TODAY = "12 Nov 2026", NOW = "14:32:21", LEASE = 30;
const sec = t => t.split(":").reduce((n, x) => n * 60 + Number(x), 0);
const APPS = [
  { id: "ucoapp", name: "ucollect AppAdmin", audience: "https://appadmin.noovoleum.example", client: "b7c1e0a4-52d9-4c1e-9a6f-0d3f6a2e81c5", disabled: false,
    source: "https://appadmin.noovoleum.example/.well-known/permissions.json", hash: "9f2c41d07ab3e6c8", pulled: "11 Nov 2026, 09:14:52", updated: "11 Nov 2026, 09:14:52", version: 12,
    redirects: ["https://appadmin.noovoleum.example/auth/callback"],
    catalog: { station: ["read", "restrict"], user: ["read"], payout: ["read", "approve"], origin: ["read", "export"], pricing: ["read", "update"] } },
  { id: "warden", name: "Warden", audience: "https://warden.noovoleum.example", client: "3e9d2b71-88c4-4f0a-b1d6-7a54c0e9f213", disabled: false,
    source: "https://warden.noovoleum.example/.well-known/permissions.json", hash: "c41e7702b9d05a3f", pulled: "12 Nov 2026, 14:32:07", updated: "12 Nov 2026, 14:32:07", version: 7,
    redirects: ["https://warden.noovoleum.example/auth/callback", "https://warden-staging.noovoleum.example/auth/callback"],
    catalog: { run: ["read", "dispatch"], invoice: ["read", "approve"], ticket: ["read", "assign", "close"], offtake: ["read", "schedule"], route: ["read"] } },
  { id: "nexus", name: "Nexus", audience: "https://nexus.noovoleum.example", client: "a05f6c3d-1b7e-4d92-8e40-c2f918b6d7a4", disabled: false,
    source: null, hash: null, pulled: null, updated: "08 Nov 2026, 16:40:03", version: 4,
    redirects: ["https://nexus.noovoleum.example/auth/callback"],
    catalog: { box: ["read", "command", "link"], telemetry: ["read", "export"], firmware: ["read", "deploy"] } },
  { id: "wellspring", name: null, audience: "https://wellspring.noovoleum.example", client: "d82a4f19-6c03-4b5e-a7f1-39e0b4c85d62", disabled: true,
    source: "https://wellspring.noovoleum.example/.well-known/permissions.json", hash: null, pulled: null, updated: "10 Nov 2026, 11:02:30", version: null,
    redirects: [], catalog: {} },
];
// Warden before the 14:32:07 pull (version 6). The pull removed invoice:export, added offtake:schedule and route:read.
const WARDEN_BEFORE = { version: 6, pulled: "09 Nov 2026, 10:21:36", hash: "5b08e3a91f6c2d74", catalog: { run: ["read", "dispatch"], invoice: ["read", "approve", "export"], ticket: ["read", "assign", "close"], offtake: ["read"] } };
const DIFF = {
  added: [["warden:offtake:schedule", "Schedule an offtake pickup"], ["warden:route:read", "Collection routes"]],
  changed: [["ticket", "Field tickets", "Field and maintenance tickets"]],
  removed: ["warden:invoice:export"],
};
const flat = (id, catalog) => Object.entries(catalog).flatMap(([r, acts]) => acts.map(a => `${id}:${r}:${a}`));
const count = catalog => Object.values(catalog).reduce((n, a) => n + a.length, 0);
const CATALOG = APPS.flatMap(a => flat(a.id, a.catalog));
const app = id => APPS.find(a => a.id === id);
const title = a => a.name || a.id; // the display name comes from the catalog; before the first pull only the ID exists
// Same rule as server/acl.ts:13 — station and pricing writes wait for the deferred business approval workflow.
const gated = p => /:(?:[^:]*\.)?(?:stations?|pric(?:e|es|ing))(?:\.[^:]*)?:/.test(p) && !/:(read|list|view)$/.test(p);
const ORGS = { noovoleum: { name: "Noovoleum", platform: true }, agrinas: { name: "Agrinas", members: 14 } };
const CEILING = new Set(["nexus:box:read", "nexus:box:command", "nexus:telemetry:read", "warden:run:read", "warden:run:dispatch", "warden:invoice:read", "warden:ticket:read", "warden:ticket:assign", "warden:offtake:read", "ucoapp:station:read", "ucoapp:user:read", "ucoapp:origin:read", "ucoapp:payout:read"]);
const inEffect = p => CATALOG.includes(p) && CEILING.has(p) && !gated(p);
const TEMPLATES = [
  { id: "field_ops", name: "Field operations", version: 4, permissions: ["nexus:box:read", "nexus:box:command", "nexus:telemetry:read", "warden:run:read", "warden:ticket:read", "warden:ticket:assign"], members: ["Agus Setiawan", "Putri Handayani", "Yoga Saputra", "Fitri Amalia"] },
  { id: "finance_read", name: "Finance read-only", version: 2, permissions: ["warden:invoice:read", "warden:invoice:export", "ucoapp:payout:read"], members: ["Hendra Gunawan", "Maya Kusuma"] },
  { id: "site_viewer", name: "Site viewer", version: 1, permissions: ["ucoapp:station:read", "ucoapp:origin:read", "nexus:box:read"], members: [] },
];
const UNLINKED = ["Bayu Firmansyah", "Indah Permata", "Joko Susilo", "Lina Marlina", "Nanda Prakoso"];
const ADMINS = [
  { id: "dewi", name: "Dewi Lestari", email: "dewi.lestari@agrinas.example", role: "owner", from: "agrinas" },
  { id: "rizky", name: "Rizky Pratama", email: "rizky.pratama@agrinas.example", role: "admin", from: "agrinas" },
  { id: "sari", name: "Sari Wulandari", email: "sari.wulandari@agrinas.example", role: "admin", from: "agrinas" },
  { id: "bima", name: "Bima Nugraha", email: "bima.nugraha@noovoleum.example", role: "platform_owner", from: "noovoleum" },
  { id: "ayu", name: "Ayu Santoso", email: "ayu.santoso@noovoleum.example", role: "platform_admin", from: "noovoleum" },
];
// Areas an administrator can act on. kind: org = delegated to the org's own admins, platform = Noovoleum only,
// gated = waits for the deferred business approval workflow (never shown as working).
const AREAS = [
  { name: "Members and roles", note: "Invite, remove, change role, edit custom roles", kind: "org" },
  { name: "Templates and links", note: "Create, edit, link and detach, within the ceiling", kind: "org" },
  { name: "Ceiling", note: "The most this organisation can ever grant", kind: "platform" },
  { name: "Registered apps", note: "Register, pull catalogs, rotate secrets, disable", kind: "platform" },
  { name: "Stations", note: "Add or modify a station", kind: "gated" },
  { name: "Controlled pricing", note: "Change a controlled price", kind: "gated" },
];
// Invalidation feed. Revision is one global commit counter; an app-specific change leaves gaps in other apps' feeds.
const EVENTS = [
  [4292, "organizationRole", null, "11:05:44"], [4293, "oauthClient", ["ucoapp"], "13:20:05"], [4294, "member", null, "13:47:30"],
  [4295, "session", null, "14:02:11"], [4296, "acl_template", null, "14:18:40"], [4297, "acl_attachment", null, "14:19:02"],
  [4298, "acl_app", ["warden"], "14:32:07"],
  ...Array.from({ length: 19 }, (_, i) => [4299 + i, "acl_permission", ["warden"], "14:32:07"]), // 9 old actions out, 10 new in
  [4318, "acl_tombstone", ["warden"], "14:32:07"], [4319, "acl_app", ["warden"], "14:32:07"],
].map(([rev, kind, apps, at]) => ({ rev, kind, apps, at }));
const KIND = {
  organizationRole: ["Role changed", "A custom role in an organisation was created, edited or removed."],
  oauthClient: ["App client changed", "The app's client was enabled, disabled, or had its secret or redirects changed."],
  member: ["Membership changed", "A member joined, left or changed role."],
  session: ["Session changed", "A sign-in session started or ended."],
  acl_template: ["Template changed", "A template was created, edited or deleted."],
  acl_attachment: ["Template link changed", "A member was linked to or detached from a template."],
  acl_app: ["App registration changed", "The app's registration or catalog record was updated."],
  acl_permission: ["Catalog actions changed", "Actions were added to or removed from the app's catalog."],
  acl_tombstone: ["Removal recorded", "A removed action was recorded, so it cannot return without a confirmation."],
};
const reaches = (e, id) => !e.apps || e.apps.includes(id);
const revisionOf = (id, max = Infinity) => Math.max(0, ...EVENTS.filter(e => reaches(e, id) && e.rev <= max).map(e => e.rev));
// Consecutive revisions of one kind, one reach and one commit time collapse into one entry.
function runs(id) {
  const out = [];
  for (const e of EVENTS.filter(e => !id || reaches(e, id))) {
    const last = out.at(-1);
    if (last && last.kind === e.kind && last.to === e.rev - 1 && String(last.apps) === String(e.apps) && last.at === e.at) { last.to = e.rev; last.n++; }
    else out.push({ from: e.rev, to: e.rev, n: 1, kind: e.kind, apps: e.apps, at: e.at });
  }
  return out.reverse();
}
const leaseLeft = at => LEASE - (sec(NOW) - sec(at));
const PEOPLE = {
  ayu: { name: "Ayu Santoso", email: "ayu.santoso@noovoleum.example", initials: "AS", org: "noovoleum", role: "platform_admin", platformAdmin: true, appRead: true, appManage: true, orgManage: true },
  citra: { name: "Citra Maharani", email: "citra.maharani@noovoleum.example", initials: "CM", org: "noovoleum", role: "platform_auditor", platformAdmin: true, appRead: true },
  dewi: { name: "Dewi Lestari", email: "dewi.lestari@agrinas.example", initials: "DL", org: "agrinas", role: "owner", orgAdmin: true },
  agus: { name: "Agus Setiawan", email: "agus.setiawan@agrinas.example", initials: "AS", org: "agrinas", role: "member" },
};
// A state either names a view of the page or the persona whose permissions produce it.
const STATES = {
  apps: ["empty", "loading", "error", "readonly", "catalog-only"],
  app: ["register", "register-invalid", "register-conflict", "created", "no-source", "edit-source", "pulling", "diff", "removal", "removal-confirmed", "restore", "applied", "pull-failed", "stale-version", "rotated", "rotation-pending", "disabled", "enabled", "readonly", "forbidden", "not-found", "loading", "error"],
  templates: ["edit", "new", "outside-ceiling", "version-conflict", "link", "copy", "delete", "empty", "loading", "error", "forbidden", "platform-org", "cross-org"],
  delegated: ["partner", "forbidden", "cross-org", "platform-org", "loading", "error"],
  feed: ["empty", "loading", "error", "forbidden"],
};
const STATE_PERSONA = { readonly: "citra", "catalog-only": "dewi", partner: "dewi", "cross-org": "dewi" };

// ---- pure self-check exports (node check.js) -------------------------------------------------------------------------
if (typeof module !== "undefined") module.exports = { get MEMBERS() { return MEMBERS; }, get grantable() { return grantable; }, get render() { return render; }, get ICONS() { return ICONS; }, APPS, CATALOG, CEILING, TEMPLATES, UNLINKED, ADMINS, LEASE, ORGS, EVENTS, DIFF, WARDEN_BEFORE, STATES, count, flat, inEffect, gated, runs, revisionOf, leaseLeft };

// ---- rendering -----------------------------------------------------------------------------------------------------
// One stroke icon set (24px grid, 1.75 stroke), carried over from Suite V5 and extended. No unicode symbols as icons.
const ICONS = {
  apps: '<circle cx="5" cy="5" r="1.6"/><circle cx="12" cy="5" r="1.6"/><circle cx="19" cy="5" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/><circle cx="5" cy="19" r="1.6"/><circle cx="12" cy="19" r="1.6"/><circle cx="19" cy="19" r="1.6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>', chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>', close: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12 4 4 10-10"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.6-3.5M4 5v3.5h3.5M4 13a8 8 0 0 0 14.6 3.5M20 19v-3.5h-3.5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  alert: '<path d="M12 4 2.5 20h19L12 4Z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.01"/>',
  building: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 8h1.5M13.5 8H15M9 12h1.5M13.5 12H15M10 21v-4h4v4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/>',
};
const icon = (name, cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const BRAND = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c3.5 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.8 6-11Zm0 6.2c-1.8 2.3-3 4.2-3 5.8a3 3 0 0 0 6 0c0-1.6-1.2-3.5-3-5.8Z"/></svg>';
const SUITE = [["AppAdmin", "Compliance and business records"], ["Warden", "Operations and field work"], ["Nexus", "Devices, linking and telemetry"], ["Auth", "Identity and access"]];
// One status component and one vocabulary: dot + word. Colour is never the only signal.
const st = (tone, label) => `<span class="status ${tone}"><span class="dot" aria-hidden="true"></span>${label}</span>`;
const mono = s => `<span class="mono">${s}</span>`;
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const PAGE = HAS_DOM ? document.currentScript.dataset.page : "";
const state = (STATES[PAGE] || []).includes(params.get("state")) ? params.get("state") : "";
const persona = PEOPLE[params.get("as")] ? params.get("as") : STATE_PERSONA[state] || (state === "forbidden" ? (PAGE === "feed" || PAGE === "app" ? "dewi" : "agus") : "ayu");
const me = PEOPLE[persona];
const ORG_PAGE = PAGE === "templates" || PAGE === "delegated";
// A platform operator works on a partner organisation through platform access, so the mockup opens on Agrinas.
const orgId = ORGS[params.get("org")] ? params.get("org") : state === "platform-org" || state === "cross-org" ? "noovoleum" : ORG_PAGE || me.orgManage ? "agrinas" : me.org;
// Links carry the theme and the persona, so a click-through stays in one coherent view.
const url = (file, o = {}) => {
  const p = new URLSearchParams(o);
  if (persona !== "ayu" && !p.has("as")) p.set("as", persona);
  if (DARK) p.set("theme", "dark");
  const s = p.toString();
  return file + (s ? "?" + s : "");
};
const PHONE = HAS_DOM && matchMedia("(max-width:760px)").matches;
const pick = o => url(PAGE + ".html", o) + (PHONE ? "#inspector" : ""); // phone: the inspector sits below the list

const heading = (title, scope, actions = "", back = "") => `${back}<header class="page-heading"><div><h1>${title}</h1><p class="scope-line">${scope.map(s => `<span>${s}</span>`).join("")}</p></div>${actions ? `<div class="heading-actions">${actions}</div>` : ""}</header>`;
const notice = (tone, ic, title, body) => `<div class="notice ${tone}" role="${tone === "danger" ? "alert" : "status"}">${icon(ic)}<div><strong>${title}</strong>${body}</div></div>`;
const statePanel = (ic, title, body, action = "") => `<section class="panel state-panel">${icon(ic)}<h2>${title}</h2><p>${body}</p>${action}</section>`;
const loading = label => `<section class="panel" aria-busy="true"><p class="sr-only" role="status">Loading ${label}</p>${'<div class="sk-row"><span class="sk"></span><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>'.repeat(5)}</section>`;
const failed = (what, file) => statePanel("alert", `Could not load ${what}`, "The server answered: unavailable. Nothing was changed. Try again in a moment.", `<a class="button" href="${url(file)}">${icon("refresh")}Try again</a>`);
const metric = (title, value, small, foot) => `<div class="metric"><p>${title}</p><strong>${value}<small> ${small}</small></strong><span>${foot}</span></div>`;
const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
const appStatus = a => a.disabled ? st("neutral", "Disabled") : st("positive", "Active");
const host = u => new URL(u).host;
const chips = list => list.map(a => `<span class="chip mono">${a}</span>`).join("");
const catalogRows = (id, catalog) => Object.entries(catalog).map(([r, acts]) => {
  const held = acts.filter(a => gated(`${id}:${r}:${a}`));
  return `<li>${mono(r)}<span>${chips(acts)}</span>${held.length ? `<small>${held.join(", ")}: not available to organisations. Waits for an approval workflow that does not exist yet.</small>` : ""}</li>`;
}).join("");
const asOf = `As of ${NOW} WIB, ${TODAY}`;
const SYNTHETIC_SECRET = "synthetic-not-a-real-secret-0000000000000000";

// ---- 1. Registered apps -------------------------------------------------------------------------------------------
function pageApps() {
  const register = me.appManage ? `<a class="button primary" href="${url("app.html", { state: "register" })}">${icon("plus")}Register app</a>` : "";
  const head = heading("Registered apps", ["Platform", asOf], register);
  if (state === "loading") return head + loading("registered apps");
  if (state === "error") return head + failed("registered apps", "apps.html");
  if (state === "empty") return head + statePanel("apps", "No apps registered yet", "Register an app to give it an audience, a client and a catalog of the actions it offers. Nothing is granted until an organisation grants it.", register);
  const sel = app(params.get("app")) || APPS[0];
  if (!me.appRead) {
    // Existing read-only page (GET /v1/apps): any signed-in user sees the catalog, never lifecycle or sources.
    const rows = APPS.map(a => `<tr class="${a === sel ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${pick({ app: a.id })}" ${a === sel ? 'aria-current="true"' : ""}><span class="row-name">${title(a)}</span><span class="row-meta mono">${a.id}</span><span class="row-facts">${plural(count(a.catalog), "action")}</span></a></td><td class="col-hide mono">${a.audience}</td><td class="numeric col-hide">${count(a.catalog)}</td><td class="col-hide">${a.updated}</td></tr>`).join("");
    return heading("Registered apps", ["Platform"]) + notice("", "info", "Catalog only", "You can see which actions each app offers. Sources, secrets and lifecycle are visible to Noovoleum platform staff.")
      + `<div class="register-layout wide"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">App</th><th scope="col" class="col-hide">Audience</th><th scope="col" class="numeric col-hide">Actions</th><th scope="col" class="col-hide">Registered</th></tr></thead><tbody>${rows}</tbody></table></div><p class="table-footnote">A catalog lists what an app can offer. Your organisation can grant only what its ceiling allows.</p></div>`
      + `<aside class="inspector" id="inspector" aria-label="Selected app"><h2>${title(sel)}</h2><p class="inspector-id mono">${sel.id}</p><h3>Available actions</h3>${count(sel.catalog) ? `<ul class="rows">${catalogRows(sel.id, sel.catalog)}</ul>` : `<p class="inspector-guidance">This app has not published a catalog yet.</p>`}</aside></div>`;
  }
  const active = APPS.filter(a => !a.disabled).length, withCatalog = APPS.filter(a => count(a.catalog)).length;
  const source = a => a.source ? `${host(a.source)}<span class="sub">${a.pulled ? "Pulled " + a.pulled : "Never pulled"}</span>` : `Registers at deploy<span class="sub">Updated ${a.updated}</span>`;
  const rows = APPS.map(a => `<tr class="${a === sel ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${pick({ app: a.id })}" ${a === sel ? 'aria-current="true"' : ""}><span class="row-name">${title(a)}</span><span class="row-meta">${a.name ? mono(a.id) : "Named by its first catalog"}</span><span class="row-facts">${appStatus(a)}<span>${plural(count(a.catalog), "action")}</span><span>Revision ${revisionOf(a.id)}</span></span></a></td><td class="col-hide">${appStatus(a)}</td><td class="col-hide">${source(a)}</td><td class="numeric col-hide">${count(a.catalog)}<span class="sub">${plural(Object.keys(a.catalog).length, "resource")}</span></td><td class="numeric col-hide">${revisionOf(a.id)}</td></tr>`).join("");
  const inspector = `<h2>${title(sel)}</h2><p class="inspector-id mono">${sel.id}</p>`
    + `<dl class="inspector-status"><div><dt>Status</dt><dd>${appStatus(sel)}</dd></div><div><dt>Catalog</dt><dd>${count(sel.catalog) ? st("neutral", plural(count(sel.catalog), "action")) : st("warning", "No catalog")}</dd></div></dl>`
    + `<dl class="facts">${fact("Audience", mono(sel.audience))}${fact("Catalog source", sel.source ? mono(sel.source) : "None. Registers at deploy")}${fact("Last pull", sel.pulled || (sel.source ? "Never pulled" : "Not used"))}${fact("Catalog version", sel.version ?? "None")}${fact("Revision", revisionOf(sel.id))}${fact("Redirects", sel.redirects.length)}</dl>`
    + (count(sel.catalog) ? `<h3>Available actions</h3><ul class="rows">${catalogRows(sel.id, sel.catalog)}</ul>` : "")
    + `<a class="button" href="${url("app.html", { app: sel.id, ...(!sel.source && { state: "no-source" }) })}">Open ${title(sel)}</a>`;
  return head + (me.appManage ? "" : notice("", "info", "Read only", "Your platform role can view registered apps but cannot change them."))
    + `<section class="summary" aria-label="Summary">${metric("Registered apps", APPS.length, "", `<b>${active} active</b>, ${APPS.length - active} disabled`)}${metric("Available actions", CATALOG.length, `across ${withCatalog} apps`, "<b>Not grants.</b> An organisation grants within its ceiling.")}</section>`
    + `<div class="register-layout wide"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">App</th><th scope="col" class="col-hide">Status</th><th scope="col" class="col-hide">Catalog source</th><th scope="col" class="numeric col-hide">Actions</th><th scope="col" class="numeric col-hide">Revision</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p class="table-footnote">${APPS.length} of ${APPS.length} apps. The built-in Auth catalog is managed by migrations and is not listed. Revision is the last change that reached the app; see <a class="link-button" href="${url("feed.html")}">Change feed</a>.</p></div>`
    + `<aside class="inspector" id="inspector" aria-label="Selected app">${inspector}</aside></div>`;
}

// ---- 2. App detail and onboarding ----------------------------------------------------------------------------------
function registerForm() {
  const bad = state === "register-invalid", dup = state === "register-conflict";
  const field = (id, label, value, hint, invalid, attrs = "") => `<div class="field${invalid ? " invalid" : ""}"><label for="${id}">${label}</label><input id="${id}" value="${value}" spellcheck="false" autocomplete="off" ${attrs} ${invalid ? `aria-invalid="true" aria-describedby="${id}-hint"` : ""}><small id="${id}-hint">${invalid || hint}</small></div>`;
  const filled = bad || dup;
  return heading("Register app", ["Platform", "Step 1 of 2: register, then pull the catalog"], "", `<a class="back" href="${url("apps.html")}">${icon("chevronLeft")}Registered apps</a>`)
    + `<div class="detail"><section class="panel"><div class="panel-body">`
    + (dup ? notice("danger", "alert", "Not registered", "An app with this ID or this audience already exists. Nothing was created.") : "")
    + field("app-id", "App ID", filled ? (bad ? "Wellspring 2" : "warden") : "", "Lowercase letters, digits, dash or underscore; 2 to 32 characters. Cannot be auth, system or platform.", bad && "Use lowercase letters, digits, dash or underscore, starting with a letter.")
    + field("audience", "Audience", filled ? "https://wellspring.noovoleum.example" : "", "The HTTPS address tokens for this app are issued for. It cannot be changed later.", "", 'placeholder="https://app.example.com"')
    + field("redirects", "Redirect address", filled ? "https://wellspring.noovoleum.example/auth/callback" : "", "Exact HTTPS sign-in callback. Up to 32; leave empty for an app with no user sign-in.", "", 'placeholder="https://app.example.com/auth/callback"')
    + field("registry", "Catalog URL (optional)", filled ? (bad ? "https://wellspring.noovoleum.example/permissions.json" : "https://wellspring.noovoleum.example/.well-known/permissions.json") : "", "Must be https://host/.well-known/permissions.json on a host Noovoleum operations has approved.", bad && "Must end in /.well-known/permissions.json on an approved host.", 'placeholder="https://app.example.com/.well-known/permissions.json"')
    + `</div><div class="panel-foot"><a class="button primary" href="${url("app.html", { state: "created" })}">Register app</a><a class="button" href="${url("apps.html")}">Cancel</a></div></section>`
    + `<aside class="panel"><div class="panel-head"><h2>What registering does</h2></div><div class="panel-body stack"><p>Creates the app, its audience and one confidential client in a single step. The client secret is shown once.</p><p>The catalog defines the actions the app offers. It never grants anything, changes the audience or raises a ceiling.</p><p>The display name comes from the catalog, not from this form.</p></div></aside></div>`;
}
function pageApp() {
  if (state.startsWith("register")) return registerForm();
  const back = `<a class="back" href="${url("apps.html")}">${icon("chevronLeft")}Registered apps</a>`;
  if (state === "loading") return heading("App", ["Platform"], "", back) + loading("app");
  if (state === "error") return heading("App", ["Platform"], "", back) + failed("this app", "app.html");
  if (!me.appRead) return heading("App", ["Platform"], "", back) + statePanel("lock", "You do not have access to app management", "Registering apps, pulling catalogs and rotating secrets is limited to Noovoleum platform staff. Ask a platform admin if you need a change.", `<a class="button" href="${url("apps.html")}">Back to registered apps</a>`);
  if (state === "not-found") return heading("App", ["Platform"], "", back) + statePanel("apps", "No app with this ID", "It may have been registered under another ID. Check the list of registered apps.", `<a class="button" href="${url("apps.html")}">Back to registered apps</a>`);
  const created = state === "created", fresh = created || params.get("fresh") === "1";
  const base = created ? app("wellspring") : state === "no-source" ? app("nexus") : app(params.get("app")) || app(state === "disabled" ? "wellspring" : "warden");
  const target = app(params.get("app")), firstPull = state === "pulling" && target && target.id !== "warden";
  const before = ["pulling", "diff", "removal", "removal-confirmed", "pull-failed", "stale-version"].includes(state) && !firstPull;
  const a = before ? { ...app("warden"), ...WARDEN_BEFORE } : state === "disabled" ? { ...base, disabled: true } : fresh || state === "enabled" ? { ...base, disabled: false } : base;
  const revision = before ? revisionOf(a.id, 4297) : revisionOf(a.id);
  const manage = me.appManage, self = o => url("app.html", { app: a.id, ...(fresh && { fresh: 1 }), ...o });
  const pullLabel = state === "pulling" && a.source ? "Pulling" : "Pull catalog";
  const pull = !manage ? "" : `<a class="button primary" href="${self(a.source ? { state: a.id === "warden" ? "diff" : "pulling" } : { state: "no-source" })}" ${state === "pulling" || !a.source ? 'aria-disabled="true" tabindex="-1"' : ""}>${icon("refresh")}${pullLabel}</a>`;
  let top = "";
  if (!manage) top = notice("", "info", "Read only", "Your platform role can view this app but cannot pull its catalog, rotate its secret or disable it.");
  if (created) top = notice("positive", "check", "App registered", `Copy the client secret now. It is shown once and cannot be read again.<p class="secret mono">${SYNTHETIC_SECRET}</p>Next: pull the catalog so the app's actions become available to grant.`);
  if (state === "pulling" && a.source) top = notice("", "refresh", "Fetching the catalog", `Reading ${mono(a.source)}. The source has 5 seconds to answer. Nothing changes yet.`);
  if (state === "pull-failed") top = notice("danger", "alert", "Catalog not fetched", `The source did not answer within 5 seconds. The current catalog is unchanged: ${plural(count(a.catalog), "action")}, version ${a.version}. <a href="${self({ state: "diff" })}">Try again</a>`);
  if (state === "stale-version") top = notice("danger", "alert", "Catalog not applied", "The source is serving an older catalog version than the one already applied. Nothing was changed. Ask the app team to publish the current catalog.");
  if (state === "applied") top = notice("positive", "check", "Catalog applied", `Version ${a.version}, ${plural(count(a.catalog), "action")}: 2 added, 1 removed. This is revision ${revision}. Apps using the Auth SDK drop older cached access within ${LEASE} seconds. <a href="${url("feed.html", { app: a.id })}">Watch it in the change feed</a>`);
  if (state === "rotated") top = notice("warning", "alert", "New client secret", `Copy it now. It is shown once.<p class="secret mono">${SYNTHETIC_SECRET}</p>The previous secret keeps working until you revoke it, so you can deploy without downtime.`);
  if (state === "rotation-pending") top = notice("danger", "alert", "Secret not rotated", "A rotation is already in progress: two secrets are valid. Revoke the old secret before rotating again.");
  if (a.disabled && !top) top = notice("warning", "alert", "This app is disabled", "Its client cannot get tokens and live access checks for it are refused. Its registration, catalog and existing grants are kept.");
  if (state === "edit-source") top = notice("warning", "alert", "Changing the catalog URL", "The last pull time and content hash are cleared. The current catalog stays in place until the next pull from the new URL.");
  if (state === "no-source") top = notice("", "info", "No catalog URL", "This app registers its catalog when it deploys. Set a catalog URL to pull it from here instead.");

  let review = "";
  if (state === "diff") {
    const group = (label, n, items) => `<div class="rows-head"><span>${label}</span><span>${n}</span></div><ul class="rows">${items}</ul>`;
    review = `<section class="panel" aria-labelledby="review-title"><div class="panel-head"><h2 id="review-title">Review catalog changes</h2><p>Version ${WARDEN_BEFORE.version} to ${app("warden").version}. ${count(WARDEN_BEFORE.catalog)} actions now, ${count(app("warden").catalog)} after.</p></div>`
      + group("Added", DIFF.added.length, DIFF.added.map(([p, d]) => `<li>${mono(p)}${st("positive", "New")}<small>${d}. Owners and admins get it where their ceiling allows; everyone else needs a role or template.</small></li>`).join(""))
      + group("Changed", DIFF.changed.length, DIFF.changed.map(([r, was, now]) => `<li>${mono(r)}${st("neutral", "Description")}<small>“${was}” becomes “${now}”. No change to access.</small></li>`).join(""))
      + group("Removed", DIFF.removed.length, DIFF.removed.map(p => `<li>${mono(p)}${st("warning", "Needs confirmation")}<small>Still granted in at least one organisation.</small></li>`).join(""))
      + `<div class="panel-foot"><a class="button primary" href="${self({ state: "removal" })}">Continue</a><a class="button" href="${self()}">Discard</a><span>Nothing changes until you apply. An organisation whose ceiling uses a wildcard includes new actions automatically.</span></div></section>`;
  }
  if (state === "removal" || state === "removal-confirmed") {
    const ok = state === "removal-confirmed";
    review = `<section class="panel" aria-labelledby="review-title"><div class="panel-head"><h2 id="review-title">Confirm removal</h2><p>Step 2 of 2. ${plural(DIFF.removed.length, "action is", "actions are")} still granted.</p></div><div class="panel-body stack"><p>Removing an action takes it away from every member who has it, at their next access check (${LEASE} seconds or less). The removal is recorded: if the app publishes this action again, it stays out until someone confirms the restore.</p>`
      + DIFF.removed.map(p => `<label class="check"><input type="checkbox" data-enables="apply-removal" ${ok ? "checked" : ""}><span>Remove ${mono(p)}</span></label>`).join("")
      + `</div><div class="panel-foot"><a class="button danger-text" id="apply-removal" href="${self({ state: "applied" })}" ${ok ? "" : 'aria-disabled="true" tabindex="-1"'}>Remove ${plural(DIFF.removed.length, "action")} and apply</a><a class="button" href="${self({ state: "diff" })}">Back</a><span>The 2 added actions are applied in the same step.</span></div></section>`;
  }
  if (state === "restore") {
    review = `<section class="panel" aria-labelledby="review-title"><div class="panel-head"><h2 id="review-title">Confirm restore</h2><p>1 removed action is coming back.</p></div><div class="panel-body stack"><p>The fetched catalog includes an action that was removed earlier. Restoring it makes it available to grant again, and roles or templates that still list it start granting it within ${LEASE} seconds.</p><label class="check"><input type="checkbox" data-enables="apply-restore"><span>Restore ${mono("warden:invoice:export")}</span></label></div><div class="panel-foot"><a class="button primary" id="apply-restore" href="${self()}" aria-disabled="true" tabindex="-1">Restore 1 action and apply</a><a class="button" href="${self()}">Cancel</a><span>Nothing changes until you apply.</span></div></section>`;
  }
  const editing = state === "edit-source";
  const sourcePanel = a.source && !editing
    ? `<dl class="facts">${fact("Catalog URL", mono(a.source))}${fact("Last pull", a.pulled || "Never pulled")}${fact("Content hash", a.hash ? mono(a.hash) : "None yet")}${fact("Catalog version", a.version ?? "None")}${fact("Revision", revision)}</dl>${manage ? `<a class="button" href="${self({ state: "edit-source" })}">Change catalog URL</a>` : ""}`
    : `<div class="field"><label for="set-source">Catalog URL</label><input id="set-source" class="mono" value="${a.source || ""}" placeholder="https://${a.id}.noovoleum.example/.well-known/permissions.json" spellcheck="false" ${manage ? "" : "readonly"}><small>Must be https://host/.well-known/permissions.json on a host Noovoleum operations has approved.</small></div>${manage ? `<div class="actions"><a class="button primary" href="${self()}">Save catalog URL</a>${editing ? `<a class="button" href="${self()}">Cancel</a>` : ""}</div>` : ""}<dl class="facts">${fact(a.source ? "Catalog updated" : "Registered at deploy", a.updated)}${fact("Catalog version", a.version ?? "None")}${fact("Revision", revision)}</dl>`;
  const catalog = `<section class="panel"><div class="panel-head"><h2>Catalog</h2><p>${count(a.catalog) ? `${plural(count(a.catalog), "available action")} in ${plural(Object.keys(a.catalog).length, "resource")}` : "No actions yet"}</p></div><div class="panel-body">${sourcePanel}</div>`
    + (count(a.catalog) ? `<div class="rows-head"><span>Resource</span><span>Actions</span></div><ul class="rows">${catalogRows(a.id, a.catalog)}</ul>` : `<div class="panel-body"><p>${a.source ? "Pull the catalog to list the actions this app offers." : ""}</p></div>`)
    + `<div class="panel-foot"><span>Available actions are not grants. Pulls run when you ask, not on a schedule.</span></div></section>`;
  const pending = state === "rotated" || state === "rotation-pending";
  const side = `<aside class="stack"><section class="panel"><div class="panel-head"><h2>Registration</h2></div><div class="panel-body"><dl class="facts">${fact("App ID", mono(a.id))}${fact("Audience", `${mono(a.audience)}<span>Cannot be changed</span>`)}${fact("Client ID", mono(a.client))}${fact("Redirects", a.redirects.length ? a.redirects.map(mono).join("") : "None")}</dl>${manage ? `<a class="button" href="${self()}">Edit redirects</a>` : ""}</div></section>`
    + `<section class="panel"><div class="panel-head"><h2>Client secret</h2>${pending ? st("warning", "2 secrets valid") : ""}</div><div class="panel-body stack"><p>${pending ? "The new and the previous secret both work. Revoke the old one once the app is deployed with the new secret." : "Rotating issues a new secret and keeps the current one valid until you revoke it."}</p>${manage ? (pending ? `<a class="button" href="${self()}">Revoke old secret</a>` : `<a class="button" href="${self({ state: "rotated" })}">Rotate secret</a>`) : ""}</div></section>`
    + `<section class="panel"><div class="panel-head"><h2>Lifecycle</h2>${appStatus(a)}</div><div class="panel-body stack"><p>${a.disabled ? "Enable the app to let its client get tokens again." : "Disabling stops the app's client from getting tokens and refuses its live access checks. Nothing is deleted."}</p>${manage ? (a.disabled ? `<a class="button" href="${self({ state: "enabled" })}">Enable app</a>` : `<a class="button danger-text" href="${self({ state: "disabled" })}">Disable app</a>`) : ""}</div></section></aside>`;
  return heading(title(a), [mono(a.id), a.disabled ? "Disabled" : "Active", `Revision ${revision}`], pull, back) + `<div class="detail"><div class="stack">${top}${review}${catalog}</div>${side}</div>`;
}

// ---- 3. Org templates ----------------------------------------------------------------------------------------------
const grantable = [...CEILING].filter(p => CATALOG.includes(p) && !gated(p));
const MEMBERS = [...ADMINS.filter(a => a.from === "agrinas").map(a => a.name), ...TEMPLATES.flatMap(t => t.members), ...UNLINKED].sort();
const pct = (n, d) => Math.round(n * 100 / d) + "%";
function orgGate(title) {
  const org = ORGS[orgId];
  if (org.platform && !me.platformAdmin) return heading(title, [org.name]) + statePanel("lock", "This organisation is outside your access", `You administer ${ORGS[me.org].name} only. Nothing in another organisation can be viewed or changed from your account.`, `<a class="button" href="${url(PAGE + ".html")}">Back to ${ORGS[me.org].name}</a>`);
  if (org.platform) return heading(title, [org.name, "Platform organisation"]) + statePanel("building", `${title} does not apply to the platform organisation`, "Noovoleum platform staff hold fixed platform roles instead. Choose a partner organisation to manage its templates and administrators.", `<a class="button" href="${url(PAGE + ".html", { org: "agrinas" })}">Open Agrinas</a>`);
  if (!me.orgAdmin && !me.orgManage) return heading(title, [org.name]) + statePanel("lock", `You do not have access to ${title.toLowerCase()}`, `Only owners and admins of ${org.name} can open this page. Ask one of them if you need a change.`);
  return "";
}
function permissionGrid(selected) {
  return APPS.filter(a => count(a.catalog)).map(a => {
    const mine = flat(a.id, a.catalog), allowed = mine.filter(p => grantable.includes(p));
    return `<section class="panel"><div class="panel-head"><h2>${a.name}</h2><p>${allowed.filter(p => selected.includes(p)).length} of ${allowed.length} within ceiling selected</p></div>`
      + Object.entries(a.catalog).map(([r, acts]) => `<div class="pgrid-row">${mono(r)}${acts.map(act => {
        const p = `${a.id}:${r}:${act}`;
        if (gated(p)) return `<span class="pcell">${mono(act)}${st("off", "Not available")}</span>`;
        if (!CEILING.has(p)) return `<span class="pcell">${mono(act)}${st("off", "Above ceiling")}</span>`;
        return `<label class="check"><input type="checkbox" ${selected.includes(p) ? "checked" : ""} aria-label="${p}">${mono(act)}</label>`;
      }).join("")}</div>`).join("") + `</section>`;
  }).join("");
}
function pageTemplates() {
  const gate = orgGate("Templates"); if (gate) return gate;
  const org = ORGS[orgId], self = o => url("templates.html", o);
  const scope = [org.name, "Organisation scope only", `Ceiling ${grantable.length} of ${CATALOG.length} actions (${pct(grantable.length, CATALOG.length)})`];
  const create = `<a class="button primary" href="${self({ state: "new" })}">${icon("plus")}New template</a>`;
  if (state === "loading") return heading("Templates", [org.name]) + loading("templates");
  if (state === "error") return heading("Templates", [org.name]) + failed("templates", "templates.html");
  if (state === "empty") return heading("Templates", scope, create) + statePanel("building", "No templates yet", `A template is a named set of actions for ${org.name}. Link members to it and they follow every later edit, always within the ceiling.`, create);
  const t = TEMPLATES.find(x => x.id === params.get("tpl")) || TEMPLATES[0];
  const live = x => x.permissions.filter(inEffect);
  if (["edit", "new", "outside-ceiling", "version-conflict"].includes(state)) {
    const fresh = state === "new", selected = fresh ? [] : t.permissions.filter(inEffect), dropped = fresh ? 0 : t.permissions.length - selected.length;
    const stale = dropped ? notice("warning", "alert", `${plural(dropped, "action")} will be dropped`, `${t.name} lists ${plural(dropped, "action")} that the app no longer offers or the ceiling no longer allows. Saving removes ${dropped === 1 ? "it" : "them"} from the template.`) : "";
    const top = stale + (state === "outside-ceiling" ? notice("danger", "alert", "Not saved", `At least one selected action is no longer within the ceiling for ${org.name}. The ceiling was reloaded and those actions are now locked. Review the selection and save again.`)
      : state === "version-conflict" ? notice("danger", "alert", "Not saved", `Someone else saved this template while you were editing. Your changes were not applied. <a href="${self({ state: "edit", tpl: t.id })}">Reload the latest version</a>`) : "");
    return heading(fresh ? "New template" : `Edit ${t.name}`, scope, "", `<a class="back" href="${self({ tpl: t.id })}">${icon("chevronLeft")}Templates</a>`)
      + `<div class="detail"><div class="stack">${top}<section class="panel"><div class="panel-body"><div class="field"><label for="tpl-name">Name</label><input id="tpl-name" value="${fresh ? "" : t.name}" placeholder="Site manager"></div><div class="field"><label for="tpl-id">ID</label><input id="tpl-id" class="mono" value="${fresh ? "" : t.id}" placeholder="site_manager" spellcheck="false" ${fresh ? "" : "readonly"}><small>${fresh ? "Lowercase letters, digits, dash or underscore. Cannot be changed later." : "Cannot be changed."}</small></div></div></section>${permissionGrid(selected)}</div>`
      + `<aside class="panel"><div class="panel-head"><h2>${fresh ? "Create version 1" : `Save as version ${t.version + 1}`}</h2></div><div class="panel-body"><dl class="facts">${fact("Scope", `${org.name} only<span>Never its child organisations</span>`)}${fact("Selected", `${selected.length} of ${grantable.length}<span>actions within the ceiling</span>`)}${fact("Linked members", fresh ? "None yet" : `${t.members.length}<span>follow this save within ${LEASE} seconds</span>`)}${fact("Copies", "Not affected<span>a copied role never follows a template</span>")}</dl>`
      + `<div class="actions"><a class="button primary" href="${self({ tpl: t.id })}" ${fresh ? 'aria-disabled="true" tabindex="-1"' : ""}>${fresh ? "Create template" : "Save template"}</a><a class="button" href="${self({ tpl: t.id })}">Cancel</a></div></div><div class="panel-foot"><span>Locked actions are above the ceiling Noovoleum set. Station and pricing changes are not available: they wait for an approval workflow that does not exist yet.</span></div></aside></div>`;
  }
  const links = TEMPLATES.reduce((n, x) => n + x.members.length, 0);
  const effect = x => live(x).length === x.permissions.length ? st("positive", "All in effect") : st("warning", `${x.permissions.length - live(x).length} not in effect`);
  const rows = TEMPLATES.map(x => `<tr class="${x === t ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${pick({ tpl: x.id })}" ${x === t ? 'aria-current="true"' : ""}><span class="row-name">${x.name}</span><span class="row-meta mono">${x.id}</span><span class="row-facts">${effect(x)}<span>${plural(x.members.length, "linked member")}</span><span>Version ${x.version}</span></span></a></td><td class="col-hide numeric">${live(x).length} of ${x.permissions.length}</td><td class="col-hide">${effect(x)}</td><td class="col-hide numeric">${x.members.length}</td><td class="col-hide numeric">${x.version}</td></tr>`).join("");
  const byApp = APPS.map(a => [a, t.permissions.filter(p => p.startsWith(a.id + ":"))]).filter(([, ps]) => ps.length);
  let panel = `<div class="actions"><a class="button" href="${self({ state: "edit", tpl: t.id })}">Edit template</a><a class="button" href="${self({ state: "link", tpl: t.id })}">Link member</a><a class="button" href="${self({ state: "copy", tpl: t.id })}">Copy to role</a><a class="button danger-text" href="${self({ state: "delete", tpl: t.id })}">Delete</a></div>`;
  if (state === "link") panel = `<h3>Link a member</h3><div class="field"><label class="sr-only" for="link-member">Member of ${org.name}</label><span class="select"><select id="link-member">${MEMBERS.filter(m => !t.members.includes(m)).map(m => `<option>${m}</option>`).join("")}</select><span class="select-icon">${icon("chevronDown")}</span></span><small>Only members of ${org.name} can be linked. They get these actions within ${LEASE} seconds and follow every later edit.</small></div><div class="actions"><a class="button primary" href="${self({ tpl: t.id })}">Link member</a><a class="button" href="${self({ tpl: t.id })}">Cancel</a></div>`;
  if (state === "copy") panel = `<h3>Copy to a role</h3><div class="field"><label for="copy-name">New role name</label><input id="copy-name" class="mono" value="${t.id}_copy" spellcheck="false"><small>Creates a custom role in ${org.name} with the ${plural(live(t).length, "action")} in effect now. The copy is independent: later edits to ${t.name} do not change it, and it is managed on Roles.</small></div><div class="actions"><a class="button primary" href="${self({ tpl: t.id })}">Create role</a><a class="button" href="${self({ tpl: t.id })}">Cancel</a></div>`;
  if (state === "delete") panel = notice("danger", "alert", `Delete ${t.name}?`, `${plural(t.members.length, "linked member loses", "linked members lose")} these actions within ${LEASE} seconds. Roles copied from it are not affected.`) + `<div class="actions"><a class="button danger-text" href="${self()}">Delete template</a><a class="button" href="${self({ tpl: t.id })}">Cancel</a></div>`;
  const inspector = `<h2>${t.name}</h2><p class="inspector-id">${mono(t.id)} · Version ${t.version}</p>`
    + `<dl class="inspector-status"><div><dt>Scope</dt><dd>${st("neutral", `${org.name} only`)}</dd></div><div><dt>Ceiling</dt><dd>${effect(t)}</dd></div></dl>`
    + byApp.map(([a, ps]) => `<div class="rows-head"><span>${a.name}</span><span>${ps.filter(inEffect).length} of ${ps.length}</span></div><ul class="rows">${ps.map(p => `<li>${mono(p.slice(a.id.length + 1))}${inEffect(p) ? st("positive", "In effect") : st("warning", CATALOG.includes(p) ? "Above ceiling" : "Not in catalog")}${inEffect(p) ? "" : `<small>${CATALOG.includes(p) ? "Ignored until the ceiling allows it." : "The app no longer offers this action. It is ignored."}</small>`}</li>`).join("")}</ul>`).join("")
    + `<div class="rows-head"><span>Linked members, follow every edit</span><span>${t.members.length}</span></div>` + (t.members.length ? `<ul class="rows">${t.members.map(m => `<li><span>${m}</span><a class="link-button" href="${self({ tpl: t.id })}">Detach</a></li>`).join("")}</ul>` : `<p class="inspector-guidance">No member is linked to this template yet.</p>`)
    + `<div class="rows-head"><span>Copies, independent</span><span>Not tracked</span></div><p class="inspector-guidance">A role copied from this template keeps the actions it had when it was copied and never follows later edits. Find copies on Roles.</p>` + panel;
  return heading("Templates", scope, create)
    + `<section class="summary" aria-label="Summary">${metric("Templates", TEMPLATES.length, "", `<b>${plural(links, "member link")}</b> across ${org.members} members`)}${metric(`Ceiling for ${org.name}`, grantable.length, `of ${CATALOG.length} actions`, `<b>${pct(grantable.length, CATALOG.length)}</b> of the catalog, set by Noovoleum`)}</section>`
    + `<div class="register-layout wide"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">Template</th><th scope="col" class="numeric col-hide">Actions in effect</th><th scope="col" class="col-hide">Ceiling</th><th scope="col" class="numeric col-hide">Linked members</th><th scope="col" class="numeric col-hide">Version</th></tr></thead><tbody>${rows}</tbody></table></div><p class="table-footnote">${TEMPLATES.length} of ${TEMPLATES.length} templates. A linked member follows the template; a copied role does not. Neither can exceed the ceiling.</p></div><aside class="inspector" id="inspector" aria-label="Selected template">${inspector}</aside></div>`;
}

// ---- 4. Delegated admin --------------------------------------------------------------------------------------------
function pageDelegated() {
  const gate = orgGate("Delegated admin"); if (gate) return gate;
  const org = ORGS[orgId];
  if (state === "loading") return heading("Delegated admin", [org.name]) + loading("administrators");
  if (state === "error") return heading("Delegated admin", [org.name]) + failed("administrators", "delegated.html");
  const partner = !me.platformAdmin; // a partner sees that Noovoleum operators exist, never who they are
  const local = ADMINS.filter(a => a.from === orgId), staff = ADMINS.filter(a => a.from === "noovoleum");
  const who = ADMINS.find(a => a.id === params.get("who") && (!partner || a.from === orgId)) || (params.get("who") === "platform" && partner ? null : local[0]);
  const isStaff = !who || who.from === "noovoleum";
  const row = a => `<tr class="${a === who ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${pick({ who: a.id })}" ${a === who ? 'aria-current="true"' : ""}><span class="row-name">${a.name}</span><span class="row-meta">${a.email}</span><span class="row-facts">${mono(a.role)}</span></a></td><td class="col-hide mono">${a.role}</td></tr>`;
  const staffRows = partner ? `<tr class="${who ? "" : "selected"}"><td class="id-cell"><a class="row-link" href="${pick({ who: "platform" })}" ${who ? "" : 'aria-current="true"'}><span class="row-name">Noovoleum platform operators</span><span class="row-meta">Names are visible to Noovoleum staff</span><span class="row-facts"><span>Platform role</span></span></a></td><td class="col-hide">Platform role</td></tr>` : staff.map(row).join("");
  const cell = (label, html) => `<td data-label="${label}">${html}</td>`;
  const matrix = AREAS.map(area => {
    const name = `<td>${area.name}<span class="sub">${area.note}</span></td>`;
    if (area.kind === "gated") return `<tr>${name}${cell("Propose", st("off", "Not available"))}${cell("Approve", st("off", "Not available"))}${cell("Apply", st("off", "Not granted"))}</tr>`;
    const can = area.kind === "org" || isStaff;
    return `<tr>${name}<td colspan="2" data-label="Propose and approve" class="muted">No approval step</td>${cell("Apply", can ? st("positive", "Allowed") : st("neutral", "Not allowed"))}</tr>`;
  }).join("");
  const title = who ? who.name : "Noovoleum platform operators";
  const inspector = `<h2>${title}</h2><p class="inspector-id">${who ? `${who.email} · ${mono(who.role)}` : "Platform roles held by Noovoleum staff"}</p>`
    + `<dl class="inspector-status"><div><dt>Reach</dt><dd>${st("neutral", isStaff ? "All organisations" : `${org.name} only`)}</dd></div><div><dt>Authority from</dt><dd>${st("neutral", isStaff ? "Platform role" : `Role in ${org.name}`)}</dd></div></dl>`
    + `<p class="inspector-guidance">${isStaff ? `Noovoleum owns the system. Platform operators can administer ${org.name} and are the only ones who can change its ceiling or the registered apps.` : `${who.name} administers ${org.name} only, inside the ceiling Noovoleum sets. Nothing here reaches another organisation or the platform.`}</p>`
    + `<table class="matrix"><caption class="sr-only">What ${title} can propose, approve and apply in ${org.name}</caption><thead><tr><th scope="col">Area</th><th scope="col">Propose</th><th scope="col">Approve</th><th scope="col">Apply</th></tr></thead><tbody>${matrix}</tbody></table>`
    + `<p class="inspector-guidance">Propose, approve and apply are separate capabilities. Today every access change is applied directly by someone allowed to apply it; no request or approval step exists. Station and pricing changes are not granted by Auth to any role or template: until an approval workflow exists they stay with authorised Noovoleum operators inside the owning app.</p>`;
  return heading("Delegated admin", [org.name, `${local.length} of ${org.members} members administer`, partner ? "Noovoleum platform operators" : `${staff.length} Noovoleum platform operators`])
    + notice("", "building", `${org.name} administers ${org.name} only`, `Its owners and admins manage their own members, roles and templates, within the ceiling. They cannot open another organisation, change the ceiling or manage registered apps.`)
    + `<div class="register-layout split"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">Administrator</th><th scope="col" class="col-hide">Role</th></tr></thead><tbody><tr class="group"><td colspan="2">${org.name}, this organisation only<span>${local.length}</span></td></tr>${local.map(row).join("")}<tr class="group"><td colspan="2">Noovoleum platform, all organisations${partner ? "" : `<span>${staff.length}</span>`}</td></tr>${staffRows}</tbody></table></div><p class="table-footnote">${partner ? `${local.length} administrators in ${org.name}.` : `${local.length + staff.length} administrators: ${local.length} in ${org.name}, ${staff.length} at Noovoleum.`} Change who administers ${org.name} on Members.</p></div><aside class="inspector" id="inspector" aria-label="Selected administrator">${inspector}</aside></div>`;
}

// ---- 5. Change feed ------------------------------------------------------------------------------------------------
function pageFeed() {
  const refresh = `<a class="button" href="${url("feed.html", params.get("app") ? { app: params.get("app") } : {})}">${icon("refresh")}Refresh</a>`;
  if (!me.appRead) return heading("Change feed", ["Platform"]) + statePanel("lock", "You do not have access to the change feed", "The change feed is limited to Noovoleum platform staff. Changes you make in your own organisation still reach every app within 30 seconds.");
  if (state === "loading") return heading("Change feed", ["Platform", asOf]) + loading("changes");
  if (state === "error") return heading("Change feed", ["Platform", asOf], refresh) + failed("the change feed", "feed.html");
  if (state === "empty") return heading("Change feed", ["Platform", asOf], refresh) + statePanel("refresh", "No changes yet", "Every change to members, roles, templates, ceilings, sessions or app catalogs appears here with its revision, so you can see it reach each app.", "");
  const filter = app(params.get("app")), list = runs(filter?.id), total = list.reduce((n, r) => n + r.n, 0);
  const sel = list.find(r => String(r.to) === params.get("rev")) || list[0];
  const fresh = r => leaseLeft(r.at) > 0 ? st("warning", "Converging") : st("positive", "Converged");
  const reach = r => r.apps ? r.apps.map(id => title(app(id))).join(", ") : `All apps (${APPS.length})`;
  const revs = r => r.n === 1 ? String(r.to) : `${r.from} to ${r.to}`;
  const seg = (a, label, n) => `<a href="${url("feed.html", a ? { app: a } : {})}" ${(filter?.id || "") === a ? 'aria-current="true"' : ""}>${label} <span>${n}</span></a>`;
  const behind = APPS.filter(a => leaseLeft(EVENTS.find(e => e.rev === revisionOf(a.id)).at) > 0);
  const rows = list.map(r => `<tr class="${r === sel ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${pick({ ...(filter && { app: filter.id }), rev: r.to })}" ${r === sel ? 'aria-current="true"' : ""}><span class="row-name">${KIND[r.kind][0]}</span><span class="row-meta">Revision ${revs(r)}</span><span class="row-facts">${fresh(r)}<span>${reach(r)}</span><span>${r.at}</span></span></a></td><td class="col-hide">${reach(r)}</td><td class="col-hide numeric">${r.at}</td><td class="col-hide">${fresh(r)}</td></tr>`).join("");
  const left = leaseLeft(sel.at), done = new Date((sec(sel.at) + LEASE) * 1000).toISOString().slice(11, 19);
  const inspector = `<h2>${KIND[sel.kind][0]}</h2><p class="inspector-id">Revision ${revs(sel)}</p>`
    + `<dl class="inspector-status"><div><dt>SDK caches</dt><dd>${fresh(sel)}</dd></div><div><dt>Reached</dt><dd>${st("neutral", sel.apps ? plural(sel.apps.length, "app") : "All apps")}</dd></div></dl>`
    + `<p class="inspector-guidance">${KIND[sel.kind][1]} ${sel.apps ? "Only this app's cached access was dropped." : "Changes to people, organisations and sessions are sent to every app, to be safe."}</p>`
    + `<dl class="facts">${fact("Revisions", `${sel.n}<span>${revs(sel)}</span>`)}${fact("Source", mono(sel.kind))}${fact("Reached", reach(sel))}${fact("Committed", `${sel.at} WIB`)}${fact("Caches current by", `${done} WIB<span>${left > 0 ? `up to ${left} seconds left` : `${LEASE} seconds after the commit`}</span>`)}</dl>`
    + `<h3>How a change reaches an app</h3><p class="inspector-guidance">An app that is watching the feed drops its cached access as soon as it sees a new revision. An app that misses it still cannot keep cached access for more than ${LEASE} seconds. Sensitive writes ask Auth every time and are never cached. Requests already approved before the change are not cancelled, and sign-in tokens refresh separately, within 5 minutes.</p>`
    + `<p class="inspector-guidance">The feed says that something changed, not who changed it or for whom. <a class="link-button" href="?note=Audit%20log" data-note="Audit log">Audit log</a> has the detail.</p>`;
  return heading("Change feed", ["Platform", asOf], refresh)
    + `<section class="summary" aria-label="Summary">${metric("Latest revision", EVENTS.at(-1).rev, "", `committed <b>${EVENTS.at(-1).at}</b> WIB, ${TODAY}`)}${metric("Apps still converging", behind.length, `of ${APPS.length}`, behind.length ? `<b>${behind.map(title).join(", ")}</b>: current within ${LEASE} seconds of the commit` : `every SDK cache is within its ${LEASE} second lease`)}</section>`
    + `<div class="register-controls"><div class="segmented" role="group" aria-label="App">${seg("", "All apps", EVENTS.length)}${APPS.map(a => seg(a.id, title(a), EVENTS.filter(e => reaches(e, a.id)).length)).join("")}</div><span class="shown-count">${plural(list.length, "entry", "entries")}, ${plural(total, "revision")}</span></div>`
    + `<div class="register-layout wide"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">Change</th><th scope="col" class="col-hide">Reached</th><th scope="col" class="numeric col-hide">Committed</th><th scope="col" class="col-hide">SDK caches</th></tr></thead><tbody>${rows}</tbody></table></div><p class="table-footnote">Newest first, revisions ${EVENTS[0].rev} to ${EVENTS.at(-1).rev} from ${TODAY}. Revisions are one shared counter, so an app's own list can skip numbers. SDK caches converge within a hard lease of ${LEASE} seconds or less. The status is that time bound, not a report from each app.</p></div><aside class="inspector" id="inspector" aria-label="Selected change">${inspector}</aside></div>`;
}

// ---- shell ---------------------------------------------------------------------------------------------------------
function shell(content) {
  const shown = ORGS[orgId].platform && !me.platformAdmin ? me.org : orgId;
  const org = ORGS[shown], onOrg = ORG_PAGE, o = { org: shown };
  const navLink = (key, label, href, note) => `<a ${PAGE === key ? 'class="active" aria-current="page"' : ""} href="${note ? "?note=" + encodeURIComponent(label) : href}" ${note ? `data-note="${label}"` : ""}>${label}</a>`;
  const switcher = `<details class="disclosure org-switch"><summary aria-label="Organisation: ${org.name}"><span class="brand-mark">${BRAND}</span><span>${org.name}<small>${shown === me.org ? me.role : "platform access"}</small></span><span class="chevron">${icon("chevronDown")}</span></summary><div class="popover"><p class="menu-heading">Organisations</p><a class="menu-item" href="${url("templates.html", { org: me.org })}">${icon("building")}${ORGS[me.org].name}</a>${me.orgManage ? `<p class="menu-heading">Platform access</p><a class="menu-item" href="${url("templates.html", { org: "agrinas" })}">${icon("building")}Agrinas</a>` : ""}</div></details>`;
  const nav = `${switcher}<nav class="local-nav" aria-label="Auth"><p class="nav-section">Organisation</p>${navLink("", "Overview", "", 1)}${navLink("", "Members", "", 1)}${navLink("", "Roles", "", 1)}${navLink("", "Ceiling", "", 1)}${navLink("templates", "Templates", url("templates.html", o))}${navLink("delegated", "Delegated admin", url("delegated.html", o))}`
    + `<p class="nav-section">Platform</p>${navLink(PAGE === "app" ? "app" : "apps", "Registered apps", url("apps.html"))}${me.appRead ? navLink("feed", "Change feed", url("feed.html")) : ""}${me.platformAdmin ? navLink("", "Audit log", "", 1) : ""}${navLink("", "API docs", "", 1)}${navLink("", "Demo services", "", 1)}</nav>`;
  const themeParams = new URLSearchParams(params); DARK ? themeParams.delete("theme") : themeParams.set("theme", "dark");
  const suite = SUITE.map(([name, text]) => `<a class="app-entry" href="?note=${name}" ${name === "Auth" ? 'aria-current="page"' : `data-note="${name}"`}><span class="app-text"><strong>${name}</strong><small>${text}</small></span>${name === "Auth" ? icon("check", "icon entry-tail") : ""}</a>`).join("");
  return `<a class="skip" href="#main">Skip to content</a>
<aside class="specimen-bar" aria-label="Design specimen"><span><b>Engine management mockup</b> · synthetic data, no live services</span><nav aria-label="Specimen pages"><a href="${url("index.html")}">All screens</a><a href="NOTES.md">Notes</a></nav></aside>
<header class="product-bar"><div class="bar-start"><details class="disclosure" id="app-switcher"><summary class="icon-button" aria-label="Switch applications">${icon("apps")}</summary><div class="popover app-popover"><p class="menu-heading">Applications</p>${suite}</div></details><a class="wordmark" href="${url("apps.html")}"><span class="brand-mark">${BRAND}</span>noovoleum</a><span class="bar-divider" aria-hidden="true"></span><span class="current-product">Auth</span><span class="environment"><span class="dot" aria-hidden="true"></span>Development</span></div>
<div class="bar-end"><a class="icon-button" id="theme-toggle" href="${PAGE}.html${themeParams.size ? "?" + themeParams : ""}" aria-label="Switch to ${DARK ? "light" : "dark"} theme">${icon("moon", "icon t-moon")}${icon("sun", "icon t-sun")}</a><details class="disclosure account" id="account-menu"><summary aria-label="Account: ${me.name}"><span class="avatar" aria-hidden="true">${me.initials}</span><span class="account-name">${me.name}</span><span class="chevron">${icon("chevronDown")}</span></summary><div class="popover account-popover"><div class="account-card"><span class="avatar" aria-hidden="true">${me.initials}</span><p><strong>${me.email}</strong><span>${me.platformAdmin ? "Noovoleum platform admin" : "Organisation member"}</span></p></div><a class="menu-item" href="?note=Sign%20out" data-note="Sign out">${icon("logout")}Sign out</a></div></details></div></header>
<div class="workspace"><aside class="sidebar" aria-label="Auth navigation">${nav}</aside><main id="main" class="main"><div class="mobile-nav-row"><button type="button" id="open-nav" class="ghost-button">${icon("menu")}Menu</button><span>${onOrg ? org.name : "Platform"}</span></div>${content}</main></div>
<dialog id="mobile-nav" class="sheet" aria-labelledby="nav-title"><div class="dialog-heading"><h2 id="nav-title">Auth</h2><button type="button" class="icon-button" data-close="mobile-nav" aria-label="Close navigation">${icon("close")}</button></div>${nav}</dialog>
<dialog id="note" class="note-dialog" aria-labelledby="note-title"><div class="dialog-heading"><h2 id="note-title"></h2><button type="button" class="icon-button" data-close="note" aria-label="Close note">${icon("close")}</button></div><p id="note-body"></p><p class="note-boundary">Local design note. Not a live destination or an access decision.</p><button type="button" class="button" data-close="note">Close</button></dialog>`;
}
const render = () => shell({ apps: pageApps, app: pageApp, templates: pageTemplates, delegated: pageDelegated, feed: pageFeed }[PAGE]());
function openNote(title) {
  const suite = SUITE.some(([name]) => name === title);
  document.getElementById("note-title").textContent = title;
  document.getElementById("note-body").textContent = suite ? `${title} is another app in the suite. It is outside this mockup.` : title === "Sign out" ? "Signing out ends the session and returns to the existing sign-in page, which this work does not change." : `${title} is an existing console page. This work does not change it, so it is not drawn here.`;
  document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; });
  if (document.getElementById("mobile-nav").open) document.getElementById("mobile-nav").close();
  document.getElementById("note").showModal();
}
function init() {
  if (PAGE === "index") {
    document.querySelectorAll(".brand-mark").forEach(el => { el.innerHTML = BRAND; });
    if (DARK) document.querySelectorAll('main li a:not([href*="theme="])').forEach(a => { const h = a.getAttribute("href"); a.setAttribute("href", h + (h.includes("?") ? "&" : "?") + "theme=dark"); });
    document.getElementById("theme-link").href = DARK ? "index.html" : "index.html?theme=dark";
    document.getElementById("theme-link").textContent = DARK ? "Light theme" : "Dark theme";
    return;
  }
  document.body.innerHTML = render();
  document.addEventListener("click", event => {
    const note = event.target.closest("[data-note]");
    if (note) { event.preventDefault(); openNote(note.dataset.note); }
    const close = event.target.closest("[data-close]");
    if (close) document.getElementById(close.dataset.close).close();
    if (event.target.closest("#open-nav")) document.getElementById("mobile-nav").showModal();
    if (!event.target.closest("details.disclosure")) document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; });
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; }); });
  // A confirmation checkbox enables the one action it guards.
  document.addEventListener("change", event => {
    const target = document.getElementById(event.target.dataset?.enables || "");
    if (!target) return;
    const ok = [...document.querySelectorAll(`[data-enables="${target.id}"]`)].every(box => box.checked);
    target.setAttribute("aria-disabled", String(!ok)); ok ? target.removeAttribute("tabindex") : target.setAttribute("tabindex", "-1");
  });
  if (params.get("nav") === "open") document.getElementById("mobile-nav").showModal();
  if (params.get("menu") === "account") document.getElementById("account-menu").open = true;
  if (params.get("menu") === "org") document.querySelector(".sidebar .org-switch").open = true;
  if (params.has("note")) openNote(params.get("note"));
}
if (HAS_DOM) document.addEventListener("DOMContentLoaded", init);
