import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import {
  createColumnHelper, createFilteredRowModel, createPaginatedRowModel, createSortedRowModel,
  columnFilteringFeature, globalFilteringFeature, rowPaginationFeature, rowSortingFeature,
  sortFn_text, tableFeatures, useTable,
} from "@tanstack/react-table"
import { ChevronLeft, ChevronRight, KeyRound, Plus, Search, SearchX, Users } from "lucide-react"
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenuItem,
  EmptyState, Field, FieldLabel, HoverCard, HoverCardContent, HoverCardTrigger, Input, Person, QueryState, Select, SelectContent,
  SelectItem, SelectTrigger, SelectValue, toast, type Tone,
} from "@noovoleum/ui"
import { DataTable, RowMenu, type ColumnMeta } from "@noovoleum/ui/table"
import { may, authPermissions } from "../role-permissions"
import { fromMap, meAtom } from "../data"
import { ApiError, appRolesQuery, changeMemberRoles, json, membersReadable, orgMembersQuery, orgRolesQuery, path, rolesSource, useRefreshAccess, type AppRole, type OrgMember, type OrgRole } from "../directory-data"
import { AssignPicker, type PickItem } from "../components/assign-picker"
import { ConfirmButton } from "../confirm"
import { isOrgAdmin, orgRef, PageHeader, SectionHeader, useMe } from "../shell"

const membersPath = (orgId: string, member?: string) => `${path("orgs", orgId)}/members${member ? `/${encodeURIComponent(member)}` : ""}`
const tokens = (role: string) => role.split(",")
const isOwner = (role: string) => tokens(role).includes("owner")
const isStaff = (role: string) => tokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const memberName = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"

// Tenant roles only. Platform roles are never offered here (CONTRACT §3.6).
const BUILTIN_ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: "Full control of this organization, with every app it has",
  admin: "Manages members, roles and invitations, and can use every app it has",
  member: "Organization member; no app permissions on its own",
}

/** A tenant role as the list shows it: `member` is membership itself, so it is named only when nothing else is held. */
const tenantRoles = (role: string): string[] => {
  const held = [...new Set(tokens(role).filter((r) => r && r !== "member" && !r.toLowerCase().startsWith("platform_")))]
  return held.length ? held : ["member"]
}

/** A role a person holds: `id` is what the server stores, `name` is only the text shown. */
type Held = { id: string; name: string }
type RoleOption = { id: string; label: string }
/** No role ID can hold it, so "All roles" never collides with one. */
const ALL_ROLES = "\u0000all"
type AppRoleState = "ready" | "loading" | "failed" | "not-allowed"

function customRoleCounts(roles: OrgRole[]) {
  const counts = new Map<string, number>()
  for (const r of roles) if (r.permission) counts.set(r.role, fromMap(r.permission).filter((p) => p !== "ac:read").length)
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
  // Owner is never offered here, and neither is any platform role.
  const choices = [...new Set(["member", ...(roles ?? [])])].filter((r) => r !== "owner" && !r.startsWith("platform_"))
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || checking || !choices.includes(role)) return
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
      <DialogDescription>Add someone who already has a user account. {roles ? "Their organization role applies at their next token refresh." : "They can’t open any app until you give them a role."}</DialogDescription>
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
        <Button type="submit" disabled={busy || checking || !email.trim() || !choices.includes(role)}>{busy ? "Adding…" : "Add member"}</Button>
      </DialogFooter>
    </form>
  </DialogContent>
}

const roleTone = (id: string, pinned: boolean): Tone => pinned ? "neutral" : id === "owner" ? "warning" : id === "admin" ? "info" : "neutral"

/** A person's roles in the list: what the organization gives them, never what they administer in Auth. In the platform
 *  organization those are app roles, named only from a successful read of them. */
