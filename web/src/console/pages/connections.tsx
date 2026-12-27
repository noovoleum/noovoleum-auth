// Connections (Account settings): what acts as the person — apps, agents and automations approved in any of their
// sign-ins — with what each was given and the way to end one. One list over the whole answer: 25 show, then "Load more".
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  createColumnHelper, createSortedRowModel, rowSortingFeature, sortFn_basic, sortFn_text, tableFeatures, useTable,
} from "@tanstack/react-table"
import { Copy, Plug, SearchX } from "lucide-react"
import {
  AppIcon, Badge, Button, DropdownMenuItem, EmptyState, HoverCard, HoverCardContent, HoverCardTrigger, ListToolbar,
  QueryState, ToggleGroup, ToggleGroupItem, toast, type Tone,
} from "@noovoleum/ui"
import { DataTable, RowMenu, type ColumnMeta } from "@noovoleum/ui/table"
import { json } from "../directory-data"
import { PageHeader } from "../shell"
import type { Grant } from "../components/grant-picker"
import { connectionsQuery, device, type Connection } from "./account-security"

const PAGE = 25
const when = (iso: string, options: Intl.DateTimeFormatOptions) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-GB", options) }
const day = (iso: string) => when(iso, { day: "numeric", month: "short", year: "numeric" })
const clock = (iso: string) => when(iso, { hour: "2-digit", minute: "2-digit" })
/** The hover card's answer to "when exactly?": the date, the time to the second, and the zone it is in. */
const exact = (iso: string) => when(iso, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" })
const nameOf = (c: Connection) => c.name || "Unnamed"
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** "Create & assign": the first label leads, the rest follow in lower case. */
const amp = (labels: string[]) => cap(labels[0]!) + labels.slice(1).map((l) => ` & ${l.charAt(0).toLowerCase()}${l.slice(1)}`).join("")

/** What was given beyond looking: the labels of the actions that are not views. */
const writes = (grants: Grant[]) => [...new Set(grants.flatMap((g) => g.resources.flatMap((r) => r.actions.filter((a) => !a.view).map((a) => a.label))))]
/** The permissions column in words: "See only", or the strongest thing it can do. */
const permission = (c: Connection) => { const w = writes(c.grants); return w.length === 0 ? "See only" : w.length === 1 ? `Can ${w[0]!.toLowerCase()}` : amp(w) }
/** See-only is neutral; exporting alone is information (nothing changes, data leaves); anything else is a warning. */
const toneOf = (c: Connection): Tone => { const w = writes(c.grants); return w.length === 0 ? "neutral" : w.every((l) => /export/i.test(l)) ? "info" : "warning" }
/** One app's grant in a line, each thing with only what is allowed there: "See tickets and boxes", "Register apps · See members". */
const summary = (g: Grant) => {
  const does = new Map<string, string[]>()
  for (const r of g.resources) {
    const w = r.actions.filter((a) => !a.view).map((a) => a.label), what = w.length ? amp(w) : "See"
    does.set(what, [...does.get(what) ?? [], r.name.toLowerCase()])
  }
  return [...does].map(([what, things]) => `${what} ${things.join(" and ")}`).join(" · ")
}
const short = (id: string) => id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id
const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Could not copy. Select the value and copy it manually."))

// Features live at module scope: TanStack Table v9 needs stable inputs.
const features = tableFeatures({
  rowSortingFeature, sortedRowModel: createSortedRowModel(), sortFns: { text: sortFn_text, number: sortFn_basic },
  columnMeta: {} as ColumnMeta,
})
const col = createColumnHelper<typeof features, Connection>()
const trigger = "rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring"

function Tally({ n }: { n: number }) {
  return <span className="rounded bg-muted px-1.5 text-xs leading-5 text-muted-foreground tabular-nums">{n}</span>
}

function AppLine({ g }: { g: Grant }) {
  return (
    <div className="flex items-start gap-3 p-3">
      <AppIcon appId={g.app} className="mt-0.5 size-5" />
      <div className="min-w-0">
        <p className="font-medium">{g.name}</p>
        <p className="text-muted-foreground">{summary(g)}</p>
      </div>
    </div>
  )
}

/** An app's name; hover or focus shows what the connection has there. The same is in the opened row, for phones. */
function AppChip({ g }: { g: Grant }) {
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild><button type="button" className={trigger}>{g.name}</button></HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 p-0"><AppLine g={g} /></HoverCardContent>
    </HoverCard>
  )
}

