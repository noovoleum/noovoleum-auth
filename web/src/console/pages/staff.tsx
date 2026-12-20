// CONSOLE §2 page 6: platform staff and their platform roles (CONSOLE §0.3, §1), plus the pending elevation
// approval list (AUTH-47). Role changes take a step-up code
// (§3) and are checked against separation of duties and the owner invariant by the server; this page only explains
// them. A change the direct path refuses (adding one's own role, a second owner addition) becomes an elevation request
// (AUTH-47) the owner can approve from the Pending approvals section.
import { useId, useRef, useState, type FormEvent, type RefObject } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createColumnHelper, rowSortingFeature, tableFeatures, useTable } from "@tanstack/react-table"
import { useAtomRefresh } from "@effect/atom-react"
import { UserCog } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { DataTable } from "../components/data-table"
import { ConfirmButton } from "../confirm"
import { PageHeader, useMe } from "../shell"
import { meAtom } from "../data"
import { json, path, type Row } from "../directory-data"
import { ConfirmUserAction, type UserAction } from "./access"

type Member = { id: string; name: string; email: string; roles: string[]; suspended: boolean }
type Staff = { items: Member[]; more: boolean; owners: number; usable_owners: number }
/** The roles this page assigns, in the server's order. Developer access has its own toggle on the user page. */
const ROLES = [["platform_owner", "Owner"], ["platform_admin", "Admin"], ["platform_security", "Security"], ["platform_auditor", "Auditor"], ["platform_support", "Support"]] as const
/** Plain-language role summaries from CONSOLE §0 (table at :33-40); Developer has its own toggle on the user page. */
const DESCRIPTION: Record<(typeof ROLES)[number][0], string> = {
  platform_owner: "Everything within the pinned ceiling; the only role that can change owners.",
  platform_admin: "Organizations, users, apps, the org ceiling, sessions and the audit log; not owners, security settings, signing keys or the audit export.",
  platform_security: "Security settings, the System page, sessions and the audit log with PII; not creating orgs or users, and no granting roles.",
  platform_auditor: "Every read except audit PII and secret or recovery material; no write, test or retry action.",
  platform_support: "Reads users and orgs, resends invitations, ends sessions; no role, ceiling, client or settings changes.",
}
const LABEL: Record<string, string> = { ...Object.fromEntries(ROLES), platform_developer: "Developer" }
const REFUSED: Record<string, string> = {
  self_grant: "You can remove your own platform roles, not add one. Ask another staff manager.",
  separation_of_duties: "Not saved: choose Owner or Security for this person, not both.",
  owner_approval_required: "A third owner needs a second owner’s approval, which isn’t available here yet.",
  owner_invariant: "Keep at least one active owner with two-step verification and no more than three owners in total.",
  inactive_user: "This user is suspended. Reactivate them before granting a role.",
  invalid_roles: "Choose only the roles listed here.",
  forbidden: "You don’t have access to this action.",
  request_pending: "This person already has a pending elevation request.",
  no_change: "This person already holds the requested roles.",
  no_approval_needed: "With only one owner, the owner can add another directly.",
  request_closed: "This request is already closed.",
  request_expired: "This request has expired. Ask again for a new one.",
  second_owner_required: "Another active owner with two-step verification must approve this owner addition.",
  requester_ineligible: "The requester no longer holds the permission or owner status this request needs.",
}
/** Refusals about the chosen roles, which the server can also find only in the write transaction: they go back to the form. */
const DRAFT_REFUSALS = ["self_grant", "separation_of_duties", "owner_approval_required", "owner_invariant", "inactive_user"]
const REQUEST_REFUSALS = ["invalid_request", "invalid_roles", "request_pending", "no_change", "inactive_user", "no_approval_needed",
  "requester_ineligible", "separation_of_duties", "forbidden", "request_closed", "request_expired", "second_owner_required", "owner_invariant"]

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
const STATUS_LABEL: Record<Elevation["status"], string> = { pending: "Pending", approved: "Approved", denied: "Denied", cancelled: "Cancelled", expired: "Expired" }
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const formatTime = (at: string) => timeFormat.format(new Date(at))
// rowSortingFeature is required by DataTable's feature contract; the columns are display-only.
const elevationFeatures = tableFeatures({ rowSortingFeature, columnMeta: {} as { className?: string } })
const elevationHelper = createColumnHelper<typeof elevationFeatures, Elevation>()

