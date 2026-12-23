import { useId, useState, type FormEvent } from "react"
import { Link } from "@tanstack/react-router"
import { queryOptions, useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { AppWindow, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyRow, EmptyState } from "@/components/ui/empty-state"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { platformOrgGrantable, TEMPLATE_MAX } from "../../../../shared/grants.ts"
import { QueryState } from "../components/query-state"
import { ConfirmButton } from "../confirm"
import { appsAtom, ceilingAtom } from "../data"
import { ApiError, json, orgMembersQuery, path, useRefreshAccess, type OrgMember } from "../directory-data"
import { PageHeader, useMe } from "../shell"
import { PermissionGrid, PermissionList, type AppPerms } from "./permission-grid"

type Template = { id: string; name: string; permissions: string[]; version: number }
type AccessSet = Template & { members: string[] }

const setPath = (orgId: string, id?: string, member?: string) =>
  `${path("orgs", orgId)}/templates${id ? `/${id}` : ""}${member ? `/members/${encodeURIComponent(member)}` : ""}`
// ponytail: one request per set for its people; an organization has a handful. Return them with the list if that changes.
const setsQuery = (orgId: string, userId: string) => queryOptions({
  queryKey: ["org", orgId, "templates", userId],
  retry: false,
  queryFn: async ({ signal }): Promise<AccessSet[]> => {
    const { items } = await json<{ items: Template[] }>(setPath(orgId), { signal })
    return Promise.all(items.map(async (t) => ({ ...t, members: (await json<{ items: { member_id: string }[] }>(setPath(orgId, t.id), { signal })).items.map((m) => m.member_id) })))
  },
})
/** The id is permanent and appears in tokens as `template_<id>`. */
const idFor = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 48).replace(/_+$/, "") || `set_${crypto.randomUUID().slice(0, 8)}`
const nameOf = (m: OrgMember) => m.user.name || m.user.email || "Unnamed user"
const message = (e: unknown) => e instanceof Error ? e.message : "Could not save the change."

/** The platform organization's app access: named sets of app permissions, given to its members one by one. Its roles stay
 *  about administering Auth (CONSOLE §0.2). Other organizations give app access through their own roles. */
export function AppAccess({ orgId }: { orgId: string }) {
  const me = useMe()
  const allowed = !!me.orgManage && !!me.orgs.find((o) => o.id === orgId)?.pinned
  const refresh = useRefreshAccess()
  const sets = useQuery({ ...setsQuery(orgId, me.user.id), enabled: allowed })
  const people = useQuery({ ...orgMembersQuery(me, orgId), enabled: allowed })
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const [editing, setEditing] = useState<AccessSet | "new" | null>(null)
  if (!allowed) return <EmptyState icon={AppWindow} title="You can’t manage app access here" description="Platform administrators manage it, in the Noovoleum organization. Other organizations give app access through their roles." />

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const known = new Set(appList.flatMap((a) => a.permissions))
  // Only what the server accepts here: never a permission that administers Auth.
  const grantable = appList.map((a) => ({ app: a.app, permissions: a.permissions.filter(platformOrgGrantable) })).filter((a) => a.permissions.length)
  const within = (p: string) => AsyncResult.isSuccess(ceiling) && (ceiling.value.everything || ceiling.value.permissions.includes(p))
  const ready = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  // A fresh installation allows this organization only what administers Auth.
  const noneAllowed = ready && !grantable.some((a) => a.permissions.some(within))
  const newButton = <Button disabled={!ready || noneAllowed} onClick={() => setEditing("new")}><Plus aria-hidden />New access set</Button>
  return (
    <>
      <PageHeader title="App access" description="Choose which apps people here can open. This never lets anyone administer Auth." actions={!!sets.data?.length && newButton} />
      {(AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)) && <p role="alert" className="text-sm text-destructive">Could not load the apps, so access sets can’t be created or edited. Reload the page to try again.</p>}
      {noneAllowed && <p role="status" className="text-sm text-muted-foreground">{grantable.length
        ? <>This organization isn’t allowed any app permissions yet. Allow them under <Link className="underline underline-offset-4" to="/orgs/$orgId/ceiling" params={{ orgId }}>Allowed permissions</Link> first.</>
        : "No app has registered permissions yet."}</p>}
      <QueryState pending={sets.isPending || people.isPending} pendingLabel="Loading app access" error={sets.error ?? people.error} errorTitle="Could not load app access"
        onRetry={() => { void sets.refetch(); void people.refetch() }} retrying={sets.isFetching || people.isFetching}>
        {sets.data?.length === 0
          ? <EmptyState icon={AppWindow} title="No access sets yet" description="An access set is a named list of app permissions, for example “Warden users”. Create one, then add people to it." action={newButton} />
          : <div className="grid items-start gap-4 xl:grid-cols-2">
              {sets.data?.map((s) => <SetCard key={s.id} orgId={orgId} set={s} people={people.data?.items ?? []} more={people.data?.more === true} known={known}
                stale={sets.fetchStatus !== "idle"} canEdit={ready} edit={() => setEditing(s)} refresh={refresh} />)}
            </div>}
      </QueryState>
      {editing && <SetDialog orgId={orgId} set={editing === "new" ? null : editing} apps={grantable} allowed={within}
        onClose={async (saved) => { if (saved) await refresh(); setEditing(null) }} />}
    </>
  )
}

