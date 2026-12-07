import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Effect } from "effect"
import { KeyRound, Plus } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { PageHeader, useMe } from "../shell"
import { BUILTIN, appsAtom, ba, ceilingAtom, fromMap, rolesAtom, toMap, type OrgRole } from "../data"
import { PermissionList, PermissionGrid } from "./permission-grid"

export function Roles({ orgId }: { orgId: string }) {
  const me = useMe()
  const roles = useAtomValue(rolesAtom(orgId))
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const refresh = useAtomRefresh(rolesAtom(orgId))
  const [editing, setEditing] = useState<OrgRole | "new" | null>(null)
  const myRole = me.orgs.find((o) => o.id === orgId)?.role ?? ""
  const canEdit = me.user.platformAdmin || /owner|admin/.test(myRole)

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const known = new Set(appList.flatMap((a) => a.permissions))
  const allowed = (p: string) => !AsyncResult.isSuccess(ceiling) || ceiling.value.everything || ceiling.value.permissions.includes(p)

  const isEmpty = AsyncResult.isSuccess(roles) && roles.value.length === 0

  return (
    <>
      <PageHeader title="Roles" description="Each organisation defines its own roles. Changes reach members within 5 minutes, at their next token refresh."
        actions={canEdit && !isEmpty && <Button className="pointer-coarse:h-11" onClick={() => setEditing("new")}><Plus aria-hidden /> New role</Button>} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="gap-3">
          <CardHeader><CardTitle>Built-in roles</CardTitle><CardDescription>In every organisation, not editable.</CardDescription></CardHeader>
          <CardContent className="grid gap-2 text-sm">
            <p><span className="font-mono">owner</span> <span className="text-muted-foreground">· everything up to the ceiling</span></p>
            <p><span className="font-mono">admin</span> <span className="text-muted-foreground">· manages members and roles</span></p>
            <p><span className="font-mono">member</span> <span className="text-muted-foreground">· no app access until given a role</span></p>
          </CardContent>
        </Card>
        {AsyncResult.builder(roles)
          .onInitial(() => <Card className="animate-pulse" />)
          .onError((e) => <Card><CardContent className="text-destructive">{e.message}</CardContent></Card>)
          .onSuccess((rs) => rs.length === 0
            ? (
              <EmptyState
                icon={KeyRound}
                title="No custom roles yet"
                description="Custom roles bundle app permissions so members receive only the access their work requires."
                action={canEdit
                  ? <Button className="pointer-coarse:h-11" onClick={() => setEditing("new")}><Plus aria-hidden />New role</Button>
                  : <Button asChild variant="outline" className="pointer-coarse:h-11"><Link to="/orgs/$orgId/ceiling" params={{ orgId }}>View allowed permissions</Link></Button>}
              />
            )
            : rs.map((r) => {
                const perms = fromMap(r.permission as Record<string, string[]>).filter((p) => !BUILTIN.has(p.split(":")[0]!)).sort()
                return (
                  <Card key={r.id} className="gap-3">
                    <CardHeader className="flex flex-row items-start justify-between">
                      <div><CardTitle className="font-mono">{r.role}</CardTitle><CardDescription>{perms.length} permissions</CardDescription></div>
                      {canEdit && <Button variant="outline" size="sm" onClick={() => setEditing(r)}>Edit</Button>}
                    </CardHeader>
                    <CardContent><PermissionList perms={perms} known={known} /></CardContent>
                  </Card>
                )
              }))
          .render()}
      </div>
      {editing && (
        <RoleDialog orgId={orgId} role={editing === "new" ? null : editing} apps={appList} allowed={allowed}
          onClose={(saved) => { setEditing(null); if (saved) refresh() }} />
      )}
    </>
  )
}

function RoleDialog({ orgId, role, apps, allowed, onClose }: {
  orgId: string
  role: OrgRole | null
  apps: ReadonlyArray<{ app: string; permissions: readonly string[] }>
  allowed: (p: string) => boolean
  onClose: (saved: boolean) => void
}) {
  const [name, setName] = useState(role?.role ?? "")
  const [selected, setSelected] = useState(() => new Set(role ? fromMap(role.permission as Record<string, string[]>) : []))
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
    <Dialog open onOpenChange={(o) => !o && onClose(false)}>
      <DialogContent className="max-h-[90svh] sm:max-w-3xl" initialFocus="content">
        <DialogHeader>
          <DialogTitle>{role ? <>Edit <span className="font-mono">{role.role}</span></> : "New role"}</DialogTitle>
          <DialogDescription>Pick what this role can do in each app. Locked cells are above this organisation's ceiling.</DialogDescription>
        </DialogHeader>
        {!role && (
          <div className="grid gap-2">
            <Label htmlFor="role-name">Name</Label>
            <Input id="role-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="site_manager" className="font-mono" autoFocus />
          </div>
        )}
        <ScrollArea className="max-h-[55svh] pr-3">
          <PermissionGrid apps={apps} selected={selected} allowed={allowed}
            onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
        </ScrollArea>
        <DialogFooter>
          <Button variant="outline" onClick={() => onClose(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy || (!role && !/^[a-z][a-z0-9_-]{1,31}$/.test(name.trim()))}>{busy ? "Saving…" : "Save role"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
