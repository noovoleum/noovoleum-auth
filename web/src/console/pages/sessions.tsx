import { useEffect, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { MonitorSmartphone } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import { useIsMobile } from "@/hooks/use-mobile"
import { QueryState } from "../components/query-state"
import { PageHeader, useMe } from "../shell"
import { ConfirmUserAction } from "./access"
import { ApiError, json } from "../directory-data"

type SessionApp = { id: string; title: string; client_id: string; expires_at: string | null; grant_ids: string[] }
type SessionRow = {
  id: string
  user: { id: string; name: string }
  created_at: string
  expires_at: string
  apps: SessionApp[]
  protected_user: boolean
  current: boolean
  ip_address?: string | null
  user_agent?: string | null
}
type Page = { items: SessionRow[]; next: string | null; pii: boolean }

const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
const left = (value: string) => {
  const ms = new Date(value).getTime() - Date.now()
  if (ms <= 0) return "expired"
  const minutes = Math.floor(ms / 60_000), days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60)
  if (days) return `in ${days}d ${hours}h`
  if (hours) return `in ${hours}h ${minutes % 60}m`
  return `in ${Math.max(1, minutes)}m`
}
const appLine = (app: SessionApp) => `${app.title}${app.title === app.id ? "" : ` (${app.id})`}`
const grantIds = (row: SessionRow) => row.apps.flatMap((app) => app.grant_ids).sort()

function Apps({ apps }: { apps: SessionApp[] }) {
  if (!apps.length) return <span className="text-muted-foreground">No app grants</span>
  return <ul className="space-y-2">
    {apps.map((app) => <li key={app.client_id}>
      <span className="font-medium [overflow-wrap:anywhere]">{app.title}</span>
      {app.title !== app.id && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{app.id}</span>}
      <span className="block text-xs text-muted-foreground">{app.expires_at ? `token expires ${left(app.expires_at)}` : "token has no expiry"}</span>
    </li>)}
  </ul>
}

function AffectedApps({ row }: { row: SessionRow }) {
  return <>
    <span className="block">Ends this Auth session and every app grant hanging off it. Back-channel logout delivery is best-effort; offline-verified tokens may work until they expire.</span>
    <span className="block pt-2 font-medium text-foreground">Affected apps</span>
    {row.apps.length ? row.apps.map((app) => <span key={app.client_id} className="block">{appLine(app)}{app.expires_at ? ` — token until ${date(app.expires_at)}` : " — token has no expiry"}</span>)
      : <span className="block">No app grants are hanging off this session.</span>}
  </>
}

function UserName({ row, link }: { row: SessionRow; link: boolean }) {
  return <>
    {link ? <Link to="/system/users/$id" params={{ id: row.user.id }} className="font-medium underline-offset-4 hover:underline touch:inline-flex touch:min-h-11 touch:items-center">{row.user.name}</Link>
      : <span className="font-medium">{row.user.name}</span>}
    {row.current && <Badge variant="secondary" className="ml-2">This session</Badge>}
  </>
}

function EndControl({ row, canRevoke, onEnd }: { row: SessionRow; canRevoke: boolean; onEnd: () => void }) {
  if (!canRevoke) return null
  if (row.current) return <span className="text-xs text-muted-foreground">Current session</span>
  if (row.protected_user) return <span className="text-xs text-muted-foreground">Protected user</span>
  return <Button size="sm" variant="outline" onClick={onEnd}>End session</Button>
}

function SessionCard({ row, pii, canRevoke, userLink, onEnd }: { row: SessionRow; pii: boolean; canRevoke: boolean; userLink: boolean; onEnd: () => void }) {
  return <section aria-label={`Session for ${row.user.name}`} className="space-y-3 rounded-lg border bg-card p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><UserName row={row} link={userLink} /></div>
      <EndControl row={row} canRevoke={canRevoke} onEnd={onEnd} />
    </div>
    <dl className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      <dt className="text-muted-foreground">Started</dt><dd className="tabular-nums">{date(row.created_at)}</dd>
      <dt className="text-muted-foreground">Expires</dt><dd className="tabular-nums">{date(row.expires_at)} <span className="text-muted-foreground">{left(row.expires_at)}</span></dd>
      <dt className="text-muted-foreground">Apps</dt><dd><Apps apps={row.apps} /></dd>
      {pii && <>
        <dt className="text-muted-foreground">IP address</dt><dd className="font-mono text-xs">{row.ip_address ?? "not recorded"}</dd>
        <dt className="text-muted-foreground">User agent</dt><dd className="font-mono text-xs [overflow-wrap:anywhere]">{row.user_agent ?? "not recorded"}</dd>
      </>}
    </dl>
  </section>
}