/** "3 apps": which ones, and what. */
function Apps({ c }: { c: Connection }) {
  if (c.grants.length < 3) return <>{c.grants.map((g, i) => <Fragment key={g.app}>{i > 0 && ", "}<AppChip g={g} /></Fragment>)}</>
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild><button type="button" className={trigger}>{c.grants.length} apps</button></HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 divide-y p-0">{c.grants.map((g) => <AppLine key={g.app} g={g} />)}</HoverCardContent>
    </HoverCard>
  )
}

/** A date; hover or focus gives the exact time. */
function When({ iso, children }: { iso: string; children: ReactNode }) {
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild><button type="button" className={trigger}>{children}</button></HoverCardTrigger>
      <HoverCardContent align="start"><time dateTime={iso} className="text-sm">{exact(iso)}</time></HoverCardContent>
    </HoverCard>
  )
}

/** The connection's ID, cut: pressing it copies the whole ID; hover shows it in full. */
function IdChip({ id }: { id: string }) {
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild>
        <button type="button" aria-label={`Copy connection ID ${id}`} onClick={() => copy(id)}
          className={`${trigger} inline-flex max-w-full items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground`}>
          <span className="truncate">{short(id)}</span><Copy className="size-3 shrink-0" aria-hidden />
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-80"><code className="block text-xs break-all">{id}</code></HoverCardContent>
    </HoverCard>
  )
}

/** The row's content under an open row: everything the row says, in full, every grant, and the way to end it. */
function Detail({ c, others, asking, busy, onAsk, onCancel, onDisconnect }: {
  c: Connection; others: string[]; asking: boolean; busy: boolean
  onAsk: () => void; onCancel: () => void; onDisconnect: () => void
}) {
  const tools = useRef<HTMLDivElement>(null)
  const name = nameOf(c), browser = c.browser ? device(c.browser).browser : "this browser"
  // The question takes the focus, on Cancel; a refusal leaves it there. Cancel or Escape hands it back to Disconnect.
  const wasAsking = useRef(false)
  useEffect(() => {
    if (asking) { wasAsking.current = true; tools.current?.querySelector<HTMLElement>('[data-act="cancel"]')?.focus(); return }
    if (!wasAsking.current) return
    wasAsking.current = false
    tools.current?.querySelector<HTMLElement>('[data-act="disconnect"]')?.focus()
  }, [asking])
  // Escape ends the question first; the row itself closes on the next one (the table listens for it).
  const escape = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!asking || e.key !== "Escape") return
    e.stopPropagation()
    onCancel()
  }
  return (
    <div className="space-y-3 py-1 text-sm" onKeyDown={escape}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{name}</span>
        {/* Below xl the Approved column is not drawn; its two facts stand here. */}
        <span className="text-muted-foreground xl:hidden">{c.browser && <>{device(c.browser).label} · </>}Approved {day(c.created_at)}</span>
        <span className="ml-auto"><IdChip id={c.id} /></span>
      </div>
      {asking ? (
        <div role="group" aria-labelledby={`${c.id}-ask`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div>
            <p id={`${c.id}-ask`} className="font-medium">Disconnect {name} in {browser}?</p>
            <p className="text-muted-foreground">Access to {c.grants.map((g) => g.name).join(", ")} stops immediately.{others.length > 0 && ` ${name} in ${others.join(" and ")} keeps its access.`}</p>
          </div>
          <div ref={tools} className="flex gap-2">
            <Button type="button" data-act="cancel" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
            <Button type="button" data-act="disconnect" variant="destructive" disabled={busy} onClick={onDisconnect}>{busy ? "Disconnecting…" : "Disconnect"}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="grid gap-x-4 gap-y-3 max-lg:w-full max-lg:grid-cols-2 lg:flex lg:gap-x-11">
            {c.grants.map((g) => <div key={g.app} className="min-w-0"><p className="font-semibold">{g.name}</p><p className="mt-0.5 text-muted-foreground">{summary(g)}</p></div>)}
          </div>
          <div ref={tools}><Button type="button" data-act="disconnect" variant="outline" className="ml-auto text-tone-error hover:text-tone-error" onClick={onAsk}>Disconnect</Button></div>
        </div>
      )}
    </div>
  )
}

