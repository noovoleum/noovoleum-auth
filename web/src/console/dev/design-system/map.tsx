import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react"
import { toast } from "@/components/ui/toast"
import {
  ChevronUp, Clock3, Droplets, Fuel, Gauge, Layers, LocateFixed, Minus, Navigation, Plus, Search, TriangleAlert, Truck, WifiOff,
  Wrench, X,
} from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"
import { Page, Panel, Spec } from "./shared"

// Map tile template for the ucollect appadmin fleet map — hand-rolled, no map dependency.
// World = a fixed 1000×600 SVG "tile" plane; the viewport scales/pans it with one CSS transform.
// Markers live INSIDE the world and counter-scale (1/z), so positions stay exact through zoom
// transitions and marker/popup text renders at 1× once settled.
// Copy into the app: MAP_STATUS, StationMarker, ClusterMarker, StationPopup, MapLegend, ZoomControls.

// ---------- tokens & data ----------

export type MapStatus = "Online" | "Near full" | "Error" | "Maintenance" | "Offline"

// Every status has its own glyph as well as its color — never color alone.
export const MAP_STATUS: Record<MapStatus, { pin: string; text: string; dot: string; css: string; rank: number; icon: LucideIcon }> = {
  Online: { pin: "bg-tone-success", text: "text-tone-success", dot: "bg-tone-success", css: "var(--tone-success)", rank: 0, icon: Fuel },
  "Near full": { pin: "bg-tone-warning", text: "text-tone-warning", dot: "bg-tone-warning", css: "var(--tone-warning)", rank: 2, icon: Gauge },
  Error: { pin: "bg-tone-error", text: "text-tone-error", dot: "bg-tone-error", css: "var(--tone-error)", rank: 3, icon: TriangleAlert },
  Maintenance: { pin: "bg-tone-info", text: "text-tone-info", dot: "bg-tone-info", css: "var(--tone-info)", rank: 1, icon: Wrench },
  Offline: { pin: "bg-card", text: "text-tone-neutral", dot: "bg-tone-neutral", css: "var(--tone-neutral)", rank: 1, icon: WifiOff },
}
// Fill is a level, not a status: amber from 75%, never red (red = Error status only).
export const fillTone = (fill: number) => (fill >= 75 ? "bg-tone-warning" : "bg-tone-success")
const fillText = (fill: number) => (fill >= 75 ? "text-tone-warning" : "text-muted-foreground")
const STATUS_ORDER = Object.keys(MAP_STATUS) as MapStatus[]

type MapStation = {
  id: string; name: string; org: "Noovoleum" | "Nusantara" | "Bangchak"; status: MapStatus
  x: number; y: number; fill: number; seen: string
}

const S = (id: string, name: string, org: MapStation["org"], status: MapStatus, x: number, y: number, fill: number, seen = "2 min ago"): MapStation =>
  ({ id, name, org, status, x, y, fill, seen })

const MAP_STATIONS: MapStation[] = [
  S("SW-JK-00412", "Kemang Raya", "Noovoleum", "Online", 468, 372, 82),
  S("SW-JK-00419", "Cilandak Town Square", "Noovoleum", "Near full", 446, 412, 96, "4 min ago"),
  S("SW-JK-00433", "Pondok Indah Mall", "Noovoleum", "Online", 414, 396, 54),
  S("SW-JK-00438", "Blok M Square", "Noovoleum", "Online", 494, 336, 37, "1 min ago"),
  S("SW-JK-00451", "Fatmawati", "Noovoleum", "Error", 457, 392, 12, "18 min ago"),
  S("SW-JK-00466", "Senayan City", "Noovoleum", "Online", 466, 306, 63),
  S("SW-JK-00102", "Menteng Huis", "Noovoleum", "Maintenance", 524, 250, 0, "3 h ago"),
  S("SW-JK-00140", "Halim Perdanakusuma", "Noovoleum", "Online", 646, 384, 61),
  S("SW-JK-00120", "Sunter Mall", "Nusantara", "Online", 602, 160, 71),
  S("SW-JK-00127", "Kelapa Gading", "Nusantara", "Near full", 640, 176, 91, "6 min ago"),
  S("SW-JK-00131", "Tanjung Priok", "Nusantara", "Offline", 586, 120, 44, "2 d ago"),
  S("SW-BK-00207", "Summarecon Bekasi", "Bangchak", "Error", 812, 272, 12, "11 min ago"),
  S("SW-BK-00211", "Grand Galaxy", "Bangchak", "Online", 838, 302, 58),
  S("SW-BK-00215", "Harapan Indah", "Bangchak", "Online", 790, 236, 33),
  S("SW-BK-00222", "Bekasi Timur", "Bangchak", "Near full", 870, 262, 88, "9 min ago"),
  S("SW-TG-00064", "BSD Green Office", "Bangchak", "Offline", 150, 372, 67, "2 d ago"),
  S("SW-TG-00071", "Alam Sutera", "Nusantara", "Online", 196, 330, 49),
  S("SW-TG-00078", "Gading Serpong", "Nusantara", "Online", 172, 404, 22),
  S("SW-TG-00083", "Bintaro Sektor 9", "Noovoleum", "Maintenance", 292, 410, 0, "5 h ago"),
  S("SW-DP-00015", "Margonda Raya", "Nusantara", "Online", 488, 520, 76),
  S("SW-DP-00019", "UI Depok", "Nusantara", "Near full", 470, 550, 93, "3 min ago"),
  S("SW-DP-00022", "Cinere", "Noovoleum", "Online", 412, 498, 45),
]

