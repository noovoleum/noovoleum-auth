// What an organization has: the apps and features its roles can be made of (its ceiling, CONTRACT §3.5). An instance admin sets
// it from the organization's page (CONSOLE §2 page 3); the organization itself only sees which apps it has. A plan would fill it in.
import { useMemo, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Cause, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Plus, ShieldHalf } from "lucide-react"
import { Alert, AlertDescription, Button, Card, EmptyState, Skeleton, toast } from "@noovoleum/ui"
import { platformOrgGrantable } from "../../../../shared/grants.ts"
import { APPS_AND_FEATURES, PageHeader, SectionHeader, useMe } from "../shell"
import { allows, appDisplayNames, appsAtom, ceilingAtom, setCeiling, toMap } from "../data"
import { PermissionPicker } from "../components/permission-picker"

const list = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names)
/** What administers Auth is no feature: an ordinary organization can never use it (CONTRACT §3.5), and in Noovoleum's own,
 *  where it is what instance admins act by, a save here could lock them all out. The CLI sets it. */
const administersAuth = (p: string) => /^(auth|platform|system):/.test(p)

/** Every app `offered` here, with how much of it the organization has. Undefined until both answers are in. */
function useOrgApps(orgId: string, offered: (p: string) => boolean) {
  const apps = useAtomValue(appsAtom), ceiling = useAtomValue(ceilingAtom(orgId))
  const retryApps = useAtomRefresh(appsAtom), retryCeiling = useAtomRefresh(ceilingAtom(orgId))
  const failed = AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling)
  const has = (p: string) => AsyncResult.isSuccess(ceiling) && allows(ceiling.value, p)
  const items = !failed && AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
    ? apps.value.map((a) => ({
        app: a.app,
        displayName: a.displayName,
        descriptions: a.descriptions,
        permissions: a.permissions.filter(offered),
      })).filter((a) => a.permissions.length)
        .map((a) => ({ ...a, had: a.permissions.filter(has).length }))
    : undefined
  return { items, failed, retry: () => { retryApps(); retryCeiling() } }
}

const Failed = ({ retry }: { retry: () => void }) => <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
  <span>Could not load apps and features.</span><Button variant="outline" size="sm" onClick={retry}>Retry</Button>
</div>

/** On an organization's page in Instance settings. */
export function OrgAppsSection({ orgId }: { orgId: string }) {
  const me = useMe()
  const { items, failed, retry } = useOrgApps(orgId, (p) => !administersAuth(p))
  const names = useMemo(() => appDisplayNames(items ?? []), [items])
  return <section className="space-y-3" aria-labelledby="org-apps">
    <SectionHeader id="org-apps" title={APPS_AND_FEATURES} description="What this organization can use. No role there can allow more than this."
      actions={!!items?.length && <Button asChild variant="outline"><Link to="/system/organizations/$id/apps" params={{ id: orgId }}>{me.ceilingManage ? "Change" : "View"}</Link></Button>} />
    {failed ? <Failed retry={retry} />
      : !items ? <Skeleton className="h-24 w-full" aria-label="Loading apps and features" />
      : !items.length ? <p className="text-sm text-muted-foreground">No app has registered permissions yet.</p>
      : <Card className="gap-0 py-0"><ul aria-label={APPS_AND_FEATURES} className="divide-y text-sm">
          {items.map((a) => {
            const info = names.get(a.app)
            return <li key={a.app} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5">
              <span className="font-medium">
                {info?.name ?? a.app}
                {info?.disambiguate && <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{info.disambiguate}</span>}
              </span>
              {a.had ? <span className="tabular-nums">{a.had === a.permissions.length ? "All features" : `${a.had} of ${a.permissions.length} features`}</span>
                : <span className="text-muted-foreground">Not included</span>}
            </li>
          })}
        </ul></Card>}
  </section>
}

/** On an organization's own pages: which apps it has, and who adds more. */
export function OrgAppsNote({ orgId, pinned }: { orgId: string; pinned: boolean }) {
  const me = useMe()
  const { items } = useOrgApps(orgId, pinned ? platformOrgGrantable : (p) => !administersAuth(p))
  const names = useMemo(() => appDisplayNames(items ?? []), [items])
  if (!items?.length) return null
  const had = items.filter((a) => a.had).map((a) => names.get(a.app)?.text ?? a.app)
  return <p className="text-sm text-muted-foreground">
    {had.length ? `This organization has ${list(had)}.` : "This organization has no apps yet, so roles have nothing to open."}{" "}
    {me.orgRead ? <Link className="underline underline-offset-4" to="/system/organizations/$id/apps" params={{ id: orgId }}>{APPS_AND_FEATURES}</Link>
      : "To add more, contact Noovoleum."}
  </p>
}

