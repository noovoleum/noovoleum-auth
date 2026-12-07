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
import { orgAtom, rolesAtom, ba } from "../data"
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
const touch = "max-md:h-11 pointer-coarse:h-11"

function AddMemberDialog({ orgId, roles, close, added }: { orgId: string; roles: string[]; close: () => void; added: () => void }) {
  const emailId = useId(), roleId = useId(), helpId = useId()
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
          <SelectTrigger id={roleId} className={`w-full ${touch}`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {choices.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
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

function MemberRow({ orgId, member, roleNames, canEdit, self, mobile, refresh }: {
  orgId: string; member: Member; roleNames: string[]; canEdit: boolean; self: boolean; mobile: boolean; refresh: () => void
}) {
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
  return <>
    <TableRow>
      <TableCell className="px-4 whitespace-normal">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar className="size-8 shrink-0 max-md:hidden"><AvatarFallback className="bg-accent text-xs text-accent-foreground">{memberName(member).slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
          <div className="min-w-0">
            <div className="truncate font-medium max-md:whitespace-normal max-md:break-words">{memberName(member)}{self && <span className="text-muted-foreground"> (you)</span>}</div>
            {member.user.email && member.user.name && <div className="truncate text-xs text-muted-foreground max-md:hidden">{member.user.email}</div>}
            {mobile && canEdit && removeButton && <div className="mt-2">{removeButton}</div>}
          </div>
        </div>
      </TableCell>
      <TableCell>
        {canEdit
          ? <Select value={member.role} onValueChange={setRole}>
              <SelectTrigger className={`w-full max-w-40 ${touch}`} aria-label={`Role of ${member.user.email ?? memberName(member)}`} disabled={!canEdit || self}><SelectValue /></SelectTrigger>
              <SelectContent>
                {roles.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
          : member.role}
      </TableCell>
      <TableCell className="max-md:hidden text-muted-foreground">{new Date(member.createdAt).toLocaleDateString()}</TableCell>
      {canEdit && !mobile && <TableCell className="pr-4 text-right">{removeButton}</TableCell>}
    </TableRow>
    {removeError && <TableRow>
      <TableCell colSpan={canEdit ? 4 : 3} className="px-4 pt-0 whitespace-normal">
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
  const roleNames = [...new Set(["owner", "admin", "member", ...(rolesResult.value as { role: string }[]).map((r) => r.role)])]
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
          <AddMemberDialog orgId={orgId} roles={roleNames} close={() => setAddOpen(false)} added={refresh} />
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
                  <TableHead className="w-1/2 px-4 md:w-[42%]">Member</TableHead>
                  <TableHead className="w-1/2 md:w-[24%]">Role</TableHead>
                  <TableHead className="max-md:hidden">Since</TableHead>
                  {canEdit && !mobile && <TableHead className="w-28 pr-4 text-right"><span className="sr-only">Actions</span></TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => <MemberRow key={m.id} orgId={orgId} member={m} roleNames={roleNames} canEdit={canEdit} self={m.user.id === user?.id} mobile={mobile} refresh={refresh} />)}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
