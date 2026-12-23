import { useId, useState, type FormEvent } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { KeyRound, Plus, Users } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { toast } from "@/components/ui/toast"
import { useIsMobile } from "@/hooks/use-mobile"
import { BUILTIN, fromMap, meAtom } from "../data"
import { ApiError, appRolesQuery, changeMemberRoles, json, membersSource, orgMembersQuery, orgRolesQuery, path, rolesSource, useRefreshAccess, type AppRole, type OrgMember, type OrgRole } from "../directory-data"
import { AssignPicker, type PickItem } from "../components/assign-picker"
import { QueryState } from "../components/query-state"
import { ConfirmButton } from "../confirm"
import { isOrgAdmin, PageHeader, SectionHeader, useMe } from "../shell"

const membersPath = (orgId: string, member?: string) => `${path("orgs", orgId)}/members${member ? `/${encodeURIComponent(member)}` : ""}`
const tokens = (role: string) => role.split(",")
const isOwner = (role: string) => tokens(role).includes("owner")
const isStaff = (role: string) => tokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const memberName = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"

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

/** `roles` is null in the platform organization, which takes plain members only. */
function AddMemberDialog({ orgId, roles, roleCounts, checking, close, added }: {
  orgId: string; checking: boolean; roles: string[] | null; roleCounts: ReadonlyMap<string, number>; close: () => void; added: () => Promise<unknown>
}) {
  const emailId = useId(), roleId = useId(), helpId = useId(), roleListId = useId()
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choices = [...new Set(["member", "admin", ...(roles ?? []).filter((r) => r !== "owner" && !r.startsWith("platform_"))])]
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
      <DialogDescription>Add someone who already has a user account. {roles ? "Their organization role applies at their next token refresh." : "They can’t open any app until you give them an app role."}</DialogDescription>
    </DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <Field>
        <FieldLabel htmlFor={emailId}>Email</FieldLabel>
        <Input id={emailId} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254}
          autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={helpId} />
        <p id={helpId} className="text-xs text-muted-foreground">Use the email address on their existing account. It is not stored in the audit log.</p>
      </Field>
      {roles && <Field>
        <FieldLabel htmlFor={roleId}>Role</FieldLabel>
        <Select value={role} onValueChange={setRole}>
          <SelectTrigger id={roleId} title={role} className="w-full min-w-0"><SelectValue className="block min-w-0 truncate" /></SelectTrigger>
          <SelectContent className="w-(--anchor-width) max-w-[calc(100vw-2rem)]">
            {choices.map((r, i) => roleOption(r, describeRole(r, roleCounts), `${roleListId}-${i}`))}
          </SelectContent>
        </Select>
      </Field>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={busy || checking || !email.trim()}>{busy ? "Adding…" : "Add member"}</Button>
      </DialogFooter>
    </form>
  </DialogContent>
}

const STAFF_LABEL: Record<string, string> = { platform_owner: "Owner", platform_admin: "Admin", platform_security: "Security", platform_auditor: "Auditor", platform_support: "Support", platform_developer: "Developer" }

/** What someone holds. In the platform organization that is Auth roles, given on Platform staff, and app roles. `member` is
 *  membership itself, so it is named only when there is nothing else. */
function RoleBadges({ member, appRoles, pinned }: { member: OrgMember; appRoles: readonly AppRole[]; pinned: boolean }) {
  const held = tokens(member.role).filter((r) => r !== "member"), apps = appRoles.filter((r) => r.members.includes(member.id))
  if (!held.length && !apps.length) return <span className="text-sm text-muted-foreground">{pinned ? "No roles" : "member"}</span>
  return <ul aria-label={`Roles of ${memberName(member)}`} className="flex flex-wrap gap-1">
    {held.map((r) => <li key={r} className="min-w-0"><Badge variant="outline" className="max-w-full" title={r}><span className="truncate">{pinned && Object.hasOwn(STAFF_LABEL, r) ? `Auth ${STAFF_LABEL[r]}` : r}</span></Badge></li>)}
    {apps.map((r) => <li key={r.id} className="min-w-0"><Badge variant="secondary" className="max-w-full" title={r.name}><span className="truncate">{r.name}</span></Badge></li>)}
  </ul>
}

