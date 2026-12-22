import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Boxes, ChartLine, Check, Fingerprint, KeyRound, Minus, Radio, ShieldHalf, Truck, Users, UsersRound, type LucideIcon } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { PageHeader, useMe } from "../shell"
import { appsAtom, ceilingAtom, splitPermission } from "../data"
import { orgMembersQuery, orgRolesQuery } from "../directory-data"

export const APP_ICON: Record<string, LucideIcon> = { nexus: Radio, warden: Truck, wellspring: ChartLine, ucoapp: UsersRound }

export function Overview({ orgId }: { orgId: string }) {
  const me = useMe()
  const org = me.orgs.find((o) => o.id === orgId)
  const members = useQuery(orgMembersQuery(me, orgId))
  const roles = useQuery(orgRolesQuery(me, orgId))
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  if (!org) return null
  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const total = appList.reduce((n, a) => n + a.permissions.length, 0)
  const allowed = AsyncResult.isSuccess(ceiling) ? (ceiling.value.everything ? total : ceiling.value.permissions.length) : 0
  const pct = total ? Math.round((allowed / total) * 100) : 0
  const mine = new Set(org.permissions)
  return (
    <>
      <PageHeader title={org.name} description={<>Your role here is <span className="rounded-md border px-1.5 py-0.5 font-mono text-xs text-foreground">{org.role}</span></>} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat icon={Users} label="Members" value={members.data ? `${members.data.items.length}${members.data.more ? "+" : ""}` : "–"} to="members" orgId={orgId} foot={<p className="mt-1 text-xs text-muted-foreground">Manage members →</p>} />
        <Stat icon={KeyRound} label="Custom roles" value={roles.data?.length ?? "–"} to="roles" orgId={orgId} foot={<p className="mt-1 text-xs text-muted-foreground">plus owner, admin, member</p>} />
        <Stat icon={ShieldHalf} label="Ceiling" value={`${pct}%`} to="ceiling" orgId={orgId}
          foot={<div className="mt-3"><div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div><p className="mt-1.5 text-xs text-muted-foreground">{allowed} of {total} allowed</p></div>} />
        <Stat icon={Fingerprint} label="Your permissions" value={org.permissions.length} foot={<p className="mt-1 text-xs text-muted-foreground">across {new Set(org.permissions.map((p) => p.split(":")[0])).size} apps</p>} />
      </div>
      <div>
        <h2 className="mb-1 text-base font-semibold">Your access by app</h2>
        <p className="mb-4 text-sm text-muted-foreground">What each app receives in your sign-in token.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {appList.map((a) => {
            const Icon = APP_ICON[a.app] ?? Boxes
            const have = a.permissions.filter((p) => mine.has(p)).length
            return (
              <Card key={a.app} className="gap-4 py-5">
                <CardHeader className="flex flex-row items-center gap-3 px-5">
                  <span className="grid size-9 place-items-center rounded-lg border bg-muted/50"><Icon className="size-4" /></span>
                  <div className="flex-1">
                    <CardTitle className="capitalize">{a.app}</CardTitle>
                    <CardDescription className="text-xs tabular-nums">{have} of {a.permissions.length} granted</CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="px-5">
                  <ul className="grid gap-x-4 gap-y-1.5 pl-12 text-sm sm:grid-cols-2">
                    {a.permissions.map((p) => {
                      const [res, act] = splitPermission(p)
                      const on = mine.has(p)
                      return (
                        <li key={p} className={on ? "flex items-center gap-2" : "flex items-center gap-2 text-muted-foreground"}>
                          {on ? <Check className="size-3.5 text-positive" /> : <Minus className="size-3.5" />}
                          <span className={on ? "font-mono text-[13px]" : "font-mono text-[13px] line-through decoration-muted-foreground/40"}>{res.slice(a.app.length + 1)}.{act}</span>
                        </li>
                      )
                    })}
                  </ul>
                </CardContent>
              </Card>
            )
          })}
        </div>
      </div>
    </>
  )
}

function Stat({ icon: Icon, label, value, foot, to, orgId }: { icon: LucideIcon; label: string; value: string | number; foot?: React.ReactNode; to?: "members" | "roles" | "ceiling"; orgId?: string }) {
  const body = (
    <Card className="h-full gap-0 py-5 transition-colors hover:bg-muted/40">
      <CardContent className="px-5">
        <div className="flex items-center justify-between text-sm text-muted-foreground">{label}<Icon className="size-4" /></div>
        <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">{value}</div>
        {foot}
      </CardContent>
    </Card>
  )
  return to && orgId ? <Link to={`/orgs/$orgId/${to}` as "/orgs/$orgId/members"} params={{ orgId }}>{body}</Link> : body
}
