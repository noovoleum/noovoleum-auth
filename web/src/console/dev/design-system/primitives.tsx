import { Fragment, useEffect, useMemo, useState } from "react"
import type { FormEvent, ReactNode } from "react"
import { toast } from "@/components/ui/toast"
import {
  ArrowLeft, AtSign, Bell, BellOff, Bold, Building2, Check, CircleAlert, Clock3, Columns3, CornerDownLeft,
  Eye, FileSpreadsheet, Fuel, Italic, KeyRound, LayoutGrid, List, LogOut, MapIcon, MapPin, Paperclip,
  Pause, Pin, Play, RotateCcw, Rows3, Search, SearchX, SendHorizontal, Settings2, ShieldCheck, Star, Strikethrough,
  Truck, Underline, Upload, UserPlus, Users,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Toggle } from "@/components/ui/toggle"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Progress } from "@/components/ui/progress"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut,
} from "@/components/ui/command"
import { cn } from "@/lib/utils"
import { Initials, Kbd, Page, Panel, Spec } from "./shared"

// Atom pages for the primitives vendored in this batch + the command menu.
// Fixtures are local so the org voice (Noovoleum / Nusantara / Bangchak) is explicit.

const PEOPLE = [
  { id: "usr_01", name: "Ari Pratama", email: "ari@staff.example", role: "owner", org: "Noovoleum", mfa: true, seen: "2 min ago" },
  { id: "usr_02", name: "Dina Kurnia", email: "dina@staff.example", role: "admin", org: "Noovoleum", mfa: true, seen: "1 h ago" },
  { id: "usr_03", name: "Budi Santoso", email: "budi@nusantara.test", role: "operator", org: "Nusantara", mfa: false, seen: "yesterday" },
  { id: "usr_04", name: "Sari Wulandari", email: "sari@bangchak.test", role: "viewer", org: "Bangchak", mfa: true, seen: "3 d ago" },
]

const FLEET = [
  { id: "SW-JK-00412", name: "Kemang Raya", org: "Noovoleum", status: "Online", fill: 82 },
  { id: "SW-JK-00419", name: "Cilandak Town Square", org: "Noovoleum", status: "Near full", fill: 96 },
  { id: "SW-BD-00118", name: "Dago Atas", org: "Nusantara", status: "Online", fill: 41 },
  { id: "SW-SB-00731", name: "Rungkut Industri", org: "Nusantara", status: "Maintenance", fill: 0 },
  { id: "SW-BK-00207", name: "Summarecon Bekasi", org: "Bangchak", status: "Error", fill: 12 },
  { id: "SW-TG-00064", name: "BSD Green Office", org: "Bangchak", status: "Offline", fill: 67 },
]

const STATUS_DOT: Record<string, string> = {
  Online: "bg-tone-success", "Near full": "bg-tone-warning", Error: "bg-tone-error", Maintenance: "bg-tone-info", Offline: "bg-tone-neutral",
}

