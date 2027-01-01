// Home: what the console already knows about this person, on one page. Their apps by last use, what waits for their
// decision, what needs fixing (whoever may read applications) and the newest activity (whoever may read a log). Every
// part reads what its own page reads, under the same query key, and loads and fails on its own; a part a person may not
// see is not drawn and never asked for. Nothing is decided here (contract/designs/mcp-gateway.md P4): "Review" goes to
// the page that shows everything that would run.
import { useEffect, useState, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { Badge, Button, EmptyRow, EmptyState, HoverCard, HoverCardContent, HoverCardTrigger, Input, QueryState, cn } from "@noovoleum/ui"
import { ArrowUpRight, Fingerprint, LayoutGrid, Plus, SearchX } from "lucide-react"
import { PageHeader, canReadOrgAudit, useCurrentOrg, useMe } from "../shell"
import { INSTANCE_ROLE, json } from "../directory-data"
import { proposalsQuery, waiting } from "../proposals-data"
import { passkeySupported } from "../sign-in"
import { AccessIcon } from "./access"
import { clientsQuery, isEmptyDiff, type Client } from "./applications"
import { Initials } from "./audit"
import { describeEvent, type Event } from "./audit-event"
import { countdown, elevationsQuery, type Elevation } from "./approvals"
import { appBeside, explain, left, plain } from "./proposals"
import type { PersonalApp } from "../../../../shared/api.ts"

type App = typeof PersonalApp.Type
const SIX = 6, FIVE = 5 // tiles before "Show all", rows before "All approvals"

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" })
/** How long ago, in words. */
const ago = (iso: string, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} hr ago`
  if (s < 2 * 86_400) return "yesterday"
  return day.format(new Date(iso))
}
/** "Used 4 min ago": the time is the newest refresh token the server issued to this person through the app's own client
 *  (server/my-apps.ts lastUsed), which not every sign-in writes, so no time is no recorded use; never "Opened". */
const used = (last: string | null | undefined) => (last ? `Used ${ago(last)}` : "No recorded use")
/** Latest used first; the ones never used follow by name. */
const byUse = (apps: readonly App[]) => [...apps].sort((a, b) =>
  (Number.isNaN(Date.parse(a.last_used ?? "")) ? 1 : 0) - (Number.isNaN(Date.parse(b.last_used ?? "")) ? 1 : 0)
  || (Date.parse(b.last_used ?? "") || 0) - (Date.parse(a.last_used ?? "") || 0) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))

const count = (n: number) => <span className="text-sm font-normal text-muted-foreground tabular-nums">{n}</span>

/** A part's heading with its link on the same line, whatever the width: the heading wraps, the link never moves under
 *  it. SectionHeader's `basis-72` would push the link under the heading in a column this narrow; that stays as it is on
 *  the pages that have it. */
function Part({ id, title, actions }: { id: string; title: ReactNode; actions?: ReactNode }) {
  return <div className="flex items-center justify-between gap-x-3">
    <h2 id={id} className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">{title}</h2>
    {actions && <div className="shrink-0">{actions}</div>}
  </div>
}
const partLink = "text-sm text-muted-foreground hover:text-foreground"

function NoApps() {
  const me = useMe()
  const firstOrg = me.orgs[0]
  return <EmptyState icon={LayoutGrid} title="No accessible apps yet"
    description="Apps you can open appear here once your role in an organization includes app permissions."
    action={firstOrg
      ? <Button asChild variant="outline"><Link to="/orgs/$orgId/overview" params={{ orgId: firstOrg.slug }}>View organization</Link></Button>
      : me.appManage
        ? <Button asChild><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
        : <Button asChild variant="outline"><Link to="/account/security">Account settings</Link></Button>} />
}

const tileClass = "flex min-h-16 w-full items-center gap-3 rounded-lg border bg-card p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"

/** One app: a click opens it as "Open app" does. Without a launch link it is shown, not clickable, and says so under
 *  its name, where the time of last use stands. */
function Tile({ app }: { app: App }) {
  const body = <>
    <AccessIcon app={app} />
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="block text-sm font-medium">{app.title}</span><span className="block text-xs text-muted-foreground">{used(app.last_used)}</span>
      {!app.href && <span className="block text-xs text-muted-foreground">No launch link</span>}</span>
    {app.href && <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
  </>
  return <li><HoverCard openDelay={200}><HoverCardTrigger asChild>
    {app.href ? <a href={app.href} referrerPolicy="no-referrer" className={cn(tileClass, "hover:bg-muted/60")}>{body}</a> : <div tabIndex={0} className={tileClass}>{body}</div>}
  </HoverCardTrigger>
    <HoverCardContent className="text-sm">Access through <span className="font-medium [overflow-wrap:anywhere]">{app.organizations.map((o) => o.name).join(", ")}</span></HoverCardContent>
  </HoverCard></li>
}

function YourApps({ className }: { className?: string }) {
  const me = useMe()
  const [all, setAll] = useState(false), [search, setSearch] = useState("")
  const query = useQuery({ queryKey: ["app-overview", me.user.id], queryFn: ({ signal }) => json<App[]>("/v1/me/apps/overview", { signal }), staleTime: 0 })
  const apps = byUse(query.data ?? [])
  const needle = search.trim().toLowerCase()
  const matching = apps.filter((a) => `${a.title} ${a.id}`.toLowerCase().includes(needle))
  const shown = all || needle ? matching : matching.slice(0, SIX)
  return <section aria-labelledby="apps-h" className={cn("space-y-3", className)}>
    <Part id="apps-h" title={<>Your apps {query.isSuccess && count(apps.length)}</>} actions={<span className={partLink}>Latest used first</span>} />
    {all && <Input type="search" aria-label="Search your apps" placeholder="Search apps" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-xs" />}
    <QueryState pending={query.isPending} pendingLabel="Loading apps" error={query.error} errorTitle="Could not load your apps" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {query.data && !apps.length ? <NoApps />
        : matching.length ? <ul aria-label="Your apps" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{shown.map((app) => <Tile key={app.id} app={app} />)}</ul>
          : needle ? <EmptyState tone="no-results" icon={SearchX} title="No matching apps"
            description={`No accessible app matches “${search.trim()}” — clear the search to see all of your apps.`}
            action={<Button variant="outline" onClick={() => setSearch("")}>Clear search</Button>} /> : null}
      {!needle && apps.length > SIX && <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
        <span>Showing {shown.length} of {apps.length}</span>
        <Button variant="outline" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${apps.length}`}</Button>
      </div>}
    </QueryState>
  </section>
}

