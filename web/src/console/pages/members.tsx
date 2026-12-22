import { useId, useState, type FormEvent } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { Plus, Users } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { toast } from "@/components/ui/toast"
import { useIsMobile } from "@/hooks/use-mobile"
import { BUILTIN, fromMap, meAtom } from "../data"
import { ApiError, json, membersSource, orgMembersQuery, orgRolesQuery, path, rolesSource, useRefreshAccess, type OrgMember, type OrgRole } from "../directory-data"
import { QueryState } from "../components/query-state"
import { ConfirmButton } from "../confirm"
import { isOrgAdmin, PageHeader, useMe } from "../shell"

const membersPath = (orgId: string, member?: string) => `${path("orgs", orgId)}/members${member ? `/${encodeURIComponent(member)}` : ""}`
const tokens = (role: string) => role.split(",")
const isOwner = (role: string) => tokens(role).includes("owner")
const isStaff = (role: string) => tokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const memberName = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const touch = "max-md:min-h-11 max-md:h-11 pointer-coarse:min-h-11 pointer-coarse:h-11"

// Tenant roles only. Platform roles are never offered here (CONTRACT §3.6).
const BUILTIN_ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: "Full organization access up to the permission ceiling",
  admin: "Manages members, roles and invitations; all app permissions within the ceiling",
  member: "Organization member; no app permissions on its own",
}

function customRoleCounts(roles: OrgRole[]) {
  const counts = new Map<string, number>()
  for (const r of roles) if (r.permission) counts.set(r.role, fromMap(r.permission).filter((p) => !BUILTIN.has(p.split(":")[0]!)).length)
  return counts
}

function describeRole(role: string, counts: ReadonlyMap<string, number>): string | undefined {
  if (Object.hasOwn(BUILTIN_ROLE_DESCRIPTIONS, role)) return BUILTIN_ROLE_DESCRIPTIONS[role]
  const count = counts.get(role)
  if (count === undefined) return undefined
  return count === 1 ? "1 permission" : `${count} permissions`
}

// Returned directly inside SelectContent so @ui-sdk's label scanner reads value/label before the popup opens.
function roleOption(role: string, description: string | undefined, descId: string) {
  return (
    <SelectItem
      key={role}
      value={role}
      label={role}
      aria-label={role}
      aria-describedby={description ? descId : undefined}
      className="items-start py-2"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span className="truncate font-medium" title={role}>{role}</span>
        {description && (
          <span id={descId} className="text-xs leading-snug font-normal whitespace-normal text-muted-foreground">
            {description}
          </span>
        )}
      </span>
    </SelectItem>
  )
}

function AddMemberDialog({ orgId, roles, roleCounts, checking, close, added }: {
  orgId: string; checking: boolean; roles: string[]; roleCounts: ReadonlyMap<string, number>; close: () => void; added: () => Promise<unknown>
}) {
  const emailId = useId(), roleId = useId(), helpId = useId(), roleListId = useId()
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choices = [...new Set(["member", "admin", ...roles.filter((r) => r !== "owner" && !r.startsWith("platform_"))])]
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await json(membersPath(orgId), { method: "POST", body: JSON.stringify({ email: email.trim(), role }) })
      toast.success("Member added")
      await added()
      close()
    } catch (e) {
      setError(e instanceof ApiError && e.code === "invalid_request" ? "Enter a valid email address." : e instanceof Error ? e.message : "Could not add the member.")
    } finally {
      setBusy(false)
    }
  }
  return <DialogContent className="sm:max-w-md">
    <DialogHeader>
      <DialogTitle>Add member</DialogTitle>
      <DialogDescription>Add someone who already has a user account. Their organization role applies at their next token refresh.</DialogDescription>
    </DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2">
        <Label htmlFor={emailId}>Email</Label>
        <Input id={emailId} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254}
          autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={helpId} className={touch} />
        <p id={helpId} className="text-xs text-muted-foreground">Use the email address on their existing account. It is not stored in the audit log.</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={roleId}>Role</Label>
        <Select value={role} onValueChange={setRole}>
          <SelectTrigger id={roleId} title={role} className={`w-full min-w-0 ${touch}`}><SelectValue className="block min-w-0 truncate" /></SelectTrigger>
          <SelectContent className="w-(--anchor-width) max-w-[calc(100vw-2rem)]">
            {choices.map((r, i) => roleOption(r, describeRole(r, roleCounts), `${roleListId}-${i}`))}
          </SelectContent>
        </Select>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" className={touch} disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" className={touch} disabled={busy || checking || !email.trim()}>{busy ? "Adding…" : "Add member"}</Button>
      </DialogFooter>
    </form>
  </DialogContent>
}

/** `admin` is an owner or admin of this organization; otherwise an editor is a platform operator, whose changes go through
 *  the engine and never reach owners. `showSince` is off where the join date is not known. */
