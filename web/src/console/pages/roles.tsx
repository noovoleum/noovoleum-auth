import { useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { KeyRound, Plus } from "lucide-react"
import {
  Alert, AlertDescription, Badge, Button, EmptyState, Field,
  FieldLabel, Input, Person, QueryState, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, toast,
} from "@noovoleum/ui"
import { AssignPicker } from "../components/assign-picker"
import { countExtraPermissions, extraNoticeText, PermissionPicker } from "../components/permission-picker"
import { ConfirmButton } from "../confirm"
import { appsAtom, meAtom, ceilingAtom, fromMap, toMap, appDisplayNames } from "../data"
import {
  ApiError, path, changeMemberRoles, json, membersReadable, orgMembersQuery, orgRolesQuery, rolesSource, useRefreshAccess,
  type OrgMember, type OrgRole,
} from "../directory-data"
import { isOrgAdmin, orgRef, PageHeader, useMe } from "../shell"
import { PlatformRolePage, PlatformRoles } from "./app-roles"
import { authPermissions, holds, localRight, may, tenantApps, tenantRoles, withinLimit, type BuiltIn } from "../role-permissions"
import { RolesTable, UnsavedBar, useUnsavedLeaveGuard, type RoleListRow, type RolePerson } from "./role-parts"

const ROLE_NAME_RE = /^[a-z][a-z0-9_-]{0,63}$/
const tokens = (role: string) => role.split(",")
const isOwner = (role: string) => tokens(role).includes("owner")
const isStaff = (role: string) => tokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const nameOf = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const rolePerms = (r: OrgRole) => r.permission ? fromMap(r.permission).filter((p) => p !== "ac:read").sort() : undefined
const refused: Record<string, string> = {
  role_exists: "A role with this name already exists. Choose another name.",
  role_name_in_use: "A member or pending invitation still uses this name. Choose another name.",
  too_many_roles: "This organization already has 100 custom roles. Delete one before adding another.",
  role_in_use: "A member or pending invitation still uses this role. Remove it from both before deleting it.",
  forbidden: "You can’t change this role. You must hold all its current and proposed permissions, and only owners and admins can change roles that apply below this organization.",
  unregistered_permission: "Remove permissions that are no longer registered before saving.",
  invalid_role: "Choose a valid name that isn’t reserved for a built-in role.",
}

export function Roles({ orgId }: { orgId: string }) {
  return useMe().orgs.find((o) => o.id === orgId)?.pinned ? <PlatformRoles orgId={orgId} /> : <TenantRoles orgId={orgId} />
}

export function RolePage({ orgId, roleId, tab }: { orgId: string; roleId: string | null; tab: "permissions" | "people" }) {
  return useMe().orgs.find((o) => o.id === orgId)?.pinned
    ? <PlatformRolePage orgId={orgId} roleId={roleId} tab={tab} />
    : <TenantRolePage orgId={orgId} roleId={roleId} tab={tab} />
}

function useRoleCatalog(orgId: string) {
  const apps = useAtomValue(appsAtom), ceiling = useAtomValue(ceilingAtom(orgId))
  const allApps = AsyncResult.isSuccess(apps) ? apps.value : []
  const appList = useMemo(() => tenantApps(allApps), [allApps])
  const registered = useMemo(() => new Set(allApps.flatMap((a) => a.permissions)), [allApps])
  const grantableSet = useMemo(() => new Set([...authPermissions, ...appList.flatMap((a) => a.permissions)]), [appList])
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  const catalogFailed = AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)
  const available = new Set([...grantableSet].filter((p) => ready && withinLimit(ceiling.value, p) &&
    (!p.startsWith("sso:") || registered.has(p))))
  return { appList, allApps, registered, grantableSet, ready, catalogFailed, available }
}