/** The time, once a second, so that a row leaves the list when its deadline passes (as Countdown in approvals.tsx does). */
function useClock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  return now
}

/** What this person may decide, soonest deadline first: all of it is counted, five are shown. Approving waits for the
 *  page that shows what would run (mcp-gateway.md P4): here is a way there, nothing more. Rows come only from a read that
 *  succeeded, so a failed refresh shows an error instead of stale rows pushing others out. With agents switched off (the
 *  query answers null) that part is missing, and with no right to read access requests either, so is the whole section;
 *  "All approvals" leads to a page that exists only while agents are on. */
function NeedsYou({ className }: { className?: string }) {
  const me = useMe()
  const proposals = useQuery(proposalsQuery(me.user.id))
  // Access requests need both: the read, and the decide right whose loss ends the page that shows them (approvals.tsx).
  const canSee = me.platformRead === true && me.elevationDecide === true
  // Read again every fifteen seconds, here only: a decision elsewhere, or a deadline, changes what waits.
  const elevations = useQuery({ ...elevationsQuery(me.user.id), enabled: canSee, refetchInterval: 15_000 })
  const now = useClock()
  if (proposals.data === null && !canSee) return null
  const review = (go: ReactNode) => <Button asChild size="sm" variant="outline">{go}</Button>
  const row = (key: string, title: ReactNode, meta: ReactNode, timeLeft: string, go: ReactNode) =>
    <li key={key} className="space-y-1.5 px-4 py-3">
      <div className="flex items-start justify-between gap-3"><span id={`needs-${key}`} className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{title}</span><Badge tone="warning" className="shrink-0">{timeLeft}</Badge></div>
      <p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{meta}</p>
      {review(go)}
    </li>
  // The server's can_approve is the rule: it already refuses a person their own request where that must not be.
  const mine = (r: Elevation) => r.status === "pending" && r.can_approve && Date.parse(r.decision_deadline) > now
  const all = [
    ...(proposals.isSuccess && proposals.data ? waiting(proposals.data).map((p) => ({ kind: "proposal" as const, at: p.expires_at, row: row(`p:${p.id}`, explain(p).headline,
      <><bdi>{plain(p.agent ?? "An agent")}</bdi>{appBeside(p)}</>, left(p), <Link to="/approvals" search={{ id: p.id }} id={`review-p:${p.id}`} aria-labelledby={`review-p:${p.id} needs-p:${p.id}`}>Review</Link>) })) : []),
    ...(canSee && elevations.isSuccess ? (elevations.data?.items ?? []).filter(mine).map((r) => ({ kind: "elevation" as const, at: r.decision_deadline, row: row(`e:${r.id}`,
      `${r.roles.map((role) => INSTANCE_ROLE[role] ?? role).join(", ")} for ${r.subject.name}`, `Requested by ${r.requester.name}`,
      `${countdown(r.decision_deadline, now).text} left`, <Link to="/system/staff" aria-label={`Review access request for ${r.subject.name}`}>Review</Link>) })) : []),
  ].sort((a, b) => a.at.localeCompare(b.at))
  const asks = all.slice(0, FIVE)
  // "All approvals" lists agents only: access requests beyond the five get their own way to the page that lists them.
  const hiddenRequests = all.slice(FIVE).filter((a) => a.kind === "elevation").length
  // While either read is loading or has failed, how many wait is not known: no count, no quiet line.
  const settled = proposals.isSuccess && (!canSee || elevations.isSuccess)
  return <section aria-labelledby="needs-h" className={cn("space-y-3", className)}>
    <Part id="needs-h" title={<>Needs you {settled && all.length > 0 && count(all.length)}</>} actions={proposals.isSuccess && proposals.data && all.length > 0 && <Link to="/approvals" search={{ id: undefined }} className={partLink}>All approvals →</Link>} />
    {proposals.isPending && <QueryState pending pendingLabel="Loading approvals" error={null} errorTitle="" onRetry={() => {}}>{null}</QueryState>}
    {proposals.isError && <QueryState pending={false} error={proposals.error} errorTitle="Could not load approvals" onRetry={() => void proposals.refetch()} retrying={proposals.isFetching}>{null}</QueryState>}
    {canSee && elevations.isPending && <QueryState pending pendingLabel="Loading access requests" error={null} errorTitle="" onRetry={() => {}}>{null}</QueryState>}
    {canSee && elevations.isError && <QueryState pending={false} error={elevations.error} errorTitle="Could not load access requests" onRetry={() => void elevations.refetch()} retrying={elevations.isFetching}>{null}</QueryState>}
    {asks.length ? <ul aria-label="Waiting for you" className="divide-y overflow-hidden rounded-lg border bg-card">{asks.map((a) => a.row)}</ul>
      : settled ? <EmptyRow>Nothing waiting for your decision.</EmptyRow> : null}
    {hiddenRequests > 0 && <Link to="/system/staff" className={cn(partLink, "block")}>{hiddenRequests} more access request{hiddenRequests === 1 ? "" : "s"}</Link>}
  </section>
}

