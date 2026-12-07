import { useEffect, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Plus, ShieldHalf } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, useMe } from "../shell"
import { appsAtom, ceilingAtom, setCeiling, toMap } from "../data"
import { PermissionGrid } from "./permission-grid"

export function CeilingPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const apps = useAtomValue(appsAtom)
  const refreshApps = useAtomRefresh(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const refresh = useAtomRefresh(ceilingAtom(orgId))
  const save = useAtomSet(setCeiling, { mode: "promiseExit" })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const hasPermissions = appList.some((a) => a.permissions.length > 0)
  const everything = AsyncResult.isSuccess(ceiling) && ceiling.value.everything
  useEffect(() => {
    if (AsyncResult.isSuccess(ceiling)) setSelected(new Set(ceiling.value.everything ? appList.flatMap((a) => a.permissions) : ceiling.value.permissions))
  }, [ceiling, apps])
  const admin = me.user.platformAdmin

  return (
    <>
      <PageHeader title="Ceiling" description="The most this organisation can ever grant, whatever its own roles say. Set by Noovoleum platform admins."
        actions={admin && !everything && AsyncResult.isSuccess(apps) && hasPermissions && (
          <Button className="pointer-coarse:h-11" onClick={() => save({ params: { orgId }, payload: { permissions: toMap(selected) } }).then((x) => {
            if (x._tag === "Success") { toast.success("Ceiling saved. Applies at each member's next token refresh."); refresh() }
            else toast.error("Could not save the ceiling")
          })}>Save ceiling</Button>
        )} />
      {everything && <Alert><AlertDescription>This is the platform organisation: its ceiling is every registered permission.</AlertDescription></Alert>}
      {!admin && <Alert><AlertDescription>Read only. Ask a Noovoleum platform admin to change this ceiling.</AlertDescription></Alert>}
      {AsyncResult.isFailure(apps) ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span>Could not load registered app permissions.</span>
          <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={refreshApps}>Retry</Button>
        </div>
      ) : !AsyncResult.isSuccess(apps) ? (
        <Skeleton className="h-40 w-full" aria-label="Loading permissions" />
      ) : !hasPermissions ? (
        <EmptyState
          icon={ShieldHalf}
          title="No app permissions registered yet"
          description="An organization ceiling caps permissions published by registered apps, so there is nothing to restrict until an app registers permissions."
          action={me.appManage
            ? <Button asChild className="pointer-coarse:h-11"><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
            : me.appRead
              ? <Button asChild variant="outline" className="pointer-coarse:h-11"><Link to="/applications" search={{ q: "" }}>View applications</Link></Button>
              : <Button asChild variant="outline" className="pointer-coarse:h-11"><Link to="/orgs/$orgId/roles" params={{ orgId }}>View roles</Link></Button>}
        />
      ) : (
        <div>
          <PermissionGrid apps={appList} selected={selected} readOnly={!admin || everything}
            onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
        </div>
      )}
    </>
  )
}
