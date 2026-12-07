"use strict";
// Static mockup for noovoleum-auth approvals + audit (contract/APPROVALS.md R7.2). Synthetic data only, no network.
// Every screen state is a URL: <page>.html?state=<name>[&id=|as=|ev=|act=|decision=][&theme=dark].
const HAS_DOM = typeof document !== "undefined";
const params = new URLSearchParams(HAS_DOM ? location.search : "");
const DARK = params.get("theme") === "dark";
if (HAS_DOM && DARK) document.documentElement.dataset.theme = "dark"; // before first paint: this script loads in <head>

// ---- fixture -------------------------------------------------------------------------------------------------------
const TODAY = "19 Nov 2026", NOW = "10:42";
const ORGS = {
  noovoleum: { name: "Noovoleum", platform: true, path: "noovoleum" },
  nusantara: { name: "Nusantara", path: "noovoleum/nusantara", members: 46 },
  bangchak: { name: "Bangchak", path: "noovoleum/bangchak", members: 23 },
};
const APPS = {
  appadmin: { name: "ucollect AppAdmin", client: "b7c1e0a4-52d9" },
  warden: { name: "Warden", client: "3e9d2b71-88c4" },
  nexus: { name: "Nexus", client: "a05f6c3d-1b7e" },
};
const PEOPLE = {
  raisal: { name: "Raisal Wardana", email: "raisal.wardana@noovoleum.example", org: "noovoleum", role: "platform_owner", platform: true, manage: true, read: true },
  devi: { name: "Devi Anggraini", email: "devi.anggraini@noovoleum.example", org: "noovoleum", role: "platform_approver", platform: true, approver: true, passkey: true },
  fajar: { name: "Fajar Ramadhan", email: "fajar.ramadhan@noovoleum.example", org: "noovoleum", role: "platform_approver", platform: true, approver: true, passkey: false },
  citra: { name: "Citra Maharani", email: "citra.maharani@noovoleum.example", org: "noovoleum", role: "platform_auditor", platform: true, read: true, auditor: true },
  budi: { name: "Budi Santoso", email: "budi.santoso@nusantara.example", org: "nusantara", role: "owner", orgVoter: true, passkey: true },
  sari: { name: "Sari Wulandari", email: "sari.wulandari@nusantara.example", org: "nusantara", role: "admin", orgVoter: true, passkey: true },
  agus: { name: "Agus Setiawan", email: "agus.setiawan@nusantara.example", org: "nusantara", role: "member" },
  putri: { name: "Putri Handayani", email: "putri.handayani@nusantara.example", org: "nusantara", role: "member" },
  yoga: { name: "Yoga Saputra", email: "yoga.saputra@nusantara.example", org: "nusantara", role: "member" },
  wahyu: { name: "Wahyu Hidayat", email: "wahyu.hidayat@bangchak.example", org: "bangchak", role: "owner", orgVoter: true },
  dimas: { name: "Dimas Prasetyo", email: "dimas.prasetyo@bangchak.example", org: "bangchak", role: "admin", orgVoter: true },
  rina: { name: "Rina Kartika", email: "rina.kartika@bangchak.example", org: "bangchak", role: "member" },
};
const initials = n => n.split(" ").map(w => w[0]).join("").slice(0, 2);
// Gated actions (manifest declarations). risk change = 1 vote, destructive = 2 distinct humans, per bucket (§2, glossary).
const ACTIONS = {
  "appadmin:pricing:update": { risk: "change", scope: "platform", status: "active", floor: true, since: "12 Nov 2026", gen: 7, label: "Update a collection price" },
  "appadmin:station:update": { risk: "change", scope: "platform", status: "active", floor: true, since: "12 Nov 2026", gen: 3, label: "Change a station record" },
  "warden:payout:approve": { risk: "change", scope: "org", status: "active", since: "14 Nov 2026", gen: 2, label: "Release a collector payout batch" },
  "nexus:firmware:deploy": { risk: "destructive", scope: "both", status: "active", since: "15 Nov 2026", gen: 4, label: "Deploy firmware to a station fleet" },
  "warden:invoice:approve": { risk: "change", scope: "platform", status: "declared", gen: 1, label: "Approve an offtake invoice" },
  "nexus:box:command": { risk: "destructive", scope: "both", status: "loosening", since: "15 Nov 2026", gen: 2, label: "Send a remote command to a box", pending: { risk: "change", scope: "org" } },
};
const need = (risk, scope) => { const n = risk === "destructive" ? 2 : 1; return { org: scope !== "platform" ? n : 0, platform: scope !== "org" ? n : 0 }; };
const PREVIEWS = {
  price: (st, from, to, n) => [["Target", `Station ${st}, price record v14`], ["Change", `Collection price per litre: Rp ${from} to Rp ${to}`], ["Effective", "20 Nov 2026, 00:00 WIB"], ["Effect", `New collections only. ${n} collections at this station in the last 30 days.`]],
  fw: (n, fleet, v, from) => [["Target", `${n} stations in the ${fleet} fleet`], ["Change", `Uniboard firmware ${from} to ${v} (build f1c3a07)`], ["Rollout", `${Math.ceil(n / 8)} ${Math.ceil(n / 8) === 1 ? "wave" : "waves"} of up to 8 stations, 10 min apart`], ["Effect", "Each box reboots, about 90 s offline. Nexus can pause the rollout between waves."]],
  pay: (batch, n, amt) => [["Target", `Payout batch ${batch}`], ["Change", `Release ${n} collector payouts, total Rp ${amt}`], ["Bank accounts", `[redacted: ${n} account numbers]`], ["Effect", "Transfers are sent at the next bank window, 13:00 WIB."]],
};
// Keep "Rp 4.200" and station ids on one line: a no-break space and non-breaking hyphens.
const nb = t => typeof t === "string" ? t.replace(/Rp /g, "Rp\u00a0").replace(/\b(NS-[A-Z]{2})-(\d{5})/g, "$1\u2011$2").replace(/NS-([A-Z]{2})\b/g, "NS\u2011$1").replace(/PB-(\d{4})-(\d{2})-(\d{4})/g, "PB\u2011$1\u2011$2\u2011$3") : t;
// R7.2 (M2, §4.2, §5.1): submit carries title (1-120 chars plain text, app-derived from the frozen intent, labelled app-provided, purged with preview).
const R = o => ({ votes: [], restore: false, ...o, title: nb(o.title || ""), preview: o.preview && o.preview.map(([k, v]) => [k, nb(v)]) });
const REQUESTS = [
  R({ id: "apr_7q2k9m", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01042: Rp 4.200 to Rp 4.500", preview: PREVIEWS.price("NS-JK-01042 (Cilincing)", "4.200", "4.500", 312), at: "10:39", exp: 47, status: "pending", digest: "9c1f4e2b7a30d58e" }),
  R({ id: "apr_9d4r6t", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-BD-00311: Rp 4.300 to Rp 4.250", preview: PREVIEWS.price("NS-BD-00311 (Cimahi)", "4.300", "4.250", 188), at: "10:24", exp: 38, status: "pending", digest: "41ad0c9e6b2f7713" }),
  R({ id: "apr_3h8v1c", perm: "nexus:firmware:deploy", org: "nusantara", by: "yoga", title: "Uniboard firmware 0.3.1 to 24 stations in the NS-JK fleet", preview: PREVIEWS.fw(24, "NS-JK", "0.3.1", "0.3.0"), at: "09:20", exp: 190, status: "pending", digest: "e07b5d21c8f4a96b", votes: [["sari", "org", "approve", "09:41"]] }),
  R({ id: "apr_5m2x8n", perm: "nexus:firmware:deploy", org: "bangchak", by: "rina", title: "Uniboard firmware 0.3.1 to 9 stations in the NS-BK fleet", preview: PREVIEWS.fw(9, "NS-BK", "0.3.1", "0.3.0"), at: "08:55", exp: 296, status: "pending", digest: "5f3e98a0b41c2d67", votes: [["wahyu", "org", "approve", "09:10"], ["dimas", "org", "approve", "09:32"], ["devi", "platform", "approve", "10:12"]] }),
  R({ id: "apr_2k7p4w", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01077: Rp 4.200 to Rp 4.400", preview: PREVIEWS.price("NS-JK-01077 (Koja)", "4.200", "4.400", 254), at: "09:46", exp: 64, status: "approved", digest: "c2b8e1f09d7a4356", votes: [["devi", "platform", "approve", "10:02"]] }),
  R({ id: "apr_8w1n5b", perm: "warden:payout:approve", org: "nusantara", by: "putri", title: "Payout batch PB-2026-11-0415: 41 collectors, Rp 21.380.000", preview: PREVIEWS.pay("PB-2026-11-0415", 41, "21.380.000"), at: "10:20", exp: 22, status: "pending", digest: "8ab07e3f5c9d1240" }),
  R({ id: "apr_4t6c3j", perm: "warden:payout:approve", org: "bangchak", by: "rina", title: "Payout batch PB-2026-11-0412: 38 collectors, Rp 18.450.000", preview: PREVIEWS.pay("PB-2026-11-0412", 38, "18.450.000"), at: "09:05", exp: 183, status: "pending", digest: "1d6f2a8c0e4b9375" }),
  // decided (preview kept 30 days)
  R({ id: "apr_6f9a2d", perm: "nexus:firmware:deploy", org: "nusantara", by: "yoga", title: "Uniboard firmware 0.3.0 to 12 stations in the NS-BD fleet", preview: PREVIEWS.fw(12, "NS-BD", "0.3.0", "0.2.9"), at: "18 Nov, 07:58", status: "outcome_unknown", decided: "18 Nov, 08:30", consumed: "18 Nov, 08:31", digest: "b93c5e07a1d2f846", votes: [["budi", "org", "approve", "08:05"], ["sari", "org", "approve", "08:12"], ["devi", "platform", "approve", "08:22"], ["fajar", "platform", "approve", "08:30"]] }),
  R({ id: "apr_1c5e7h", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01015: Rp 4.150 to Rp 4.200", preview: PREVIEWS.price("NS-JK-01015 (Tanjung Priok)", "4.150", "4.200", 401), at: "09:31", status: "applied", decided: "09:52", consumed: "09:58", outcomeAt: "09:58", digest: "3e7a1b9c05d4f682", votes: [["devi", "platform", "approve", "09:52"]] }),
  R({ id: "apr_0n4g8s", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01033: Rp 4.200 to Rp 4.350", preview: PREVIEWS.price("NS-JK-01033 (Penjaringan)", "4.200", "4.350", 97), at: "18 Nov, 15:02", status: "not_applied", decided: "18 Nov, 15:20", consumed: "18 Nov, 15:21", outcomeAt: "18 Nov, 15:24", code: "consume_response_lost", digest: "7d2c0f5e9a8b1364", votes: [["devi", "platform", "approve", "15:20"]] }),
  R({ id: "apr_7v3b1x", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-BD-00290: Rp 4.300 to Rp 3.200", preview: PREVIEWS.price("NS-BD-00290 (Lembang)", "4.300", "3.200", 66), at: "18 Nov, 13:40", status: "denied", decided: "18 Nov, 13:55", digest: "a4f81c3d6e0b2579", votes: [["devi", "platform", "deny", "13:55", "26% cut, below the regional floor price"]] }),
  R({ id: "apr_2p8d6q", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01050: Rp 4.200 to Rp 4.300", preview: PREVIEWS.price("NS-JK-01050 (Pademangan)", "4.200", "4.300", 143), at: "17 Nov, 16:10", status: "expired", decided: "17 Nov, 17:10", digest: "0e9b7a2d4c6f1385" }),
  R({ id: "apr_9k1m3z", perm: "nexus:firmware:deploy", org: "nusantara", by: "yoga", title: "Uniboard firmware 0.3.1 to 6 stations in the NS-JK fleet", preview: PREVIEWS.fw(6, "NS-JK", "0.3.1", "0.3.0"), at: "17 Nov, 10:15", status: "invalidated", reason: "policy", decided: "17 Nov, 11:02", digest: "6c3a9e1f7b0d2548", votes: [["budi", "org", "approve", "10:30"]] }),
  R({ id: "apr_5r7t2e", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "Collection price at NS-JK-01042: Rp 4.200 to Rp 4.600", preview: PREVIEWS.price("NS-JK-01042 (Cilincing)", "4.200", "4.600", 312), at: "19 Nov, 10:31", status: "cancelled", decided: "10:38", digest: "2b5d8f0a3e7c9146" }),
  // history (preview purged after 30 days, §6)
  R({ id: "apr_3a0c7f", perm: "appadmin:pricing:update", org: "nusantara", by: "agus", title: "", at: "14 Oct, 11:20", status: "applied", decided: "14 Oct, 11:41", consumed: "14 Oct, 11:44", outcomeAt: "14 Oct, 11:44", digest: "f1e0d9c8b7a65432", purged: true, votes: [["devi", "platform", "approve", "11:41"]] }),
  R({ id: "apr_8e2b5h", perm: "nexus:firmware:deploy", org: "bangchak", by: "rina", title: "", at: "09 Oct, 14:05", status: "denied", decided: "09 Oct, 14:30", digest: "0a1b2c3d4e5f6071", purged: true, votes: [["wahyu", "org", "deny", "14:30"]] }),
];
const OPEN = ["pending", "approved"];
const DECIDED = ["consumed", "applied", "not_applied", "outcome_unknown", "denied", "expired", "cancelled", "invalidated"];
const reqOf = id => REQUESTS.find(r => r.id === id);
const policy = r => ACTIONS[r.perm];
const needOf = r => need(policy(r).risk, policy(r).scope);
const counted = (r, b) => r.votes.filter(v => v[1] === b && v[2] === "approve").length;
const app = r => APPS[r.perm.split(":")[0]];
// Who sees a row (§6): eligible voters, the requester, direct owners/admins of the target org, auth:approvals:read holders.
const canSee = (p, r) => p.read || p.auditor || r.by === pid(p) || (p.orgVoter && r.org === p.org) || (p.approver && needOf(r).platform > 0);
const bucketOf = (p, r) => p.approver && needOf(r).platform ? "platform" : p.orgVoter && r.org === p.org && needOf(r).org ? "org" : "";
const voted = (p, r) => r.votes.some(v => v[0] === pid(p));
const waitingFor = (p, r) => r.status === "pending" && bucketOf(p, r) && !voted(p, r) && r.by !== pid(p) && counted(r, bucketOf(p, r)) < needOf(r)[bucketOf(p, r)];
const pid = p => Object.keys(PEOPLE).find(k => PEOPLE[k] === p);

// Audit: semantic events (§8.4, CONSOLE §4.1). seq is the sequencer's commit-ordered delivery sequence (§8.1).
const EPOCH = "e14";
const EVENTS = [
  { seq: 1482391, at: "10:41:08", type: "approval.voted", cls: "approval", actor: "devi", org: "nusantara", subject: "approval:apr_2k7p4w", note: "Approve, platform bucket, step-up stp_71c0" },
  { seq: 1482388, at: "10:39:55", type: "approval.requested", cls: "approval", actor: "agus", org: "nusantara", subject: "approval:apr_7q2k9m", note: "appadmin:pricing:update, change, 1 platform vote" },
  { seq: 1482371, at: "10:31:20", type: "auth.login.failed", cls: "auth", actor: "", org: "bangchak", subject: "user:usr_4kq9", note: "Wrong password, 6th in 5 min for this account", pii: true },
  { seq: 1482372, at: "10:31:21", type: "security.alert", cls: "security", actor: "", org: "bangchak", subject: "detection:failed_signin_burst", note: "Failed sign-in burst: 6 in 5 min for one account. Email and Microsoft Teams notified" },
  { seq: 1482350, at: "10:22:47", type: "platform.staff_changed", cls: "platform", actor: "raisal", org: "noovoleum", subject: "member:fajar", note: "Granted platform_approver to Fajar Ramadhan, step-up stp_6a2e" },
  { seq: 1482351, at: "10:22:48", type: "security.alert", cls: "security", actor: "", org: "noovoleum", subject: "detection:platform_role_grant", note: "Platform role granted: platform_approver. Email and Microsoft Teams notified" },
  { seq: 1482319, at: "10:05:02", type: "org.ceiling.updated", cls: "platform", actor: "raisal", org: "bangchak", subject: "org:bangchak", note: "Ceiling widened: +2 actions (warden:route:read, warden:offtake:schedule)" },
  { seq: 1482320, at: "10:05:03", type: "security.alert", cls: "security", actor: "", org: "bangchak", subject: "detection:ceiling_widened", note: "Ceiling widened for Bangchak by 2 actions. Email and Microsoft Teams notified" },
  { seq: 1482297, at: "09:58:14", type: "approval.outcome", cls: "approval", actor: "", org: "nusantara", subject: "approval:apr_1c5e7h", note: "Applied, reported by ucollect AppAdmin client" },
  { seq: 1482296, at: "09:58:13", type: "approval.consumed", cls: "approval", actor: "", org: "nusantara", subject: "approval:apr_1c5e7h", note: "Single-use consume by ucollect AppAdmin client, live rechecks passed" },
  { seq: 1482240, at: "09:41:30", type: "approval.voted", cls: "approval", actor: "sari", org: "nusantara", subject: "approval:apr_3h8v1c", note: "Approve, org bucket, step-up stp_5d19" },
  { seq: 1482102, at: "08:47:31", type: "approval.outcome", cls: "approval", actor: "", org: "nusantara", subject: "approval:apr_6f9a2d", note: "Outcome unknown: no report 24 h after consume. Never retried automatically" },
].sort((a, b) => b.seq - a.seq);
const SINKS = [
  { id: "stdout", kind: "stdout", dest: "Cluster log pipeline", label: "Best effort", tone: "neutral", cursor: 1482391, lag: "0 s", note: "Acks on write. Not durable delivery." },
  { id: "maple", kind: "otlp", dest: "Maple collector (maple-otel.noovoleum.example)", label: "Hop accepted", tone: "neutral", cursor: 1482387, lag: "4 s", note: "A 200 means the collector hop accepted the batch, nothing more." },
  { id: "clickstack", kind: "otlp", dest: "ClickStack (clickstack-otel.noovoleum.example)", label: "Durable collector ingest", tone: "positive", cursor: 1482385, lag: "6 s", note: "Persistent queue before ACK, tested 14 Nov 2026. Still not delivery to the final SIEM." },
  { id: "siem", kind: "webhook", dest: "SOC webhook (soc.noovoleum.example)", label: "Signed webhook", tone: "neutral", cursor: 1482389, lag: "2 s", note: "CONTRACT §9 signature, 72 h retry window." },
];
const DETECTIONS = [
  ["Failed sign-in burst", "Per account and per client IP. Better Auth after-hook on handled failures", "1 alert today", "warning"],
  ["Platform role granted", "Member role diff in the guarded write path", "1 alert today", "warning"],
  ["Ceiling widened", "setCeiling before/after diff", "1 alert today", "warning"],
  ["Approval abuse", "Requests per requester, resubmission after deny", "Quiet", "positive"],
  ["Sink lag or stopped", "Out-of-band watchdog, lag over 10 min", "Quiet", "positive"],
  ["Refresh-token reuse", "No observer on the pinned oauth-provider", "Deferred", "off"],
];
const GIB = 1024;
const STORAGE = { budget: 2 * GIB, high: 4 * GIB, alloc: 100 * GIB, soft: 20 * GIB, hard: 10 * GIB, allowance: 1 * GIB };
const STATES = {
  approvals: ["owner", "auditor", "decided", "history", "all", "empty", "loading", "error", "not-enabled"],
  approval: ["pending-can-vote", "pending-both", "requester-readonly", "already-voted", "stepup-dialog", "stepup-failed", "no-passkey", "no-voter", "approved-waiting", "consumed", "applied", "not-applied", "outcome-unknown", "restore-uncertain", "invalidated-policy", "invalidated-voter", "invalidated-optin", "expired", "denied", "cancelled", "auditor", "not-found"],
  activation: ["declared", "wizard-preview", "wizard-blocked", "wizard-evidence", "wizard-confirm", "wizard-stepup", "activated", "deactivate", "pending-loosening", "optin", "optin-stepup", "app-enable", "refused-ledger", "refused-preconditions", "forbidden"],
  audit: ["sink-held", "archive-failing", "floor", "recovery", "possible-loss", "org-admin", "loading", "error"],
};

// ---- pure exports for check.cjs ---------------------------------------------------------------------------------------
if (typeof module !== "undefined") module.exports = { get render() { return render; }, get ICONS() { return ICONS; }, ORGS, APPS, PEOPLE, ACTIONS, REQUESTS, EVENTS, SINKS, STORAGE, STATES, need, needOf, counted, canSee, waitingFor };

// ---- rendering primitives (same as engine.js) ------------------------------------------------------------------------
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
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M14.5 8.5l2 2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6l2-8Z"/>',
  shield: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6L12 3Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.5"/><path d="M4.5 5.5v13c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5v-13M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
};
const icon = (name, cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const BRAND = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2c3.5 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.8 6-11Zm0 6.2c-1.8 2.3-3 4.2-3 5.8a3 3 0 0 0 6 0c0-1.6-1.2-3.5-3-5.8Z"/></svg>';
const SUITE = [["AppAdmin", "Compliance and business records"], ["Warden", "Operations and field work"], ["Nexus", "Devices, linking and telemetry"], ["Auth", "Identity and access"]];
const st = (tone, label) => `<span class="status ${tone}"><span class="dot" aria-hidden="true"></span>${label}</span>`;
const mono = s => `<span class="mono">${s}</span>`;
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const PAGE = HAS_DOM ? document.currentScript.dataset.page : "";
const state = (STATES[PAGE] || []).includes(params.get("state")) ? params.get("state") : "";
const STATE_PERSONA = { owner: "budi", auditor: "citra", "requester-readonly": "agus", "no-passkey": "fajar", forbidden: "devi", "org-admin": "budi", "no-voter": "raisal" };
const DEFAULT_PERSONA = { approvals: "devi", approval: "devi", activation: "raisal", audit: "raisal", index: "devi" };
const persona = PEOPLE[params.get("as")] ? params.get("as") : STATE_PERSONA[state] || DEFAULT_PERSONA[PAGE] || "devi";
const me = PEOPLE[persona];
const url = (file, o = {}) => {
  const p = new URLSearchParams(o);
  if (persona !== DEFAULT_PERSONA[file.replace(".html", "")] && !p.has("as") && !STATE_PERSONA[p.get("state")]) p.set("as", persona);
  if (DARK) p.set("theme", "dark");
  const s = p.toString();
  return file + (s ? "?" + s : "");
};
const PHONE = HAS_DOM && matchMedia("(max-width:760px)").matches;
const heading = (title, scope, actions = "", back = "") => `${back}<header class="page-heading"><div><h1>${title}</h1><p class="scope-line">${scope.map(s => `<span>${s}</span>`).join("")}</p></div>${actions ? `<div class="heading-actions">${actions}</div>` : ""}</header>`;
const notice = (tone, ic, title, body) => `<div class="notice ${tone}" role="${tone === "danger" ? "alert" : "status"}">${icon(ic)}<div><strong>${title}</strong>${body}</div></div>`;
const statePanel = (ic, title, body, action = "") => `<section class="panel state-panel">${icon(ic)}<h2>${title}</h2><p>${body}</p>${action}</section>`;
const loading = label => `<section class="panel" aria-busy="true"><p class="sr-only" role="status">Loading ${label}</p>${'<div class="sk-row"><span class="sk"></span><span class="sk"></span><span class="sk"></span><span class="sk"></span></div>'.repeat(6)}</section>`;
const failed = (what, file) => statePanel("alert", `Could not load ${what}`, "The server answered 503. Nothing was changed, and nothing here is shown as healthy while its source is unreachable. Try again in a moment.", `<a class="button" href="${url(file)}">${icon("refresh")}Try again</a>`);
const metric = (title, value, small, foot, tone = "") => `<div class="metric ${tone}"><p>${title}</p><strong>${value}<small> ${small}</small></strong><span>${foot}</span></div>`;
const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
const asOf = `As of ${NOW} WIB, ${TODAY}`;
const dur = m => m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
const pct = (n, d) => Math.round(n * 100 / d);
const gib = mb => mb >= GIB ? `${(mb / GIB).toFixed(2)} GiB` : `${Math.round(mb)} MiB`;
// Widths go through the CSSOM in init(): the CSP has no unsafe-inline, so style="" attributes are refused.
const meter = (value, max, tone, marks = []) => `<div class="meter ${tone}" role="img" aria-label="${pct(value, max)}%"><span data-w="${Math.min(100, pct(value, max))}"></span>${marks.map(([at, label]) => `<i data-x="${pct(at, max)}" title="${label}"></i>`).join("")}</div>`;
const who = id => PEOPLE[id] ? PEOPLE[id].name : "System";

// ---- request vocabulary ---------------------------------------------------------------------------------------------
const STATUS = {
  pending: ["info", "Pending"], approved: ["positive", "Approved"], consumed: ["neutral", "Consumed"], applied: ["positive", "Applied"],
  not_applied: ["neutral", "Not applied"], outcome_unknown: ["warning", "Outcome unknown"], denied: ["danger", "Denied"],
  expired: ["off", "Expired"], cancelled: ["off", "Cancelled"], invalidated: ["warning", "Invalidated"],
};
const status = r => st(...STATUS[r.status]);
const risk = r => policy(r).risk === "destructive" ? st("danger", "Destructive") : st("neutral", "Change");
const votesText = r => { const n = needOf(r); return ["org", "platform"].filter(b => n[b]).map(b => `<span class="votes"><b>${counted(r, b)}/${n[b]}</b> ${b}</span>`).join(""); };
const expires = r => OPEN.includes(r.status) ? (r.exp < 60 ? st("warning", `${r.exp} min`) : `<span>${dur(r.exp)}</span>`) : `<span class="muted">${(r.decided || "").replace(", ", "<br>")}</span>`;
const permParts = p => { const [a, res, act] = p.split(":"); return { app: APPS[a].name, res, act }; };

// ---- 1. Approvals inbox --------------------------------------------------------------------------------------------
function pageApprovals() {
  const orgScope = params.get("scope") === "org" || (!me.platform);
  const tab = ["all", "decided", "history"].includes(state) ? state : me.auditor ? "all" : "mine";
  const scopeLine = orgScope ? [ORGS[me.platform ? "nusantara" : me.org].name, "Organisation approvals"] : ["Platform", "All organisations"];
  const head = heading("Approvals", [...scopeLine, asOf]);
  if (state === "loading") return head + loading("approvals");
  if (state === "error") return head + failed("approvals", "approvals.html");
  if (state === "not-enabled") return heading("Approvals", ["Bangchak", "Organisation approvals"]) + statePanel("inbox", "Approvals are not turned on for Bangchak", "No app action in Bangchak needs approval yet, so there is nothing to decide here. A Noovoleum platform admin turns approvals on per app and per organisation; until then every permission works exactly as it does today.", `<a class="button" href="${url("approvals.html")}">Back to approvals</a>`);
  const visible = REQUESTS.filter(r => canSee(me, r) && (!orgScope || r.org === (me.platform ? "nusantara" : me.org)));
  const mine = visible.filter(r => waitingFor(me, r));
  const open = visible.filter(r => OPEN.includes(r.status));
  const decided = visible.filter(r => DECIDED.includes(r.status) && !r.purged);
  const history = visible.filter(r => DECIDED.includes(r.status));
  if (state === "empty") return head + summary([], []) + tabs("mine", { mine: 0, all: 0, decided: 0, history: 0 }) + statePanel("check", "Nothing is waiting for you", "When an app asks for a change that needs your vote, it appears here with what it does, who asked and when it expires. Nothing is decided automatically.", "");
  const rows = { mine, all: open, decided, history }[tab];
  const meta = me.auditor;
  const sel = reqOf(params.get("id")) && rows.includes(reqOf(params.get("id"))) ? reqOf(params.get("id")) : rows[0];
  const line = r => `<tr class="${r === sel ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${url("approvals.html", { ...(state && { state }), ...(orgScope && me.platform && { scope: "org" }), id: r.id })}${PHONE ? "#inspector" : ""}" ${r === sel ? 'aria-current="true"' : ""}><span class="row-name">${meta || r.purged ? `${permParts(r.perm).app}: ${mono(r.perm.split(":").slice(1).join(":"))}` : r.title}</span><span class="row-meta">${permParts(r.perm).app}</span><span class="row-facts">${status(r)}${risk(r)}${votesText(r)}${OPEN.includes(r.status) ? expires(r) : ""}<span>${ORGS[r.org].name}</span></span></a></td>`
    + `<td class="col-hide">${ORGS[r.org].name}</td><td class="col-hide">${who(r.by)}</td><td class="col-hide">${risk(r)}</td><td class="col-hide">${votesText(r)}</td><td class="col-hide">${expires(r)}</td><td class="col-hide">${status(r)}</td></tr>`;
  const table = `<div class="table-scroll"><table class="reg inbox"><thead><tr><th scope="col">Request</th><th scope="col" class="col-hide">Org</th><th scope="col" class="col-hide">Requester</th><th scope="col" class="col-hide">Risk</th><th scope="col" class="col-hide">Votes</th><th scope="col" class="col-hide">${tab === "mine" || tab === "all" ? "Expires in" : "Decided"}</th><th scope="col" class="col-hide">Status</th></tr></thead><tbody>${rows.map(line).join("")}</tbody></table></div>`;
  const foot = `<p class="table-footnote">${plural(rows.length, "request")}. ${me.auditor ? "You hold auth:approvals:read: metadata only, never the preview or vote reasons." : me.approver ? "You see requests where you are an eligible platform voter. Org-bucket requests are visible to that organisation's owners and admins." : `You see every request for ${ORGS[me.org].name} as a direct ${me.role}.`} ${tab === "history" ? "Previews and reasons are purged 30 days after the request; history keeps metadata, by the organisation path stored when it was written." : ""}</p>`;
  const body = rows.length ? `<div class="register-layout wide"><div class="table-region">${table}${foot}</div><aside class="inspector" id="inspector" aria-label="Selected request">${sel ? inspector(sel, meta) : ""}</aside></div>`
    : statePanel("check", tab === "mine" ? "Nothing is waiting for you" : "No requests here", tab === "mine" ? "Requests you can still vote on appear here." : "Nothing matches this tab.");
  return head + (me.auditor ? notice("", "lock", "Metadata only", "As a platform auditor you see who asked, what kind of change, votes and status. Previews and reasons are shown only to eligible voters, the requester and the organisation's owners and admins.") : "")
    + summary(visible, mine) + tabs(tab, { mine: mine.length, all: open.length, decided: decided.length, history: history.length }, orgScope && me.platform) + body;
}
function summary(visible, mine) {
  const open = visible.filter(r => OPEN.includes(r.status));
  const soon = open.filter(r => r.exp < 60);
  const destr = open.filter(r => policy(r).risk === "destructive");
  const unknown = visible.filter(r => r.status === "outcome_unknown");
  return `<section class="summary four" aria-label="Summary">${metric("Waiting for you", mine.length, `of ${open.length} open`, open.length ? `<b>${pct(mine.length, open.length)}%</b> of open requests need your vote` : "No open requests")}`
    + metric("Expiring in under 1 h", soon.length, "", soon.length ? `<b>${soon.map(r => r.exp + " min").join(", ")}</b>. Expired requests are never decided` : "None", soon.length ? "warn" : "")
    + metric("Destructive open", destr.length, "", "<b>2 distinct people</b> per bucket each", destr.length ? "danger" : "")
    + metric("Outcome unknown", unknown.length, "", unknown.length ? "<b>Reconcile in the app.</b> Never retried automatically" : "Every consumed request reported", unknown.length ? "warn" : "") + `</section>`;
}
function tabs(tab, n, org) {
  const seg = (key, label) => `<a href="${url("approvals.html", { ...(key !== "mine" && { state: key }), ...(org && { scope: "org" }) })}" ${tab === key ? 'aria-current="true"' : ""}>${label} <span>${n[key]}</span></a>`;
  return `<div class="register-controls"><div class="segmented" role="group" aria-label="Approvals">${me.auditor ? "" : seg("mine", "Waiting for me")}${seg("all", "All open")}${seg("decided", "Decided")}${seg("history", "History")}</div><span class="shown-count">Newest first</span></div>`;
}
function inspector(r, meta) {
  const p = policy(r), n = needOf(r);
  return `<h2>${meta || r.purged ? `${permParts(r.perm).app} request` : r.title}</h2><p class="inspector-id">${mono(r.id)} · ${mono(r.perm)}</p>`
    + `<dl class="inspector-status"><div><dt>Status</dt><dd>${status(r)}</dd></div><div><dt>Risk</dt><dd>${risk(r)}</dd></div></dl>`
    + (meta ? `<p class="inspector-guidance">Preview hidden: auth:approvals:read is metadata only (§6).</p>` : r.purged ? `<p class="inspector-guidance">Preview purged after 30 days. The digest and votes remain.</p>` : previewBlock(r, true))
    + `<dl class="facts">${fact("Organisation", `${ORGS[r.org].name}<span>${mono(ORGS[r.org].path)}</span>`)}${fact("Requester", who(r.by))}${fact("Votes", ["org", "platform"].filter(b => n[b]).map(b => `${counted(r, b)} of ${n[b]} ${b}`).join("<br>"))}${fact(OPEN.includes(r.status) ? "Expires in" : "Decided", OPEN.includes(r.status) ? dur(r.exp) : r.decided)}${fact("Approver scope", p.scope)}</dl>`
    + `<div class="actions"><a class="button ${waitingFor(me, r) ? "primary" : ""}" href="${url("approval.html", { id: r.id, ...(meta && { state: "auditor" }) })}">${waitingFor(me, r) ? "Review and vote" : "Open request"}</a></div>`;
}
function previewBlock(r, compact) {
  const lines = compact ? r.preview.slice(0, 2) : r.preview;
  return `<figure class="preview"><figcaption>${icon("info")}<span><b>Described by ${app(r).name}</b> · app-provided text, not checked by Auth</span></figcaption><blockquote><dl>${lines.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl></blockquote></figure>`;
}

// ---- 2. Approval detail ---------------------------------------------------------------------------------------------
const DETAIL_REQ = { "pending-can-vote": "apr_7q2k9m", "pending-both": "apr_3h8v1c", "already-voted": "apr_5m2x8n", "approved-waiting": "apr_2k7p4w", consumed: "apr_2k7p4w", applied: "apr_1c5e7h", "restore-uncertain": "apr_1c5e7h", "not-applied": "apr_0n4g8s", "outcome-unknown": "apr_6f9a2d", "invalidated-policy": "apr_9k1m3z", "invalidated-voter": "apr_3h8v1c", "invalidated-optin": "apr_9d4r6t", expired: "apr_2p8d6q", denied: "apr_7v3b1x", cancelled: "apr_5r7t2e", "no-voter": "apr_4t6c3j" };
function detailRequest() {
  const base = reqOf(params.get("id")) || reqOf(DETAIL_REQ[state] || "apr_7q2k9m");
  const r = { ...base, votes: [...base.votes] };
  if (state === "consumed") Object.assign(r, { status: "consumed", consumed: "10:44", decided: "10:02" });
  if (state === "restore-uncertain") r.restore = true;
  if (state === "invalidated-voter") Object.assign(r, { status: "invalidated", reason: "voter", decided: "10:40" });
  if (state === "invalidated-optin") Object.assign(r, { status: "invalidated", reason: "optin", decided: "10:36" });
  if (state === "no-voter") r.novoter = true;
  return r;
}
function stepper(r) {
  const outcome = { applied: ["Applied", "done"], not_applied: ["Not applied", "done"], outcome_unknown: ["Outcome unknown", "warn"] }[r.status];
  const stop = { denied: [1, "Denied"], expired: [r.votes.length ? 2 : 1, "Expired"], cancelled: [1, "Cancelled"], invalidated: [1, "Invalidated"] }[r.status];
  const at = { pending: 0, approved: 1, consumed: 2, applied: 3, not_applied: 3, outcome_unknown: 3 }[r.status] ?? -1;
  const steps = [["Pending", `Asked ${r.at} WIB`], ["Approved", r.decided && at >= 1 ? r.decided + " WIB" : "Quorum met"], ["Consumed", r.consumed ? r.consumed + " WIB" : "App applies, single use"], [outcome ? outcome[0] : "Outcome", (r.outcomeAt && r.outcomeAt + " WIB") || (r.status === "outcome_unknown" ? "No report in 24 h" : "App reports result")]];
  return `<ol class="stepper" aria-label="Lifecycle">${steps.map(([label, sub], i) => {
    let cls = i < at ? "done" : i === at ? (i === 3 ? outcome[1] : "current") : "";
    if (stop && i === stop[0]) { cls = r.status === "denied" ? "stop" : "warn"; label = stop[1]; sub = r.decided + " WIB"; }
    if (stop && i > stop[0]) cls = "skipped"; // not "skip": suite.css owns .skip (the skip link)
    if (stop && i < stop[0]) cls = "done";
    return `<li class="${cls}"><span class="node" aria-hidden="true">${cls === "done" ? icon("check") : ""}</span><b>${label}</b><small>${sub}</small><span class="sr-only">${cls || "not reached"}</span></li>`;
  }).join("")}</ol>`;
}
function timeline(r) {
  const items = [[r.at, `<b>${who(r.by)}</b> asked through ${app(r).name}`, `Machine token + ${who(r.by).split(" ")[0]}'s live session sid_${r.digest.slice(0, 4)}. Requester still holds the permission, in approval-eligibility mode.`, st("neutral", "Submitted")]];
  r.votes.forEach(([v, b, d, at, reason]) => items.push([r.at.includes(", ") ? `${r.at.split(", ")[0]}, ${at}` : at, `<b>${who(v)}</b> ${d === "approve" ? "approved" : "denied"} <span class="bucket">${b} bucket</span>`, `${b === "platform" ? "Counted as directly assigned platform_approver" : `Counted as direct ${PEOPLE[v].role} of ${ORGS[PEOPLE[v].org].name}`}. Passkey proof stp_${(r.digest.charCodeAt(0) * 31 + v.charCodeAt(0) * 7 + v.charCodeAt(1) * 13).toString(16)}, bound to ${d} on this digest.${reason ? ` Reason: “${reason}”` : ""}`, d === "approve" ? st("positive", "Approve") : st("danger", "Deny")]));
  if (r.consumed) items.push([r.consumed, `<b>${app(r).name}</b> consumed the approval`, "Single-use consume with live rechecks: requester session, every counted voter, generations, opt-in, client binding.", st("neutral", "Consumed")]);
  if (r.status === "applied" || r.status === "not_applied") items.push([r.outcomeAt, `<b>${app(r).name}</b> reported ${r.status === "applied" ? "applied" : "not applied"}`, r.code ? `Code ${mono(r.code)}: the consume response was lost, the app rolled back and committed nothing.` : "The app's own evidence of the effect.", status(r)]);
  if (r.status === "outcome_unknown") items.push(["19 Nov, 08:31", "<b>Auth</b> marked the outcome unknown", "No report from Nexus within 24 h of consume.", st("warning", "Unknown")]);
  if (r.status === "invalidated") items.push([r.decided, "<b>Auth</b> invalidated the request", { policy: "Policy generation for nexus:firmware:deploy moved from 3 to 4. The worker marked it in its next batch.", voter: "A counted voter lost eligibility. Checked on every quorum vote and at consume.", optin: "Approvals for this app were turned off for the organisation." }[r.reason], st("warning", "Invalidated")]);
  if (r.restore) items.push(["10:15", "<b>ucollect AppAdmin</b> annotated restore uncertainty", "After an app restore this approval was missing from the restored applied-approvals table. The applied result is not changed.", st("warning", "Restore uncertain")]);
  return `<ol class="timeline">${items.map(([t, what, small, s]) => `<li><time>${t.replace(", ", "<br>")}</time><span>${what}</span>${s}<small>${small}</small></li>`).join("")}</ol>`;
}
function votePanel(r) {
  const b = bucketOf(me, r), n = needOf(r);
  const tally = `<dl class="facts tally">${["org", "platform"].filter(x => n[x]).map(x => fact(`${x === "org" ? ORGS[r.org].name : "Noovoleum"} · ${x} bucket`, `<b>${counted(r, x)} of ${n[x]}</b> (${pct(counted(r, x), n[x])}%)<span>${x === "org" ? "direct owners and admins" : "assigned approvers"}</span>`)).join("")}</dl>`;
  if (r.by === persona) return `<section class="panel"><div class="panel-head"><h2>Your request</h2>${status(r)}</div><div class="panel-body stack"><p>You asked for this change, so you cannot vote on it. Nobody can approve their own request, and there is no emergency approval.</p>${tally}<p>To cancel it, use ${app(r).name}. Cancelling needs your current session there.</p></div></section>`;
  if (me.auditor) return `<section class="panel"><div class="panel-head"><h2>Votes</h2></div><div class="panel-body">${tally}</div></section>`;
  if (r.status !== "pending") return `<section class="panel"><div class="panel-head"><h2>Votes</h2>${st("neutral", "Closed")}</div><div class="panel-body">${tally}<p class="inspector-guidance">Voting is closed.</p></div></section>`;
  if (voted(me, r)) return `<section class="panel"><div class="panel-head"><h2>You voted</h2>${st("positive", "Approve")}</div><div class="panel-body stack">${tally}<p>Your vote is recorded and cannot be changed. ${counted(r, "platform") < n.platform ? `One more platform approver is needed; one person never fills two slots.` : ""}</p></div></section>`;
  if (r.novoter) return `<section class="panel"><div class="panel-head"><h2>Votes</h2></div><div class="panel-body stack">${tally}${notice("warning", "alert", "No eligible voter in the Bangchak bucket", "Wahyu Hidayat is on leave with no passkey session and Dimas Prasetyo was removed as admin at 09:40. The request stays pending until it expires in 3 h 3 min. There is no fallback to self-approval or emergency approval.")}</div></section>`;
  if (!b) return `<section class="panel"><div class="panel-head"><h2>Votes</h2></div><div class="panel-body">${tally}</div></section>`;
  const vote = d => url("approval.html", { id: r.id, state: "stepup-dialog", ...(d === "deny" && { decision: "deny" }) });
  const enrol = state === "no-passkey";
  return `<section class="panel vote-panel" id="vote"><div class="panel-head"><h2>Your vote</h2><span class="bucket">${b} bucket</span>${r.exp < 60 ? st("warning", `Expires in ${r.exp} min`) : st("neutral", `Expires in ${dur(r.exp)}`)}</div><div class="panel-body stack">${tally}`
    + (state === "stepup-failed" ? notice("danger", "alert", "Vote not recorded", "The passkey check failed: user verification was not performed. Nothing was counted. Try again with a passkey that asks for your PIN or biometric.") : "")
    + (enrol ? notice("warning", "key", "You need a passkey to vote", "Your account has no passkey yet. Ask a platform admin for a single-use enrolment code; it is sent to your verified email and works for 15 minutes, only for this account. Signing in with Authentik does not enrol a passkey.") : "")
    + (enrol ? `<div class="actions"><a class="button" href="?note=Enrolment%20code" data-note="Enrolment code">${icon("key")}Request an enrolment code</a></div>` : `<div class="field"><label for="reason">Reason (optional)</label><textarea id="reason" rows="2" maxlength="512" aria-describedby="reason-hint"></textarea><small id="reason-hint">Up to 512 characters. Visible to voters, the requester and org admins, purged after 30 days.</small></div>`
    + `<div class="vote-actions"><a class="button primary" href="${vote("approve")}">${icon("check")}Approve</a><a class="button danger-text" href="${vote("deny")}">Deny</a></div>`)
    + `<p class="fine">Each vote needs a passkey proof bound to this request, digest ${mono(r.digest.slice(0, 12))}, your decision and this session. One deny ends the request.</p></div></section>`;
}
function pageApproval() {
  const back = `<a class="back" href="${url("approvals.html")}">${icon("chevronLeft")}Approvals</a>`;
  if (state === "not-found" || (params.get("id") && !reqOf(params.get("id")))) return heading("Request", [asOf], "", back) + statePanel("inbox", "No request here", "It does not exist, or it is not one you can see. Both look the same on purpose: requests outside your organisation or voting scope are never confirmed.", `<a class="button" href="${url("approvals.html")}">Back to approvals</a>`);
  const r = detailRequest(), p = policy(r), n = needOf(r), meta = me.auditor;
  if (!canSee(me, r)) return heading("Request", [asOf], "", back) + statePanel("inbox", "No request here", "It does not exist, or it is not one you can see. Both look the same on purpose.", `<a class="button" href="${url("approvals.html")}">Back to approvals</a>`);
  let top = "";
  if (r.status === "approved") top = notice("", "clock", `Approved. Waiting for ${app(r).name} to apply it`, `Nothing has changed yet. ${app(r).name} applies the change with one live, single-use consume, which rechecks the requester's session, every vote and the policy. If it does not consume within ${dur(r.exp)} the approval expires.`);
  if (r.status === "consumed") top = notice("", "clock", `${app(r).name} consumed the approval at ${r.consumed} WIB`, "It can no longer be used again. The app reports applied, not applied or unknown; with no report in 24 h the outcome becomes unknown.");
  if (r.status === "applied") top = notice("positive", "check", `Applied by ${app(r).name} at ${r.outcomeAt} WIB`, "The app reported that the change committed. This is the app's evidence; Auth cannot see inside the app.");
  if (r.restore) top += notice("warning", "alert", "Restore uncertain", `${app(r).name} was restored from a backup taken at 09:55 WIB, and this approval is missing from its restored records. The change may have been lost or may still be in effect. The action stays off in ${app(r).name} until an operator reconciles it. The result above is not changed.`);
  if (r.status === "not_applied") top = notice("", "info", "Not applied", `${app(r).name} consumed the approval but committed nothing (${mono(r.code)}). The approval is spent. If the change is still wanted, the requester asks again and it collects fresh votes.`);
  if (r.status === "outcome_unknown") top = notice("warning", "alert", "Outcome unknown: the change may have run", `Nexus consumed this approval at ${r.consumed} WIB and never reported a result. Some or all of the 12 stations may be on firmware 0.3.0. <b>It is never retried automatically</b>, and a fresh request is not a retry. Reconcile in Nexus: check each station's firmware, then the app reports applied or not applied.`);
  if (r.status === "invalidated") top = notice("warning", "alert", "Invalidated. Votes kept, request dead", { policy: "The Nexus manifest raised the rollout risk policy at 11:02 WIB (generation 3 to 4). An approval granted under the older rule is never carried over.", voter: "Sari Wulandari, a counted voter, lost her admin role in Nusantara at 10:40 WIB. A request with a counted voter who is no longer eligible cannot be consumed. Her vote stays on record.", optin: "Approvals for ucollect AppAdmin were turned off for Nusantara at 10:36 WIB. That killed every outstanding AppAdmin request in Nusantara, and turning it back on never revives them." }[r.reason] + " The requester can ask again; a fresh request collects fresh votes.");
  if (r.status === "expired") top = notice("", "clock", "Expired", `Not enough eligible votes arrived within 60 min. Nothing was applied.`);
  if (r.status === "denied") top = notice("danger", "alert", "Denied", "One deny ends the request. Nothing was applied.");
  if (r.status === "cancelled") top = notice("", "info", "Cancelled by the requester", `Agus Setiawan cancelled it in ${app(r).name} at ${r.decided} WIB, then asked for a different price in ${mono("apr_7q2k9m")}.`);
  const preview = meta || r.purged ? `<section class="panel o-prev"><div class="panel-head"><h2>What it changes</h2></div><div class="panel-body"><p>${meta ? "Preview hidden. Auditors see metadata only." : "Preview purged 30 days after the request. The digest, votes and outcome remain."}</p></div></section>`
    : `<section class="panel o-prev"><div class="panel-head"><h2>What it changes</h2><p>Frozen when it was asked. Votes and consume bind to this digest.</p></div><div class="panel-body">${previewBlock(r)}</div></section>`;
  const digest = `<span class="digest">${mono("sha256:" + r.digest.slice(0, 12))}<button type="button" class="icon-button copy" data-copy="sha256:${r.digest}" aria-label="Copy full digest">${icon("copy")}</button></span>`;
  const facts = `<section class="panel"><div class="panel-head"><h2>Request</h2></div><div class="panel-body"><dl class="facts">${fact("Digest", digest)}${fact("Requester", `${who(r.by)}<span>${PEOPLE[r.by].email}</span>`)}${fact("Organisation", `${ORGS[r.org].name}<span>${mono(ORGS[r.org].path)}</span>`)}${fact("App", `${app(r).name}<span>client ${mono(app(r).client)}</span>`)}${fact("Permission", mono(r.perm))}${fact("Asked", `${r.at} WIB`)}${fact(OPEN.includes(r.status) ? "Expires in" : "Closed", OPEN.includes(r.status) ? dur(r.exp) : `${r.decided} WIB`)}</dl></div></section>`;
  const pol = `<section class="panel"><div class="panel-head"><h2>Policy</h2><p>As recorded on the request</p></div><div class="panel-body"><dl class="facts">${fact("Risk", risk(r))}${fact("Required votes", ["org", "platform"].filter(b => n[b]).map(b => `${n[b]} ${b}`).join(" + ") + `<span>${p.risk === "destructive" ? "2 distinct people per bucket" : "1 person"}</span>`)}${fact("Approver scope", `${p.scope}${p.scope === "both" ? "<span>one person never fills two slots</span>" : ""}`)}${fact("Generation", `org ${p.gen - (r.reason === "policy" ? 1 : 0)} · app ${p.gen + 3} · opt-in 2<span>epoch ${EPOCH}${r.reason === "policy" ? ", now stale" : ""}</span>`)}</dl></div></section>`;
  const head = heading(meta || r.purged ? `${app(r).name} request` : r.title, [mono(r.id), app(r).name, ORGS[r.org].name, status(r) + (r.restore ? " " + st("warning", "Restore uncertain") : "")], "", back);
  return head + `<div class="detail approval-detail"><div class="stack">${top}<section class="panel o-life"><div class="panel-head"><h2>Lifecycle</h2><p>pending, approved, consumed, then the app's outcome</p></div>${stepper(r)}</section>${preview}<section class="panel o-time"><div class="panel-head"><h2>Timeline</h2><p>Every vote with the bucket it counted in</p></div>${timeline(r)}</section></div><aside class="stack">${votePanel(r)}${pol}${facts}</aside></div>` + stepupDialog(r);
}
function stepupDialog(r) {
  if (state !== "stepup-dialog") return "";
  const deny = params.get("decision") === "deny";
  return `<dialog id="stepup" class="stepup-dialog" aria-labelledby="stepup-title" data-open="1"><div class="dialog-heading"><h2 id="stepup-title">${deny ? "Deny" : "Approve"} with your passkey</h2><a class="icon-button" href="${url("approval.html", { id: r.id })}" aria-label="Cancel">${icon("close")}</a></div>`
    + `<div class="stepup-body"><span class="stepup-icon">${icon("key")}</span><p>Your browser will ask for your passkey and your PIN or biometric. The proof works once, for 2 minutes, for exactly this:</p></div>`
    + `<dl class="facts">${fact("Decision", deny ? st("danger", "Deny") : st("positive", "Approve"))}${fact("Request", `${mono(r.id)}<span>${r.title || r.perm}</span>`)}${fact("Digest", mono("sha256:" + r.digest.slice(0, 12)))}${fact("Revision", "1")}${fact("Session", `${mono("sid_8f20")}<span>this browser, not impersonated</span>`)}</dl>`
    + `<p class="fine">${deny ? "A deny" : "An approve"} proof cannot be replayed as ${deny ? "an approve" : "a deny"}, on another request or in another session.</p>`
    + `<div class="actions"><a class="button ${deny ? "danger-fill" : "primary"}" href="${url("approval.html", { id: r.id, state: deny ? "denied" : "already-voted" })}">${icon("key")}Use passkey to ${deny ? "deny" : "approve"}</a><a class="button" href="${url("approval.html", { id: r.id })}">Cancel</a></div></dialog>`;
}

// ---- 4. Activation (platform admin) ---------------------------------------------------------------------------------
const OPTIN = { appadmin: { nusantara: [true, 2], bangchak: [false, 1] }, warden: { nusantara: [true, 1], bangchak: [true, 1] }, nexus: { nusantara: [true, 3], bangchak: [true, 1] } };
const HOLDERS = { nusantara: { holders: 6, roles: "finance_lead (4), admin (2)", noOrdinary: 0 }, bangchak: { holders: 3, roles: "finance (3)", noOrdinary: 0 } };
function pageActivation() {
  // A config step-up dialog sits over the panel it confirms.
  const view = state === "wizard-stepup" ? ({ deactivate: "deactivate", relax_policy: "pending-loosening", enable_app: "app-enable" }[params.get("purpose")] || state) : state;
  const head = (extra = []) => heading("Approval policies", ["Platform", "Gated app actions", ...extra, asOf]);
  if (!me.manage) return head() + statePanel("lock", "You cannot change approval policies", "Activating gated actions, org opt-in and app enablement need auth:approvals:manage, held by platform_owner and platform_security. Voting on requests is a separate role.", `<a class="button" href="${url("approvals.html")}">Back to approvals</a>`);
  const wiz = view.startsWith("wizard") || view.startsWith("refused");
  const key = view === "deactivate" ? "warden:payout:approve" : ["declared"].includes(view) || wiz ? "warden:invoice:approve" : view === "pending-loosening" ? "nexus:box:command" : view === "app-enable" ? "warden:invoice:approve" : params.get("act") && ACTIONS[params.get("act")] ? params.get("act") : "appadmin:pricing:update";
  const a = { ...ACTIONS[key], ...(view === "activated" && { status: "active", since: TODAY }) }, appId = key.split(":")[0];
  const statusOf = x => x.status === "active" ? (x.floor ? st("positive", "Active, floor") : st("positive", "Active")) : x.status === "declared" ? st("off", "Declared, inert") : st("warning", "Loosening pending");
  const rows = Object.entries(ACTIONS).map(([k, x]) => [k, k === key ? a : x]).map(([k, x]) => `<tr class="${k === key ? "selected" : ""}"><td class="id-cell"><a class="row-link" href="${url("activation.html", { act: k })}" ${k === key ? 'aria-current="true"' : ""}><span class="row-name">${x.label}</span><span class="row-meta">${mono(k)}</span><span class="row-facts">${statusOf(x)}<span>${x.risk}</span><span>${x.scope}</span></span></a></td><td class="col-hide">${APPS[k.split(":")[0]].name}</td><td class="col-hide">${x.risk === "destructive" ? st("danger", "Destructive") : st("neutral", "Change")}</td><td class="col-hide">${x.scope}</td><td class="col-hide">${statusOf(x)}</td><td class="col-hide numeric">${x.gen}</td></tr>`).join("");
  const counts = Object.values(ACTIONS).reduce((m, x) => (m[x.status] = (m[x.status] || 0) + 1, m), {});
  const sum = `<section class="summary four" aria-label="Summary">${metric("Active gated actions", counts.active, `of ${Object.keys(ACTIONS).length} declared`, "<b>2 by the legacy floor</b>, 2 activated")}${metric("Declared, inert", counts.declared, "", "No effect until activated")}${metric("Loosening pending", counts.loosening, "", "<b>Old rule in force</b> until a bound step-up", "warn")}${metric("Orgs opted in", "5", "of 6 app-org pairs", "<b>83%</b>. Bangchak is off for AppAdmin")}</section>`;
  const list = `<div class="table-scroll"><table class="reg compact"><thead><tr><th scope="col">Action</th><th scope="col" class="col-hide">App</th><th scope="col" class="col-hide">Risk</th><th scope="col" class="col-hide">Approver</th><th scope="col" class="col-hide">State</th><th scope="col" class="col-hide numeric">Gen.</th></tr></thead><tbody>${rows}</tbody></table></div><p class="table-footnote">Station and pricing writes in AppAdmin are gated by the permanent legacy floor. A declaration in an app manifest does nothing until it is activated here.</p>`;
  let side;
  if (wiz) side = wizard(key, a);
  else if (view === "pending-loosening") side = `<h2>${a.label}</h2><p class="inspector-id">${mono(key)}</p><dl class="inspector-status"><div><dt>In force</dt><dd>${st("danger", "Destructive, both")}</dd></div><div><dt>Requested</dt><dd>${st("warning", "Change, org")}</dd></div></dl>`
    + notice("warning", "alert", "Nexus asked to loosen this rule", "Its manifest at 10:18 WIB lowers risk to change (1 vote) and the approver scope from both to org. An app's machine credential can tighten, never loosen. The old rule stays in force until a platform admin confirms this exact change with a passkey.")
    + `<dl class="facts">${fact("Quorum", "2 org + 2 platform<span>would become 1 org</span>")}${fact("Generation", "2<span>bumps to 3; every open request dies</span>")}${fact("Open requests", "0")}</dl><div class="actions"><a class="button primary" href="${url("activation.html", { state: "wizard-stepup", purpose: "relax_policy" })}">${icon("key")}Confirm loosening</a><a class="button" href="${url("activation.html", { act: key })}">Leave pending</a></div>`;
  else if (view === "optin" || view === "optin-stepup") side = optinPanel("appadmin");
  else if (view === "app-enable") side = enablePanel();
  else if (view === "deactivate") side = `<h2>Deactivate ${a.label}</h2><p class="inspector-id">${mono(key)}</p><dl class="inspector-status"><div><dt>Now</dt><dd>${st("positive", "Active")}</dd></div><div><dt>After</dt><dd>${st("warning", "Direct permission")}</dd></div></dl>`
    + notice("danger", "alert", "The permission goes back to the ordinary catalog", "Roles that still list warden:payout:approve grant it directly again within 30 s, with no vote. Policy generation 2 bumps to 3, so the 2 open payout requests die at once.")
    + `<dl class="facts">${fact("Supersedes", `${mono("act_4b91")}<span>activated 14 Nov 2026, must still be current</span>`)}${fact("Gate ledger", "prepare, then commit<span>stays gated until commit is written</span>")}${fact("Open requests", "2<span>invalidated, never revived</span>")}${fact("Floor actions", "Cannot be deactivated")}</dl>`
    + `<p class="inspector-guidance">Rolling Auth back to an older version never deactivates anything. This is the only way.</p><div class="actions"><a class="button danger-text" href="${url("activation.html", { state: "wizard-stepup", purpose: "deactivate" })}">${icon("key")}Deactivate with passkey</a><a class="button" href="${url("activation.html", { act: key })}">Cancel</a></div>`;
  else side = activeSide(key, a);
  return head() + (view === "activated" ? notice("positive", "check", "Activated: warden:invoice:approve now needs approval", "Moved out of the ordinary catalog at revision 4412. Gate ledger records prepare chg_2f81 and commit chg_2f81 are written. Tokens already issued keep the permission for up to 5 minutes; the evidenced Warden revision already refuses the direct path.") : "")
    + sum + `<div class="register-layout wide"><div class="table-region">${list}</div><aside class="inspector" id="inspector" aria-label="Selected action">${side}</aside></div>` + (state === "optin-stepup" || state === "wizard-stepup" ? configStepup(state === "optin-stepup") : "");
}
function activeSide(key, a) {
  const appId = key.split(":")[0];
  if (a.status === "declared") return `<h2>${a.label}</h2><p class="inspector-id">${mono(key)}</p><dl class="inspector-status"><div><dt>State</dt><dd>${st("off", "Declared, inert")}</dd></div><div><dt>Would need</dt><dd>${st("neutral", "1 platform vote")}</dd></div></dl><p class="inspector-guidance">Warden declared this action in manifest v9 on 18 Nov 2026. Nothing changes until you activate it: 9 members in 2 organisations still hold it directly today.</p><div class="actions"><a class="button primary" href="${url("activation.html", { state: "wizard-preview" })}">Start activation</a></div>`;
  const orgs = Object.entries(OPTIN[appId]).map(([o, [on]]) => `<li><span>${ORGS[o].name}</span>${on ? st("positive", "On") : st("off", "Off")}</li>`).join("");
  return `<h2>${a.label}</h2><p class="inspector-id">${mono(key)}</p><dl class="inspector-status"><div><dt>State</dt><dd>${st("positive", a.floor ? "Active, floor" : "Active")}</dd></div><div><dt>Requires</dt><dd>${st(a.risk === "destructive" ? "danger" : "neutral", `${a.risk === "destructive" ? 2 : 1} ${a.scope}`)}</dd></div></dl>`
    + `<dl class="facts">${fact("Active since", a.since)}${fact("Policy generation", a.gen)}${fact("Evidence", a.floor ? "Legacy floor<span>approvalOwnedWrite, permanent</span>" : `Kit run ${mono("kit_5f2a91")}<span>${APPS[appId].name} rev ${mono("e3b9c4a7d1f0")}</span>`)}${fact("Gate ledger", a.floor ? "Not needed" : `${mono("chg_1c07")}<span>prepare + commit</span>`)}</dl>`
    + `<div class="rows-head"><span>Org opt-in for ${APPS[appId].name}</span><span>${Object.values(OPTIN[appId]).filter(x => x[0]).length} of 2 on</span></div><ul class="rows">${orgs}</ul>`
    + `<div class="actions"><a class="button" href="${url("activation.html", { state: "optin" })}">Org opt-in</a><a class="button" href="${url("activation.html", { state: "app-enable" })}">App enablement</a>${a.floor ? "" : `<a class="button danger-text" href="${url("activation.html", { state: "deactivate" })}">Deactivate</a>`}</div>`;
}
function wizard(key, a) {
  const steps = [["wizard-preview", "Impact"], ["wizard-evidence", "Evidence"], ["wizard-confirm", "Confirm"]];
  const cur = state === "wizard-blocked" ? 0 : state === "wizard-stepup" || state.startsWith("refused") ? 2 : steps.findIndex(s => s[0] === state);
  const bar = `<ol class="wizard-steps">${steps.map(([s, l], i) => `<li class="${i < cur ? "done" : i === cur ? "current" : ""}"><span>${i + 1}</span>${l}</li>`).join("")}</ol>`;
  let body = "";
  if (cur === 0) {
    const blocked = state === "wizard-blocked";
    body = `<p class="inspector-guidance">These people hold ${mono(key)} directly today. After activation they can only ask for it through Warden, and an approver decides.</p>`
      + `<table class="mini"><thead><tr><th>Org</th><th class="numeric">Lose direct grant</th><th class="numeric">Locked out</th><th>Opt\u2011in</th></tr></thead><tbody>${Object.entries(HOLDERS).map(([o, h]) => `<tr><td>${ORGS[o].name}<span class="sub">${h.roles}</span></td><td class="numeric">${h.holders}</td><td class="numeric">${blocked && o === "bangchak" ? `<b class="danger-num">2</b>` : 0}</td><td>${OPTIN.warden[o][0] ? st("positive", "On") : st("off", "Off")}</td></tr>`).join("")}<tr class="total"><td>Total</td><td class="numeric">9</td><td class="numeric">${blocked ? 2 : 0}</td><td>2 of 2</td></tr></tbody></table>`
      + (blocked ? notice("danger", "alert", "Activation refused: 2 people would be locked out of Warden", `Rina Kartika and Dimas Prasetyo in Bangchak hold ${mono("warden:invoice:approve")} and no other Warden permission. Without one they fail the app-access check and could not even sign in to ask. Grant them an ordinary permission such as ${mono("warden:invoice:read")} first. Approval eligibility never counts as app access.`) : notice("positive", "check", "Nobody is locked out", `All 9 keep ${mono("warden:invoice:read")}, so they can still sign in to Warden and ask.`))
      + `<div class="actions"><a class="button primary" href="${url("activation.html", { state: "wizard-evidence" })}" ${blocked ? 'aria-disabled="true" tabindex="-1"' : ""}>Continue</a><a class="button" href="${url("activation.html", { act: key })}">Cancel</a></div>`;
  } else if (cur === 1) {
    const ev = [["Kit", `noov-consume-kit 1.2.0 (TS)<span>run ${mono("kit_5f2a91")}</span>`], ["App revision", `${mono("e3b9c4a7d1f0")} ${st("positive", "Matches deployed")}<span>warden-prod, since 18 Nov 16:20 WIB</span>`], ["Entry points", "API 3, job 1, import 1<span>all refuse without consume</span>"], ["Direct grant in token", st("positive", "Still refused")], ["Kill switch", st("positive", "Present")], ["App transaction timeout", "4 min<span>under the 10 min limit</span>"], ["Clock skew", "0.4 s<span>under 1 min</span>"]];
    body = `<p class="inspector-guidance">Warden's CI ran the consume conformance kit against the exact revision that is deployed. Auth cannot see inside the app; this is the strongest evidence it can require.</p><dl class="facts">${ev.map(([k, v]) => fact(k, v)).join("")}</dl><div class="actions"><a class="button primary" href="${url("activation.html", { state: "wizard-confirm" })}">Continue</a><a class="button" href="${url("activation.html", { state: "wizard-preview" })}">Back</a></div>`;
  } else {
    const ref = { "refused-ledger": notice("danger", "alert", "Not activated: gate ledger append failed", "The prepare record could not be written to the R2 gate ledger (timeout after 5 s). Nothing changed and your passkey proof was not spent. Try again; if it keeps failing, check the ledger bucket."), "refused-preconditions": notice("danger", "alert", "Not activated: something changed while you confirmed", "At cutover Auth re-checked everything. Warden deployed revision 7a1d02f5c3b9 at 10:40 WIB, which has no conformance run. Nothing changed. Run the kit on the new revision and start again.") }[state] || "";
    body = ref + `<dl class="facts">${fact("Action", mono(key))}${fact("Moves to", "Gated catalog<span>out of every token, decision and feed</span>")}${fact("Policy generation", "1 to 2")}${fact("People losing direct use", "9 in 2 orgs")}</dl>`
      + `<label class="check"><input type="checkbox" ${state === "wizard-confirm" ? "" : "checked"} data-enables="activate-go"><span>I attest that Warden has no other path that approves invoices without consume.</span></label>`
      + notice("", "clock", "Tokens already issued keep the permission up to 5 minutes", "Access tokens live 300 s. During that window the evidenced Warden revision refuses the direct path.")
      + `<div class="actions"><a class="button primary" id="activate-go" href="${url("activation.html", { state: "wizard-stepup" })}" ${state === "wizard-confirm" ? 'aria-disabled="true" tabindex="-1"' : ""} ${state === "wizard-confirm" ? 'aria-describedby="attest-hint"' : ""}>${icon("key")}${state.startsWith("refused") ? "Try again with passkey" : "Activate with passkey"}</a><a class="button" href="${url("activation.html", { state: "wizard-evidence" })}">Back</a></div>${state === "wizard-confirm" ? `<p class="fine" id="attest-hint">Tick the attestation to continue.</p>` : ""}`;
  }
  return `<h2>${a.label}</h2><p class="inspector-id">Activation · ${mono(key)}</p>${bar}${body}`;
}
function optinPanel(appId) {
  const rows = Object.entries(OPTIN[appId]).map(([o, [on, gen]]) => `<tr><td>${ORGS[o].name}</td><td>${on ? st("positive", "On") : st("off", "Off")}</td><td class="numeric">${gen}</td><td class="numeric">${on ? (o === "nusantara" ? 4 : 0) : 0}</td><td><a class="link-button" href="${url("activation.html", { state: "optin-stepup" })}">${on ? "Turn off" : "Turn on"}</a></td></tr>`).join("");
  return `<h2>Org opt-in: ${APPS[appId].name}</h2><p class="inspector-id">All gated ${APPS[appId].name} actions, per organisation</p><table class="mini"><thead><tr><th>Org</th><th>Approvals</th><th class="numeric">Opt-in gen.</th><th class="numeric">Open</th><th><span class="sr-only">Change</span></th></tr></thead><tbody>${rows}</tbody></table>`
    + `<p class="inspector-guidance">Turning opt-in off kills every open ${APPS[appId].name} request in that organisation at once, and turning it back on never revives them. An organisation that stays off loses the direct write once the action is active. Each change needs your passkey, bound to that app and organisation.</p>`;
}
function enablePanel() {
  return `<h2>App enablement: Warden</h2><p class="inspector-id">Machine credential for the approvals API</p><dl class="inspector-status"><div><dt>State</dt><dd>${st("off", "Not linked")}</dd></div><div><dt>Route class</dt><dd>${st("neutral", "Server-only")}</dd></div></dl>`
    + `<dl class="facts">${fact("Client", `${mono(APPS.warden.client)}<span>the one client bound to Warden</span>`)}${fact("Resource", mono("https://auth.noovoleum.example/v1/approvals"))}${fact("Scope", mono("approvals"))}${fact("Grant", "client_credentials")}${fact("Binding revision", "6")}</dl>`
    + `<p class="inspector-guidance">Only this client gets the approvals audience. User sign-in grants never include it, and the routes are not reachable from the public ingress. There is no CLI path.</p><div class="actions"><a class="button primary" href="${url("activation.html", { state: "wizard-stepup", purpose: "enable_app" })}">${icon("key")}Link with passkey</a></div>`;
}
const PURPOSE = {
  activate: [["Subject", mono("warden:invoice:approve")], ["Change digest", mono("sha256:7e04b1c9a35d")], ["Revision", "policy generation 1"], "activated"],
  deactivate: [["Subject", mono("warden:payout:approve")], ["Supersedes", mono("act_4b91")], ["Revision", "policy generation 2"], ""],
  relax_policy: [["Subject", mono("nexus:box:command")], ["Change", "destructive, both to change, org"], ["Revision", "policy generation 2"], ""],
  enable_app: [["Subject", `Warden, client ${mono(APPS.warden.client)}`], ["Change", "link to /v1/approvals, scope approvals"], ["Revision", "client-binding revision 6"], ""],
  opt_out: [["Subject", "ucollect AppAdmin, Nusantara"], ["Change", "Approvals on to off<span>kills 4 open requests</span>"], ["Revision", "opt-in generation 2"], "optin"],
};
function configStepup(optin) {
  const k = optin ? "opt_out" : PURPOSE[params.get("purpose")] ? params.get("purpose") : "activate", [s1, s2, s3, next] = PURPOSE[k];
  return `<dialog id="stepup" class="stepup-dialog" aria-labelledby="stepup-title" data-open="1"><div class="dialog-heading"><h2 id="stepup-title">Confirm with your passkey</h2><a class="icon-button" href="${url("activation.html")}" aria-label="Cancel">${icon("close")}</a></div><div class="stepup-body"><span class="stepup-icon">${icon("key")}</span><p>The proof works once, for 2 minutes, for exactly this change. It is spent in the same transaction as the change.</p></div>`
    + `<dl class="facts">${fact("Purpose", mono(k))}${[s1, s2, s3].map(([a, b]) => fact(a, b)).join("")}</dl>`
    + `<div class="actions"><a class="button primary" href="${url("activation.html", next ? { state: next } : {})}">${icon("key")}Use passkey</a><a class="button" href="${url("activation.html")}">Cancel</a></div></dialog>`;
}

// ---- 5. Audit & monitoring ------------------------------------------------------------------------------------------
function pageAudit() {
  const org = state === "org-admin";
  const head = heading("Audit & monitoring", [org ? "Nusantara" : "Platform", `Epoch ${state === "recovery" || state === "possible-loss" ? "e15" : EPOCH}`, asOf], org ? "" : `<a class="button" href="?note=Export">Export</a>`);
  if (state === "loading") return head + loading("audit events");
  if (state === "error") return head + failed("audit events", "audit.html");
  const s = state;
  let top = "";
  if (s === "recovery") top = notice("danger", "alert", "Recovery mode: ordinary access is closed for every app", "The database was restored at 09:52 WIB and epoch e15 started at 09:58 WIB. Until the whole gate ledger is replayed, token issuance, /v1/me/orgs, /v1/orgs/{id}, /v1/decisions, /v1/engine/authorization and the feed return 503, even for tokens issued before the restore. Approvals, consume, votes and sink consumers are off.") + `<section class="panel recovery"><div class="panel-body"><div class="meter-row"><span>Gate ledger replay</span><b>212 of 340 records (62%)</b></div>${meter(212, 340, "warning")}<p class="fine">Old primary stopped and fenced at 09:55 WIB. 3 pending, 2 approved and 1 consumed request from the old epoch will be invalidated or marked outcome unknown.</p></div></section>`;
  if (s === "possible-loss") top = notice("warning", "alert", "Possible loss after the 09:52 WIB restore", "The window between the restore point (08:41:12) and the fence (09:52:30) may have lost committed events of unknown number. 14 events in seq 1482118 to 1482131 are recorded as unrecoverable. Nothing was renumbered silently. Recovery closed at 10:31 WIB.");
  if (s === "floor") top = notice("danger", "alert", "Storage floor: evidence-producing writes are refused", "Free space is 18.6 GiB, under the 20 GiB soft floor, and the archive is failing so nothing can be purged. Sign-in, refresh, role and org changes return 503. Logout and revocation still work from the 1 GiB emergency allowance. Operator paged at 10:12 WIB.");
  if (s === "archive-failing") top = notice("warning", "alert", "Archive failing: shedding stage 3 of 3", "The hourly archive to R2 has failed since 03:00 WIB, so verified rows cannot be purged. The outbox passed the 4 GiB high-water mark at 09:47 WIB. Sign-in, tokens, logout, revocation, /v1/decisions and the feed keep working and are audited.");
  if (s === "sink-held") top = notice("warning", "alert", "ClickStack sink held: partial OTLP rejection", "The collector accepted 47 of 50 records in one batch. The batch is not resent, because the collector does not deduplicate. The cursor waits for an operator to reconcile the held range. Out-of-band alert sent at 10:33 WIB.");
  const evs = s === "possible-loss" ? [...EVENTS.slice(0, 2), { seq: 1482387, at: "10:31:02", type: "recovery.closed", cls: "platform", actor: "raisal", org: "noovoleum", subject: "epoch:e15", note: "Reopened after gate replay and app reconciliation" }, { seq: 1482386, at: "09:58:40", type: "audit.unrecoverable", cls: "security", actor: "", org: "noovoleum", subject: "seq:e14/1482118-1482131", note: "14 events in a known range could not be recovered", mark: true }, { seq: 1482385, at: "09:58:39", type: "audit.possible_loss", cls: "security", actor: "", org: "noovoleum", subject: "window:08:41:12-09:52:30", note: "Unknown number of events may be lost in this window", mark: true }]
    : s === "recovery" ? [{ seq: 0, at: "09:58:02", type: "recovery.started", cls: "platform", actor: "", org: "noovoleum", subject: "epoch:e15", note: "Recovery mode on. Rows below are the restored history, not yet verified", mark: true }, ...EVENTS.filter(e => e.at < "09:52")]
    : org ? EVENTS.filter(e => e.org === "nusantara") : EVENTS;
  const sel = evs.find(e => String(e.seq) === params.get("ev")) || evs[0];
  const cls = params.get("cls") || "";
  const shown = evs.filter(e => !cls || e.cls === cls);
  const row = e => `<tr class="${e === sel ? "selected" : ""} ${e.mark ? "marker" : ""}"><td class="id-cell"><a class="row-link" href="${url("audit.html", { ...(s && { state: s }), ...(cls && { cls }), ev: e.seq })}${PHONE ? "#inspector" : ""}" ${e === sel ? 'aria-current="true"' : ""}><span class="row-name">${mono(e.type)}${e.mark ? " " + st("warning", { "audit.possible_loss": "Possible loss", "audit.unrecoverable": "Unrecoverable" }[e.type] || "Recovery") : ""}</span><span class="row-meta">${e.note}</span><span class="row-facts"><span>${e.at}</span><span>${ORGS[e.org].name}</span></span></a></td><td class="col-hide">${e.actor ? who(e.actor) : e.pii ? `<span class="muted">b***@bangchak.example</span>` : "System"}</td><td class="col-hide">${ORGS[e.org].name}</td><td class="col-hide numeric">${e.at}</td><td class="col-hide numeric mono">${e.seq || "not yet"}</td></tr>`;
  const seg = (k, l) => `<a href="${url("audit.html", { ...(s && { state: s }), ...(k && { cls: k }) })}" ${cls === k ? 'aria-current="true"' : ""}>${l} <span>${evs.filter(e => !k || e.cls === k).length}</span></a>`;
  const controls = `<div class="register-controls"><div class="segmented" role="group" aria-label="Event class">${seg("", "All")}${seg("approval", "Approvals")}${seg("auth", "Sign-in")}${seg("platform", "Platform")}${seg("security", "Alerts")}</div><span class="select"><select aria-label="Time range"><option>Last 24 h</option><option>Last 7 days</option></select><span class="select-icon">${icon("chevronDown")}</span></span><span class="shown-count">${plural(shown.length, "event")}</span></div>`;
  const delivered = ev => SINKS.map(k => { const held = s === "sink-held" && k.id === "clickstack"; const ok = ev.seq <= k.cursor && !held; return fact(k.id, ok ? st(k.tone === "positive" ? "positive" : "neutral", k.label) : held ? st("warning", "Held") : st("off", "Not yet")); }).join("");
  const insp = `<h2>${mono(sel.type)}</h2><p class="inspector-id">${sel.at} WIB, ${TODAY}</p><dl class="inspector-status"><div><dt>Class</dt><dd>${st(sel.cls === "security" ? "warning" : "neutral", sel.cls)}</dd></div><div><dt>Sequence</dt><dd>${mono(sel.seq ? `${s === "possible-loss" ? "e15" : EPOCH}, ${sel.seq}` : "not yet sequenced")}</dd></div></dl><p class="inspector-guidance">${sel.note}.</p>`
    + `<dl class="facts">${fact("Actor", sel.actor ? `${who(sel.actor)}<span>${PEOPLE[sel.actor].role}</span>` : sel.pii ? "Masked<span>needs auth:audit.pii:read</span>" : "System")}${fact("Org path", `${mono(ORGS[sel.org].path)}<span>as stored at write time</span>`)}${fact("Subject", mono(sel.subject))}${fact("Event id", mono(`evt_${String(sel.seq || 9802).slice(-4)}c2a9`))}</dl>`
    + (org ? "" : `<div class="rows-head"><span>Delivery</span><span>per sink</span></div><dl class="facts delivery">${delivered(sel)}</dl>`);
  const events = `<div class="register-layout wide"><div class="table-region"><div class="table-scroll"><table class="reg"><thead><tr><th scope="col">Event</th><th scope="col" class="col-hide">Actor</th><th scope="col" class="col-hide">Org</th><th scope="col" class="col-hide numeric">Time</th><th scope="col" class="col-hide numeric">Seq</th></tr></thead><tbody>${shown.map(row).join("")}</tbody></table></div><p class="table-footnote">${org ? "Only events whose organisation path, as stored when written, is inside Nusantara. Never user-level events. Emails and IPs masked." : "Ids, codes and write-time organisation paths. Emails and IPs masked without auth:audit.pii:read."}</p></div><aside class="inspector" id="inspector" aria-label="Selected event">${insp}</aside></div>`;
  if (org) return head + notice("", "building", "Nusantara audit only", "As an organisation owner you see your organisation's events. Sinks, detections and storage are platform monitoring.") + controls + events;
  return head + top + auditSummary(s) + controls + events + `<div class="grid3">${sinksPanel(s)}${detectionsPanel()}${storagePanel(s)}</div>`;
}
function auditSummary(s) {
  const stor = { "": 785, "sink-held": 801, "archive-failing": 4403, floor: 4710, recovery: 760, "possible-loss": 770 }[s];
  const healthy = s === "sink-held" ? 3 : s === "archive-failing" || s === "floor" || s === "recovery" ? 0 : 4;
  return `<section class="summary four" aria-label="Summary">${metric("Events, last 24 h", s === "recovery" ? "17 960" : "18 342", s === "recovery" ? "restored" : "", s === "recovery" ? "<b>Unverified</b> until the prefix walk ends" : s === "possible-loss" ? "<b>1 known gap</b> of 14, plus a window of unknown size" : "<b>0 gaps</b> in seq. Last checkpoint verified 10:00 WIB", s === "recovery" || s === "possible-loss" ? "warn" : "")}`
    + metric("Sinks delivering", healthy, "of 4", healthy === 4 ? "<b>Max lag 6 s</b>. Watchdog alerts at 10 min" : s === "sink-held" ? "<b>ClickStack held</b>, lag 9 min 12 s" : s === "recovery" ? "<b>Paused</b> by recovery mode" : "<b>Paused</b> by shedding stage 2", healthy === 4 ? "" : "warn")
    + metric("Security alerts today", 3, "", "<b>Email and Microsoft Teams</b>. 0 unacknowledged", "warn")
    + metric("Outbox", `${pct(stor, STORAGE.budget)}%`, "of 2 GiB budget", `<b>${gib(stor)}</b>. Purge from 2 GiB, shed at 4 GiB`, stor > STORAGE.high ? "danger" : stor > STORAGE.budget / 2 ? "warn" : "") + `</section>`;
}
function sinksPanel(s) {
  const held = s === "sink-held", paused = s === "archive-failing" || s === "floor" || s === "recovery";
  const rows = SINKS.map(k => {
    const isHeld = held && k.id === "clickstack";
    const stt = paused ? st("off", "Paused") : isHeld ? st("warning", "Held") : st("positive", "Delivering");
    return `<li><span><b>${k.id}</b> · ${k.kind}<span class="sub">${k.dest}</span></span>${stt}<small><span class="kv">Cursor ${mono(`(${s === "possible-loss" ? "e15" : EPOCH}, ${isHeld ? 1482199 : k.cursor})`)}</span><span class="kv">Lag ${isHeld ? "9 min 12 s" : paused ? "paused" : k.lag}</span><span class="sink-label">${st(k.tone, k.label)}</span>${k.note}</small></li>`;
  }).join("");
  const hold = held ? `<div class="rows-head"><span>Holds</span><span>1</span></div><ul class="rows"><li><span>${mono("clickstack (e14, 1482200 to 1482249)")}<span class="sub">partialSuccess, rejectedLogRecords 3 of 50. Not resent: the collector has no dedup.</span></span><a class="button" href="?note=Reconcile">Reconcile</a><small>Reconciling records an audited sink.reconciled event and needs your passkey. The range stays held even if the sink later catches up from the archive.</small></li></ul>` : "";
  return `<section class="panel"><div class="panel-head"><h2>Sinks</h2><p>${mono("AUDIT_SINKS")} = stdout, otlp, otlp, webhook</p></div><ul class="rows">${rows}</ul>${hold}</section>`;
}
function detectionsPanel() {
  return `<section class="panel"><div class="panel-head"><h2>Detections</h2><p>One bounded query per minute each</p></div><ul class="rows">${DETECTIONS.map(([n, src, last, tone]) => `<li><span><b>${n}</b><span class="sub">${src}</span></span>${st(tone, last)}</li>`).join("")}</ul>`
    + `<div class="rows-head"><span>Recent security.alert</span><span>3</span></div><ul class="rows">${EVENTS.filter(e => e.type === "security.alert").map(e => `<li><span>${e.note.split(".")[0]}<span class="sub">${e.at} WIB · ${ORGS[e.org].name}</span></span><a class="link-button" href="${url("audit.html", { ev: e.seq })}">Open</a></li>`).join("")}</ul>`
    + `<div class="panel-foot"><span>Channels: ${st("positive", "Email")} security@noovoleum.example · ${st("positive", "Teams")} auth-alerts</span></div></section>`;
}
function storagePanel(s) {
  const o = { "": 785, "sink-held": 801, "archive-failing": 4403, floor: 4710, recovery: 760, "possible-loss": 770 }[s];
  const free = { "": 61.2, "sink-held": 61.1, "archive-failing": 41.0, floor: 18.6, recovery: 60.8, "possible-loss": 60.9 }[s] * GIB;
  const otone = o > STORAGE.high ? "danger" : o > STORAGE.budget / 2 ? "warning" : "";
  const ftone = free < STORAGE.soft ? "danger" : free < STORAGE.soft + 2 * GIB ? "warning" : "";
  const stage = s === "archive-failing" || s === "floor" ? 3 : 0;
  const stages = [["Stop new approval requests (429)"], ["Pause audit sinks"], ["Refuse registry pulls and template edits"]];
  const allowance = s === "floor" ? `<div class="meter-row"><span>Logout and revocation allowance</span><b>30%: 312 MiB of 1 GiB</b></div>${meter(312, 1024, "warning")}<p class="fine">Reservations outstanding 4.1 MiB. Last free-space sample 42 s ago. Unknown bound means refuse.</p>` : "";
  return `<section class="panel"><div class="panel-head"><h2>Storage</h2><p>Outbox on the primary, measured every minute</p></div><div class="panel-body stack">`
    + `<div class="meter-row"><span>Outbox</span><b>${gib(o)}, ${pct(o, STORAGE.budget)}% of 2 GiB budget</b></div>${meter(o, 5 * GIB, otone, [[STORAGE.budget, "2 GiB budget"], [STORAGE.high, "4 GiB high-water"]])}<p class="scale">Scale 0 to 5 GiB. Ticks: 2 GiB budget, 4 GiB high-water threshold</p>`
    + `<div class="meter-row"><span>Database free space</span><b>${(free / GIB).toFixed(1)} GiB, ${pct(free, STORAGE.alloc)}% of 100 GiB</b></div>${meter(free, STORAGE.alloc, ftone, [[STORAGE.hard, "hard minimum"], [STORAGE.soft, "soft floor"]])}<p class="scale">Scale 0 to 100 GiB. Ticks: 10 GiB hard minimum, 20 GiB soft floor</p>`
    + allowance
    + `<dl class="facts">${fact("Hot window", `${s === "archive-failing" || s === "floor" ? "7 d, archive blocked" : "2 d 4 h of 7 d"}`)}${fact("Last verified archive", s === "archive-failing" || s === "floor" ? `${st("danger", "02:00 WIB")}<span>failing since 03:00 WIB</span>` : "10:00 WIB<span>read back and verified</span>")}${fact("Legal holds", "0")}</dl>`
    + `<div class="rows-head"><span>Shedding stage at 4 GiB</span><span>${stage ? `${stage} of 3 active` : "None"}</span></div><ol class="shed">${stages.map(([l], i) => `<li class="${i < stage ? "on" : ""}">${i < stage ? st("warning", "Active") : st("off", "Off")}<span>${i + 1}. ${l}</span></li>`).join("")}</ol>`
    + `</div></section>`;
}

// ---- shell ---------------------------------------------------------------------------------------------------------
function shell(content) {
  const orgScope0 = PAGE === "approvals" && params.get("scope") === "org" && me.platform;
  const org = ORGS[orgScope0 ? "nusantara" : me.org];
  const orgScope = PAGE === "approvals" && (params.get("scope") === "org" || !me.platform);
  const active = (key) => (key === "org-approvals" && orgScope) || (key === "approvals" && (PAGE === "approval" || (PAGE === "approvals" && !orgScope))) || key === PAGE;
  const navLink = (key, label, href, note) => `<a ${active(key) ? 'class="active" aria-current="page"' : ""} href="${note ? "?note=" + encodeURIComponent(label) : href}" ${note ? `data-note="${label}"` : ""}>${label}${key === "approvals" || (key === "org-approvals" && !me.platform) ? `<span class="nav-count">${REQUESTS.filter(r => waitingFor(me, r) && (key === "approvals" || r.org === (me.platform ? "nusantara" : me.org))).length || ""}</span>` : ""}</a>`;
  const switcher = `<details class="disclosure org-switch"><summary aria-label="Organisation: ${org.name}"><span class="brand-mark">${BRAND}</span><span>${org.name}<small>${orgScope0 ? "platform access" : me.role}</small></span><span class="chevron">${icon("chevronDown")}</span></summary><div class="popover"><p class="menu-heading">Organisations</p><a class="menu-item" href="${url("approvals.html")}">${icon("building")}${org.name}</a></div></details>`;
  const nav = `${switcher}<nav class="local-nav" aria-label="Auth"><p class="nav-section">Organisation</p>${navLink("", "Overview", "", 1)}${navLink("", "Members", "", 1)}${navLink("", "Roles", "", 1)}${navLink("", "Ceiling", "", 1)}${navLink("org-approvals", "Approvals", url("approvals.html", me.platform ? { scope: "org" } : {}))}`
    + (me.platform ? `<p class="nav-section">Platform</p>${navLink("", "Registered apps", "", 1)}${navLink("approvals", "Approvals", url("approvals.html"))}${me.manage ? navLink("activation", "Approval policies", url("activation.html")) : ""}${me.read ? navLink("audit", "Audit &amp; monitoring", url("audit.html")) : ""}${navLink("", "API docs", "", 1)}` : me.orgVoter ? `<p class="nav-section">Monitoring</p>${navLink("audit", "Audit log", url("audit.html", { state: "org-admin" }))}` : "") + `</nav>`;
  const themeParams = new URLSearchParams(params); DARK ? themeParams.delete("theme") : themeParams.set("theme", "dark");
  const suite = SUITE.map(([name, text]) => `<a class="app-entry" href="?note=${name}" ${name === "Auth" ? 'aria-current="page"' : `data-note="${name}"`}><span class="app-text"><strong>${name}</strong><small>${text}</small></span>${name === "Auth" ? icon("check", "icon entry-tail") : ""}</a>`).join("");
  return `<a class="skip" href="#main">Skip to content</a>
<aside class="specimen-bar" aria-label="Design specimen"><span><b>Approvals + audit mockup</b> · synthetic data, no live services</span><nav aria-label="Specimen pages"><a href="${url("index.html")}">All screens</a><a href="NOTES.md">Notes</a></nav></aside>
<header class="product-bar"><div class="bar-start"><details class="disclosure" id="app-switcher"><summary class="icon-button" aria-label="Switch applications">${icon("apps")}</summary><div class="popover app-popover"><p class="menu-heading">Applications</p>${suite}</div></details><a class="wordmark" href="${url("approvals.html")}"><span class="brand-mark">${BRAND}</span>noovoleum</a><span class="bar-divider" aria-hidden="true"></span><span class="current-product">Auth</span><span class="environment"><span class="dot" aria-hidden="true"></span>Development</span></div>
<div class="bar-end"><a class="icon-button" id="theme-toggle" href="${PAGE}.html${themeParams.size ? "?" + themeParams : ""}" aria-label="Switch to ${DARK ? "light" : "dark"} theme">${icon("moon", "icon t-moon")}${icon("sun", "icon t-sun")}</a><details class="disclosure account" id="account-menu"><summary aria-label="Account: ${me.name}"><span class="avatar" aria-hidden="true">${initials(me.name)}</span><span class="account-name">${me.name}</span><span class="chevron">${icon("chevronDown")}</span></summary><div class="popover account-popover"><div class="account-card"><span class="avatar" aria-hidden="true">${initials(me.name)}</span><p><strong>${me.email}</strong><span>${me.role}</span></p></div><a class="menu-item" href="?note=Sign%20out" data-note="Sign out">${icon("logout")}Sign out</a></div></details></div></header>
<div class="workspace"><aside class="sidebar" aria-label="Auth navigation">${nav}</aside><main id="main" class="main"><div class="mobile-nav-row"><button type="button" id="open-nav" class="ghost-button">${icon("menu")}Menu</button><span>${me.platform ? "Platform" : org.name}</span></div>${content}</main></div>
<dialog id="mobile-nav" class="sheet" aria-labelledby="nav-title"><div class="dialog-heading"><h2 id="nav-title">Auth</h2><button type="button" class="icon-button" data-close="mobile-nav" aria-label="Close navigation">${icon("close")}</button></div>${nav}</dialog>
<dialog id="note" class="note-dialog" aria-labelledby="note-title"><div class="dialog-heading"><h2 id="note-title"></h2><button type="button" class="icon-button" data-close="note" aria-label="Close note">${icon("close")}</button></div><p id="note-body"></p><p class="note-boundary">Local design note. Not a live destination or an access decision.</p><button type="button" class="button" data-close="note">Close</button></dialog>
<div class="toast" id="toast" hidden role="status"></div>`;
}
const render = () => shell({ approvals: pageApprovals, approval: pageApproval, activation: pageActivation, audit: pageAudit }[PAGE]());
function openNote(title) {
  const suite = SUITE.some(([name]) => name === title);
  document.getElementById("note-title").textContent = title;
  document.getElementById("note-body").textContent = suite ? `${title} is another app in the suite. It is outside this mockup.` : title === "Sign out" ? "Signing out ends the session." : title === "Reconcile" ? "Reconcile opens a passkey step-up bound to this sink and range, then records sink.reconciled. Not drawn in this mockup." : title === "Enrolment code" ? "A platform admin issues a single-use code with their own passkey step-up. It goes to your verified email and expires in 15 minutes. Not drawn here." : title === "Export" ? "Export freezes filters to your scope, needs step-up and is itself audited (CONSOLE §4.4). Not drawn here." : `${title} is an existing console page. This work does not change it, so it is not drawn here.`;
  document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; });
  if (document.getElementById("mobile-nav").open) document.getElementById("mobile-nav").close();
  document.getElementById("note").showModal();
}
function toast(text) { const t = document.getElementById("toast"); t.textContent = text; t.hidden = false; setTimeout(() => { t.hidden = true; }, 1800); }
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
    const note = event.target.closest("[data-note]") || (event.target.closest('a[href^="?note="]'));
    if (note) { event.preventDefault(); openNote(note.dataset.note || decodeURIComponent(note.getAttribute("href").slice(6))); }
    const copy = event.target.closest("[data-copy]");
    if (copy) navigator.clipboard?.writeText(copy.dataset.copy).then(() => toast("Digest copied"), () => toast("Copy blocked by the browser"));
    const close = event.target.closest("[data-close]");
    if (close) document.getElementById(close.dataset.close).close();
    if (event.target.closest("#open-nav")) document.getElementById("mobile-nav").showModal();
    if (!event.target.closest("details.disclosure")) document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; });
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") document.querySelectorAll("details.disclosure").forEach(el => { el.open = false; }); });
  document.addEventListener("change", event => {
    const target = document.getElementById(event.target.dataset?.enables || "");
    if (!target) return;
    const ok = [...document.querySelectorAll(`[data-enables="${target.id}"]`)].every(box => box.checked);
    target.setAttribute("aria-disabled", String(!ok)); ok ? target.removeAttribute("tabindex") : target.setAttribute("tabindex", "-1");
  });
  document.querySelectorAll("[data-w]").forEach(el => { el.style.width = el.dataset.w + "%"; });
  document.querySelectorAll("[data-x]").forEach(el => { el.style.left = el.dataset.x + "%"; });
  const stepup = document.getElementById("stepup"); if (stepup) stepup.showModal();
  if (params.get("nav") === "open") document.getElementById("mobile-nav").showModal();
  if (params.get("menu") === "account") document.getElementById("account-menu").open = true;
  if (params.has("note")) openNote(params.get("note"));
}
if (HAS_DOM) document.addEventListener("DOMContentLoaded", init);