export function PlatformStaff() {
  const me = useMe()
  const [adding, setAdding] = useState<Row>()
  const searchRef = useRef<HTMLInputElement>(null)
  const query = useQuery({ queryKey: ["staff", me.user.id], enabled: me.platformRead === true, retry: false,
    queryFn: ({ signal }) => json<Staff>("/v1/engine/staff", { signal }) })
  // Write controls only on a settled, successful read: loading, refreshing or failed state is unknown, never "allowed".
  const canWrite = me.staffManage === true && query.isSuccess && !query.isFetching
  return <>
    <PageHeader title="Platform staff" description="People in the platform organization and the platform roles they hold." />
    {me.platformRead !== true ? <p role="alert">You don’t have access to platform staff.</p>
      : query.isPending ? <p role="status">Loading…</p> : query.isError ? <p role="alert">{query.error.message}</p> : <>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <div className="flex gap-1.5"><dt>Owners</dt><dd className="font-medium text-foreground">{query.data.owners} of at most 3</dd></div>
          <div className="flex gap-1.5"><dt>Active owners with two-step verification</dt><dd className="font-medium text-foreground">{query.data.usable_owners}</dd></div>
        </dl>
        {me.staffManage !== true && <p className="text-sm text-muted-foreground">You can view staff. Changing roles needs the staff management permission.</p>}
        {canWrite && (me.userRead ? <AddStaff staff={query.data.items} truncated={query.data.more} inputRef={searchRef} onPick={setAdding} />
          : <p className="text-sm text-muted-foreground">Adding staff needs access to Users.</p>)}
        {/* Kept through a refresh with its draft; RoleForm disables saving until the read settles. */}
        {adding && me.staffManage === true && <div className="rounded-lg border p-4"><p className="font-semibold [overflow-wrap:anywhere]">{adding.name}</p><p className="mb-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{adding.email}</p>
          <RoleForm key={adding.id} member={{ id: adding.id, name: adding.name, email: adding.email ?? "", roles: [], suspended: !!adding.suspended }} owners={query.data.owners} canWrite={canWrite} onDone={() => setAdding(undefined)} /></div>}
        {query.data.items.length ? <ul aria-label="Platform staff" className="divide-y rounded-lg border">
          {query.data.items.map((m) => <StaffRow key={m.id} member={m} owners={query.data.owners} canWrite={canWrite} self={m.id === me.user.id} />)}
        </ul> : <EmptyState
          icon={UserCog}
          title="No platform staff yet"
          description="Assign a platform role to a user; the role decides what they can view or change."
          action={canWrite && me.userRead && !query.data.more
            ? <Button className="pointer-coarse:h-11" onClick={() => searchRef.current?.focus()}>Find a user</Button>
            : <Button variant="outline" className="pointer-coarse:h-11" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
        />}
        {query.data.more && <p className="text-sm text-muted-foreground">Showing the first 200.</p>}
        <PendingApprovals />
      </>}
  </>
}

function PendingApprovals() {
  const me = useMe()
  const cache = useQueryClient()
  const query = useQuery({ queryKey: ["elevation-requests", me.user.id], enabled: me.platformRead === true, retry: false,
    queryFn: ({ signal }) => json<Elevations>("/v1/engine/elevation-requests", { signal }) })
  const [action, setAction] = useState<UserAction>()
  const [notice, setNotice] = useState("")
  const items = query.data?.items ?? []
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
      description: `Grants ${row.roles.map((r) => LABEL[r] ?? r).join(", ")}. ${row.roles.includes("platform_owner") ? "Another active owner approves this owner addition." : "The change is applied in the same step as this confirmation."}`,
      url: `/v1/engine/elevation-requests/${encodeURIComponent(row.id)}/approve`, method: "POST", fields: {},
      back: refusal,
      onSuccess: () => toast.success("Elevation approved"),
    })
  }
  const columns = elevationHelper.columns([
    elevationHelper.display({
      id: "status", header: "Status", meta: { className: "w-28" },
      cell: ({ row }) => {
        const status = row.original.status
        const tone = status === "approved" ? "border-positive/50 text-positive" : status === "pending" ? "border-tone-warning/50 text-tone-warning" : status === "denied" ? "text-destructive" : "text-muted-foreground"
        return <Badge variant="outline" className={tone}>{STATUS_LABEL[status]}</Badge>
      },
    }),
    elevationHelper.display({
      id: "subject", header: "Subject",
      cell: ({ row }) => <>
        <span className="block font-medium [overflow-wrap:anywhere]">{row.original.subject.name}</span>
        <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.original.subject.email}</span>
      </>,
    }),
    elevationHelper.display({
      id: "roles", header: "Roles",
      cell: ({ row }) => <div className="flex flex-wrap gap-1">{row.original.roles.map((r) => <Badge key={r} variant={r === "platform_owner" ? "default" : "outline"}>{LABEL[r] ?? r}</Badge>)}</div>,
    }),
    elevationHelper.display({
      id: "requester", header: "Requester",
      cell: ({ row }) => <span className="[overflow-wrap:anywhere]">{row.original.requester.name}</span>,
    }),
    elevationHelper.display({
      id: "deadline", header: "Deadline",
      cell: ({ row }) => rectDeadline(row.original),
    }),
    elevationHelper.display({
      id: "decider", header: "Decider",
      cell: ({ row }) => <span className="[overflow-wrap:anywhere]">{rectDecider(row.original)}</span>,
    }),
    elevationHelper.display({
      id: "actions", header: "Actions",
      cell: ({ row }) => {
        const r = row.original
        return <div className="flex flex-wrap items-center gap-1.5">
          {r.can_approve && <Button size="sm" className="pointer-coarse:h-11" aria-label={`Approve elevation for ${r.subject.name}`} onClick={() => approve(r)}>Approve</Button>}
          {r.can_deny && <ConfirmButton mode="double" size="sm" variant="outline" className="pointer-coarse:h-11" label="Deny" aria-label={`Deny elevation for ${r.subject.name}`} description="Close this request without granting the roles." onConfirm={() => simple(r, "deny")} />}
          {r.can_cancel && <ConfirmButton mode="double" size="sm" variant="ghost" className="pointer-coarse:h-11" label="Cancel request" aria-label={`Cancel elevation request for ${r.subject.name}`} description="Withdraw this request." onConfirm={() => simple(r, "cancel")} />}
        </div>
      },
    }),
  ])
  const table = useTable({ features: elevationFeatures, columns, data: items })
  return <section aria-label="Pending approvals" className="space-y-3 pt-4">
    <div>
      <h2 className="text-lg font-semibold">Pending approvals</h2>
      <p className="text-sm text-muted-foreground">Elevation requests for platform roles, and the latest closed ones.</p>
    </div>
    {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
    {query.isPending ? <p role="status" className="text-sm">Loading approvals…</p>
      : query.isError ? <div role="alert" className="flex items-center gap-3 text-sm"><span>{query.error.message}</span>
        <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => void query.refetch()}>Retry</Button></div>
      : <DataTable table={table} columnCount={columns.length} tableClassName="w-full"
          empty={<p className="p-6 text-center text-sm text-muted-foreground">No elevation requests yet.</p>}
          rowAttrs={(row) => ({ "data-elevation-id": row.id, "data-elevation-status": row.status })} />}
    {action && <ConfirmUserAction action={action} close={() => setAction(undefined)} refresh={refresh} />}
  </section>
}