function SetCard({ orgId, set, people, more, known, stale, canEdit, edit, refresh }: {
  orgId: string; set: AccessSet; people: OrgMember[]; more: boolean; known: ReadonlySet<string>; stale: boolean; canEdit: boolean; edit: () => void; refresh: () => Promise<unknown>
}) {
  const pickId = useId()
  const [pick, setPick] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inSet = people.filter((m) => set.members.includes(m.id)), others = people.filter((m) => !set.members.includes(m.id))
  const chosen = others.find((m) => m.id === pick)
  const unlisted = set.members.length - inSet.length
  const write = async (method: "PUT" | "DELETE", member: string | undefined, done: string) => {
    setError(null)
    setBusy(true)
    try {
      await json(setPath(orgId, set.id, member), { method, ...(method === "PUT" && { body: "{}" }) })
      toast.success(done)
      await refresh()
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  return (
    <Card role="region" aria-label={set.name}>
      <CardHeader>
        <CardTitle className="[overflow-wrap:anywhere]">{set.name}</CardTitle>
        <CardDescription>{set.permissions.length === 1 ? "1 permission" : `${set.permissions.length} permissions`} · {set.members.length === 1 ? "1 person" : `${set.members.length} people`}</CardDescription>
        <CardAction className="flex gap-1">
          {/* Nothing here acts while the sets are being read again; Edit also copies this one, and saving writes the whole copy. */}
          <Button variant="outline" size="sm" disabled={!canEdit || stale || busy} aria-label={`Edit ${set.name}`} onClick={edit}>Edit</Button>
          <ConfirmButton mode="hold" label="Delete" variant="ghost" size="sm" disabled={busy || stale} aria-label={`Delete ${set.name}`}
            description={`Delete ${set.name}. Everyone in it loses this access.`} onConfirm={() => write("DELETE", undefined, `${set.name} deleted`)} />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-4">
        <PermissionList perms={set.permissions} known={known} />
        {set.members.length === 0 ? <EmptyRow>No one has this access yet.</EmptyRow> : (
          <ul aria-label={`People with ${set.name}`} className="divide-y rounded-lg border">
            {inSet.map((m) => (
              <li key={m.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0 text-sm">
                  <div className="truncate font-medium" title={nameOf(m)}>{nameOf(m)}</div>
                  {m.user.email && m.user.name && <div className="truncate text-xs text-muted-foreground" title={m.user.email}>{m.user.email}</div>}
                </div>
                <ConfirmButton mode="hold" label="Remove" variant="ghost" size="sm" disabled={busy || stale} aria-label={`Remove ${nameOf(m)} from ${set.name}`}
                  description={`${nameOf(m)} loses this access. They stay in the organization.`} onConfirm={() => write("DELETE", m.id, `${nameOf(m)} removed from ${set.name}`)} />
              </li>
            ))}
            {unlisted > 0 && <li className="px-3 py-2 text-sm text-muted-foreground">{inSet.length ? "And " : ""}{unlisted} more, not in the first 100 members.</li>}
          </ul>
        )}
        <Field>
          <FieldLabel htmlFor={pickId}>Add a person</FieldLabel>
          <div className="flex gap-2">
            <Select value={pick} onValueChange={setPick} disabled={busy || !others.length}>
              <SelectTrigger id={pickId} className="min-w-0 flex-1"><SelectValue className={cn("block min-w-0 truncate", !chosen && "text-muted-foreground")}>{chosen ? nameOf(chosen) : others.length ? "Choose a member" : "Everyone here has it"}</SelectValue></SelectTrigger>
              <SelectContent className="max-w-[calc(100vw-2rem)]">
                {others.map((m) => <SelectItem key={m.id} value={m.id} label={nameOf(m)}>{nameOf(m)}{m.user.email && m.user.name ? ` · ${m.user.email}` : ""}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="outline" disabled={busy || stale || !chosen} aria-label={`Add to ${set.name}`}
              onClick={() => { if (chosen) void write("PUT", chosen.id, `${nameOf(chosen)} added to ${set.name}`).then(() => setPick("")) }}>Add</Button>
          </div>
        </Field>
        {/* ponytail: the member list stops at 100, so later members can't be picked. Search by email here when the organization outgrows it. */}
        {more && <p className="text-xs text-muted-foreground">Only the first 100 members can be chosen.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  )
}

/** Stays open until the page has read the sets again, like the role dialog. */
function SetDialog({ orgId, set, apps, allowed, onClose }: {
  orgId: string; set: AccessSet | null; apps: AppPerms[]; allowed: (p: string) => boolean; onClose: (saved: boolean) => void
}) {
  const nameId = useId()
  const [name, setName] = useState(set?.name ?? "")
  const [selected, setSelected] = useState(() => new Set(set?.permissions))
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
      await json(setPath(orgId, set?.id ?? idFor(name.trim())), { method: "PUT", body: JSON.stringify({ name: name.trim(), permissions, version: (set?.version ?? 0) + 1 }) })
      toast.success(`${name.trim()} saved`)
      onClose(true)
    } catch (e) {
      setError(e instanceof ApiError && e.code === "template_version" ? (set ? "Someone else changed this access set. Close this and open it again." : "Another access set has this name, a very similar one, or had it before. Choose a different name.") : message(e))
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose(false)}>
      <DialogContent className="max-h-[90svh] sm:max-w-3xl" initialFocus="content">
        <DialogHeader>
          <DialogTitle>{set ? `Edit ${set.name}` : "New access set"}</DialogTitle>
          <DialogDescription>{set ? "Changes reach everyone in this set within 5 minutes." : "Pick what it allows in each app. You add people afterwards."}</DialogDescription>
        </DialogHeader>
        <form className="grid min-h-0 gap-4" onSubmit={save}>
          <Field>
            <FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <Input id={nameId} disabled={busy} value={name} onChange={(e) => setName(e.target.value)} placeholder="Warden users" maxLength={100} autoComplete="off" autoFocus />
          </Field>
          <ScrollArea className="max-h-[50svh] pr-3">
            <PermissionGrid apps={apps} selected={selected} allowed={allowed} readOnly={busy}
              onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
          </ScrollArea>
          {dropped.length > 0 && <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Saving removes permissions this set can no longer give: {dropped.join(", ")}.{!permissions.length && " Choose at least one other permission to save."}</p>}
          {permissions.length > TEMPLATE_MAX && <p role="alert" className="text-sm text-destructive">An access set holds up to {TEMPLATE_MAX} permissions, and this one has {permissions.length}. Split it into two.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || !permissions.length || permissions.length > TEMPLATE_MAX}>{busy ? "Saving…" : "Save access set"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
