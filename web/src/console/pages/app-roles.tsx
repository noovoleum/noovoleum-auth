import { useId, useState, type FormEvent } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { KeyRound, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { toast } from "@/components/ui/toast"
import { platformOrgGrantable, TEMPLATE_MAX } from "../../../../shared/grants.ts"
import { AssignPicker } from "../components/assign-picker"
import { QueryState } from "../components/query-state"
import { ConfirmButton } from "../confirm"
import { appsAtom, ceilingAtom } from "../data"
import { ApiError, appRolePath, appRolesQuery, changeMemberRoles, json, orgMembersQuery, useRefreshAccess, type AppRole, type OrgMember } from "../directory-data"
import { PageHeader, SectionHeader, useMe } from "../shell"
import { PermissionGrid, PermissionList, type AppPerms } from "./permission-grid"

/** The id is permanent and appears in tokens as `template_<id>`. */
const idFor = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 48).replace(/_+$/, "") || `role_${crypto.randomUUID().slice(0, 8)}`
const nameOf = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const message = (e: unknown) => e instanceof Error ? e.message : "Could not save the change."

const AUTH_ROLES = [["Owner", "Everything in Auth"], ["Admin", "Users, organizations and applications"], ["Security", "Security settings, sessions and the audit log"], ["Auditor", "Reads everything, changes nothing"], ["Support", "Looks people up and ends their sessions"], ["Developer", "Internal developer pages"]] as const

/** Roles in the platform organization. Auth roles are fixed in code and given on Platform staff (CONSOLE §0.2); app roles are
 *  made here and can never carry anything that administers Auth. */