function rectDeadline(row: Elevation) {
  if (row.status === "pending") return <span className="tabular-nums">{formatTime(row.decision_deadline)}</span>
  const at = row.decided_at ?? row.closed_at ?? row.created_at
  return <span className="tabular-nums">{formatTime(at)}</span>
}

function rectDecider(row: Elevation) {
  if (row.decided_by) return <>{row.decided_by.name}{row.self_approved && <span className="ml-1 text-xs text-muted-foreground">(Self Approved)</span>}</>
  if (row.status === "cancelled") return <>{row.closed_by?.name ?? "—"} <span className="text-xs text-muted-foreground">(withdrawn)</span></>
  if (row.status === "expired") return <span className="text-muted-foreground">Expired</span>
  return <>—</>
}

function StaffRow({ member, owners, canWrite, self }: { member: Member; owners: number; canWrite: boolean; self: boolean }) {
  const [editing, setEditing] = useState(false)
  const hint = useId()
  return <li className="space-y-2 px-4 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="font-semibold [overflow-wrap:anywhere]">{member.name}{self && <span className="font-normal text-muted-foreground"> (you)</span>}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{member.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {member.suspended && <Badge variant="destructive">Suspended</Badge>}
        {member.roles.map((r) => <Badge key={r} variant={r === "platform_owner" ? "default" : "outline"}>{LABEL[r] ?? r}</Badge>)}
        {canWrite && !editing && <Button size="sm" variant="outline" className="pointer-coarse:h-11" aria-describedby={self ? hint : undefined} onClick={() => setEditing(true)}>{self ? "Remove my roles" : "Change roles"}</Button>}
      </div>
    </div>
    {canWrite && self && <p id={hint} className="text-xs text-muted-foreground">You can remove your own platform roles, not add one. Ask another staff manager to add one.</p>}
    {editing && <RoleForm member={member} owners={owners} canWrite={canWrite} self={self} onDone={() => setEditing(false)} />}
  </li>
}