function MemberRow({ orgId, member, roleNames, roleCounts, admin, checking, canEdit, canSetRole, canRemove, self, showSince, mobile, refresh }: {
  orgId: string; member: OrgMember; roleNames: string[]; roleCounts: ReadonlyMap<string, number>; admin: boolean; checking: boolean; canEdit: boolean; canSetRole: boolean; canRemove: boolean; self: boolean; showSince: boolean; mobile: boolean; refresh: () => Promise<unknown>
}) {
  const roleListId = useId()
  const [error, setError] = useState<string | null>(null)
  const roles = [...new Set([member.role, ...roleNames])]
  const setRole = async (role: string) => {
    if (role === member.role) return
    setError(null)
    try {
      await (admin
        ? json("/api/auth/organization/update-member-role", { method: "POST", body: JSON.stringify({ memberId: member.id, role, organizationId: orgId }) })
        : json(membersPath(orgId, member.id), { method: "PATCH", body: JSON.stringify({ role }) }))
      toast.success(`Role updated to ${role}`)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the role.")
    }
  }
  const remove = async () => {
    setError(null)
    try {
      await json(membersPath(orgId, member.id), { method: "DELETE" })
      toast.success(`${memberName(member)} removed`)
      await refresh()
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? "That membership no longer exists." : e instanceof Error ? e.message : "Could not remove the member.")
    }
  }
  const removeButton = canRemove && <ConfirmButton mode="hold" label="Remove" variant="ghost" size="sm" disabled={checking}
    description={`Remove ${memberName(member)} from this organization. This does not delete their account.`}
    className={touch} aria-label={`Remove ${memberName(member)}`} onConfirm={remove} />
  const roleControl = canSetRole || (canEdit && self)
    ? <Select value={member.role} onValueChange={setRole} disabled={self || checking}>
        <SelectTrigger className={`w-full min-w-0 ${touch}`} title={member.role} aria-label={`Role of ${member.user.email ?? memberName(member)}`} disabled={self}>
          <SelectValue className="block min-w-0 truncate" />
        </SelectTrigger>
        <SelectContent className="w-80 max-w-[calc(100vw-2rem)]">
          {roles.map((r, i) => roleOption(r, describeRole(r, roleCounts), `${roleListId}-${i}`))}
        </SelectContent>
      </Select>
    : <span className={mobile ? "block text-sm text-muted-foreground [overflow-wrap:anywhere]" : "block truncate"} title={member.role}>{member.role}</span>
  return <>
    {mobile ? (
      <TableRow>
        <TableCell className="px-4 py-3 whitespace-normal">
          <div className="min-w-0 space-y-2">
            <div className="min-w-0">
              <div className="font-medium [overflow-wrap:anywhere]">{memberName(member)}{self && <span className="text-muted-foreground"> (you)</span>}</div>
              {member.user.email && member.user.name && <div className="min-w-0 break-all sm:truncate text-xs text-muted-foreground" title={member.user.email}>{member.user.email}</div>}
            </div>
            <div>{roleControl}</div>
            {removeButton && <div className="-ml-3">{removeButton}</div>}
          </div>
        </TableCell>
      </TableRow>
    ) : (
      <TableRow>
        <TableCell className="px-4 whitespace-normal">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar className="size-8 shrink-0"><AvatarFallback className="bg-accent text-xs text-accent-foreground">{memberName(member).slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium" title={memberName(member)}>{memberName(member)}{self && <span className="text-muted-foreground"> (you)</span>}</div>
              {member.user.email && member.user.name && <div className="truncate text-xs text-muted-foreground" title={member.user.email}>{member.user.email}</div>}
            </div>
          </div>
        </TableCell>
        <TableCell>{roleControl}</TableCell>
        {showSince && <TableCell className="max-lg:hidden text-muted-foreground">{member.createdAt && new Date(member.createdAt).toLocaleDateString()}</TableCell>}
        {canEdit && <TableCell className="pr-4 text-right">{removeButton}</TableCell>}
      </TableRow>
    )}
    {error && <TableRow>
      <TableCell colSpan={mobile ? 1 : 2 + Number(showSince) + Number(canEdit)} className="px-4 pt-0 whitespace-normal">
        <p role="alert" className="text-sm text-destructive">{error}</p>
      </TableCell>
    </TableRow>}
  </>
}

