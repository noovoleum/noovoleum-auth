import { useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { KeyRound, Plus } from "lucide-react"
import {
  Alert, AlertDescription, Button, EmptyState, Field, FieldLabel, Input, QueryState, Skeleton, Tabs, TabsContent,
  TabsList, TabsTrigger, toast,
} from "@noovoleum/ui"
import { PLATFORM_DESCRIPTION } from "../../../../shared/platform-roles.ts"
import { platformOrgGrantable, TEMPLATE_MAX } from "../../../../shared/grants.ts"
import { AssignPicker } from "../components/assign-picker"
import { countExtraPermissions, extraNoticeText, PermissionPicker, type PickerApp } from "../components/permission-picker"
import { ConfirmButton } from "../confirm"
import { allows, appsAtom, ceilingAtom } from "../data"
import {
  ApiError, INSTANCE_ROLE, staffQuery, appRolePath, appRolesQuery, changeMemberRoles, json, orgMembersQuery, useRefreshAccess,
  type AppRole, type OrgMember,
} from "../directory-data"
import { orgRef, PageHeader, useMe } from "../shell"
import { OrgAppsNote } from "./ceiling"
import { RolesTable, UnsavedBar, useUnsavedLeaveGuard, type RoleListRow, type RolePerson } from "./role-parts"

/** The id is permanent and appears in tokens as `template_<id>`. */
const idFor = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 48).replace(/_+$/, "") || `role_${crypto.randomUUID().slice(0, 8)}`
const nameOf = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const message = (e: unknown) => e instanceof Error ? e.message : "Could not save the change."
const sortedKey = (xs: Iterable<string>) => [...new Set(xs)].sort().join("\n")

/** Roles in the platform organization. Who administers Auth is set on Instance admins (CONSOLE §0.2) and is read-only here; these roles
 *  open apps and can never carry anything that administers Auth. */