type Issue = { app: Client; badge: string; error?: boolean; text: string }
const diffText = (d: NonNullable<Client["registry_diff"]>) => {
  const n = (total: number, one: string, many = one) => (total > 0 ? `${total} ${total === 1 ? one : many}` : "")
  // `changed` and `changed_descriptions` are the same permissions (acl.ts manifestDiff): counted once, as what changed.
  return `${[n(d.added.length, "added"), n(d.removed.length, "removed"), n(d.restores.length, "restored"), n(d.changed_descriptions?.length ?? d.changed.length, "description changed", "descriptions changed"), d.display_name_changed ? "a new name" : ""].filter(Boolean).join(", ") || "a new version"}.`
}
const issuesOf = (c: Client): Issue[] => [
  ...(c.registry_error != null ? [{ app: c, badge: "Not answering", error: true, text: "Its permission list could not be read." }] : []),
  ...(!isEmptyDiff(c.registry_diff) ? [{ app: c, badge: "Review", text: `Changes wait for review: ${diffText(c.registry_diff!)}` }] : []),
  ...(c.rotation_pending ? [{ app: c, badge: "Old secret", text: "The old client secret still works." }] : []),
]

/** From the Applications page's own answer: one row per problem, a link to the app's page, and no action here. */
function NeedsFixing({ className }: { className?: string }) {
  const me = useMe()
  const apps = useQuery({ ...clientsQuery, enabled: me.appRead === true })
  if (me.appRead !== true) return null
  if (apps.isPending) return <QueryState pending pendingLabel="Loading applications" error={null} errorTitle="" onRetry={() => {}} className={className}>{null}</QueryState>
  if (apps.isError) return <QueryState pending={false} error={apps.error} errorTitle="Could not load applications" onRetry={() => void apps.refetch()} retrying={apps.isFetching} className={className}>{null}</QueryState>
  const issues = apps.data.items.flatMap(issuesOf)
  if (!issues.length) return null
  return <section aria-labelledby="fixing-h" className={cn("space-y-3", className)}>
    <Part id="fixing-h" title={<>Needs fixing {count(issues.length)}</>} actions={<Link to="/applications" search={{ q: "" }} className={partLink}>Applications →</Link>} />
    <ul aria-label="Applications that need fixing" className="divide-y overflow-hidden rounded-lg border bg-card">
      {issues.map(({ app, badge, error, text }) => <li key={`${app.app}:${badge}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
        <Badge variant="outline" className={cn("rounded-md", error ? "border-destructive/50 text-destructive" : "border-tone-warning/50 text-tone-warning")}>{badge}</Badge>
        <Link to="/applications/clients/$app" params={{ app: app.app }} search={{ q: "" }} className="font-medium [overflow-wrap:anywhere]">{app.display_name ?? app.app}</Link>
        <span className="min-w-0 basis-full text-muted-foreground [overflow-wrap:anywhere] sm:flex-1 sm:basis-40">{text}</span>
      </li>)}
    </ul>
  </section>
}

/** The newest events in the words of the audit log, for whoever may read one: the whole installation with `auditRead`,
 *  else the organization of the top bar when this person may read its log. `limit=6` is the only filter. */
function Activity({ className }: { className?: string }) {
  const me = useMe(), { org } = useCurrentOrg()
  const all = me.auditRead === true
  const base = all ? "/v1/audit" : org && canReadOrgAudit(me, org) ? `/v1/orgs/${encodeURIComponent(org.id)}/audit` : null
  const query = useQuery({ queryKey: ["audit", base, me.user.id, all, !!me.auditPiiRead, all ? undefined : org?.may, "?limit=6"], enabled: !!base, retry: false,
    queryFn: ({ signal }) => json<{ items: Event[]; next: string | null }>(`${base}?limit=6`, { signal }) })
  if (!base) return null
  return <section aria-labelledby="activity-h" className={cn("space-y-3", className)}>
    <Part id="activity-h" title={all ? "Recent activity across Auth" : `Recent activity in ${org!.name}`}
      actions={all ? <Link to="/audit" className={partLink}>Open audit log →</Link>
        : <Link to="/orgs/$orgId/audit" params={{ orgId: org!.slug }} className={partLink}>Open audit log →</Link>} />
    <QueryState pending={query.isPending} pendingLabel="Loading activity" error={query.error} errorTitle="Could not load activity" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {query.data?.items.length ? <ul aria-label="Recent activity" className="divide-y overflow-hidden rounded-lg border bg-card">
        {query.data.items.map((row, i) => { const { actor, action, target, suffix } = describeEvent(row); return <li key={`${row.at}:${i}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
          <Initials name={actor} small />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><strong className="font-semibold">{actor}</strong> {action} <strong className="font-semibold">{target}</strong>{suffix}</span>
          <time dateTime={row.at} title={new Date(row.at).toLocaleString()} className="shrink-0 text-xs text-muted-foreground tabular-nums">{ago(row.at)}</time>
        </li> })}
      </ul> : <EmptyRow>No activity yet.</EmptyRow>}
    </QueryState>
  </section>
}

/** The phone reads: passkey line, needs fixing, needs you, apps, activity. Wider: a two-column grid in which the passkey
 *  line and needs fixing span both, then apps and activity left and needs you right (`order` places the grid items). */
export function Home() {
  const me = useMe()
  return <>
    <PageHeader title="Home" />
    <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      {me.passkey === false && passkeySupported() && <div className="order-1 flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm lg:col-span-2">
        <Fingerprint className="size-4 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]"><strong className="font-semibold">No passkey on your account yet.</strong> Add one to sign in without email codes and confirm approvals faster.</p>
        <Button asChild size="sm"><Link to="/account/security">Add passkey</Link></Button>
      </div>}
      <NeedsFixing className="order-2 lg:col-span-2" />
      {/* Wider, the grid places in `order`: what spans both, then the left column, then the right one. */}
      <div className="contents lg:block lg:order-3 lg:col-start-1 lg:space-y-6"><YourApps className="order-4" /><Activity className="order-5" /></div>
      <NeedsYou className="order-3 lg:order-4 lg:col-start-2" />
    </div>
  </>
}
