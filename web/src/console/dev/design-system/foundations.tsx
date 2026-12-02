import {
  AlertCircle, ArrowRight, Bell, Calendar, CheckCircle2, Copy, Download, Eye, Loader2,
  MoreHorizontal, Pencil, Plus, RefreshCw, Search, Settings, Terminal, Trash2, Upload,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Skeleton } from "@/components/ui/skeleton"
import { Page, Panel, Sub, Swatch } from "./shared"

export function ColorsPage() {
  return (
    <Page title="Colors" description="Semantic tokens from @noovoleum/ui (packages/ui/src/styles.css) — the Noovoleum standard every frontend imports. Light/dark resolve the same names — toggle with the button in the top bar. Click any swatch to copy its CSS variable.">
      <div className="space-y-6">
        <div>
          <Sub>Brand</Sub>
          <div className="mt-2 flex flex-wrap gap-1">
            <Swatch name="primary" className="bg-primary" />
            <Swatch name="primary-foreground" className="bg-primary-foreground" />
            <Swatch name="secondary" className="bg-secondary" />
            <Swatch name="accent" className="bg-accent" />
            <Swatch name="destructive" className="bg-destructive" />
            <Swatch name="muted" className="bg-muted" />
          </div>
        </div>
        <div>
          <Sub>Surfaces</Sub>
          <div className="mt-2 flex flex-wrap gap-1">
            <Swatch name="background" className="bg-background" />
            <Swatch name="card" className="bg-card" />
            <Swatch name="popover" className="bg-popover" />
            <Swatch name="border" className="bg-border" />
            <Swatch name="input" className="bg-input" />
            <Swatch name="ring" className="bg-ring" />
          </div>
        </div>
        <div>
          <Sub>Status</Sub>
          <div className="mt-2 flex flex-wrap gap-1">
            <Swatch name="positive" className="bg-positive" />
            <Swatch name="warning" className="bg-warning" />
            <Swatch name="oil" className="bg-oil" />
            <Swatch name="flame" className="bg-flame" />
          </div>
        </div>
        <div>
          <Sub>Sidebar chrome</Sub>
          <div className="mt-2 flex flex-wrap gap-1">
            <Swatch name="sidebar" className="bg-sidebar" />
            <Swatch name="sidebar-accent" className="bg-sidebar-accent" />
            <Swatch name="sidebar-border" className="bg-sidebar-border" />
          </div>
        </div>
        <Panel className="flex items-center gap-3 bg-muted/50">
          <Copy className="size-4 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            Never ship raw hex — reference tokens only: <code className="font-mono text-xs">bg-primary</code>,{" "}
            <code className="font-mono text-xs">text-muted-foreground</code>,{" "}
            <code className="font-mono text-xs">border-border</code>.
          </p>
        </Panel>
      </div>
    </Page>
  )
}

export function TypographyPage() {
  return (
    <Page title="Typography" description="Inter Variable body, system mono for code. Compact dashboard scale — 12px floor.">
      <div className="space-y-6">
        <Panel className="space-y-3">
          <p className="text-2xl font-bold tracking-tight">Heading 1 — Bold 24px · page titles</p>
          <p className="text-xl font-semibold tracking-tight">Heading 2 — Semibold 20px · sections</p>
          <p className="text-lg font-semibold">Heading 3 — Semibold 18px · cards</p>
          <p className="text-base font-medium">Heading 4 — Medium 16px · labels</p>
          <p className="text-sm">Body — Regular 14px · default reading size</p>
          <p className="text-xs text-muted-foreground">Caption — 12px muted · meta and hints</p>
          <p className="font-mono text-sm">Monospace — ids, tokens, endpoints</p>
        </Panel>
        <div className="grid gap-4 md:grid-cols-2">
          <Panel>
            <Sub>Usage</Sub>
            <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
              <li>One bold 24px heading per page — it is the anchor.</li>
              <li>14px body everywhere; 13px+ on data-dense tables.</li>
              <li>Caption is muted, never colored — status speaks via badges.</li>
            </ul>
          </Panel>
          <Panel>
            <Sub>Live specimen</Sub>
            <div className="mt-2 space-y-1.5 text-sm">
              <p><span className="font-medium">Points of origin</span> — each app registers its permission list at deploy.</p>
              <p className="text-xs text-muted-foreground">Last sync: 2 minutes ago</p>
              <p className="font-mono text-xs">PUT /v1/apps/&#123;app&#125; → 204</p>
            </div>
          </Panel>
        </div>
      </div>
    </Page>
  )
}

const ICONS = [
  { Icon: Settings, name: "Settings" }, { Icon: Terminal, name: "Terminal" },
  { Icon: Search, name: "Search" }, { Icon: Bell, name: "Bell" },
  { Icon: Calendar, name: "Calendar" }, { Icon: Eye, name: "Eye" },
  { Icon: Pencil, name: "Pencil" }, { Icon: Trash2, name: "Trash2" },
  { Icon: Download, name: "Download" }, { Icon: Upload, name: "Upload" },
  { Icon: Copy, name: "Copy" }, { Icon: RefreshCw, name: "RefreshCw" },
  { Icon: ArrowRight, name: "ArrowRight" }, { Icon: MoreHorizontal, name: "More" },
  { Icon: Loader2, name: "Loader" }, { Icon: Plus, name: "Plus" },
  { Icon: CheckCircle2, name: "CheckCircle" }, { Icon: AlertCircle, name: "AlertCircle" },
]

export function IconsPage() {
  return (
    <Page title="Icons, radius, skeleton" description="Lucide is the only icon set — 16px inline, 20px in controls. Radius sits on the --radius token (0.625rem).">
      <div className="space-y-6">
        <div>
          <Sub>Icon set (hover for names)</Sub>
          <TooltipProvider>
            <div className="mt-2 flex flex-wrap gap-2">
              {ICONS.map(({ Icon, name }) => (
                <Tooltip key={name}>
                  <TooltipTrigger asChild>
                    <button type="button" className="flex size-10 cursor-default items-center justify-center rounded-lg border bg-card transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                      <Icon className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{name}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </TooltipProvider>
        </div>
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <Sub>Radius</Sub>
            <div className="mt-2 flex flex-wrap items-end gap-4">
              {["rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full"].map((c) => (
                <div key={c} className="flex flex-col items-center gap-1.5">
                  <div className={cn("h-16 w-16 border bg-muted", c)} />
                  <span className="font-mono text-[10px] text-muted-foreground">{c.replace("rounded-", "")}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <Sub>Skeleton — match the shape it stands in for</Sub>
            <div className="mt-2 flex items-center gap-4 rounded-lg border p-4">
              <Skeleton className="size-10 rounded-full" />
              <div className="space-y-2">
                <Skeleton className="h-4 w-48" />
                <Skeleton className="h-3 w-32" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </Page>
  )
}