export function PlatformRoles({ orgId }: { orgId: string }) {
  const me = useMe()
  const slug = orgRef(me, orgId)
  const allowed = me.orgManage === true
  const roles = useQuery({ ...appRolesQuery(orgId, me.user.id), enabled: allowed })
  const people = useQuery({ ...orgMembersQuery(me, orgId), enabled: allowed })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const registered = useMemo(() => new Set(appList.flatMap((a) => a.permissions)), [appList])
  // Only what the server accepts here: never a permission that administers Auth.
  const grantable: PickerApp[] = useMemo(
    () => appList
      .map((a) => ({ app: a.app, displayName: a.displayName, descriptions: a.descriptions, permissions: a.permissions.filter(platformOrgGrantable) }))
      .filter((a) => a.permissions.length),
    [appList],
  )
  const within = (p: string) => AsyncResult.isSuccess(ceiling) && allows(ceiling.value, p)
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  // A fresh installation allows this organization only what administers Auth.
  const noneAllowed = ready && !grantable.some((a) => a.permissions.some(within))
  const stale = roles.fetchStatus !== "idle"
  const access = AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling) ? "Could not load access" : ready ? undefined : "Loading access…"
  const newDisabled = !ready || noneAllowed || stale
  const newButton = newDisabled
    ? <Button disabled><Plus aria-hidden />New role</Button>
    : <Button asChild><Link to="/orgs/$orgId/roles/-/new" params={{ orgId: slug }}><Plus aria-hidden />New role</Link></Button>

  const membersById = useMemo(() => {
    const map = new Map<string, RolePerson>()
    for (const m of people.data?.items ?? []) {
      map.set(m.id, { id: m.id, name: nameOf(m), email: m.user.email, image: m.image })
    }
    return map
  }, [people.data?.items])

  const staff = useQuery(staffQuery(me))
  const instance: RoleListRow[] = Object.keys(PLATFORM_DESCRIPTION).map((id) => ({
    key: id, name: INSTANCE_ROLE[id]!, instance: id,
    people: me.platformRead && staff.isSuccess ? staff.data.items.filter((m) => m.roles.includes(id)) : undefined,
    peopleMore: staff.data?.more,
    peopleNote: !me.platformRead ? "Not available" : staff.isPending ? "Loading…" : staff.isError ? "Unavailable" : undefined,
  }))
  const tableRows: RoleListRow[] = useMemo(
    () => (roles.data ?? []).map((r) => ({
      key: r.id,
      name: r.name,
      permissions: r.permissions,
      peopleCount: r.members.length,
      people: people.isSuccess
        ? r.members.map((id) => membersById.get(id) ?? { id, name: id })
        : undefined,
    })),
    [roles.data, people.isSuccess, membersById],
  )

  return <>
    <PageHeader title="Roles" description="What people here can open and do in your apps. A person can hold several."
      actions={allowed && roles.isSuccess && newButton}
      count={allowed && roles.isSuccess ? `${instance.length + tableRows.length} roles · ${instance.length} built-in` : `${instance.length} built-in`} />
    <OrgAppsNote orgId={orgId} pinned />
    <div className="rounded-lg border bg-muted/50 px-3 py-2 text-[13px] text-muted-foreground">
      Instance roles are built in. Assign them on {me.platformRead ? <Link className="underline" to="/system/staff">Instance admins</Link> : "Instance admins"},
      except Developer, which is set under {me.userRead ? <Link className="underline" to="/system/users">Users</Link> : "Users"}.
      Instance owners and managers can also manage single sign-on for every other organization.
      {me.platformRead && staff.isSuccess && staff.data.more && " Counts cover only the first 200 instance admins."}
    </div>
    <RolesTable orgId={orgId} rows={[...instance, ...(allowed && roles.isSuccess ? tableRows : [])]} apps={grantable} known={registered} stale={stale} access={access} />
    <section className="grid gap-3" aria-label="Roles">
      {!allowed ? <p className="text-sm text-muted-foreground">Your access doesn’t include managing roles here.</p> : <>
        {(AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)) && <p role="alert" className="text-sm text-destructive">Could not load the apps, so roles can’t be created or edited. Reload the page to try again.</p>}
        {ready && !grantable.length && <p role="status" className="text-sm text-muted-foreground">No app has registered permissions yet.</p>}
        <QueryState pending={roles.isPending} pendingLabel="Loading roles" error={roles.error} errorTitle="Could not load roles" onRetry={() => void roles.refetch()} retrying={roles.isFetching}>
          {roles.data?.length === 0 && <p className="text-sm text-muted-foreground">No app roles yet</p>}
        </QueryState>
      </>}
    </section>
  </>
}