function EndSessionDialog({ initial, close }: { initial: SessionRow; close: () => void }) {
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ["system-session", initial.id],
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => json<SessionRow>(`/v1/engine/sessions/${encodeURIComponent(initial.id)}`, { signal }),
  })
  const row = query.data
  const terminal = query.error instanceof ApiError && query.error.status === 404 ? "This session already ended"
    : row?.current ? "You can’t end the session you’re using here."
    : row?.protected_user ? "This session belongs to a protected user."
    : ""
  const told = useRef(false)
  useEffect(() => {
    if (!terminal || told.current) return
    told.current = true
    toast.info(terminal)
    close()
    void cache.invalidateQueries({ queryKey: ["system-sessions"] })
  }, [terminal, close, cache])
  if (terminal) return null
  if (query.isPending) return <Dialog open onOpenChange={(open) => { if (!open) close() }}><DialogContent>
    <DialogHeader><DialogTitle>End session for {initial.user.name}</DialogTitle><DialogDescription>Refreshing affected apps…</DialogDescription></DialogHeader>
  </DialogContent></Dialog>
  if (query.isError || !row) return <Dialog open onOpenChange={(open) => { if (!open) close() }}><DialogContent>
    <DialogHeader><DialogTitle>End session for {initial.user.name}</DialogTitle><DialogDescription>Could not refresh the affected apps.</DialogDescription></DialogHeader>
    <p role="alert" className="text-sm text-destructive">{query.error instanceof Error ? query.error.message : "Could not refresh the affected apps."}</p>
    <DialogFooter><Button variant="outline" onClick={close}>Close</Button></DialogFooter>
  </DialogContent></Dialog>
  return <ConfirmUserAction
    action={{
      title: `End session for ${row.user.name}`,
      url: `/v1/engine/sessions/${encodeURIComponent(row.id)}/end`,
      method: "POST",
      fields: { expected: grantIds(row) },
      description: <AffectedApps row={row} />,
      session: true,
    }}
    close={close}
    refresh={() => cache.invalidateQueries({ queryKey: ["system-sessions"] })}
    refreshConflict={async () => { await query.refetch() }} />
}

export function SessionsPage() {
  const me = useMe()
  const mobile = useIsMobile()
  const [after, setAfter] = useState("")
  const [ending, setEnding] = useState<SessionRow>()
  const query = useQuery({
    queryKey: ["system-sessions", me.user.id, after],
    enabled: !!me.sessionRead,
    retry: false,
    queryFn: ({ signal }) => json<Page>(`/v1/engine/sessions${after ? `?after=${encodeURIComponent(after)}` : ""}`, { signal }),
  })
  if (!me.sessionRead) return <p role="alert">You don’t have permission to view sessions.</p>
  const rows = query.data?.items ?? []
  const pii = query.data?.pii === true
  return <>
    <PageHeader title="Sessions" description={pii
      ? "Every live browser session and the OAuth app grants hanging off it, newest first. IP address and user agent are visible because your platform role includes audit PII access."
      : "Every live browser session and the OAuth app grants hanging off it, newest first. IP address and user agent are withheld unless your platform role includes audit PII access."} />
    {ending && <EndSessionDialog initial={ending} close={() => setEnding(undefined)} />}
    <QueryState pending={query.isPending} pendingLabel="Loading sessions" error={query.error} errorTitle="Could not load sessions" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {!rows.length ? <EmptyState
        tone={after ? "no-results" : "empty"}
        icon={MonitorSmartphone}
        title={after ? "No more live sessions" : "No live sessions"}
        description={after
          ? "No active sessions remain on this page — return to the first page to review live sign-ins."
          : "Active browser sessions and their OAuth app grants will appear here once people sign in."}
        action={after
          ? <Button variant="outline" onClick={() => setAfter("")}>First page</Button>
          : <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
      />
      : mobile ? <div className="space-y-3">
        {rows.map((row) => <SessionCard key={row.id} row={row} pii={pii} canRevoke={!!me.sessionRevoke} userLink={!!me.userRead} onEnd={() => setEnding(row)} />)}
      </div> : <Card className="overflow-hidden py-0">
        <Table className="table-fixed">
          <TableHeader><TableRow>
            <TableHead className="w-[14%]">User</TableHead>
            <TableHead className="w-[13%]">Started</TableHead>
            <TableHead className="w-[14%]">Expires</TableHead>
            <TableHead className="w-[20%]">Apps</TableHead>
            {pii && <TableHead className="w-[10%]">IP address</TableHead>}
            {pii && <TableHead className="w-[14%]">User agent</TableHead>}
            {me.sessionRevoke && <TableHead className="w-[15%] text-right">Action</TableHead>}
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((row) => <TableRow key={row.id}>
              <TableCell className="whitespace-normal [overflow-wrap:anywhere]"><UserName row={row} link={!!me.userRead} /></TableCell>
              <TableCell className="whitespace-normal text-xs text-muted-foreground tabular-nums">{date(row.created_at)}</TableCell>
              <TableCell className="whitespace-normal text-xs tabular-nums"><span className="block">{date(row.expires_at)}</span><span className="text-muted-foreground">{left(row.expires_at)}</span></TableCell>
              <TableCell className="whitespace-normal"><Apps apps={row.apps} /></TableCell>
              {pii && <TableCell className="whitespace-normal font-mono text-xs [overflow-wrap:anywhere]">{row.ip_address ?? <span className="text-muted-foreground">not recorded</span>}</TableCell>}
              {pii && <TableCell className="whitespace-normal font-mono text-xs [overflow-wrap:anywhere]">{row.user_agent ? <details className="group"><summary className="line-clamp-2 cursor-pointer group-open:line-clamp-none">{row.user_agent}</summary></details> : <span className="text-muted-foreground">not recorded</span>}</TableCell>}
              {me.sessionRevoke && <TableCell className="text-right"><EndControl row={row} canRevoke onEnd={() => setEnding(row)} /></TableCell>}
            </TableRow>)}
          </TableBody>
        </Table>
      </Card>}
    </QueryState>
    <div className="flex gap-2 empty:hidden">
      {after && !(query.isSuccess && !rows.length) && <Button variant="outline" onClick={() => setAfter("")}>First page</Button>}
      {query.data?.next && <Button variant="outline" onClick={() => setAfter(query.data!.next!)}>Next page</Button>}
    </div>
  </>
}
