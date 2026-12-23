import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Effect } from "effect"
import { KeyRound, Plus } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Field, FieldLabel } from "@/components/ui/field"
import { ScrollArea } from "@/components/ui/scroll-area"
import { isOrgAdmin, PageHeader, useMe } from "../shell"
import { BUILTIN, appsAtom, ba, ceilingAtom, fromMap, toMap } from "../data"
import { orgRolesQuery, rolesSource, useRefreshAccess, type OrgRole } from "../directory-data"
import { PlatformRoles } from "./app-roles"
import { PermissionList, PermissionGrid } from "./permission-grid"

export function Roles({ orgId }: { orgId: string }) {
  return useMe().orgs.find((o) => o.id === orgId)?.pinned ? <PlatformRoles orgId={orgId} /> : <TenantRoles orgId={orgId} />
}

function TenantRoles({ orgId }: { orgId: string }) {
  const me = useMe()
  const refresh = useRefreshAccess()
  const roles = useQuery(orgRolesQuery(me, orgId))
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const [editing, setEditing] = useState<OrgRole | "new" | null>(null)
  // The server takes role writes from this organization's own owners and admins, and none on the platform organization.
  const org = me.orgs.find((o) => o.id === orgId)
  const canEdit = !!org && !org.pinned && isOrgAdmin(org.role)

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const known = new Set(appList.flatMap((a) => a.permissions))
  const allowed = (p: string) => !AsyncResult.isSuccess(ceiling) || ceiling.value.everything || ceiling.value.permissions.includes(p)

  const isEmpty = roles.data?.length === 0

  return (
    <>
      <PageHeader title="Roles" description="Each organisation defines its own roles. Changes reach members within 5 minutes, at their next token refresh."
        actions={canEdit && !isEmpty && <Button onClick={() => setEditing("new")}><Plus aria-hidden /> New role</Button>} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Built-in roles</CardTitle><CardDescription>In every organisation, not editable.</CardDescription></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p><span className="font-mono">owner</span> <span className="text-muted-foreground">· everything up to the ceiling</span></p>
            <p><span className="font-mono">admin</span> <span className="text-muted-foreground">· manages members and roles</span></p>
            <p><span className="font-mono">member</span> <span className="text-muted-foreground">· no app access until given a role</span></p>
          </CardContent>
        </Card>
        {rolesSource(me, orgId) === undefined
          ? <EmptyState icon={KeyRound} title="You can’t see custom roles here" description="Your access doesn’t include this organization’s custom roles." />
          : roles.isPending ? <Card className="animate-pulse" />
          : roles.isError ? <Card><CardContent role="alert" className="text-destructive">Could not load custom roles. {roles.error.message}</CardContent></Card>
          : roles.data.length === 0
            ? (
              <EmptyState
                icon={KeyRound}
                title="No custom roles yet"
                description="Custom roles bundle app permissions so members receive only the access their work requires."
                action={canEdit
                  ? <Button onClick={() => setEditing("new")}><Plus aria-hidden />New role</Button>
                  : <Button asChild variant="outline"><Link to="/orgs/$orgId/ceiling" params={{ orgId }}>View allowed permissions</Link></Button>}
              />
            )
            : roles.data.map((r) => {
                const perms = fromMap(r.permission ?? {}).filter((p) => !BUILTIN.has(p.split(":")[0]!)).sort()
                return (
                  <Card key={r.id}>
                    <CardHeader className="flex flex-row items-start justify-between">
                      <div><CardTitle className="font-mono">{r.role}</CardTitle><CardDescription>{r.permission ? `${perms.length} permissions` : "Only members of this organization can see its permissions."}</CardDescription></div>
                      {/* Not while the roles are being read again: the dialog copies this row, and saving writes the whole copy. */}
                      {canEdit && <Button variant="outline" size="sm" disabled={roles.fetchStatus !== "idle"} onClick={() => setEditing(r)}>Edit</Button>}
                    </CardHeader>
                    {r.permission && <CardContent><PermissionList perms={perms} known={known} /></CardContent>}
                  </Card>
                )
              })}
      </div>
      {editing && (
        <RoleDialog orgId={orgId} role={editing === "new" ? null : editing} apps={appList} allowed={allowed}
          onClose={async (saved) => { if (saved) await refresh(); setEditing(null) }} />
      )}
    </>
  )
}

/** Stays open until the page has read the roles again: the row behind it still holds the old permissions, and saving from
 *  that copy would bring back one just removed. */
function RoleDialog({ orgId, role, apps, allowed, onClose }: {
  orgId: string
  role: OrgRole | null
  apps: ReadonlyArray<{ app: string; permissions: readonly string[] }>
  allowed: (p: string) => boolean
  onClose: (saved: boolean) => void
}) {
  const [name, setName] = useState(role?.role ?? "")
  const [selected, setSelected] = useState(() => new Set(role ? fromMap(role.permission ?? {}) : []))
  const [busy, setBusy] = useState(false)
  const save = () => {
    setBusy(true)
    const permission = toMap([...selected].filter((p) => !BUILTIN.has(p.split(":")[0]!)))
    const call = role
      ? ba("/organization/update-role", { organizationId: orgId, roleName: role.role, data: { permission } })
      : ba("/organization/create-role", { organizationId: orgId, role: name.trim(), permission })
    Effect.runPromise(call)
      .then(() => { toast.success(`Role ${role?.role ?? name} saved. Members get it at their next token refresh.`); onClose(true) })
      .catch((e: { message: string }) => { toast.error(e.message); setBusy(false) })
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose(false)}>
      <DialogContent className="max-h-[90svh] sm:max-w-3xl" initialFocus="content">
        <DialogHeader>
          <DialogTitle>{role ? <>Edit <span className="font-mono">{role.role}</span></> : "New role"}</DialogTitle>
          <DialogDescription>Pick what this role can do in each app. Locked cells are above this organisation's ceiling.</DialogDescription>
        </DialogHeader>
        {!role && (
          <Field>
            <FieldLabel htmlFor="role-name">Name</FieldLabel>
            <Input id="role-name" disabled={busy} value={name} onChange={(e) => setName(e.target.value)} placeholder="site_manager" className="font-mono" autoFocus />
          </Field>
        )}
        <ScrollArea className="max-h-[55svh] pr-3">
          <PermissionGrid apps={apps} selected={selected} allowed={allowed} readOnly={busy}
            onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
        </ScrollArea>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onClose(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy || (!role && !/^[a-z][a-z0-9_-]{1,31}$/.test(name.trim()))}>{busy ? "Saving…" : "Save role"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