/** `showSince` is off where the join date is not known. */
function MemberRow({ orgId, member, appRoles, pinned, checking, canEdit, canSetRole, canRemove, self, showSince, mobile, refresh }: {
  orgId: string; member: OrgMember; appRoles: readonly AppRole[]; pinned: boolean; checking: boolean; canEdit: boolean; canSetRole: boolean; canRemove: boolean; self: boolean; showSince: boolean; mobile: boolean; refresh: () => Promise<unknown>
}) {
  const [error, setError] = useState<string | null>(null)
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
  const who = <div className="min-w-0 flex-1">
    <div className={mobile ? "font-medium [overflow-wrap:anywhere]" : "truncate font-medium"} title={memberName(member)}>{memberName(member)}{self && <span className="text-muted-foreground"> (you)</span>}</div>
    {member.user.email && member.user.name && <div className={`text-xs text-muted-foreground ${mobile ? "break-all" : "truncate"}`} title={member.user.email}>{member.user.email}</div>}
  </div>
  const label = `Edit roles of ${memberName(member)}`
  const actions = <>
    {canSetRole && (checking
      ? <Button variant="outline" size="sm" disabled aria-label={label}>Edit roles</Button>
      : <Button asChild variant="outline" size="sm"><Link to="/orgs/$orgId/members/$memberId" params={{ orgId, memberId: member.id }} aria-label={label}>Edit roles</Link></Button>)}
    {canRemove && <ConfirmButton mode="hold" label="Remove" variant="ghost" size="sm" disabled={checking}
      description={`Remove ${memberName(member)} from this organization. This does not delete their account.`}
      aria-label={`Remove ${memberName(member)}`} onConfirm={remove} />}
  </>
  const roles = <RoleBadges member={member} appRoles={appRoles} pinned={pinned} />
  return <>
    {mobile ? (
      <TableRow>
        <TableCell className="px-4 py-3 whitespace-normal">
          <div className="min-w-0 space-y-2">{who}{roles}{(canSetRole || canRemove) && <div className="flex flex-wrap gap-2">{actions}</div>}</div>
        </TableCell>
      </TableRow>
    ) : (
      <TableRow>
        <TableCell className="whitespace-normal">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar className="size-8 shrink-0"><AvatarFallback className="bg-accent text-xs text-accent-foreground">{memberName(member).slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
            {who}
          </div>
        </TableCell>
        <TableCell className="whitespace-normal">{roles}</TableCell>
        {showSince && <TableCell className="max-lg:hidden text-muted-foreground">{member.createdAt && new Date(member.createdAt).toLocaleDateString()}</TableCell>}
        {canEdit && <TableCell><div className="flex justify-end gap-1">{actions}</div></TableCell>}
      </TableRow>
    )}
    {error && <TableRow>
      <TableCell colSpan={mobile ? 1 : 2 + Number(showSince) + Number(canEdit)} className="px-4 pt-0 whitespace-normal">
        <p role="alert" className="text-sm text-destructive">{error}</p>
      </TableCell>
    </TableRow>}
  </>
}

/** Who may change what here, for the list and for one person's page: the same limits as the server's. Only an owner changes or
 *  removes an owner, the last owner stays, nobody changes their own role, and an operator from outside touches neither owners nor staff.
 *  In the platform organization the roles given here are app roles, so anyone there can hold them, staff and yourself included. */
function useMembers(orgId: string) {
  const me = useMe()
  const meWaiting = useAtomValue(meAtom).waiting
  const org = me.orgs.find((o) => o.id === orgId)
  const myRole = org?.role ?? "", pinned = org?.pinned === true
  const admin = !pinned && isOrgAdmin(myRole)
  const query = useQuery(orgMembersQuery(me, orgId))
  const mayEdit = admin || me.orgManage === true
  // Undefined until known: a member reads it from their own entry, an operator from the directory answer.
  const active = org ? org.eligible === true : query.isError ? undefined : query.data?.eligible
  // Being read again after a change: what is offered stays in place, but off.
  const unknown = !org && !query.isError && !!query.data && active === undefined
  const canEdit = mayEdit && (active === true || unknown)
  const members = query.data?.items ?? []
  const soleOwner = query.data?.more === false && members.filter((m) => isOwner(m.role)).length === 1
  const appRoles = useQuery({ ...appRolesQuery(orgId, me.user.id), enabled: pinned && canEdit && me.orgManage === true })
  const rights = (m: OrgMember) => {
    const other = canEdit && m.user.id !== me.user.id
    return {
      canSetRole: pinned ? canEdit : other && !isStaff(m.role) && (isOwner(myRole) && admin || !isOwner(m.role)),
      canRemove: other && !isStaff(m.role) && (!isOwner(m.role) || (admin && isOwner(myRole) && !soleOwner)),
    }
  }
  return { me, org, myRole, pinned, query, members, mayEdit, active, canEdit, checking: meWaiting || unknown, appRoles, rights }
}

const appsOf = (permissions: readonly string[]) => [...new Set(permissions.map((p) => p.split(":")[0]!))]
const roleGroup = (permissions: readonly string[]) => { const apps = appsOf(permissions); return apps.length === 1 ? apps[0]!.charAt(0).toUpperCase() + apps[0]!.slice(1) : apps.length ? "Several apps" : "Other roles" }

/** One person's roles: search, tick, save. */
export function MemberRoles({ orgId, memberId }: { orgId: string; memberId: string }) {
  const refresh = useRefreshAccess()
  const { me, myRole, pinned, query, members, canEdit, checking, appRoles, rights } = useMembers(orgId)
  const custom = useQuery({ ...orgRolesQuery(me, orgId), enabled: canEdit && !pinned && rolesSource(me, orgId) !== undefined })
  const member = members.find((m) => m.id === memberId)
  const back = <Button asChild variant="outline"><Link to="/orgs/$orgId/members" params={{ orgId }}>All members</Link></Button>
  const held = new Set(!member ? [] : pinned ? (appRoles.data ?? []).filter((r) => r.members.includes(memberId)).map((r) => r.id) : tokens(member.role).filter((r) => r !== "member"))
  const counts = customRoleCounts(custom.data ?? [])
  const items: PickItem[] = pinned
    ? (appRoles.data ?? []).map((r) => ({ id: r.id, name: r.name, group: roleGroup(r.permissions), detail: r.permissions.join(", ") }))
    : [
        ...(isOwner(myRole) ? ["owner"] : []).concat("admin").map((r) => ({ id: r, name: r, group: "This organization", detail: BUILTIN_ROLE_DESCRIPTIONS[r] })),
        ...(custom.data ?? []).map((r) => {
          const permissions = fromMap(r.permission ?? {}).filter((p) => !BUILTIN.has(p.split(":")[0]!))
          return { id: r.role, name: r.role, group: r.permission ? roleGroup(permissions) : "Custom roles", detail: permissions.join(", ") || describeRole(r.role, counts) }
        }),
      ].sort((a, b) => Number(b.group === "This organization") - Number(a.group === "This organization") || a.group.localeCompare(b.group))
  // A role this person holds but the list could not name still has to show, or saving would look like losing it.
  for (const id of held) if (!items.some((i) => i.id === id)) items.push({ id, name: id, group: "Other roles" })
  const list = pinned ? appRoles : custom
  return <>
    <PageHeader title={member ? memberName(member) : "Member"} description={member?.user.email} actions={back} />
    <QueryState pending={query.isPending} pendingLabel="Loading this member" error={query.error} errorTitle="Could not load this member" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {!member ? <EmptyState icon={Users} title="This person isn’t in the list" description={query.data?.more ? "Only the first 100 members can be opened here." : "They may have been removed from this organization."} />
        : !rights(member).canSetRole ? <EmptyState icon={Users} title="You can’t change this person’s roles" description={member.user.id === me.user.id ? "Another administrator has to change your own roles." : "Your access doesn’t include it."} />
        : <section className="grid max-w-3xl grid-cols-1 gap-3" aria-label="Roles">
            <SectionHeader title={pinned ? "App roles" : "Roles"} description={pinned
              ? "Each one opens an app or a part of it. They never give access to run Auth."
              : "As many as they need. Changes apply at their next token refresh, within 5 minutes."} />
            {pinned && isStaff(member.role) && <p className="text-sm text-muted-foreground">Auth roles: {tokens(member.role).filter((r) => Object.hasOwn(STAFF_LABEL, r)).map((r) => STAFF_LABEL[r]).join(", ")}. These are changed on <Link className="underline underline-offset-4" to="/system/staff">Platform staff</Link>.</p>}
            {!pinned && custom.isError && <p role="alert" className="text-sm text-destructive">Could not load this organization’s custom roles, so only built-in roles are offered. {custom.error.message}</p>}
            {!pinned && rolesSource(me, orgId) === undefined && <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s custom roles, so only built-in roles are offered.</p>}
            <QueryState pending={list.isLoading} pendingLabel="Loading roles" error={pinned ? appRoles.error : null} errorTitle="Could not load the app roles" onRetry={() => void list.refetch()} retrying={list.isFetching}>
              {items.length === 0
                ? <EmptyState icon={KeyRound} title="No app roles yet" description="Create one first, for example “Warden user”." action={<Button asChild><Link to="/orgs/$orgId/roles" params={{ orgId }}>Go to Roles</Link></Button>} />
                : <AssignPicker noun={{ one: "role", many: "roles" }} items={items} held={held} disabled={checking}
                    save={async (add, remove) => {
                      await changeMemberRoles(orgId, memberId, add, remove)
                      toast.success(`Roles of ${memberName(member)} saved`)
                      await refresh()
                    }} />}
            </QueryState>
          </section>}
    </QueryState>
  </>
}

export function Members({ orgId }: { orgId: string }) {
  const refresh = useRefreshAccess()
  const [addOpen, setAddOpen] = useState(false)
  const [search, setSearch] = useState("")
  const mobile = useIsMobile()
  const { me, myRole, pinned, query, members, mayEdit, active, canEdit, checking, appRoles, rights } = useMembers(orgId)
  const readable = membersSource(me, orgId) !== undefined
  // The server takes an add from an operator who may not read the list, so that person still gets the button.
  const canAdd = canEdit || (mayEdit && !readable)
  // Only editors pick roles, and not every editor may list them: the member list never waits on this read.
  const rolesReadable = rolesSource(me, orgId) !== undefined
  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: canEdit && rolesReadable && !pinned })
  const roleCounts = customRoleCounts(roles.data ?? [])
  const roleNames = [...new Set([...(isOwner(myRole) ? ["owner"] : []), "admin", "member", ...(roles.data ?? []).map((r) => r.role)])]
  const showSince = members.some((m) => m.createdAt)
  const held = (m: OrgMember) => `${memberName(m)} ${m.user.email ?? ""} ${m.role} ${(appRoles.data ?? []).filter((r) => r.members.includes(m.id)).map((r) => r.name).join(" ")}`.toLowerCase()
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const found = members.filter((m) => words.every((w) => held(m).includes(w)))
  const addButton = <Button disabled={checking} onClick={() => setAddOpen(true)}><Plus aria-hidden />Add member</Button>
  return (
    <>
      <PageHeader title="Members" description={checking ? "Checking your access…" : "People in this organization and the roles they hold."} actions={canAdd && (members.length > 0 || !readable) && addButton} />
      {canAdd && addOpen && (
        <Dialog open onOpenChange={(open) => { if (!open) setAddOpen(false) }}>
          <AddMemberDialog orgId={orgId} roles={pinned ? null : roleNames} roleCounts={roleCounts} checking={checking} close={() => setAddOpen(false)} added={refresh} />
        </Dialog>
      )}
      {myRole && !pinned && <p className="text-sm text-muted-foreground">Your organization role: <span className="capitalize">{myRole.split(",").map((role) => role.replaceAll("_", " ")).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ")}</span></p>}
      {pinned && canEdit && <p className="text-sm text-muted-foreground">Add staff here, then give them app roles with Edit roles. Auth administrators are managed under <Link className="underline underline-offset-4" to="/system/staff">Platform staff</Link>.</p>}
      {mayEdit && active === false && <p role="status" className="text-sm text-muted-foreground">This organization is not active, so its members can’t be changed.</p>}
      {canAdd && !pinned && !rolesReadable && <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s custom roles, so only built-in roles are offered.</p>}
      {!readable ? <EmptyState icon={Users} title="You can’t see this organization’s members" description={canAdd
        ? "Your access lets you add someone while the organization is active, but not read its member list or status."
        : pinned ? "In this organization the member list is for platform staff." : "The member list is for the organization’s members and for platform staff who can read organizations."} />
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
                ? <Button asChild variant="outline"><Link to="/system/staff">{me.staffManage === true ? "Manage platform staff" : "View platform staff"}</Link></Button>
                : undefined}
          />
        ) : (
          <>
          {members.length > 8 && <Input type="search" aria-label="Search members" placeholder="Search name, email or role" value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-xs" />}
          {appRoles.isError && <p role="alert" className="text-sm text-destructive">Could not load the app roles people hold. {appRoles.error.message}</p>}
          {found.length === 0 ? <p role="status" className="text-sm text-muted-foreground">No members match.</p> : <Card className="overflow-hidden py-0">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  {mobile ? (
                    <TableHead>Member</TableHead>
                  ) : (
                    <>
                      <TableHead>Member</TableHead>
                      <TableHead>Roles</TableHead>
                      {showSince && <TableHead className="max-lg:hidden lg:w-28">Since</TableHead>}
                      {canEdit && <TableHead className="w-52 text-right"><span className="sr-only">Actions</span></TableHead>}
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {found.map((m) => <MemberRow key={m.id} orgId={orgId} member={m} appRoles={appRoles.data ?? []} pinned={pinned} checking={checking} canEdit={canEdit} {...rights(m)} self={m.user.id === me.user.id} showSince={showSince} mobile={mobile} refresh={refresh} />)}
              </TableBody>
            </Table>
          </Card>}
          </>
        )}
        {query.data?.more && <p className="text-sm text-muted-foreground">Showing the first 100.</p>}
      </QueryState>}
    </>
  )
}
