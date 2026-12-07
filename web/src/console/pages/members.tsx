import { useId, useState, type FormEvent } from "react"
import { Link } from "@tanstack/react-router"
import { AsyncResult } from "effect/reactivity"
import { Effect } from "effect"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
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
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { useIsMobile } from "@/hooks/use-mobile"
import { BUILTIN, ba, fromMap, orgAtom, rolesAtom, type OrgRole } from "../data"
import { ConfirmButton } from "../confirm"
import { isOrgAdmin, PageHeader, useMe } from "../shell"

type Member = {
  id: string
  role: string
  createdAt: string
  user: { id: string; name?: string; email?: string }
}

class MemberRequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`Member request failed (${status})`) }
}

async function memberRequest(path: string, options: RequestInit) {
  const res = await fetch(path, { ...options, cache: "no-store", redirect: "error", headers: {
    accept: "application/json", ...(options.body === undefined ? {} : { "content-type": "application/json" }), ...options.headers,
  } })
  if (!res.ok) {
    const problem = await res.json().catch(() => null) as { code?: unknown } | null
    throw new MemberRequestError(res.status, typeof problem?.code === "string" ? problem.code : "")
  }
  return res.json().catch(() => null)
}

function requestMessage(error: unknown, action: "add" | "remove") {
  if (error instanceof MemberRequestError) {
    if (error.code === "user_not_found") return "No user account exists for that email address. Ask an administrator to create one first."
    if (error.code === "member_exists") return "That user is already a member of this organization."
    if (error.code === "last_owner") return "The last owner cannot be removed. Make another member an owner first."
    if (error.code === "inactive_org") return "This organization is not active."
    if (error.code === "protected_member") return "This membership is protected."
    if (error.status === 401 || error.status === 403) return "You no longer have permission for this action."
    if (error.status === 400) return action === "add" ? "Enter a valid email address." : "The request is not valid."
    if (error.status === 404) return action === "remove" ? "That membership no longer exists." : "The requested resource was not found."
    if (error.status === 409) return "This change conflicts with the current state."
  }
  return action === "add" ? "Could not add the member." : "Could not remove the member."
}

const memberName = (m: Member) => m.user.name || m.user.email || "Unnamed user"
const touch = "max-md:min-h-11 max-md:h-11 pointer-coarse:min-h-11 pointer-coarse:h-11"

// Tenant roles only. Platform roles are never offered here (CONTRACT §3.6).
const BUILTIN_ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: "Full organization access up to the permission ceiling",
  admin: "Manages members, roles and invitations; all app permissions within the ceiling",
  member: "Organization member; no app permissions on its own",
}

function customRoleCounts(roles: OrgRole[]) {
  const counts = new Map<string, number>()
  for (const r of roles) {
    const map = r.permission && typeof r.permission === "object" ? r.permission : {}
    const count = fromMap(map).filter((p) => !BUILTIN.has(p.split(":")[0]!)).length
    counts.set(r.role, count)
  }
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

function AddMemberDialog({ orgId, roles, roleCounts, close, added }: {
  orgId: string; roles: string[]; roleCounts: ReadonlyMap<string, number>; close: () => void; added: () => void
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
      await memberRequest(`/v1/engine/orgs/${encodeURIComponent(orgId)}/members`, {
        method: "POST", body: JSON.stringify({ email: email.trim(), role }),
      })
      toast.success("Member added")
      added()
      close()
    } catch (e) {
      setError(requestMessage(e, "add"))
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
        <Button type="submit" className={touch} disabled={busy || !email.trim()}>{busy ? "Adding…" : "Add member"}</Button>
      </DialogFooter>
    </form>
  </DialogContent>
}

function MemberRow({ orgId, member, roleNames, roleCounts, canEdit, self, mobile, refresh }: {
  orgId: string; member: Member; roleNames: string[]; roleCounts: ReadonlyMap<string, number>; canEdit: boolean; self: boolean; mobile: boolean; refresh: () => void
}) {
  const roleListId = useId()
  const [removeError, setRemoveError] = useState<string | null>(null)
  const roles = [...new Set([member.role, ...roleNames])]
  const setRole = async (role: string) => {
    if (role === member.role) return
    try {
      await Effect.runPromise(ba(`/organization/update-member-role`, { memberId: member.id, role, organizationId: orgId }))
      toast.success(`Role updated to ${role}`)
      refresh()
    } catch {
      toast.error("Could not update role")
    }
  }
  const remove = async () => {
    setRemoveError(null)
    try {
      await memberRequest(`/v1/engine/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(member.id)}`, { method: "DELETE" })
      toast.success(`${memberName(member)} removed`)
      refresh()
    } catch (e) {
      setRemoveError(requestMessage(e, "remove"))
    }
  }
  const removeButton = !self && <ConfirmButton mode="hold" label="Remove" variant="ghost" size="sm"
    description={`Remove ${memberName(member)} from this organization. This does not delete their account.`}
    className={touch} aria-label={`Remove ${memberName(member)}`} onConfirm={remove} />
  const roleControl = canEdit
    ? <Select value={member.role} onValueChange={setRole}>
        <SelectTrigger className={`w-full min-w-0 ${touch}`} title={member.role} aria-label={`Role of ${member.user.email ?? memberName(member)}`} disabled={!canEdit || self}>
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
            {canEdit && removeButton && <div className="-ml-3">{removeButton}</div>}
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
        <TableCell className="max-lg:hidden text-muted-foreground">{new Date(member.createdAt).toLocaleDateString()}</TableCell>
        {canEdit && <TableCell className="pr-4 text-right">{removeButton}</TableCell>}
      </TableRow>
    )}
    {removeError && <TableRow>
      <TableCell colSpan={mobile ? 1 : canEdit ? 4 : 3} className="px-4 pt-0 whitespace-normal">
        <p role="alert" className="text-sm text-destructive">{removeError}</p>
      </TableCell>
    </TableRow>}
  </>
}

