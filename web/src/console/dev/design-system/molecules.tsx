import { useState } from "react"
import type { FormEvent, MouseEvent as ReactMouseEvent } from "react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger, Badge, Button, Card, CardAction, CardContent,
  CardDescription, CardFooter, CardHeader, CardTitle, Checkbox, EmptyState, Field, FieldDescription, FieldError,
  FieldGroup, FieldLabel, Input, Label, Pagination, PaginationContent, PaginationEllipsis, PaginationItem,
  PaginationLink, PaginationNext, PaginationPrevious, Popover, PopoverContent, PopoverDescription, PopoverHeader,
  Person, PopoverTitle, PopoverTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Separator, cn, toast,
} from "@noovoleum/ui"
import {
  Building2, Fuel, Inbox, Loader2, Minus, Plus, Search, SearchX, ServerCrash, ShieldCheck, Trash2,
  TrendingDown, TrendingUp, Undo2, UserPlus, Users, X,
} from "lucide-react"
import { ConfirmButton } from "../../confirm"
import { Kbd, MEMBERS, Page, Panel, Spec, STATIONS, StatusBadge } from "./shared"

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// ---------- stat cards (molecule) ----------

type Trend = "up" | "down" | "flat"

const STATS: {
  title: string; value: string; unit?: string; delta: string; trend: Trend; good: boolean; note: string; bars: number[]
}[] = [
  { title: "UCO collected", value: "18,420", unit: "L", delta: "+12.4%", trend: "up", good: true, note: "vs last 7 days", bars: [42, 48, 45, 60, 58, 71, 80, 76, 88, 92, 85, 96] },
  { title: "Failed sign-ins", value: "37", delta: "+58%", trend: "up", good: false, note: "SW-MD-00290 retries ×22", bars: [8, 6, 9, 7, 12, 10, 18, 14, 22, 30, 26, 37] },
  { title: "Avg. pickup lag", value: "3.1", unit: "h", delta: "−0.6h", trend: "down", good: true, note: "Nusantara fleet", bars: [90, 86, 80, 82, 74, 70, 66, 64, 60, 58, 55, 52] },
  { title: "Active members", value: "86", delta: "±0", trend: "flat", good: true, note: "9 admins · 77 members", bars: [70, 72, 71, 70, 72, 71, 70, 72, 71, 70, 71, 71] },
]

function TrendChip({ trend, good, delta }: { trend: Trend; good: boolean; delta: string }) {
  const Icon = trend === "up" ? TrendingUp : trend === "down" ? TrendingDown : Minus
  const cls = trend === "flat"
    ? "bg-muted text-muted-foreground"
    : good ? "bg-positive/15 text-positive" : "bg-destructive/15 text-destructive"
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums", cls)}>
      <Icon className="size-3" /> {delta}
    </span>
  )
}

function Bars({ values, className }: { values: number[]; className: string }) {
  const max = Math.max(...values)
  return (
    <div className="flex h-10 items-end gap-0.5" aria-hidden>
      {values.map((v, i) => (
        <div key={i} className={cn("flex-1 rounded-sm", i === values.length - 1 ? className : `${className} opacity-40`)}
          style={{ height: `${Math.max(6, (v / max) * 100)}%` }} />
      ))}
    </div>
  )
}

