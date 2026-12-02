import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useIsMobile } from "@/hooks/use-mobile"
import { PageHeader, useMe } from "../shell"
import { ConfirmUserAction } from "./access"
import { json } from "../directory-data"

type SessionApp = { id: string; title: string; client_id: string; expires_at: string | null }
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
type Page = { items: SessionRow[]; next: string | null }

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
    {link ? <Link to="/system/users/$id" params={{ id: row.user.id }} className="font-medium underline-offset-4 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">{row.user.name}</Link>
      : <span className="font-medium">{row.user.name}</span>}
    {row.current && <Badge variant="secondary" className="ml-2">This session</Badge>}
  </>
}

function EndControl({ row, canRevoke, onEnd }: { row: SessionRow; canRevoke: boolean; onEnd: () => void }) {
  if (!canRevoke) return null
  if (row.current) return <span className="text-xs text-muted-foreground">Current session</span>
  if (row.protected_user) return <span className="text-xs text-muted-foreground">Protected user</span>
  return <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={onEnd}>End session</Button>
}

function SessionCard({ row, pii, canRevoke, userLink, onEnd }: { row: SessionRow; pii: boolean; canRevoke: boolean; userLink: boolean; onEnd: () => void }) {
  return <section aria-label={`Session for ${row.user.name}`} className="space-y-3 rounded-lg border bg-card p-4 text-card-foreground shadow-xs">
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

export function SessionsPage() {
  const me = useMe()
  const cache = useQueryClient()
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
  const pii = rows.some((row) => "ip_address" in row || "user_agent" in row)
  const columns = 4 + (pii ? 2 : 0) + (me.sessionRevoke ? 1 : 0)
  return <>
    <PageHeader title="Sessions" description={pii
      ? "Every live browser session and the OAuth app grants hanging off it, newest first. IP address and user agent are visible because your platform role includes audit PII access."
      : "Every live browser session and the OAuth app grants hanging off it, newest first. IP address and user agent are withheld unless your platform role includes audit PII access."} />
    {ending && <ConfirmUserAction
      action={{
        title: `End session for ${ending.user.name}`,
        url: `/v1/engine/sessions/${encodeURIComponent(ending.id)}/end`,
        method: "POST",
        description: <AffectedApps row={ending} />,
      }}
      close={() => setEnding(undefined)}
      refresh={() => cache.invalidateQueries({ queryKey: ["system-sessions"] })} />}
    {query.isPending ? <Card className="p-4 text-sm text-muted-foreground">Loading sessions…</Card>
      : query.isError ? <Card className="p-4 text-sm text-destructive">{query.error.message}</Card>
      : !rows.length ? <Card className="p-4 text-sm text-muted-foreground">No live sessions.</Card>
      : mobile ? <div className="space-y-3">
        {rows.map((row) => <SessionCard key={row.id} row={row} pii={pii} canRevoke={!!me.sessionRevoke} userLink={!!me.userRead} onEnd={() => setEnding(row)} />)}
      </div> : <Card className="py-0">
        <Table className="table-fixed">
          <TableHeader><TableRow>
            <TableHead className="w-[14%] pl-4">User</TableHead>
            <TableHead className="w-[13%]">Started</TableHead>
            <TableHead className="w-[14%]">Expires</TableHead>
            <TableHead className="w-[22%]">Apps</TableHead>
            {pii && <TableHead className="w-[10%]">IP address</TableHead>}
            {pii && <TableHead className="w-[15%]">User agent</TableHead>}
            {me.sessionRevoke && <TableHead className="w-[12%] pr-4 text-right">Action</TableHead>}
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((row) => <TableRow key={row.id}>
              <TableCell className="pl-4 whitespace-normal [overflow-wrap:anywhere]"><UserName row={row} link={!!me.userRead} /></TableCell>
              <TableCell className="whitespace-normal text-xs text-muted-foreground tabular-nums">{date(row.created_at)}</TableCell>
              <TableCell className="whitespace-normal text-xs tabular-nums"><span className="block">{date(row.expires_at)}</span><span className="text-muted-foreground">{left(row.expires_at)}</span></TableCell>
              <TableCell className="whitespace-normal"><Apps apps={row.apps} /></TableCell>
              {pii && <TableCell className="whitespace-normal font-mono text-xs [overflow-wrap:anywhere]">{row.ip_address ?? <span className="text-muted-foreground">not recorded</span>}</TableCell>}
              {pii && <TableCell className="whitespace-normal font-mono text-xs [overflow-wrap:anywhere]">{row.user_agent ?? <span className="text-muted-foreground">not recorded</span>}</TableCell>}
              {me.sessionRevoke && <TableCell className="pr-4 text-right"><EndControl row={row} canRevoke onEnd={() => setEnding(row)} /></TableCell>}
            </TableRow>)}
            {!rows.length && <TableRow><TableCell colSpan={columns} className="px-4 text-muted-foreground">No live sessions.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </Card>}
    <div className="flex gap-2">
      {after && <Button variant="outline" className="pointer-coarse:h-11" onClick={() => setAfter("")}>First page</Button>}
      {query.data?.next && <Button variant="outline" className="pointer-coarse:h-11" onClick={() => setAfter(query.data!.next!)}>Next page</Button>}
    </div>
  </>
}
