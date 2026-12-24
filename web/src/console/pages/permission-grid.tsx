// Permission matrix (role editor + an organization's apps and features): one section per app, resources as rows, that app's actions as aligned columns.
import { Boxes, Lock } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { cn } from "@/lib/utils"
import { appTitle, splitPermission } from "../data"
import { APP_ICON } from "./overview"

// read first, then writes, then the dangerous ones: same column order in every app
const ORDER = ["read", "export", "command", "dispatch", "restrict", "approve", "deploy"]

export type AppPerms = { app: string; permissions: readonly string[] }

export function PermissionGrid({ apps, selected, onToggle, allowed, readOnly }: {
  apps: readonly AppPerms[]
  selected: ReadonlySet<string>
  onToggle?: (p: string, on: boolean) => void
  allowed?: (p: string) => boolean
  readOnly?: boolean
}) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card"><div className="w-max min-w-full divide-y">
      {apps.map((a) => {
        const rows = new Map<string, Set<string>>()
        for (const p of a.permissions) { const [r, act] = splitPermission(p); rows.set(r, (rows.get(r) ?? new Set()).add(act)) }
        const cols = [...new Set(a.permissions.map((p) => splitPermission(p)[1]))].sort((x, y) => (ORDER.indexOf(x) + 1 || 99) - (ORDER.indexOf(y) + 1 || 99) || x.localeCompare(y))
        const grantable = a.permissions.filter((p) => allowed?.(p) ?? true)
        const on = grantable.filter((p) => selected.has(p)).length
        const Icon = APP_ICON[a.app] ?? Boxes
        const grid = { gridTemplateColumns: `minmax(11rem,1fr) repeat(${cols.length}, 4.5rem)` }
        return (
          <section key={a.app}>
            <div className="grid items-center bg-muted/40 px-4 py-2 text-xs text-muted-foreground" style={grid}>
              <span className="flex flex-wrap items-center gap-x-2 pr-3 text-sm font-medium text-foreground">
                <Icon className="size-4 text-muted-foreground" /><span>{appTitle(a.app)}</span>
                <span className="font-normal text-muted-foreground tabular-nums">{on} of {grantable.length} allowed</span>
              </span>
              {cols.map((c) => <span key={c} className="min-w-0 pr-2 font-medium [overflow-wrap:anywhere]">{c}</span>)}
            </div>
            {[...rows].map(([res, acts]) => (
              <div key={res} className="grid items-center border-t px-4 py-2 text-sm" style={grid}>
                <span className="font-mono text-xs">{res.slice(a.app.length + 1)}</span>
                {cols.map((act) => {
                  if (!acts.has(act)) return <span key={act} aria-hidden />
                  const p = `${res}:${act}`
                  const ok = allowed?.(p) ?? true
                  if (!ok) return (
                    <span key={act} title="This organization does not have this feature" className="flex items-center gap-1 text-xs text-warning">
                      <Lock className="size-3" /> Locked
                    </span>
                  )
                  return (
                    <span key={act}>
                      <Checkbox checked={selected.has(p)} disabled={readOnly} aria-label={p} onCheckedChange={(v) => onToggle?.(p, v === true)} />
                    </span>
                  )
                })}
              </div>
            ))}
          </section>
        )
      })}
    </div></div>
  )
}

export function PermissionList({ perms, known }: { perms: readonly string[]; known: ReadonlySet<string> }) {
  if (perms.length === 0) return <span className="text-sm text-muted-foreground">No app permissions</span>
  const byApp = new Map<string, string[]>()
  for (const p of perms) { const app = p.split(":")[0]!; byApp.set(app, [...(byApp.get(app) ?? []), p]) }
  return (
    <dl className="grid gap-1.5 text-sm">
      {[...byApp].map(([app, ps]) => (
        <div key={app} className="flex gap-3">
          <dt className="w-24 shrink-0 text-muted-foreground">{appTitle(app)}</dt>
          <dd className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs leading-5">
            {ps.map((p) => {
              const [res, act] = splitPermission(p)
              return <span key={p} className={known.has(p) ? "" : "text-destructive line-through"} title={known.has(p) ? undefined : "No longer registered by the app: ignored"}>{res.slice(app.length + 1)}.{act}</span>
            })}
          </dd>
        </div>
      ))}
    </dl>
  )
}
