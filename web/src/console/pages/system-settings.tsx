import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { metaAtom } from "../data"
import { PageHeader, useMe } from "../shell"

function duration(seconds: number) {
  for (const [size, unit] of [[86400, "day"], [3600, "hour"], [60, "minute"]] as const) {
    if (seconds >= size && seconds % size === 0) return `${seconds / size} ${unit}${seconds === size ? "" : "s"}`
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`
}

export function SystemSettings() {
  const { settingsRead } = useMe()
  return <>
    <PageHeader title="System settings" description="View configuration for this identity provider." />
    {settingsRead ? <ProviderSettings /> : <p role="alert" className="text-sm">You don’t have permission to view system settings.</p>}
  </>
}

function ProviderSettings() {
  const meta = useAtomValue(metaAtom)
  const refresh = useAtomRefresh(metaAtom)
  const failure = () => <div role="alert" className="flex items-center gap-3 text-sm">Could not load system settings. <Button variant="outline" onClick={refresh}>Retry</Button></div>
  return AsyncResult.builder(meta)
    .onInitial(() => <Skeleton className="h-40" aria-label="Loading system settings" />)
    .onDefect(failure)
    .onSuccess((m) => <div className="space-y-8">{([
      ["Identity provider", [["Issuer", m.issuer], ["Staff sign-in", m.sso ? "Noovoleum SSO · Enabled" : "Disabled"]]],
      ["Token lifetimes", [["Access token", duration(m.accessTokenTtlSeconds)], ["Refresh token", duration(m.refreshTokenTtlSeconds)]]],
    ] as const).map(([section, rows]) => <section key={section} className="space-y-3">
      <h2 className="text-[17px] font-semibold">{section}</h2>
      <dl className="divide-y border-y text-sm">{rows.map(([name, value]) => <div key={name} className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <dt className="font-medium">{name}</dt><dd className="text-muted-foreground [overflow-wrap:anywhere]">{value}</dd>
      </div>)}</dl>
    </section>)}</div>).render()
}