export function Members({ orgId }: { orgId: string }) {
  const me = useMe()
  const { user } = me
  const orgResult = useAtomValue(orgAtom(orgId))
  const rolesResult = useAtomValue(rolesAtom(orgId))
  const refresh = useAtomRefresh(orgAtom(orgId))
  const [addOpen, setAddOpen] = useState(false)
  const mobile = useIsMobile()

  if (!AsyncResult.isSuccess(orgResult) || !AsyncResult.isSuccess(rolesResult)) {
    return <div className="grid gap-4">
      <PageHeader title="Members" description="People in this organization and their roles." />
      {AsyncResult.isFailure(orgResult) || AsyncResult.isFailure(rolesResult)
        ? <p role="alert" className="text-sm text-destructive">Could not load members.</p>
        : <Card className="py-0"><CardContent className="grid gap-3 px-4 py-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</CardContent></Card>}
    </div>
  }
  const org = orgResult.value as { members?: Member[] }
  const customRoles = rolesResult.value as OrgRole[]
  const roleCounts = customRoleCounts(customRoles)
  const roleNames = [...new Set(["owner", "admin", "member", ...customRoles.map((r) => r.role)])]
  const members = org.members ?? []
  const myRole = me.orgs.find((o) => o.id === orgId)?.role ?? ""
  const pinned = me.orgs.find((o) => o.id === orgId)?.pinned === true
  const canEdit = !pinned && (me.orgManage === true || isOrgAdmin(myRole))
  return (
    <div className="grid gap-4">
      <PageHeader title="Members" description="People in this organization and their roles." actions={canEdit && members.length > 0 && (
        <Button className={touch} onClick={() => setAddOpen(true)}><Plus aria-hidden />Add member</Button>
      )} />
      {canEdit && addOpen && (
        <Dialog open onOpenChange={(open) => { if (!open) setAddOpen(false) }}>
          <AddMemberDialog orgId={orgId} roles={roleNames} roleCounts={roleCounts} close={() => setAddOpen(false)} added={refresh} />
        </Dialog>
      )}
      {myRole && <p className="text-sm text-muted-foreground">Your organization role: <span className="capitalize">{myRole.split(",").map((role) => role.replaceAll("_", " ")).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ")}</span></p>}
      {members.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No members yet"
          description="Add someone with an existing account so their sign-in tokens include this organization's roles and permissions."
          action={canEdit
            ? <Button className={touch} onClick={() => setAddOpen(true)}><Plus aria-hidden />Add member</Button>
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
                      <TableHead className="max-lg:hidden lg:w-28">Since</TableHead>
                      {canEdit && <TableHead className="w-28 pr-4 text-right"><span className="sr-only">Actions</span></TableHead>}
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => <MemberRow key={m.id} orgId={orgId} member={m} roleNames={roleNames} roleCounts={roleCounts} canEdit={canEdit} self={m.user.id === user?.id} mobile={mobile} refresh={refresh} />)}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
