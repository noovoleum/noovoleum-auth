// Platform overview (CONSOLE §2 page 1), now the Overview section of the merged
// System settings page: dense fact tiles from /v1/admin/overview. A tile whose source
// failed shows "unknown" (C15), never green, with the error and when each value was last checked.
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Activity, Building2, KeyRound, LayoutGrid, Users, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useMe } from "../shell"
import { overviewAtom } from "../data"
import type { PlatformOverview } from "../../../../shared/api.ts"

type Overview = typeof PlatformOverview.Type
type Fact = Overview[keyof Overview]
const clock = (at: string) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

function Tile({ icon: Icon, label, value, foot, fact }: { icon: LucideIcon; label: string; value: React.ReactNode; foot?: React.ReactNode; fact: Fact }) {
  return (
    <Card className="h-full gap-0 py-5">
      <CardContent className="flex h-full flex-col px-5">
        <h3 className="flex items-center justify-between text-sm font-normal text-muted-foreground">{label}<Icon className="size-4" aria-hidden /></h3>
        {fact.value === null
          ? <>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-muted-foreground">Unknown</div>
              <p className="mt-1 text-xs text-destructive [overflow-wrap:anywhere]">{fact.error}</p>
            </>
          : <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">{value}</div>}
        {foot}
        <p className="mt-auto pt-2 text-xs text-muted-foreground">{fact.source} · {fact.value === null ? "unavailable" : "checked"} {clock(fact.checkedAt)}</p>
      </CardContent>
    </Card>
  )
}

function Facts() {
  const overview = useAtomValue(overviewAtom)
  const refresh = useAtomRefresh(overviewAtom)
  return AsyncResult.builder(overview)
    .onInitial(() => <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-32" aria-label="Loading overview" />)}</div>)
    .onError((e) => (
      <div role="alert" className="flex items-center gap-3 text-sm">
        Could not load the platform overview. <Button variant="outline" onClick={refresh}>Retry</Button>
        <span className="text-muted-foreground">{e.message}</span>
      </div>
    ))
    .onSuccess((o) => {
      const u = o.users.value, k = o.keys.value
      return (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Tile icon={Users} label="Users" fact={o.users} value={u && `${u.active}`}
            foot={u && <p className="mt-1 text-xs text-muted-foreground tabular-nums">{u.suspended} suspended</p>} />
          <Tile icon={Building2} label="Organizations" fact={o.organizations} value={o.organizations.value && o.organizations.value} />
          <Tile icon={LayoutGrid} label="Registered apps" fact={o.apps} value={o.apps.value && o.apps.value} />
          <Tile icon={Activity} label="Active sessions" fact={o.sessions} value={o.sessions.value && o.sessions.value} />
          <Tile icon={KeyRound} label="Signing keys" fact={o.keys} value={k && (k.alg ?? "none")}
            foot={k && k.alg && <p className="mt-1 text-xs text-muted-foreground tabular-nums">Newest key {k.ageDays} days old · usable from {new Date(k.notBefore!).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</p>} />
        </div>
      )
    })
    .render()
}

/** Overview section of the merged System settings page (CONSOLE §2 page 1). */
export function OverviewSection() {
  const refresh = useAtomRefresh(overviewAtom)
  return <section className="space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div>
        <h2 className="text-[17px] font-semibold">Platform overview</h2>
        <p className="text-sm text-muted-foreground">Counts, sessions and signing keys across the system, with each value's source and last check.</p>
      </div>
      <Button variant="outline" className="pointer-coarse:h-11" onClick={refresh}>Refresh</Button>
    </div>
    <Facts />
  </section>
}
