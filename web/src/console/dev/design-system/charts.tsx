import { useId, useState } from "react"
import type { KeyboardEvent, PointerEvent } from "react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Page, Panel, Spec, STATIONS, Sub } from "./shared"

// Chart specimens — hand-rolled SVG + React state, no chart dependency (TanStack ships none).
// Colors come only from theme tokens (fill-/stroke-/bg- utilities over CSS vars), so both
// themes resolve automatically; brand green is var(--primary) = #0a5914 / #5cc26a.

const fmt = new Intl.NumberFormat("en-US")
const pct = (v: number, total: number) => (total ? `${((v / total) * 100).toFixed(1)}%` : "0%")
const svgId = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, "")

// ---------- line chart with area fill ----------

const DAYS = Array.from({ length: 14 }, (_, i) => `${i + 4} Nov`)

type Series = { id: "noovoleum" | "nusantara"; label: string; stroke: string; dot: string; swatch: string; gradient: string; values: number[] }

const SERIES: Series[] = [
  {
    id: "noovoleum", label: "Noovoleum", stroke: "stroke-primary", dot: "fill-primary", swatch: "bg-primary", gradient: "var(--primary)",
    values: [1180, 1240, 1310, 1205, 1420, 1580, 1490, 1370, 1460, 1530, 1610, 1745, 1690, 1820],
  },
  {
    id: "nusantara", label: "Nusantara", stroke: "stroke-oil", dot: "fill-oil", swatch: "bg-oil", gradient: "var(--oil)",
    values: [540, 610, 580, 655, 700, 690, 760, 720, 805, 780, 840, 910, 875, 960],
  },
]
type SeriesId = Series["id"]