export function StatCardsPage() {
  return (
    <Page title="Stat cards" description="Number first, then direction, then context. Trend color encodes good/bad, not up/down — failed sign-ins going up is red."
      composes={["Card", "CardAction", "Badge", "Button", "Separator"]}>
      <div className="space-y-6">
        <Spec level="molecule" title="Trend + sparkline bars (up good · up bad · down good · flat)">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {STATS.map((s) => (
              <Card key={s.title} className="gap-3 py-4">
                <CardHeader className="px-4">
                  <CardDescription>{s.title}</CardDescription>
                  <CardAction><TrendChip trend={s.trend} good={s.good} delta={s.delta} /></CardAction>
                </CardHeader>
                <CardContent className="space-y-3 px-4">
                  <p className="text-3xl font-bold tabular-nums">{s.value}{s.unit && <span className="ml-1 text-base font-medium text-muted-foreground">{s.unit}</span>}</p>
                  <Bars values={s.bars} className={s.trend === "flat" ? "bg-muted-foreground" : s.good ? "bg-positive" : "bg-destructive"} />
                  <p className="text-xs text-muted-foreground">{s.note}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </Spec>

        <div className="grid gap-4 lg:grid-cols-3">
          <Spec level="molecule" title="Compact — inline KPI strip">
            <Card className="py-0">
              <div className="grid grid-cols-3 divide-x">
                {[{ l: "Orgs", v: "14", d: "+2" }, { l: "Stations", v: "56", d: "+5" }, { l: "Alerts", v: "3", d: "−1" }].map((k) => (
                  <div key={k.l} className="p-3">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">{k.l}</p>
                    <p className="text-xl font-bold tabular-nums">{k.v} <span className="text-xs font-medium text-positive">{k.d}</span></p>
                  </div>
                ))}
              </div>
            </Card>
          </Spec>

          <Spec level="molecule" title="With target meter">
            <Card className="gap-3 py-4">
              <CardHeader className="px-4">
                <CardTitle className="text-sm">Monthly UCO target</CardTitle>
                <CardAction><Badge variant="outline">Nov 2026</Badge></CardAction>
              </CardHeader>
              <CardContent className="space-y-2 px-4">
                <p className="text-2xl font-bold tabular-nums">61,280 <span className="text-sm font-medium text-muted-foreground">/ 80,000 L</span></p>
                <div className="h-2 rounded-full bg-muted"><div className="h-2 rounded-full bg-primary" style={{ width: "77%" }} /></div>
                <p className="text-xs text-muted-foreground">77% · 13 days left · pace OK</p>
              </CardContent>
            </Card>
          </Spec>

          <Spec level="molecule" title="Alerting — with action footer">
            <Card className="gap-3 border-destructive/30 py-4">
              <CardHeader className="px-4">
                <CardTitle className="flex items-center gap-2 text-sm text-destructive"><ServerCrash className="size-4" /> Stations offline</CardTitle>
                <CardAction><StatusBadge status="Critical" /></CardAction>
              </CardHeader>
              <CardContent className="px-4">
                <p className="text-2xl font-bold tabular-nums text-destructive">2</p>
                <p className="font-mono text-xs text-muted-foreground">SW-BL-00056 · SW-MD-00290</p>
              </CardContent>
              <Separator />
              <CardFooter className="gap-2 px-4">
                <Button size="xs" variant="outline">Open incidents</Button>
                <Button size="xs" variant="ghost">Snooze 1h</Button>
              </CardFooter>
            </Card>
          </Spec>
        </div>
      </div>
    </Page>
  )
}

// ---------- form patterns (molecule) ----------

type InviteErrors = Partial<Record<"email" | "role" | "org", string>>

function validateInvite(email: string, role: string, org: string): InviteErrors {
  const e: InviteErrors = {}
  if (!email) e.email = "Email is required."
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) e.email = "Must be a valid email address."
  else if (MEMBERS.some((m) => m.email === email.toLowerCase())) e.email = "Already a member of this org."
  if (!role) e.role = "Pick a role."
  if (!org) e.org = "Pick an org."
  return e
}

function InviteForm() {
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("")
  const [org, setOrg] = useState("")
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const errors: InviteErrors = touched ? validateInvite(email, role, org) : {}

  const submit = async (ev: FormEvent) => {
    ev.preventDefault()
    setTouched(true)
    if (Object.keys(validateInvite(email, role, org)).length) return
    setBusy(true)
    await wait(1100)
    setBusy(false)
    toast.success("Invite sent", { description: `${email} → ${org} as ${role}. Link expires in 72h.` })
    setEmail(""); setRole(""); setOrg(""); setTouched(false)
  }

  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup className="gap-4">
        <Field data-invalid={!!errors.email}>
          <FieldLabel htmlFor="inv-email">Email</FieldLabel>
          <Input id="inv-email" type="email" placeholder="budi@nusantara.test" value={email} aria-invalid={!!errors.email}
            onChange={(e) => setEmail(e.target.value)} />
          {errors.email ? <FieldError>{errors.email}</FieldError> : <FieldDescription>Try ari@staff.example to see the duplicate check.</FieldDescription>}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={!!errors.org}>
            <FieldLabel>Org</FieldLabel>
            <Select value={org} onValueChange={setOrg}>
              <SelectTrigger aria-invalid={!!errors.org} className="w-full"><SelectValue placeholder="Select org…" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="Noovoleum">Noovoleum</SelectItem>
                <SelectItem value="Nusantara">Nusantara</SelectItem>
              </SelectContent>
            </Select>
            <FieldError>{errors.org}</FieldError>
          </Field>
          <Field data-invalid={!!errors.role}>
            <FieldLabel>Role</FieldLabel>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger aria-invalid={!!errors.role} className="w-full"><SelectValue placeholder="Select role…" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="member">Member</SelectItem>
              </SelectContent>
            </Select>
            <FieldError>{errors.role}</FieldError>
          </Field>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => { setEmail(""); setRole(""); setOrg(""); setTouched(false) }}>Reset</Button>
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <UserPlus className="size-4" />}
            {busy ? "Sending…" : "Send invite"}
          </Button>
        </div>
      </FieldGroup>
    </form>
  )
}

function LoginForm() {
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const submit = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault()
    const f = new FormData(ev.currentTarget)
    setBusy(true); setError(undefined)
    await wait(900)
    setBusy(false)
    if (String(f.get("password")).length < 12) setError("Invalid email or password.")
    else toast.success("Signed in", { description: `Welcome back, ${String(f.get("email"))}` })
  }
  return (
    <form onSubmit={submit}>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="lf-email">Email</FieldLabel>
          <Input id="lf-email" name="email" type="email" defaultValue="dina@staff.example" required />
        </Field>
        <Field>
          <div className="flex items-center justify-between">
            <FieldLabel htmlFor="lf-pass">Password</FieldLabel>
            <a href="#form-patterns" className="text-xs text-muted-foreground underline-offset-4 hover:underline">Forgot?</a>
          </div>
          <Input id="lf-pass" name="password" type="password" defaultValue="short" required />
          <FieldDescription>Under 12 chars fails — shows the error state.</FieldDescription>
        </Field>
        <div className="flex items-center gap-2">
          <Checkbox id="lf-remember" defaultChecked />
          <Label htmlFor="lf-remember" className="text-sm font-normal">Keep me signed in for 30 days</Label>
        </div>
        {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" />}{busy ? "Signing in…" : "Sign in"}</Button>
      </FieldGroup>
    </form>
  )
}