const ZONES: { id: string; label: string; points: string; at: [number, number]; tone: string; hatch: boolean }[] = [
  // Zone hues stay OUT of the status palette: route = violet, territory = ink dashed, restricted = ink hatch.
  { id: "r07", label: "R-07 · Devi's area", points: "388,298 522,282 540,360 502,446 418,452 376,392", at: [392, 290], tone: "var(--flame)", hatch: false },
  { id: "bkx", label: "Bangchak territory", points: "758,206 904,218 910,324 822,338 762,302", at: [770, 344], tone: "var(--foreground)", hatch: false },
  { id: "hlm", label: "Restricted · Halim", points: "606,346 696,340 706,424 618,434", at: [604, 336], tone: "var(--foreground)", hatch: true },
]

const WORLD_W = 1000
const WORLD_H = 600
const ZOOMS = [0.75, 1.15, 1.75, 2.6, 3.8] as const // z0 fits the whole 1000×600 tile in a ~450px-tall viewport
const zIndexFor = (z: number) => 11 + ZOOMS.indexOf(z as (typeof ZOOMS)[number])
const fmtL = (fill: number) => `${Math.round(fill * 15).toLocaleString("en-US")} L`

// ---------- reusable template atoms ----------

export function StatusDot({ status, className }: { status: MapStatus; className?: string }) {
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", MAP_STATUS[status].dot, className)} />
}

// Teardrop pin, tip anchored at the station coordinate. Error pulses; Offline is hollow.
export function StationMarker({ status, selected, dimmed, label, onClick, className }: {
  status: MapStatus; selected?: boolean; dimmed?: boolean; label?: string; onClick?: () => void; className?: string
}) {
  const m = MAP_STATUS[status]
  return (
    <button type="button" data-map-ui onClick={onClick} aria-label={label ?? status} aria-pressed={selected}
      className={cn("group/pin relative flex w-max -translate-x-1/2 -translate-y-full flex-col items-center outline-none transition-opacity", dimmed && "opacity-35", className)}>
      {label && (
        <span className="pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 rounded bg-popover/95 px-1 py-px font-mono text-[9px] font-medium whitespace-nowrap text-popover-foreground shadow-sm ring-1 ring-border">
          {label}
        </span>
      )}
      <span className={cn(
        "relative grid size-7 rotate-45 place-items-center rounded-full rounded-br-none border-2 border-background shadow-md transition-transform duration-150 group-hover/pin:scale-110 group-focus-visible/pin:ring-2 group-focus-visible/pin:ring-ring",
        m.pin, status === "Offline" && "border-tone-neutral outline-1 outline-offset-1 outline-dashed outline-tone-neutral",
        selected && "scale-125 ring-4 ring-ring/35 group-hover/pin:scale-125",
      )}>
        {status === "Error" && <span className="absolute inset-0 animate-ping rounded-full rounded-br-none bg-tone-error/50" />}
        <span className="-rotate-45">
          <m.icon className={cn("size-3", status === "Offline" ? "text-tone-neutral" : "text-background")} strokeWidth={2.5} />
        </span>
      </span>
      <span className="mt-0.5 h-1 w-3 rounded-full bg-foreground/25 blur-[1px]" />
    </button>
  )
}

// Count badge with a conic status ring — the ring shows the mix, the number shows the volume.
export function ClusterMarker({ members, onClick }: { members: MapStatus[]; onClick?: () => void }) {
  const n = members.length
  let acc = 0
  const stops = STATUS_ORDER.flatMap((st) => {
    const c = members.filter((m) => m === st).length
    if (!c) return []
    const from = (acc / n) * 360
    acc += c
    return [`${MAP_STATUS[st].css} ${from}deg ${(acc / n) * 360}deg`]
  })
  const alerts = members.filter((m) => m === "Error").length
  const size = n >= 10 ? "size-11 text-sm" : n >= 5 ? "size-10 text-[13px]" : "size-9 text-xs"
  return (
    <button type="button" data-map-ui onClick={onClick} aria-label={`${n} stations, ${alerts} in error — zoom in`}
      className={cn("relative grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full p-[3px] shadow-lg transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none", size)}
      style={{ background: `conic-gradient(${stops.join(", ")})` }}>
      <span className="grid size-full place-items-center rounded-full bg-popover font-semibold tabular-nums text-popover-foreground">{n}</span>
      {alerts > 0 && (
        <span className="absolute -top-1 -right-1 grid size-4 place-items-center rounded-full border-2 border-background bg-tone-error text-[9px] font-bold text-background">{alerts}</span>
      )}
    </button>
  )
}

export function StationPopup({ s, pinned, onClose, className }: { s: MapStation; pinned?: boolean; onClose?: () => void; className?: string }) {
  const m = MAP_STATUS[s.status]
  return (
    <div data-map-ui className={cn("w-64 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-xl", className)}>
      <div className="h-1" style={{ background: m.css }} />
      <div className="space-y-2.5 p-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <p className="flex-1 font-mono text-[11px] text-muted-foreground">{s.id}</p>
            <span className={cn("flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium", m.text)}
              style={{ borderColor: `color-mix(in oklab, ${m.css} 40%, transparent)`, background: `color-mix(in oklab, ${m.css} 10%, transparent)` }}>
              <m.icon className="size-3" /> {s.status}
            </span>
            {pinned && onClose && (
              <button type="button" onClick={onClose} aria-label="Close" className="-mr-1 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-3.5" /></button>
            )}
          </div>
          <p className="line-clamp-2 text-sm leading-tight font-semibold">{s.name}</p>
        </div>
        <div className="space-y-1">
          <div className="flex justify-between text-[11px]">
            <span className="flex items-center gap-1 text-muted-foreground"><Droplets className="size-3" /> Tank fill</span>
            <span className="tabular-nums">{s.fill}% · {fmtL(s.fill)}</span>
          </div>
          <Progress value={s.fill} className="h-1.5 bg-muted" indicatorClassName={fillTone(s.fill)} />
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          <dt className="text-muted-foreground">Org</dt><dd className="text-right font-medium">{s.org}</dd>
          <dt className="flex items-center gap-1 text-muted-foreground"><Clock3 className="size-3" /> Last seen</dt>
          <dd className={cn("text-right tabular-nums", s.status === "Offline" && "text-tone-error")}>{s.seen}</dd>
        </dl>
      </div>
      <div className="flex gap-1.5 border-t bg-muted/40 px-3 py-2">
        <Button size="xs" className="flex-1" onClick={() => toast.info(`Opening ${s.id}`, { description: `${s.name} · ${s.org}` })}>Open station</Button>
        <Button size="xs" variant="outline" onClick={() => toast.success("Added to route", { description: `${s.id} → R-07 (Devi), ETA 14:00` })}><Truck /> Route</Button>
      </div>
    </div>
  )
}