function Dot({ status, className }: { status: string; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", STATUS_DOT[status] ?? "bg-tone-neutral", className)} />
}

function Specimen({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <p className="font-mono text-[10px] text-muted-foreground">{label}</p>
      {children}
    </div>
  )
}

// ---------- textarea (atom) ----------

const NOTE_MAX = 280

function Composer() {
  const [text, setText] = useState("")
  const [notes, setNotes] = useState([
    { who: "Dina Kurnia", at: "09:12", body: "Pickup moved to 14:00 — SW-JK-00419 is at 96%." },
  ])
  const over = text.length > NOTE_MAX
  const send = () => {
    const body = text.trim()
    if (!body || over) return
    setNotes((n) => [...n, { who: "Ari Pratama", at: "now", body }])
    setText("")
    toast.success("Note added", { description: `SW-JK-00419 · ${body.slice(0, 48)}${body.length > 48 ? "…" : ""}` })
  }
  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="max-h-40 space-y-2 overflow-y-auto p-3">
        {notes.map((n, i) => (
          <div key={i} className="flex gap-2 text-sm">
            <Initials name={n.who} className="size-6 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs"><span className="font-medium">{n.who}</span> <span className="text-muted-foreground">· {n.at}</span></p>
              <p className="break-words">{n.body}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="border-t bg-muted/30 p-2">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} aria-invalid={over}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); send() } }}
          placeholder="Add a station note — @mention a member, ⌘↵ to send"
          className="min-h-14 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent" aria-label="Station note" />
        <div className="flex items-center gap-1">
          <Button size="icon-xs" variant="ghost" aria-label="Attach file" onClick={() => toast.info("Attachments", { description: "Photos of the tank gauge help Budi's crew." })}><Paperclip /></Button>
          <Button size="icon-xs" variant="ghost" aria-label="Mention" onClick={() => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@Budi `)}><AtSign /></Button>
          <span className={cn("ml-auto font-mono text-[10px] tabular-nums", over ? "text-tone-error" : text.length > NOTE_MAX * 0.9 ? "text-tone-warning" : "text-muted-foreground")}>
            {text.length}/{NOTE_MAX}
          </span>
          <Button size="xs" onClick={send} disabled={!text.trim() || over}><SendHorizontal /> Send <Kbd className="h-4 border-primary-foreground/30 bg-transparent text-primary-foreground">⌘↵</Kbd></Button>
        </div>
      </div>
    </div>
  )
}

export function TextareaPage() {
  const [submitted, setSubmitted] = useState<string | null>(null)
  const [reason, setReason] = useState("")
  const reasonErr = reason.length > 0 && reason.trim().length < 20
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setSubmitted(String(new FormData(e.currentTarget).get("redirects") ?? ""))
  }
  return (
    <Page title="Textarea" description="Multi-line text. Grows with content (CSS field-sizing), caps with max-h, counts against a limit. Same border/ring/invalid language as Input · atom">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Sizes — min-height steps">
          <div className="space-y-3">
            <Specimen label="min-h-12 · inline edit"><Textarea className="min-h-12 text-xs md:text-xs" placeholder="Short reason…" aria-label="Small" /></Specimen>
            <Specimen label="min-h-16 · default"><Textarea placeholder="Describe the pickup issue for Devi…" aria-label="Default" /></Specimen>
            <Specimen label="min-h-28 · long-form"><Textarea className="min-h-28" placeholder="Incident write-up for SW-BK-00207 (Bangchak)…" aria-label="Large" /></Specimen>
          </div>
        </Spec>

        <Spec level="atom" title="States">
          <div className="space-y-3">
            <Specimen label="read-only"><Textarea readOnly className="resize-none bg-muted/50 font-mono text-xs md:text-xs" defaultValue={"client_id: tablet_sw-jk-00412\nscope: nexus:box openid"} aria-label="Read-only" /></Specimen>
            <Specimen label="disabled"><Textarea disabled className="resize-none bg-muted" defaultValue="Locked while Raisal rotates the signing key." aria-label="Disabled" /></Specimen>
            <Field data-invalid>
              <FieldLabel htmlFor="ta-inv" className="font-mono text-[10px] font-normal text-muted-foreground">aria-invalid + FieldError</FieldLabel>
              <Textarea id="ta-inv" aria-invalid defaultValue="Broken" />
              <FieldError>Give Budi at least 20 characters of context.</FieldError>
            </Field>
          </div>
        </Spec>

        <Spec level="atom" title="Controlled — live validation + counter">
          <Field data-invalid={reasonErr || undefined}>
            <FieldLabel htmlFor="ta-reason">Suspension reason</FieldLabel>
            <Textarea id="ta-reason" value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={reasonErr}
              placeholder="Why is Sari's Bangchak access suspended?" className="max-h-32" />
            <div className="flex items-start justify-between gap-3">
              {reasonErr
                ? <FieldError>{20 - reason.trim().length} more characters needed.</FieldError>
                : <FieldDescription>Recorded in the audit log as member.suspend.</FieldDescription>}
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{reason.length} chars</span>
            </div>
          </Field>
        </Spec>

        <Spec level="atom" title="Uncontrolled — defaultValue + form submit/reset">
          <form onSubmit={onSubmit} onReset={() => setSubmitted(null)} className="space-y-2">
            <Label htmlFor="ta-redirects">Redirect URIs <span className="text-muted-foreground">(one per line)</span></Label>
            <Textarea id="ta-redirects" name="redirects" className="font-mono text-xs md:text-xs"
              defaultValue={"https://warden.noovoleum.com/callback\nhttps://nusantara.test/oauth/callback"} />
            <div className="flex gap-2">
              <Button size="sm" type="submit">Save</Button>
              <Button size="sm" type="reset" variant="ghost"><RotateCcw /> Reset</Button>
            </div>
            {submitted !== null && (
              <p className="rounded-md bg-muted px-2 py-1.5 font-mono text-[11px]">
                FormData.redirects → {submitted.split("\n").filter(Boolean).length} URIs
              </p>
            )}
          </form>
        </Spec>

        <Spec level="atom" title="Composite — note composer (⌘↵ sends)" className="lg:col-span-2">
          <Composer />
        </Spec>
      </div>
    </Page>
  )
}

// ---------- radio group (atom) ----------

const ROTATIONS = [
  { v: "30", t: "30 days", d: "Strict — Raisal's default for Noovoleum", tag: "recommended" },
  { v: "90", t: "90 days", d: "Partner orgs (Nusantara, Bangchak)" },
  { v: "180", t: "180 days", d: "Legacy tablets only" },
  { v: "never", t: "Never", d: "Blocked by policy", disabled: true },
] as const

export function RadioGroupPage() {
  const [rotation, setRotation] = useState("30")
  const [role, setRole] = useState("")
  const [tried, setTried] = useState(false)
  const [region, setRegion] = useState("jkt")
  return (
    <Page title="Radio group" description="Exactly one of a small, visible set. Arrow keys move the selection (roving tabindex). More than ~6 options → Select · atom">
      <div className="grid gap-6 lg:grid-cols-3">
        <Spec level="atom" title="Uncontrolled — vertical">
          <RadioGroup defaultValue="email" aria-label="Notify via">
            {[["email", "Email"], ["push", "Push (ucollect app)"], ["none", "Don't notify"]].map(([v, l]) => (
              <div key={v} className="flex items-center gap-2">
                <RadioGroupItem value={v!} id={`rg-n-${v}`} />
                <Label htmlFor={`rg-n-${v}`} className="font-normal">{l}</Label>
              </div>
            ))}
          </RadioGroup>
        </Spec>

        <Spec level="atom" title="Controlled — horizontal">
          <RadioGroup value={region} onValueChange={setRegion} className="flex flex-wrap gap-4" aria-label="Region">
            {[["jkt", "Jakarta"], ["bdg", "Bandung"], ["sby", "Surabaya"]].map(([v, l]) => (
              <div key={v} className="flex items-center gap-2">
                <RadioGroupItem value={v!} id={`rg-r-${v}`} />
                <Label htmlFor={`rg-r-${v}`} className="font-normal">{l}</Label>
              </div>
            ))}
          </RadioGroup>
          <p className="font-mono text-[11px] text-muted-foreground">value = "{region}"</p>
        </Spec>

        <Spec level="atom" title="Required — Apply with nothing chosen shows the error">
          <div className="space-y-2">
            <RadioGroup value={role} onValueChange={setRole} aria-invalid={tried && !role} aria-label="Role">
              {["admin", "operator", "viewer"].map((r) => (
                <div key={r} className="flex items-center gap-2">
                  <RadioGroupItem value={r} id={`rg-role-${r}`} aria-invalid={tried && !role} className="aria-invalid:border-destructive" />
                  <Label htmlFor={`rg-role-${r}`} className="font-normal capitalize">{r}</Label>
                </div>
              ))}
            </RadioGroup>
            {tried && !role && <p className="text-xs text-destructive">Pick a role for Budi.</p>}
            <Button size="xs" onClick={() => { setTried(true); if (role) toast.success("Role set", { description: `Budi Santoso → ${role} · Nusantara` }) }}>Apply</Button>
          </div>
        </Spec>

        <Spec level="atom" title="Card radios — description, tag, disabled option" className="lg:col-span-3">
          <RadioGroup value={rotation} onValueChange={setRotation} className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label="Key rotation">
            {ROTATIONS.map((o) => (
              <Label key={o.v} htmlFor={`rg-rot-${o.v}`}
                className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal transition-colors hover:bg-muted/40",
                  rotation === o.v && "border-primary bg-primary/5 ring-1 ring-primary",
                  "disabled" in o && "cursor-not-allowed opacity-60 hover:bg-transparent")}>
                <RadioGroupItem value={o.v} id={`rg-rot-${o.v}`} disabled={"disabled" in o} className="mt-0.5" />
                <span className="space-y-0.5">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {o.t} {"tag" in o && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{o.tag}</Badge>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{o.d}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>
          <p className="text-xs text-muted-foreground">Signing keys rotate every <span className="font-medium text-foreground">{ROTATIONS.find((r) => r.v === rotation)?.t}</span>. Next rotation for Noovoleum: 2026-12-17.</p>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- toggle & toggle group (atom) ----------

export function ToggleGroupPage() {
  const [view, setView] = useState("list")
  const [statuses, setStatuses] = useState<string[]>(["Online", "Near full", "Error"])
  const [marks, setMarks] = useState<string[]>(["bold"])
  const [pinned, setPinned] = useState(true)
  const [muted, setMuted] = useState(false)
  const [fav, setFav] = useState(true)
  const shown = FLEET.filter((s) => statuses.includes(s.status))
  return (
    <Page title="Toggle & toggle group" description="Toggle = one pressed/unpressed button (aria-pressed). Group = single (radio-like) or multiple (checkbox-like) set of toggles sharing one border · atom">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Sizes × variants">
          <div className="space-y-3">
            {(["sm", "default", "lg"] as const).map((size) => (
              <div key={size} className="grid grid-cols-[3.5rem_1fr] items-center gap-3 sm:grid-cols-[3.5rem_9rem_1fr] max-sm:[&>:last-child]:col-start-2">
                <span className="font-mono text-[11px] text-muted-foreground">{size}</span>
                <ToggleGroup type="multiple" size={size} defaultValue={["b"]} aria-label={`Format ${size}`}>
                  <ToggleGroupItem value="b" aria-label="Bold"><Bold /></ToggleGroupItem>
                  <ToggleGroupItem value="i" aria-label="Italic"><Italic /></ToggleGroupItem>
                  <ToggleGroupItem value="u" aria-label="Underline"><Underline /></ToggleGroupItem>
                </ToggleGroup>
                <ToggleGroup type="single" variant="outline" size={size} defaultValue="7d" aria-label={`Range ${size}`}>
                  {["24h", "7d", "30d"].map((r) => <ToggleGroupItem key={r} value={r} className="px-2.5 text-xs">{r}</ToggleGroupItem>)}
                </ToggleGroup>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Standalone Toggle — controlled pressed state">
          <div className="flex flex-wrap items-center gap-2">
            <Toggle variant="outline" pressed={pinned} onPressedChange={setPinned} aria-label="Pin station">
              <Pin className={cn(pinned && "fill-current")} /> {pinned ? "Pinned" : "Pin"}
            </Toggle>
            <Toggle variant="outline" pressed={!muted} onPressedChange={(on) => setMuted(!on)} aria-label="Station alerts">
              {muted ? <BellOff /> : <Bell />} Alerts
            </Toggle>
            <Toggle aria-label="Favourite" pressed={fav} onPressedChange={setFav}><Star className={cn(fav && "fill-current")} /></Toggle>
            <Toggle variant="outline" disabled aria-label="Disabled"><Eye /> Disabled</Toggle>
            <Toggle variant="outline" disabled defaultPressed aria-label="Disabled pressed"><Eye /> Disabled · on</Toggle>
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">pinned={String(pinned)} · muted={String(muted)} · favourite={String(fav)}</p>
        </Spec>

        <Spec level="atom" title="Single — view switcher drives the render">
          <div className="space-y-2">
            <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => v && setView(v)} aria-label="View">
              <ToggleGroupItem value="list" className="gap-1.5 px-2.5"><List /> List</ToggleGroupItem>
              <ToggleGroupItem value="grid" className="gap-1.5 px-2.5"><LayoutGrid /> Grid</ToggleGroupItem>
              <ToggleGroupItem value="map" className="gap-1.5 px-2.5"><MapIcon /> Map</ToggleGroupItem>
            </ToggleGroup>
            {view === "list" && (
              <div className="divide-y rounded-md border text-sm">
                {FLEET.slice(0, 3).map((s) => (
                  <div key={s.id} className="flex items-center gap-2 px-3 py-1.5"><Dot status={s.status} /><span className="font-mono text-xs">{s.id}</span><span className="truncate text-muted-foreground">{s.name}</span></div>
                ))}
              </div>
            )}
            {view === "grid" && (
              <div className="grid grid-cols-3 gap-2">
                {FLEET.slice(0, 3).map((s) => (
                  <div key={s.id} className="rounded-md border p-2"><Dot status={s.status} /><p className="mt-1 font-mono text-[10px]">{s.id}</p><p className="text-lg font-semibold tabular-nums">{s.fill}%</p></div>
                ))}
              </div>
            )}
            {view === "map" && (
              <div className="relative h-24 rounded-md border bg-[color-mix(in_oklab,var(--tone-info)_8%,var(--card))]">
                {FLEET.slice(0, 3).map((s, i) => (
                  <span key={s.id} className="absolute flex items-center gap-1 text-[10px]" style={{ left: `${18 + i * 28}%`, top: `${30 + (i % 2) * 30}%` }}>
                    <Dot status={s.status} className="size-2.5 ring-2 ring-background" /> {s.id}
                  </span>
                ))}
              </div>
            )}
          </div>
        </Spec>

        <Spec level="atom" title="Multiple — status filter chips (live count)">
          <div className="space-y-2">
            <ToggleGroup type="multiple" variant="outline" size="sm" value={statuses} onValueChange={setStatuses} className="flex-wrap" aria-label="Status filter">
              {Object.keys(STATUS_DOT).map((st) => (
                <ToggleGroupItem key={st} value={st} className="gap-1.5 px-2.5 text-xs data-pressed:text-foreground">
                  <Dot status={st} /> {st}
                  <span className="rounded bg-muted px-1 font-mono text-[10px] text-foreground/70">{FLEET.filter((f) => f.status === st).length}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">{shown.length} of {FLEET.length} stations · {shown.map((s) => s.id).join(", ") || "none — clear a filter"}</p>
          </div>
        </Spec>

        <Spec level="atom" title="Toolbar — formatting marks applied to a preview" className="lg:col-span-2">
          <div className="flex flex-wrap items-center gap-3">
            <ToggleGroup type="multiple" value={marks} onValueChange={setMarks} variant="outline" size="sm" aria-label="Text marks">
              <ToggleGroupItem value="bold" aria-label="Bold"><Bold /></ToggleGroupItem>
              <ToggleGroupItem value="italic" aria-label="Italic"><Italic /></ToggleGroupItem>
              <ToggleGroupItem value="underline" aria-label="Underline"><Underline /></ToggleGroupItem>
              <ToggleGroupItem value="strike" aria-label="Strikethrough"><Strikethrough /></ToggleGroupItem>
            </ToggleGroup>
            <p className={cn("text-sm", marks.includes("bold") && "font-semibold", marks.includes("italic") && "italic",
              marks.includes("underline") && "underline", marks.includes("strike") && "line-through")}>
              Pickup for SW-JK-00419 confirmed by Devi — 380 L.
            </p>
          </div>
          <p className="font-mono text-[11px] text-muted-foreground">value = [{marks.map((x) => `"${x}"`).join(", ")}]</p>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- hover card (atom) ----------

function MemberCard({ p }: { p: (typeof PEOPLE)[number] }) {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <Initials name={p.name} className="size-10 text-xs" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold">{p.name}</p>
          <p className="truncate text-xs text-muted-foreground">{p.email}</p>
          <div className="flex flex-wrap gap-1 pt-1">
            <Badge variant="outline" className="h-5 gap-1 text-[10px]"><Building2 className="size-3" />{p.org}</Badge>
            <Badge variant="secondary" className="h-5 text-[10px] capitalize">{p.role}</Badge>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 border-t pt-2 text-[11px]">
        <span className="flex items-center gap-1 text-muted-foreground"><Clock3 className="size-3" /> seen {p.seen}</span>
        <span className={cn("flex items-center gap-1", p.mfa ? "text-tone-success" : "text-tone-warning")}>
          {p.mfa ? <ShieldCheck className="size-3" /> : <CircleAlert className="size-3" />} {p.mfa ? "MFA enrolled" : "MFA missing"}
        </span>
      </div>
    </div>
  )
}

function Mention({ p, side }: { p: (typeof PEOPLE)[number]; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <HoverCard openDelay={250} closeDelay={120}>
      <HoverCardTrigger asChild>
        <a href={`#member-${p.id}`} onClick={(e) => e.preventDefault()} className="font-medium text-primary underline decoration-primary/40 decoration-dotted underline-offset-4 hover:decoration-solid">@{p.name.split(" ")[0]}</a>
      </HoverCardTrigger>
      <HoverCardContent side={side} className="w-72"><MemberCard p={p} /></HoverCardContent>
    </HoverCard>
  )
}