function LineAreaChart() {
  const uid = svgId(useId())
  const [hover, setHover] = useState<number | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<SeriesId>>(new Set<SeriesId>())
  const shown = SERIES.filter((s) => !hidden.has(s.id))

  const W = 640, H = 240, M = { t: 16, r: 16, b: 28, l: 48 }
  const n = DAYS.length
  const max = Math.ceil(Math.max(...shown.flatMap((s) => s.values), 1) / 500) * 500
  const step = (W - M.l - M.r) / (n - 1)
  const x = (i: number) => M.l + i * step
  const y = (v: number) => M.t + (1 - v / max) * (H - M.t - M.b)
  const ticks = Array.from({ length: max / 500 + 1 }, (_, i) => i * 500)

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const vx = ((e.clientX - r.left) / r.width) * W
    setHover(Math.min(n - 1, Math.max(0, Math.round((vx - M.l) / step))))
  }
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? -1) + 1))
    else if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n) - 1))
    else return
    e.preventDefault()
  }
  const toggle = (id: SeriesId) => setHidden((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else if (shown.length > 1) next.add(id) // never hide the last series
    return next
  })

  const total = (s: Series) => s.values.reduce((a, b) => a + b, 0)
  const wow = (s: Series) => {
    const prev = s.values.slice(0, 7).reduce((a, b) => a + b, 0)
    const last = s.values.slice(7).reduce((a, b) => a + b, 0)
    return ((last - prev) / prev) * 100
  }
  const tipLeft = hover === null ? 0 : (x(hover) / W) * 100

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {SERIES.map((s) => {
          const off = hidden.has(s.id)
          const d = wow(s)
          return (
            <button key={s.id} type="button" onClick={() => toggle(s.id)} aria-pressed={!off}
              className={cn("flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-opacity hover:bg-muted/50", off && "opacity-40")}>
              <span className={cn("size-2.5 rounded-sm", s.swatch)} />
              <span className="text-xs font-medium">{s.label}</span>
              <span className="font-mono text-xs tabular-nums">{fmt.format(total(s))} L</span>
              <span className={cn("font-mono text-[10px] tabular-nums", d >= 0 ? "text-positive" : "text-destructive")}>
                {d >= 0 ? "▲" : "▼"} {Math.abs(d).toFixed(1)}% w/w
              </span>
            </button>
          )
        })}
        <span className="ml-auto text-[10px] text-muted-foreground">click legend to toggle · ←/→ when focused</span>
      </div>

      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-ring/50 rounded-md"
          role="img" aria-label={`UCO collected per day, ${DAYS[0]} to ${DAYS[n - 1]}, by org`} tabIndex={0}
          onPointerMove={onMove} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}>
          <defs>
            {SERIES.map((s) => (
              <linearGradient key={s.id} id={`${uid}-${s.id}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" style={{ stopColor: s.gradient, stopOpacity: 0.28 }} />
                <stop offset="100%" style={{ stopColor: s.gradient, stopOpacity: 0 }} />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} className="stroke-border" strokeDasharray={t ? "3 3" : undefined} />
              <text x={M.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-[10px] tabular-nums">
                {t ? `${fmt.format(t)}` : "0"}
              </text>
            </g>
          ))}
          {DAYS.map((d, i) => (i % 2 === 0 || i === n - 1) && (
            <text key={d} x={x(i)} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">{d}</text>
          ))}
          {shown.map((s) => {
            const line = s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
            return (
              <g key={s.id}>
                <path d={`${line} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill={`url(#${uid}-${s.id})`} />
                <path d={line} className={s.stroke} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            )
          })}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={M.t} y2={H - M.b} className="stroke-muted-foreground/50" strokeDasharray="2 3" />
              {shown.map((s) => (
                <circle key={s.id} cx={x(hover)} cy={y(s.values[hover]!)} r={4} className={cn(s.dot, "stroke-background")} strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        {hover !== null && (
          <div className="pointer-events-none absolute top-1 z-10 min-w-36 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md"
            style={{
              left: `${tipLeft}%`,
              transform: hover > n - 4 ? "translateX(calc(-100% - 10px))" : "translateX(10px)",
            }}>
            <p className="mb-1 font-medium">{DAYS[hover]} 2026</p>
            {shown.map((s) => (
              <p key={s.id} className="flex items-center gap-2">
                <span className={cn("size-2 rounded-sm", s.swatch)} />
                <span className="text-muted-foreground">{s.label}</span>
                <span className="ml-auto font-mono tabular-nums">{fmt.format(s.values[hover]!)} L</span>
              </p>
            ))}
            {shown.length > 1 && (
              <p className="mt-1 flex border-t pt-1 font-medium">
                Total <span className="ml-auto font-mono tabular-nums">{fmt.format(shown.reduce((a, s) => a + s.values[hover]!, 0))} L</span>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------- bar chart (horizontal, per station) ----------

const STATUS_FILL: Record<string, { fill: string; swatch: string }> = {
  Running: { fill: "fill-primary", swatch: "bg-primary" },
  Warning: { fill: "fill-warning", swatch: "bg-warning" },
  Maintenance: { fill: "fill-flame", swatch: "bg-flame" },
  Offline: { fill: "fill-muted-foreground", swatch: "bg-muted-foreground" },
  Error: { fill: "fill-destructive", swatch: "bg-destructive" },
}

function StationBarChart() {
  const [hover, setHover] = useState<number | null>(null)
  const rows = [...STATIONS].sort((a, b) => b.litres - a.litres)
  const W = 640, rowH = 34, M = { t: 8, r: 64, b: 24, l: 108 }
  const H = M.t + rows.length * rowH + M.b
  const max = Math.ceil(Math.max(...rows.map((r) => r.litres), 1) / 500) * 500
  const bx = (v: number) => (v / max) * (W - M.l - M.r)
  const ticks = Array.from({ length: max / 500 + 1 }, (_, i) => i * 500)
  const total = rows.reduce((a, r) => a + r.litres, 0)
  const h = hover === null ? undefined : rows[hover]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {Object.entries(STATUS_FILL).map(([status, c]) => (
          <span key={status} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-2.5 rounded-sm", c.swatch)} /> {status}
          </span>
        ))}
        <span className="ml-auto font-mono text-xs tabular-nums">{fmt.format(total)} L · {rows.length} stations</span>
      </div>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full select-none" role="group" aria-label="Litres collected this week per station">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.l + bx(t)} x2={M.l + bx(t)} y1={M.t} y2={H - M.b} className="stroke-border" strokeDasharray={t ? "3 3" : undefined} />
              <text x={M.l + bx(t)} y={H - 8} textAnchor="middle" className="fill-muted-foreground font-mono text-[10px] tabular-nums">{fmt.format(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const top = M.t + i * rowH
            const c = STATUS_FILL[r.status] ?? STATUS_FILL.Offline!
            const dim = hover !== null && hover !== i
            return (
              <g key={r.id} tabIndex={0} aria-label={`${r.id} ${r.name}: ${r.litres} litres, ${r.status}`}
                className="cursor-default outline-none"
                onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
                <rect x={0} y={top} width={W} height={rowH} className={cn("fill-muted/0", hover === i && "fill-muted/60")} />
                <text x={M.l - 10} y={top + rowH / 2} dy="0.32em" textAnchor="end" className="fill-foreground font-mono text-[11px]">{r.id}</text>
                <rect x={M.l} y={top + 8} width={Math.max(bx(r.litres), 2)} height={rowH - 16} rx={3}
                  className={cn(c.fill, "transition-opacity", dim && "opacity-35")} />
                <text x={M.l + Math.max(bx(r.litres), 2) + 6} y={top + rowH / 2} dy="0.32em" className="fill-muted-foreground font-mono text-[10px] tabular-nums">
                  {r.litres ? `${fmt.format(r.litres)} L` : "—"}
                </text>
              </g>
            )
          })}
        </svg>
        {h && hover !== null && (
          <div className="pointer-events-none absolute z-10 w-52 rounded-md border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md"
            style={{
              top: `${((M.t + (hover < rows.length / 2 ? hover + 1 : hover) * rowH) / H) * 100}%`,
              left: `${((M.l + 12) / W) * 100}%`,
              transform: hover < rows.length / 2 ? undefined : "translateY(-100%)",
            }}>
            <p className="flex items-center gap-2 font-medium">{h.name} <Badge variant="outline" className="ml-auto h-4 px-1 text-[10px]">{h.status}</Badge></p>
            <p className="font-mono text-[10px] text-muted-foreground">{h.id} · {h.city} · {h.org}</p>
            <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 border-t pt-1.5">
              <span className="text-muted-foreground">Collected</span><span className="text-right font-mono tabular-nums">{fmt.format(h.litres)} L</span>
              <span className="text-muted-foreground">Share</span><span className="text-right font-mono tabular-nums">{pct(h.litres, total)}</span>
              <span className="text-muted-foreground">Tank fill</span><span className="text-right font-mono tabular-nums">{h.fill}%</span>
              <span className="text-muted-foreground">Last seen</span><span className="text-right">{h.lastSeen}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------- donut ----------

const FLEET = [
  { status: "Running", count: 31, stroke: "stroke-primary", swatch: "bg-primary" },
  { status: "Warning", count: 7, stroke: "stroke-warning", swatch: "bg-warning" },
  { status: "Maintenance", count: 4, stroke: "stroke-flame", swatch: "bg-flame" },
  { status: "Offline", count: 4, stroke: "stroke-muted-foreground", swatch: "bg-muted-foreground" },
  { status: "Error", count: 2, stroke: "stroke-destructive", swatch: "bg-destructive" },
] as const

function FleetDonut() {
  const [hover, setHover] = useState<number | null>(null)
  const total = FLEET.reduce((a, s) => a + s.count, 0)
  const R = 70, SW = 22, C = 2 * Math.PI * R, GAP = 2
  let acc = 0
  const arcs = FLEET.map((s) => {
    const len = (s.count / total) * C
    const arc = { ...s, len: Math.max(len - GAP, 0.5), offset: acc }
    acc += len
    return arc
  })
  const focus = hover === null ? undefined : FLEET[hover]

  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 200 200" className="size-48 shrink-0" role="group" aria-label={`Fleet status, ${total} stations`}>
        <circle cx={100} cy={100} r={R} fill="none" className="stroke-muted" strokeWidth={SW} />
        <g transform="rotate(-90 100 100)">
          {arcs.map((a, i) => (
            <circle key={a.status} cx={100} cy={100} r={R} fill="none" tabIndex={0}
              className={cn(a.stroke, "cursor-default outline-none transition-[opacity,stroke-width]", hover !== null && hover !== i && "opacity-30")}
              strokeWidth={hover === i ? SW + 6 : SW}
              strokeDasharray={`${a.len} ${C - a.len}`} strokeDashoffset={-a.offset}
              onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
              <title>{`${a.status}: ${a.count} (${pct(a.count, total)})`}</title>
            </circle>
          ))}
        </g>
        <text x={100} y={94} textAnchor="middle" className="fill-foreground text-[26px] font-bold tabular-nums">{focus ? focus.count : total}</text>
        <text x={100} y={116} textAnchor="middle" className="fill-muted-foreground text-[11px]">
          {focus ? `${focus.status} · ${pct(focus.count, total)}` : "stations"}
        </text>
      </svg>
      <ul className="min-w-48 flex-1 space-y-1">
        {FLEET.map((s, i) => (
          <li key={s.status} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
            className={cn("flex items-center gap-2 rounded px-2 py-1 text-sm transition-colors", hover === i && "bg-muted")}>
            <span className={cn("size-2.5 rounded-sm", s.swatch)} />
            <span>{s.status}</span>
            <span className="ml-auto font-mono text-xs tabular-nums">{s.count}</span>
            <span className="w-12 text-right font-mono text-xs tabular-nums text-muted-foreground">{pct(s.count, total)}</span>
          </li>
        ))}
        <li className="flex items-center gap-2 border-t px-2 pt-1.5 text-sm font-medium">
          Total <span className="ml-auto font-mono text-xs tabular-nums">{total}</span><span className="w-12 text-right font-mono text-xs">100%</span>
        </li>
      </ul>
    </div>
  )
}

// ---------- page ----------

export function ChartsPage() {
  return (
    <Page title="Charts" description="Hand-rolled SVG specimens: line + area, bar, donut. Every chart has a legend, hover/focus tooltips from local state, and token-only colors so light and dark resolve without overrides. No chart dependency. · reference">
      <div className="space-y-6">
        <Spec level="reference" title="Line + area — UCO collected per day, by org (litres)">
          <Panel className="p-4"><LineAreaChart /></Panel>
        </Spec>
        <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
          <Spec level="reference" title="Bar — litres this week per station, colored by status">
            <Panel className="p-4"><StationBarChart /></Panel>
          </Spec>
          <Spec level="reference" title="Donut — fleet status mix">
            <Panel className="p-4"><FleetDonut /></Panel>
          </Spec>
        </div>
        <Panel className="bg-muted/50">
          <Sub>Rules</Sub>
          <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
            <li>Colors only via tokens: <code className="font-mono text-xs">fill-primary</code>, <code className="font-mono text-xs">stroke-oil</code>, <code className="font-mono text-xs">bg-destructive</code>… — never raw hex; brand green is <code className="font-mono text-xs">var(--primary)</code>.</li>
            <li>Status colors match StatusBadge semantics: Running = primary, Warning = warning, Error = destructive, Offline = muted.</li>
            <li>Every chart ships a legend with explicit values and %, so it reads without hovering.</li>
            <li>Axes start at zero; gridlines dashed, baseline solid. Numbers are tabular and unit-suffixed (L, %).</li>
            <li>Tooltips follow pointer <em>and</em> keyboard focus (Tab to bars/segments, ←/→ on the line); every svg carries an aria-label summary.</li>
          </ul>
        </Panel>
      </div>
    </Page>
  )
}