export function MapLegend({ counts, hidden, onToggle, className }: {
  counts: Record<MapStatus, number>; hidden: MapStatus[]; onToggle?: (s: MapStatus) => void; className?: string
}) {
  return (
    <div data-map-ui className={cn("rounded-lg border bg-popover/95 p-2 text-popover-foreground shadow-md backdrop-blur", className)}>
      <p className="px-1 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Status</p>
      {STATUS_ORDER.map((st) => {
        const off = hidden.includes(st)
        return (
          <button key={st} type="button" onClick={() => onToggle?.(st)} aria-pressed={!off}
            className={cn("flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-[11px] hover:bg-accent", off && "opacity-45")}>
            {(() => { const I = MAP_STATUS[st].icon; return (
              <span className={cn("grid size-4 place-items-center rounded-full", st === "Offline" ? "border border-tone-neutral bg-card" : MAP_STATUS[st].dot, off && "opacity-40")}>
                <I className={cn("size-2.5", st === "Offline" ? "text-tone-neutral" : "text-background")} strokeWidth={2.75} />
              </span>
            ) })()}
            <span className={cn(off && "line-through")}>{st}</span>
            <span className="ml-auto pl-3 font-mono tabular-nums text-muted-foreground">{counts[st]}</span>
          </button>
        )
      })}
    </div>
  )
}

export function ZoomControls({ zi, onZoom, onReset, className }: { zi: number; onZoom: (d: 1 | -1) => void; onReset: () => void; className?: string }) {
  const btn = "grid size-8 place-items-center text-popover-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
  return (
    <div data-map-ui className={cn("flex flex-col overflow-hidden rounded-lg border bg-popover/95 shadow-md backdrop-blur", className)}>
      <button type="button" className={btn} onClick={() => onZoom(1)} disabled={zi === ZOOMS.length - 1} aria-label="Zoom in"><Plus className="size-4" /></button>
      <span className="border-y py-0.5 text-center font-mono text-[10px] text-muted-foreground">z{zi + 11}</span>
      <button type="button" className={btn} onClick={() => onZoom(-1)} disabled={zi === 0} aria-label="Zoom out"><Minus className="size-4" /></button>
      <button type="button" className={cn(btn, "border-t")} onClick={onReset} aria-label="Recenter"><LocateFixed className="size-4" /></button>
    </div>
  )
}

