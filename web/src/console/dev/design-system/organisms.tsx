import { useMemo, useRef, useState } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { toast } from "sonner"
import {
  Activity, ArrowDownToLine, ArrowUpToLine, Bell, Building2, Fuel, KeyRound, LogIn, MapPin, Settings2, ShieldAlert, ShieldCheck, Trash2,
  UserPlus, Users, Wifi, WifiOff,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Separator } from "@/components/ui/separator"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle,
} from "@/components/ui/card"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator, FieldSet, FieldLegend,
} from "@/components/ui/field"
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { Logo } from "../../logo"
import { Initials, Meter, Page, Spec, STATIONS, StatusBadge } from "./shared"

// ---------- settings page (organism) ----------

const SETTINGS_SECTIONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: "general", label: "General", icon: Building2 },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "danger", label: "Danger zone", icon: ShieldAlert },
]

export function SettingsPatternPage() {
  const [section, setSection] = useState("general")
  const [dirty, setDirty] = useState(false)
  const touch = () => setDirty(true)
  return (
    <Page title="Settings page" description="Section nav left, one form per section right, sticky save bar appears only when something changed."
      composes={["Breadcrumb", "Field", "Input", "Select", "Switch", "Separator", "Card", "Button", "Alert"]}>
      <Spec level="organism" title="Org settings — Nusantara">
        <div className="overflow-hidden rounded-lg border">
          <div className="border-b bg-muted/30 px-4 py-2.5">
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem><BreadcrumbPage className="text-muted-foreground">Orgs</BreadcrumbPage></BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem><BreadcrumbPage className="text-muted-foreground">Nusantara</BreadcrumbPage></BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem><BreadcrumbPage>Settings</BreadcrumbPage></BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>
          <div className="grid md:grid-cols-[12rem_1fr]">
            <nav className="flex gap-1 overflow-x-auto border-b p-2 md:flex-col md:border-r md:border-b-0" aria-label="Settings sections">
              {SETTINGS_SECTIONS.map((s) => (
                <button key={s.id} type="button" onClick={() => setSection(s.id)} aria-current={section === s.id ? "page" : undefined}
                  className={cn("flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm whitespace-nowrap transition-colors",
                    section === s.id ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    s.id === "danger" && "text-destructive hover:text-destructive")}>
                  <s.icon className="size-4" /> {s.label}
                </button>
              ))}
            </nav>
            <div className="min-h-[26rem] p-5">
              {section === "general" && (
                <FieldSet>
                  <FieldLegend>General</FieldLegend>
                  <FieldDescription>How Nusantara appears to members and in issued tokens.</FieldDescription>
                  <FieldGroup className="gap-4">
                    <Field>
                      <FieldLabel htmlFor="st-name">Display name</FieldLabel>
                      <Input id="st-name" defaultValue="Nusantara" onChange={touch} />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="st-slug">Slug</FieldLabel>
                      <Input id="st-slug" defaultValue="nusantara" readOnly className="bg-muted/50 font-mono" />
                      <FieldDescription>Used in the <span className="font-mono">org</span> claim. Immutable after creation.</FieldDescription>
                    </Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field>
                        <FieldLabel>Region</FieldLabel>
                        <Select defaultValue="id-jkt" onValueChange={touch}>
                          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="id-jkt">Indonesia · Jakarta</SelectItem>
                            <SelectItem value="id-sby">Indonesia · Surabaya</SelectItem>
                            <SelectItem value="sg">Singapore</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field>
                        <FieldLabel>Default member role</FieldLabel>
                        <Select defaultValue="member" onValueChange={touch}>
                          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="member">Member</SelectItem>
                            <SelectItem value="admin">Admin</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>
                  </FieldGroup>
                </FieldSet>
              )}
              {section === "security" && (
                <FieldSet>
                  <FieldLegend>Security</FieldLegend>
                  <FieldDescription>Applies to every Nusantara member at next sign-in.</FieldDescription>
                  <FieldGroup className="gap-0 divide-y rounded-lg border">
                    {[
                      { id: "mfa", t: "Require MFA for admins", d: "Budi and Sari must enrol before their next session.", on: true },
                      { id: "sso", t: "Allow Noovoleum staff SSO", d: "Raisal and Devi can sign in to Nusantara via staff SSO.", on: true },
                      { id: "pw", t: "Password sign-in", d: "Partner accounts only. Minimum 12 characters.", on: true },
                      { id: "ip", t: "Restrict to Indonesian IPs", d: "Blocks sign-in from outside ID. Station tablets unaffected.", on: false },
                    ].map((r) => (
                      <Field key={r.id} orientation="horizontal" className="p-3">
                        <FieldContent>
                          <FieldLabel htmlFor={`sec-${r.id}`}>{r.t}</FieldLabel>
                          <FieldDescription>{r.d}</FieldDescription>
                        </FieldContent>
                        <Switch id={`sec-${r.id}`} defaultChecked={r.on} onCheckedChange={touch} />
                      </Field>
                    ))}
                  </FieldGroup>
                  <Field>
                    <FieldLabel>Session lifetime</FieldLabel>
                    <Select defaultValue="12h" onValueChange={touch}>
                      <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {["1h", "12h", "24h", "7d", "30d"].map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                </FieldSet>
              )}
              {section === "notifications" && (
                <FieldSet>
                  <FieldLegend>Notifications</FieldLegend>
                  <FieldDescription>Where Nusantara admins hear about events. Email and Discord only.</FieldDescription>
                  <div className="overflow-hidden rounded-lg border">
                    <div className="grid grid-cols-[1fr_4rem_4rem] bg-muted/50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <span>Event</span><span className="text-center">Email</span><span className="text-center">Discord</span>
                    </div>
                    {["Station offline > 15 min", "Tank fill ≥ 90%", "New member joined", "Role changed", "Token revoked"].map((ev, i) => (
                      <div key={ev} className="grid grid-cols-[1fr_4rem_4rem] items-center border-t px-3 py-2 text-sm">
                        <span>{ev}</span>
                        <span className="flex justify-center"><Switch defaultChecked={i < 3} onCheckedChange={touch} aria-label={`${ev} email`} /></span>
                        <span className="flex justify-center"><Switch defaultChecked={i < 2} onCheckedChange={touch} aria-label={`${ev} Discord`} /></span>
                      </div>
                    ))}
                  </div>
                </FieldSet>
              )}
              {section === "danger" && (
                <div className="space-y-4">
                  <Alert variant="destructive">
                    <ShieldAlert className="size-4" />
                    <AlertTitle>Everything here is audited and irreversible</AlertTitle>
                    <AlertDescription>Owner role required. Raisal is the only owner of Nusantara.</AlertDescription>
                  </Alert>
                  {[
                    { t: "Rotate all member sessions", d: "Signs out 2 members and 3 station tablets.", b: "Rotate", v: "outline" as const },
                    { t: "Transfer ownership", d: "Move owner role from Raisal to another admin.", b: "Transfer", v: "outline" as const },
                    { t: "Delete organization", d: "Removes members, stations and OAuth clients.", b: "Delete org", v: "destructive" as const },
                  ].map((r) => (
                    <div key={r.t} className="flex items-center justify-between gap-4 rounded-lg border border-destructive/30 p-3">
                      <div>
                        <p className="text-sm font-medium">{r.t}</p>
                        <p className="text-xs text-muted-foreground">{r.d}</p>
                      </div>
                      <Button size="sm" variant={r.v}>{r.v === "destructive" && <Trash2 className="size-4" />}{r.b}</Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          {dirty && (
            <div className="flex items-center justify-between border-t bg-muted/40 px-4 py-2.5">
              <span className="text-sm text-muted-foreground">Unsaved changes</span>
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" onClick={() => setDirty(false)}>Discard</Button>
                <Button size="sm" onClick={() => { setDirty(false); toast.success("Settings saved", { description: "Nusantara · audit event org.update" }) }}>Save changes</Button>
              </div>
            </div>
          )}
        </div>
      </Spec>
    </Page>
  )
}

// ---------- list-detail split (organism) ----------

export function ListDetailPage() {
  const [selected, setSelected] = useState(STATIONS[0]!.id)
  const [q, setQ] = useState("")
  const list = STATIONS.filter((s) => `${s.id} ${s.name} ${s.city}`.toLowerCase().includes(q.toLowerCase()))
  const st = STATIONS.find((s) => s.id === selected) ?? STATIONS[0]!
  const online = st.status !== "Offline"
  return (
    <Page title="List-detail split" description="Scan on the left, act on the right. Selection is kept in state (in the console: the URL). On phones the detail replaces the list."
      composes={["Input", "ScrollArea", "Tabs", "Card", "Badge", "StatusBadge", "Meter", "Button", "Separator"]}>
      <Spec level="organism" title="Stations — list ⟷ detail">
        <div className="grid h-[32rem] overflow-hidden rounded-lg border md:grid-cols-[18rem_1fr]">
          <div className="flex min-h-0 flex-col border-r">
            <div className="border-b p-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter stations…" className="h-8" aria-label="Filter stations" />
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div role="listbox" aria-label="Stations">
                {list.map((s) => (
                  <button key={s.id} type="button" role="option" aria-selected={s.id === selected} onClick={() => setSelected(s.id)}
                    className={cn("flex w-full flex-col gap-0.5 border-b px-3 py-2.5 text-left transition-colors",
                      s.id === selected ? "bg-accent" : "hover:bg-accent/50")}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-medium">{s.id}</span>
                      <StatusBadge status={s.status} />
                    </span>
                    <span className="truncate text-sm">{s.name}</span>
                    <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      <MapPin className="size-3" /> {s.city} · {s.org}
                      <span className="ml-auto tabular-nums">{s.fill}%</span>
                    </span>
                  </button>
                ))}
                {list.length === 0 && <p className="p-4 text-center text-xs text-muted-foreground">No stations match.</p>}
              </div>
            </ScrollArea>
          </div>
          <div className="flex min-h-0 flex-col">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
              <div>
                <p className="font-mono text-xs text-muted-foreground">{st.id}</p>
                <h3 className="text-lg font-semibold">{st.name}</h3>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {online ? <Wifi className="size-3 text-positive" /> : <WifiOff className="size-3 text-destructive" />}
                  last seen {st.lastSeen} · {st.city} · {st.org}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline">Schedule pickup</Button>
                <Button size="icon" variant="ghost" className="size-8" aria-label="Station settings"><Settings2 className="size-4" /></Button>
              </div>
            </div>
            <Tabs defaultValue="overview" className="min-h-0 flex-1 p-4">
              <TabsList>
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="access">Access</TabsTrigger>
                <TabsTrigger value="events">Events</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    { l: "Tank fill", v: `${st.fill}%` },
                    { l: "Stored UCO", v: `${st.litres.toLocaleString("en-US")} L` },
                    { l: "Status", v: st.status },
                  ].map((k) => (
                    <Card key={k.l} className="gap-1 py-3">
                      <CardHeader className="px-3"><CardDescription>{k.l}</CardDescription></CardHeader>
                      <CardContent className="px-3 text-xl font-bold tabular-nums">{k.v}</CardContent>
                    </Card>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs"><span>Capacity</span><span className="tabular-nums text-muted-foreground">{st.litres} / 1,500 L</span></div>
                  <Meter value={st.fill} className={st.fill >= 90 ? "bg-destructive" : st.fill >= 75 ? "bg-warning" : "bg-positive"} />
                </div>
              </TabsContent>
              <TabsContent value="access" className="space-y-2">
                {[{ n: "Budi Santoso", r: "operator" }, { n: "Sari Wulandari", r: "viewer" }].map((m) => (
                  <div key={m.n} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <Initials name={m.n} /> {m.n}
                    <Badge variant="outline" className="ml-auto">{m.r}</Badge>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">Tablet client <span className="font-mono">tablet_{st.id.toLowerCase()}</span> · scope nexus:box</p>
              </TabsContent>
              <TabsContent value="events" className="space-y-1.5 font-mono text-xs text-muted-foreground">
                <p>2026-11-17 09:12 fill {st.fill}% reported</p>
                <p>2026-11-17 08:40 tablet session refreshed</p>
                <p>2026-11-16 17:05 pickup completed · 380 L</p>
              </TabsContent>
            </Tabs>
          </div>
        </div>
      </Spec>
    </Page>
  )
}

// ---------- activity / audit feed (organism) ----------

type AuditKind = "auth" | "member" | "security" | "station" | "token"

const AUDIT: { id: string; who: string; kind: AuditKind; action: string; target: string; org: string; at: string; day: string; ip?: string }[] = [
  { id: "ev_9", who: "Raisal Wardana", kind: "security", action: "rotated signing key", target: "kid 2026-11", org: "Noovoleum", at: "09:41", day: "Today" },
  { id: "ev_8", who: "Devi Anggraini", kind: "member", action: "invited", target: "budi@nusantara.test as member", org: "Nusantara", at: "09:12", day: "Today" },
  { id: "ev_7", who: "Budi Santoso", kind: "auth", action: "signed in", target: "password · MFA ok", org: "Nusantara", at: "08:58", day: "Today", ip: "36.72.14.9" },
  { id: "ev_6", who: "system", kind: "station", action: "marked offline", target: "SW-BL-00056", org: "Noovoleum", at: "08:30", day: "Today" },
  { id: "ev_5", who: "Sari Wulandari", kind: "auth", action: "failed sign-in ×3", target: "wrong password", org: "Nusantara", at: "07:02", day: "Today", ip: "114.124.3.77" },
  { id: "ev_4", who: "Devi Anggraini", kind: "token", action: "revoked token", target: "nexus ingest", org: "Noovoleum", at: "18:20", day: "Yesterday" },
  { id: "ev_3", who: "Raisal Wardana", kind: "member", action: "changed role", target: "Devi → admin", org: "Noovoleum", at: "16:45", day: "Yesterday" },
  { id: "ev_2", who: "system", kind: "station", action: "tank fill 96%", target: "SW-JK-00419", org: "Noovoleum", at: "11:03", day: "Yesterday" },
]

const KIND: Record<AuditKind, { icon: LucideIcon; cls: string }> = {
  auth: { icon: LogIn, cls: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  member: { icon: UserPlus, cls: "bg-violet-500/15 text-violet-700 dark:text-violet-300" },
  security: { icon: ShieldCheck, cls: "bg-primary/15 text-primary" },
  station: { icon: Fuel, cls: "bg-warning/20 text-foreground" },
  token: { icon: KeyRound, cls: "bg-destructive/15 text-destructive" },
}

// 500-event fixture for the virtualized feed: deterministic (index-seeded), newest first,
// one event every ~17 min back from Today 09:41 — about six days of history.
const FEED_ACTORS = ["Raisal Wardana", "Devi Anggraini", "Budi Santoso", "Sari Wulandari"] as const
const FEED_STATIONS = ["SW-JK-00412", "SW-JK-00419", "SW-BD-00118", "SW-SB-00731", "SW-BL-00056", "SW-MD-00290"] as const
const FEED_TEMPLATES: { kind: AuditKind; action: string; target: (n: number) => string; ip?: boolean }[] = [
  { kind: "auth", action: "signed in", target: () => "password · MFA ok", ip: true },
  { kind: "auth", action: "signed in", target: () => "Authentik SSO", ip: true },
  { kind: "auth", action: "failed sign-in", target: (n) => `wrong password ×${(n % 3) + 1}`, ip: true },
  { kind: "station", action: "tank fill", target: (n) => `${FEED_STATIONS[n % 6]} · ${60 + (n % 39)}%` },
  { kind: "station", action: "heartbeat lost", target: (n) => `${FEED_STATIONS[(n + 2) % 6]}` },
  { kind: "member", action: "invited", target: (n) => `${["budi", "sari", "ops", "finance"][n % 4]}@nusantara.test as member` },
  { kind: "member", action: "changed role", target: (n) => `${["Devi → admin", "Budi → member", "Sari → admin"][n % 3]}` },
  { kind: "token", action: "issued token", target: (n) => `nv_demo_${(n * 7919).toString(36).slice(-6)} · nexus ingest` },
  { kind: "token", action: "revoked token", target: (n) => `nv_demo_${(n * 104729).toString(36).slice(-6)}` },
  { kind: "security", action: "rotated signing key", target: (n) => `kid 2026-11-${String(17 - (n % 6)).padStart(2, "0")}` },
]
const FEED_BASE = Date.UTC(2026, 10, 17, 9, 41)
const FEED: (typeof AUDIT)[number][] = Array.from({ length: 500 }, (_, i) => {
  const h = (i * 2654435761) >>> 0 // Knuth multiplicative hash — stable pseudo-random per row
  const tpl = FEED_TEMPLATES[h % FEED_TEMPLATES.length]!
  const when = new Date(FEED_BASE - (i * 17 + (h % 11)) * 60_000)
  const daysAgo = Math.floor((Date.UTC(2026, 10, 17) - Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate())) / 86_400_000)
  const who = tpl.kind === "station" ? "system" : FEED_ACTORS[h % 4]!
  return {
    id: `ev_${String(500 - i).padStart(3, "0")}`,
    who,
    kind: tpl.kind,
    action: tpl.action,
    target: tpl.target(h >>> 4),
    org: h % 3 === 0 ? "Nusantara" : "Noovoleum",
    at: when.toISOString().slice(11, 16),
    day: daysAgo === 0 ? "Today" : daysAgo === 1 ? "Yesterday"
      : when.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }),
    ip: tpl.ip ? `${36 + (h % 80)}.${h % 255}.${(h >>> 8) % 255}.${(h >>> 16) % 255}` : undefined,
  }
})

const FEED_ROW_PX = 52

export function ActivityFeedPage() {
  const [kind, setKind] = useState<AuditKind | "all">("all")
  const rows = useMemo(() => FEED.filter((e) => kind === "all" || e.kind === kind), [kind])
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FEED_ROW_PX,
    overscan: 8,
    getItemKey: (i) => rows[i]?.id ?? i,
  })
  const items = virtualizer.getVirtualItems()
  const firstVisible = items[0] ? rows[items[0].index] : undefined
  return (
    <Page title="Activity / audit feed" description="Timeline rows: actor, verb, target, org, time. Icon color = event kind. Every row is attributable — system actions say 'system'. 500 events virtualized with TanStack Virtual — only the visible rows mount. · organism"
      composes={["useVirtualizer", "Tabs", "Avatar", "Badge", "Separator", "Button"]}>
      <div className="grid gap-6 xl:grid-cols-[1fr_18rem]">
        <Spec level="organism" title="Audit feed — 500 rows, virtualized, filter by kind">
          <div className="rounded-lg border">
            <div className="flex flex-wrap items-center gap-2 border-b p-2">
              <Tabs value={kind} onValueChange={(v) => { setKind(v as AuditKind | "all"); scrollRef.current?.scrollTo({ top: 0 }) }}>
                <TabsList>
                  {(["all", "auth", "member", "security", "station", "token"] as const).map((k) => (
                    <TabsTrigger key={k} value={k} className="capitalize">{k}</TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                <span className="font-medium text-foreground">{rows.length}</span> of {FEED.length} events
              </span>
            </div>
            <div className="flex items-center gap-2 border-b bg-muted/30 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span>{firstVisible?.day ?? "—"}</span>
              <span className="ml-auto font-mono font-normal normal-case tracking-normal tabular-nums">
                rows {items[0] ? items[0].index + 1 : 0}–{items.length ? items[items.length - 1]!.index + 1 : 0} · {items.length} mounted
              </span>
            </div>
            <div ref={scrollRef} className="h-[26rem] overflow-auto">
              {rows.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">No {kind} events in this window.</p>
              ) : (
                <ol className="relative" style={{ height: virtualizer.getTotalSize() }}>
                  {items.map((v) => {
                    const e = rows[v.index]!
                    const k = KIND[e.kind]
                    const dayStart = v.index === 0 || rows[v.index - 1]?.day !== e.day
                    return (
                      <li key={v.key} className="absolute inset-x-0 top-0 flex items-center gap-3 px-4"
                        style={{ height: FEED_ROW_PX, transform: `translateY(${v.start}px)` }}>
                        <span className="absolute top-0 bottom-0 left-[31px] w-px bg-border" aria-hidden />
                        <span className={cn("z-10 grid size-8 shrink-0 place-items-center rounded-full", k.cls)}><k.icon className="size-4" /></span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">
                            <span className="font-medium">{e.who}</span> {e.action}{" "}
                            <span className={cn(/^(SW-|nv_demo_)/.test(e.target) ? "font-mono text-xs" : "", "text-foreground/80")}>{e.target}</span>
                          </p>
                          <p className="mt-0.5 flex items-center gap-x-2 truncate text-xs text-muted-foreground">
                            <span className="tabular-nums">{e.at}</span>
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">{e.org}</Badge>
                            {e.ip && <span className="font-mono">{e.ip}</span>}
                          </p>
                        </div>
                        {dayStart && <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px]">{e.day}</Badge>}
                        <span className="w-12 shrink-0 text-right font-mono text-[10px] text-muted-foreground">{e.id}</span>
                      </li>
                    )
                  })}
                </ol>
              )}
            </div>
            <div className="flex items-center justify-center gap-2 border-t p-2">
              <Button size="sm" variant="ghost" disabled={!rows.length} onClick={() => virtualizer.scrollToIndex(0)}>
                <ArrowUpToLine className="mr-2 size-3.5" /> Newest
              </Button>
              <Button size="sm" variant="ghost" disabled={!rows.length} onClick={() => virtualizer.scrollToIndex(rows.length - 1, { align: "end" })}>
                <ArrowDownToLine className="mr-2 size-3.5" /> Oldest
              </Button>
            </div>
          </div>
        </Spec>

        <Spec level="organism" title="Compact — dashboard sidebar">
          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle className="flex items-center gap-2 text-sm"><Activity className="size-4" /> Recent activity</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 px-4">
              {AUDIT.slice(0, 5).map((e) => (
                <div key={e.id} className="flex items-start gap-2.5">
                  <Avatar size="sm"><AvatarFallback className="text-[9px]">{e.who === "system" ? "SY" : e.who.split(" ").map((p) => p[0]).join("")}</AvatarFallback></Avatar>
                  <p className="min-w-0 text-xs leading-snug">
                    <span className="font-medium">{e.who.split(" ")[0]}</span> {e.action}
                    <span className="block text-muted-foreground">{e.at} · {e.org}</span>
                  </p>
                </div>
              ))}
            </CardContent>
            <Separator />
            <CardFooter className="px-4"><Button variant="link" size="xs" className="px-0">View full audit log →</Button></CardFooter>
          </Card>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- sign-in specimen (organism) ----------

export function SignInSpecimenPage() {
  const [variant, setVariant] = useState<"sso" | "partner" | "error" | "oauth">("sso")
  const [busy, setBusy] = useState(false)
  const sso = variant !== "partner"
  return (
    <Page title="Sign-in page" description="Specimen of the console's own sign-in (login-03 block, console/sign-in.tsx) — same primitives and classes, wired to nothing. Switch the scenario to see each state."
      composes={["Logo", "Card", "Field", "FieldSeparator", "Input", "Button", "Alert"]}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Scenario</span>
          {([
            ["sso", "Staff SSO on"],
            ["partner", "Partner only"],
            ["error", "Error"],
            ["oauth", "OAuth redirect"],
          ] as const).map(([v, l]) => (
            <Button key={v} size="sm" variant={variant === v ? "default" : "outline"} onClick={() => { setVariant(v); setBusy(false) }}>{l}</Button>
          ))}
        </div>
        <Spec level="organism" title={`Sign-in — ${variant}`}>
          <div className="flex min-h-[36rem] flex-col items-center justify-center gap-6 rounded-lg border bg-background p-6 md:p-10">
            <div className="flex w-full max-w-sm flex-col gap-6">
              <span className="flex items-center gap-2 self-center font-heading font-semibold">
                <Logo /> noovoleum
              </span>
              <Card className="bg-card">
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Sign in</CardTitle>
                  <CardDescription>{variant === "oauth" ? "Continue to Nexus — the Noovoleum app that sent you here" : "Noovoleum and partner accounts"}</CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={(e) => { e.preventDefault(); setBusy(true); setTimeout(() => setBusy(false), 1200) }}>
                    <FieldGroup>
                      {sso && (
                        <>
                          <Field>
                            <Button variant="outline" type="button" disabled={busy}>
                              <ShieldCheck /> Noovoleum staff SSO
                            </Button>
                          </Field>
                          <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">Partner account</FieldSeparator>
                        </>
                      )}
                      <Field>
                        <FieldLabel htmlFor="spec-email">Email</FieldLabel>
                        <Input id="spec-email" type="email" placeholder="you@company.com" defaultValue={variant === "error" ? "sari@nusantara.test" : ""} />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="spec-pass">Password</FieldLabel>
                        <Input id="spec-pass" type="password" defaultValue={variant === "error" ? "wrong-password" : ""} />
                      </Field>
                      {variant === "error" && (
                        <Alert variant="destructive"><AlertDescription>Invalid email or password</AlertDescription></Alert>
                      )}
                      <Field>
                        <Button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
                        <FieldDescription className="text-center">No self sign-up. Your org admin invites you.</FieldDescription>
                      </Field>
                    </FieldGroup>
                  </form>
                </CardContent>
              </Card>
              <FieldDescription className="px-6 text-center">
                Developers: <a href="/docs">API and integration guide</a>
              </FieldDescription>
            </div>
          </div>
        </Spec>
        <div className="grid gap-3 text-xs text-muted-foreground sm:grid-cols-3">
          <div className="flex items-start gap-2 rounded-md border p-3"><Users className="mt-0.5 size-3.5 shrink-0" /> No self sign-up — accounts exist only through an org invite.</div>
          <div className="flex items-start gap-2 rounded-md border p-3"><KeyRound className="mt-0.5 size-3.5 shrink-0" /> Password min 12 chars; errors stay generic (no account enumeration).</div>
          <div className="flex items-start gap-2 rounded-md border p-3"><ShieldCheck className="mt-0.5 size-3.5 shrink-0" /> Staff SSO button only renders when the server advertises it in /meta.</div>
        </div>
      </div>
    </Page>
  )
}
