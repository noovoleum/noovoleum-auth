import { useAtomValue } from "@effect/atom-react"
import { useInfiniteQuery } from "@tanstack/react-query"
import {
  createColumnHelper, rowSortingFeature, tableFeatures, useTable,
} from "@tanstack/react-table"
import { AsyncResult } from "effect/reactivity"
import { ChevronDown, Download, Eraser, FileClock, Search, SearchX, ShieldCheck } from "lucide-react"
import { useMemo, useState, type ChangeEvent } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DataTable } from "../components/data-table"
import { QueryState } from "../components/query-state"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { MailedCodePrompt, useMailedCode } from "./access"
import { Code } from "../sign-in"
import { PageHeader, useMe } from "../shell"
import { json } from "../directory-data"
import { metaAtom } from "../data"
import { cn } from "@/lib/utils"
type AuditRow = { at: string; actor: string; what: string; type?: string; class?: string; subject?: string; detail: unknown }
type AuditPageData = { items: AuditRow[]; next: string | null }
type Filters = { from: string; to: string; actor: string; action: string; type: string; class: string; subject: string; q: string }
const EMPTY: Filters = { from: "", to: "", actor: "", action: "", type: "", class: "", subject: "", q: "" }
const LABEL: Record<string, string> = {
  "org.created": "Org created", "org.status.changed": "Org status", "role.changed": "Role changed", "member.invited": "Member invited",
  "permission.updated": "Permission updated", "permission.added": "Permission added", "permission.removed": "Permission removed",
  "app.merged": "App merged", "app.registered": "App registered", "launch.updated": "Launch settings updated",
  "audit.exported": "Audit exported", "member.role": "Member role changed", "invitation.create": "Invitation sent",
  "member.add": "Member added", "role.create": "Role created", "ceiling": "Allowed permissions changed",
  "register": "App permissions registered", "organization.status": "Organization status changed", "oauth.consent.granted": "OAuth consent granted",
  "platform.elevation.requested": "Elevation requested", "platform.elevation.approved": "Elevation approved",
  "platform.elevation.self_approved": "Elevation approved (Self Approved)", "platform.elevation.denied": "Elevation denied",
  "platform.elevation.cancelled": "Elevation cancelled", "platform.elevation.expired": "Elevation expired",
}
const toWords = (what: string) => LABEL[what] ?? what.split(/[.:_-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")
const tone = (what: string): "destructive" | "secondary" | "outline" => what.includes("denied") || what.includes("failed") || what.includes("locked") || what.includes("removed") || what.includes("revoked") ? "destructive"
  : what.includes("export") ? "secondary" : "outline"

const localDateInstant = (date: string, end: boolean) => {
  const [y, m, d] = date.split("-").map(Number)
  if (!y || !m || !d) return date
  const at = new Date(y, m - 1, d + (end ? 1 : 0))
  if (end) at.setMilliseconds(at.getMilliseconds() - 1)
  const iso = at.toISOString()
  return end ? iso.replace(".999Z", ".999999Z") : iso
}
const qs = (filters: Filters, before?: string) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(filters)) {
    const value = v.trim()
    if (!value) continue
    p.set(k, (k === "from" || k === "to") ? localDateInstant(value, k === "to") : value)
  }
  p.set("limit", "50")
  if (before) p.set("before", before)
  const s = p.toString()
  return s ? `?${s}` : ""
}
const timeFormat = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
const formatTime = (at: string) => timeFormat.format(new Date(at))

// rowSortingFeature is required by DataTable's feature contract; audit columns are
// display-only so nothing is actually sortable here.
const auditFeatures = tableFeatures({ rowSortingFeature, columnMeta: {} as { className?: string } })
const auditHelper = createColumnHelper<typeof auditFeatures, AuditRow>()