/** Platform org role create (`/roles/-/new`) and detail (`/roles/$roleId` with Permissions + People tabs). */
export function PlatformRolePage({ orgId, roleId, tab }: { orgId: string; roleId: string | null; tab: "permissions" | "people" }) {
  const me = useMe()
  const navigate = useNavigate()
  const refresh = useRefreshAccess()
  const slug = orgRef(me, orgId)
  const allowed = me.orgManage === true
  const isNew = roleId === null

  const roles = useQuery({ ...appRolesQuery(orgId, me.user.id), enabled: allowed && !isNew })
  const people = useQuery({ ...orgMembersQuery(me, orgId), enabled: allowed && !isNew })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const registered = useMemo(() => new Set(appList.flatMap((a) => a.permissions)), [appList])
  const grantable: PickerApp[] = useMemo(
    () => appList
      .map((a) => ({ app: a.app, displayName: a.displayName, descriptions: a.descriptions, permissions: a.permissions.filter(platformOrgGrantable) }))
      .filter((a) => a.permissions.length),
    [appList],
  )
  const grantableSet = useMemo(() => new Set(grantable.flatMap((a) => a.permissions)), [grantable])
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  const catalogFailed = AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)
  const role: AppRole | undefined = !isNew ? roles.data?.find((r) => r.id === roleId) : undefined

  const nameId = useId()
  // Snapshot of the role when the draft was initialized from a fresh read.
  const [snapshot, setSnapshot] = useState<{ name: string; permissions: string[]; version: number; uid?: string } | null>(null)
  const [name, setName] = useState("")
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [deletedElsewhere, setDeletedElsewhere] = useState(false)
  // Kept here and not in the picker: a failed refresh takes the picker off the page, not what was picked.
  const picks = useState<ReadonlyMap<string, boolean>>(new Map())
  const saving = useState(false)
  // Compared with the role itself: the picker drops picks that are already true, but it is off the page while the people cannot be read.
  const peopleDirty = !!role && [...picks[0]].some(([id, on]) => role.members.includes(id) !== on)

  const stale = !isNew && roles.fetchStatus !== "idle"
  const remade = !isNew && !!role?.uid && !!snapshot?.uid && role.uid !== snapshot.uid
  const trimmed = name.trim()

  // Initialize from a fresh copy only; detect concurrent version changes without overwriting unsaved edits.
  useEffect(() => {
    if (isNew || !role || roles.fetchStatus !== "idle") return
    if (!snapshot) {
      setSnapshot({ name: role.name, permissions: [...role.permissions], version: role.version, uid: role.uid })
      setName(role.name)
      setSelected(new Set(role.permissions))
      return
    }
    // Same id and name, another role: the old word was deleted and made anew under the same id. Never save the old
    // draft or picks into it; Reload role stays available to adopt the new role.
    if (role.uid && snapshot.uid && role.uid !== snapshot.uid) {
      setDeletedElsewhere(false)
      setConflict("This role was deleted and made anew.")
      return
    }
    if (role.version !== snapshot.version) {
      const sameDraft = trimmed === snapshot.name && sortedKey(selected) === sortedKey(snapshot.permissions)
      if (sameDraft) {
        setSnapshot({ name: role.name, permissions: [...role.permissions], version: role.version, uid: role.uid })
        setName(role.name)
        setSelected(new Set(role.permissions))
        setConflict(null)
        setDeletedElsewhere(false)
      } else {
        setConflict("Someone else changed this role while you were editing. Reload it to see the latest version before saving.")
      }
    }
  }, [isNew, role, roles.fetchStatus, snapshot, trimmed, selected])

  // Detect deletion elsewhere while editing.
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
  const nameChanged = !isNew && snapshot !== null && trimmed !== snapshot.name
  const dirty = isNew ? trimmed.length > 0 || selected.size > 0 : snapshot !== null && (added > 0 || removed > 0 || nameChanged)

  const { allowLeave, dialog: leaveDialog } = useUnsavedLeaveGuard(dirty || peopleDirty)

  const extraCounts = useMemo(
    () => ready ? countExtraPermissions(selected, grantableSet, registered) : { unregistered: 0, disallowed: 0, total: 0 },
    [ready, selected, grantableSet, registered],
  )
  const unregisteredSelected = useMemo(() => [...selected].filter((p) => !registered.has(p) && !p.includes("*")), [selected, registered])
  const tooMany = selected.size > TEMPLATE_MAX
  const canSave = ready && !stale && !conflict && !remade && trimmed.length > 0 && selected.size > 0 && !tooMany && (isNew || dirty)

  const discard = () => {
    setError(null)
    if (isNew) {
      setName("")
      setSelected(new Set())
    } else if (snapshot) {
      setName(snapshot.name)
      setSelected(new Set(snapshot.permissions))
    }
  }

  const reloadRole = async () => {
    setError(null)
    setConflict(null)
    setDeletedElsewhere(false)
    const res = await roles.refetch()
    const fresh = res.data?.find((r) => r.id === roleId)
    if (fresh) {
      setSnapshot({ name: fresh.name, permissions: [...fresh.permissions], version: fresh.version, uid: fresh.uid })
      setName(fresh.name)
      setSelected(new Set(fresh.permissions))
      if (fresh.uid !== snapshot?.uid) picks[1](new Map())
    } else if (res.isSuccess) {
      setDeletedElsewhere(true)
      setConflict("This role was deleted elsewhere.")
    }
  }

  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError(null)
    const targetId = isNew ? idFor(trimmed) : roleId!
    const nextVersion = (snapshot?.version ?? 0) + 1
    // Send the full selection without silently dropping unregistered or disallowed permissions.
    const permissions = [...selected].sort()
    try {
      await json(appRolePath(orgId, targetId), {
        method: "PUT",
        body: JSON.stringify({ name: trimmed, permissions, version: nextVersion, ...(isNew || !snapshot?.uid ? {} : { uid: snapshot.uid }) }),
      })
      toast.success(`${trimmed} saved`)
      if (isNew) {
        allowLeave()
      } else {
        setName(trimmed)
        setSnapshot({ name: trimmed, permissions, version: nextVersion, uid: snapshot?.uid })
        setSelected(new Set(permissions))
        setConflict(null)
        setDeletedElsewhere(false)
      }
      await refresh()
      if (isNew) {
        void navigate({ to: "/orgs/$orgId/roles/$roleId", params: { orgId: slug, roleId: targetId }, search: { tab: "permissions" }, replace: true })
      } else {
        setBusy(false)
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "template_changed") {
        await refresh()
      } else if (e instanceof ApiError && e.code === "template_version") {
        if (isNew) {
          setError("Another role has this name, a very similar one, or had it before. Choose a different name.")
        } else {
          setConflict("Someone else changed this role while you were editing. Reload it to see the latest version before saving.")
        }
      } else if (e instanceof ApiError && e.code === "invalid_template") {
        setError("Some selected permissions can’t be part of a role. Remove them before saving.")
      } else if (e instanceof ApiError && e.code === "outside_ceiling") {
        setError(
          unregisteredSelected.length > 0
            ? `Remove permissions that are no longer registered before saving: ${unregisteredSelected.join(", ")}.`
            : "One or more selected permissions are outside this organization’s apps and features.",
        )
      } else {
        setError(message(e))
      }
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!role) return
    setError(null)
    try {
      await json(appRolePath(orgId, role.id), { method: "DELETE" })
      toast.success(`${role.name} deleted`)
      allowLeave()
      await refresh()
      void navigate({ to: "/orgs/$orgId/roles", params: { orgId: slug }, replace: true })
    } catch (e) {
      setError(message(e))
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
  if (!allowed) {
    body = <>
      {crumb}
      <PageHeader title="Roles" />
      <p className="text-sm text-muted-foreground">Your access doesn’t include managing roles here.</p>
    </>
  } else if (!isNew && (roles.isPending || (roles.isSuccess && !snapshot && role))) {
    body = <>
      {crumb}
      <QueryState pending pendingLabel="Loading role" error={null} errorTitle="Could not load role" onRetry={() => void roles.refetch()}>{null}</QueryState>
    </>
  } else if (!isNew && roles.isError) {
    body = <>
      {crumb}
      <QueryState pending={false} error={roles.error} errorTitle="Could not load role" onRetry={() => void roles.refetch()} retrying={roles.isFetching}>{null}</QueryState>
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
    const heading = isNew ? (trimmed || "New role") : (trimmed || "Unnamed role")
    const peopleCount = role?.members.length ?? 0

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
        <Field>
          <FieldLabel htmlFor={nameId}>Name</FieldLabel>
          <Input
            id={nameId}
            disabled={busy || !!conflict}
            value={name}
            onChange={(e) => { setError(null); setName(e.target.value) }}
            placeholder="Warden user"
            maxLength={100}
            autoComplete="off"
          />
        </Field>
        {extraCounts.total > 0 && (
          <Alert>
            <AlertDescription>{extraNoticeText(extraCounts.unregistered, extraCounts.disallowed)}</AlertDescription>
          </Alert>
        )}
        {tooMany && (
          <p role="alert" className="text-sm text-destructive">
            A role holds up to {TEMPLATE_MAX} permissions, and this one has {selected.size}. Split it into two.
          </p>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {catalogFailed ? null : !AsyncResult.isSuccess(apps) || !AsyncResult.isSuccess(ceiling) ? (
          <Skeleton className="h-32 w-full" aria-label="Loading permissions" />
        ) : (
          <PermissionPicker
            apps={grantable}
            registered={registered}
            allApps={appList}
            selected={selected}
            stored={snapshot?.permissions}
            allowed={(p) => allows(ceiling.value, p)}
            orgId={orgId}
            orgName={me.orgs.find((o) => o.id === orgId)?.name}
            canOpenAppsAndFeatures={!!me.orgRead}
            readOnly={busy || !!conflict}
            onToggle={toggle}
            onToggleMany={toggleMany}
          />
        )}
      </div>
    )

    body = (
      <div className="space-y-4">
        <div>
          {crumb}
          <PageHeader
            title={heading}
            description={isNew ? "Pick what it allows in each app. You choose the people afterwards." : undefined}
            actions={!isNew && role && !deletedElsewhere && !remade && (
              <ConfirmButton
                mode="hold"
                label="Delete"
                variant="outline"
                className="text-tone-error hover:text-tone-error"
                disabled={stale || busy}
                aria-label={`Delete ${role.name}`}
                description={`Delete ${role.name}. People with this role now: ${peopleCount}. They lose what it allows.`}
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
                  params: { orgId: slug, roleId: roleId! },
                  search: { tab: next },
                  replace: true,
                })
              }
            }}
          >
            <TabsList variant="line" className="w-full justify-start border-b">
              <TabsTrigger value="permissions" className="flex-none px-3">
                Permissions
                {dirty && tab !== "permissions" && (
                  <>
                    <span aria-hidden className="ml-1.5 inline-block size-1.5 rounded-full bg-primary" />
                    <span className="sr-only"> (unsaved changes)</span>
                  </>
                )}
              </TabsTrigger>
              <TabsTrigger value="people" className="flex-none px-3">
                People <span className="ml-1 text-xs text-muted-foreground tabular-nums">{peopleCount}</span>
              </TabsTrigger>
            </TabsList>
            <TabsContent value="permissions" className="pt-4">
              {permissionsBody}
            </TabsContent>
            <TabsContent value="people" keepMounted className="space-y-3 pt-4">
              {remade && (
                <Alert variant="destructive">
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>This role was deleted and made anew.</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => void reloadRole()}>
                      Reload role
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              <p className="text-sm text-muted-foreground">Choose who holds this role. Changes reach them within 5 minutes.</p>
              <QueryState
                pending={people.isPending}
                pendingLabel="Loading people"
                error={people.error}
                errorTitle="Could not load people"
                onRetry={() => void people.refetch()}
                retrying={people.isFetching}
              >
                {role && (
                  <AssignPicker
                    noun={{ one: "person", many: "people" }}
                    held={new Set(role.members)}
                    disabled={stale || deletedElsewhere || remade}
                    picks={picks}
                    saving={saving}
                    partial={people.data?.more === true}
                    items={(people.data?.items ?? []).map((m) => ({
                      id: m.id,
                      name: nameOf(m),
                      group: "Members",
                      detail: m.user.name ? m.user.email : undefined,
                      person: { name: m.user.name, email: m.user.email, picture: m.image },
                    }))}
                    save={async (add, removeIds) => {
                      const uids = snapshot?.uid ? { [role.id]: snapshot.uid } : undefined
                      try {
                        for (const id of add) await changeMemberRoles(orgId, id, [role.id], [], uids)
                        for (const id of removeIds) await changeMemberRoles(orgId, id, [], [role.id], uids)
                        toast.success(`People with ${role.name} saved`)
                      } finally {
                        await refresh()
                      }
                    }}
                  />
                )}
                {people.data?.more && <p className="text-xs text-muted-foreground">Only the first 1,000 members can be chosen here.</p>}
              </QueryState>
            </TabsContent>
          </Tabs>
        )}

        {dirty && (isNew || tab === "permissions") && (
          <UnsavedBar
            added={added}
            removed={removed}
            nameChanged={nameChanged}
            isNew={isNew}
            selectedCount={selected.size}
            peopleCount={peopleCount}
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