function FilterToolbar() {
  const [q, setQ] = useState("")
  const [org, setOrg] = useState("all")
  const [status, setStatus] = useState("all")
  const rows = STATIONS.filter((s) =>
    (org === "all" || s.org === org) &&
    (status === "all" || s.status === status) &&
    `${s.id} ${s.name} ${s.city}`.toLowerCase().includes(q.toLowerCase()))
  const chips = [
    org !== "all" && { k: "org", label: `org: ${org}`, clear: () => setOrg("all") },
    status !== "all" && { k: "status", label: `status: ${status}`, clear: () => setStatus("all") },
    q && { k: "q", label: `"${q}"`, clear: () => setQ("") },
  ].filter((c): c is { k: string; label: string; clear: () => void } => !!c)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Station id, name, city…" className="h-8 pl-8 pr-10" aria-label="Filter stations" />
          <Kbd className="absolute right-2 top-1.5">/</Kbd>
        </div>
        <Select value={org} onValueChange={setOrg}>
          <SelectTrigger size="sm" className="w-36"><Building2 className="size-3.5" /><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All orgs</SelectItem>
            <SelectItem value="Noovoleum">Noovoleum</SelectItem>
            <SelectItem value="Nusantara">Nusantara</SelectItem>
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger size="sm" className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any status</SelectItem>
            {["Running", "Warning", "Maintenance", "Error", "Offline"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" className="ml-auto"><Plus className="size-4" /> Register station</Button>
      </div>
      <div className="flex min-h-6 flex-wrap items-center gap-1.5">
        <span className="text-xs tabular-nums text-muted-foreground">{rows.length} of {STATIONS.length}</span>
        {chips.map((c) => (
          <Badge key={c.k} variant="secondary" className="gap-1 pr-1">
            {c.label}
            <button type="button" onClick={c.clear} aria-label={`Clear ${c.k} filter`} className="rounded-sm hover:bg-background/60"><X className="size-3" /></button>
          </Badge>
        ))}
        {chips.length > 1 && <Button variant="link" size="xs" onClick={() => { setQ(""); setOrg("all"); setStatus("all") }}>Clear all</Button>}
      </div>
      <div className="divide-y rounded-md border">
        {rows.length === 0 ? (
          <p className="p-4 text-center text-sm text-muted-foreground">No stations match these filters.</p>
        ) : rows.map((s) => (
          <div key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <Fuel className="size-4 text-muted-foreground" />
            <span className="font-mono text-xs">{s.id}</span>
            <span className="truncate">{s.name}</span>
            <span className="hidden text-xs text-muted-foreground sm:inline">{s.city} · {s.org}</span>
            <span className="ml-auto"><StatusBadge status={s.status} /></span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function FormPatternsPage() {
  return (
    <Page title="Form patterns" description="Validate on submit, then live. Errors sit under the field, never in a toast. Submit button owns the busy state."
      composes={["Field", "Input", "Select", "Checkbox", "Button", "Badge", "Kbd", "Card"]}>
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="molecule" title="Login form">
          <Card className="py-5"><CardContent className="px-5"><LoginForm /></CardContent></Card>
        </Spec>
        <Spec level="molecule" title="Invite member — submit → validate → live errors → toast">
          <Card className="py-5"><CardContent className="px-5"><InviteForm /></CardContent></Card>
        </Spec>
        <Spec level="molecule" title="Search-filter toolbar — filters really apply" className="lg:col-span-2">
          <FilterToolbar />
        </Spec>
      </div>
    </Page>
  )
}

// ---------- confirmation recipes (molecule) ----------

function PopoverConfirm() {
  const [open, setOpen] = useState(false)
  const [revoked, setRevoked] = useState(false)
  return (
    <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
      <div>
        <p className="font-mono text-xs">nv_demo_…-token</p>
        <p className="text-xs text-muted-foreground">Nexus ingest · created by Devi · last used 2 min ago</p>
      </div>
      {revoked ? (
        <Button size="xs" variant="ghost" onClick={() => setRevoked(false)}><Undo2 className="size-3" /> Restore (demo)</Button>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild><Button size="xs" variant="outline">Revoke</Button></PopoverTrigger>
          <PopoverContent align="end" className="w-64">
            <PopoverHeader>
              <PopoverTitle>Revoke this token?</PopoverTitle>
              <PopoverDescription>Nexus ingest stops authenticating immediately.</PopoverDescription>
            </PopoverHeader>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => { setOpen(false); setRevoked(true); toast.success("Token revoked") }}>Revoke</Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

function InlineDestructive() {
  const [armed, setArmed] = useState(false)
  const [removed, setRemoved] = useState(false)
  if (removed) {
    return (
      <div className="flex items-center justify-between rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
        Sari Wulandari removed from Nusantara.
        <Button size="xs" variant="ghost" onClick={() => { setRemoved(false); setArmed(false) }}><Undo2 className="size-3" /> Undo</Button>
      </div>
    )
  }
  return (
    <div className={cn("flex items-center justify-between rounded-md border px-3 py-2 text-sm transition-colors", armed && "border-destructive/40 bg-destructive/5")}>
      <span>Sari Wulandari <span className="text-xs text-muted-foreground">· member · Nusantara</span></span>
      {armed ? (
        <span className="flex items-center gap-1.5">
          <span className="text-xs text-destructive">Remove?</span>
          <Button size="xs" variant="ghost" onClick={() => setArmed(false)}>No</Button>
          <Button size="xs" variant="destructive" onClick={() => setRemoved(true)}>Yes, remove</Button>
        </span>
      ) : (
        <Button size="xs" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setArmed(true)}><Trash2 className="size-3" /> Remove</Button>
      )}
    </div>
  )
}

function TypeToConfirm() {
  const [typed, setTyped] = useState("")
  const target = "nusantara"
  return (
    <AlertDialog onOpenChange={(o) => { if (!o) setTyped("") }}>
      <AlertDialogTrigger asChild><Button variant="destructive" size="sm"><Trash2 className="size-4" /> Delete org Nusantara</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete Nusantara?</AlertDialogTitle>
          <AlertDialogDescription>
            Removes 2 members, 3 stations (SW-BD-00118, SW-SB-00731, SW-MD-00290) and every OAuth client. Audited, not reversible.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Field>
          <FieldLabel htmlFor="ttc">Type <span className="font-mono">{target}</span> to confirm</FieldLabel>
          <Input id="ttc" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="font-mono" />
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={typed !== target} className="bg-destructive text-white hover:bg-destructive/90"
            onClick={() => toast.success("Org deleted", { description: "Nusantara — audit event org.delete recorded." })}>
            Delete org
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ConfirmRecipesPage() {
  return (
    <Page title="Confirmation recipes" description="Match friction to blast radius: inline for one row, popover for one credential, type-to-confirm for an org. Prefer undo over confirm when the action is reversible."
      composes={["Popover", "AlertDialog", "Button", "Input", "Field"]}>
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="molecule" title="Popover confirm — single credential">
          <PopoverConfirm />
        </Spec>
        <Spec level="molecule" title="Inline destructive — arm, then confirm, then undo">
          <InlineDestructive />
        </Spec>
        <Spec level="molecule" title="Type-to-confirm — whole org">
          <TypeToConfirm />
        </Spec>
        <Spec level="molecule" title="Friction ladder">
          <div className="divide-y rounded-md border text-sm">
            {[
              { what: "Reversible (unassign station)", how: "Act + undo toast", lvl: "none" },
              { what: "One row (remove member)", how: "Inline arm → confirm", lvl: "low" },
              { what: "One credential (revoke token)", how: "Popover confirm", lvl: "medium" },
              { what: "Many records (delete org)", how: "AlertDialog + type name", lvl: "high" },
            ].map(({ what, how, lvl }) => (
              <div key={what} className="grid grid-cols-[1fr_auto_4rem] items-center gap-3 px-3 py-1.5">
                <span>{what}</span>
                <span className="text-xs text-muted-foreground">{how}</span>
                <Badge variant={lvl === "high" ? "destructive" : lvl === "none" ? "outline" : "secondary"} className="justify-self-end">{lvl}</Badge>
              </div>
            ))}
          </div>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- empty states (molecule) ----------

export function EmptyStatesPage() {
  const [q, setQ] = useState("SW-KL-")
  return (
    <Page title="Empty states" description="Say why it is empty and offer the one next action. Three causes, three recipes: first-run, no results, and failed-to-load."
      composes={["Button", "Input", "Card", "Badge"]}>
      <div className="grid gap-4 lg:grid-cols-3">
        <Spec level="molecule" title="First run — nothing yet">
          <EmptyState
            icon={Users}
            title="No members in Nusantara yet"
            description="Invite an admin first — they can invite the rest of the station crew."
            className="h-64 min-h-0 p-6"
            action={
              <div className="flex gap-2">
                <Button size="sm"><UserPlus className="size-4" /> Invite admin</Button>
                <Button size="sm" variant="ghost">Import CSV</Button>
              </div>
            }
          />
        </Spec>

        <Spec level="molecule" title="No results — filter excluded everything">
          <div className="flex h-64 flex-col rounded-lg border">
            <div className="border-b p-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} className="h-8 pl-8 font-mono" aria-label="Station filter" />
              </div>
            </div>
            {STATIONS.some((s) => q && s.id.includes(q.toUpperCase())) ? (
              <div className="flex-1 divide-y overflow-auto">
                {STATIONS.filter((s) => s.id.includes(q.toUpperCase())).map((s) => (
                  <p key={s.id} className="px-3 py-1.5 font-mono text-xs">{s.id} <span className="font-sans text-muted-foreground">{s.name}</span></p>
                ))}
              </div>
            ) : (
              <EmptyState
                tone="no-results"
                icon={SearchX}
                title={<>No station matches “{q}”</>}
                description="Try SW-JK- or clear the filter."
                className="min-h-0 flex-1 border-0 bg-transparent p-4"
                action={<Button size="sm" variant="outline" onClick={() => setQ("")}>Clear filter</Button>}
              />
            )}
          </div>
        </Spec>

        <Spec level="molecule" title="Failed to load — error-shaped empty">
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-center">
            <ServerCrash className="size-7 text-destructive" />
            <p className="text-sm font-medium text-destructive">Audit log unavailable</p>
            <p className="font-mono text-[11px] text-muted-foreground">GET /v1/audit?org=nusantara → 503</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="outline">Retry</Button>
              <Button size="sm" variant="ghost">Status page</Button>
            </div>
          </div>
        </Spec>

        <Spec level="molecule" title="Inline — inside a card section" className="lg:col-span-3">
          <Card className="py-4">
            <CardHeader className="px-4">
              <CardTitle className="text-sm">OAuth clients</CardTitle>
              <CardDescription>Apps that can request Nusantara member tokens</CardDescription>
              <CardAction><Button size="xs" variant="outline"><Plus className="size-3" /> New client</Button></CardAction>
            </CardHeader>
            <CardContent className="px-4">
              <div className="flex items-center gap-3 rounded-md bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
                <Inbox className="size-4" /> No clients registered. Nexus and Warden will appear here once created.
                <ShieldCheck className="ml-auto size-4 text-positive" /> <span className="text-xs">Tokens cannot be issued — safe default.</span>
              </div>
            </CardContent>
          </Card>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- toast recipes (molecule) ----------

const TOAST_TYPES = [
  {
    type: "success", label: "Success", when: "A mutation the user asked for landed",
    fire: () => toast.success("Pickup scheduled", { description: "SW-JK-00419 · today 14:00 on Devi's route R\u201107. Budi's crew notified." }),
  },
  {
    type: "error", label: "Error", when: "Something failed and nothing changed",
    fire: () => toast.error("Couldn't revoke token", { description: "nv_demo_token_ap9f\u2026 is still active — Brantika's API returned 502. Try again in a minute." }),
  },
  {
    type: "warning", label: "Warning", when: "It worked, with a caveat to act on",
    fire: () => toast.warning("Station near capacity", { description: "SW-JK-00419 is at 96% — schedule a pickup before 16:00 to avoid overflow." }),
  },
  {
    type: "info", label: "Info", when: "Neutral system news, no action needed",
    fire: () => toast.info("Nusantara joined the fleet", { description: "12 stations synced from Nusantara. Sari can review them under Stations." }),
  },
] as const

const TONE_DOT: Record<string, string> = {
  success: "bg-tone-success", error: "bg-tone-error", warning: "bg-tone-warning", info: "bg-tone-info",
}

export function ToastRecipesPage() {
  const recipes: { title: string; when: string; run: () => void }[] = [
    {
      title: "Undo action", when: "Reversible change — prefer over confirm",
      run: () => toast("Station unassigned", {
        description: "SW-JK-00419 removed from Devi's route.",
        action: { label: "Undo", onAction: () => toast.success("Route restored", { description: "SW-JK-00419 is back on Devi's route R-07." }) },
      }),
    },
    {
      title: "Promise with result", when: "Awaited mutation, result in the message",
      run: () => toast.promise(wait(1400).then(() => "client_warden_01J2"), {
        loading: "Creating OAuth client…",
        success: (id) => `Created ${id}`,
        error: "Client creation failed",
      }, { description: "Warden · Noovoleum · scopes openid nexus:box" }),
    },
    {
      title: "Failure with retry", when: "Background job failed, user can retry",
      run: () => {
        const retry = () => toast.promise(wait(1000), {
          loading: "Retrying sync…", success: "Telemetry synced", error: "Still failing",
        }, { description: "SW-BK-00207 · Brantika" })
        toast.error("Telemetry sync failed", { description: "SW-BK-00207 timed out after 30s.", action: { label: "Retry", onAction: retry } })
      },
    },
    {
      title: "Sticky / dismissible", when: "Needs acknowledgement, no timeout",
      run: () => toast.warning("Signing key expires in 7 days", {
        description: "Ratna must run the owner rotation.",
        duration: Infinity,
        cancel: { label: "Dismiss", onCancel: () => undefined },
      }),
    },
    {
      title: "Updating one toast", when: "Multi-step progress in one slot",
      run: () => {
        const id = toast.loading("Step 1/3 · exporting members…", { description: "Noovoleum · 86 members" })
        setTimeout(() => toast.loading("Step 2/3 · signing archive…", { id, description: "SHA-256 · key nv_demo_kid_2026" }), 900)
        setTimeout(() => toast.success("Export ready — 86 members", { id, description: "noovoleum-members-2026-11-17.csv" }), 1900)
      },
    },
    {
      title: "Batched result", when: "Bulk action with partial failure",
      run: () => toast.warning("4 of 6 invites sent", { description: "2 skipped: ari@staff.example, dina@staff.example already members." }),
    },
  ]
  const fireAll = () => TOAST_TYPES.forEach((t, i) => setTimeout(t.fire, i * 160))
  return (
    <Page title="Toast recipes" description="Toasts report what just happened. Never put a form error, a permanent state, or the only copy of an id in a toast."
      composes={["ui-sdk toast()", "Button", "Card"]}>
      <div className="space-y-6">
        <Spec level="molecule" title="Types — neutral surface, tinted icon (toggle the theme and compare)">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {TOAST_TYPES.map((t) => (
              <button key={t.type} type="button" onClick={t.fire}
                className="flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <span className="flex items-center gap-2 text-sm font-medium"><span className={cn("size-2 rounded-full", TONE_DOT[t.type])} /> toast.{t.type}()</span>
                <span className="text-xs text-muted-foreground">{t.when}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={fireAll}>Fire all four</Button>
            <Button size="sm" variant="outline" onClick={() => toast("Draft saved", { description: "Plain toast — no status tint. Use for neutral confirmations." })}>Default (no type)</Button>
            <span className="text-xs text-muted-foreground">Hover the stack to expand. Title = popover-foreground · description = popover-foreground/85 (≥12:1) · icon tone ≥4.5:1 on the popover surface in both themes.</span>
          </div>
        </Spec>
        <Spec level="molecule" title="Recipes — click to fire (bottom-right)">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {recipes.map((r) => (
              <button key={r.title} type="button" onClick={r.run}
                className="flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                <span className="text-sm font-medium">{r.title}</span>
                <span className="text-xs text-muted-foreground">{r.when}</span>
              </button>
            ))}
          </div>
        </Spec>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => toast.dismiss()}><X className="size-4" /> Dismiss all</Button>
          <span className="text-xs text-muted-foreground">Durations: success 4s · error 6s · sticky = Infinity with a Dismiss.</span>
        </div>
      </div>
    </Page>
  )
}

// ---------- pagination (molecule) ----------

// Page window: first, last, current ±1, ellipses for gaps. Keeps the control a constant width.
function pageWindow(page: number, total: number): (number | "…")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const out: (number | "…")[] = [1]
  const lo = Math.max(2, Math.min(page - 1, total - 4))
  const hi = Math.min(total - 1, Math.max(page + 1, 5))
  if (lo > 3) out.push("…")
  else if (lo === 3) out.push(2) // a one-page gap shows the page, not "…"
  for (let p = lo; p <= hi; p++) out.push(p)
  if (hi < total - 2) out.push("…")
  else if (hi === total - 2) out.push(total - 1)
  out.push(total)
  return out
}

const AUDIT_ROWS = Array.from({ length: 137 }, (_, i) => {
  const who = ["Ari Pratama", "Dina Kurnia", "Budi Santoso", "Sari Wulandari"][i % 4]!
  const org = ["Noovoleum", "Noovoleum", "Nusantara", "Brantika"][i % 4]!
  const what = ["member.invite", "station.assign", "token.revoke", "pickup.complete", "org.update"][i % 5]!
  return { id: `evt_${String(1370 - i * 10).padStart(5, "0")}`, who, org, what, at: `2026-11-${String(17 - Math.floor(i / 12)).padStart(2, "0")} ${String(9 + (i % 9)).padStart(2, "0")}:${String((i * 7) % 60).padStart(2, "0")}` }
})

function PagerBar({ page, total, onPage, compact }: { page: number; total: number; onPage: (p: number) => void; compact?: boolean }) {
  const go = (p: number) => (e: ReactMouseEvent) => { e.preventDefault(); if (p >= 1 && p <= total) onPage(p) }
  return (
    <Pagination className={cn(compact && "mx-0 w-auto")}>
      <PaginationContent className="flex-wrap max-sm:gap-0">
        <PaginationItem>
          <PaginationPrevious href={`#p${page - 1}`} onClick={go(page - 1)} aria-disabled={page === 1} className={cn(compact && "h-8")} />
        </PaginationItem>
        {pageWindow(page, total).map((p, i) => (
          <PaginationItem key={`${p}-${i}`}>
            {p === "…" ? <PaginationEllipsis className={cn(compact && "size-8")} /> : (
              <PaginationLink href={`#p${p}`} isActive={p === page} onClick={go(p)} className={cn("tabular-nums", compact && "size-8 text-xs")}>{p}</PaginationLink>
            )}
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext href={`#p${page + 1}`} onClick={go(page + 1)} aria-disabled={page === total} className={cn(compact && "h-8")} />
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  )
}

export function PaginationPage() {
  const [page, setPage] = useState(1)
  const [size, setSize] = useState("10")
  const [jump, setJump] = useState("")
  const [loadPage, setLoadPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [cursor, setCursor] = useState(0)
  const per = Number(size)
  const total = Math.ceil(AUDIT_ROWS.length / per)
  const rows = AUDIT_ROWS.slice((page - 1) * per, page * per)
  const changeSize = (v: string) => {
    const first = (page - 1) * per
    setSize(v)
    setPage(Math.floor(first / Number(v)) + 1) // keep the first visible row on screen
  }
  const slow = (p: number) => { setLoading(true); setTimeout(() => { setLoadPage(p); setLoading(false) }, 600) }
  const doJump = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(jump)
    if (Number.isInteger(n) && n >= 1 && n <= total) { setPage(n); setJump("") }
    else toast.error("No such page", { description: `Audit log has pages 1–${total} at ${per} rows each.` })
  }
  return (
    <Page title="Pagination" description="Page numbers for addressable, countable sets (audit log, members). Infinite scroll for feeds; cursor 'Load more' when the total is unknown or expensive."
      composes={["Pagination", "Button", "Select", "Input", "Table rows"]}>
      <div className="space-y-6">
        <Spec level="molecule" title={`Audit log — ${AUDIT_ROWS.length} events, real page state`}>
          <div className="overflow-hidden rounded-lg border">
            <div className="overflow-x-auto">
              <div className="min-w-[34rem]">
                <div className="grid grid-cols-[6rem_1fr_7rem_8rem] gap-3 border-b bg-muted/50 px-3 py-2 text-[11px] font-medium text-muted-foreground">
                  <span>Event</span><span>Actor</span><span>Action</span><span className="text-right">At</span>
                </div>
                {rows.map((r) => (
                  <div key={r.id} className="grid grid-cols-[6rem_1fr_7rem_8rem] items-center gap-3 border-b px-3 py-1.5 text-xs last:border-b-0">
                    <span className="font-mono text-muted-foreground">{r.id}</span>
                    <span className="truncate">{r.who} <span className="text-muted-foreground">· {r.org}</span></span>
                    <span className="font-mono text-[11px]">{r.what}</span>
                    <span className="text-right font-mono text-[11px] tabular-nums text-muted-foreground">{r.at}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-3 py-2">
              <span className="text-xs text-muted-foreground tabular-nums">
                {(page - 1) * per + 1}–{Math.min(page * per, AUDIT_ROWS.length)} of {AUDIT_ROWS.length}
              </span>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                Rows
                <Select value={size} onValueChange={changeSize}>
                  <SelectTrigger size="sm" className="h-7 w-[4.5rem] text-xs" aria-label="Rows per page"><SelectValue /></SelectTrigger>
                  <SelectContent>{["10", "25", "50"].map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="ml-auto"><PagerBar page={page} total={total} onPage={setPage} compact /></div>
            </div>
          </div>
        </Spec>

        <div className="grid gap-6 lg:grid-cols-2">
          <Spec level="molecule" title="Window — first, last, current ±1">
            <div className="space-y-2">
              {[1, 4, 9, 14].map((p) => (
                <div key={p} className="flex items-center gap-2">
                  <span className="w-14 font-mono text-[10px] text-muted-foreground">page {p}</span>
                  <div className="flex gap-0.5">
                    {pageWindow(p, 14).map((x, i) => (
                      <span key={i} className={cn("grid h-6 min-w-6 place-items-center rounded px-1 font-mono text-[10px]", x === p ? "border bg-background font-semibold" : "text-muted-foreground")}>{x}</span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Spec>

          <Spec level="molecule" title="Jump to page + keyboard">
            <form onSubmit={doJump} className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setPage(1)} disabled={page === 1} type="button">First</Button>
              <span className="text-xs text-muted-foreground">Page</span>
              <Input value={jump} onChange={(e) => setJump(e.target.value)} inputMode="numeric" placeholder={String(page)} className="h-8 w-16 text-center tabular-nums" aria-label="Jump to page" />
              <span className="text-xs text-muted-foreground tabular-nums">of {total}</span>
              <Button size="sm" type="submit">Go</Button>
              <Button size="sm" variant="outline" onClick={() => setPage(total)} disabled={page === total} type="button">Last</Button>
            </form>
            <p className="text-xs text-muted-foreground">Out-of-range input toasts an error instead of clamping silently. Current: page {page}.</p>
          </Spec>

          <Spec level="molecule" title="Loading — keep the old page visible, disable the bar">
            <div className="space-y-2">
              <div className={cn("space-y-1 rounded-md border p-2 transition-opacity", loading && "opacity-50")} aria-busy={loading}>
                {AUDIT_ROWS.slice((loadPage - 1) * 4, loadPage * 4).map((r) => (
                  <p key={r.id} className="flex justify-between font-mono text-[11px]"><span>{r.id} · {r.what}</span><span className="text-muted-foreground">{r.who.split(" ")[0]}</span></p>
                ))}
              </div>
              <div className={cn("flex items-center gap-2", loading && "pointer-events-none")}>
                <PagerBar page={loadPage} total={8} onPage={slow} compact />
                {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
              </div>
            </div>
          </Spec>

          <Spec level="molecule" title="Cursor — load more (no total)">
            <div className="space-y-2">
              <div className="space-y-1 rounded-md border p-2">
                {AUDIT_ROWS.slice(0, 3 + cursor * 3).map((r) => (
                  <p key={r.id} className="flex justify-between font-mono text-[11px]"><span>{r.id} · {r.what}</span><span className="text-muted-foreground">{r.org}</span></p>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setCursor((c) => c + 1)} disabled={cursor >= 4}>{cursor >= 4 ? "End of log" : "Load 3 more"}</Button>
                <span className="font-mono text-[10px] text-muted-foreground">next_cursor={cursor >= 4 ? "null" : `evt_${String(1370 - (3 + cursor * 3) * 10).padStart(5, "0")}`}</span>
                {cursor > 0 && <Button size="xs" variant="ghost" onClick={() => setCursor(0)}>Reset</Button>}
              </div>
            </div>
          </Spec>
        </div>
      </div>
    </Page>
  )
}

// ---------- confirm button (molecule) ----------

export function ConfirmButtonPage() {
  const [log, setLog] = useState<string[]>([])
  const note = (what: string) => setLog((l) => [what, ...l].slice(0, 5))
  return (
    <Page title="ConfirmButton" description="Console component for confirm-level actions — match the gesture to blast radius: type the name (irreversible), press and hold 1.2 s (removals that can be redone), double-click within 3 s (small reversible rows). Hold works with Space/Enter; releasing early cancels."
      composes={["Button", "AlertDialog", "Input"]}>
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="molecule" title='mode="type" — retype the name, for irreversible deletes'>
          <div className="space-y-3 rounded-md border p-3">
            <ConfirmButton mode="type" destructive label="Delete demo workspace" confirmText="demo-workspace"
              description="Removes the workspace, its members and every client. Audited, not reversible."
              onConfirm={() => note("workspace deleted")} />
            <p className="text-xs text-muted-foreground">Confirm stays disabled until the exact text is typed. The action runs only when the dialog resolves.</p>
          </div>
        </Spec>
        <Spec level="molecule" title='mode="hold" — press and hold 1.2 s, for redoable removals'>
          {/* space-y-8: room for the floating "Hold to confirm" hint, so it never covers the note below */}
          <div className="space-y-8 rounded-md border p-3">
            <ConfirmButton mode="hold" label="Remove demo member" description="Removes the demo member from the workspace."
              onConfirm={() => note("member removed")} />
            <p className="text-xs text-muted-foreground">A progress fill sweeps the button while held. Release early — pointer, Space/Enter or window blur — cancels.</p>
          </div>
        </Spec>
        <Spec level="molecule" title='mode="double" — two clicks within 3 s, for small reversible rows'>
          <div className="space-y-3 rounded-md border p-3">
            <ConfirmButton mode="double" variant="outline" label="Remove demo redirect" aria-label="Remove demo redirect" onConfirm={() => note("redirect removed")} />
            <p className="text-xs text-muted-foreground">First click arms (“Click again to confirm”); the arm resets after 3 s or after firing.</p>
          </div>
        </Spec>
        <Spec level="molecule" title="Fired actions (live)">
          <ul role="log" aria-label="Fired actions" className="min-h-24 space-y-1 rounded-md border p-2 font-mono text-xs">
            {log.length ? log.map((entry, i) => <li key={`${entry}-${i}`} className={cn(i > 0 && "text-muted-foreground")}>{entry}</li>)
              : <li className="text-muted-foreground">Nothing fired yet — make a gesture above.</li>}
          </ul>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- person (molecule) ----------

const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#0a5914"/><circle cx="20" cy="15" r="7" fill="#ffffff"/><path d="M6 40c2-9 8-13 14-13s12 4 14 13z" fill="#ffffff"/></svg>')}`

export function PersonPage() {
  return (
    <Page title="Person" description="Picture or initials, name, email below. Without a name the email stands in, with “No name set” below; “(you)” marks the signed-in person. The picture address is optional: until there is one, the initials show."
      composes={["Avatar", "Person"]}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Panel>
          <Spec level="molecule" title="Name and email">
            <span className="group/person inline-flex min-w-0 rounded-md"><Person name="Budi Halim" email="budi.halim@example.com" /></span>
          </Spec>
        </Panel>
        <Panel>
          <Spec level="molecule" title="No name set">
            <span className="group/person inline-flex min-w-0 rounded-md"><Person email="indah.kusuma@example.com" /></span>
          </Spec>
        </Panel>
        <Panel>
          <Spec level="molecule" title="You">
            <span className="group/person inline-flex min-w-0 rounded-md"><Person name="Ratna Wibowo" email="ratna@noovoleum.example" you /></span>
          </Spec>
        </Panel>
        <Panel>
          <Spec level="molecule" title="With a picture">
            <span className="group/person inline-flex min-w-0 rounded-md"><Person name="Sari Wulandari" email="sari@nusantara.example" picture={PICTURE} /></span>
          </Spec>
        </Panel>
      </div>
    </Page>
  )
}
