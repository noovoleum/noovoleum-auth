// Dedicated platform-role approvals queue (D8): pending elevation requests first by decision deadline,
// then the recent closed rows. Decisions reuse the console's step-up and deliberate-confirmation organisms.
import { useEffect, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createColumnHelper, rowSortingFeature, tableFeatures, useTable } from "@tanstack/react-table"
import { Check, Lock } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { toast } from "@/components/ui/toast"
import { DataTable } from "../components/data-table"
import { QueryState } from "../components/query-state"
import { ConfirmButton } from "../confirm"
import { json } from "../directory-data"
import { PageHeader, useMe } from "../shell"
import { ConfirmUserAction, type UserAction } from "./access"

type Elevation = {
  id: string
  subject: { id: string; name: string; email: string }
  requester: { id: string; name: string }
  roles: string[]
  status: "pending" | "approved" | "denied" | "cancelled" | "expired"
  created_at: string
  decision_deadline: string
  decided_by: { id: string; name: string } | null
  decided_at: string | null
  self_approved: boolean | null
  closed_by: { id: string; name: string } | null
  closed_at: string | null
  can_approve: boolean
  can_deny: boolean
  can_cancel: boolean
}
type Elevations = { can_request: boolean; items: Elevation[] }

const ROLE_LABEL: Record<string, string> = {
  platform_owner: "Owner",
  platform_admin: "Admin",
  platform_security: "Security",
  platform_auditor: "Auditor",
  platform_support: "Support",
  platform_developer: "Developer",
}
const STATUS_LABEL: Record<Elevation["status"], string> = { pending: "Pending", approved: "Approved", denied: "Denied", cancelled: "Cancelled", expired: "Expired" }
const REQUEST_REFUSALS = ["invalid_request", "invalid_roles", "request_pending", "no_change", "inactive_user", "no_approval_needed",
  "requester_ineligible", "separation_of_duties", "forbidden", "request_closed", "request_expired", "second_owner_required", "owner_invariant"]
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const formatTime = (at: string) => timeFormat.format(new Date(at))
// rowSortingFeature is required by DataTable's feature contract; these columns are display-only.
const elevationFeatures = tableFeatures({ rowSortingFeature, columnMeta: {} as { className?: string } })
const elevationHelper = createColumnHelper<typeof elevationFeatures, Elevation>()

function countdown(deadline: string, now: number) {
  const seconds = Math.floor((new Date(deadline).getTime() - now) / 1000)
  if (seconds <= 0) return { text: "Overdue", tone: "text-destructive", detail: "expiry is closing it" }
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  if (hours >= 1) return { text: `${hours}h ${minutes}m`, tone: hours < 2 ? "text-tone-warning" : "text-foreground", detail: "left to decide" }
  if (minutes >= 1) return { text: `${minutes}m ${rest}s`, tone: "text-tone-warning", detail: "left to decide" }
  return { text: `${rest}s`, tone: "text-destructive", detail: "left to decide" }
}

/** Ticks inside the deadline cell, so the one-second cadence does not rebuild the tables or move row focus. */
function Countdown({ deadline, id }: { deadline: string; id: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = countdown(deadline, now)
  return <>
    <span className={`block font-medium tabular-nums ${left.tone}`} data-countdown={id}>{left.text}</span>
    <span className="block text-xs text-muted-foreground">{left.detail} · {formatTime(deadline)}</span>
  </>
}

function statusBadge(row: Elevation) {
  const tone = row.status === "approved" ? "border-positive/50 text-positive" : row.status === "pending" ? "border-tone-warning/50 text-tone-warning" : row.status === "denied" ? "text-destructive" : "text-muted-foreground"
  return <Badge variant="outline" className={tone}>{STATUS_LABEL[row.status]}</Badge>
}

function roleBadges(row: Elevation) {
  return <div className="flex flex-wrap gap-1">{row.roles.map((role) => <Badge key={role} variant={role === "platform_owner" ? "default" : "outline"}>{ROLE_LABEL[role] ?? role}</Badge>)}</div>
}

function subjectCell(row: Elevation) {
  return <>
    <span className="block font-medium [overflow-wrap:anywhere]">{row.subject.name}</span>
    <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.subject.email}</span>
  </>
}

