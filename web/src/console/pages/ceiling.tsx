import { useEffect, useState } from "react"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { PageHeader, useMe } from "../shell"
import { appsAtom, ceilingAtom, setCeiling, toMap } from "../data"
import { PermissionGrid } from "./permission-grid"

export function CeilingPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const apps = useAtomValue(appsAtom)
  const ceiling = useAtomValue(ceilingAtom(orgId))
  const refresh = useAtomRefresh(ceilingAtom(orgId))
  const save = useAtomSet(setCeiling, { mode: "promiseExit" })
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const everything = AsyncResult.isSuccess(ceiling) && ceiling.value.everything
  useEffect(() => {
    if (AsyncResult.isSuccess(ceiling)) setSelected(new Set(ceiling.value.everything ? appList.flatMap((a) => a.permissions) : ceiling.value.permissions))
  }, [ceiling, apps])
  const admin = me.user.platformAdmin

  return (
    <>
      <PageHeader title="Ceiling" description="The most this organisation can ever grant, whatever its own roles say. Set by Noovoleum platform admins."
        actions={admin && !everything && (
          <Button onClick={() => save({ params: { orgId }, payload: { permissions: toMap(selected) } }).then((x) => {
            if (x._tag === "Success") { toast.success("Ceiling saved. Applies at each member's next token refresh."); refresh() }
            else toast.error("Could not save the ceiling")
          })}>Save ceiling</Button>
        )} />
      {everything && <Alert><AlertDescription>This is the platform organisation: its ceiling is every registered permission.</AlertDescription></Alert>}
      {!admin && <Alert><AlertDescription>Read only. Ask a Noovoleum platform admin to change this ceiling.</AlertDescription></Alert>}
      <div>
        <PermissionGrid apps={appList} selected={selected} readOnly={!admin || everything}
          onToggle={(p, on) => setSelected((s) => { const n = new Set(s); on ? n.add(p) : n.delete(p); return n })} />
      </div>
    </>
  )
}