function RoleBadges({ member, roles, pinned, state }: { member: OrgMember; roles: readonly Held[]; pinned: boolean; state: AppRoleState }) {
  if (pinned && state !== "ready") {
    return state === "loading" ? <span aria-hidden className="text-sm text-muted-foreground">…</span> : null
  }
  if (!roles.length) return <span className="text-sm text-muted-foreground">No roles</span>
  return <ul aria-label={`Roles of ${memberName(member)}`} className="flex flex-wrap gap-1 max-lg:justify-end">
    {roles.map((r) => <li key={r.id} className="min-w-0">
      <HoverCard openDelay={250}>
        <HoverCardTrigger asChild>
          <span tabIndex={0} className="inline-flex max-w-full rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Badge tone={roleTone(r.id, pinned)} className="max-w-full">
              <span className="truncate max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">{r.name}</span>
            </Badge>
          </span>
        </HoverCardTrigger>
        <HoverCardContent align="start" className="w-auto max-w-xs space-y-1 text-xs">
          <p className="font-medium [overflow-wrap:anywhere]">{r.name}</p>
          {r.id !== r.name && <p className="text-muted-foreground [overflow-wrap:anywhere]">Role ID: {r.id}</p>}
        </HoverCardContent>
      </HoverCard>
    </li>)}
  </ul>
}

/** The row's actions behind one button. A row with no right at all has no menu, also while access is being checked. */
function RowActions({ id, org, member, canSetRole, canRemove, checking, onRemove }: {
  id: string; org: string; member: OrgMember; canSetRole: boolean; canRemove: boolean; checking: boolean; onRemove: (m: OrgMember) => void
}) {
  const navigate = useNavigate()
  if (!canSetRole && !canRemove) return null
  return <RowMenu id={id} label={`Actions for ${member.user.email || memberName(member)}`} disabled={checking}>
    {canSetRole && <DropdownMenuItem className="max-lg:min-h-11" disabled={checking} onSelect={() => void navigate({ to: "/orgs/$orgId/members/$memberId", params: { orgId: org, memberId: member.id } })}>Edit roles</DropdownMenuItem>}
    {canRemove && <DropdownMenuItem className="max-lg:min-h-11" variant="destructive" disabled={checking} onSelect={() => onRemove(member)}>Remove</DropdownMenuItem>}
  </RowMenu>
}

/** One row of the list: the person, every role they hold, and the date they joined. */
type MemberItem = { member: OrgMember; roles: Held[] }

const ROLE_ORDER = ["owner", "admin", "member"]
const roleRank = (role: string) => { const i = ROLE_ORDER.indexOf(role); return i < 0 ? 2 : i === 2 ? 3 : i }
const byRole = (a: string, b: string) => roleRank(a) - roleRank(b) || a.localeCompare(b)
const joined = (iso: string) => { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "" }

// Features live at module scope: TanStack Table v9 needs stable inputs.
const features = tableFeatures({
  rowSortingFeature, columnFilteringFeature, globalFilteringFeature, rowPaginationFeature,
  sortedRowModel: createSortedRowModel(), filteredRowModel: createFilteredRowModel(), paginatedRowModel: createPaginatedRowModel(),
  sortFns: { text: sortFn_text }, columnMeta: {} as ColumnMeta,
})
const col = createColumnHelper<typeof features, MemberItem>()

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
  const operator = me.orgManage === true
  const giveAdmin = admin || operator
  const create = operator || may(org, "member:create")
  const update = operator || may(org, "member:update")
  const remove = operator || may(org, "member:delete")
  const mayEdit = admin || create || update || remove
  // Undefined until known: a member reads it from their own entry, an operator from the directory answer.
  const active = org ? org.eligible === true : query.isError ? undefined : query.data?.eligible
  // Being read again after a change: what is offered stays in place, but off.
  const unknown = !org && !query.isError && !!query.data && active === undefined
  const canEdit = mayEdit && (active === true || unknown)
  // Only a read that succeeded names people or counts them: a failed or refused re-read keeps nothing of the last one.
  const members = query.isSuccess ? (query.data?.items ?? []) : []
  const soleOwner = query.isSuccess && query.data?.more === false && members.filter((m) => isOwner(m.role)).length === 1
  // App roles are for holders of auth:org:manage only. Who may not read them gets no names and no counts from them.
  const mayReadAppRoles = pinned && me.orgManage === true
  const appRoles = useQuery({ ...appRolesQuery(orgId, me.user.id), enabled: mayReadAppRoles })
  const appRoleState: AppRoleState = !pinned ? "ready" : !mayReadAppRoles ? "not-allowed"
    : appRoles.isSuccess ? "ready" : appRoles.isError ? "failed" : "loading"
  const rights = (m: OrgMember) => {
    const other = canEdit && m.user.id !== me.user.id && !isStaff(m.role) &&
      (!isOwner(m.role) || (admin && isOwner(myRole))) && (!tokens(m.role).includes("admin") || giveAdmin)
    return {
      canSetRole: update && (pinned ? canEdit : other),
      canRemove: remove && other && !(isOwner(m.role) && soleOwner),
    }
  }
  return { me, org, myRole, pinned, query, members, mayEdit, active, canEdit, create, update, giveAdmin, checking: meWaiting || unknown, readable: membersReadable(me, orgId), appRoles, appRoleState, rights }
}