function decisionBy(row: Elevation) {
  if (row.decided_by) return <span className="[overflow-wrap:anywhere]">{row.decided_by.name}{row.self_approved === true && <span className="text-xs text-muted-foreground"> (Self Approved)</span>}</span>
  if (row.status === "cancelled") return <span className="[overflow-wrap:anywhere]">{row.closed_by?.name ?? "—"} <span className="text-xs text-muted-foreground">(withdrawn)</span></span>
  if (row.status === "expired") return <span className="text-muted-foreground">System expiry</span>
  return <>—</>
}

export function ApprovalsPage() {
  const me = useMe()
  const cache = useQueryClient()
  const canSee = me.platformRead === true
  const query = useQuery({ queryKey: ["elevation-requests", me.user.id], enabled: canSee, retry: false,
    queryFn: ({ signal }) => json<Elevations>("/v1/engine/elevation-requests", { signal }) })
  const [action, setAction] = useState<UserAction>()
  const [notice, setNotice] = useState("")
  const items = query.data?.items ?? []
  const pending = items.filter((row) => row.status === "pending").sort((a, b) => a.decision_deadline.localeCompare(b.decision_deadline) || a.id.localeCompare(b.id))
  const history = items.filter((row) => row.status !== "pending")
  const refresh = () => cache.invalidateQueries({ queryKey: ["elevation-requests"] })
  const refusal = (e: Error & { code?: string }) => {
    const code = e.code ?? ""
    if (code === "step_up_required") return false
    if (code && REQUEST_REFUSALS.includes(code)) { setNotice(e.message); void refresh(); return true }
    return false
  }
  const simple = async (row: Elevation, verb: "deny" | "cancel") => {
    setNotice("")
    try {
      await json<{ ok: boolean }>(`/v1/engine/elevation-requests/${encodeURIComponent(row.id)}/${verb}`, { method: "POST", body: "{}" })
      toast.success(verb === "deny" ? "Request denied" : "Request cancelled")
      await refresh()
    } catch (e) { setNotice(e instanceof Error ? e.message : "Could not complete the request."); void refresh() }
  }
  const approve = (row: Elevation) => {
    setNotice("")
    setAction({
      title: `Approve elevation for ${row.subject.name}`,
      description: `Grants ${row.roles.map((role) => ROLE_LABEL[role] ?? role).join(", ")}. ${row.roles.includes("platform_owner") ? "Another active owner with two-step verification approves this owner addition." : "The change is applied in the same step as this confirmation."}`,
      url: `/v1/engine/elevation-requests/${encodeURIComponent(row.id)}/approve`, method: "POST", fields: {},
      back: refusal,
      onSuccess: () => toast.success("Elevation approved"),
    })
  }

  const pendingColumns = elevationHelper.columns([
    elevationHelper.display({
      id: "subject", header: "Subject", meta: { className: "min-w-40" },
      cell: ({ row }) => subjectCell(row.original),
    }),
    elevationHelper.display({
      id: "roles", header: "Requested roles", meta: { className: "min-w-32" },
      cell: ({ row }) => roleBadges(row.original),
    }),
    elevationHelper.display({
      id: "requester", header: "Requester", meta: { className: "min-w-28" },
      cell: ({ row }) => <span className="[overflow-wrap:anywhere]">{row.original.requester.name}</span>,
    }),
    elevationHelper.display({
      id: "deadline", header: "Decision deadline", meta: { className: "min-w-36" },
      cell: ({ row }) => <Countdown deadline={row.original.decision_deadline} id={row.original.id} />,
    }),
    elevationHelper.display({
      id: "actions", header: "Actions", meta: { className: "min-w-52" },
      cell: ({ row }) => {
        const r = row.original
        return <div className="flex flex-wrap items-center gap-1.5">
          {r.can_approve && Date.parse(r.decision_deadline) > Date.now() && <Button type="button" size="sm" className="pointer-coarse:h-11" aria-label={`Approve elevation for ${r.subject.name}`} onClick={() => approve(r)}>Approve</Button>}
          {r.can_deny && <ConfirmButton mode="double" size="sm" variant="outline" className="pointer-coarse:h-11" label="Deny" aria-label={`Deny elevation for ${r.subject.name}`} description="Close this request without granting the roles." onConfirm={() => simple(r, "deny")} />}
          {r.can_cancel && <ConfirmButton mode="double" size="sm" variant="ghost" className="pointer-coarse:h-11" label="Cancel request" aria-label={`Cancel elevation request for ${r.subject.name}`} description="Withdraw this request." onConfirm={() => simple(r, "cancel")} />}
          {!r.can_approve && !r.can_deny && !r.can_cancel && <span className="text-xs text-muted-foreground">No action for you</span>}
        </div>
      },
    }),
  ])
  const historyColumns = elevationHelper.columns([
    elevationHelper.display({
      id: "status", header: "Status", meta: { className: "w-28 whitespace-normal" },
      cell: ({ row }) => statusBadge(row.original),
    }),
    elevationHelper.display({
      id: "subject", header: "Subject", meta: { className: "min-w-32 whitespace-normal" },
      cell: ({ row }) => subjectCell(row.original),
    }),
    elevationHelper.display({
      id: "roles", header: "Roles", meta: { className: "min-w-24 whitespace-normal" },
      cell: ({ row }) => roleBadges(row.original),
    }),
    elevationHelper.display({
      id: "requester", header: "Requester", meta: { className: "min-w-24 whitespace-normal" },
      cell: ({ row }) => <span className="[overflow-wrap:anywhere]">{row.original.requester.name}</span>,
    }),
    elevationHelper.display({
      id: "decider", header: "Decided or closed by", meta: { className: "min-w-28 whitespace-normal" },
      cell: ({ row }) => decisionBy(row.original),
    }),
    elevationHelper.display({
      id: "closed", header: "Closed", meta: { className: "min-w-32 whitespace-normal leading-tight" },
      cell: ({ row }) => <span className="tabular-nums">{formatTime(row.original.decided_at ?? row.original.closed_at ?? row.original.created_at)}</span>,
    }),
  ])
  const pendingTable = useTable({ features: elevationFeatures, columns: pendingColumns, data: pending })
  const historyTable = useTable({ features: elevationFeatures, columns: historyColumns, data: history })

  return <>
    <PageHeader title="Approvals" description="Platform-role elevation requests. Decide before the 24-hour deadline; expired requests close automatically."
      actions={me.elevationRequest === true ? <Button asChild variant="outline" className="pointer-coarse:h-11"><Link to="/system/staff">Request elevation</Link></Button> : null} />
    {!canSee ? <EmptyState icon={Lock} title="You don’t have access to approvals" description="Viewing elevation requests needs platform read access." />
      : <QueryState
        pending={query.isPending}
        pendingLabel="Loading approvals"
        error={query.isError ? query.error : null}
        errorTitle="Could not load approvals"
        onRetry={() => void query.refetch()}
        retrying={query.isRefetching}
        rows={5}
      >
        <div className="space-y-6">
          {me.elevationDecide !== true && <p className="text-sm text-muted-foreground">You can view requests. Approving or denying them needs the elevation decision permission.</p>}
          {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
          <section aria-label="Pending elevation requests" className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold">Pending requests</h2>
              <p className="text-sm text-muted-foreground">Ordered by decision deadline. Approval uses a fresh authenticator or emailed code.</p>
            </div>
            {pending.length ? <DataTable table={pendingTable} columnCount={pendingColumns.length} tableClassName="w-full"
              rowAttrs={(row) => ({ "data-elevation-id": row.id, "data-elevation-status": row.status })} />
              : <EmptyState icon={Check} title="No pending elevation requests" description="When someone asks for a platform role, the request appears here with its decision deadline."
                  action={query.data?.can_request ? <Button asChild variant="outline" className="pointer-coarse:h-11"><Link to="/system/staff">Request elevation</Link></Button> : undefined} />}
          </section>
          <section aria-label="Recent elevation history" className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold">Recent history</h2>
              <p className="text-sm text-muted-foreground">The latest approved, denied, cancelled and expired requests.</p>
            </div>
            {history.length ? <DataTable table={historyTable} columnCount={historyColumns.length} tableClassName="w-full"
              rowAttrs={(row) => ({ "data-elevation-id": row.id, "data-elevation-status": row.status })} />
              : <p className="rounded-lg border p-4 text-sm text-muted-foreground">No closed elevation requests yet.</p>}
          </section>
        </div>
      </QueryState>}
    {action && <ConfirmUserAction action={action} blocked={query.isFetching} close={() => setAction(undefined)} refresh={refresh} />}
  </>
}