function StationCardBody({ station }: { station: (typeof FLEET)[number] }) {
  return (
    <>
              <div className="space-y-2 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-muted-foreground">{station.id}</span>
                  <Badge variant="outline" className="h-5 gap-1 border-tone-warning/40 text-[10px] text-tone-warning"><Dot status={station.status} />{station.status}</Badge>
                </div>
                <p className="text-sm font-semibold">{station.name}</p>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]"><span className="flex items-center gap-1"><Fuel className="size-3" /> Tank fill</span><span className="tabular-nums">{station.fill}% · 1,440 / 1,500 L</span></div>
                  <Progress value={station.fill} className="h-1.5 bg-muted" indicatorClassName="bg-tone-warning" />
                </div>
              </div>
              <div className="flex items-center gap-2 border-t bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                <Truck className="size-3" /> Next pickup 14:00 · Devi's route
              </div>
    </>
  )
}

export function HoverCardPage() {
  const [open, setOpen] = useState(false)
  const [delay, setDelay] = useState("250")
  const station = FLEET[1]!
  return (
    <Page title="Hover card" description="Preview on hover/focus for sighted mouse users. Never the only path to information — the link still navigates. Not for actions · atom">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Inline mentions in prose">
          <Panel className="text-sm leading-7">
            <Mention p={PEOPLE[1]!} /> scheduled the pickup, <Mention p={PEOPLE[2]!} /> runs the Nusantara crew, and <Mention p={PEOPLE[3]!} side="top" /> (Bangchak) only has viewer access. Escalations go to <Mention p={PEOPLE[0]!} side="right" />.
          </Panel>
        </Spec>

        <Spec level="atom" title="Station preview — status, fill meter, footer">
          <HoverCard openDelay={150}>
            <HoverCardTrigger asChild>
              <Button variant="outline" size="sm" className="gap-2 font-mono"><Dot status={station.status} /> {station.id}</Button>
            </HoverCardTrigger>
            <HoverCardContent align="start" className="w-80 p-0"><StationCardBody station={station} /></HoverCardContent>
          </HoverCard>
          <p className="text-xs text-muted-foreground">Hover the chip. The same body renders inline below so both themes can be reviewed without hovering.</p>
        </Spec>

        <Spec level="atom" title="Controlled open + delay">
          <div className="flex flex-wrap items-center gap-3">
            <HoverCard open={open} onOpenChange={setOpen} openDelay={Number(delay)} closeDelay={100}>
              <HoverCardTrigger asChild>
                <Button size="sm" variant="secondary"><Users /> Nusantara members</Button>
              </HoverCardTrigger>
              <HoverCardContent className="w-64 space-y-1.5">
                {PEOPLE.filter((p) => p.org !== "Noovoleum").map((p) => (
                  <div key={p.id} className="flex items-center gap-2 text-sm"><Initials name={p.name} className="size-6" />{p.name}<span className="ml-auto text-[10px] text-muted-foreground">{p.org}</span></div>
                ))}
              </HoverCardContent>
            </HoverCard>
            <ToggleGroup type="single" size="sm" variant="outline" value={delay} onValueChange={(v) => v && setDelay(v)} aria-label="Open delay">
              {["0", "250", "700"].map((d) => <ToggleGroupItem key={d} value={d} className="px-2 font-mono text-[11px]">{d}ms</ToggleGroupItem>)}
            </ToggleGroup>
            <Toggle size="sm" variant="outline" pressed={open} onPressedChange={setOpen} className="h-8 px-2.5 text-xs">{open ? "Forced open" : "Force open"}</Toggle>
            <span className="font-mono text-[11px] text-muted-foreground">open={String(open)}</span>
          </div>
        </Spec>

        <Spec level="atom" title="Placement — side × align">
          <div className="grid grid-cols-4 gap-2">
            {(["top", "right", "bottom", "left"] as const).map((side) => (
              <HoverCard key={side} openDelay={100}>
                <HoverCardTrigger asChild><Button size="sm" variant="outline" className="font-mono text-xs">{side}</Button></HoverCardTrigger>
                <HoverCardContent side={side} className="w-56 text-xs">
                  <p className="font-medium">side="{side}"</p>
                  <p className="text-muted-foreground">Flips automatically when it would collide with the viewport.</p>
                </HoverCardContent>
              </HoverCard>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Contents — rendered inline (static review)" className="lg:col-span-2">
          <div className="grid gap-3 md:grid-cols-3">
            {PEOPLE.slice(1, 3).map((p) => (
              <div key={p.id} className="rounded-md border bg-popover p-4 text-popover-foreground shadow-md"><MemberCard p={p} /></div>
            ))}
            <div className="rounded-md border bg-popover text-popover-foreground shadow-md"><StationCardBody station={station} /></div>
          </div>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- progress (atom) ----------

function useTicker(running: boolean, step: number, ms: number, onDone?: () => void) {
  const [v, setV] = useState(0)
  useEffect(() => {
    if (!running) return
    if (v >= 100) { onDone?.(); return }
    const t = setTimeout(() => setV((x) => Math.min(100, x + step)), ms)
    return () => clearTimeout(t)
  }, [running, v, step, ms, onDone])
  return [v, setV] as const
}

const UPLOADS = [
  { name: "noovoleum-members.csv", size: "84 KB", step: 9 },
  { name: "SW-JK-00419-gauge.jpg", size: "2.1 MB", step: 4 },
  { name: "bangchak-stations.xlsx", size: "640 KB", step: 6 },
]

function UploadRow({ f, running }: { f: (typeof UPLOADS)[number]; running: boolean }) {
  const [v] = useTicker(running, f.step, 160)
  const done = v >= 100
  return (
    <div className="flex items-center gap-3 rounded-md border px-3 py-2">
      <FileSpreadsheet className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex justify-between gap-2 text-xs">
          <span className="truncate">{f.name}</span>
          <span className={cn("shrink-0 tabular-nums", done ? "text-tone-success" : "text-muted-foreground")}>{done ? "Uploaded" : `${v}% · ${f.size}`}</span>
        </div>
        <Progress value={v} className="h-1.5" indicatorClassName={done ? "bg-tone-success" : undefined} />
      </div>
      {done && <Check className="size-4 text-tone-success" />}
    </div>
  )
}

const tone = (v: number) => (v >= 90 ? "bg-tone-error" : v >= 75 ? "bg-tone-warning" : "bg-tone-success")

export function ProgressPage() {
  const [running, setRunning] = useState(false)
  const [v, setV] = useTicker(running, 3, 90)
  const [uploadKey, setUploadKey] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [step, setStep] = useState(1)
  const steps = ["Org details", "Invite members", "Register stations", "Review"]
  return (
    <Page title="Progress" description="Radix Progress — role=progressbar with aria-valuenow. Work moving toward done; for measured levels use Meters. Always print the number · atom">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Heights — h-1 / h-2 / h-3">
          <div className="space-y-3">
            {["h-1", "h-2", "h-3"].map((h, i) => (
              <div key={h} className="grid grid-cols-[2.5rem_1fr_2.5rem] items-center gap-3">
                <span className="font-mono text-[10px] text-muted-foreground">{h}</span>
                <Progress value={35 + i * 20} className={h} />
                <span className="text-right text-xs tabular-nums text-muted-foreground">{35 + i * 20}%</span>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Threshold tones — fleet tank fill">
          <div className="space-y-2">
            {FLEET.slice(0, 5).map((s) => (
              <div key={s.id} className="grid grid-cols-[6.5rem_1fr_2.5rem] items-center gap-3">
                <span className="font-mono text-[11px]">{s.id}</span>
                <Progress value={s.fill} className="h-2 bg-muted" indicatorClassName={tone(s.fill)} />
                <span className="text-right text-xs tabular-nums text-muted-foreground">{s.fill}%</span>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Controlled — start / pause / reset">
          <div className="space-y-2">
            <div className="flex justify-between text-xs">
              <span className="flex items-center gap-1.5"><Fuel className="size-3.5" /> Syncing SW-BK-00207 telemetry (Bangchak)</span>
              <span className="tabular-nums text-muted-foreground">{v}%{v >= 100 && " · done"}</span>
            </div>
            <Progress value={v} aria-label="Telemetry sync" />
            <div className="flex gap-2">
              <Button size="xs" onClick={() => { if (v >= 100) setV(0); setRunning(true) }} disabled={running && v < 100}><Play /> {v >= 100 ? "Run again" : v > 0 ? "Resume" : "Start"}</Button>
              <Button size="xs" variant="outline" onClick={() => setRunning(false)} disabled={!running || v >= 100}><Pause /> Pause</Button>
              <Button size="xs" variant="ghost" onClick={() => { setRunning(false); setV(0) }}><RotateCcw /> Reset</Button>
            </div>
          </div>
        </Spec>

        <Spec level="atom" title="Indeterminate — unknown duration">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">Waiting on JWKS fetch from auth.noovoleum.dev…</span>
              <div role="progressbar" aria-label="Loading" className="relative h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="absolute inset-y-0 w-1/3 animate-[ds-indeterminate_1.2s_ease-in-out_infinite] rounded-full bg-primary" />
              </div>
            </div>
            <style>{"@keyframes ds-indeterminate{0%{left:-35%}100%{left:100%}}"}</style>
            <p className="text-[11px] text-muted-foreground">Switch to determinate the moment a total is known.</p>
          </div>
        </Spec>

        <Spec level="atom" title="Upload queue — per-file progress">
          <div className="space-y-2">
            {UPLOADS.map((f) => <UploadRow key={`${uploadKey}-${f.name}`} f={f} running={uploading} />)}
            <div className="flex gap-2">
              <Button size="xs" onClick={() => { setUploadKey((k) => k + 1); setUploading(true) }}><Upload /> {uploading ? "Restart" : "Upload 3 files"}</Button>
              <Button size="xs" variant="ghost" onClick={() => { setUploadKey((k) => k + 1); setUploading(false) }}>Clear</Button>
            </div>
          </div>
        </Spec>

        <Spec level="atom" title="Stepped — onboarding Bangchak">
          <div className="space-y-3">
            <div className="flex justify-between text-xs"><span className="font-medium">Step {step} of {steps.length} · {steps[step - 1]}</span><span className="tabular-nums text-muted-foreground">{Math.round((step / steps.length) * 100)}%</span></div>
            <Progress value={(step / steps.length) * 100} />
            <ol className="grid grid-cols-4 gap-1 text-[10px]">
              {steps.map((s, i) => (
                <li key={s} className={cn("flex items-center gap-1", i < step ? "text-foreground" : "text-muted-foreground")}>
                  <span className={cn("grid size-4 shrink-0 place-items-center rounded-full border text-[9px]", i < step - 1 && "border-primary bg-primary text-primary-foreground", i === step - 1 && "border-primary text-primary")}>
                    {i < step - 1 ? <Check className="size-2.5" /> : i + 1}
                  </span>
                  <span className="truncate">{s}</span>
                </li>
              ))}
            </ol>
            <div className="flex gap-2">
              <Button size="xs" variant="outline" disabled={step === 1} onClick={() => setStep((s) => s - 1)}>Back</Button>
              <Button size="xs" disabled={step === steps.length} onClick={() => setStep((s) => s + 1)}>Continue</Button>
            </div>
          </div>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- command menu (atom) ----------

type Action = { id: string; label: string; icon: LucideIcon; shortcut?: string; group: string; keywords: string[] }

const ACTIONS: Action[] = [
  { id: "invite", label: "Invite member…", icon: UserPlus, shortcut: "⌘I", group: "Suggestions", keywords: ["add", "user"] },
  { id: "station", label: "Register station…", icon: MapPin, shortcut: "⌘N", group: "Suggestions", keywords: ["new", "box", "sw"] },
  { id: "rotate", label: "Rotate signing key", icon: KeyRound, group: "Suggestions", keywords: ["jwks", "security"] },
  { id: "pickup", label: "Schedule pickup", icon: Truck, shortcut: "⌘P", group: "Operations", keywords: ["route", "truck"] },
  { id: "export", label: "Export members CSV", icon: FileSpreadsheet, shortcut: "⌘E", group: "Operations", keywords: ["download"] },
  { id: "settings", label: "Org settings", icon: Settings2, shortcut: "⌘,", group: "Account", keywords: ["preferences"] },
  { id: "signout", label: "Sign out", icon: LogOut, shortcut: "⇧⌘Q", group: "Account", keywords: ["logout"] },
]

const COLUMNS = ["Station", "Org", "Status", "Fill", "Last seen", "Litres", "Route"]

function KeyHints({ extra }: { extra?: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-t bg-muted/40 px-3 py-1.5 text-[10px] text-muted-foreground">
      <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
      <span className="flex items-center gap-1"><Kbd><CornerDownLeft className="size-2.5" /></Kbd> select</span>
      {extra}
      <span className="ml-auto flex items-center gap-1"><Kbd>esc</Kbd> close</span>
    </div>
  )
}

function InlineMenu() {
  const [log, setLog] = useState<string[]>([])
  const run = (label: string) => setLog((l) => [`${new Date().toLocaleTimeString("en-GB")} · ${label}`, ...l].slice(0, 5))
  const groups = [...new Set(ACTIONS.map((a) => a.group))]
  return (
    <div className="grid gap-3 md:grid-cols-[1fr_14rem]">
      <Command className="rounded-lg border shadow-sm">
        <CommandInput placeholder="Type a command or station id…" />
        <CommandList className="max-h-[21.5rem]">
          <CommandEmpty>No command matches.</CommandEmpty>
          {groups.map((g, gi) => (
            <Fragment key={g}>
              {gi > 0 && <CommandSeparator />}
              <CommandGroup heading={g}>
                {ACTIONS.filter((a) => a.group === g).map((a) => (
                  <CommandItem key={a.id} value={a.label} keywords={a.keywords} onSelect={() => run(a.label)}>
                    <a.icon /> {a.label}
                    {a.shortcut && <CommandShortcut>{a.shortcut}</CommandShortcut>}
                  </CommandItem>
                ))}
              </CommandGroup>
            </Fragment>
          ))}
          <CommandSeparator />
          <CommandGroup heading="Stations">
            {FLEET.map((s) => (
              <CommandItem key={s.id} value={`${s.id} ${s.name}`} keywords={[s.org, s.status]} onSelect={() => run(`Open ${s.id}`)}>
                <Dot status={s.status} />
                <span className="font-mono text-xs">{s.id}</span>
                <span className="truncate text-muted-foreground">{s.name}</span>
                <span className="ml-auto text-[10px] text-muted-foreground">{s.org}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
        <KeyHints />
      </Command>
      <div className="flex flex-col rounded-lg border">
        <p className="border-b px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Run log · {log.length}</p>
        {log.length === 0
          ? <p className="p-3 text-xs text-muted-foreground">Select an item with ↵ or a click — it lands here.</p>
          : <ul className="divide-y font-mono text-[11px]">{log.map((l, i) => <li key={i} className={cn("px-3 py-1.5", i > 0 && "text-muted-foreground")}>{l}</li>)}</ul>}
        <div className="mt-auto space-y-1 border-t p-3 text-[11px] text-muted-foreground">
          <p className="font-medium text-foreground">Try typing</p>
          {["bekasi", "jwks", "route", "nusantara"].map((t) => <p key={t} className="font-mono">"{t}" <span className="font-sans">→ matches via keywords</span></p>)}
        </div>
      </div>
    </div>
  )
}

function ChecklistMenu() {
  const [cols, setCols] = useState<string[]>(["Station", "Org", "Status", "Fill"])
  const toggle = (c: string) => setCols((s) => (s.includes(c) ? s.filter((x) => x !== c) : COLUMNS.filter((x) => s.includes(x) || x === c)))
  return (
    <div className="space-y-2">
      <Command className="rounded-lg border">
        <CommandInput placeholder="Toggle columns…" />
        <CommandList className="max-h-56">
          <CommandEmpty>No column.</CommandEmpty>
          <CommandGroup heading={`Visible columns · ${cols.length}/${COLUMNS.length}`}>
            {COLUMNS.map((c) => {
              const on = cols.includes(c)
              return (
                <CommandItem key={c} value={c} onSelect={() => toggle(c)} data-checked={on} aria-checked={on}>
                  <span className={cn("grid size-4 place-items-center rounded-[4px] border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50")}>
                    {on && <Check className="size-3 text-current" />}
                  </span>
                  {c}
                </CommandItem>
              )
            })}
          </CommandGroup>
        </CommandList>
        <div className="flex items-center gap-2 border-t px-2 py-1.5">
          <Button size="xs" variant="ghost" onClick={() => setCols([...COLUMNS])}>All</Button>
          <Button size="xs" variant="ghost" onClick={() => setCols(["Station"])}>Reset</Button>
          <span className="ml-auto text-[10px] text-muted-foreground"><Kbd><CornerDownLeft className="size-2.5" /></Kbd> toggles</span>
        </div>
      </Command>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/50"><tr>{cols.map((c) => <th key={c} className="px-2 py-1.5 text-left font-medium">{c}</th>)}</tr></thead>
          <tbody>
            {FLEET.slice(0, 2).map((s) => (
              <tr key={s.id} className="border-t">
                {cols.map((c) => (
                  <td key={c} className="px-2 py-1.5">
                    {c === "Station" ? <span className="font-mono">{s.id}</span> : c === "Org" ? s.org : c === "Status" ? <span className="flex items-center gap-1.5"><Dot status={s.status} />{s.status}</span>
                      : c === "Fill" ? `${s.fill}%` : c === "Last seen" ? "2 min ago" : c === "Litres" ? `${Math.round(s.fill * 15)} L` : "Devi · R-07"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function EmptyStateMenu() {
  const [q, setQ] = useState("SW-ZZ-99999")
  return (
    <Command className="rounded-lg border" query={q} onQueryChange={setQ}>
      <CommandInput placeholder="Search stations…" />
      <CommandList className="max-h-56">
        <CommandEmpty className="flex flex-col items-center gap-2 px-4 py-6 text-center">
          <span className="grid size-9 place-items-center rounded-full bg-muted"><SearchX className="size-4 text-muted-foreground" /></span>
          <span className="text-sm font-medium">No station matches "{q}"</span>
          <span className="text-xs text-muted-foreground">Ids look like SW-JK-00412. Check the org filter or register it.</span>
          <span className="flex gap-2 pt-1">
            <Button size="xs" variant="outline" onClick={() => setQ("")}>Clear search</Button>
            <Button size="xs" onClick={() => toast.success("Draft station created", { description: `${q.toUpperCase()} · assign an org to activate` })}><MapPin /> Register {q || "station"}</Button>
          </span>
        </CommandEmpty>
        <CommandGroup heading="Stations">
          {FLEET.map((s) => (
            <CommandItem key={s.id} value={`${s.id} ${s.name}`} onSelect={() => setQ(s.id)}>
              <Dot status={s.status} /><span className="font-mono text-xs">{s.id}</span><span className="truncate text-muted-foreground">{s.name}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

// Palette with nested pages: root → "Assign station to…" → member. Backspace on empty input pops a page.
function PaletteDialog() {
  const [open, setOpen] = useState(false)
  const [pages, setPages] = useState<string[]>([])
  const [q, setQ] = useState("")
  const [compact, setCompact] = useState(false)
  const page = pages[pages.length - 1]
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") { e.preventDefault(); setOpen((o) => !o) }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const close = (msg: string, desc: string) => { setOpen(false); setPages([]); setQ(""); toast.success(msg, { description: desc }) }
  const push = (p: string) => { setPages((s) => [...s, p]); setQ("") }
  const station = useMemo(() => FLEET.find((s) => s.id === pages[1]), [pages])
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="w-80 max-w-full justify-start gap-2 text-muted-foreground" onClick={() => setOpen(true)}>
          <Search className="size-4" /> Search or jump to…
          <span className="ml-auto flex gap-0.5"><Kbd>⌘</Kbd><Kbd>J</Kbd></span>
        </Button>
        <span className="text-xs text-muted-foreground">Try: Assign station → pick a station → pick a member. <Kbd>⌫</Kbd> goes back.</span>
      </div>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setPages([]); setQ("") } }}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-xl" showCloseButton={false}>
          <DialogTitle className="sr-only">Command palette</DialogTitle>
          <Command query={q} onQueryChange={setQ} onKeyDown={(e) => { if (e.key === "Backspace" && !q && pages.length) { e.preventDefault(); setPages((s) => s.slice(0, -1)) } }}>
            {pages.length > 0 && (
              <div className="flex items-center gap-1 border-b px-3 pt-2.5 pb-2 text-[11px]">
                <button type="button" onClick={() => setPages((s) => s.slice(0, -1))} className="flex items-center gap-1 rounded px-1 text-muted-foreground hover:bg-accent" aria-label="Back"><ArrowLeft className="size-3" /></button>
                {["Home", ...pages].map((p, i) => <span key={i} className={cn("rounded border px-1.5 py-0.5 font-mono", i === pages.length ? "bg-accent" : "text-muted-foreground")}>{p === "assign" ? "Assign station" : p}</span>)}
              </div>
            )}
            <CommandInput className="h-11"
              placeholder={page === "assign" ? "Which station?" : page ? `Assign ${page} to…` : "What do you need?"} />
            <CommandList className={cn("max-h-80", compact && "[&_[data-slot=command-item]]:py-0.5 [&_[data-slot=command-item]]:text-xs")}>
              <CommandEmpty>Nothing here. <Kbd>⌫</Kbd> to go back.</CommandEmpty>
              {!page && (
                <>
                  <CommandGroup heading="Actions">
                    <CommandItem onSelect={() => push("assign")}><Truck /> Assign station to member…<CommandShortcut>→</CommandShortcut></CommandItem>
                    <CommandItem onSelect={() => close("Invite drafted", "Raisal → new member · Noovoleum")}><UserPlus /> Invite member<CommandShortcut>⌘I</CommandShortcut></CommandItem>
                    <CommandItem onSelect={() => close("Export started", "noovoleum-members-2026-11-17.csv")}><FileSpreadsheet /> Export members<CommandShortcut>⌘E</CommandShortcut></CommandItem>
                  </CommandGroup>
                  <CommandSeparator />
                  <CommandGroup heading="Preferences">
                    <CommandItem onSelect={() => setCompact((c) => !c)}>
                      {compact ? <List /> : <Rows3 />} {compact ? "Comfortable rows" : "Compact rows"}
                      <CommandShortcut>stays open</CommandShortcut>
                    </CommandItem>
                    <CommandItem disabled><Columns3 /> Table columns (disabled)</CommandItem>
                  </CommandGroup>
                  <CommandSeparator />
                  <CommandGroup heading="Members">
                    {PEOPLE.map((p) => (
                      <CommandItem key={p.id} value={`${p.name} ${p.email}`} keywords={[p.org]} onSelect={() => close(`Opened ${p.name}`, `${p.org} · ${p.role}`)}>
                        <Initials name={p.name} className="size-5 text-[9px]" /> {p.name}
                        <span className="ml-auto text-[10px] text-muted-foreground">{p.org}</span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
              {page === "assign" && (
                <CommandGroup heading="Stations">
                  {FLEET.map((s) => (
                    <CommandItem key={s.id} value={`${s.id} ${s.name}`} onSelect={() => push(s.id)}>
                      <Dot status={s.status} /><span className="font-mono text-xs">{s.id}</span><span className="truncate text-muted-foreground">{s.name}</span>
                      <CommandShortcut>→</CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {station && (
                <CommandGroup heading={`Assign ${station.id} · ${station.name}`}>
                  {PEOPLE.map((p) => (
                    <CommandItem key={p.id} value={p.name} onSelect={() => close("Station assigned", `${station.id} → ${p.name} (${p.org})`)}>
                      <Initials name={p.name} className="size-5 text-[9px]" /> {p.name}
                      <span className="ml-auto text-[10px] capitalize text-muted-foreground">{p.role}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
            </CommandList>
            <KeyHints extra={<span className="flex items-center gap-1"><Kbd>⌫</Kbd> back</span>} />
          </Command>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function CommandMenuPage() {
  return (
    <Page title="Command menu" description="ui-sdk Command — fuzzy filtering over value + keywords, grouped results, keyboard-first. Inline as a picker, or in a Dialog as the ⌘K palette · atom">
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Inline — groups, icons, shortcuts, run log" className="lg:col-span-2">
          <InlineMenu />
        </Spec>
        <Spec level="atom" title="Checkbox items — toggle table columns">
          <ChecklistMenu />
        </Spec>
        <Spec level="atom" title="Empty state — recovery actions in the empty slot">
          <EmptyStateMenu />
        </Spec>
        <Spec level="atom" title="Dialog palette — nested pages, breadcrumb, ⌘J" className="lg:col-span-2">
          <PaletteDialog />
        </Spec>
      </div>
      <Panel className="bg-muted/50 text-sm text-muted-foreground">
        Give every item a stable <span className="font-mono">value</span> (ids, not display copy) plus <span className="font-mono">keywords</span> for synonyms. Items that open a sub-page end in "…" and show →.
      </Panel>
    </Page>
  )
}
