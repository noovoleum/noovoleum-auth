import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import {
  Bold, Copy, Download, Eye, EyeOff, Fuel, Globe, Hash, Mail, Paperclip, RefreshCw, Search, Trash2, Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/utils"
import { copyText, Kbd, Meter, Page, Panel, Spec, STATIONS } from "./shared"

// ---------- input groups (atom) ----------

const fileLabels = (list: FileList | null) =>
  (list ? Array.from(list) : []).map((f) => `${f.name} · ${(f.size / 1024).toFixed(1)} KB`)

// Addon shell: an input with leading/trailing segments sharing one border.
function Addon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("flex items-center border-input bg-muted px-3 text-sm text-muted-foreground", className)}>{children}</span>
  )
}

export function InputGroupsPage() {
  const [reveal, setReveal] = useState(false)
  const [files, setFiles] = useState<string[]>([])
  const [slug, setSlug] = useState("nusantara")
  const slugOk = /^[a-z0-9-]{3,32}$/.test(slug)
  return (
    <Page title="Input groups" description="One Input primitive, composed with addons. Height follows the button scale: 32 / 36 / 40px.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Sizes">
          <div className="space-y-2">
            <Input className="h-8 text-xs md:text-xs" placeholder="sm · h-8 · dense table filters" />
            <Input placeholder="default · h-9 · forms" />
            <Input className="h-10" placeholder="lg · h-10 · sign-in, hero search" />
          </div>
        </Spec>

        <Spec level="atom" title="States">
          <div className="space-y-2">
            <Input defaultValue="SW-JK-00412" readOnly className="bg-muted/50 font-mono" aria-label="Read-only station id" />
            <Input defaultValue="Kemang Raya" disabled aria-label="Disabled station name" />
            <Field data-invalid>
              <Input defaultValue="sw-jk-412" aria-invalid aria-label="Invalid station id" className="font-mono" />
              <FieldError>Station ids look like SW-XX-XXXXX.</FieldError>
            </Field>
          </div>
        </Spec>

        <Spec level="atom" title="Prefix — icon & text addon">
          <div className="space-y-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input placeholder="Search stations…" className="pl-8" aria-label="Search stations" />
            </div>
            <div className="relative">
              <Mail className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input type="email" placeholder="devi@noovoleum.com" className="pl-8" aria-label="Email" />
            </div>
            <div className="flex">
              <Addon className="rounded-l-md border border-r-0"><Globe className="mr-1.5 size-3.5" /> https://</Addon>
              <Input defaultValue="nexus.noovoleum.com/callback" className="rounded-l-none" aria-label="Redirect URI" />
            </div>
          </div>
        </Spec>

        <Spec level="atom" title="Suffix — unit, action, both sides">
          <div className="space-y-2">
            <div className="flex">
              <Input type="number" defaultValue={1240} className="rounded-r-none" aria-label="Tank capacity" />
              <Addon className="rounded-r-md border border-l-0">litres</Addon>
            </div>
            <div className="relative">
              <Input type={reveal ? "text" : "password"} defaultValue="nv_demo_not-a-real-token" className="pr-10 font-mono" aria-label="API token" />
              <Button type="button" variant="ghost" size="icon" className="absolute right-0.5 top-0.5 size-8"
                aria-label={reveal ? "Hide token" : "Reveal token"} onClick={() => setReveal((r) => !r)}>
                {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </Button>
            </div>
            <div className="flex">
              <Addon className="rounded-l-md border border-r-0">Rp</Addon>
              <Input type="number" defaultValue={6500} className="rounded-none" aria-label="Buy price per litre" />
              <Addon className="rounded-r-md border border-l-0">/ L</Addon>
            </div>
            <div className="flex gap-0">
              <Input readOnly value="client_nexus_01HZX4" className="rounded-r-none font-mono" aria-label="Client id" />
              <Button variant="outline" className="rounded-l-none border-l-0" onClick={() => copyText("client_nexus_01HZX4", "Copied client id")}>
                <Copy className="size-4" /> Copy
              </Button>
            </div>
          </div>
        </Spec>

        <Spec level="atom" title="Live validation — slug with prefix">
          <Field data-invalid={!slugOk}>
            <FieldLabel htmlFor="ds-slug">Org slug</FieldLabel>
            <div className="flex">
              <Addon className="rounded-l-md border border-r-0 font-mono text-xs">auth.noovoleum.dev/o/</Addon>
              <Input id="ds-slug" value={slug} onChange={(e) => setSlug(e.target.value)} aria-invalid={!slugOk} className="rounded-l-none font-mono" />
            </div>
            {slugOk
              ? <FieldDescription>3–32 chars, lowercase, digits, dashes.</FieldDescription>
              : <FieldError>3–32 chars, lowercase letters, digits and dashes only.</FieldError>}
          </Field>
        </Spec>

        <Spec level="atom" title="File input">
          <div className="space-y-2">
            <Input type="file" aria-label="Upload station manifest" accept=".csv,.json" multiple
              onChange={(e) => setFiles(fileLabels(e.target.files))} />
            <label className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed p-4 text-center transition-colors hover:bg-muted/50">
              <Upload className="size-5 text-muted-foreground" />
              <span className="text-sm font-medium">Drop a station manifest</span>
              <span className="text-xs text-muted-foreground">CSV or JSON · SW-XX-XXXXX ids · max 2 MB</span>
              <input type="file" className="sr-only" accept=".csv,.json" multiple
                onChange={(e) => setFiles(fileLabels(e.target.files))} />
            </label>
            {files.length > 0 && (
              <ul className="space-y-1">
                {files.map((f) => (
                  <li key={f} className="flex items-center gap-2 rounded-md border px-2 py-1 font-mono text-xs"><Paperclip className="size-3" /> {f}</li>
                ))}
              </ul>
            )}
          </div>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- kbd + tooltips (atom) ----------

const SHORTCUTS = [
  { keys: ["⌘", "K"], what: "Find a section / jump to" },
  { keys: ["G", "M"], what: "Go to members" },
  { keys: ["G", "S"], what: "Go to stations" },
  { keys: ["/"], what: "Focus table filter" },
  { keys: ["Esc"], what: "Close overlay, clear selection" },
  { keys: ["⇧", "?"], what: "Show all shortcuts" },
]

export function KbdTooltipsPage() {
  return (
    <Page title="Kbd & tooltips" description="Tooltips label, never explain — one short phrase plus the shortcut. Anything longer belongs in a Popover.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Kbd — single, chord, inline">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Kbd>Esc</Kbd><Kbd>/</Kbd><Kbd>⌘</Kbd><Kbd>⇧</Kbd><Kbd>⌥</Kbd><Kbd>↵</Kbd><Kbd>↑</Kbd><Kbd>↓</Kbd>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="flex items-center gap-1"><Kbd>⌘</Kbd><Kbd>K</Kbd></span>
              <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd>+<Kbd>K</Kbd></span>
              <span className="flex items-center gap-1"><Kbd>G</Kbd><span className="text-xs text-muted-foreground">then</span><Kbd>M</Kbd></span>
            </div>
            <p className="text-sm text-muted-foreground">Press <Kbd>/</Kbd> to filter, <Kbd>Esc</Kbd> to clear.</p>
          </div>
        </Spec>

        <Spec level="atom" title="Shortcut legend">
          <div className="divide-y rounded-lg border">
            {SHORTCUTS.map((s) => (
              <div key={s.what} className="flex items-center justify-between px-3 py-1.5 text-sm">
                <span>{s.what}</span>
                <span className="flex gap-1">{s.keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</span>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Tooltip sides">
          <TooltipProvider delayDuration={0}>
            <div className="flex flex-wrap gap-2">
              {(["top", "right", "bottom", "left"] as const).map((side) => (
                <Tooltip key={side}>
                  <TooltipTrigger asChild><Button variant="outline" size="sm">{side}</Button></TooltipTrigger>
                  <TooltipContent side={side}>Opens on the {side}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </TooltipProvider>
        </Spec>

        <Spec level="atom" title="Delay — 0ms vs app default 300ms vs 700ms">
          <div className="flex flex-wrap gap-2">
            {[0, 300, 700].map((d) => (
              <TooltipProvider key={d} delayDuration={d}>
                <Tooltip>
                  <TooltipTrigger asChild><Button variant="outline" size="sm" className="font-mono">{d}ms</Button></TooltipTrigger>
                  <TooltipContent>delayDuration={d}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Icon toolbar — tooltip + shortcut">
          <TooltipProvider delayDuration={0}>
            <div className="inline-flex items-center gap-0.5 rounded-lg border p-1">
              {[
                { Icon: RefreshCw, label: "Refresh", keys: ["R"] },
                { Icon: Download, label: "Export CSV", keys: ["⌘", "E"] },
                { Icon: Hash, label: "Copy station id", keys: ["⌘", "⇧", "C"] },
                { Icon: Bold, label: "Highlight", keys: ["⌘", "B"] },
              ].map(({ Icon, label, keys }) => (
                <Tooltip key={label}>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-8" aria-label={label}><Icon className="size-4" /></Button>
                  </TooltipTrigger>
                  <TooltipContent className="flex items-center gap-2">
                    {label}
                    <span className="flex gap-0.5">{keys.map((k) => <kbd key={k} className="rounded bg-background/20 px-1 font-mono text-[10px]">{k}</kbd>)}</span>
                  </TooltipContent>
                </Tooltip>
              ))}
              <Separator orientation="vertical" className="mx-1 h-5" />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8 text-destructive hover:text-destructive" aria-label="Delete station"><Trash2 className="size-4" /></Button>
                </TooltipTrigger>
                <TooltipContent>Delete — confirms first</TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </Spec>

        <Spec level="atom" title="Disabled trigger — wrap in a span">
          <TooltipProvider delayDuration={0}>
            <div className="flex flex-wrap items-center gap-3">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex rounded-md">
                    <Button disabled className="pointer-events-none">Rotate signing key</Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent>Owner role required — ask Raisal</TooltipContent>
              </Tooltip>
              <span className="text-xs text-muted-foreground">Disabled buttons swallow pointer events; the span carries the hover.</span>
            </div>
          </TooltipProvider>
        </Spec>
      </div>
    </Page>
  )
}

// ---------- meters & progress (atom) ----------

function tone(v: number) {
  return v >= 90 ? "bg-destructive" : v >= 75 ? "bg-warning" : "bg-positive"
}

export function MetersPage() {
  const [progress, setProgress] = useState(0)
  const [running, setRunning] = useState(false)
  useEffect(() => {
    if (!running) return
    if (progress >= 100) { setRunning(false); return }
    const t = setTimeout(() => setProgress((p) => Math.min(100, p + 7)), 180)
    return () => clearTimeout(t)
  }, [running, progress])

  return (
    <Page title="Meters & progress" description="Meter = a measured level (tank fill, quota). Progress = work moving toward done. Threshold colors: <75 positive · 75–89 warning · ≥90 destructive.">
      <div className="grid gap-6 lg:grid-cols-2">
        <Spec level="atom" title="Meter thresholds — tank fill">
          <div className="space-y-2.5">
            {STATIONS.map((s) => (
              <div key={s.id} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3 text-sm">
                <span className="font-mono text-xs">{s.id}</span>
                <Meter value={s.fill} className={tone(s.fill)} />
                <span className="text-right text-xs tabular-nums text-muted-foreground">{s.fill}%</span>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Heights — 4 / 8 / 12px">
          <div className="space-y-3">
            {["h-1", "h-2", "h-3"].map((h) => (
              <div key={h} className="flex items-center gap-3">
                <span className="w-8 font-mono text-[10px] text-muted-foreground">{h}</span>
                <div className={cn("w-full rounded-full bg-muted", h)}>
                  <div className={cn("rounded-full bg-primary", h)} style={{ width: "62%" }} />
                </div>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Segmented — MFA rollout 7 / 10 admins">
          <div className="space-y-1.5">
            <div className="flex gap-1">
              {Array.from({ length: 10 }, (_, i) => (
                <div key={i} className={cn("h-2 flex-1 rounded-sm", i < 7 ? "bg-positive" : "bg-muted")} />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">70% enrolled · 3 remaining (Budi, Sari, +1 Nusantara)</p>
          </div>
        </Spec>

        <Spec level="atom" title="Stacked — station fleet by status">
          {(() => {
            const parts = [
              { label: "Running", n: 41, cls: "bg-positive" },
              { label: "Warning", n: 6, cls: "bg-warning" },
              { label: "Maintenance", n: 3, cls: "bg-oil" },
              { label: "Error", n: 2, cls: "bg-destructive" },
              { label: "Offline", n: 4, cls: "bg-muted-foreground/40" },
            ]
            const total = parts.reduce((a, p) => a + p.n, 0)
            return (
              <div className="space-y-2">
                <div className="flex h-3 overflow-hidden rounded-full bg-muted">
                  {parts.map((p) => <div key={p.label} className={p.cls} style={{ width: `${(p.n / total) * 100}%` }} title={`${p.label} ${p.n}`} />)}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {parts.map((p) => (
                    <span key={p.label} className="flex items-center gap-1.5">
                      <span className={cn("size-2 rounded-full", p.cls)} /> {p.label}
                      <span className="tabular-nums text-muted-foreground">{p.n} · {Math.round((p.n / total) * 100)}%</span>
                    </span>
                  ))}
                </div>
              </div>
            )
          })()}
        </Spec>

        <Spec level="atom" title="Ring — CSS conic-gradient, no chart lib">
          <div className="flex flex-wrap items-center gap-5">
            {[{ v: 82, l: "Kemang" }, { v: 96, l: "Cilandak" }, { v: 41, l: "Dago" }].map((r) => (
              <div key={r.l} className="flex flex-col items-center gap-1">
                <div className="grid size-16 place-items-center rounded-full"
                  style={{ background: `conic-gradient(var(--${r.v >= 90 ? "destructive" : r.v >= 75 ? "warning" : "positive"}) ${r.v * 3.6}deg, var(--muted) 0deg)` }}>
                  <div className="grid size-12 place-items-center rounded-full bg-background text-xs font-semibold tabular-nums">{r.v}%</div>
                </div>
                <span className="text-[10px] text-muted-foreground">{r.l}</span>
              </div>
            ))}
          </div>
        </Spec>

        <Spec level="atom" title="Progress — determinate & indeterminate">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="flex items-center gap-1.5"><Fuel className="size-3.5" /> Syncing SW-JK-00412 telemetry</span>
                <span className="tabular-nums text-muted-foreground">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-2 rounded-full bg-primary transition-[width] duration-150" style={{ width: `${progress}%` }} />
              </div>
              <div className="flex gap-2">
                <Button size="xs" onClick={() => { setProgress(0); setRunning(true) }} disabled={running}>{progress === 100 ? "Run again" : "Start"}</Button>
                <Button size="xs" variant="outline" onClick={() => setRunning(false)} disabled={!running}>Pause</Button>
              </div>
            </div>
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">Indeterminate — waiting on JWKS fetch</span>
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Loading">
                <div className="h-1 w-1/3 animate-pulse rounded-full bg-primary" />
              </div>
            </div>
          </div>
        </Spec>
      </div>
      <Panel className="bg-muted/50 text-sm text-muted-foreground">
        Always print the number beside a bar. Color carries threshold, the label carries meaning — never color alone.
      </Panel>
    </Page>
  )
}