function ScaleBar({ z }: { z: number }) {
  const m = 2000 / z
  const label = m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${Math.round(m / 50) * 50} m`
  return (
    <div className="pointer-events-none flex flex-col items-start gap-0.5">
      <span className="rounded bg-background/70 px-1 font-mono text-[10px] text-foreground/80">{label}</span>
      <span className="h-1.5 w-20 border-x-2 border-b-2 border-foreground/60" />
    </div>
  )
}

// ---------- base tile (SVG) ----------

const TOLLS = [
  "M-600 340 L 100 300 C 250 250, 380 222, 520 220 S 760 232, 930 254 L 1600 300",
  "M-600 380 L 150 404 C 300 424, 420 452, 520 468 S 700 470, 960 430 L 1600 400",
  "M540 80 C 520 230, 484 400, 476 600 L 470 1200",
]
const ROADS = [
  "M300 600 C 330 480, 360 350, 384 260", "M600 110 C 640 250, 700 330, 820 290", "M60 340 C 160 330, 260 360, 420 380",
  "M420 380 C 520 380, 600 400, 700 380", "M700 140 C 720 220, 760 300, 780 420", "M240 200 C 300 260, 360 300, 470 306",
  "M470 306 L 640 300", "M380 520 C 440 500, 520 500, 600 540", "M860 180 L 880 420", "M200 460 C 240 430, 270 420, 300 410",
]
const DISTRICTS = [
  { t: "JAKARTA PUSAT", x: 470, y: 182 }, { t: "KEBAYORAN", x: 395, y: 336 }, { t: "KELAPA GADING", x: 700, y: 128 },
  { t: "BEKASI", x: 868, y: 190 }, { t: "TANGERANG SELATAN", x: 186, y: 262 }, { t: "DEPOK", x: 548, y: 580 },
  { t: "LAUT JAWA", x: 330, y: 40 },
]

function BaseTile({ z, layers }: { z: number; layers: string[] }) {
  return (
    <svg viewBox={`0 0 ${WORLD_W} ${WORLD_H}`} width={WORLD_W} height={WORLD_H} overflow="visible" className="absolute inset-0 block" aria-hidden>
      <defs>
        <pattern id="map-blocks" width="14" height="14" patternUnits="userSpaceOnUse">
          <rect width="14" height="14" fill="var(--map-land)" />
          <path d="M0 0H14M0 0V14" stroke="var(--map-road)" strokeWidth="1.4" />
        </pattern>
        <pattern id="map-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <path d="M0 0V8" stroke="var(--foreground)" strokeWidth="1.5" strokeOpacity="0.22" />
        </pattern>
      </defs>
      <rect x={-WORLD_W} y={-WORLD_H} width={WORLD_W * 3} height={WORLD_H * 3} fill="var(--map-land)" />
      <path d="M330 140 C 420 120, 640 110, 760 160 S 760 420, 620 470 S 360 500, 300 430 S 250 200, 330 140 Z" fill="url(#map-blocks)" opacity="0.9" />
      <path d="M-1000 -1000 H2000 V64 C 1600 92, 1250 48, 1000 70 C 900 96, 820 60, 740 86 S 560 112, 470 80 S 300 58, 220 96 S 80 112, 0 86 C -300 62, -700 102, -1000 78 Z" fill="var(--map-water)" />
      <path d="M574 84 C 600 180, 610 260, 590 330 S 620 470, 600 600 L 610 1200" fill="none" stroke="var(--map-water)" strokeWidth="6" />
      <path d="M130 1200 L 130 600 C 150 500, 118 420, 160 330 S 140 150, 116 84" fill="none" stroke="var(--map-water)" strokeWidth="7" />
      <ellipse cx="300" cy="470" rx="30" ry="15" fill="var(--map-water)" />
      <ellipse cx="470" cy="300" rx="26" ry="17" fill="var(--map-park)" />
      <rect x="400" y="448" width="72" height="40" rx="10" fill="var(--map-park)" />
      <rect x="690" y="408" width="60" height="44" rx="12" fill="var(--map-park)" />
      {ROADS.map((d) => (
        <g key={d}>
          <path d={d} fill="none" stroke="var(--map-casing)" strokeWidth="6" strokeLinecap="round" />
          <path d={d} fill="none" stroke="var(--map-road)" strokeWidth="4" strokeLinecap="round" />
        </g>
      ))}
      {TOLLS.map((d) => (
        <g key={d}>
          <path d={d} fill="none" stroke="var(--map-casing)" strokeWidth="9" strokeLinecap="round" />
          <path d={d} fill="none" stroke="var(--map-toll)" strokeWidth="6.5" strokeLinecap="round" />
        </g>
      ))}
      {DISTRICTS.map((d) => (
        <text key={d.t} x={d.x} y={d.y} textAnchor="middle" fill="var(--map-label)" fontSize={11 / Math.sqrt(z)} fontWeight={600} letterSpacing={1.5}
          stroke="var(--map-land)" strokeWidth={3 / z} paintOrder="stroke"
          style={{ fontStyle: d.t === "LAUT JAWA" ? "italic" : undefined }}>{d.t}</text>
      ))}
      {layers.includes("zones") && ZONES.map((zn) => {
        const [lx, ly] = zn.at
        return (
          <g key={zn.id}>
            <polygon points={zn.points} fill={zn.hatch ? "url(#map-hatch)" : zn.tone} fillOpacity={zn.hatch ? 1 : zn.id === "r07" ? 0.12 : 0.05}
              stroke={zn.tone} strokeWidth={2 / z} strokeOpacity={zn.id === "r07" ? 1 : 0.55} strokeDasharray={zn.id === "r07" ? undefined : `${6 / z} ${4 / z}`} strokeLinejoin="round" />
            <text x={lx} y={ly} fontSize={11 / z} fontWeight={600} fill={zn.tone} stroke="var(--background)" strokeWidth={3 / z} paintOrder="stroke">{zn.label}</text>
          </g>
        )
      })}
      {layers.includes("tiles") && (
        <g>
          {Array.from({ length: 4 }, (_, c) => Array.from({ length: 3 }, (_, r) => (
            <g key={`${c}-${r}`}>
              <rect x={c * 250} y={r * 200} width={250} height={200} fill="none" stroke="var(--tone-info)" strokeOpacity="0.45" strokeWidth={1 / z} strokeDasharray={`${4 / z} ${3 / z}`} />
              <text x={c * 250 + 4 / z} y={r * 200 + 12 / z} fontSize={9 / z} fontFamily="ui-monospace, monospace" fill="var(--tone-info)">
                {`${zIndexFor(z)}/${6528 + c}/${4231 + r}`}
              </text>
            </g>
          )))}
        </g>
      )}
    </svg>
  )
}

// ---------- map engine (state + viewport) ----------

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

type Cluster = { key: string; x: number; y: number; members: MapStation[] }

// ponytail: grid-bucket clustering, O(n). Swap for supercluster when the fleet passes a few thousand pins.
// The selected station never hides inside a cluster.
function clusterize(list: MapStation[], z: number, on: boolean, keep: string | null): Cluster[] {
  const solo = (s: MapStation): Cluster => ({ key: s.id, x: s.x, y: s.y, members: [s] })
  if (!on || z >= ZOOMS[ZOOMS.length - 1]!) return list.map(solo)
  const cell = 96 / z
  const buckets = new Map<string, MapStation[]>()
  const kept = list.filter((s) => s.id === keep).map(solo)
  for (const s of list) {
    if (s.id === keep) continue
    const k = `${Math.floor(s.x / cell)}:${Math.floor(s.y / cell)}`
    buckets.set(k, [...(buckets.get(k) ?? []), s])
  }
  return [...kept, ...[...buckets.entries()].map(([key, members]) => ({
    key, members,
    x: members.reduce((a, s) => a + s.x, 0) / members.length,
    y: members.reduce((a, s) => a + s.y, 0) / members.length,
  }))]
}

function useFleetMap(home = { x: 0, y: 0 }) {
  const [zi, setZi] = useState(0)
  const [pan, setPan] = useState(home)
  const [selected, setSelected] = useState<string | null>(null)
  const [hidden, setHidden] = useState<MapStatus[]>([])
  const [layers, setLayers] = useState<string[]>(["stations", "clusters", "zones"])
  const z = ZOOMS[zi]!
  const clamp = useCallback((p: { x: number; y: number }, zz: number) => ({
    x: Math.max(-WORLD_W / 2 * zz, Math.min(WORLD_W / 2 * zz, p.x)),
    y: Math.max(-WORLD_H / 2 * zz, Math.min(WORLD_H / 2 * zz, p.y)),
  }), [])
  const zoom = (d: 1 | -1) => {
    const next = Math.max(0, Math.min(ZOOMS.length - 1, zi + d))
    const k = ZOOMS[next]! / z
    setZi(next)
    setPan((p) => clamp({ x: p.x * k, y: p.y * k }, ZOOMS[next]!))
  }
  // liftPx: keep the point above an overlay (bottom sheet) by centering it that many px higher.
  const centerOn = (x: number, y: number, nextZi = zi, liftPx = 0) => {
    const zz = ZOOMS[nextZi]!
    setZi(nextZi)
    setPan(clamp({ x: -(x - WORLD_W / 2) * zz, y: -(y - WORLD_H / 2) * zz - liftPx }, zz))
  }
  const reset = () => { setZi(0); setPan(home) }
  const toggleStatus = (s: MapStatus) => setHidden((h) => (h.includes(s) ? h.filter((x) => x !== s) : [...h, s]))
  const visible = MAP_STATIONS.filter((s) => !hidden.includes(s.status))
  const counts = Object.fromEntries(STATUS_ORDER.map((st) => [st, MAP_STATIONS.filter((s) => s.status === st).length])) as Record<MapStatus, number>
  return { zi, z, pan, setPan, clamp, zoom, centerOn, reset, selected, setSelected, hidden, toggleStatus, layers, setLayers, visible, counts }
}
type FleetMapState = ReturnType<typeof useFleetMap>

// safe: px reserved by overlays on each side — popups flip away from them (the world layer is its own
// stacking context, so popups cannot z-index above sibling overlays).
function FleetMap({ m, height, pinPopup = true, chromeAt = "right-2 bottom-1.5", safe = { left: 0, right: 0 }, children, onPick }: {
  m: FleetMapState; height: string; pinPopup?: boolean; chromeAt?: string; safe?: { left: number; right: number }
  children?: ReactNode; onPick?: (s: MapStation) => void
}) {
  const [ref, size] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ x: number; y: number; px: number; py: number } | null>(null)
  const { z, pan, layers } = m
  const clusters = useMemo(() => clusterize(m.visible, z, layers.includes("clusters"), m.selected), [m.visible, z, layers, m.selected])
  const showStations = layers.includes("stations")
  const popupId = hover ?? (pinPopup ? m.selected : null)

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-map-ui]")) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ x: e.clientX, y: e.clientY, px: pan.x, py: pan.y })
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return
    m.setPan(m.clamp({ x: drag.px + e.clientX - drag.x, y: drag.py + e.clientY - drag.y }, z))
  }
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = 60
    const d: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
    if (d[e.key]) { e.preventDefault(); m.setPan(m.clamp({ x: pan.x + d[e.key]![0], y: pan.y + d[e.key]![1] }, z)) }
    else if (e.key === "+" || e.key === "=") m.zoom(1)
    else if (e.key === "-") m.zoom(-1)
    else if (e.key === "Escape") m.setSelected(null)
  }
  // Screen position of a world point — used to flip popups away from viewport edges.
  const screen = (x: number, y: number) => ({ x: size.w / 2 + pan.x + (x - WORLD_W / 2) * z, y: size.h / 2 + pan.y + (y - WORLD_H / 2) * z })

  return (
    <div ref={ref} tabIndex={0} role="application" aria-label="Fleet map — drag or arrow keys to pan, + / − to zoom"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)} onKeyDown={onKey}
      className={cn("relative isolate touch-none overflow-hidden bg-(--map-land) outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", drag ? "cursor-grabbing" : "cursor-grab", height)}
     >
      <div className={cn("absolute top-1/2 left-1/2 origin-center", !drag && "transition-transform duration-300 ease-out")}
        style={{ width: WORLD_W, height: WORLD_H, transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${z})` }}>
        <BaseTile z={z} layers={layers} />
        {showStations && clusters.map((c) => {
          const solo = c.members.length === 1 ? c.members[0]! : null
          const sp = screen(c.x, c.y)
          const below = sp.y < 230
          const align = sp.x - 140 < safe.left ? "left-0 -translate-x-3" : sp.x + 140 > size.w - safe.right ? "right-0 translate-x-3" : "left-1/2 -translate-x-1/2"
          return (
            <div key={c.key} className={cn("absolute size-0", (solo && (popupId === solo.id || m.selected === solo.id)) ? "z-30" : "z-10")}
              style={{ left: c.x, top: c.y, transform: `scale(${1 / z})`, transformOrigin: "0 0", transition: drag ? undefined : "transform 300ms ease-out" }}
              onMouseEnter={() => solo && setHover(solo.id)} onMouseLeave={() => setHover(null)}>
              {solo ? (
                <>
                  <StationMarker status={solo.status} selected={m.selected === solo.id} label={layers.includes("labels") ? solo.id : undefined}
                    dimmed={!!m.selected && m.selected !== solo.id && popupId !== solo.id}
                    onClick={() => { m.setSelected(solo.id); onPick?.(solo) }} />
                  {popupId === solo.id && (
                    <div className={cn("absolute", align, below ? "top-0 pt-3" : "bottom-6 pb-5")}>
                      <StationPopup s={solo} pinned={m.selected === solo.id} onClose={() => m.setSelected(null)}
                        className={cn("animate-in fade-in-0 zoom-in-95", below ? "slide-in-from-top-1" : "slide-in-from-bottom-1")} />
                    </div>
                  )}
                </>
              ) : (
                <ClusterMarker members={c.members.map((s) => s.status)} onClick={() => m.centerOn(c.x, c.y, Math.min(ZOOMS.length - 1, m.zi + 1))} />
              )}
            </div>
          )
        })}
      </div>
      <div className={cn("pointer-events-none absolute z-20 flex items-end gap-3", chromeAt)}>
        <ScaleBar z={z} />
        <span className="rounded bg-background/70 px-1 font-mono text-[9px] text-muted-foreground">© Noovoleum tiles · OSM-style demo</span>
      </div>
      {children}
    </div>
  )
}

