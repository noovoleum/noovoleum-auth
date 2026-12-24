// CONSOLE §2 page 6: instance admins and their roles (CONSOLE §0.3, §1). Role changes take a step-up code
// (§3) and are checked against separation of duties and the owner invariant by the server; this page only explains
// them. Any user can be given a role directly. Only adding an owner while two exist becomes an elevation request
// (AUTH-47), decided by another owner on this same page.
import { useId, useState, type FormEvent } from "react"
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomRefresh } from "@effect/atom-react"
import { Plus, UserCog } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { QueryState } from "../components/query-state"
import { PageHeader, useMe } from "../shell"
import { meAtom } from "../data"
import { INSTANCE_ROLE, json, path, type Row } from "../directory-data"
import { AccessRequests } from "./approvals"
import { ConfirmUserAction, type UserAction } from "./access"

type Member = { id: string; name: string; email: string; roles: string[]; suspended: boolean }
type Staff = { items: Member[]; more: boolean; owners: number; usable_owners: number }
/** The roles this page assigns, in the server's order. Developer access has its own toggle on the user page. */
const ROLES = ["platform_owner", "platform_admin", "platform_security", "platform_auditor", "platform_support"] as const
/** Plain-language role summaries from CONSOLE §0 (table at :33-40); Developer has its own toggle on the user page. */
const DESCRIPTION: Record<(typeof ROLES)[number], string> = {
  platform_owner: "Everything, and the only role that can change instance owners.",
  platform_admin: "Organizations and what each one has, users, applications, sessions and the audit log; not instance owners, security settings, signing keys or the audit export.",
  platform_security: "Security settings, the System page, sessions and the audit log with PII; not creating orgs or users, and no granting roles.",
  platform_auditor: "Every read except audit PII and secret or recovery material; no write, test or retry action.",
  platform_support: "Reads users and orgs, resends invitations, ends sessions; no changes to roles, features, applications or settings.",
}
const REFUSED: Record<string, string> = {
  self_grant: "You can remove your own roles, not add one. Ask another instance owner.",
  separation_of_duties: "Not saved: choose Instance owner or Security manager for this person, not both.",
  owner_approval_required: "A third owner needs another owner’s approval.",
  owner_invariant: "Keep at least one active owner with two-step verification and no more than three owners in total.",
  inactive_user: "This user is suspended. Reactivate them before granting a role.",
  invalid_roles: "Choose only the roles listed here.",
  forbidden: "You don’t have access to this action.",
  request_pending: "This person already has a pending request.",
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

export function PlatformStaff() {
  const me = useMe()
  const [adding, setAdding] = useState<Row>(), [picking, setPicking] = useState(false)
  const hint = useId()
  const query = useQuery({ queryKey: ["staff", me.user.id], enabled: me.platformRead === true, retry: false,
    queryFn: ({ signal }) => json<Staff>("/v1/engine/staff", { signal }) })
  // Write controls only on a settled, successful read: loading, refreshing or failed state is unknown, never "allowed".
  const canWrite = me.staffManage === true && query.isSuccess && !query.isFetching
  // Someone past the first 200 may already hold roles; an empty form for them would overwrite those roles.
  const truncated = query.data?.more === true
  const addButton = me.staffManage === true && me.userRead && query.data &&
    <Button disabled={!canWrite || truncated} aria-describedby={truncated ? hint : undefined} onClick={() => { setPicking(true); void query.refetch() }}><Plus aria-hidden />Add instance admin</Button>
  return <>
    <PageHeader title="Instance admins" description="People who run Auth for every organization. What someone can do inside one organization is set there."
      actions={!!query.data?.items.length && addButton} />
    {picking && query.data && <PickUser staff={query.data.items} ready={canWrite && !truncated} close={() => setPicking(false)} onPick={(user) => { setPicking(false); setAdding(user) }} />}
    {me.platformRead !== true ? <p role="alert">You don’t have access to instance admins.</p>
      : <AccessRequests><QueryState pending={query.isPending} pendingLabel="Loading instance admins" error={query.error} errorTitle="Could not load instance admins" onRetry={() => void query.refetch()} retrying={query.isFetching}>{query.data && <>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <div className="flex gap-1.5"><dt>Owners</dt><dd className="font-medium text-foreground">{query.data.owners} of at most 3</dd></div>
          <div className="flex gap-1.5"><dt>Active owners with two-step verification</dt><dd className="font-medium text-foreground">{query.data.usable_owners}</dd></div>
        </dl>
        {me.staffManage !== true && <p className="text-sm text-muted-foreground">You can view this list. Only an instance owner can change it.</p>}
        {me.staffManage === true && !me.userRead && <p className="text-sm text-muted-foreground">Adding someone needs access to Users.</p>}
        {truncated && me.staffManage === true && <p id={hint} className="text-sm text-muted-foreground">Adding is off while only the first 200 are shown: someone you pick may already hold a role.</p>}
        {/* Kept through a refresh with its draft; RoleForm disables saving until the read settles. */}
        {adding && me.staffManage === true && <div className="rounded-lg border bg-card p-4 text-sm"><p className="font-medium [overflow-wrap:anywhere]">{adding.name}</p><p className="mb-3 text-muted-foreground [overflow-wrap:anywhere]">{adding.email}</p>
          <RoleForm key={adding.id} member={{ id: adding.id, name: adding.name, email: adding.email ?? "", roles: [], suspended: !!adding.suspended }} owners={query.data.owners} canWrite={canWrite} onDone={() => setAdding(undefined)} /></div>}
        {query.data.items.length ? <ul aria-label="Instance admins" className="divide-y rounded-lg border bg-card">
          {query.data.items.map((m) => <StaffRow key={m.id} member={m} owners={query.data.owners} canWrite={canWrite} self={m.id === me.user.id} />)}
        </ul> : <EmptyState
          icon={UserCog}
          title="No instance admins yet"
          description="Give someone a role here; it decides what they can view or change."
          action={addButton
            || <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
        />}
        {query.data.more && <p className="text-sm text-muted-foreground">Showing the first 200.</p>}
      </>}</QueryState></AccessRequests>}
  </>
}

function StaffRow({ member, owners, canWrite, self }: { member: Member; owners: number; canWrite: boolean; self: boolean }) {
  const [editing, setEditing] = useState(false)
  const hint = useId()
  return <li className="space-y-2 px-4 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{member.name}{self && <span className="font-normal text-muted-foreground"> (you)</span>}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{member.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {member.suspended && <Badge variant="destructive">Suspended</Badge>}
        {member.roles.map((r) => <Badge key={r} variant={r === "platform_owner" ? "default" : "outline"}>{INSTANCE_ROLE[r] ?? r}</Badge>)}
        {canWrite && !editing && <Button size="sm" variant="outline" aria-describedby={self ? hint : undefined} onClick={() => setEditing(true)}>{self ? "Remove my roles" : "Change roles"}</Button>}
      </div>
    </div>
    {canWrite && self && <p id={hint} className="text-xs text-muted-foreground">You can remove your own roles, not add one. Ask another instance owner to add one.</p>}
    {editing && <RoleForm member={member} owners={owners} canWrite={canWrite} self={self} onDone={() => setEditing(false)} />}
  </li>
}

/** Pick the roles, ask the server whether the change is allowed (no code spent), then confirm with a step-up code.
 *  A refusal about the change itself keeps the form and the draft, even one found only after the code; step-up,
 *  authority and throttle refusals stay in the confirm dialog. While the staff list refreshes (`canWrite` false) the
 *  draft stays but neither Save nor the confirm dialog can submit. Adding an owner
 *  while two exist becomes an elevation request (AUTH-47) instead: the same form. */
function RoleForm({ member, owners, canWrite, self = false, onDone }: { member: Member; owners: number; canWrite: boolean; self?: boolean; onDone: () => void }) {
  const me = useMe()
  const cache = useQueryClient()
  const refreshMe = useAtomRefresh(meAtom)
  // A self-removal can drop staff management; refresh Me too so the controls match the server.
  const settled = async () => { await cache.invalidateQueries({ queryKey: ["staff"] }); if (self) refreshMe(); onDone() }
  const [roles, setRoles] = useState(member.roles.filter((r) => r in INSTANCE_ROLE && r !== "platform_developer"))
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [action, setAction] = useState<UserAction>()
  const hint = useId()
  const url = `/v1/engine/staff/${encodeURIComponent(member.id)}`
  const ordered = ROLES.filter((r) => roles.includes(r))
  const added = ordered.filter((r) => !member.roles.includes(r))
  const removed = member.roles.filter((r) => r in INSTANCE_ROLE && r !== "platform_developer" && !roles.includes(r))
  const requestMode = owners >= 2 && added.includes("platform_owner") && me.elevationRequest === true
  const requestApproval = () => {
    if (added.length > 1) { setError("Request an owner addition on its own; other roles need their own change."); return }
    // A request only grants roles; a removal is its own direct change. Refuse a draft that means both.
    if (removed.length) { setError("Requesting approval only adds roles. To remove a role too, save the removal on its own first."); return }
    setError("")
    setAction({
      title: `Request access for ${member.name}`,
      description: `Asks for ${INSTANCE_ROLE.platform_owner}. Another active owner must approve it.`,
      url: "/v1/engine/elevation-requests", method: "POST", fields: { user_id: member.id, roles: added },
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
        setAction({ title: `Change instance roles for ${member.name}`, url, method: "PATCH", fields: { roles: ordered },
          description: ordered.length ? `New roles: ${ordered.map((r) => INSTANCE_ROLE[r]).join(", ")}.` : "Removes every role this page manages.",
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
      <legend className="text-sm font-medium">Instance roles</legend>
      <div className="grid gap-2">
        {ROLES.map((r) => {
          const label = INSTANCE_ROLE[r]!
          const descId = `${hint}-${r}`
          return <label key={r} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 text-sm touch:min-h-11">
            <Checkbox className="mt-0.5" aria-label={label} aria-describedby={descId} checked={roles.includes(r)} disabled={self && !member.roles.includes(r)} onCheckedChange={(v) => { setError(""); setRoles((x) => v === true ? [...x, r] : x.filter((y) => y !== r)) }} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium leading-5">{label}</span>
              <span id={descId} className="text-xs leading-snug text-muted-foreground">{DESCRIPTION[r]}</span>
            </span>
          </label>
        })}
      </div>
      <p id={hint} className="text-xs text-muted-foreground">
        {owners >= 2 ? "Instance owner and Security manager can’t be held together while there are two or more owners. " : ""}{requestMode
          ? "Adding an instance owner needs another owner’s approval, so this sends a request."
          : "Changes ask for a code from your authenticator app or email."}
      </p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!canWrite && <p id={`${hint}-wait`} role="status" className="text-sm text-muted-foreground">Checking the current list before you can save…</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={!canWrite} aria-describedby={canWrite ? undefined : `${hint}-wait`}>{busy ? "Checking…" : requestMode ? "Request approval" : "Save roles"}</Button>
      </div>
    </fieldset>
  </form></>
}

/** Every user of this installation, to pick from. Listed at once, searched on the server, 50 at a time. `ready` once the staff
 *  list was read again: saving replaces someone's roles, so nobody who got one meanwhile may be picked as if they had none. */
function PickUser({ staff, ready, close, onPick }: { staff: Member[]; ready: boolean; close: () => void; onPick: (row: Row) => void }) {
  const [q, setQ] = useState("")
  const term = q.trim()
  const query = useInfiniteQuery({ queryKey: ["directory", "users", "staff-add", term], retry: false, initialPageParam: "",
    queryFn: ({ signal, pageParam }) => json<{ items: Row[]; next: string | null }>(`${path("users")}?${new URLSearchParams({ q: term, after: pageParam })}`, { signal }),
    getNextPageParam: (last) => last.next ?? undefined })
  const users = query.data?.pages.flatMap((p) => p.items) ?? []
  return <Dialog open onOpenChange={(open) => { if (!open) close() }}><DialogContent className="sm:max-w-lg">
    <DialogHeader>
      <DialogTitle>Add instance admin</DialogTitle>
      <DialogDescription>Pick any user, then choose their roles. Someone without an account is added under Users first.</DialogDescription>
    </DialogHeader>
    <Input type="search" aria-label="Search users" placeholder="Search name or email" maxLength={100} value={q} onChange={(e) => setQ(e.target.value)} />
    <div className="h-[50svh] space-y-3 overflow-y-auto">
      {query.isPending ? <p role="status" className="text-sm">Loading users…</p>
        : !users.length && !query.isError ? <p role="status" className="text-sm text-muted-foreground">No users match.</p>
        : <ul aria-label="Users" className="divide-y rounded-lg border bg-card">{users.map((u) => {
            const why = staff.some((m) => m.id === u.id) ? "Already an instance admin" : u.suspended ? "Suspended" : undefined
            return <li key={u.id} className="flex min-h-12 items-center justify-between gap-3 px-4 py-2 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="block font-medium">{u.name}</span><span className="text-muted-foreground">{u.email}</span></span>
              {why ? <span className="shrink-0 text-xs text-muted-foreground">{why}</span>
                : <Button size="sm" variant="outline" disabled={!ready} aria-label={`Add ${u.name}`} onClick={() => onPick(u)}>Add</Button>}
            </li>
          })}</ul>}
      {query.isError && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm"><span>{query.error.message}</span>
        <Button variant="outline" size="sm" onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>Retry</Button></div>}
      {query.hasNextPage && !query.isError && <Button variant="secondary" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? "Loading…" : "Load more"}</Button>}
    </div>
  </DialogContent></Dialog>
}