function ExportDialog({ path, close }: { path: string; close: () => void }) {
  const me = useMe()
  const meta = useAtomValue(metaAtom)
  const methods = ([["totp", !!me?.mfaEnabled && !!me?.authenticator], ["email", AsyncResult.isSuccess(meta) && !!meta.value.emailCode]] as const)
    .filter(([, on]) => on).map(([m]) => m)
  const [chosen, setChosen] = useState<"totp" | "email" | undefined>(methods[0])
  const method = chosen && methods.includes(chosen) ? chosen : methods[0]
  const mail = useMailedCode("confirm")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const choose = async (m: "totp" | "email") => {
    setChosen(m); setError(""); setAttempt((n) => n + 1)
    if (m === "email") await mail.send().catch(() => setError("Could not send the confirmation email."))
  }
  const download = async (code: string) => {
    if (!method || busy) return
    setBusy(true); setError("")
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, code }) })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.code === "step_up_failed" || body.code === "step_up_invalid" ? "That confirmation code was not accepted. Try again."
          : body.code === "step_up_required" ? "Confirm this action first."
          : body.code === "forbidden" ? "You are not allowed to export this audit log."
          : body.code === "step_up_rate_limit" ? "Too many attempts. Try again in five minutes."
          : body.code === "step_up_locked" ? "Too many wrong tries. Send a new code."
          : body.code === "step_up_replayed" ? "That authenticator code was already used. Wait for the next one."
          : "The export could not be prepared.")
      }
      const blob = await res.blob()
      const href = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = href
      a.download = /filename="?([^";]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "audit.csv"
      a.click()
      URL.revokeObjectURL(href)
      close()
    } catch (e) { setError(e instanceof Error ? e.message : "The export could not be prepared.") }
    finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2"><ShieldCheck className="size-5" />Confirm export</DialogTitle>
      <DialogDescription>The CSV keeps the filters on this page. Its download is recorded in the audit log.</DialogDescription>
    </DialogHeader>
    {!method ? <p className="mt-4 text-sm">This action needs an authenticator code or an emailed code, and neither is available for your account.</p> : <>
      {methods.length > 1 && <div className="mt-4 grid grid-cols-2 gap-2">
        {methods.map((m) => <Button key={m} type="button" className="pointer-coarse:h-11" variant={method === m ? "default" : "secondary"} onClick={() => void choose(m)}>{m === "totp" ? "Authenticator" : "Email code"}</Button>)}
      </div>}
      <div className="mt-5 space-y-3">
        {method === "totp" ? <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app.</p>
          : me && <MailedCodePrompt email={me.user.email} mail={mail} onSend={() => void choose("email")} />}
        <Code key={attempt} label={method === "email" ? "Email code" : "Authenticator code"} busy={busy} onCommit={(code) => void download(code)} />
      </div>
    </>}
    {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
    <div className="mt-5 flex justify-end gap-2"><Button variant="ghost" className="pointer-coarse:h-11" onClick={close}>Cancel</Button>{busy && <span className="self-center text-sm text-muted-foreground">Preparing…</span>}</div>
  </DialogContent></Dialog>
}

