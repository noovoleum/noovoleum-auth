import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { Link, useLocation, useNavigate } from "@tanstack/react-router"
import { ArrowLeft, ArrowRight, Download, FileClock, Lock, Search, SearchX } from "lucide-react"
import { Fragment, useEffect, useRef, useState, type ChangeEvent } from "react"
import {
  Avatar, AvatarFallback, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  EmptyState, Field, FieldLabel, HoverCard, HoverCardContent, HoverCardTrigger, Input, ListToolbar, QueryState,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, ToggleGroup, ToggleGroupItem, cn,
} from "@noovoleum/ui"
import { ConfirmIdentity, type Proof } from "./access"
import { CopyValue } from "../components/setting-row"
import { canReadOrgAudit, PageHeader, useMe } from "../shell"
import { ApiError, answered, json, orgMembersQuery } from "../directory-data"
import { describeEvent, fieldsOf, tagFor, type Event } from "./audit-event"

const periods: Record<string, string> = { "7": "Last 7 days", "30": "Last 30 days", "90": "Last 90 days", all: "All time", custom: "Own dates" }
const groups = ["people", "roles", "agents", "settings"]
const defaults = { period: "30", from: "", to: "", actor: "", action: "", type: "", class: "", subject: "", q: "", group: "" }
type Filters = typeof defaults
function readFilters(search: Record<string, unknown>, org: boolean) {
  const f = { ...defaults }
  for (const key of Object.keys(f) as (keyof Filters)[]) {
    const value = search[key]
    if (typeof value === "string" || typeof value === "number") f[key] = String(value)
  }
  if (!groups.includes(f.group) || (org && f.group === "agents")) f.group = ""
  if (!Object.hasOwn(periods, f.period)) f.period = defaults.period
  return f
}

const localDateInstant = (date: string, end: boolean) => {
  const at = new Date(`${date}T00:00:00`)
  if (Number.isNaN(at.getTime())) return date
  if (end) at.setHours(23, 59, 59, 999)
  const iso = at.toISOString()
  return end ? iso.replace(".999Z", ".999999Z") : iso
}
function queryFor({ period, from, to, ...other }: Filters) {
  const params = new URLSearchParams({ limit: "50" })
  for (const [key, value] of Object.entries(other)) if (value.trim()) params.set(key, value.trim())
  if (period === "custom") {
    if (from) params.set("from", localDateInstant(from, false))
    if (to) params.set("to", localDateInstant(to, true))
  } else if (period !== "all") {
    const start = new Date()
    start.setDate(start.getDate() - Number(period) + 1)
    start.setHours(0, 0, 0, 0)
    params.set("from", start.toISOString())
  }
  return `?${params}`
}

/** The export goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and "Confirm it’s you"
 *  shows only if the server asks. */
function ExportDialog({ path, close }: { path: string; close: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const download = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      const res = await answered(path, { method: "POST", body: JSON.stringify(proof ?? {}) })
      const blob = await res.blob()
      const href = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = href
      a.download = /filename="?([^";]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "audit.csv"
      a.click()
      URL.revokeObjectURL(href)
      close()
    } catch (e) {
      if (!confirming && e instanceof ApiError && e.code === "step_up_required") { setConfirming(true); return }
      setError(e instanceof Error ? e.message : "The export could not be prepared."); setAttempt((n) => n + 1)
    } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader>
      <DialogTitle>Confirm export</DialogTitle>
      <DialogDescription>The CSV keeps the filters on this page. Its download is recorded in the audit log.</DialogDescription>
    </DialogHeader>
    {confirming ? <ConfirmIdentity busy={busy} error={error} setError={setError} attempt={attempt} submit="Export" onProof={(proof) => void download(proof)} onCancel={close} />
      : <>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="button" disabled={busy} onClick={() => void download()}>Export</Button></DialogFooter></>}
  </DialogContent></Dialog>
}

function MemberFilter({ orgId, actor, choose }: { orgId: string; actor: string; choose: (value: string) => void }) {
  const me = useMe(), options = orgMembersQuery(me, orgId), members = useQuery({ ...options, staleTime: 30_000 })
  const items = options.enabled && members.isSuccess ? members.data.items : []
  return <Select value={actor || "all"} onValueChange={(v) => choose(v === "all" ? "" : v)}>
    <SelectTrigger aria-label="Person" className="max-w-44 min-w-0 [&>span]:truncate"><SelectValue /></SelectTrigger>
    <SelectContent className="max-w-[min(22rem,90vw)]">
      <SelectItem value="all">Anyone</SelectItem>
      {actor && !items.some(({ user }) => actor === `user:${user.id}`) && <SelectItem value={actor}>{actor}</SelectItem>}
      {items.map(({ user }) => <SelectItem key={user.id} value={`user:${user.id}`} className="[overflow-wrap:anywhere]">{user.name?.trim() || user.email || user.id}</SelectItem>)}
      {members.data?.more && <SelectItem value="more" disabled>First {items.length} members shown</SelectItem>}
      {members.isError && <SelectItem value="error" disabled>Could not load members</SelectItem>}
    </SelectContent>
  </Select>
}