export function AccountConnections() {
  const connections = useQuery(connectionsQuery)
  const [q, setQ] = useState("")
  const [view, setView] = useState<"all" | "write" | "see">("all")
  const [shown, setShown] = useState(PAGE)
  const [openId, setOpenId] = useState<string | null>(null)
  const [askingId, setAskingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const went = useRef(0) // where in the list the ended connection was, for the focus that follows it
  // Read once, and only when there is an answer: on the first render, before any, `data` is undefined.
  const list = connections.data ?? []
  const needle = q.trim().toLowerCase()
  const matches = (c: Connection) => !needle || [nameOf(c), ...c.grants.map((g) => g.name), c.browser ? device(c.browser).label : ""].some((s) => s.toLowerCase().includes(needle))
  const found = list.filter(matches)
  const write = (c: Connection) => writes(c.grants).length > 0
  const inView = found.filter((c) => view === "all" || (view === "see") !== write(c))
  const count = { all: found.length, write: found.filter(write).length, see: found.filter((c) => !write(c)).length }
  const ask = (c: Connection) => { setOpenId(c.id); setAskingId(c.id) }
  // The columns close over the page's actions, so they are made once per page.
  const columns = useMemo(() => col.columns([
    col.accessor((c) => c.name || "Unnamed", {
      id: "name", header: "Connection", sortFn: "text",
      meta: { phone: "primary" },
      cell: ({ row }) => <>{nameOf(row.original)}</>,
    }),
    col.accessor((c) => c.grants.map((g) => g.name).join(", "), {
      id: "access", header: "Access to", sortFn: "text",
      meta: { className: "w-[16%]", phone: "secondary" },
      cell: ({ row }) => <span className="block max-w-full truncate"><Apps c={row.original} /></span>,
    }),
    col.display({
      id: "permissions", header: "Permissions",
      meta: { className: "w-[15%]", phone: "status" },
      cell: ({ row }) => <Badge tone={toneOf(row.original)}>{permission(row.original)}</Badge>,
    }),
    col.display({
      id: "approved", header: "Approved",
      meta: { className: "hidden w-[25%] xl:table-cell" },
      cell: ({ row }) => <span className="text-muted-foreground">{day(row.original.created_at)}{row.original.browser && ` · ${device(row.original.browser).label}`}</span>,
    }),
    col.accessor((c) => c.used ? Date.parse(c.used) : Number.NEGATIVE_INFINITY, {
      id: "lastUsed", header: "Last used", sortFn: "number", sortDescFirst: true,
      meta: { className: "w-[16%]", phone: "time" },
      cell: ({ row }) => row.original.used
        ? <><When iso={row.original.used}>{day(row.original.used)}</When> <span className="hidden text-muted-foreground lg:inline">{clock(row.original.used)}</span></>
        : <span className="text-tone-warning">Never used</span>,
    }),
    col.display({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { className: "w-12 text-right", phone: "menu" },
      cell: ({ row }) => {
        const c = row.original
        return (
          <RowMenu label={`Actions for ${nameOf(c)}${c.browser ? ` on ${device(c.browser).label}` : ""}`}>
            <DropdownMenuItem onClick={() => copy(c.id)}>Copy connection ID</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => ask(c)}>Disconnect</DropdownMenuItem>
          </RowMenu>
        )
      },
    }),
  ]), [])
  const table = useTable({
    features, columns, data: inView, getRowId: (c) => c.id,
    initialState: { sorting: [{ id: "lastUsed", desc: true }] }, enableSortingRemoval: false,
  })

  // A connection that is gone (ended, or filtered out) takes its open row with it. After an ending, the focus goes to
  // the row that took its place, else to the search, else to the page itself; a filter typed into the search keeps the focus there.
  useEffect(() => {
    if (openId == null || inView.some((c) => c.id === openId)) return
    setOpenId(null); setAskingId(null)
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return
      const toggles = root.current?.querySelectorAll<HTMLElement>("[data-slot=row-toggle]")
      ;(toggles?.[Math.min(went.current, toggles.length - 1)] ?? root.current?.querySelector<HTMLElement>('input[type="search"]') ?? root.current)?.focus()
    })
  }, [openId, inView])

  const disconnect = async (c: Connection) => {
    if (busy) return
    went.current = Math.max(0, table.getRowModel().rows.findIndex((row) => row.id === c.id)) // as drawn, in the sorted order
    setBusy(true)
    try {
      await json(`/v1/mcp/connections/${encodeURIComponent(c.id)}`, { method: "DELETE" })
      await connections.refetch()
      toast.success(`${nameOf(c)} disconnected.`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not disconnect it.")
    } finally { setBusy(false) }
  }
  const filtered = needle !== "" || view !== "all"

  return (
    <div ref={root} tabIndex={-1} className="space-y-4 outline-none">
      <PageHeader title="Connections" description="Connections end after 30 days without use." count={connections.isSuccess ? list.length : undefined} />
      <QueryState pending={connections.isPending} pendingLabel="Loading connections" error={connections.error} errorTitle="Could not load your connections"
        onRetry={() => void connections.refetch()} retrying={connections.isFetching}
        isEmpty={connections.isSuccess && list.length === 0}
        empty={<EmptyState icon={Plug} title="Nothing is connected." description="When you approve an app, agent or automation, it shows here with what it may do." />}>
        {/* The toolbar stays as long as there are connections: a search or a view with nothing to show can be left. */}
        <ListToolbar search={{ value: q, onChange: setQ, label: "Search connections", placeholder: "Search connections" }}>
          <ToggleGroup type="single" variant="underline" value={view} onValueChange={(v) => setView(v === "write" || v === "see" ? v : "all")} aria-label="Show">
            <ToggleGroupItem value="all">All <Tally n={count.all} /></ToggleGroupItem>
            <ToggleGroupItem value="write">Write or export <Tally n={count.write} /></ToggleGroupItem>
            <ToggleGroupItem value="see">See only <Tally n={count.see} /></ToggleGroupItem>
          </ToggleGroup>
        </ListToolbar>
        <DataTable
          table={table}
          label="Connections"
          tableClassName="table-fixed"
          limit={shown}
          empty={<EmptyState tone="no-results" icon={SearchX} title="No connection matches" description={needle ? `Nothing matches “${q.trim()}”.` : "Nothing has that permission."}
            action={<Button type="button" variant="outline" onClick={() => { setQ(""); setView("all") }}>Clear search</Button>} />}
          footer={inView.length > shown ? { shown, total: inView.length, filtered, onLoadMore: () => setShown(inView.length) } : undefined}
          // An open question stays until Cancel, Escape or Disconnect: the names open and close nothing meanwhile.
          detail={{ openId, onOpenChange: (id) => { if (!askingId) setOpenId(id) }, content: (c) => (
            <Detail c={c} asking={askingId === c.id} busy={busy}
              others={[...new Set(list.filter((o) => o.id !== c.id && o.name === c.name && !!o.browser && o.browser !== c.browser).map((o) => device(o.browser).browser))]}
              onAsk={() => setAskingId(c.id)} onCancel={() => setAskingId(null)} onDisconnect={() => void disconnect(c)} />
          ) }}
        />
      </QueryState>
    </div>
  )
}