function AuditLog({ orgId, title, description }: { orgId?: string; title: string; description: string }) {
  const me = useMe()
  const [draft, setDraft] = useState(EMPTY)
  const [filters, setFilters] = useState(EMPTY)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState(false)
  const base = orgId ? `/v1/orgs/${encodeURIComponent(orgId)}/audit` : "/v1/audit"
  const query = useInfiniteQuery({
    queryKey: ["audit", orgId ?? "system", filters],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => json<AuditPageData>(`${base}${qs(filters, pageParam || undefined)}`, { signal }),
    getNextPageParam: (last) => last.next ?? undefined,
  })
  const rows = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data])
  const shownFilters = Object.entries(filters).filter(([, v]) => v)
  const nextPageError = query.isError && rows.length > 0
  const canExport = !!me.auditExport
  const exportPath = `${base}/export${qs({ ...filters }, undefined)}`

  const set = (k: keyof Filters) => (e: ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }))
  const toggle = (key: string) => setExpanded((old) => { const next = new Set(old); next.has(key) ? next.delete(key) : next.add(key); return next })

  const auditColumns = useMemo(() => auditHelper.columns([
    auditHelper.display({
      id: "time",
      header: "Time",
      meta: { className: "w-48 whitespace-normal leading-tight tabular-nums" },
      cell: ({ row }) => formatTime(row.original.at),
    }),
    auditHelper.display({
      id: "actor",
      header: "Actor",
      meta: { className: "w-48" },
      cell: ({ row }) => <span className="block max-w-full truncate" title={row.original.actor}>{row.original.actor}</span>,
    }),
    auditHelper.display({
      id: "action",
      header: "Action",
      meta: { className: "w-44" },
      cell: ({ row }) => (<>
        <Badge variant={tone(row.original.what)}>{toWords(row.original.what)}</Badge>
        <div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={row.original.type ?? row.original.what}>{row.original.type ?? row.original.what}</div>
        {row.original.subject && <div className="truncate font-mono text-xs text-muted-foreground/80" title={row.original.subject}>{row.original.subject}</div>}
      </>),
    }),
    auditHelper.display({
      id: "detail",
      header: "Detail",
      meta: { className: "max-w-0 w-full" },
      cell: ({ row }) => {
        const key = `${row.original.at}:${row.original.actor}:${row.original.what}:${row.index}`
        const detail = JSON.stringify(row.original.detail ?? null, null, 2)
        const open = expanded.has(key)
        const detailId = `audit-detail-table-${row.index}`
        return (<>
          <button type="button" data-detail-toggle aria-expanded={open} aria-controls={detailId} aria-label={`Details for ${toWords(row.original.what)}`} onClick={() => toggle(key)} className="inline-flex w-full max-w-full items-center gap-1 text-sm text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:py-2">
            <ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} /><span className="min-w-0 flex-1 truncate font-mono text-xs">{detail.replace(/\s+/g, " ")}</span>
          </button>
          {open && <pre id={detailId} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs">{detail}</pre>}
        </>)
      },
    }),
  ]), [expanded])

  const table = useTable({
    features: auditFeatures,
    columns: auditColumns,
    data: rows,
  })

  return <>
    <PageHeader title={title} description={description} actions={canExport && <Button variant="secondary" className="pointer-coarse:h-11" onClick={() => setExporting(true)}><Download />Export CSV</Button>} />
    <form className="grid grid-cols-1 gap-3 rounded-xl border bg-card p-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={(e) => { e.preventDefault(); setFilters(draft) }}>
      <div className="space-y-1"><Label htmlFor="audit-from">From</Label><Input id="audit-from" className="pointer-coarse:h-11" type="date" value={draft.from} onChange={set("from")} /></div>
      <div className="space-y-1"><Label htmlFor="audit-to">To</Label><Input id="audit-to" className="pointer-coarse:h-11" type="date" value={draft.to} onChange={set("to")} /></div>
      <div className="space-y-1"><Label htmlFor="audit-actor">Actor</Label><Input id="audit-actor" className="pointer-coarse:h-11" maxLength={200} value={draft.actor} onChange={set("actor")} placeholder="user:…" /></div>
      <div className="space-y-1"><Label htmlFor="audit-action">Action prefix</Label><Input id="audit-action" className="pointer-coarse:h-11" maxLength={128} value={draft.action} onChange={set("action")} placeholder="member." /></div>
      <div className="space-y-1"><Label htmlFor="audit-type">Type</Label><Input id="audit-type" list="audit-types" className="pointer-coarse:h-11" maxLength={128} value={draft.type} onChange={set("type")} placeholder="org.ceiling.updated" autoComplete="off" />
        {/* Suggestions are the types already loaded for this scope, so the exact filter only ever offers what the list can match. */}
        <datalist id="audit-types">{[...new Set(rows.map((row) => row.type).filter(Boolean) as string[])].sort().map((type) => <option key={type} value={type} />)}</datalist></div>
      <div className="space-y-1"><Label htmlFor="audit-class">Class</Label><Select value={draft.class || "all"} onValueChange={(value) => setDraft((d) => ({ ...d, class: value === "all" ? "" : value }))}>
        <SelectTrigger id="audit-class" className="w-full min-w-0 max-md:min-h-11 max-md:h-11 pointer-coarse:min-h-11 pointer-coarse:h-11"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All classes</SelectItem>
          <SelectItem value="audit">Audit</SelectItem>
          {/* The evidence log holds audit-class rows only; the other two classes are deliveries to apps, not rows here. */}
          <SelectItem value="contract" disabled>Contract (not in this log)</SelectItem>
          <SelectItem value="approval" disabled>Approval (not in this log)</SelectItem>
        </SelectContent>
      </Select></div>
      <div className="space-y-1"><Label htmlFor="audit-subject">Subject</Label><Input id="audit-subject" className="pointer-coarse:h-11" maxLength={512} value={draft.subject} onChange={set("subject")} placeholder="org:… or user:…" autoComplete="off" /></div>
      <div className="space-y-1"><Label htmlFor="audit-q">Search</Label><Input id="audit-q" className="pointer-coarse:h-11" maxLength={100} value={draft.q} onChange={set("q")} placeholder="Text in action" /></div>
      <div className="col-span-full flex justify-end gap-2 border-t pt-3"><Button type="button" variant="ghost" className="pointer-coarse:h-11" onClick={() => { setDraft(EMPTY); setFilters(EMPTY) }}><Eraser />Clear</Button><Button type="submit" className="pointer-coarse:h-11"><Search />Apply</Button></div>
    </form>

    <QueryState
      pending={query.isPending}
      pendingLabel="Loading audit activity"
      rows={8}
      error={query.isError && rows.length === 0 ? query.error : null}
      errorTitle="Couldn’t load audit activity"
      onRetry={() => void query.refetch()}
      isEmpty={query.isSuccess && rows.length === 0}
      empty={shownFilters.length > 0 ? (
        <EmptyState
          tone="no-results"
          icon={SearchX}
          title="No matching audit events"
          description="No audit events match the active filters — adjust or clear the filters to see recent activity."
          action={<Button variant="outline" className="pointer-coarse:h-11" onClick={() => { setDraft(EMPTY); setFilters(EMPTY) }}>Clear filters</Button>}
        />
      ) : (
        <EmptyState
          icon={FileClock}
          title="No audit events yet"
          description={orgId
            ? "Access-control changes for this organization will appear here as members and roles are updated."
            : "Access-control changes across the identity provider will appear here as activity is recorded."}
          action={<Button variant="outline" className="pointer-coarse:h-11" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
        />
      )}
    >
      {rows.length > 0 && <>
        <div className="space-y-3 sm:hidden">
          {rows.map((row, i) => {
            const key = `${row.at}:${row.actor}:${row.what}:${i}`
            const detail = JSON.stringify(row.detail ?? null, null, 2)
            const open = expanded.has(key)
            const detailId = `audit-detail-card-${i}`
            return <article key={key} data-audit-row={row.what} className="rounded-lg border bg-card p-3">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm"><time className="tabular-nums text-muted-foreground">{formatTime(row.at)}</time><span aria-hidden="true">·</span><span className="min-w-0 flex-1 truncate font-medium" title={row.actor}>{row.actor}</span></div>
              <div className="mt-2"><Badge variant={tone(row.what)}>{toWords(row.what)}</Badge><div className="mt-1 break-all font-mono text-xs text-muted-foreground">{row.type ?? row.what}</div>{row.subject && <div className="break-all font-mono text-xs text-muted-foreground/80">{row.subject}</div>}</div>
              <button type="button" data-detail-toggle aria-expanded={open} aria-controls={detailId} aria-label={`Details for ${toWords(row.what)}`} onClick={() => toggle(key)} className="mt-2 inline-flex min-h-11 w-full items-center gap-1 py-2 text-sm text-muted-foreground hover:text-foreground">
                <ChevronDown className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} /><span className="min-w-0 flex-1 truncate font-mono text-xs">{detail.replace(/\s+/g, " ")}</span>
              </button>
              {open && <pre id={detailId} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs">{detail}</pre>}
            </article>
          })}
        </div>
        <DataTable
          table={table}
          columnCount={auditColumns.length}
          className="max-sm:hidden"
          tableClassName="w-full table-fixed"
          rowAttrs={(row) => ({ "data-audit-row": row.what })}
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{rows.length} event{rows.length === 1 ? "" : "s"}{shownFilters.length ? " matching the filters" : ""}</p>
          {query.hasNextPage && <Button variant="secondary" className="pointer-coarse:h-11" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Loading…" : "Load more"}</Button>}
        </div>
      </>}
    </QueryState>
      {nextPageError && <div role="alert" className="flex items-center gap-3 text-sm"><span>Couldn’t load more audit activity.</span><Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => void query.fetchNextPage()}>Retry</Button></div>}
    {exporting && <ExportDialog path={exportPath} close={() => setExporting(false)} />}
  </>
}

export function AuditPage() {
  return <AuditLog title="Audit log" description="Who changed access control, and when." />
}

export function OrgAuditPage({ orgId }: { orgId: string }) {
  return <AuditLog orgId={orgId} title="Audit log" description="Access-control changes in this organization." />
}