function TenantRoles({ orgId }: { orgId: string }) {
  const me = useMe()
  const slug = orgRef(me, orgId)
  const roles = useQuery(orgRolesQuery(me, orgId))
  const members = useQuery(orgMembersQuery(me, orgId))
  const org = me.orgs.find((o) => o.id === orgId)
  const { appList, registered, ready, catalogFailed, available } = useRoleCatalog(orgId)
  const stale = roles.fetchStatus !== "idle"
  const readable = rolesSource(me, orgId) !== undefined
  const custom = readable && roles.isSuccess ? roles.data : undefined
  const people = (name: string): RolePerson[] | undefined => members.isSuccess
    ? members.data.items.filter((m) => holds(m.role, name)).map((m) => ({ id: m.id, name: nameOf(m), email: m.user.email, image: m.image }))
    : undefined
  const eligible = org ? org.eligible : members.data?.eligible
  const unavailable = eligible === false ? "Organization inactive" : ready ? undefined : catalogFailed ? "Could not load access" : "Loading access…"
  const builtins = Object.keys(tenantRoles) as BuiltIn[]
  const rows: RoleListRow[] = [
    ...builtins.map((name) => ({ key: name, name, builtin: name, monoName: true, people: people(name), peopleMore: members.data?.more,
      permissions: name === "member" ? [] : [...available], unavailable: name === "member" ? undefined : unavailable })),
    ...(custom ?? []).map((r) => ({ key: r.role, name: r.role, monoName: true, permissions: rolePerms(r),
      people: people(r.role), peopleMore: members.data?.more })),
  ]
  const names = appDisplayNames(appList)
  const had = appList.filter((a) => a.permissions.some((p) => available.has(p))).map((a) => names.get(a.app)!.text)
  return <div className="space-y-4">
    <PageHeader title="Roles" count={custom ? `${rows.length} roles · ${builtins.length} built-in` : `${builtins.length} built-in`}
      actions={may(org, "ac:create") && (stale ? <Button disabled><Plus aria-hidden />New role</Button> :
        <Button asChild><Link to="/orgs/$orgId/roles/-/new" params={{ orgId: slug }}><Plus aria-hidden />New role</Link></Button>)} />
    <div className="space-y-1 text-sm text-muted-foreground">
      <p>Built-in roles can be opened but not changed. Changes to custom roles reach members within 5 minutes.</p>
      {ready && <p>{had.length ? `This organization has ${new Intl.ListFormat("en").format(had)}.` : "This organization has no apps yet."}{" "}
        {me.orgRead ? <Link className="underline underline-offset-4" to="/system/organizations/$id/apps" params={{ id: orgId }}>Apps and features</Link> : "To add more, contact Noovoleum."}</p>}
    </div>
    <RolesTable orgId={orgId} rows={rows} apps={appList} known={registered} stale={stale} access={unavailable} />
    {!readable ? <EmptyState icon={KeyRound} title="You can’t see custom roles here" description="Your access doesn’t include this organization’s custom roles." /> :
      <QueryState pending={roles.isPending} pendingLabel="Loading roles" error={roles.error} errorTitle="Could not load custom roles."
        onRetry={() => void roles.refetch()} retrying={roles.isFetching}>
        {custom?.length === 0 && <h2 className="text-sm text-muted-foreground">No custom roles yet</h2>}
      </QueryState>}
  </div>
}