export function OrgAppsPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const apps = useAtomValue(appsAtom), ceiling = useAtomValue(ceilingAtom(orgId))
  const refreshApps = useAtomRefresh(appsAtom), refresh = useAtomRefresh(ceilingAtom(orgId))
  const save = useAtomSet(setCeiling, { mode: "promiseExit" })
  // As stored: with what is not shown here, and with each `*`, which also covers what an app adds later.
  // Null while clean so the very first render after load already reflects `stored` without an effect flash.
  const [draft, setDraft] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const loaded = AsyncResult.isSuccess(apps) && AsyncResult.isSuccess(ceiling)
  const everything = AsyncResult.isSuccess(ceiling) && ceiling.value.everything
  const all = AsyncResult.isSuccess(apps) ? apps.value : []
  const appList = useMemo(
    () => all.map((a) => ({
      app: a.app,
      displayName: a.displayName,
      descriptions: a.descriptions,
      permissions: a.permissions.filter((p) => !administersAuth(p)),
    })).filter((a) => a.permissions.length),
    [all],
  )
  const stored = AsyncResult.isSuccess(ceiling) ? ceiling.value.permissions : undefined
  const selected = draft ?? (stored ? [...stored] : [])
  const covers = (rows: readonly string[], p: string) => everything || allows({ everything: false, permissions: rows }, p)
  const known = useMemo(() => all.flatMap((a) => a.permissions), [all])
  const knownSet = useMemo(() => new Set(known), [known])
  const applyToggle = (rows: string[], p: string, on: boolean) => {
    if (on) return covers(rows, p) ? rows : [...rows, p]
    // A `*` that covers it gives way to the other features it covers now.
    const [gone, kept] = [rows.filter((r) => covers([r], p)), rows.filter((r) => !covers([r], p))]
    return [...new Set([...kept, ...known.filter((k) => k !== p && covers(gone, k))])]
  }
  const toggle = (p: string, on: boolean) => setDraft((prev) => applyToggle(prev ?? (stored ? [...stored] : []), p, on))
  const toggleMany = (changes: ReadonlyArray<{ permission: string; on: boolean }>) =>
    setDraft((prev) => changes.reduce((acc, c) => applyToggle(acc, c.permission, c.on), prev ?? (stored ? [...stored] : [])))

  const vanishedStored = useMemo(
    () => (stored ?? []).filter((p) => !administersAuth(p) && !p.includes("*") && !knownSet.has(p)),
    [stored, knownSet],
  )
  const effectiveSelected = useMemo(() => {
    const out = new Set<string>()
    for (const p of known) if (!administersAuth(p) && covers(selected, p)) out.add(p)
    for (const p of selected) if (!administersAuth(p) && !p.includes("*") && !knownSet.has(p)) out.add(p)
    return out
  }, [known, knownSet, selected, everything])

  const changed = !!stored && draft !== null && (
    known.some((p) => covers(stored, p) !== covers(draft, p))
    || vanishedStored.some((p) => stored.includes(p) !== draft.includes(p))
  )
  if (!me.orgRead) return <p role="alert">You don’t have access to this directory.</p>
  const canEdit = !!me.ceilingManage && !everything
  const submit = async () => {
    setBusy(true)
    const done = await save({ params: { orgId }, payload: { permissions: toMap(selected) } })
    setBusy(false)
    if (done._tag === "Success") { toast.success("Apps and features saved. Members get the change within 5 minutes."); setDraft(null); refresh(); return }
    const error = Option.getOrUndefined(Cause.findErrorOption(done.cause))
    toast.error(error?._tag === "Forbidden" ? error.message : "Could not save apps and features")
  }
  return <>
    <PageHeader title={APPS_AND_FEATURES} description="What this organization can use. No role there can allow more than this."
      // Only over a ceiling that has been read: saving replaces the whole of it.
      actions={canEdit && loaded && (appList.length > 0 || vanishedStored.length > 0) && <Button disabled={busy || ceiling.waiting || !changed} onClick={() => void submit()}>{busy ? "Saving…" : "Save"}</Button>} />
    {everything && <Alert><AlertDescription>This organization has everything, including apps added later.</AlertDescription></Alert>}
    {!me.ceilingManage && <p className="text-sm text-muted-foreground">You can view this. Changing it needs the Instance manager or Instance owner role.</p>}
    {AsyncResult.isFailure(apps) || AsyncResult.isFailure(ceiling) ? <Failed retry={() => { refreshApps(); refresh() }} />
      : !loaded ? <Skeleton className="h-40 w-full" aria-label="Loading apps and features" />
      : !appList.length && !vanishedStored.length ? <EmptyState icon={ShieldHalf} title="No app permissions registered yet"
          description="Apps publish the features that can be included here. There is nothing to choose until one does."
          action={me.appManage
            ? <Button asChild><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
            : <Button asChild variant="outline"><Link to="/system/organizations/$id" params={{ id: orgId }}>View organization</Link></Button>} />
      : <PermissionPicker
          apps={appList}
          registered={knownSet}
          allApps={all}
          selected={effectiveSelected}
          stored={vanishedStored}
          hideWildcards
          readOnly={!canEdit || busy}
          onToggle={toggle}
          onToggleMany={toggleMany}
        />}
  </>
}