export function Members({ orgId }: { orgId: string }) {
  const me = useMe()
  const refresh = useRefreshAccess()
  const meWaiting = useAtomValue(meAtom).waiting
  const [addOpen, setAddOpen] = useState(false)
  const mobile = useIsMobile()
  const org = me.orgs.find((o) => o.id === orgId)
  const myRole = org?.role ?? ""
  const pinned = org?.pinned === true
  const admin = !pinned && isOrgAdmin(myRole)
  const query = useQuery(orgMembersQuery(me, orgId))
  const readable = membersSource(me, orgId) !== undefined
  const mayEdit = !pinned && (admin || me.orgManage === true)
  // Undefined until known: a member reads it from their own entry, an operator from the directory answer.
  const active = org ? org.eligible === true : query.isError ? undefined : query.data?.eligible
  // Being read again after a change: what is offered stays in place, but off.
  const unknown = !org && !query.isError && !!query.data && active === undefined
  const checking = meWaiting || unknown
  const canEdit = mayEdit && (active === true || unknown)
  // The server takes an add from an operator who may not read the list, so that person still gets the button.
  const canAdd = canEdit || (mayEdit && !readable)
  // Only editors pick roles, and not every editor may list them: the member list never waits on this read.
  const rolesReadable = rolesSource(me, orgId) !== undefined
  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: canEdit && rolesReadable })

  const roleCounts = customRoleCounts(roles.data ?? [])
  const roleNames = [...new Set([...(isOwner(myRole) ? ["owner"] : []), "admin", "member", ...(roles.data ?? []).map((r) => r.role)])]
  const members = query.data?.items ?? []
  const showSince = members.some((m) => m.createdAt)
  const soleOwner = query.data?.more === false && members.filter((m) => isOwner(m.role)).length === 1
  // The same limits as the server's: only an owner changes an owner's role, the last owner stays, platform staff rows are
  // not removed here, and an operator touches neither owners nor staff.
  const rights = (m: OrgMember) => {
    const other = canEdit && m.user.id !== me.user.id
    return {
      canSetRole: other && (admin ? isOwner(myRole) || !isOwner(m.role) : !isOwner(m.role) && !isStaff(m.role)),
      canRemove: other && !isStaff(m.role) && (admin ? !(soleOwner && isOwner(m.role)) : !isOwner(m.role)),
    }
  }
  const addButton = <Button className={touch} disabled={checking} onClick={() => setAddOpen(true)}><Plus aria-hidden />Add member</Button>
  return (
    <div className="grid gap-4">
      <PageHeader title="Members" description={checking ? "Checking your access…" : "People in this organization and their roles."} actions={canAdd && (members.length > 0 || !readable) && addButton} />
      {canAdd && addOpen && (
        <Dialog open onOpenChange={(open) => { if (!open) setAddOpen(false) }}>
          <AddMemberDialog orgId={orgId} roles={roleNames} roleCounts={roleCounts} checking={checking} close={() => setAddOpen(false)} added={refresh} />
        </Dialog>
      )}
      {myRole && <p className="text-sm text-muted-foreground">Your organization role: <span className="capitalize">{myRole.split(",").map((role) => role.replaceAll("_", " ")).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ")}</span></p>}
      {mayEdit && active === false && <p role="status" className="text-sm text-muted-foreground">This organization is not active, so its members can’t be changed.</p>}
      {canAdd && !rolesReadable && <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s custom roles, so only built-in roles are offered.</p>}
      {!readable ? <EmptyState icon={Users} title="You can’t see this organization’s members" description={canAdd
        ? "Your access lets you add someone while the organization is active, but not read its member list or status."
        : "The member list is for the organization’s members and for platform staff who can read organizations."} />
      : <QueryState pending={query.isPending} pendingLabel="Loading members" error={query.error} errorTitle="Could not load members"
        onRetry={() => void query.refetch()} retrying={query.isFetching}>
        {roles.isError && <p role="alert" className="text-sm text-destructive">Could not load this organization’s custom roles, so only built-in roles are offered. {roles.error.message}</p>}
        {members.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No members yet"
            description="Add someone with an existing account so their sign-in tokens include this organization's roles and permissions."
            action={canEdit
              ? addButton
              : pinned && me.platformRead
                ? <Button asChild variant="outline" className={touch}><Link to="/system/staff">{me.staffManage === true ? "Manage platform staff" : "View platform staff"}</Link></Button>
                : undefined}
          />
        ) : (
          <Card className="py-0">
            <CardContent className="px-0">
              <Table className="table-fixed">
                <TableHeader>
                  <TableRow>
                    {mobile ? (
                      <TableHead className="px-4">Member</TableHead>
                    ) : (
                      <>
                        <TableHead className="px-4">Member</TableHead>
                        <TableHead className="w-44 lg:w-52">Role</TableHead>
                        {showSince && <TableHead className="max-lg:hidden lg:w-28">Since</TableHead>}
                        {canEdit && <TableHead className="w-28 pr-4 text-right"><span className="sr-only">Actions</span></TableHead>}
                      </>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((m) => <MemberRow key={m.id} orgId={orgId} member={m} roleNames={roleNames} roleCounts={roleCounts} admin={admin} checking={checking} canEdit={canEdit} {...rights(m)} self={m.user.id === me.user.id} showSince={showSince} mobile={mobile} refresh={() => refresh(false)} />)}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        )}
        {query.data?.more && <p className="text-sm text-muted-foreground">Showing the first 100.</p>}
      </QueryState>}
    </div>
  )
}