/** Pick the roles, ask the server whether the change is allowed (no code spent), then confirm with a step-up code.
 *  A refusal about the change itself keeps the form and the draft, even one found only after the code; step-up,
 *  authority and throttle refusals stay in the confirm dialog. While the staff list refreshes (`canWrite` false) the
 *  draft stays but neither Save nor the confirm dialog can submit. A change the direct path refuses becomes an
 *  elevation request (AUTH-47): the same form, without a duration. */
function RoleForm({ member, owners, canWrite, self = false, onDone }: { member: Member; owners: number; canWrite: boolean; self?: boolean; onDone: () => void }) {
  const me = useMe()
  const cache = useQueryClient()
  const refreshMe = useAtomRefresh(meAtom)
  // A self-removal can drop staff management; refresh Me too so the controls match the server.
  const settled = async () => { await cache.invalidateQueries({ queryKey: ["staff"] }); if (self) refreshMe(); onDone() }
  const [roles, setRoles] = useState(member.roles.filter((r) => r in LABEL && r !== "platform_developer"))
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [action, setAction] = useState<UserAction>()
  const hint = useId()
  const url = `/v1/engine/staff/${encodeURIComponent(member.id)}`
  const ordered = ROLES.map(([r]) => r).filter((r) => roles.includes(r))
  const added = ordered.filter((r) => !member.roles.includes(r))
  const removed = member.roles.filter((r) => r in LABEL && r !== "platform_developer" && !roles.includes(r))
  const needsApproval = added.length > 0 && (self || (owners >= 2 && added.includes("platform_owner")))
  const requestMode = needsApproval && me.elevationRequest === true
  const requestApproval = (requestRoles = added) => {
    if (!requestRoles.length) return
    if (requestRoles.includes("platform_owner") && requestRoles.length > 1) { setError("Request an owner addition on its own; other roles need their own change."); return }
    // A request only grants roles; a removal is its own direct change. Refuse a draft that means both.
    if (removed.length) { setError("Requesting approval only adds roles. To remove a role too, save the removal on its own first."); return }
    setError("")
    setAction({
      title: `Request elevation for ${member.name}`,
      description: `Asks for ${requestRoles.map((r) => LABEL[r] ?? r).join(", ")}. ${requestRoles.includes("platform_owner")
        ? "Another active owner must approve it."
        : "Anyone who can decide may approve it, yourself included; your own approval is shown as Self Approved."}`,
      url: "/v1/engine/elevation-requests", method: "POST", fields: { user_id: member.id, roles: requestRoles },
      back: (e) => {
        const code = e.code ?? ""
        if (code === "step_up_required") return false
        if (REQUEST_REFUSALS.includes(code)) { setError(e.message); void cache.invalidateQueries({ queryKey: ["staff"] }); return true }
        return false
      },
      onSuccess: () => { toast.success("Request sent for approval"); void cache.invalidateQueries({ queryKey: ["elevation-requests"] }); void settled() },
    })
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !canWrite) return
    if (requestMode) { requestApproval(); return }
    setBusy(true); setError("")
    try {
      const res = await fetch(url, { method: "PATCH", cache: "no-store", redirect: "error", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ roles: ordered }) })
      const { code } = await res.json().catch(() => ({})) as { code?: string }
      if (res.ok) { await settled(); return }
      if (code === "step_up_required") {
        setAction({ title: `Change platform roles for ${member.name}`, url, method: "PATCH", fields: { roles: ordered },
          description: ordered.length ? `New roles: ${ordered.map((r) => LABEL[r]).join(", ")}.` : "Removes every platform role this page manages.",
          back: (e) => {
            if (!DRAFT_REFUSALS.includes(e.code ?? "")) return false
            setError(REFUSED[e.code!]!)
            void cache.invalidateQueries({ queryKey: ["staff"] })
            return true
          } })
        return
      }
      setError(REFUSED[code ?? ""] ?? (res.status === 409 ? "This change conflicts with current state." : "Could not complete the request."))
    } catch { setError("Could not complete the request.") } finally { setBusy(false) }
  }
  // The confirm dialog sits outside this form: a portal still bubbles React's submit event to its React ancestors.
  return <>{action && <ConfirmUserAction action={action} blocked={!canWrite} close={() => setAction(undefined)} refresh={settled} />}
  <form onSubmit={submit} className="space-y-3">
    <fieldset disabled={busy} className="space-y-2" aria-describedby={hint}>
      <legend className="text-sm font-medium">Platform roles</legend>
      <div className="grid gap-2">
        {ROLES.map(([r, label]) => {
          const descId = `${hint}-${r}`
          return <label key={r} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 text-sm pointer-coarse:min-h-11">
            <Checkbox className="mt-0.5" aria-label={label} aria-describedby={descId} checked={roles.includes(r)} disabled={self && !member.roles.includes(r)} onCheckedChange={(v) => { setError(""); setRoles((x) => v === true ? [...x, r] : x.filter((y) => y !== r)) }} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium leading-5">{label}</span>
              <span id={descId} className="text-xs leading-snug text-muted-foreground">{DESCRIPTION[r]}</span>
            </span>
          </label>
        })}
      </div>
      <p id={hint} className="text-xs text-muted-foreground">
        {owners >= 2 ? "Owner and Security can’t be held together while there are two or more owners. " : ""}{requestMode
          ? added.includes("platform_owner")
            ? "Adding Owner needs another owner’s approval, so saving sends an elevation request. "
            : "Adding this role needs approval from someone who can decide, so saving sends an elevation request. "
          : "Changes ask for a code from your authenticator app or email."}
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!canWrite && <p id={`${hint}-wait`} role="status" className="text-sm text-muted-foreground">Checking the current staff list before you can save…</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={onDone}>Cancel</Button>
        {me.elevationRequest === true && added.length > 0 && !requestMode && <Button type="button" variant="outline" className="pointer-coarse:h-11" disabled={!canWrite} onClick={() => requestApproval()}>Request approval</Button>}
        <Button className="pointer-coarse:h-11" disabled={!canWrite} aria-describedby={canWrite ? undefined : `${hint}-wait`}>{busy ? "Checking…" : requestMode ? "Request approval" : "Save roles"}</Button>
      </div>
    </fieldset>
  </form></>
}