function TenantRolePage({ orgId, roleId, tab }: { orgId: string; roleId: string | null; tab: "permissions" | "people" }) {
  const me = useMe()
  const navigate = useNavigate()
  const refresh = useRefreshAccess()
  const slug = orgRef(me, orgId)
  const isNew = roleId === null

  const org = me.orgs.find((o) => o.id === orgId)
  const myRole = org?.role ?? ""
  const builtin = roleId && Object.hasOwn(tenantRoles, roleId) ? roleId as BuiltIn : undefined
  const source = rolesSource(me, orgId)
  const checking = useAtomValue(meAtom).waiting
  const members = useQuery({ ...orgMembersQuery(me, orgId), enabled: !isNew && membersReadable(me, orgId) })
  const eligible = org ? org.eligible : members.data?.eligible
  const canManagePeople = !builtin && eligible === true && (may(org, "member:update") || me.orgManage === true)
  const admin = isOrgAdmin(myRole)
  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: !isNew && !builtin && source !== undefined })
  const { appList, allApps, registered, grantableSet, ready, catalogFailed, available } = useRoleCatalog(orgId)
  const role = !isNew && !builtin ? roles.data?.find((r) => r.role === roleId) ?? roles.data?.find((r) => r.id === roleId) : undefined
  const stale = checking || (!isNew && !builtin && (roles.fetchStatus !== "idle" || roles.isError))
  const held = (p: string) => admin || (localRight(p) ? may(org, p) : org?.permissions.includes(p) === true)

  const nameId = useId()
  const [snapshot, setSnapshot] = useState<{ role: string; permissions: string[]; was: OrgRole["permission"] } | null>(null)
  const [name, setName] = useState("")
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [deletedElsewhere, setDeletedElsewhere] = useState(false)
  // Kept here and not in the picker: a failed refresh takes the picker off the page, not what was picked.
  const picks = useState<ReadonlyMap<string, boolean>>(new Map())
  const saving = useState(false)
  const readFailed = !isNew && !builtin && roles.isError && !conflict

  // Keep the original map intact, including hidden, obsolete and repeated actions. A refetch is not a new draft.
  const start = (r: OrgRole) => {
    const permissions = rolePerms(r) ?? []
    setSnapshot({ role: r.role, permissions, was: r.permission })
    setSelected(new Set(permissions))
    setConflict(null)
    setDeletedElsewhere(false)
  }
  const baseSet = useMemo(() => new Set(snapshot?.permissions ?? []), [snapshot])
  const added = useMemo(() => [...selected].filter((p) => !baseSet.has(p)).length, [selected, baseSet])
  const removed = useMemo(() => [...baseSet].filter((p) => !selected.has(p)).length, [selected, baseSet])
  const dirty = isNew ? name.trim().length > 0 || selected.size > 0 : snapshot !== null && (added > 0 || removed > 0)
  useEffect(() => {
    if (busy || isNew || builtin || roles.fetchStatus !== "idle" || !roles.isSuccess) return
    if (role && (!snapshot || (!dirty && role.permission !== snapshot.was))) start(role)
    if (snapshot && !role) {
      setDeletedElsewhere(true)
      setConflict("This role was deleted elsewhere.")
    }
  }, [busy, dirty, isNew, builtin, role, roles.fetchStatus, roles.isSuccess, snapshot])

  // Delegation checks the old grants even on delete. Removing a grant from the draft cannot change that.
  const exceedsAccess = !admin && snapshot?.permissions.some((p) => !held(p))
  const canEdit = !builtin && !exceedsAccess && may(org, isNew ? "ac:create" : "ac:update")
  const canDelete = !builtin && !exceedsAccess && may(org, "ac:delete")
  const trimmed = name.trim()
  const nameValid = !isNew || (ROLE_NAME_RE.test(trimmed) && !trimmed.startsWith("platform_") && !Object.hasOwn(tenantRoles, trimmed))
  const extraCounts = useMemo(
    () => ready ? countExtraPermissions(selected, grantableSet, registered) : { unregistered: 0, disallowed: 0, total: 0 },
    [ready, selected, grantableSet, registered],
  )
  const canSave = canEdit && ready && !stale && !conflict && nameValid && (isNew || (dirty && !!snapshot?.was)) &&
    [...selected].every((p) => available.has(p) && held(p))

  const memberItems = members.data?.items ?? []
  const membersMore = members.data?.more === true
  const holders = useMemo(
    () => memberItems.filter((m) => holds(m.role, builtin ?? role?.role ?? snapshot?.role ?? "")),
    [memberItems, builtin, role, snapshot],
  )
  const exactPeopleCount = members.isSuccess && !membersMore ? holders.length : undefined
  const tabPeopleBadge = members.isSuccess
    ? (membersMore ? (holders.length > 0 ? `${holders.length.toLocaleString("en-US")}+` : undefined) : String(holders.length))
    : undefined

  const canSetMemberRole = (m: OrgMember) => {
    if (!canManagePeople || m.user.id === me.user.id || isStaff(m.role)) return false
    if (eligible !== true) return false
    if (isOwner(m.role)) return isOwner(myRole)
    return !tokens(m.role).includes("admin") || admin || !!me.orgManage
  }
  const editableMembers = memberItems.filter(canSetMemberRole)
  const heldIds = useMemo(() => new Set(holders.map((m) => m.id)), [holders])
  // A pick that matches what its person holds now is no pick (AssignPicker drops those), so any pick left is unsaved.
  const peopleDirty = !!role && canManagePeople && picks[0].size > 0
  const { allowLeave, dialog: leaveDialog } = useUnsavedLeaveGuard(dirty || peopleDirty)

  const discard = () => {
    setError(null)
    if (isNew) {
      setName("")
      setSelected(new Set())
    } else if (snapshot) {
      setSelected(new Set(snapshot.permissions))
    }
  }

  const reloadRole = async () => {
    setBusy(true)
    const res = await roles.refetch()
    setBusy(false)
    if (!res.isSuccess) return setError("Could not reload the role. Your changes are still here. Try again.")
    setError(null)
    const fresh = res.data.find((r) => r.role === snapshot?.role)
    if (fresh?.permission) start(fresh)
    else {
      setDeletedElsewhere(true)
      setConflict("This role was deleted elsewhere.")
    }
  }

  const failed = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.code === "role_changed") return setConflict("Someone else changed this role while you were editing. Reload it to replace your draft with the current role.")
      if (e.status === 404) {
        setDeletedElsewhere(true)
        return setConflict("This role was deleted elsewhere.")
      }
      if (e.code && Object.hasOwn(refused, e.code)) return setError(refused[e.code]!)
    }
    setError(e instanceof Error ? e.message : "Could not complete the change.")
  }
  const rolePath = (name: string) => `${path("orgs", orgId)}/roles/${encodeURIComponent(name)}`
  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError(null)
    const target = snapshot?.role ?? trimmed
    const permission = toMap([...selected].sort())
    // The provider needs an explicit read grant for custom-only members. Preserve an existing hidden grant too.
    if (permission.ac || permission.member || snapshot?.was?.ac?.includes("read")) (permission.ac ??= []).push("read")
    try {
      await json(rolePath(target), { method: "PUT", body: JSON.stringify({ permission, was: isNew ? null : snapshot!.was }) })
      toast.success(`Role ${target} saved. Members get it at their next token refresh.`)
      if (isNew) allowLeave()
      else start({ id: role!.id, role: target, permission })
      await refresh()
      if (isNew) void navigate({ to: "/orgs/$orgId/roles", params: { orgId: slug }, replace: true })
    } catch (e) { failed(e) }
    finally { setBusy(false) }
  }

  const remove = async () => {
    if (!canDelete || !role || busy || stale || holders.length) return
    setBusy(true)
    setError(null)
    try {
      await json(rolePath(role.role), { method: "DELETE" })
      toast.success(`Role ${role.role} deleted`)
      allowLeave()
      await navigate({ to: "/orgs/$orgId/roles", params: { orgId: slug }, replace: true })
      await refresh()
    } catch (e) { failed(e) }
    finally { setBusy(false) }
  }

  const toggle = (p: string, on: boolean) => {
    setError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(p)
      else next.delete(p)
      return next
    })
  }

  const toggleMany = (changes: ReadonlyArray<{ permission: string; on: boolean }>) => {
    setError(null)
    setSelected((prev) => {
      const next = new Set(prev)
      for (const c of changes) {
        if (c.on) next.add(c.permission)
        else next.delete(c.permission)
      }
      return next
    })
  }

  const crumb = (
    <div className="mb-1 text-sm text-muted-foreground">
      <Link to="/orgs/$orgId/roles" params={{ orgId: slug }} className="hover:text-foreground hover:underline">Roles</Link>
      <span className="mx-1.5">/</span>
    </div>
  )

  let body: ReactNode
  if (isNew && !canEdit) {
    body = <>
      {crumb}
      <EmptyState icon={KeyRound} title="You can’t create roles here" description="Your access doesn’t include creating roles." />
    </>
  } else if (!isNew && !builtin && source === undefined) {
    body = <>
      {crumb}
      <EmptyState icon={KeyRound} title="You can’t see custom roles here" description="Your access doesn’t include this organization’s custom roles." />
    </>
  } else if (!isNew && !builtin && (roles.isPending || (roles.isSuccess && !snapshot && role))) {
    body = <>
      {crumb}
      <QueryState pending pendingLabel="Loading role" error={null} errorTitle="Could not load custom roles." onRetry={() => void roles.refetch()}>{null}</QueryState>
    </>
  } else if (!isNew && !builtin && roles.isError && !conflict && !snapshot) {
    body = <>
      {crumb}
      <QueryState pending={false} error={roles.error} errorTitle="Could not load custom roles." onRetry={() => void roles.refetch()} retrying={roles.isFetching}>{null}</QueryState>
    </>
  } else if (!isNew && !builtin && !role && !snapshot) {
    body = <>
      {crumb}
      <EmptyState
        icon={KeyRound}
        title="Role not found"
        description="This role may have been deleted."
        action={<Button asChild variant="outline"><Link to="/orgs/$orgId/roles" params={{ orgId: slug }}>Back to roles</Link></Button>}
      />
    </>
  } else {
    const lockedHolders = holders.filter((m) => !canSetMemberRole(m))
    const canSeePermissions = builtin || isNew || (source === "native" && !!snapshot?.was)
    const readOnly = !canEdit || busy || checking || !!conflict
    const selectedRights = builtin ? builtin === "member" ? new Set<string>() : available : selected

    const permissionsBody = (
      <div className="space-y-4">
        {builtin && <p className="rounded-lg border bg-muted/50 px-3 py-2 text-[13px] text-muted-foreground">
          <strong className="text-foreground">Read-only.</strong> This role is built in and can’t be changed.{" "}
          {builtin === "member" ? "It gives no permissions on its own." : "It includes everything the organization has."}
          {builtin === "admin" && " Only an owner can make another owner."}
        </p>}
        {catalogFailed && (
          <p role="alert" className="text-sm text-destructive">Could not load the apps, so permissions {canEdit ? "can’t be edited" : "can’t be shown"}. Reload the page to try again.</p>
        )}
        {conflict && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{conflict}</span>
              {role && !deletedElsewhere && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void reloadRole()}>
                  Reload role
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {!canSeePermissions ? (
          <p className="text-sm text-muted-foreground">Only members of this organization can see its permissions.</p>
        ) : (
          <>
            {isNew && (
              <Field>
                <FieldLabel htmlFor={nameId}>Name</FieldLabel>
                <Input
                  id={nameId}
                  disabled={busy}
                  value={name}
                  onChange={(e) => { setError(null); setName(e.target.value) }}
                  placeholder="site_manager"
                  className="font-mono"
                  autoComplete="off"
                />
                {trimmed.length > 0 && !nameValid && (
                  <p className="text-xs text-destructive">
                    Use 1 to 64 lowercase letters, numbers, underscores or hyphens, starting with a letter. Built-in names and platform_ are reserved.
                  </p>
                )}
              </Field>
            )}
            {canEdit && extraCounts.total > 0 && (
              <Alert>
                <AlertDescription>{extraNoticeText(extraCounts.unregistered, extraCounts.disallowed)}</AlertDescription>
              </Alert>
            )}
            {canEdit && ready && [...selected].some((p) => grantableSet.has(p) && (!available.has(p) || !held(p))) &&
              <p role="alert" className="text-sm text-muted-foreground">Uncheck locked permissions before saving.</p>}
            {builtin && eligible === false ? <p>This organization is inactive.</p> : catalogFailed ? null : !ready ? (
              <Skeleton className="h-32 w-full" aria-label="Loading permissions" />
            ) : (
              <PermissionPicker
                apps={appList}
                registered={registered}
                allApps={allApps}
                tenant={builtin ? "builtin" : "custom"}
                selected={selectedRights}
                stored={snapshot?.permissions}
                allowed={(p) => available.has(p)}
                held={canEdit ? held : undefined}
                orgId={orgId}
                orgName={org?.name}
                canOpenAppsAndFeatures={!!me.orgRead}
                readOnly={readOnly}
                onToggle={toggle}
                onToggleMany={toggleMany}
              />
            )}
          </>
        )}
      </div>
    )

    body = (
      <div className="space-y-4">
        <div>
          {crumb}
          <PageHeader
            title={isNew ? "New role" : builtin ?? snapshot?.role ?? "Role"}
            count={builtin ? <Badge>Built-in</Badge> : undefined}
            description={builtin ? tenantRoles[builtin] : isNew ? "Choose what the role allows in NoovAuth and in each app." : undefined}
            actions={!isNew && canDelete && role && !deletedElsewhere && (
              <ConfirmButton
                mode="hold"
                label="Delete"
                variant="outline"
                className="text-tone-error hover:text-tone-error"
                disabled={stale || busy || !!holders.length || !!conflict}
                aria-label={`Delete ${role.role}`}
                description={`Delete ${role.role}. ${exactPeopleCount === undefined ? "" : `People with this role now: ${exactPeopleCount}. `}No member or pending invitation may have this role.`}
                onConfirm={remove}
              />
            )}
          />
        </div>

        {readFailed && (
          <Alert>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>The role could not be read again.{dirty || peopleDirty ? " Your changes are still here." : ""}</span>
              <Button type="button" variant="outline" size="sm" disabled={roles.isFetching} onClick={() => void roles.refetch()}>Retry</Button>
            </AlertDescription>
          </Alert>
        )}
        {exceedsAccess && (may(org, "ac:update") || may(org, "ac:delete")) && <p className="text-sm text-muted-foreground">This role includes access you don’t have, so only an owner or admin can change it.</p>}
        {canDelete && role && !deletedElsewhere && <p className="text-xs text-muted-foreground">
          {holders.length > 0 && "People still hold this role. "}To delete it, first remove it from all members and pending invitations.
        </p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {isNew ? (
          permissionsBody
        ) : (
          <Tabs
            value={tab}
            onValueChange={(next) => {
              if (next === "permissions" || next === "people") {
                void navigate({
                  to: "/orgs/$orgId/roles/$roleId",
                  params: { orgId: slug, roleId: snapshot?.role ?? roleId! },
                  search: { tab: next },
                  replace: true,
                })
              }
            }}
          >
            <TabsList variant="line" className="w-full justify-start border-b">
              <TabsTrigger value="permissions" className="flex-none px-3">
                Permissions
                {dirty && canEdit && tab !== "permissions" && (
                  <>
                    <span aria-hidden className="ml-1.5 inline-block size-1.5 rounded-full bg-primary" />
                    <span className="sr-only"> (unsaved changes)</span>
                  </>
                )}
              </TabsTrigger>
              <TabsTrigger value="people" className="flex-none px-3">
                People {tabPeopleBadge !== undefined && <span className="ml-1 text-xs text-muted-foreground tabular-nums">{tabPeopleBadge}</span>}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="permissions" className="pt-4">
              {permissionsBody}
            </TabsContent>
            <TabsContent value="people" keepMounted className="space-y-3 pt-4">
              {builtin ? <p className="text-sm text-muted-foreground">
                {builtin === "member" ? "Everyone in this organization is a member." : <>{builtin === "owner" ? "Owners" : "Admins"} are changed on <Link className="underline" to="/orgs/$orgId/members" params={{ orgId: slug }}>Members</Link>.</>}
              </p> : <p className="text-sm text-muted-foreground">{canManagePeople && "Choose who holds this role. "}Changes reach members within 5 minutes.</p>}
              {!membersReadable(me, orgId) ? (
                <p className="text-sm text-muted-foreground">Your access doesn’t include this organization’s member list.</p>
              ) : (
                <QueryState
                  pending={members.isPending}
                  pendingLabel="Loading people"
                  error={members.error}
                  errorTitle="Could not load people"
                  onRetry={() => void members.refetch()}
                  retrying={members.isFetching}
                >
                  {role && !deletedElsewhere && canManagePeople && (editableMembers.length > 0 || picks[0].size > 0) ? (
                    <>
                      <AssignPicker
                        noun={{ one: "person", many: "people" }}
                        held={heldIds}
                        disabled={stale || busy}
                        picks={picks}
                        saving={saving}
                        partial={membersMore}
                        items={editableMembers.map((m) => ({
                          id: m.id,
                          name: nameOf(m),
                          group: "Members",
                          detail: m.user.name ? m.user.email : undefined,
                          person: { name: m.user.name, email: m.user.email, picture: m.image },
                        }))}
                        save={async (add, removeIds) => {
                          try {
                            for (const id of add) await changeMemberRoles(orgId, id, [role.role], [])
                            for (const id of removeIds) await changeMemberRoles(orgId, id, [], [role.role])
                            toast.success(`People with ${role.role} saved`)
                          } finally {
                            await refresh()
                          }
                        }}
                      />
                      {lockedHolders.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Also held by {lockedHolders.map((m) => m.user.id === me.user.id ? `${nameOf(m)} (you)` : nameOf(m)).join(", ")}, whose roles can’t be changed here.
                        </p>
                      )}
                    </>
                  ) : holders.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {membersMore ? "None of the first 1,000 members hold this role." : "Nobody holds this role yet."}
                    </p>
                  ) : (
                    <ul aria-label="People with this role" className="divide-y rounded-lg border text-sm">
                      {holders.map((m) => (
                        <li key={m.id} className="min-w-0 px-4 py-1">
                          <Person name={m.user.name} email={m.user.email} picture={m.image} you={m.user.id === me.user.id} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {membersMore && <p className="text-xs text-muted-foreground">Only the first 1,000 members are included here.</p>}
                </QueryState>
              )}
            </TabsContent>
          </Tabs>
        )}

        {dirty && canEdit && (isNew || tab === "permissions") && (
          <UnsavedBar
            added={added}
            removed={removed}
            nameChanged={false}
            isNew={isNew}
            selectedCount={selected.size}
            peopleCount={exactPeopleCount}
            canSave={canSave}
            busy={busy}
            onDiscard={discard}
            onSave={() => void save()}
          />
        )}
      </div>
    )
  }

  return (
    <>
      {body}
      {leaveDialog}
    </>
  )
}