const heldOf = (m: OrgMember, pinned: boolean, appRoles: readonly AppRole[] | undefined): Held[] => pinned
  ? (appRoles ?? []).filter((r) => r.members.includes(m.id)).map((r) => ({ id: r.id, name: r.name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  : tenantRoles(m.role).map((id) => ({ id, name: id }))

const appsOf = (permissions: readonly string[]) => [...new Set(permissions.map((p) => authPermissions.includes(p) ? "NoovAuth" : p.split(":")[0]!))]
const roleGroup = (permissions: readonly string[]) => { const apps = appsOf(permissions); return apps.length === 1 ? apps[0]!.charAt(0).toUpperCase() + apps[0]!.slice(1) : apps.length ? "Several apps" : "Other roles" }

/** One person's roles: search, tick, save. The picks and the running save live here, so a failed read and its retry do not
 *  lose either: the picker comes back as it was. */
export function MemberRoles({ orgId, memberId }: { orgId: string; memberId: string }) {
  const refresh = useRefreshAccess()
  const { me, myRole, pinned, query, members, canEdit, update, giveAdmin, checking, readable, appRoles, rights } = useMembers(orgId)
  const custom = useQuery({ ...orgRolesQuery(me, orgId), enabled: canEdit && update && !pinned && rolesSource(me, orgId) !== undefined })
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [saving, setSaving] = useState(false)
  const member = members.find((m) => m.id === memberId)
  const back = <Button asChild variant="outline"><Link to="/orgs/$orgId/members" params={{ orgId: orgRef(me, orgId) }}>All members</Link></Button>
  const appRoleKey = (r: AppRole) => r.uid ?? r.id
  const held = new Set(!member ? [] : pinned ? (appRoles.data ?? []).filter((r: AppRole) => r.members.includes(memberId)).map(appRoleKey) : tokens(member.role).filter((r) => r !== "member"))
  const counts = customRoleCounts(custom.isSuccess ? custom.data : [])
  const items: PickItem[] = pinned
    ? (appRoles.data ?? []).map((r: AppRole) => ({ id: appRoleKey(r), name: r.name, group: roleGroup(r.permissions), detail: r.permissions.join(", ") }))
    : [
        ...(isOwner(myRole) ? ["owner"] : []).concat(giveAdmin ? ["admin"] : []).map((r) => ({ id: r, name: r, group: "This organization", detail: BUILTIN_ROLE_DESCRIPTIONS[r] })),
        ...(custom.isSuccess ? custom.data : []).map((r) => {
          const permissions = fromMap(r.permission ?? {}).filter((p) => p !== "ac:read")
          return { id: r.role, name: r.role, group: r.permission ? roleGroup(permissions) : "Custom roles", detail: permissions.join(", ") || describeRole(r.role, counts) }
        }),
      ].sort((a, b) => Number(b.group === "This organization") - Number(a.group === "This organization") || a.group.localeCompare(b.group))
  // A role this person holds but the list could not name still has to show, or saving would look like losing it.
  for (const id of held) if (!items.some((i) => i.id === id)) items.push({ id, name: id, group: "Other roles" })
  const list = pinned ? appRoles : custom
  return <>
    <PageHeader title={readable && member ? memberName(member) : "Member"} description={readable ? member?.user.email : undefined} actions={back} />
    {!readable ? <EmptyState icon={Users} title="You can’t see this organization’s members" description="Your access doesn’t include this organization’s member list." />
    : <QueryState pending={query.isPending} pendingLabel="Loading this member" error={query.error} errorTitle="Could not load this member" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {!member ? <EmptyState icon={Users} title="This person isn’t in the list" description={query.data?.more ? "Only the first 1,000 members can be opened here." : "They may have been removed from this organization."} />
        : !rights(member).canSetRole ? <EmptyState icon={Users} title="You can’t change this person’s roles" description={member.user.id === me.user.id ? "Another administrator has to change your own roles." : "Your access doesn’t include it."} />
        : <section className="grid max-w-3xl grid-cols-1 gap-3" aria-label="Roles">
            <SectionHeader title="Roles" description={pinned
              ? "Each one opens an app or a part of it. They never give access to run Auth."
              : "As many as they need. Changes apply at their next token refresh, within 5 minutes."} />
            {!pinned && custom.isError && <p role="alert" className="text-sm text-destructive">Could not load this organization’s custom roles, so only built-in roles are offered. {custom.error.message}</p>}
            {!pinned && rolesSource(me, orgId) === undefined && <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s custom roles, so only built-in roles are offered.</p>}
            <QueryState pending={list.isLoading} pendingLabel="Loading roles" error={pinned ? appRoles.error : null} errorTitle="Could not load the roles" onRetry={() => void list.refetch()} retrying={list.isFetching}>
              {items.length === 0 && picks.size === 0
                ? <EmptyState icon={KeyRound} title="No roles yet" description="Create one first, for example “Warden user”." action={<Button asChild><Link to="/orgs/$orgId/roles" params={{ orgId: orgRef(me, orgId) }}>Go to Roles</Link></Button>} />
                : <AssignPicker noun={{ one: "role", many: "roles" }} items={items} held={held} disabled={checking} picks={[picks, setPicks]} saving={[saving, setSaving]}
                    save={async (add, remove) => {
                      try {
                        if (pinned) {
                          const byKey = new Map<string, AppRole>((appRoles.data ?? []).map((r: AppRole) => [appRoleKey(r), r]))
                          const pick = (keys: string[]) => keys.flatMap((key) => byKey.get(key) ? [byKey.get(key)!] : [])
                          const addRoles = pick(add), removeRoles = pick(remove)
                          const uids = Object.fromEntries([...addRoles, ...removeRoles].filter((r: AppRole) => r.uid).map((r: AppRole) => [r.id, r.uid!]))
                          await changeMemberRoles(orgId, memberId, addRoles.map((r: AppRole) => r.id), removeRoles.map((r: AppRole) => r.id), Object.keys(uids).length ? uids : undefined)
                        } else {
                          await changeMemberRoles(orgId, memberId, add, remove)
                        }
                        toast.success(`Roles of ${memberName(member)} saved`)
                        await refresh()
                      } catch (e) {
                        if (e instanceof ApiError && e.code === "template_changed") await refresh()
                        throw e
                      }
                    }} />}
            </QueryState>
          </section>}
    </QueryState>}
  </>
}

export function Members({ orgId }: { orgId: string }) {
  const refresh = useRefreshAccess()
  const [addOpen, setAddOpen] = useState(false)
  const { me, myRole, pinned, query, members, mayEdit, active, canEdit, create, update, giveAdmin, checking, appRoles, appRoleState, rights } = useMembers(orgId)
  const readable = membersReadable(me, orgId)
  // The server takes an add from an operator who may not read the list, so that person still gets the button.
  const canAdd = create && (canEdit || (!readable && active !== false))
  // Only editors pick roles, and not every editor may list them: the member list never waits on this read.
  const rolesReadable = rolesSource(me, orgId) !== undefined
  const rolesEnabled = canEdit && (create || update) && rolesReadable && !pinned
  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: rolesEnabled })
  // A definitions query that never ran is not a failed one: a reader without it goes by the complete member list.
  const tenantKnown = !rolesEnabled || roles.isSuccess
  // Custom definitions count only from a successful read: a failed one offers built-ins alone.
  const custom = roles.isSuccess ? roles.data : undefined
  const roleCounts = customRoleCounts(custom ?? [])
  const roleNames = [...new Set([...(giveAdmin ? ["admin"] : []), "member", ...(custom ?? []).map((r) => r.role)])]
  const showSince = members.some((m) => m.createdAt)
  // The whole list is known only when the server says there is no more: counts and an exact total wait for that.
  const complete = query.isSuccess && query.data?.more === false, more = query.isSuccess && query.data?.more === true
  const items = query.data?.items
  const appRolesKnown = appRoleState === "ready"
  // A chosen app-role filter is kept but not applied while the roles people hold cannot be read: every member shows.
  const appFilterPaused = pinned && !appRolesKnown
  const rows: MemberItem[] = useMemo(() => (items ?? []).map((member) => ({
    member, roles: heldOf(member, pinned, appRolesKnown ? appRoles.data : undefined),
  })), [items, pinned, appRolesKnown, appRoles.data])
  const options: RoleOption[] = useMemo(() => {
    if (pinned) {
      if (!appRolesKnown) return []
      const apps = appRoles.data ?? []
      // Two roles with one name, one named like another with its ID, or one named like the list's own "All roles" are told
      // apart by their ID.
      const unclear = (r: AppRole) => r.name === "All roles" || apps.some((o) => o.id !== r.id && (o.name === r.name || `${o.name} (${o.id})` === r.name))
      return apps.map((r) => ({ id: r.id, label: unclear(r) ? `${r.name} (${r.id})` : r.name }))
        .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    }
    const ids = [...new Set(["owner", "admin", "member", ...(custom ?? []).map((r) => r.role), ...rows.flatMap((r) => r.roles.map((h) => h.id))])]
    return ids.map((id) => ({ id, label: id })).sort((a, b) => byRole(a.id, b.id))
  }, [pinned, appRolesKnown, appRoles.data, custom, rows])
  const counts = complete && appRolesKnown
    ? options.map((o) => [o, rows.filter((r) => r.roles.some((h) => h.id === o.id)).length] as const).filter(([, n]) => n > 0)
    : []
  const ref = orgRef(me, orgId)

  // One removal question for the page: the row it started from may be paged, filtered, refreshed away or unmounted, and
  // the question, its pending state and its error stay here, resolved against the full loaded list at every render.
  const [removing, setRemoving] = useState<{ id: string; name: string; email: string } | null>(null)
  const [removingBusy, setRemovingBusy] = useState(false)
  const [removingError, setRemovingError] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // The list was really read: a failed or paused read (offline) is unverified, never proof that a person is gone or a
  // right is lost.
  const listVerified = query.isSuccess && query.fetchStatus === "idle" && !checking
  const target = removing ? members.find((m) => m.id === removing.id) : undefined
  const targetRight = target ? rights(target).canRemove : false
  // Refused, not merely failed: whoever may no longer read the list is not shown a name from it here either.
  const removalRefused = !readable || (query.error instanceof ApiError && query.error.status === 403)
  const removalGone = removing !== null && listVerified && !target
  const removalDenied = removing !== null && listVerified && !!target && !targetRight
  const removalAllowed = removing !== null && listVerified && !!target && targetRight
  const askRemove = (m: OrgMember) => { removalDone.current = false; setRemovingError(null); setRemoving({ id: m.id, name: memberName(m), email: m.user.email ?? "" }) }
  // Where the focus goes when the question closes: the row's menu button if it is there and enabled, else the search
  // field, else the page heading. Never when the person has put the focus somewhere else meanwhile.
  // Set before the question closes on a removal, so the dialog's own final focus never returns to the row that is going.
  const removalDone = useRef(false)
  // Where the focus goes when the question closes: the row's menu button if it is there, enabled and visible, else the
  // search field, else the page heading.
  const finalFocus = () => {
    // Only a verified list may send the focus back to a row's menu button: an unverified one may lose that row.
    const menu = !removalDone.current && listVerified && removing ? document.getElementById(`member-menu-${removing.id}`) : null
    if (menu instanceof HTMLButtonElement && !menu.disabled && menu.offsetParent !== null) return menu
    const search = searchRef.current
    if (search && !search.disabled && search.offsetParent !== null) return search
    const heading = document.querySelector<HTMLElement>("main h1")
    if (heading) heading.tabIndex = -1
    return heading
  }
  const closeRemove = () => { removalDone.current = false; setRemoving(null); setRemovingError(null) }
  const removeMember = async () => {
    // The same condition, asked again just before sending: it may have changed while the question was open.
    if (!removing || !removalAllowed) return
    setRemovingBusy(true); setRemovingError(null)
    try {
      await json(membersPath(orgId, removing.id), { method: "DELETE" })
      toast.success(`${removing.name} removed`)
      removalDone.current = true
      const pageHeading = document.querySelector<HTMLElement>("main h1")
      setRemoving(null)
      await refresh()
      // The refresh may have taken the search field away too (the last member, a failed read): once the page has drawn
      // again, this page's heading takes the focus if the document has it, and only if this page is still on screen.
      requestAnimationFrame(() => setTimeout(() => {
        if (document.activeElement && document.activeElement !== document.body) return
        if (!pageHeading?.isConnected) return
        pageHeading.tabIndex = -1
        pageHeading.focus()
      }, 0))
    } catch (e) {
      setRemovingError(e instanceof ApiError && e.status === 404 ? "That membership no longer exists." : e instanceof Error ? e.message : "Could not remove the member.")
      // A refused or missing membership is only Close until a new read has come in.
      void query.refetch()
    } finally { setRemovingBusy(false) }
  }

  // The cells close over what may change between renders; the columns themselves stay put (TanStack Table v9 wants stable inputs).
  const latest = useRef({ checking, rights, askRemove })
  latest.current = { checking, rights, askRemove }

  const columns = useMemo(() => col.columns([
    // Name and email carry the search; the roles have their own filter.
    col.accessor((r) => `${r.member.user.name ?? ""} ${r.member.user.email ?? ""}`.trim(), {
      id: "member", header: "Member", sortFn: "text", meta: { phone: "primary" },
      cell: ({ row: { original: { member } } }) => (
        <HoverCard openDelay={250}>
          <HoverCardTrigger asChild>
            <Link to="/orgs/$orgId/members/$memberId" params={{ orgId: ref, memberId: member.id }}
              className="group/person flex min-h-11 min-w-0 items-center gap-2 rounded-md">
              <Person name={member.user.name} email={member.user.email} picture={member.image} you={member.user.id === me.user.id} className="min-w-0 flex-1" />
              {/* A phone has no hover: the arrow says the row opens. */}
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground lg:hidden" />
            </Link>
          </HoverCardTrigger>
          <HoverCardContent align="start" className="w-auto max-w-sm space-y-1 text-xs">
            <p className="font-medium [overflow-wrap:anywhere]">{memberName(member)}{member.user.id === me.user.id && " (you)"}</p>
            {member.user.email && member.user.email !== memberName(member) && <p className="text-muted-foreground [overflow-wrap:anywhere]">{member.user.email}</p>}
            {!member.user.name && <p className="text-muted-foreground">No name set</p>}
          </HoverCardContent>
        </HoverCard>
      ),
    }),
    col.accessor((r) => r.roles.map((h) => h.name).join(", "), {
      id: "role", header: pinned ? "Roles" : "Organization role", sortFn: "text", enableGlobalFilter: false,
      filterFn: (row, _columnId, value) => appFilterPaused || row.original.roles.some((h) => h.id === String(value)),
      meta: { className: "w-[24%]", phone: "badge" },
      cell: ({ row: { original: { member, roles: held } } }) => <RoleBadges member={member} roles={held} pinned={pinned} state={appRoleState} />,
    }),
    ...(showSince ? [col.accessor((r) => r.member.createdAt ?? "", {
      id: "joined", header: "Joined", sortFn: "text", enableGlobalFilter: false,
      meta: { className: "w-[18%] text-muted-foreground" },
      cell: ({ getValue }) => joined(getValue()),
    })] : []),
    col.display({
      id: "actions", header: () => <span className="sr-only">Actions</span>, meta: { className: "w-14 text-right", phone: "menu" },
      cell: ({ row: { original: { member } } }) => {
        const now = latest.current, { canSetRole, canRemove } = now.rights(member)
        return <RowActions id={`member-menu-${member.id}`} org={ref} member={member} canSetRole={canSetRole} canRemove={canRemove}
          checking={now.checking} onRemove={now.askRemove} />
      },
    }),
  ]), [ref, me.user.id, pinned, showSince, appRoleState, appFilterPaused])

  const table = useTable({
    features, columns, data: rows, getRowId: (r) => r.member.id,
    initialState: { sorting: [{ id: "member", desc: false }], pagination: { pageIndex: 0, pageSize: 10 } },
    enableSortingRemoval: false,
    // Every word has to be in the name or the email: "sari wulandari", either order.
    globalFilterFn: (row, columnId, value) => {
      const hay = String(row.getValue(columnId) ?? "").toLowerCase()
      return String(value).toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))
    },
  })
  const { globalFilter, pagination } = table.state
  const roleFilter = table.getColumn("role")?.getFilterValue() as string | undefined
  // App roles are the whole truth when they are in: a role gone from a successful read clears its filter at once.
  useEffect(() => {
    if (!pinned || !appRolesKnown || roleFilter === undefined) return
    if (!(appRoles.data ?? []).some((r) => r.id === roleFilter)) table.getColumn("role")?.setFilterValue(undefined)
  }, [pinned, appRolesKnown, appRoles.data, roleFilter, table])
  // Organization roles go by the complete list; a failed or never-run definition read decides nothing.
  useEffect(() => {
    if (pinned || roleFilter === undefined || !complete || !tenantKnown) return
    if (!options.some((o) => o.id === roleFilter)) table.getColumn("role")?.setFilterValue(undefined)
  }, [pinned, roleFilter, complete, tenantKnown, options, table])
  const matched = table.getFilteredRowModel().rows.length
  const first = matched === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1
  const last = Math.min(matched, (pagination.pageIndex + 1) * pagination.pageSize)
  const addButton = <Button disabled={checking} onClick={() => setAddOpen(true)}><Plus aria-hidden />Add member</Button>
  const removedName = removing?.name ?? "this person"
  const plural = (label: string, n: number) => n > 1 && !pinned && ["owner", "admin", "member"].includes(label) ? "s" : ""

  return (
    <>
      <PageHeader title="Members" description={checking ? "Checking your access…" : "People in this organization and the roles they hold."}
        count={readable && complete && members.length > 0 ? members.length : undefined} actions={canAdd && (members.length > 0 || !readable) && addButton} />
      {canAdd && addOpen && (
        <Dialog open onOpenChange={(open) => { if (!open) setAddOpen(false) }}>
          <AddMemberDialog orgId={orgId} roles={pinned ? null : roleNames} roleCounts={roleCounts} checking={checking} close={() => setAddOpen(false)} added={refresh} />
        </Dialog>
      )}
      {removing && (
        <AlertDialog open onOpenChange={(open) => { if (!open && !removingBusy) closeRemove() }}>
          <AlertDialogContent finalFocus={finalFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle className="[overflow-wrap:anywhere]">{removalGone || removalRefused ? "Remove member?" : `Remove ${removing.name}?`}</AlertDialogTitle>
              <AlertDialogDescription className="[overflow-wrap:anywhere]">
                {removalRefused ? "Your access doesn’t include this organization’s member list."
                  : !listVerified
                  ? checking || query.fetchStatus === "fetching" ? `Checking whether ${removedName} can be removed…`
                    : `Could not check whether ${removedName} can be removed: the member list could not be read.`
                  : removalGone ? "That membership is no longer in this list."
                    : removalDenied ? `You can no longer remove ${removedName} from this organization.`
                      : `Remove ${removing.name}${removing.email && removing.email !== removing.name ? ` (${removing.email})` : ""} from this organization. This does not delete their account.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {removingError && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{removingError}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={removingBusy}>{removalAllowed ? "Cancel" : "Close"}</AlertDialogCancel>
              {removalAllowed && <ConfirmButton mode="hold" label="Remove" destructive disabled={removingBusy}
                aria-label={`Remove ${removing.name}`} description={`Remove ${removing.name} from this organization. This does not delete their account.`}
                onConfirm={removeMember} />}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {myRole && !pinned && <p className="text-sm text-muted-foreground">Your organization role: <span className="capitalize">{myRole.split(",").map((role) => role.replaceAll("_", " ")).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ")}</span></p>}
      {pinned && canEdit && <p className="text-sm text-muted-foreground">Add people here, then give them roles with Edit roles. Who runs Auth is set under <Link className="underline underline-offset-4" to="/system/staff">Instance admins</Link>.</p>}
      {mayEdit && active === false && <p role="status" className="text-sm text-muted-foreground">This organization is not active, so its members can’t be changed.</p>}
      {canAdd && !pinned && !rolesReadable && <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s custom roles, so only built-in roles are offered.</p>}
      {!readable ? <EmptyState icon={Users} title="You can’t see this organization’s members" description={canAdd
        ? "Your access lets you add someone while the organization is active, but not read its member list or status."
        : pinned ? "In this organization the member list is for instance admins." : "The member list is for the organization’s members and for instance admins who can read organizations."} />
      : <QueryState pending={query.isPending} pendingLabel="Loading members" error={query.error} errorTitle="Could not load members"
        onRetry={() => void query.refetch()} retrying={query.isFetching}>
        {roles.isError && !pinned && <p role="alert" className="text-sm text-destructive">Could not load this organization’s custom roles, so only built-in roles are offered. {roles.error.message}</p>}
        {appRoleState === "failed" && <p role="alert" className="text-sm text-destructive">Could not load the roles people hold. {appRoles.error?.message}</p>}
        {appRoleState === "not-allowed" && <p className="text-sm text-muted-foreground">Your access doesn’t include the roles people hold here.</p>}
        {appFilterPaused && roleFilter !== undefined && <p role="status" className="text-sm text-muted-foreground">The role filter is paused while the roles people hold can’t be read.</p>}
        {members.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No members yet"
            description="Add someone with an existing account so their sign-in tokens include this organization's roles and permissions."
            action={canAdd
              ? addButton
              : pinned && me.platformRead
                ? <Button asChild variant="outline"><Link to="/system/staff">{me.staffManage === true ? "Manage instance admins" : "View instance admins"}</Link></Button>
                : undefined}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-0 flex-1 basis-48 sm:max-w-[345px]">
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input ref={searchRef} type="search" aria-label="Search name or email" placeholder="Search name or email" value={typeof globalFilter === "string" ? globalFilter : ""}
                  onChange={(e) => table.setGlobalFilter(e.target.value)} className="pl-9" />
              </div>
              {(options.length > 0 || roleFilter !== undefined) && <Select value={roleFilter ?? ALL_ROLES}
                onValueChange={(v) => table.getColumn("role")?.setFilterValue(v === ALL_ROLES ? undefined : v)}>
                <SelectTrigger aria-label="Filter by role" className="w-auto"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_ROLES}>All roles</SelectItem>
                  {/* A filter on a role the list cannot name right now still says what it filters by. */}
                  {roleFilter !== undefined && !options.some((o) => o.id === roleFilter) && <SelectItem value={roleFilter} label={roleFilter}>{roleFilter}</SelectItem>}
                  {options.map((o) => <SelectItem key={o.id} value={o.id} label={o.label}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
              {complete && appRolesKnown
                ? counts.map(([o, n]) => <span key={o.id} className="[overflow-wrap:anywhere]"><strong className="font-semibold text-foreground tabular-nums">{n}</strong> {o.label}{plural(o.label, n)}</span>)
                : more ? <span>Only the first 1,000 members are shown and searched.</span> : null}
              <div className="ml-auto flex items-center gap-1">
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous page" disabled={!table.getCanPreviousPage()} onClick={() => table.previousPage()}><ChevronLeft /></Button>
                <span className="tabular-nums">{matched === 0 ? "0" : `${first}–${last}`}{complete && ` of ${matched}`}</span>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Next page" disabled={!table.getCanNextPage()} onClick={() => table.nextPage()}><ChevronRight /></Button>
              </div>
            </div>
            <DataTable
              table={table}
              label="Members"
              tableClassName="table-fixed"
              empty={<EmptyState tone="no-results" icon={SearchX} title="No members match" description="Adjust the search or role filter to see more rows."
                action={<Button type="button" variant="outline" onClick={() => { table.setGlobalFilter(""); table.getColumn("role")?.setFilterValue(undefined) }}>Clear search</Button>} />}
            />
          </>
        )}
      </QueryState>}
    </>
  )
}