function AddStaff({ staff, truncated, inputRef, onPick }: { staff: Member[]; truncated: boolean; inputRef: RefObject<HTMLInputElement | null>; onPick: (row: Row) => void }) {
  const [q, setQ] = useState("")
  const hint = useId()
  const term = q.trim()
  const query = useQuery({ queryKey: ["directory", "users", "staff-add", term], enabled: !truncated && term.length >= 2, retry: false,
    queryFn: ({ signal }) => json<{ items: Row[] }>(`${path("users")}?${new URLSearchParams({ q: term })}`, { signal }) })
  // Someone past the first 200 may already hold roles; an empty form for them would overwrite those roles.
  if (truncated) return <section className="space-y-2">
    <Input type="search" aria-label="Find a user to add as staff" placeholder="Add staff: search name or email" disabled aria-describedby={hint} className="sm:max-w-xs pointer-coarse:h-11" />
    <p id={hint} className="text-sm text-muted-foreground">Adding staff is off while only the first 200 are shown: someone you pick may already hold platform roles.</p>
  </section>
  const found = (query.data?.items ?? []).filter((u) => !staff.some((m) => m.id === u.id)).slice(0, 5)
  return <section className="space-y-2">
    <Input ref={inputRef} type="search" aria-label="Find a user to add as staff" placeholder="Add staff: search name or email" maxLength={100} value={q} onChange={(e) => setQ(e.target.value)} className="sm:max-w-xs pointer-coarse:h-11" />
    {term.length >= 2 && (query.isPending ? <p role="status" className="text-sm">Searching…</p> : query.isError ? <p role="alert" className="text-sm">{query.error.message}</p>
      : found.length ? <ul aria-label="Users to add" className="divide-y rounded-lg border">{found.map((u) => <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
        <span className="min-w-0 [overflow-wrap:anywhere]">{u.name} <span className="text-muted-foreground">{u.email}</span></span>
        <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => { onPick(u); setQ("") }}>Add {u.name}</Button>
      </li>)}</ul> : <p className="text-sm text-muted-foreground">No users to add.</p>)}
  </section>
}
