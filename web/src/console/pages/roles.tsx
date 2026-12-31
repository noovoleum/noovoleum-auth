import { useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Effect } from "effect"
import { KeyRound, Plus } from "lucide-react"
import {
  Alert, AlertDescription, Button, EmptyState, Field,
  FieldLabel, Input, Person, QueryState, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, toast,
} from "@noovoleum/ui"
import { AssignPicker } from "../components/assign-picker"
import { countExtraPermissions, extraNoticeText, PermissionPicker, type PickerApp } from "../components/permission-picker"
import { ConfirmButton } from "../confirm"
import { allows, BUILTIN, appsAtom, ba, ceilingAtom, fromMap, toMap, appDisplayNames } from "../data"
import {
  changeMemberRoles, json, membersReadable, orgMembersQuery, orgRolesQuery, rolesSource, useRefreshAccess,
  type OrgMember, type OrgRole,
} from "../directory-data"
import { isOrgAdmin, orgRef, PageHeader, useMe } from "../shell"
import { PlatformRolePage, PlatformRoles } from "./app-roles"
import { authPermissions, holds, may, tenantApps, tenantRoles, withinLimit, type BuiltIn } from "../role-permissions"
import { RolesTable, UnsavedBar, useUnsavedLeaveGuard, type RoleListRow, type RolePerson } from "./role-parts"

