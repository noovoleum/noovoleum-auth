import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Boxes, Building2, ChartLine, Check, Fingerprint, KeyRound, Minus, Radio, ShieldHalf, Truck, Users, UsersRound, type LucideIcon } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { PageHeader, SectionHeader, useMe } from "../shell"
import { appsAtom, ceilingAtom, splitPermission } from "../data"
import { directoryDetailQuery, membersSource, orgMembersQuery, orgRolesQuery, rolesSource } from "../directory-data"
import { EmptyState } from "@/components/ui/empty-state"
import { QueryState } from "../components/query-state"

export const APP_ICON: Record<string, LucideIcon> = { nexus: Radio, warden: Truck, wellspring: ChartLine, ucoapp: UsersRound }

export function Overview({ orgId }: { orgId: string }) {
  const me = useMe()
  const org = me.orgs.find((o) => o.id === orgId)
  const source = rolesSource(me, orgId)
  const membersReadable = !org || membersSource(me, orgId) !== undefined
  const members = useQuery({ ...orgMembersQuery(me, orgId), enabled: !!org && membersReadable })
  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: !!org && source !== undefined })
  // A platform operator outside this organization sees its counts, all from this one answer, without the parts about their own access.
  const detail = useQuery({ ...directoryDetailQuery("orgs", me.user.id, orgId), enabled: !org && !!me.orgRead })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const total = appList.reduce((n, a) => n + a.permissions.length, 0)
  const allowed = AsyncResult.isSuccess(ceiling) ? (ceiling.value.everything ? total : ceiling.value.permissions.length) : 0
  const pct = total ? Math.round((allowed / total) * 100) : 0
  const measured = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  const mine = new Set(org?.permissions)
  if (!org && !me.orgRead) return <EmptyState icon={Building2} title="You’re not in this organization" description="Its overview is for its members. Ask one of its administrators to add you."
    action={!me.orgs.length && <Button asChild variant="outline" size="sm"><Link to="/">My apps</Link></Button>} />
  // Nothing else on this page notices an organization that does not exist.
  if (!org && (!detail.data || detail.isError)) return <QueryState pending={detail.isPending} pendingLabel="Loading organization" error={detail.error} errorTitle="Could not load this organization"
    onRetry={() => void detail.refetch()} retrying={detail.isFetching}>{null}</QueryState>
  const count = (n: number | undefined, more: boolean | undefined) => n === undefined ? "–" : `${n}${more ? "+" : ""}`
  const memberCount = org ? count(members.data?.items.length, members.data?.more) : count(detail.data?.members?.length, detail.data?.more_members)
  const roleTotal = org ? roles.data?.length : detail.data?.roles?.length
  const roleCount = count(roleTotal, source === "directory" && (roleTotal ?? 0) >= 100) // the directory stops at 100 and does not say so
  return (
    <>
      <PageHeader title={(org ?? detail.data!).name} description={org
        ? <>Your role here is <span className="rounded-md border px-1.5 py-0.5 font-mono text-xs text-foreground">{org.role}</span></>
        : "Operator view. You are not a member of this organization."} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={Users} label="Members" value={memberCount} to={membersReadable ? "members" : undefined} orgId={orgId} foot={<p className="mt-1 text-xs text-muted-foreground">{membersReadable ? "Manage members →" : "Your access doesn’t include these."}</p>} />
        <Stat icon={KeyRound} label="Custom roles" value={roleCount} to={source ? "roles" : undefined} orgId={orgId} foot={<p className="mt-1 text-xs text-muted-foreground">{source ? "plus owner, admin, member" : "Your access doesn’t include these."}</p>} />
        <Stat icon={ShieldHalf} label="Ceiling" value={measured ? `${pct}%` : "–"} to="ceiling" orgId={orgId}
          foot={measured && <div className="mt-3"><div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div><p className="mt-1.5 text-xs text-muted-foreground">{allowed} of {total} allowed</p></div>} />
        {org && <Stat icon={Fingerprint} label="Your permissions" value={org.permissions.length} foot={<p className="mt-1 text-xs text-muted-foreground">across {new Set(org.permissions.map((p) => p.split(":")[0])).size} apps</p>} />}
      </div>
      {org && <section className="mt-2 space-y-3">
        <SectionHeader title="Your access by app" description="What each app receives in your sign-in token." />
        <div className="grid gap-4 md:grid-cols-2">
          {appList.map((a) => {
            const Icon = APP_ICON[a.app] ?? Boxes
            const have = a.permissions.filter((p) => mine.has(p)).length
            return (
              <Card key={a.app}>
                <CardHeader className="flex flex-row items-center gap-3">
                  <span className="grid size-9 place-items-center rounded-lg border bg-muted/50"><Icon className="size-4" /></span>
                  <div className="flex-1">
                    <CardTitle className="capitalize">{a.app}</CardTitle>
                    <CardDescription className="text-xs tabular-nums">{have} of {a.permissions.length} granted</CardDescription>
                  </div>
                </CardHeader>
                <CardContent>
                  <ul className="grid gap-x-3 gap-y-1.5 font-mono text-xs sm:grid-cols-2">
                    {a.permissions.map((p) => {
                      const [res, act] = splitPermission(p)
                      const on = mine.has(p)
                      return (
                        <li key={p} className={on ? "flex items-start gap-1.5" : "flex items-start gap-1.5 text-muted-foreground"}>
                          {on ? <Check className="mt-0.5 size-3 shrink-0 text-positive" /> : <Minus className="mt-0.5 size-3 shrink-0" />}
                          <span className={cn("min-w-0 [overflow-wrap:anywhere]", !on && "line-through decoration-muted-foreground/40")}>{res.slice(a.app.length + 1)}.<wbr />{act}</span>
                        </li>
                      )
                    })}
                  </ul>
                </CardContent>
              </Card>
            )
          })}
        </div>
      </section>}
    </>
  )
}

function Stat({ icon: Icon, label, value, foot, to, orgId }: { icon: LucideIcon; label: string; value: string | number; foot?: React.ReactNode; to?: "members" | "roles" | "ceiling"; orgId?: string }) {
  const body = (
    <Card className={cn("h-full gap-0", to && "transition-colors hover:bg-muted/40")}>
      <CardContent>
        <div className="flex items-center justify-between text-sm text-muted-foreground">{label}<Icon className="size-4" /></div>
        <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">{value}</div>
        {foot}
      </CardContent>
    </Card>
  )
  return to && orgId ? <Link to={`/orgs/$orgId/${to}` as "/orgs/$orgId/members"} params={{ orgId }}>{body}</Link> : body
}