function LayerChips({ m, className }: { m: FleetMapState; className?: string }) {
  return (
    <ToggleGroup data-map-ui type="multiple" size="sm" variant="outline" value={m.layers} onValueChange={m.setLayers}
      className={cn("rounded-md bg-popover/95 shadow-md backdrop-blur", className)} aria-label="Map layers">
      {[["stations", "Stations"], ["clusters", "Clusters"], ["zones", "Zones"], ["labels", "Pin IDs"], ["tiles", "Tile grid"]].map(([v, l]) => (
        <ToggleGroupItem key={v} value={v!} className="h-7 gap-1 px-2 text-[11px] data-pressed:bg-primary/10 data-pressed:text-primary">{l}</ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

// ---------- composition 1: dashboard card with overlay panel ----------

function DashboardMapCard() {
  const m = useFleetMap({ x: 136, y: 0 }) // shift the city right of the 16rem overlay panel
  const [q, setQ] = useState("")
  const list = m.visible.filter((s) => `${s.id} ${s.name} ${s.org}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => MAP_STATUS[b.status].rank - MAP_STATUS[a.status].rank)
  const alerts = MAP_STATIONS.filter((s) => s.status === "Error" || s.status === "Near full").length
  const avg = Math.round(MAP_STATIONS.reduce((a, s) => a + s.fill, 0) / MAP_STATIONS.length)
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b py-3">
        <CardTitle className="flex items-center gap-2 text-sm"><Navigation className="size-4 text-primary" /> Fleet map · Jabodetabek</CardTitle>
        <CardDescription className="text-xs">{MAP_STATIONS.length} stations across Noovoleum, Nusantara, Bangchak · live 30s</CardDescription>
        <CardAction><LayerChips m={m} /></CardAction>
      </CardHeader>
      <CardContent className="p-0">
        <FleetMap m={m} height="h-[28rem]" safe={{ left: 272, right: 216 }}>
          <div data-map-ui className="absolute top-3 left-3 z-20 flex max-h-[calc(100%-1.5rem)] w-64 flex-col overflow-hidden rounded-lg border bg-popover/95 text-popover-foreground shadow-lg backdrop-blur">
            <div className="grid grid-cols-3 divide-x border-b text-center">
              {[{ l: "Online", v: m.counts.Online, c: "text-tone-success" }, { l: "Alerts", v: alerts, c: "text-tone-error" }, { l: "Avg fill", v: `${avg}%`, c: "" }].map((k) => (
                <div key={k.l} className="px-1 py-2">
                  <p className={cn("text-base font-semibold tabular-nums", k.c)}>{k.v}</p>
                  <p className="text-[10px] text-muted-foreground">{k.l}</p>
                </div>
              ))}
            </div>
            <div className="relative border-b p-2">
              <Search className="absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter stations…" className="h-7 pl-7 text-xs md:text-xs" aria-label="Filter stations" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto [mask-image:linear-gradient(to_bottom,black_88%,transparent)] pb-4">
              {list.map((s) => (
                <button key={s.id} type="button" onClick={() => { m.setSelected(s.id); m.centerOn(s.x, s.y, 2) }}
                  className={cn("flex w-full items-center gap-2 border-b px-2.5 py-1.5 text-left last:border-b-0 hover:bg-accent", m.selected === s.id && "bg-accent")}>
                  <StatusDot status={s.status} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-[11px] leading-tight">{s.id}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{s.name}</span>
                  </span>
                  <span className={cn("font-mono text-[11px] tabular-nums", fillText(s.fill))}>{s.fill}%</span>
                </button>
              ))}
              {list.length === 0 && <p className="p-4 text-center text-xs text-muted-foreground">No stations match.</p>}
            </div>
          </div>
          <MapLegend counts={m.counts} hidden={m.hidden} onToggle={m.toggleStatus} className="absolute right-3 bottom-8 z-20 w-36" />
          <ZoomControls zi={m.zi} onZoom={m.zoom} onReset={m.reset} className="absolute top-3 right-3 z-20" />
        </FleetMap>
      </CardContent>
    </Card>
  )
}

// ---------- composition 2: full-bleed map bar + bottom sheet ----------

function FullBleedMap() {
  const m = useFleetMap()
  const [sheet, setSheet] = useState<"peek" | "open">("peek")
  const [q, setQ] = useState("")
  const st = MAP_STATIONS.find((s) => s.id === m.selected)
  const matches = q ? MAP_STATIONS.filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(q.toLowerCase())) : []
  const pick = (s: MapStation) => { m.setSelected(s.id); setSheet("open"); setQ(""); m.centerOn(s.x, s.y, Math.max(m.zi, 2), 120) }
  const urgent = MAP_STATIONS.filter((s) => s.status === "Error" || s.status === "Near full")
  return (
    <div className="overflow-hidden rounded-lg border">
      <FleetMap m={m} height="h-[36rem]" safe={{ left: 0, right: 56 }} pinPopup={false} chromeAt="left-3 top-14" onPick={pick}>
        <div data-map-ui className="absolute inset-x-0 top-0 z-20 flex flex-wrap items-center gap-2 border-b bg-background/85 px-3 py-2 backdrop-blur">
          <div className="relative w-64">
            <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to station…" className="h-8 pl-8 text-xs md:text-xs"
              onKeyDown={(e) => { const first = matches[0]; if (e.key === "Enter" && first) { pick(first); m.centerOn(first.x, first.y, 2, 120) } }} aria-label="Jump to station" />
            {matches.length > 0 && (
              <div className="absolute top-full right-0 left-0 mt-1 overflow-hidden rounded-md border bg-popover shadow-lg">
                {matches.slice(0, 5).map((s) => (
                  <button key={s.id} type="button" onClick={() => { pick(s); m.centerOn(s.x, s.y, 2, 120) }} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-accent">
                    <StatusDot status={s.status} /><span className="font-mono">{s.id}</span><span className="truncate text-muted-foreground">{s.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <LayerChips m={m} className="shadow-none" />
          <div className="ml-auto flex items-center gap-3 text-[11px]">
            {STATUS_ORDER.map((s) => (
              <button key={s} type="button" onClick={() => m.toggleStatus(s)} className={cn("flex items-center gap-1", m.hidden.includes(s) && "line-through opacity-45")}>
                <StatusDot status={s} /> {s} <span className="font-mono text-muted-foreground">{m.counts[s]}</span>
              </button>
            ))}
          </div>
        </div>
        <ZoomControls zi={m.zi} onZoom={m.zoom} onReset={m.reset} className="absolute top-16 right-3 z-20" />
        <div data-map-ui className={cn(
          "absolute inset-x-3 bottom-0 z-30 mx-auto max-w-3xl rounded-t-xl border border-b-0 bg-popover text-popover-foreground shadow-[0_-8px_30px_-12px_rgb(0_0_0/0.35)] transition-transform duration-300 ease-out",
          sheet === "open" && st ? "translate-y-0" : "translate-y-[calc(100%-4.25rem)]",
        )}>
          <button type="button" onClick={() => setSheet((s) => (s === "open" ? "peek" : "open"))} className="flex w-full flex-col items-center pt-1.5" aria-label={sheet === "open" ? "Collapse sheet" : "Expand sheet"}>
            <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
          </button>
          <div className="flex h-12 items-center gap-2 px-4">
            {st && sheet === "open" ? (
              <>
                <StatusDot status={st.status} className="size-2.5" />
                <span className="font-mono text-xs text-muted-foreground">{st.id}</span>
                <span className="truncate text-sm font-semibold">{st.name}</span>
                <Badge variant="outline" className="ml-1 h-5 text-[10px]">{st.org}</Badge>
                <Button size="icon-xs" variant="ghost" className="ml-auto" onClick={() => { m.setSelected(null); setSheet("peek") }} aria-label="Close station"><X /></Button>
              </>
            ) : (
              <>
                <span className="text-sm font-medium">{m.visible.length} stations in view</span>
                <span className="text-xs text-tone-error">· {urgent.length} need attention</span>
                <div className="ml-auto flex gap-1.5 overflow-x-auto">
                  {urgent.slice(0, 4).map((s) => (
                    <button key={s.id} type="button" onClick={() => { pick(s); m.centerOn(s.x, s.y, 2, 120) }}
                      className="flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] hover:bg-accent">
                      <StatusDot status={s.status} /> {s.id}
                    </button>
                  ))}
                  {urgent.length > 4 && (
                    <button type="button" onClick={() => { const s = urgent[4]!; pick(s); m.centerOn(s.x, s.y, 2, 120) }}
                      className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-accent">+{urgent.length - 4}</button>
                  )}
                </div>
                <ChevronUp className="size-4 text-muted-foreground" />
              </>
            )}
          </div>
          {st && (
            <div className="grid gap-4 border-t px-4 py-3 sm:grid-cols-[1fr_14rem]">
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  {[{ l: "Tank fill", v: `${st.fill}%`, c: st.fill >= 75 ? "text-tone-warning" : "" },
                    { l: "Stored UCO", v: fmtL(st.fill), c: "" }, { l: "Last seen", v: st.seen, c: st.status === "Offline" ? "text-tone-error" : "" }].map((k) => (
                    <div key={k.l} className="rounded-md border px-2.5 py-2">
                      <p className="text-[10px] text-muted-foreground">{k.l}</p>
                      <p className={cn("text-sm font-semibold tabular-nums", k.c)}>{k.v}</p>
                    </div>
                  ))}
                </div>
                <Progress value={st.fill} className="h-1.5 bg-muted" indicatorClassName={fillTone(st.fill)} />
                <ul className="space-y-1 font-mono text-[11px] text-muted-foreground">
                  <li>09:12 fill {st.fill}% reported · tablet_{st.id.toLowerCase()}</li>
                  <li>08:40 session refreshed · scope nexus:box</li>
                  <li>yesterday 17:05 pickup completed · 380 L · Budi</li>
                </ul>
              </div>
              <div className="flex flex-col gap-2">
                <Button size="sm" onClick={() => toast.success("Pickup scheduled", { description: `${st.id} · today 14:00 · Devi's route R-07` })}><Truck /> Schedule pickup</Button>
                <Button size="sm" variant="outline" onClick={() => m.centerOn(st.x, st.y, ZOOMS.length - 1, 120)}><LocateFixed /> Zoom to station</Button>
                <Button size="sm" variant="ghost" onClick={() => toast.info("Directions copied", { description: `${st.name} — share with the Nusantara crew` })}><Navigation /> Directions</Button>
              </div>
            </div>
          )}
        </div>
      </FleetMap>
    </div>
  )
}

// ---------- page ----------

function TileSwatch({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative grid place-items-center overflow-hidden rounded-lg border bg-(--map-land)", className)}>
      <svg className="absolute inset-0 size-full" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
        <path d="M-5 30 C 25 14, 55 38, 105 18" fill="none" stroke="var(--map-casing)" strokeWidth="9" vectorEffect="non-scaling-stroke" />
        <path d="M-5 30 C 25 14, 55 38, 105 18" fill="none" stroke="var(--map-toll)" strokeWidth="6" vectorEffect="non-scaling-stroke" />
        <path d="M30 -5 C 34 12, 40 28, 36 45" fill="none" stroke="var(--map-water)" strokeWidth="5" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="relative">{children}</div>
    </div>
  )
}

export function MapTemplatePage() {
  const demo = MAP_STATIONS[1]!
  return (
    <Page title="Map tile template" description="Fleet map for ucollect appadmin, hand-rolled (CSS transform + SVG tile, zero map deps). Status-colored pins, clusters, hover popup, zones, layers, zoom — and two page compositions · organism"
      composes={["StationMarker", "ClusterMarker", "StationPopup", "MapLegend", "ZoomControls", "ToggleGroup", "Progress", "Card", "Input", "Button", "Badge"]}>
      <Spec level="molecule" title="Template anatomy — copy these into the app">
        <div className="grid gap-3 lg:grid-cols-[1fr_1fr_auto]">
          <TileSwatch className="h-36 px-5">
            <div className="flex items-end gap-4">
              {[...STATUS_ORDER.map((st) => ({ st, sel: false, cap: st })), { st: "Online" as MapStatus, sel: true, cap: "selected" }].map((p) => (
                <div key={p.cap} className="flex flex-col items-center gap-1.5">
                  <div className="relative h-10 w-8"><div className="absolute bottom-0 left-1/2 size-0"><StationMarker status={p.st} selected={p.sel} /></div></div>
                  <span className="rounded bg-popover/90 px-1 font-mono text-[10px] whitespace-nowrap text-popover-foreground">{p.cap}</span>
                </div>
              ))}
            </div>
          </TileSwatch>
          <TileSwatch className="h-36">
            <div className="flex items-center gap-8">
              {[["Online", "Online", "Near full"], ["Online", "Online", "Online", "Error", "Maintenance", "Near full"], Array.from({ length: 14 }, (_, i) => STATUS_ORDER[i % 5]!)].map((ms, i) => (
                <div key={i} className="flex flex-col items-center gap-2">
                  <div className="relative size-12"><div className="absolute top-1/2 left-1/2 size-0"><ClusterMarker members={ms as MapStatus[]} /></div></div>
                  <span className="rounded bg-popover/90 px-1 font-mono text-[10px] whitespace-nowrap text-popover-foreground">{["all online", "mixed", "dense"][i]}</span>
                </div>
              ))}
            </div>
          </TileSwatch>
          <TileSwatch className="h-36 px-4">
            <div className="flex items-center gap-3">
              <MapLegend counts={Object.fromEntries(STATUS_ORDER.map((s) => [s, MAP_STATIONS.filter((x) => x.status === s).length])) as Record<MapStatus, number>} hidden={["Offline"]} className="w-36" />
              <ZoomControls zi={1} onZoom={() => undefined} onReset={() => undefined} />
            </div>
          </TileSwatch>
        </div>
        <div className="grid gap-3 md:grid-cols-[auto_1fr]">
          <StationPopup s={demo} pinned onClose={() => undefined} />
          <Panel className="space-y-2 text-xs text-muted-foreground">
            <p className="text-sm font-medium text-foreground">Rules the app inherits</p>
            <ul className="list-disc space-y-1 pl-4">
              <li>Pin tip = coordinate (<span className="font-mono">-translate-y-full</span>). Pins counter-scale <span className="font-mono">1/z</span> inside the world so they never drift during zoom.</li>
              <li>Status colors come from <span className="font-mono">--tone-*</span> (≥4.5:1 on popover, both themes). Error pulses; Offline is hollow + dashed — never color alone.</li>
              <li>Cluster ring = status mix (conic), number = count, red corner badge = errors inside. Click zooms one step and recenters.</li>
              <li>Popup: hover previews, click pins. Flips below/left/right near viewport edges. Actions live in the footer, max two.</li>
              <li>Overlays (panel, legend, zoom, chips) carry <span className="font-mono">data-map-ui</span> so drags on them don't pan the map.</li>
              <li>Keyboard: focus the map, arrows pan, <span className="font-mono">+ / −</span> zoom, <span className="font-mono">Esc</span> clears selection.</li>
            </ul>
          </Panel>
        </div>
      </Spec>

      <Spec level="organism" title="Composition A — dashboard map card with overlay panel">
        <DashboardMapCard />
      </Spec>

      <Spec level="organism" title="Composition B — full-bleed map bar + bottom sheet (click a pin)">
        <FullBleedMap />
      </Spec>

      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <Badge variant="outline" className="gap-1"><Layers className="size-3" /> 5 layers</Badge>
        <Badge variant="outline">{MAP_STATIONS.length} stations · 3 orgs</Badge>
        <Badge variant="outline">{ZONES.length} zones</Badge>
        <Badge variant="outline">{ZOOMS.length} zoom steps</Badge>
      </div>
    </Page>
  )
}