const administersAuth = (p: string) => /^(auth|platform|system):/.test(p)
const ROLE_NAME_RE = /^[a-z][a-z0-9_-]{1,31}$/
const tokens = (role: string) => role.split(",")
const isOwner = (role: string) => tokens(role).includes("owner")
const isStaff = (role: string) => tokens(role).some((r) => r.toLowerCase().startsWith("platform_"))
const nameOf = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const rolePerms = (r: OrgRole) => r.permission ? fromMap(r.permission).filter((p) => p !== "ac:read").sort() : undefined
const sortedKey = (xs: Iterable<string>) => [...new Set(xs)].sort().join("\n")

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
  const unavailable = org?.eligible === false ? "Organization inactive" : ready ? undefined : catalogFailed ? "Could not load access" : "Loading access…"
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
    <RolesTable orgId={orgId} rows={rows} apps={appList} known={registered} stale={stale} />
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
  const canEdit = !!org && !org.pinned && isOrgAdmin(myRole) && org.eligible !== false
  const canManagePeople = canEdit || me.orgManage === true

  const roles = useQuery({ ...orgRolesQuery(me, orgId), enabled: !isNew && rolesSource(me, orgId) !== undefined })
  const members = useQuery({ ...orgMembersQuery(me, orgId), enabled: !isNew && membersReadable(me, orgId) })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))

  const allApps = AsyncResult.isSuccess(apps) ? apps.value : []
  const registered = useMemo(() => new Set(allApps.flatMap((a) => a.permissions)), [allApps])
  const appList: PickerApp[] = useMemo(
    () => allApps
      .map((a) => ({ app: a.app, displayName: a.displayName, descriptions: a.descriptions, permissions: a.permissions.filter((p) => !administersAuth(p)) }))
      .filter((a) => a.permissions.length),
    [allApps],
  )
  const grantableSet = useMemo(() => new Set(appList.flatMap((a) => a.permissions)), [appList])
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  const catalogFailed = AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)
  const role: OrgRole | undefined = !isNew ? roles.data?.find((r) => r.role === roleId || r.id === roleId) : undefined
  const stale = !isNew && roles.fetchStatus !== "idle"

  const nameId = useId()
  const [snapshot, setSnapshot] = useState<{ role: string; permissions: string[]; hasPermissions: boolean } | null>(null)
  const [name, setName] = useState("")
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [deletedElsewhere, setDeletedElsewhere] = useState(false)
  // Kept here and not in the picker: a failed refresh takes the picker off the page, not what was picked.
  const picks = useState<ReadonlyMap<string, boolean>>(new Map())
  const saving = useState(false)

  // Initialize from a fresh copy only; detect concurrent edits without overwriting unsaved work.
  useEffect(() => {
    if (isNew || !role || roles.fetchStatus !== "idle") return
    const perms = rolePerms(role) ?? []
    const hasPermissions = role.permission !== undefined
    if (!snapshot) {
      setSnapshot({ role: role.role, permissions: perms, hasPermissions })
      setSelected(new Set(perms))
      return
    }
    if (sortedKey(perms) !== sortedKey(snapshot.permissions)) {
      if (sortedKey(selected) === sortedKey(snapshot.permissions)) {
        setSnapshot({ role: role.role, permissions: perms, hasPermissions })
        setSelected(new Set(perms))
        setConflict(null)
        setDeletedElsewhere(false)
      } else {
        setConflict("Someone else changed this role while you were editing. Reload it to see the latest version before saving.")
      }
    }
  }, [isNew, role, roles.fetchStatus, snapshot, selected])

  useEffect(() => {
    if (isNew || !snapshot || roles.fetchStatus !== "idle" || roles.isError) return
    if (roles.isSuccess && !role) {
      setDeletedElsewhere(true)
      setConflict("This role was deleted elsewhere.")
    }
  }, [isNew, snapshot, roles.fetchStatus, roles.isSuccess, roles.isError, role])

  const baseSet = useMemo(() => new Set(snapshot?.permissions ?? []), [snapshot])
  const added = useMemo(() => [...selected].filter((p) => !baseSet.has(p)).length, [selected, baseSet])
  const removed = useMemo(() => [...baseSet].filter((p) => !selected.has(p)).length, [selected, baseSet])
  const dirty = isNew ? name.trim().length > 0 || selected.size > 0 : snapshot !== null && (added > 0 || removed > 0)


  const trimmed = name.trim()
  const nameValid = !isNew || (ROLE_NAME_RE.test(trimmed) && !trimmed.startsWith("platform_"))
  const extraCounts = useMemo(
    () => ready ? countExtraPermissions(selected, grantableSet, registered) : { unregistered: 0, disallowed: 0, total: 0 },
    [ready, selected, grantableSet, registered],
  )
  const canSave = canEdit && ready && !stale && !conflict && nameValid && (isNew || dirty)

  const memberItems = members.data?.items ?? []
  const membersMore = members.data?.more === true
  const holders = useMemo(
    () => role ? memberItems.filter((m) => tokens(m.role).includes(role.role)) : [],
    [memberItems, role],
  )
  const exactPeopleCount = members.isSuccess && !membersMore ? holders.length : undefined
  const tabPeopleBadge = members.isSuccess
    ? (membersMore ? (holders.length > 0 ? `${holders.length}+` : undefined) : String(holders.length))
    : undefined

  const canSetMemberRole = (m: OrgMember) => {
    if (!canManagePeople || m.user.id === me.user.id || isStaff(m.role)) return false
    const active = org ? org.eligible !== false : members.data?.eligible !== false
    if (!active) return false
    return (isOwner(myRole) && canEdit) || !isOwner(m.role)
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
    setError(null)
    setConflict(null)
    setDeletedElsewhere(false)
    const res = await roles.refetch()
    const fresh = res.data?.find((r) => r.role === roleId || r.id === roleId)
    if (fresh) {
      const perms = rolePerms(fresh) ?? []
      setSnapshot({ role: fresh.role, permissions: perms, hasPermissions: fresh.permission !== undefined })
      setSelected(new Set(perms))
    } else if (res.isSuccess) {
      setDeletedElsewhere(true)
      setConflict("This role was deleted elsewhere.")
    }
  }

  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError(null)
    // Saving writes the whole role: verify the server copy has not changed since we opened it.
    if (!isNew && role && snapshot) {
      try {
        const latest = await json<OrgRole[]>(`/api/auth/organization/list-roles?${new URLSearchParams({ organizationId: orgId })}`)
        const current = latest.find((r) => r.role === role.role || r.id === role.id)
        if (!current) {
          setDeletedElsewhere(true)
          setConflict("This role was deleted elsewhere.")
          setBusy(false)
          return
        }
        const currentPerms = rolePerms(current) ?? []
        if (sortedKey(currentPerms) !== sortedKey(snapshot.permissions)) {
          setConflict("Someone else changed this role while you were editing. Reload it to see the latest version before saving.")
          setBusy(false)
          return
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not verify the current role before saving.")
        setBusy(false)
        return
      }
    }
    // Never drop vanished or disallowed permissions silently: send the full selection as-is.
    const nextList = [...selected].filter((p) => !BUILTIN.has(p.split(":")[0]!)).sort()
    const permission = toMap(nextList)
    const call = role
      ? ba("/organization/update-role", { organizationId: orgId, roleName: role.role, data: { permission } })
      : ba("/organization/create-role", { organizationId: orgId, role: trimmed, permission })
    try {
      await Effect.runPromise(call)
      toast.success(`Role ${role?.role ?? trimmed} saved. Members get it at their next token refresh.`)
      if (isNew) {
        allowLeave()
      } else if (role) {
        setSnapshot({ role: role.role, permissions: nextList, hasPermissions: true })
        setSelected(new Set(nextList))
        setConflict(null)
        setDeletedElsewhere(false)
      }
      await refresh()
      if (isNew) {
        void navigate({ to: "/orgs/$orgId/roles", params: { orgId: slug }, replace: true })
      } else {
        setBusy(false)
      }
    } catch (e) {
      const raw = (e as { message?: string })?.message ?? ""
      if (/unregistered permission/i.test(raw)) {
        const bad = [...selected].filter((p) => !registered.has(p))
        setError(
          bad.length > 0
            ? `Remove permissions that are no longer registered before saving: ${bad.join(", ")}.`
            : "Remove permissions that are no longer registered before saving.",
        )
      } else if (/outside org ceiling/i.test(raw)) {
        setError("Some selected permissions can’t be given in this organization.")
      } else {
        setError(raw || "Could not save the role.")
      }
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!role) return
    setError(null)
    try {
      await Effect.runPromise(ba("/organization/delete-role", { organizationId: orgId, roleName: role.role }))
      toast.success(`Role ${role.role} deleted`)
      allowLeave()
      await refresh()
      void navigate({ to: "/orgs/$orgId/roles", params: { orgId: slug }, replace: true })
    } catch (e) {
      setError((e as { message?: string })?.message ?? "Could not delete the role.")
    }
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
      <EmptyState icon={KeyRound} title="You can’t create roles here" description="Only an owner or admin of this organization can create roles." />
    </>
  } else if (!isNew && rolesSource(me, orgId) === undefined) {
    body = <>
      {crumb}
      <EmptyState icon={KeyRound} title="You can’t see custom roles here" description="Your access doesn’t include this organization’s custom roles." />
    </>
  } else if (!isNew && (roles.isPending || (roles.isSuccess && !snapshot && role))) {
    body = <>
      {crumb}
      <QueryState pending pendingLabel="Loading role" error={null} errorTitle="Could not load custom roles." onRetry={() => void roles.refetch()}>{null}</QueryState>
    </>
  } else if (!isNew && roles.isError) {
    body = <>
      {crumb}
      <QueryState pending={false} error={roles.error} errorTitle="Could not load custom roles." onRetry={() => void roles.refetch()} retrying={roles.isFetching}>{null}</QueryState>
    </>
  } else if (!isNew && !role && !snapshot) {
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
    const canSeePermissions = isNew || !!snapshot?.hasPermissions || role?.permission !== undefined

    const permissionsBody = (
      <div className="space-y-4">
        {catalogFailed && (
          <p role="alert" className="text-sm text-destructive">Could not load the apps, so permissions can’t be edited. Reload the page to try again.</p>
        )}
        {conflict && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{conflict}</span>
              {role && !deletedElsewhere && (
                <Button type="button" variant="outline" size="sm" onClick={() => void reloadRole()}>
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
                    Use 2 to 32 lowercase letters, numbers, underscores or hyphens, starting with a letter.
                  </p>
                )}
              </Field>
            )}
            {extraCounts.total > 0 && (
              <Alert>
                <AlertDescription>{extraNoticeText(extraCounts.unregistered, extraCounts.disallowed)}</AlertDescription>
              </Alert>
            )}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {catalogFailed ? null : !AsyncResult.isSuccess(apps) || !AsyncResult.isSuccess(ceiling) ? (
              <Skeleton className="h-32 w-full" aria-label="Loading permissions" />
            ) : (
              <PermissionPicker
                apps={appList}
                registered={registered}
                allApps={allApps}
                selected={selected}
                stored={snapshot?.permissions}
                allowed={(p) => allows(ceiling.value, p)}
                orgId={orgId}
                orgName={org?.name}
                canOpenAppsAndFeatures={!!me.orgRead}
                readOnly={!canEdit || busy || !!conflict}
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
            title={isNew ? "New role" : role?.role ?? snapshot?.role ?? "Role"}
            description={isNew ? "Pick what this role can do in each app. Changes reach members within 5 minutes." : undefined}
            actions={!isNew && canEdit && role && !deletedElsewhere && (
              <ConfirmButton
                mode="hold"
                label="Delete"
                variant="outline"
                className="text-tone-error hover:text-tone-error"
                disabled={stale || busy}
                aria-label={`Delete ${role.role}`}
                description={exactPeopleCount !== undefined
                  ? `Delete ${role.role}. People with this role now: ${exactPeopleCount}. They lose what it allows.`
                  : `Delete ${role.role}. People with this role lose what it allows.`}
                onConfirm={remove}
              />
            )}
          />
        </div>

        {isNew ? (
          permissionsBody
        ) : (
          <Tabs
            value={tab}
            onValueChange={(next) => {
              if (next === "permissions" || next === "people") {
                void navigate({
                  to: "/orgs/$orgId/roles/$roleId",
                  params: { orgId: slug, roleId: role?.role ?? snapshot?.role ?? roleId! },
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
              <p className="text-sm text-muted-foreground">Choose who holds this role. Changes reach them within 5 minutes.</p>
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
                        disabled={stale}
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
                    <ul className="divide-y rounded-lg border text-sm">
                      {holders.map((m) => (
                        <li key={m.id} className="min-w-0 px-4 py-1">
                          <Person name={m.user.name} email={m.user.email} picture={m.image} you={m.user.id === me.user.id} />
                        </li>
                      ))}
                    </ul>
                  )}
                  {membersMore && <p className="text-xs text-muted-foreground">Only the first 1,000 members can be chosen here.</p>}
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
