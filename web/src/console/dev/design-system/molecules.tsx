import { useState } from "react"
import type { FormEvent } from "react"
import { toast } from "sonner"
import {
  Building2, Fuel, Inbox, Loader2, Minus, Plus, Search, SearchX, ServerCrash, ShieldCheck, Trash2,
  TrendingDown, TrendingUp, Undo2, UserPlus, Users, X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import {
  Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle,
} from "@/components/ui/card"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Field, FieldDescription, FieldError, FieldGroup, FieldLabel,
} from "@/components/ui/field"
import {
  Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger,
} from "@/components/ui/popover"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { Kbd, MEMBERS, Page, Spec, STATIONS, StatusBadge } from "./shared"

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
          {errors.email ? <FieldError>{errors.email}</FieldError> : <FieldDescription>Try raisal@noovoleum.com to see the duplicate check.</FieldDescription>}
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
          <Input id="lf-email" name="email" type="email" defaultValue="devi@noovoleum.com" required />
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
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-6 text-center">
            <div className="grid size-11 place-items-center rounded-full bg-primary/10 text-primary"><Users className="size-5" /></div>
            <p className="text-sm font-medium">No members in Nusantara yet</p>
            <p className="max-w-56 text-xs text-muted-foreground">Invite an admin first — they can invite the rest of the station crew.</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm"><UserPlus className="size-4" /> Invite admin</Button>
              <Button size="sm" variant="ghost">Import CSV</Button>
            </div>
          </div>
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
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
                <SearchX className="size-7 text-muted-foreground" />
                <p className="text-sm font-medium">No station matches “{q}”</p>
                <p className="text-xs text-muted-foreground">Try SW-JK- or clear the filter.</p>
                <Button size="sm" variant="outline" onClick={() => setQ("")}>Clear filter</Button>
              </div>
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

export function ToastRecipesPage() {
  const recipes: { title: string; when: string; run: () => void }[] = [
    {
      title: "Undo action", when: "Reversible change — prefer over confirm",
      run: () => toast("Station unassigned", {
        description: "SW-JK-00419 removed from Devi's route.",
        action: { label: "Undo", onClick: () => toast.success("Restored SW-JK-00419 to Devi's route") },
      }),
    },
    {
      title: "Promise with result", when: "Awaited mutation, result in the message",
      run: () => toast.promise(wait(1400).then(() => "client_warden_01J2"), {
        loading: "Creating OAuth client…",
        success: (id) => `Created ${id}`,
        error: "Client creation failed",
      }),
    },
    {
      title: "Failure with retry", when: "Background job failed, user can retry",
      run: () => {
        const retry = () => toast.promise(wait(1000), { loading: "Retrying sync…", success: "Telemetry synced", error: "Still failing" })
        toast.error("Telemetry sync failed", { description: "SW-MD-00290 timed out after 30s.", action: { label: "Retry", onClick: retry } })
      },
    },
    {
      title: "Sticky / dismissible", when: "Needs acknowledgement, no timeout",
      run: () => toast.warning("Signing key expires in 7 days", {
        description: "Raisal must run the owner rotation.",
        duration: Infinity,
        cancel: { label: "Dismiss", onClick: () => undefined },
      }),
    },
    {
      title: "Updating one toast", when: "Multi-step progress in one slot",
      run: () => {
        const id = toast.loading("Step 1/3 · exporting members…")
        setTimeout(() => toast.loading("Step 2/3 · signing archive…", { id }), 900)
        setTimeout(() => toast.success("Export ready — 86 members", { id, description: "noovoleum-members-2026-11-17.csv" }), 1900)
      },
    },
    {
      title: "Batched result", when: "Bulk action with partial failure",
      run: () => toast.warning("4 of 6 invites sent", { description: "2 skipped: raisal@noovoleum.com, devi@noovoleum.com already members." }),
    },
  ]
  return (
    <Page title="Toast recipes" description="Toasts report what just happened. Never put a form error, a permanent state, or the only copy of an id in a toast."
      composes={["sonner toast()", "Button", "Card"]}>
      <div className="space-y-6">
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
