/* Static mockup renderer for AUTH-46 Console Consolidation (Option A).
   Synthetic fixture data only; zero network requests, zero inline styles, zero hard-coded hex colours. */
(function () {
  "use strict";

  const ICONS = {
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    building: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    userCog: '<circle cx="18" cy="15" r="3"/><circle cx="9" cy="7" r="4"/><path d="M10 15H6a4 4 0 0 0-4 4v2"/><path d="m21.7 16.4-.9-.3"/><path d="m15.2 13.9-.9-.3"/>',
    sessions: '<rect width="14" height="10" x="2" y="4" rx="2"/><path d="M12 18h-6"/><rect width="6" height="10" x="16" y="10" rx="1"/>',
    grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    chevrons: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    arrowUpDown: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
    server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
    webhook: '<path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2"/><path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06"/><path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    logIn: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" x2="3" y1="12" y2="12"/>',
    userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
    boxes: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  };

  function icon(name, cls) {
    const body = ICONS[name];
    if (!body) throw new Error("Unknown icon: " + name);
    return '<svg class="' + (cls || "icon-sm") + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  const STATES = {
    "system-overview": ["data", "partial", "loading", "empty", "error"],
    "system-users": ["data", "list-phone", "loading", "empty", "error"],
    "system-settings": ["data", "keys", "dirty", "loading", "empty", "error"],
    "org-members": ["data", "loading", "empty", "error"],
  };

  // Option A consolidated System sidebar (8 items: Settings merges Security settings + System)
  const SYSTEM_NAV = [
    { id: "overview", label: "Platform overview", icon: "activity", href: "system-overview.html" },
    { id: "orgs", label: "Organizations", icon: "building", href: "system-users.html?state=data" },
    { id: "users", label: "Users", icon: "users", href: "system-users.html" },
    { id: "staff", label: "Platform staff", icon: "userCog", href: "system-overview.html?state=data" },
    { id: "sessions", label: "Sessions", icon: "sessions", href: "system-overview.html?state=data" },
    { id: "apps", label: "Applications", icon: "grid", href: "system-overview.html?state=data" },
    { id: "audit", label: "Audit log", icon: "history", href: "system-overview.html?state=data" },
    { id: "settings", label: "Settings", icon: "settings", href: "system-settings.html" },
  ];

  const ORG_NAV = [
    { id: "org-overview", label: "Overview", icon: "gauge", href: "org-members.html" },
    { id: "org-members", label: "Members", icon: "users", href: "org-members.html" },
    { id: "org-roles", label: "Roles", icon: "key", href: "org-members.html" },
    { id: "org-ceiling", label: "Allowed permissions", icon: "shield", href: "org-members.html" },
    { id: "org-audit", label: "Audit log", icon: "history", href: "org-members.html" },
  ];

  const USERS = [
    {
      id: "usr_devi",
      name: "Devi Anggraini",
      email: "devi@noovoleum.example",
      status: "Active",
      mfa: "TOTP + Passkey",
      orgsCount: 2,
      sessionsCount: 2,
      lastSignIn: "Today, 09:42 WIB",
      developer: true,
      memberships: [
        { org: "Noovoleum", kind: "platform", role: "platform_security" },
        { org: "Nusantara Energi", kind: "partner", role: "admin" },
      ],
      apps: [
        { title: "Nexus", orgs: "Noovoleum, Nusantara Energi" },
        { title: "Warden", orgs: "Nusantara Energi" },
      ],
      sessions: [
        { id: "ses_88a1", started: "08 Dec 2026, 08:15", expires: "15 Dec 2026 (in 6d 22h)", apps: "Nexus, Warden" },
        { id: "ses_88a2", started: "07 Dec 2026, 17:04", expires: "14 Dec 2026 (in 6d 7h)", apps: "No app grants" },
      ],
    },
    {
      id: "usr_raisal",
      name: "Raisal Wardana",
      email: "raisal@noovoleum.example",
      status: "Active",
      mfa: "Passkey",
      orgsCount: 3,
      sessionsCount: 1,
      lastSignIn: "Today, 09:10 WIB",
      developer: true,
      memberships: [
        { org: "Noovoleum", kind: "platform", role: "platform_owner" },
        { org: "Nusantara Energi", kind: "partner", role: "owner" },
        { org: "Bangchak Partners", kind: "partner", role: "member" },
      ],
      apps: [{ title: "Nexus", orgs: "Noovoleum, Nusantara Energi" }],
      sessions: [{ id: "ses_10b4", started: "08 Dec 2026, 09:10", expires: "15 Dec 2026 (in 7d)", apps: "Nexus" }],
    },
    {
      id: "usr_budi",
      name: "Budi Santoso",
      email: "budi@nusantara.example",
      status: "Active",
      mfa: "TOTP",
      orgsCount: 1,
      sessionsCount: 1,
      lastSignIn: "Yesterday, 18:20 WIB",
      developer: false,
      memberships: [{ org: "Nusantara Energi", kind: "partner", role: "owner" }],
      apps: [{ title: "Warden", orgs: "Nusantara Energi" }],
      sessions: [{ id: "ses_42c9", started: "07 Dec 2026, 18:20", expires: "14 Dec 2026 (in 6d 8h)", apps: "Warden" }],
    },
    {
      id: "usr_sari",
      name: "Sari Wulandari",
      email: "sari@nusantara.example",
      status: "Suspended",
      mfa: "None",
      orgsCount: 1,
      sessionsCount: 0,
      lastSignIn: "02 Dec 2026, 11:05 WIB",
      developer: false,
      memberships: [{ org: "Nusantara Energi", kind: "partner", role: "dispatcher" }],
      apps: [],
      sessions: [],
    },
  ];

  const RECENT_AUDIT = [
    { id: "ev_412", who: "Devi Anggraini", kind: "security", action: "requested ES256 rotation", target: "req_91a", org: "Noovoleum", at: "09:41" },
    { id: "ev_411", who: "Raisal Wardana", kind: "member", action: "updated role", target: "Budi Santoso -> owner", org: "Nusantara Energi", at: "09:18" },
    { id: "ev_410", who: "Budi Santoso", kind: "auth", action: "signed in", target: "SSO + MFA", org: "Nusantara Energi", at: "08:52" },
    { id: "ev_409", who: "Devi Anggraini", kind: "token", action: "ended session", target: "Sari Wulandari (Warden)", org: "Noovoleum", at: "08:30" },
    { id: "ev_408", who: "system", kind: "app", action: "synced permissions", target: "nexus v9 (SW-JK-00412)", org: "Noovoleum", at: "07:55" },
  ];

  const SECURITY_SETTINGS = [
    {
      key: "signin.sso_email_domains",
      label: "SSO email domains",
      note: "Controls which domains see the Noovoleum SSO button. Display only; does not alter IdP trust.",
      configured: "noovoleum.example, nusantara.example",
      effective: "noovoleum.example, nusantara.example",
      source: "database",
      applies: "Applies live",
      appliesTone: "success",
      editable: true,
      pending: false,
    },
    {
      key: "token.access_ttl_seconds",
      label: "Access token lifetime",
      note: "Short-lived OAuth 2.1 JWT access tokens across all first-party and partner clients.",
      configured: "5 minutes",
      effective: "5 minutes",
      source: "environment",
      applies: "Applies after restart",
      appliesTone: "neutral",
      editable: false,
      pending: false,
    },
    {
      key: "session.lifetime_seconds",
      label: "Browser session lifetime",
      note: "Rolling Better Auth session duration; refreshed on normal navigation, never by admin checks.",
      configured: "7 days",
      effective: "7 days",
      source: "server default",
      applies: "Applies at next sign-in",
      appliesTone: "info",
      editable: false,
      pending: false,
    },
    {
      key: "security.impersonation_enabled",
      label: "User impersonation",
      note: "Off by default (CONSOLE 3). Cannot target platform staff or issue OAuth tokens.",
      configured: "Disabled",
      effective: "Disabled",
      source: "this build",
      applies: "Applies after restart",
      appliesTone: "neutral",
      editable: false,
      pending: false,
    },
  ];

  const SIGNING_KEYS = [
    { alg: "ES256", kid: "kid_es256_2026_11_a84f", notBefore: "01 Nov 2026, 00:00", age: "37 days", status: "Eligible now", tone: "success" },
    { alg: "ES256", kid: "kid_es256_2026_12_f09c", notBefore: "09 Dec 2026, 09:00", age: "2 hours", status: "Published - not eligible yet", tone: "warning" },
    { alg: "RS256", kid: "kid_rs256_2026_10_3b1e", notBefore: "15 Oct 2026, 00:00", age: "54 days", status: "Eligible now", tone: "success" },
  ];

  const ROTATION_REQUESTS = [
    { state: "Pending", tone: "warning", alg: "ES256", requester: "user:devi", requested: "08 Dec 2026, 09:41", result: "Waiting for cli key rotate --requests" },
    { state: "Done", tone: "success", alg: "ES256", requester: "user:raisal", requested: "07 Dec 2026, 07:00", result: "Key kid_es256_2026_12_f09c published 07 Dec 2026, 07:12" },
    { state: "Failed", tone: "error", alg: "RS256", requester: "user:devi", requested: "03 Dec 2026, 14:20", result: "Failed 03 Dec 2026, 14:21 - db_lock_timeout" },
  ];

  const ORG_MEMBERS = [
    { id: "m1", initials: "RW", name: "Raisal Wardana", email: "raisal@noovoleum.example", role: "owner", roleDesc: "Full organization access up to the ceiling", status: "Active", statusTone: "success", since: "01 Oct 2026", self: true },
    { id: "m2", initials: "DA", name: "Devi Anggraini", email: "devi@noovoleum.example", role: "admin", roleDesc: "Members, roles, and app permissions within ceiling", status: "Active", statusTone: "success", since: "04 Oct 2026", self: false },
    { id: "m3", initials: "BS", name: "Budi Santoso", email: "budi@nusantara.example", role: "dispatcher", roleDesc: "4 permissions (Nexus, Warden)", status: "Active", statusTone: "success", since: "18 Oct 2026", self: false },
    { id: "m4", initials: "SW", name: "Sari Wulandari", email: "sari@nusantara.example", role: "member", roleDesc: "Organization member; no app permissions", status: "Suspended", statusTone: "error", since: "02 Nov 2026", self: false },
  ];

  function withTheme(href, theme) {
    if (theme !== "dark") return href;
    return href.indexOf("?") >= 0 ? href + "&theme=dark" : href + "?theme=dark";
  }

  function statusBadge(label, tone) {
    const cls = tone === "success" ? "badge-success" : tone === "warning" ? "badge-warning" : tone === "error" ? "badge-error" : tone === "info" ? "badge-info" : tone === "violet" ? "badge-violet" : "badge-neutral";
    return '<span class="badge ' + cls + '"><span class="dot" aria-hidden="true"></span>' + esc(label) + "</span>";
  }

  function queryErrorCard(title, detail, retryHref) {
    return (
      '<div class="qs-error" role="alert">' +
      '<span class="qs-error-icon">' + icon("alert") + "</span>" +
      '<div class="wrap-anywhere">' +
      '<p class="qs-error-title">' + esc(title) + "</p>" +
      '<p class="qs-error-detail">' + esc(detail) + "</p>" +
      '<div class="qs-error-actions">' +
      '<a class="btn btn-sm" href="' + esc(retryHref) + '">' + icon("refresh") + " Retry</a>" +
      '<button type="button" class="btn btn-sm btn-ghost">' + icon("copy") + " Copy error</button>" +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  function emptyStateCard(iconName, title, desc, ctaLabel, ctaHref, primary) {
    return (
      '<div class="qs-empty">' +
      '<div class="qs-empty-icon">' + icon(iconName) + "</div>" +
      "<h2>" + esc(title) + "</h2>" +
      "<p>" + esc(desc) + "</p>" +
      (ctaLabel ? '<div class="qs-empty-action"><a class="btn ' + (primary ? "btn-primary" : "") + '" href="' + esc(ctaHref) + '">' + (primary ? icon("plus") : icon("refresh")) + " " + esc(ctaLabel) + "</a></div>" : "") +
      "</div>"
    );
  }

  function skeletonRows(count, bare) {
    let inner = "";
    for (let i = 0; i < count; i++) {
      inner += '<div class="skel-row"><div class="skel-avatar"></div><div class="skel-stack"><div class="skel skel-md"></div><div class="skel skel-sm"></div></div></div>';
    }
    return bare ? '<div aria-label="Loading">' + inner + "</div>" : '<div class="card" aria-label="Loading">' + inner + "</div>";
  }

  function shell(opts) {
    const theme = opts.theme;
    const toggleHref = opts.file + "?state=" + encodeURIComponent(opts.state) + (theme === "dark" ? "" : "&theme=dark");
    const scopeText = opts.scope === "org" ? "Nusantara Energi" : "System - all organizations";
    const scopeIcon = opts.scope === "org" ? "building" : "shield";
    return (
      '<aside class="specimen-bar" aria-label="Design specimen">' +
      "<span><strong>AUTH-46 Console consolidation mockup (Option A)</strong> - synthetic fixture data, not built</span>" +
      '<nav aria-label="Mockup links">' +
      '<a href="' + esc(withTheme("index.html", theme)) + '">All screens</a>' +
      '<a href="' + esc(withTheme("system-overview.html", theme)) + '">Overview</a>' +
      '<a href="' + esc(withTheme("system-users.html", theme)) + '">Users</a>' +
      '<a href="' + esc(withTheme("system-settings.html", theme)) + '">Settings</a>' +
      '<a href="' + esc(withTheme("org-members.html", theme)) + '">Org members</a>' +
      '<a href="NOTES.md">Notes</a>' +
      "</nav></aside>" +
      '<div class="shell">' +
      '<header class="topbar">' +
      '<button type="button" class="icon-btn" aria-label="Toggle Sidebar">' + icon("menu") + "</button>" +
      '<a class="brand-link" href="' + esc(withTheme("index.html", theme)) + '"><span class="brand-mark">A</span><span class="brand-text">Auth</span></a>' +
      '<span class="slash" aria-hidden="true">/</span>' +
      '<button type="button" class="scope-trigger" aria-label="Switch organization">' +
      icon(scopeIcon) + '<span class="truncate">' + esc(scopeText) + "</span>" +
      (opts.scope === "org" ? '<span class="role-pill">owner</span>' : "") +
      icon("chevrons") + "</button>" +
      '<div class="topbar-right">' +
      '<button type="button" class="search-pill">' + icon("search") + '<span>Search</span><span class="kbd">Cmd K</span></button>' +
      '<a class="icon-btn" id="theme-toggle" aria-label="Toggle theme" href="' + esc(toggleHref) + '">' + icon(theme === "dark" ? "sun" : "moon") + "</a>" +
      '<button type="button" class="icon-btn" aria-label="Account menu"><span class="avatar">RW</span></button>' +
      "</div>" +
      "</header>" +
      '<div class="shell-body">' +
      '<aside class="sidebar" aria-label="Primary navigation">' +
      '<div class="nav-group">' +
      '<a class="nav-item" href="' + esc(withTheme("index.html", theme)) + '">' + icon("grid") + "<span>My apps</span></a>" +
      "</div>" +
      '<div class="nav-group">' +
      '<div class="nav-label"><span>Organization - Nusantara</span></div>' +
      ORG_NAV.map(function (n) {
        return '<a class="nav-item' + (opts.activeNav === n.id ? " active" : "") + '" href="' + esc(withTheme(n.href, theme)) + '">' + icon(n.icon) + "<span>" + esc(n.label) + "</span></a>";
      }).join("") +
      "</div>" +
      '<div class="nav-group nav-group-bottom">' +
      '<div class="nav-label"><span>System</span><span class="nav-count">8</span></div>' +
      SYSTEM_NAV.map(function (n) {
        return '<a class="nav-item' + (opts.activeNav === n.id ? " active" : "") + '" href="' + esc(withTheme(n.href, theme)) + '">' + icon(n.icon) + "<span>" + esc(n.label) + "</span></a>";
      }).join("") +
      "</div>" +
      "</aside>" +
      '<main class="main-inset" id="main"><div class="page-wrap">' + opts.body + "</div></main>" +
      "</div>" +
      "</div>"
    );
  }

  function renderSystemOverview(state, theme) {
    const header =
      '<div class="page-header">' +
      "<div><h1>Platform overview</h1><p class=\"page-desc\">Counts, active sessions and signing keys across the identity provider, with C15 source provenance.</p></div>" +
      '<div class="header-actions">' +
      '<a class="btn" href="' + esc(withTheme("system-overview.html?state=partial", theme)) + '">' + icon("refresh") + " Refresh</a>" +
      "</div></div>";

    let content = "";
    if (state === "loading") {
      content =
        '<div class="overview-split">' +
        '<div class="kpi-grid-3">' +
        [0, 1, 2, 3, 4, 5].map(function () {
          return '<div class="skel-card"><div class="skel skel-sm"></div><div class="skel skel-lg"></div><div class="skel skel-md"></div></div>';
        }).join("") +
        "</div>" +
        skeletonRows(5) +
        "</div>";
    } else if (state === "error") {
      content = queryErrorCard("Could not load platform overview", "GET /v1/admin/overview -> 503 Service Unavailable (read replica unreachable)", withTheme("system-overview.html?state=data", theme));
    } else if (state === "empty") {
      content = emptyStateCard("activity", "No platform metrics recorded yet", "Overview tiles appear once the platform organization is initialized and the first read completes.", "Refresh", withTheme("system-overview.html?state=data", theme), false);
    } else {
      const partial = state === "partial";
      const partialBanner = partial
        ? '<div class="qs-banner" role="status"><span>One data source could not be reached (signing key store). Affected tiles show Unknown, never green (CONSOLE C15).</span><a class="btn btn-sm" href="' + esc(withTheme("system-overview.html?state=data", theme)) + '">Retry</a></div>'
        : "";
      const keyTile = partial
        ? '<article class="fact-tile fact-tile-unknown">' +
          '<div class="fact-head"><span>Signing keys</span>' + icon("key") + "</div>" +
          '<div class="fact-value fact-value-unknown">Unknown</div>' +
          '<p class="fact-error">key_store_timeout (5000 ms)</p>' +
          '<div class="fact-foot">signing_key - unavailable 09:42</div>' +
          "</article>"
        : '<article class="fact-tile">' +
          '<div class="fact-head"><span>Signing keys</span>' + icon("key") + "</div>" +
          '<div class="fact-value tabular">ES256</div>' +
          '<p class="fact-sub">Newest key 2 h old - 1 pending rotation</p>' +
          '<div class="fact-foot">signing_key - checked 09:42</div>' +
          "</article>";

      const tiles =
        '<div class="kpi-grid-3">' +
        '<article class="fact-tile">' +
        '<div class="fact-head"><span>Active users</span>' + icon("users") + "</div>" +
        '<div class="fact-value tabular">148</div>' +
        '<p class="fact-sub tabular">4 suspended - 84% MFA enrolled</p>' +
        '<div class="meter"><div class="meter-fill meter-fill-84"></div></div>' +
        '<div class="fact-foot">database - checked 09:42</div>' +
        "</article>" +
        '<article class="fact-tile">' +
        '<div class="fact-head"><span>Organizations</span>' + icon("building") + "</div>" +
        '<div class="fact-value tabular">12</div>' +
        '<p class="fact-sub">1 platform - 11 partner orgs</p>' +
        '<div class="fact-foot">database - checked 09:42</div>' +
        "</article>" +
        '<article class="fact-tile">' +
        '<div class="fact-head"><span>Registered apps</span>' + icon("grid") + "</div>" +
        '<div class="fact-value tabular">6</div>' +
        '<p class="fact-sub">5 registries current - 1 stale</p>' +
        '<div class="fact-foot">oauth_client - checked 09:42</div>' +
        "</article>" +
        '<article class="fact-tile">' +
        '<div class="fact-head"><span>Active sessions</span>' + icon("sessions") + "</div>" +
        '<div class="fact-value tabular">63</div>' +
        '<p class="fact-sub">41 browser - 22 agent clients</p>' +
        '<div class="fact-foot">session - checked 09:42</div>' +
        "</article>" +
        keyTile +
        '<article class="fact-tile">' +
        '<div class="fact-head"><span>Platform owners</span>' + icon("shield") + "</div>" +
        '<div class="fact-value tabular">2 / 3</div>' +
        '<p class="fact-sub">2 usable with MFA (invariant ok)</p>' +
        '<div class="meter"><div class="meter-fill meter-fill-68"></div></div>' +
        '<div class="fact-foot">noov_platform - checked 09:42</div>' +
        "</article>" +
        "</div>";

      const feed =
        '<aside class="card" aria-label="Recent activity">' +
        '<div class="card-head"><h2>' + icon("activity") + " Recent activity</h2>" + statusBadge("Live", "success") + "</div>" +
        '<ol class="feed-list">' +
        RECENT_AUDIT.map(function (ev) {
          const ic = ev.kind === "security" ? "shield" : ev.kind === "member" ? "userPlus" : ev.kind === "auth" ? "logIn" : ev.kind === "token" ? "key" : "boxes";
          return (
            '<li class="feed-row">' +
            '<span class="feed-icon feed-icon-' + ev.kind + '">' + icon(ic) + "</span>" +
            '<div class="feed-body">' +
            '<p class="feed-line"><strong>' + esc(ev.who) + "</strong> " + esc(ev.action) + ' <span class="mono">' + esc(ev.target) + "</span></p>" +
            '<div class="feed-meta"><span class="tabular">' + esc(ev.at) + "</span><span>" + esc(ev.org) + "</span></div>" +
            "</div></li>"
          );
        }).join("") +
        "</ol>" +
        '<div class="card-foot"><a href="' + esc(withTheme("system-settings.html?state=keys", theme)) + '">Inspect signing keys &amp; rotation requests</a></div>' +
        "</aside>";

      content = partialBanner + '<div class="overview-split">' + tiles + feed + "</div>";
    }

    return shell({
      file: "system-overview.html",
      state: state,
      theme: theme,
      scope: "system",
      activeNav: "overview",
      body: header + content,
    });
  }

  function renderSystemUsers(state, theme) {
    const showHeaderAction = state === "data" || state === "list-phone";
    const header =
      '<div class="page-header">' +
      "<div><h1>Users</h1><p class=\"page-desc\">Find users, memberships, app access and active sessions. Merges CONSOLE 2 pages 4 and 5 into one list-detail workspace.</p></div>" +
      (showHeaderAction ? '<div class="header-actions"><button type="button" class="btn btn-primary">' + icon("plus") + " Add user</button></div>" : "") +
      "</div>";

    let content = "";
    if (state === "loading") {
      content =
        '<div class="list-detail" data-phone-pane="list">' +
        '<div class="ld-list-pane">' + skeletonRows(6, true) + "</div>" +
        '<div class="ld-detail-pane"><div class="ld-detail-body">' +
        '<div class="skel skel-lg"></div><div class="skel skel-md"></div><div class="skel skel-full"></div><div class="skel skel-full"></div><div class="skel skel-full"></div>' +
        "</div></div></div>";
    } else if (state === "error") {
      content = queryErrorCard("Could not load users", "GET /v1/engine/users -> 503 Service Unavailable", withTheme("system-users.html?state=data", theme));
    } else if (state === "empty") {
      content = emptyStateCard("users", "No users yet", "Add a passwordless user account so they can sign in with an emailed code and be assigned to organizations.", "Add user", withTheme("system-users.html?state=data", theme), true);
    } else {
      const selected = USERS[0];
      const phonePane = state === "list-phone" ? "list" : "detail";
      const listPane =
        '<div class="ld-list-pane">' +
        '<div class="ld-search">' +
        '<div class="search-box">' + icon("search") + '<input class="input" type="search" aria-label="Search users" placeholder="Search name or email" value=""></div>' +
        '<div class="ld-filters">' +
        '<span class="chip chip-active">All (4)</span>' +
        '<span class="chip">Active (3)</span>' +
        '<span class="chip">Suspended (1)</span>' +
        "</div>" +
        "</div>" +
        '<ul class="ld-items" role="listbox" aria-label="Users">' +
        USERS.map(function (u, idx) {
          const isSel = idx === 0;
          const tone = u.status === "Active" ? "success" : "error";
          return (
            '<li><a class="ld-item' + (isSel ? " ld-item-selected" : "") + '" role="option" aria-selected="' + (isSel ? "true" : "false") + '" href="' + esc(withTheme("system-users.html?state=data", theme)) + '">' +
            '<div class="ld-item-top"><span class="ld-item-name truncate">' + esc(u.name) + "</span>" + statusBadge(u.status, tone) + "</div>" +
            '<span class="ld-item-email truncate">' + esc(u.email) + "</span>" +
            '<div class="ld-item-meta"><span>' + u.orgsCount + " org" + (u.orgsCount === 1 ? "" : "s") + " - " + esc(u.mfa) + '</span><span class="tabular">' + u.sessionsCount + " sess</span></div>" +
            "</a></li>"
          );
        }).join("") +
        "</ul>" +
        '<div class="ld-pager"><span class="tabular">1-4 of 4</span><span>Cursor page 1</span></div>' +
        "</div>";

      const detailPane =
        '<div class="ld-detail-pane">' +
        '<div class="phone-back-bar">' +
        '<a class="phone-back-link" href="' + esc(withTheme("system-users.html?state=list-phone", theme)) + '">' + icon("arrowLeft") + " Users</a>" +
        statusBadge(selected.status, "success") +
        "</div>" +
        '<div class="ld-detail-head">' +
        '<div class="ld-detail-title">' +
        '<span class="avatar">DA</span>' +
        '<div><h2>' + esc(selected.name) + '</h2><p class="ld-detail-sub">' + esc(selected.email) + " - Last sign-in " + esc(selected.lastSignIn) + "</p></div>" +
        "</div>" +
        '<div class="header-actions">' +
        '<button type="button" class="btn btn-sm">Remove Developer access</button>' +
        '<button type="button" class="btn btn-sm btn-danger">Suspend user</button>' +
        "</div>" +
        "</div>" +
        '<nav class="ld-tabs" aria-label="User detail sections">' +
        '<a class="ld-tab ld-tab-active" href="' + esc(withTheme("system-users.html?state=data", theme)) + '">Memberships (2)</a>' +
        '<a class="ld-tab" href="' + esc(withTheme("system-users.html?state=data", theme)) + '">App access (2)</a>' +
        '<a class="ld-tab" href="' + esc(withTheme("system-users.html?state=data", theme)) + '">Sessions (2)</a>' +
        '<a class="ld-tab" href="' + esc(withTheme("system-users.html?state=data", theme)) + '">Audit</a>' +
        "</nav>" +
        '<div class="ld-detail-body">' +
        '<div class="kpi-grid-3">' +
        '<div class="fact-tile"><div class="fact-head"><span>Status</span>' + statusBadge("Active", "success") + '</div><div class="fact-value">Active</div><div class="fact-foot">user table - 09:42</div></div>' +
        '<div class="fact-tile"><div class="fact-head"><span>MFA</span>' + icon("lock") + '</div><div class="fact-value">2 factors</div><div class="fact-foot">TOTP + Passkey</div></div>' +
        '<div class="fact-tile"><div class="fact-head"><span>Live sessions</span>' + icon("sessions") + '</div><div class="fact-value tabular">2</div><div class="fact-foot">Nexus, Warden grants</div></div>' +
        "</div>" +
        "<div>" +
        '<h3 class="section-heading">Organization memberships</h3>' +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-38">Organization</th><th class="col-24">Kind</th><th class="col-38">Role</th></tr></thead>' +
        "<tbody>" +
        selected.memberships.map(function (m) {
          return (
            "<tr><td><strong>" + esc(m.org) + "</strong></td>" +
            "<td>" + statusBadge(m.kind, m.kind === "platform" ? "info" : "neutral") + "</td>" +
            '<td><span class="mono">' + esc(m.role) + "</span></td></tr>"
          );
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        selected.memberships.map(function (m) {
          return '<div class="m-card"><div class="m-card-head"><strong>' + esc(m.org) + "</strong>" + statusBadge(m.kind, m.kind === "platform" ? "info" : "neutral") + '</div><p class="mono">' + esc(m.role) + "</p></div>";
        }).join("") +
        "</div>" +
        "</div>" +
        "</div>" +
        "<div>" +
        '<h3 class="section-heading">Active browser sessions</h3>' +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-26">Started</th><th class="col-30">Expires</th><th class="col-24">App grants</th><th class="col-20 th-right">Action</th></tr></thead>' +
        "<tbody>" +
        selected.sessions.map(function (s) {
          return (
            '<tr><td class="tabular">' + esc(s.started) + '</td><td class="tabular">' + esc(s.expires) + "</td><td>" + esc(s.apps) + '</td><td class="td-right"><button type="button" class="btn btn-sm">End session</button></td></tr>'
          );
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        selected.sessions.map(function (s) {
          return '<div class="m-card"><div class="m-card-head"><strong class="tabular">' + esc(s.started) + '</strong><button type="button" class="btn btn-sm">End session</button></div><dl class="m-dl"><dt>Expires</dt><dd class="tabular">' + esc(s.expires) + "</dd><dt>Apps</dt><dd>" + esc(s.apps) + "</dd></dl></div>";
        }).join("") +
        "</div>" +
        "</div>" +
        "</div>" +
        "</div>" +
        "</div>";

      content = '<div class="list-detail" data-phone-pane="' + phonePane + '">' + listPane + detailPane + "</div>";
    }

    return shell({
      file: "system-users.html",
      state: state,
      theme: theme,
      scope: "system",
      activeNav: "users",
      body: header + content,
    });
  }

  function renderSystemSettings(state, theme) {
    const isKeys = state === "keys" || state === "empty";
    const sectionLabel = isKeys ? "Signing keys & build" : "Security policy";
    const header =
      '<div class="page-header">' +
      "<div><h1>Settings</h1><p class=\"page-desc\">Security policy, signing keys, and runtime provenance. Merges CONSOLE 2 pages 10 and 11 into one sectioned workspace.</p></div>" +
      "</div>";

    const nav =
      '<nav class="settings-nav" aria-label="Settings sections">' +
      '<a class="settings-nav-item' + (!isKeys ? " active" : "") + '" href="' + esc(withTheme("system-settings.html?state=data", theme)) + '">' + icon("shield") + " Security policy</a>" +
      '<a class="settings-nav-item' + (isKeys ? " active" : "") + '" href="' + esc(withTheme("system-settings.html?state=keys", theme)) + '">' + icon("key") + " Signing keys</a>" +
      '<a class="settings-nav-item" href="' + esc(withTheme("system-settings.html?state=keys", theme)) + '">' + icon("server") + " Build &amp; runtime</a>" +
      '<a class="settings-nav-item" href="' + esc(withTheme("system-settings.html?state=keys", theme)) + '">' + icon("webhook") + " Webhooks &amp; sinks</a>" +
      '<a class="settings-nav-item danger" href="' + esc(withTheme("system-settings.html?state=data", theme)) + '">' + icon("lock") + " Break-glass</a>" +
      "</nav>";

    let pane = "";
    if (state === "loading") {
      pane = '<div class="settings-content">' + skeletonRows(4) + "</div>";
    } else if (state === "error") {
      pane = '<div class="settings-content">' + queryErrorCard("Could not load security settings", "GET /v1/engine/settings -> 503 Service Unavailable", withTheme("system-settings.html?state=data", theme)) + "</div>";
    } else if (state === "empty") {
      pane =
        '<div class="settings-content">' +
        '<div><h2>Signing keys</h2><p class="page-desc">Public metadata from signing_key and signing_key_rsa. Private material never leaves the server.</p></div>' +
        emptyStateCard("key", "No signing keys stored", "Tokens cannot be signed until a platform operator provisions a signing key via the migration CLI.", "Refresh", withTheme("system-settings.html?state=keys", theme), false) +
        "</div>";
    } else if (state === "keys") {
      pane =
        '<div class="settings-content">' +
        '<div class="page-header">' +
        '<div><h2>Signing keys &amp; rotation</h2><p class="page-desc">Console rotation requests write an audited pending row; operators publish keys with cli key rotate --requests.</p></div>' +
        '<div class="header-actions header-actions-row">' +
        '<select class="select" aria-label="Requested algorithm"><option>ES256</option><option>RS256</option></select>' +
        '<button type="button" class="btn btn-primary">Request rotation</button>' +
        "</div></div>" +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-12">Alg</th><th class="col-30">Key ID</th><th class="col-22">Not before</th><th class="col-12">Age</th><th class="col-24">Eligibility</th></tr></thead>' +
        "<tbody>" +
        SIGNING_KEYS.map(function (k) {
          return (
            "<tr><td><strong>" + esc(k.alg) + '</strong></td><td class="mono">' + esc(k.kid) + '</td><td class="tabular">' + esc(k.notBefore) + '</td><td class="tabular">' + esc(k.age) + "</td><td>" + statusBadge(k.status, k.tone) + "</td></tr>"
          );
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        SIGNING_KEYS.map(function (k) {
          return '<div class="m-card"><div class="m-card-head"><strong>' + esc(k.alg) + "</strong>" + statusBadge(k.status, k.tone) + '</div><dl class="m-dl"><dt>Key ID</dt><dd class="mono">' + esc(k.kid) + '</dd><dt>Not before</dt><dd class="tabular">' + esc(k.notBefore) + "</dd><dt>Age</dt><dd>" + esc(k.age) + "</dd></dl></div>";
        }).join("") +
        "</div>" +
        "</div>" +
        '<div><h3 class="section-heading">Rotation requests</h3>' +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-14">State</th><th class="col-10">Alg</th><th class="col-18">Requester</th><th class="col-22">Requested</th><th class="col-36">Result</th></tr></thead>' +
        "<tbody>" +
        ROTATION_REQUESTS.map(function (r) {
          return "<tr><td>" + statusBadge(r.state, r.tone) + "</td><td><strong>" + esc(r.alg) + '</strong></td><td class="mono">' + esc(r.requester) + '</td><td class="tabular">' + esc(r.requested) + "</td><td>" + esc(r.result) + "</td></tr>";
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        ROTATION_REQUESTS.map(function (r) {
          return '<div class="m-card"><div class="m-card-head">' + statusBadge(r.state, r.tone) + "<strong>" + esc(r.alg) + '</strong></div><dl class="m-dl"><dt>Requester</dt><dd class="mono">' + esc(r.requester) + "</dd><dt>Requested</dt><dd>" + esc(r.requested) + "</dd><dt>Result</dt><dd>" + esc(r.result) + "</dd></dl></div>";
        }).join("") +
        "</div>" +
        "</div></div>" +
        '<div><h3 class="section-heading">Build &amp; runtime</h3>' +
        '<dl class="meta-dl">' +
        '<dt>Image SHA</dt><dd class="mono">bfbf00a09f09db5c4c1f867e8a43f76ee9619002 (IMAGE_SHA env)</dd>' +
        "<dt>Migration version</dt><dd class=\"tabular\">3 (noov_schema_version)</dd>" +
        "<dt>Checked</dt><dd class=\"tabular\">08 Dec 2026, 09:42 WIB (database clock)</dd>" +
        "</dl></div>" +
        "</div>";
    } else {
      pane =
        '<div class="settings-content">' +
        '<div><h2>Security policy</h2><p class="page-desc">Configured and effective sign-in and token values (CONSOLE 6). Live edits require step-up confirmation.</p></div>' +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-31">Setting</th><th class="col-24">Configured</th><th class="col-24">Effective</th><th class="col-21">When it applies</th></tr></thead>' +
        "<tbody>" +
        SECURITY_SETTINGS.map(function (s) {
          return (
            "<tr>" +
            '<td><strong>' + esc(s.label) + '</strong><div class="mono member-email">' + esc(s.key) + '</div><p class="member-email">' + esc(s.note) + "</p>" +
            (s.editable ? '<div class="qs-error-actions"><a class="btn btn-sm" href="' + esc(withTheme("system-settings.html?state=dirty", theme)) + '">Edit domains</a></div>' : "") +
            "</td>" +
            "<td><div>" + esc(s.configured) + '</div><div class="member-email">Source: ' + esc(s.source) + "</div></td>" +
            "<td>" + esc(s.effective) + (state === "dirty" && s.editable ? " " + statusBadge("Pending", "warning") : "") + "</td>" +
            "<td>" + statusBadge(s.applies, s.appliesTone) + "</td>" +
            "</tr>"
          );
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        SECURITY_SETTINGS.map(function (s) {
          return (
            '<div class="m-card">' +
            '<div class="m-card-head"><div><strong>' + esc(s.label) + '</strong><div class="mono member-email">' + esc(s.key) + "</div></div>" + statusBadge(s.applies, s.appliesTone) + "</div>" +
            '<dl class="m-dl"><dt>Configured</dt><dd>' + esc(s.configured) + "</dd><dt>Effective</dt><dd>" + esc(s.effective) + "</dd><dt>Source</dt><dd>" + esc(s.source) + "</dd></dl>" +
            (s.editable ? '<a class="btn btn-sm" href="' + esc(withTheme("system-settings.html?state=dirty", theme)) + '">Edit domains</a>' : "") +
            "</div>"
          );
        }).join("") +
        "</div>" +
        "</div>" +
        '<p class="provenance-note">Read at 08 Dec 2026, 09:42 WIB. Environment, default and build values are read at startup; database values are read per request.</p>' +
        "</div>";
    }

    const saveBar = state === "dirty"
      ? '<div class="save-bar" role="status"><span>Unsaved changes to signin.sso_email_domains (step-up confirmation required on save)</span><div class="header-actions"><a class="btn btn-sm" href="' + esc(withTheme("system-settings.html?state=data", theme)) + '">Discard</a><button type="button" class="btn btn-sm btn-primary">Verify &amp; save</button></div></div>'
      : "";

    const body =
      header +
      '<div class="settings-shell">' +
      '<div class="settings-crumb"><span>System</span><span>/</span><strong>Settings</strong><span>/</span><span>' + esc(sectionLabel) + "</span></div>" +
      '<div class="settings-grid">' + nav + pane + "</div>" +
      saveBar +
      "</div>";

    return shell({
      file: "system-settings.html",
      state: state,
      theme: theme,
      scope: "system",
      activeNav: "settings",
      body: body,
    });
  }

  function renderOrgMembers(state, theme) {
    const isEmpty = state === "empty";
    const showHeaderAction = state === "data";
    const header =
      '<div class="page-header">' +
      '<div><h1>Members</h1><p class="page-desc">People in Nusantara Energi and their organization roles. Rebuilt on DataTable, FactTile, StatusBadge and QueryState.</p></div>' +
      (showHeaderAction ? '<div class="header-actions"><button type="button" class="btn btn-primary">' + icon("plus") + " Add member</button></div>" : "") +
      "</div>";

    const kpiStrip =
      '<div class="kpi-grid-3">' +
      '<article class="fact-tile"><div class="fact-head"><span>Members</span>' + icon("users") + '</div><div class="fact-value tabular">' + (isEmpty ? "0" : "4") + '</div><p class="fact-sub">' + (isEmpty ? "0 owners - 0 admins - 0 staff" : "1 owner - 1 admin - 2 staff") + '</p><div class="fact-foot">organization - checked 09:42</div></article>' +
      '<article class="fact-tile"><div class="fact-head"><span>Custom roles</span>' + icon("key") + '</div><div class="fact-value tabular">3</div><p class="fact-sub">dispatcher, auditor, field_ops</p><div class="fact-foot">organizationRole - checked 09:42</div></article>' +
      '<article class="fact-tile"><div class="fact-head"><span>Org ceiling</span>' + icon("shield") + '</div><div class="fact-value tabular">68%</div><div class="meter"><div class="meter-fill meter-fill-68"></div></div><div class="fact-foot">17 of 25 app permissions allowed</div></article>' +
      "</div>";

    let content = "";
    if (state === "loading") {
      content = kpiStrip + skeletonRows(4);
    } else if (state === "error") {
      content = queryErrorCard("Could not load members", "GET /api/auth/organization/get-full-organization?organizationId=nusantara -> 503 Service Unavailable", withTheme("org-members.html?state=data", theme));
    } else if (state === "empty") {
      content = kpiStrip + emptyStateCard("users", "No members yet", "Add someone with an existing account so their sign-in tokens include Nusantara Energi's roles and permissions.", "Add member", withTheme("org-members.html?state=data", theme), true);
    } else {
      content =
        kpiStrip +
        '<div class="dt-toolbar">' +
        '<div class="search-box dt-search">' + icon("search") + '<input class="input" type="search" aria-label="Filter members" placeholder="Filter by name or email" value=""></div>' +
        '<div class="dt-right">' +
        '<select class="select" aria-label="Filter by role"><option>All roles</option><option>owner</option><option>admin</option><option>dispatcher</option><option>member</option></select>' +
        '<select class="select" aria-label="Filter by status"><option>All statuses</option><option>Active</option><option>Suspended</option></select>' +
        "</div>" +
        "</div>" +
        '<div class="table-card">' +
        '<table class="dt">' +
        '<thead><tr><th class="col-34">Member</th><th class="col-26">Role</th><th class="col-14">Status</th><th class="col-12">Since</th><th class="col-14 th-right">Actions</th></tr></thead>' +
        "<tbody>" +
        ORG_MEMBERS.map(function (m) {
          return (
            "<tr>" +
            '<td><div class="member-cell"><span class="avatar avatar-neutral">' + esc(m.initials) + '</span><div class="member-meta"><div class="member-name truncate">' + esc(m.name) + (m.self ? " (you)" : "") + '</div><div class="member-email truncate">' + esc(m.email) + "</div></div></div></td>" +
            '<td><div class="mono">' + esc(m.role) + '</div><div class="member-email">' + esc(m.roleDesc) + "</div></td>" +
            "<td>" + statusBadge(m.status, m.statusTone) + "</td>" +
            '<td class="tabular">' + esc(m.since) + "</td>" +
            '<td class="td-right">' + (m.self ? '<span class="member-email">Owner</span>' : '<button type="button" class="btn btn-sm btn-ghost">Remove</button>') + "</td>" +
            "</tr>"
          );
        }).join("") +
        "</tbody></table>" +
        '<div class="mobile-cards">' +
        ORG_MEMBERS.map(function (m) {
          return (
            '<div class="m-card">' +
            '<div class="m-card-head"><div class="member-cell"><span class="avatar avatar-neutral">' + esc(m.initials) + '</span><div class="member-meta"><div class="member-name">' + esc(m.name) + (m.self ? " (you)" : "") + '</div><div class="member-email">' + esc(m.email) + "</div></div></div>" + statusBadge(m.status, m.statusTone) + "</div>" +
            '<dl class="m-dl"><dt>Role</dt><dd><span class="mono">' + esc(m.role) + "</span> - " + esc(m.roleDesc) + '</dd><dt>Since</dt><dd class="tabular">' + esc(m.since) + "</dd></dl>" +
            (!m.self ? '<div class="header-actions"><button type="button" class="btn btn-sm">Change role</button><button type="button" class="btn btn-sm btn-danger">Remove (hold)</button></div>' : "") +
            "</div>"
          );
        }).join("") +
        "</div>" +
        '<div class="dt-footer"><span class="tabular">1-4 of 4 members - sort: name asc</span><div class="dt-pager"><span>Page 1 / 1</span></div></div>' +
        "</div>";
    }

    return shell({
      file: "org-members.html",
      state: state,
      theme: theme,
      scope: "org",
      activeNav: "org-members",
      body: header + content,
    });
  }

  function render(pageName, searchStr) {
    const q = new URLSearchParams(searchStr || "");
    const theme = q.get("theme") === "dark" ? "dark" : "light";
    const allowed = STATES[pageName];
    const state = q.get("state") || (allowed ? allowed[0] : "data");
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.dataset.theme = theme;
    }
    if (pageName === "system-overview") return renderSystemOverview(state, theme);
    if (pageName === "system-users") return renderSystemUsers(state, theme);
    if (pageName === "system-settings") return renderSystemSettings(state, theme);
    if (pageName === "org-members") return renderOrgMembers(state, theme);
    return "";
  }

  if (typeof document !== "undefined") {
    const script = document.currentScript;
    const page = script && script.dataset ? script.dataset.page : "";
    const params = new URLSearchParams(location.search);
    const theme = params.get("theme") === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    if (page && page !== "index") {
      document.addEventListener("DOMContentLoaded", function () {
        const root = document.getElementById("app");
        if (root) root.innerHTML = render(page, location.search);
      });
    } else if (page === "index") {
      document.addEventListener("DOMContentLoaded", function () {
        const link = document.getElementById("theme-link");
        if (link && theme === "dark") {
          link.href = "index.html";
          link.textContent = "Light theme";
          document.querySelectorAll("a[href]").forEach(function (a) {
            const href = a.getAttribute("href") || "";
            if (/^(system-|org-).*\.html/.test(href) && href.indexOf("theme=dark") < 0) {
              a.setAttribute("href", withTheme(href, "dark"));
            }
          });
        }
      });
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { ICONS, STATES, SYSTEM_NAV, ORG_NAV, USERS, RECENT_AUDIT, SECURITY_SETTINGS, SIGNING_KEYS, ROTATION_REQUESTS, ORG_MEMBERS, render };
  }
})();