function Toolbar({ orgId, filters, rows, apply }: { orgId?: string; filters: Filters; rows: Event[]; apply: (f: Filters) => void }) {
  const me = useMe(), [draft, setDraft] = useState(filters)
  const [more, setMore] = useState(!!(filters.action || filters.subject || filters.type || filters.class))
  const search = !orgId && me.auditPiiRead ? "Search event names and details" : "Search event names"
  const set = (k: keyof Filters) => (e: ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }))
  const choose = (change: Partial<Filters>) => apply({ ...draft, ...change })
  return <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); apply(draft) }}>
    <ListToolbar>
      <div className="relative min-w-0 flex-1 basis-48 max-sm:basis-full">
        <Input type="search" aria-label={search} placeholder={search} maxLength={100} value={draft.q} onChange={set("q")} className="pl-9" />
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      </div>
      <Select value={draft.period} onValueChange={(period) => choose({ period, from: "", to: "" })}>
        <SelectTrigger aria-label="Period"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(periods).map(([key, name]) => <SelectItem key={key} value={key}>{name}</SelectItem>)}</SelectContent>
      </Select>
      {orgId ? <MemberFilter orgId={orgId} actor={draft.actor} choose={(actor) => choose({ actor })} />
        : <Input aria-label="Person" maxLength={200} value={draft.actor} onChange={set("actor")} className="w-40" autoComplete="off" placeholder={me.auditPiiRead ? "User ID or email" : "User ID"}
            {...(!me.auditPiiRead && { pattern: "[\\w.\\-]+(:[\\w.\\-]+)?", title: "Enter a user ID. You can’t search by address." })} />}
      <ToggleGroup type="single" value={draft.group || "all"} aria-label="Event group" className="flex-wrap gap-1" onValueChange={(v) => choose({ group: v === "all" ? "" : v })}>
        {["all", ...groups].filter((v) => !orgId || v !== "agents").map((v) => <ToggleGroupItem key={v} value={v} className="flex-none rounded-md px-2 text-[13px] text-muted-foreground data-pressed:bg-tone-info/10 data-pressed:text-tone-info">{cap(v)}</ToggleGroupItem>)}
      </ToggleGroup>
      {/* The two go together, so Apply never stands alone on a line of its own on a phone. */}
      <div className="flex gap-2">
        <Button type="button" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>More filters</Button>
        <Button type="submit" variant="outline">Apply</Button>
      </div>
    </ListToolbar>
    {draft.period === "custom" && <div className="flex flex-wrap gap-3">
      <Field className="w-auto"><FieldLabel htmlFor="audit-from">From</FieldLabel><Input id="audit-from" type="date" max={draft.to} value={draft.from} onChange={set("from")} /></Field>
      <Field className="w-auto"><FieldLabel htmlFor="audit-to">To</FieldLabel><Input id="audit-to" type="date" min={draft.from} value={draft.to} onChange={set("to")} /></Field>
    </div>}
    {more && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Field><FieldLabel htmlFor="audit-action">Action prefix</FieldLabel><Input id="audit-action" maxLength={128} value={draft.action} onChange={set("action")} placeholder="member." /></Field>
      <Field><FieldLabel htmlFor="audit-type">Type</FieldLabel><Input id="audit-type" list="audit-types" maxLength={128} value={draft.type} onChange={set("type")} placeholder="org.ceiling.updated" autoComplete="off" />
        {/* Suggestions are the types already loaded for this scope, so the exact filter only ever offers what the list can match. */}
        <datalist id="audit-types">{[...new Set(rows.map((row) => row.type).filter(Boolean) as string[])].sort().map((type) => <option key={type} value={type} />)}</datalist></Field>
      <Field><FieldLabel htmlFor="audit-class">Class</FieldLabel><Select value={draft.class || "all"} onValueChange={(value) => setDraft((d) => ({ ...d, class: value === "all" ? "" : value }))}>
        <SelectTrigger id="audit-class" className="w-full min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All classes</SelectItem>
          <SelectItem value="audit">Audit</SelectItem>
          {/* The evidence log holds audit-class rows only; the other two classes are deliveries to apps, not rows here. */}
          <SelectItem value="contract" disabled>Contract (not in this log)</SelectItem>
          <SelectItem value="approval" disabled>Approval (not in this log)</SelectItem>
        </SelectContent>
      </Select></Field>
      <Field><FieldLabel htmlFor="audit-subject">Subject</FieldLabel><Input id="audit-subject" maxLength={512} value={draft.subject} onChange={set("subject")} placeholder="org:… or user:…" autoComplete="off" /></Field>
    </div>}
  </form>
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" })
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" })
const exact = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "long" })
const labels: Record<string, string> = { ip: "IP address", orgId: "Organization ID", userId: "User ID", mcpClientName: "Through", mcpClient: "Agent ID", mcpTool: "Tool", previousRole: "Previous role", piiErased: "Personal data erased" }
const fieldLabel = (key: string) => Object.hasOwn(labels, key) ? labels[key]! : cap(key.replace(/_/g, " ").replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`).replace(/ id$/, " ID"))
function valueOf(value: unknown): string {
  if (value === null) return "None"
  if (typeof value === "boolean") return value ? "Yes" : "No"
  if (Array.isArray(value)) return value.map(valueOf).join(", ") || "None"
  if (typeof value === "object") return Object.entries(value).map(([key, v]) => `${key}: ${valueOf(v)}`).join("; ") || "None"
  return String(value)
}

export function Initials({ name, small }: { name: string; small?: boolean }) {
  return <Avatar aria-hidden size={small ? "sm" : "default"}><AvatarFallback>{name.split(/[\s@.:]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")}</AvatarFallback></Avatar>
}

function Actor({ row }: { row: Event }) {
  const actor = row.actorName || row.actor
  return <div className="flex items-center gap-2.5 text-sm [overflow-wrap:anywhere]">
    <Initials name={actor} />
    <div><strong className="font-semibold">{actor}</strong>
      {row.actorEmail && row.actorEmail !== actor && <p className="text-xs text-muted-foreground">{row.actorEmail}</p>}
    </div>
  </div>
}

function Identifier({ value, label }: { value: string; label: string }) {
  return <HoverCard openDelay={200}>
    <HoverCardTrigger asChild><span tabIndex={0} className="flex min-w-0 items-center gap-2 rounded-sm focus-visible:ring-2 focus-visible:ring-ring [&>code]:truncate">
      <CopyValue label={label} value={value} />
    </span></HoverCardTrigger>
    <HoverCardContent className="flex items-center gap-2"><CopyValue label={label} value={value} /></HoverCardContent>
  </HoverCard>
}

function Detail({ row, only }: { row: Event; only: (actor: string) => void }) {
  const { action, target, suffix } = describeEvent(row)
  const id = row.actorId ?? (/^(user|client|system):[\w.-]+$/.test(row.actor) ? row.actor : undefined)
  return <>
    <h2 className="text-base leading-snug font-semibold">{cap(action)} {target}{suffix}</h2>
    <div className="my-3 space-y-2 border-b pb-3">
      <Actor row={row} />
      {id && <Identifier label="actor ID" value={id} />}
      {id?.startsWith("user:") && <Button size="sm" variant="outline" onClick={() => only(id)}>Only this person</Button>}
    </div>
    <dl className="my-3 grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-[13.5px] [&>dt]:text-muted-foreground">
      <dt>When</dt><dd><time dateTime={row.at}>{exact.format(new Date(row.at))}</time></dd>
      {row.type && <><dt>Type</dt><dd>{row.type}</dd></>}
      {row.subject && <><dt>Subject</dt><dd>{row.subject}</dd></>}
      {(row.personName || row.personEmail) && <><dt>Person</dt><dd>{row.personName}{row.personEmail !== row.personName && <div>{row.personEmail}</div>}</dd></>}
      {Object.entries(fieldsOf(row)).map(([key, value]) => <Fragment key={key}>
        <dt>{fieldLabel(key)}</dt><dd>{key.endsWith("Id") && typeof value === "string" ? <Identifier label={fieldLabel(key)} value={value} /> : valueOf(value)}</dd>
      </Fragment>)}
    </dl>
    <details className="border-t pt-2 text-sm text-muted-foreground">
      <summary className="cursor-pointer touch:min-h-11">Raw record</summary>
      <pre className="mt-2 text-xs whitespace-pre-wrap">{JSON.stringify(row, null, 2)}</pre>
    </details>
  </>
}

function EventRow({ row, current, choose }: { row: Event; current: boolean; choose: (button: HTMLButtonElement) => void }) {
  const { actor, action, target, suffix } = describeEvent(row), tag = tagFor(row)
  return <HoverCard openDelay={250}>
    <HoverCardTrigger asChild>
      <button type="button" data-audit-row={row.what} aria-current={current} onClick={(e) => choose(e.currentTarget)}
        className="grid min-h-11 w-full grid-cols-[46px_24px_minmax(0,1fr)_auto] items-center gap-2.5 border-t px-2.5 py-1.5 text-left text-[13.5px] outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-current:bg-accent max-sm:min-h-14 max-sm:grid-cols-[42px_24px_minmax(0,1fr)]">
        <time dateTime={row.at} className="text-xs text-muted-foreground tabular-nums">{clock.format(new Date(row.at))}</time>
        <Initials name={actor} small />
        <span className="[overflow-wrap:anywhere] sm:truncate"><strong className="font-semibold">{actor}</strong> {action} <strong className="font-semibold">{target}</strong>{suffix}</span>
        {tag === "Blocked" ? <Badge variant="destructive" className="max-sm:col-start-3">Blocked</Badge> : tag && <Badge tone={tag === "Agent" ? "info" : "warning"} className="max-sm:col-start-3">{tag}</Badge>}
      </button>
    </HoverCardTrigger>
    <HoverCardContent align="start" className="space-y-2 text-xs">
      <Actor row={row} /><time dateTime={row.at} className="block text-muted-foreground">{exact.format(new Date(row.at))}</time>
    </HoverCardContent>
  </HoverCard>
}

function AuditLog({ orgId }: { orgId?: string }) {
  const me = useMe(), navigate = useNavigate(), location = useLocation()
  const org = me.orgs.find((o) => o.id === orgId)
  // What may be a name or an address stays in this tab: the page address ends up in history and in copied links.
  const [unlisted, setUnlisted] = useState<Partial<Filters>>({})
  const filters = { ...readFilters(location.search, !!orgId), ...unlisted }
  const [selection, setSelection] = useState<Event>()
  const [exportPath, setExportPath] = useState("")
  const previous = useRef<HTMLButtonElement>(null), back = useRef<HTMLButtonElement>(null)
  const base = orgId ? `/v1/orgs/${encodeURIComponent(orgId)}/audit` : "/v1/audit"
  const params = queryFor(filters)
  const query = useInfiniteQuery({
    queryKey: ["audit", base, me.user.id, !!me.auditRead, !!me.auditPiiRead, org?.role, params],
    initialPageParam: "", retry: false, gcTime: 0,
    queryFn: ({ pageParam, signal }) => json<{ items: Event[]; next: string | null }>(`${base}${params}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""}`, { signal }),
    getNextPageParam: (last) => last.next ?? undefined,
  })
  const rows = query.data?.pages.flatMap((p) => p.items) ?? []
  const selected = selection && rows.includes(selection) ? selection : undefined, shown = selected ?? rows[0]
  // Nothing is marked chosen until a row is: the first row only fills the detail beside the list.
  const list = useRef<HTMLElement>(null), retryMore = useRef<HTMLButtonElement>(null)
  // Only a pressed Load more (or its Retry) moves the focus, and only if the button took the focus with it: never the first
  // load, never Apply, never someone who has moved on.
  const asked = useRef<number | null>(null)
  const askMore = () => { asked.current = rows.length; void query.fetchNextPage() }
  useEffect(() => {
    const from = asked.current
    if (from === null || query.isFetchingNextPage) return
    asked.current = null
    if (document.activeElement && document.activeElement !== document.body) return
    const buttons = list.current?.querySelectorAll<HTMLElement>("button[data-audit-row]")
    if (query.isFetchNextPageError) retryMore.current?.focus()
    else if (rows.length > from) buttons?.[from]?.focus()
    else buttons?.[rows.length - 1]?.focus()
  }, [rows.length, query.isFetchingNextPage, query.isFetchNextPageError])
  const denied = query.error instanceof ApiError && query.error.status === 403
  const apply = (f: Filters) => {
    // A pending Load more belongs to the list that is being replaced.
    asked.current = null
    setSelection(undefined)
    const actor = !orgId && /^[\w.-]+$/.test(f.actor.trim()) && !["user", "client", "system"].includes(f.actor.trim()) ? `user:${f.actor.trim()}` : f.actor.trim()
    const kept: Partial<Filters> = {}
    if (!orgId && actor && !/^(user|client|system)(:[\w.-]+)?$/.test(actor)) kept.actor = actor
    if (!orgId && me.auditPiiRead && f.q) kept.q = f.q
    setUnlisted(kept)
    const search = Object.fromEntries(Object.entries({ ...f, actor }).filter(([k, v]) => v && !Object.hasOwn(kept, k)))
    void navigate({ from: orgId ? "/orgs/$orgId/audit" : "/audit", search, replace: true, resetScroll: false })
  }
  const filtered = filters.period !== "all" || !!(filters.actor || filters.q || filters.action || filters.type || filters.class || filters.subject || filters.group)
  return <>
    <PageHeader title="Audit log" description={orgId ? `Activity in ${org?.name ?? "this organization"} and its suborganizations.` : "Activity across the instance."}
      actions={!denied && <div className="flex flex-wrap gap-2">
        {orgId && me.auditRead && <Button variant="outline" asChild><Link to="/audit">All organizations <ArrowRight /></Link></Button>}
        {me.auditExport && <Button variant="secondary" onClick={() => setExportPath(`${base}/export${params}`)}><Download />Export CSV</Button>}
      </div>} />
    {denied ? <EmptyState icon={Lock} title="No permission" description="You don’t have permission to view this audit log." /> : <>
      <Toolbar key={location.searchStr + JSON.stringify(unlisted)} orgId={orgId} filters={filters} rows={rows} apply={apply} />
      <QueryState pending={query.isPending} pendingLabel="Loading audit activity" rows={8}
        error={query.isFetchNextPageError ? null : query.error} errorTitle="Couldn’t load audit activity" onRetry={() => void query.refetch()}
        isEmpty={query.isSuccess && !rows.length}
        empty={filtered ? <EmptyState tone="no-results" icon={SearchX} title="No matching audit events" description="Try a different time period or clear the filters."
          action={<Button variant="outline" onClick={() => apply({ ...defaults, period: "all" })}>Clear filters</Button>} />
          : <EmptyState icon={FileClock} title="No audit events yet" description="Events will appear here as changes are made."
            action={<Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Refresh</Button>} />}>
        {shown && <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(300px,1fr)]">
          <section ref={list} aria-label="Audit events" className={cn("min-w-0", selected && "max-lg:hidden")}>
            {rows.map((row, index) => {
              const date = day.format(new Date(row.at))
              return <Fragment key={`${row.at}:${index}`}>
                {(!index || date !== day.format(new Date(rows[index - 1]!.at))) && <h2 className="px-2.5 pt-3 pb-1.5 text-xs font-semibold text-muted-foreground">{date}</h2>}
                <EventRow row={row} current={selected === row} choose={(button) => {
                  previous.current = button
                  setSelection(row)
                  requestAnimationFrame(() => back.current?.focus())
                }} />
              </Fragment>
            })}
            {query.isFetchNextPageError ? <div role="alert" className="flex items-center gap-3 py-3 text-sm">Couldn’t load more audit activity.<Button ref={retryMore} variant="outline" onClick={askMore}>Retry</Button></div>
              : query.hasNextPage && <Button className="m-2.5" variant="outline" disabled={query.isFetchingNextPage} onClick={askMore}>{query.isFetchingNextPage ? "Loading…" : "Load more"}</Button>}
          </section>
          <aside aria-label="Event" className={cn("min-w-0 rounded-lg border bg-card p-4 [overflow-wrap:anywhere] lg:sticky lg:top-16 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto", !selected && "max-lg:hidden")}>
            <Button ref={back} className="mb-3 lg:hidden" variant="outline" onClick={() => {
              setSelection(undefined)
              requestAnimationFrame(() => previous.current?.focus())
            }}><ArrowLeft />Back to list</Button>
            <Detail key={`${shown.at}:${rows.indexOf(shown)}`} row={shown} only={(actor) => apply({ ...filters, actor })} />
          </aside>
        </div>}
      </QueryState>
      {exportPath && me.auditExport && <ExportDialog path={exportPath} close={() => setExportPath("")} />}
    </>}
  </>
}

export function AuditPage() {
  return <AuditLog />
}

export function OrgAuditPage({ orgId }: { orgId: string }) {
  const me = useMe(), org = me.orgs.find((o) => o.id === orgId)
  if (!(org ? canReadOrgAudit(me, org) : me.auditRead)) {
    return <EmptyState icon={Lock} title="No permission" description="You don’t have permission to view this audit log." />
  }
  return <AuditLog orgId={orgId} />
}