export function PlatformRoles({ orgId }: { orgId: string }) {
  const me = useMe()
  const allowed = me.orgManage === true
  const refresh = useRefreshAccess()
  const roles = useQuery({ ...appRolesQuery(orgId, me.user.id), enabled: allowed })
  const people = useQuery({ ...orgMembersQuery(me, orgId), enabled: allowed })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const [editing, setEditing] = useState<AppRole | "new" | null>(null)
  const [giving, setGiving] = useState<string | null>(null)

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const known = new Set(appList.flatMap((a) => a.permissions))
  // Only what the server accepts here: never a permission that administers Auth.
  const grantable = appList.map((a) => ({ app: a.app, permissions: a.permissions.filter(platformOrgGrantable) })).filter((a) => a.permissions.length)
  const within = (p: string) => AsyncResult.isSuccess(ceiling) && (ceiling.value.everything || ceiling.value.permissions.includes(p))
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  // A fresh installation allows this organization only what administers Auth.
  const noneAllowed = ready && !grantable.some((a) => a.permissions.some(within))
  const newButton = <Button disabled={!ready || noneAllowed} onClick={() => setEditing("new")}><Plus aria-hidden />New app role</Button>
  const given = roles.data?.find((r) => r.id === giving)
  return <>
    <PageHeader title="Roles" description="A role is a named list of permissions. A person can hold several." />
    <section className="grid gap-3" aria-labelledby="app-roles">
      <SectionHeader id="app-roles" title="App roles" description="What people here can open and do in your apps." actions={allowed && !!roles.data?.length && newButton} />
      {!allowed ? <p className="text-sm text-muted-foreground">Your access doesn’t include managing app roles.</p> : <>
        {(AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)) && <p role="alert" className="text-sm text-destructive">Could not load the apps, so roles can’t be created or edited. Reload the page to try again.</p>}
        {noneAllowed && <p role="status" className="text-sm text-muted-foreground">{grantable.length
          ? <>This organization isn’t allowed any app permissions yet. Allow them under <Link className="underline underline-offset-4" to="/orgs/$orgId/ceiling" params={{ orgId }}>Allowed permissions</Link> first.</>
          : "No app has registered permissions yet."}</p>}
        <QueryState pending={roles.isPending} pendingLabel="Loading app roles" error={roles.error} errorTitle="Could not load app roles" onRetry={() => void roles.refetch()} retrying={roles.isFetching}>
          {roles.data?.length === 0
            ? <EmptyState icon={KeyRound} title="No app roles yet" description="For example “Warden user”, which opens Warden. Create one, then give it to people." action={newButton} />
            : <Card className="gap-0 divide-y py-0">{roles.data?.map((r) => <AppRoleRow key={r.id} orgId={orgId} role={r} known={known} stale={roles.fetchStatus !== "idle"} canEdit={ready}
                edit={() => setEditing(r)} give={() => setGiving(r.id)} refresh={refresh} />)}</Card>}
        </QueryState>
      </>}
    </section>
    <section className="grid gap-3" aria-labelledby="auth-roles">
      <SectionHeader id="auth-roles" title="Auth roles" description="Fixed roles for running Auth itself." actions={me.platformRead && <Button asChild variant="outline"><Link to="/system/staff">Platform staff</Link></Button>} />
      <Card className="py-0"><dl className="divide-y text-sm">{AUTH_ROLES.map(([name, what]) => <div key={name} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[12rem_1fr]"><dt className="font-medium">{name}</dt><dd className="text-muted-foreground">{what}</dd></div>)}</dl></Card>
    </section>
    {editing && <AppRoleDialog orgId={orgId} role={editing === "new" ? null : editing} apps={grantable} allowed={within}
      onClose={async (saved) => { if (saved) await refresh(); setEditing(null) }} />}
    {given && <Dialog open onOpenChange={(open) => { if (!open) setGiving(null) }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>People with {given.name}</DialogTitle><DialogDescription>Choose who holds this role. Changes reach them within 5 minutes.</DialogDescription></DialogHeader>
        <QueryState pending={people.isPending} pendingLabel="Loading people" error={people.error} errorTitle="Could not load people" onRetry={() => void people.refetch()} retrying={people.isFetching}>
          <AssignPicker noun={{ one: "person", many: "people" }} held={new Set(given.members)} disabled={roles.fetchStatus !== "idle"}
            items={(people.data?.items ?? []).map((m) => ({ id: m.id, name: nameOf(m), group: "Members", detail: m.user.name ? m.user.email : undefined }))}
            save={async (add, remove) => {
              // One request per person: a refusal part way keeps what was saved, and the list is read again either way.
              try {
                for (const id of add) await changeMemberRoles(orgId, id, [given.id], [])
                for (const id of remove) await changeMemberRoles(orgId, id, [], [given.id])
                toast.success(`People with ${given.name} saved`)
              } finally { await refresh() }
            }} />
          {/* ponytail: the member list stops at 100. Search on the server when the organization outgrows it. */}
          {people.data?.more && <p className="text-xs text-muted-foreground">Only the first 100 members can be chosen here.</p>}
        </QueryState>
      </DialogContent>
    </Dialog>}
  </>
}

function AppRoleRow({ orgId, role, known, stale, canEdit, edit, give, refresh }: {
  orgId: string; role: AppRole; known: ReadonlySet<string>; stale: boolean; canEdit: boolean; edit: () => void; give: () => void; refresh: () => Promise<unknown>
}) {
  const [error, setError] = useState<string | null>(null)
  const remove = async () => {
    setError(null)
    try { await json(appRolePath(orgId, role.id), { method: "DELETE" }); toast.success(`${role.name} deleted`); await refresh() }
    catch (e) { setError(message(e)) }
  }
  return <div role="group" aria-label={role.name} className="grid gap-3 px-4 py-3 lg:grid-cols-[12rem_1fr_auto] lg:items-start">
    <div className="min-w-0"><p className="text-sm font-medium [overflow-wrap:anywhere]">{role.name}</p><p className="text-sm text-muted-foreground">{role.members.length === 1 ? "1 person" : `${role.members.length} people`}</p></div>
    <PermissionList perms={role.permissions} known={known} />
    {/* Nothing here acts while the roles are being read again; Edit also copies this one, and saving writes the whole copy. */}
    <div className="flex flex-wrap gap-1">
      <Button variant="outline" size="sm" disabled={stale} aria-label={`People with ${role.name}`} onClick={give}>People</Button>
      <Button variant="outline" size="sm" disabled={!canEdit || stale} aria-label={`Edit ${role.name}`} onClick={edit}>Edit</Button>
      <ConfirmButton mode="hold" label="Delete" variant="ghost" size="sm" disabled={stale} aria-label={`Delete ${role.name}`} description={`Delete ${role.name}. People with this role now: ${role.members.length}. They lose what it allows.`} onConfirm={remove} />
    </div>
    {error && <p role="alert" className="text-sm text-destructive lg:col-span-3">{error}</p>}
  </div>
}

/** Stays open until the page has read the roles again, like the role dialog. */
function AppRoleDialog({ orgId, role, apps, allowed, onClose }: {
  orgId: string; role: AppRole | null; apps: AppPerms[]; allowed: (p: string) => boolean; onClose: (saved: boolean) => void
}) {
  const nameId = useId()
  const [name, setName] = useState(role?.name ?? "")
  const [selected, setSelected] = useState(() => new Set(role?.permissions))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The server refuses a permission its app no longer registers or this organization is no longer allowed, so an edit drops it.
  const offered = new Set(apps.flatMap((a) => a.permissions).filter(allowed))
  const permissions = [...selected].filter((p) => offered.has(p)), dropped = [...selected].filter((p) => !offered.has(p))
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await json(appRolePath(orgId, role?.id ?? idFor(name.trim())), { method: "PUT", body: JSON.stringify({ name: name.trim(), permissions, version: (role?.version ?? 0) + 1 }) })
      toast.success(`${name.trim()} saved`)
      onClose(true)
    } catch (e) {
      setError(e instanceof ApiError && e.code === "template_version" ? (role ? "Someone else changed this role. Close this and open it again." : "Another role has this name, a very similar one, or had it before. Choose a different name.") : message(e))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose(false)}>
      <DialogContent className="max-h-[90svh] sm:max-w-3xl" initialFocus="content">
        <DialogHeader>
          <DialogTitle>{role ? `Edit ${role.name}` : "New app role"}</DialogTitle>
          <DialogDescription>{role ? "Changes reach everyone with this role within 5 minutes." : "Pick what it allows in each app. You choose the people afterwards."}</DialogDescription>
        </DialogHeader>
        <form className="grid min-h-0 gap-4" onSubmit={save}>
          <Field>
            <FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <Input id={nameId} disabled={busy} value={name} onChange={(e) => setName(e.target.value)} placeholder="Warden user" maxLength={100} autoComplete="off" autoFocus />
          </Field>
          <ScrollArea className="max-h-[50svh] pr-3">
            <PermissionGrid apps={apps} selected={selected} allowed={allowed} readOnly={busy}
              onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
          </ScrollArea>
          {dropped.length > 0 && <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Saving removes permissions this role can no longer give: {dropped.join(", ")}.{!permissions.length && " Choose at least one other permission to save."}</p>}
          {permissions.length > TEMPLATE_MAX && <p role="alert" className="text-sm text-destructive">A role holds up to {TEMPLATE_MAX} permissions, and this one has {permissions.length}. Split it into two.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || !permissions.length || permissions.length > TEMPLATE_MAX}>{busy ? "Saving…" : "Save role"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
