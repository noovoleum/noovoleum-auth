// What an organization has: the apps and features its roles can be made of (its ceiling, CONTRACT §3.5). An instance admin sets
// it from the organization's page (CONSOLE §2 page 3); the organization itself only sees which apps it has. A plan would fill it in.
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react"
import { Cause, Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Plus, ShieldHalf } from "lucide-react"
import { Alert, AlertDescription, Button, Card, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState, Field, FieldLabel, Input, Skeleton, toast } from "@noovoleum/ui"
import { platformOrgGrantable } from "../../../../shared/grants.ts"
import { APPS_AND_FEATURES, PageHeader, SectionHeader, useMe } from "../shell"
import { allows, appDisplayNames, appsAtom, ceilingAtom, setCeiling, splitPermission, toMap } from "../data"
import { niceLabel, PermissionPicker, resourceTitle, type PickerUsage, type PickerUsageRole } from "../components/permission-picker"
import { orgTemplatesQuery, saveOrgTemplate, type OrgTemplate, type OrgUsageRole, orgUsageQuery } from "../directory-data"
import { UnsavedBar, useUnsavedLeaveGuard } from "./role-parts"

const list = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names)
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** "Box: read", as the picker titles a feature and its action. */
const feature = (p: string) => {
  const [full, action] = splitPermission(p), app = p.split(":")[0]!
  return `${resourceTitle(full.startsWith(`${app}:`) ? full.slice(app.length + 1) : full)}: ${niceLabel(action).toLowerCase()}`
}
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

const EMPTY_USAGE: PickerUsage = { roles: [], people: 0 }

export function OrgAppsPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const cache = useQueryClient()
  const apps = useAtomValue(appsAtom), ceiling = useAtomValue(ceilingAtom(orgId))
  const refreshApps = useAtomRefresh(appsAtom), refresh = useAtomRefresh(ceilingAtom(orgId))
  const save = useAtomSet(setCeiling, { mode: "promiseExit" })
  const usage = useQuery(orgUsageQuery(orgId, me))
  // Templates to start from, and the template this organization has the same features as now. A failed read changes nothing else.
  const templates = useQuery({ ...orgTemplatesQuery(me.user.id), enabled: !!me.orgRead })
  // The list as it stands: not while it is being read again (or waits for the network to be), and not after that failed. The radios may show what was read
  // last; only what stands can be chosen.
  const listed = templates.isSuccess && templates.fetchStatus === "idle" ? templates.data ?? [] : []
  const shown = templates.data ?? []
  const [starting, setStarting] = useState(false)
  // The choice keeps the id and the version; the template is looked up in the current list, so one that is gone or
  // changed under the dialog is no longer chosen.
  const [choice, setChoice] = useState<{ id: string; version: number } | null>(null)
  const chosen = choice ? listed.find((t) => t.id === choice.id && t.version === choice.version) ?? null : null
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [templateName, setTemplateName] = useState("")
  const [templateDescription, setTemplateDescription] = useState("")
  const [templateError, setTemplateError] = useState<string | null>(null)
  const [templateBusy, setTemplateBusy] = useState(false)
  // Never claim old numbers or all-clear while a refresh is running or after one fails.
  const usageReady = usage.isSuccess && usage.fetchStatus === "idle"
  const used = usageReady ? usage.data : undefined
  // As stored: with what is not shown here, and with each `*`, which also covers what an app adds later.
  // Null while clean so the very first render after load already reflects `stored` without an effect flash.
  const [draft, setDraft] = useState<string[] | null>(null)
  // The list the draft started from: what `was` sends, so a save never overwrites a change made after this page read it.
  const [loadedWas, setLoadedWas] = useState<string[] | null>(null)
  const [conflict, setConflict] = useState(false)
  // Loading the current list: the draft, `was` and the notice stay until a fresh list has arrived; `refresh()` returns at once.
  const [loadingCurrent, setLoadingCurrent] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const loadBefore = useRef<typeof ceiling | null>(null)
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
  const appNames = useMemo(() => appDisplayNames(appList), [appList])
  const stored = AsyncResult.isSuccess(ceiling) ? ceiling.value.permissions : undefined
  // What the draft compares with: the list it started from. A failed read leaves `stored` unknown, but the draft (and the
  // question before leaving it) still stands on the list it started from.
  const base = loadedWas ?? stored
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
  const toggle = (p: string, on: boolean) => { setLoadedWas((w: string[] | null) => w ?? (stored ? [...stored] : null)); setDraft((prev: string[] | null) => applyToggle(prev ?? (stored ? [...stored] : []), p, on)) }
  const toggleMany = (changes: ReadonlyArray<{ permission: string; on: boolean }>) => {
    setLoadedWas((w: string[] | null) => w ?? (stored ? [...stored] : null))
    setDraft((prev: string[] | null) => changes.reduce((acc, c) => applyToggle(acc, c.permission, c.on), prev ?? (stored ? [...stored] : [])))
  }

  const vanished = (rows: readonly string[]) => rows.filter((p) => !administersAuth(p) && !p.includes("*") && !knownSet.has(p))
  const vanishedStored = useMemo(() => vanished(base ?? []), [base, knownSet])
  const effectiveSelected = useMemo(() => {
    const out = new Set<string>()
    for (const p of known) if (!administersAuth(p) && covers(selected, p)) out.add(p)
    for (const p of selected) if (!administersAuth(p) && !p.includes("*") && !knownSet.has(p)) out.add(p)
    return out
  }, [known, knownSet, selected, everything])

  const changed = !!base && draft !== null && (
    known.some((p) => covers(base, p) !== covers(draft, p))
    || vanishedStored.some((p) => base.includes(p) !== draft.includes(p))
  )
  // A fresh list has arrived (not the old answer, not the waiting one): replace the draft and go; on a failure all stays.
  useEffect(() => {
    if (!loadingCurrent) return
    if (ceiling.waiting || ceiling === loadBefore.current) return
    if (AsyncResult.isSuccess(ceiling)) {
      const rows = [...ceiling.value.permissions]
      setLoadedWas(rows); setDraft(rows); setConflict(false); setLoadFailed(false)
    } else if (AsyncResult.isFailure(ceiling)) setLoadFailed(true)
    setLoadingCurrent(false)
  }, [loadingCurrent, ceiling])
  const loadCurrent = () => {
    if (loadingCurrent) return
    loadBefore.current = ceiling
    setLoadFailed(false)
    setLoadingCurrent(true)
    refresh()
  }
  const canEdit = !!me.ceilingManage && !everything
  // A load starts from the stored rows and goes through the apps' features: it waits until both have arrived and are not being
  // read again, and for an idle editor.
  const ready = canEdit && loaded && !apps.waiting && !ceiling.waiting && !busy && !loadingCurrent

  // Templates: counted over the registered features without those that administer Auth, which is also what a load touches.
  const features = useMemo(() => known.filter((p) => !administersAuth(p)), [known])
  const templateChanges = (t: OrgTemplate) => features.map((p) => ({ permission: p, on: t.permissions.includes(p) }))
  /** The same rule as `changed`: a load that leaves every feature and every stored name as it is changes nothing. */
  const sameAsStored = (t: OrgTemplate) => {
    if (!stored) return false
    const loaded = templateChanges(t).reduce((rows, c) => applyToggle(rows, c.permission, c.on), [...stored])
    return known.every((p) => covers(stored, p) === covers(loaded, p)) && vanished(stored).every((p) => stored.includes(p) === loaded.includes(p))
  }
  const againstScreen = (t: OrgTemplate) => ({
    added: features.filter((p) => t.permissions.includes(p) && !covers(selected, p)).length,
    removed: features.filter((p) => !t.permissions.includes(p) && covers(selected, p)).length,
  })
  const load = (t: OrgTemplate) => {
    if (!ready || !stored) return // never unknown rows for an empty draft
    // The draft starts again from what is stored now, so `was` must too: a list read again in between is not a conflict.
    setLoadedWas([...stored])
    setDraft([...stored])
    toggleMany(templateChanges(t))
    setStarting(false)
  }
  // As with the usage above: not from an answer that is being read again or could not be.
  const sameNow = listed.find((t) => t.organizations.some((o) => o.id === orgId))
  const { dialog: leaveDialog } = useUnsavedLeaveGuard(
    changed && canEdit,
    "You have unsaved changes to apps and features. Leaving will discard them.",
  )
  // What a save takes away: features allowed now that the draft no longer allows, counted as the catalog names them.
  const taken = useMemo(
    () => draft !== null && base ? known.filter((p) => covers(base, p) && !covers(draft, p)) : [],
    [draft, base, known, everything],
  )
  const collidingFeatures = useMemo(() => {
    const byLabel = new Map<string, Set<string>>()
    for (const p of taken) {
      const lbl = feature(p), app = p.split(":")[0]!
      let appsForLabel = byLabel.get(lbl)
      if (!appsForLabel) { appsForLabel = new Set(); byLabel.set(lbl, appsForLabel) }
      appsForLabel.add(app)
    }
    return new Set([...byLabel.entries()].filter(([, s]) => s.size > 1).map(([lbl]) => lbl))
  }, [taken])
  const lostFeature = (p: string) => {
    const lbl = feature(p)
    if (!collidingFeatures.has(lbl)) return lbl
    const app = p.split(":")[0]!
    return `${appNames.get(app)?.text ?? app} — ${lbl}`
  }
  const addedCount = draft !== null && base ? known.filter((p) => !covers(base, p) && covers(draft, p)).length : 0
  const removedCount = taken.length + (draft !== null && base ? vanishedStored.filter((p) => base.includes(p) && !draft.includes(p)).length : 0)
  const submit = async () => {
    if (busy || loadingCurrent || conflict) return
    setBusy(true)
    const done = await save({ params: { orgId }, payload: { permissions: toMap(selected), was: loadedWas ?? stored } })
    setBusy(false)
    if (done._tag === "Success") {
      toast.success("Apps and features saved. Members get the change within 5 minutes.")
      setDraft(null); setLoadedWas(null)
      // Drop every organization's cached/in-flight usage so pre-save numbers never answer for the new limit, and the
      // templates' "same features now", which this save may have changed.
      void cache.resetQueries({ predicate: (q) => q.queryKey[0] === "org" && q.queryKey[2] === "usage" })
      void cache.invalidateQueries({ queryKey: ["org-templates"] })
      refresh()
      return
    }
    const error = Option.getOrUndefined(Cause.findErrorOption(done.cause))
    if (error?._tag === "Conflict" && error.code === "ceiling_changed") { setConflict(true); return }
    toast.error(error?._tag === "Forbidden" ? error.message : "Could not save apps and features")
  }

  // One entry per role (this org, below it, or subtree custom role from above), named with its organization when it is
  // another one, and linked only where a page for it exists (an app role has one in the platform organization only).
  const roleEntry = (r: OrgUsageRole): PickerUsageRole => ({
    key: `${r.kind}:${r.org_id}:${r.id}`,
    name: r.kind === "builtin" ? `${r.name} of ${r.org_name}` : r.org_id !== orgId ? `${r.name} (${r.org_name})` : r.name,
    people: r.holders.length,
    link: r.kind === "builtin" ? undefined
      : r.kind === "custom" || me.orgs.some((o) => o.id === r.org_id && o.pinned) ? { orgId: r.org_slug, roleId: r.id } : undefined,
  })
  // Who uses each app and each feature: built in place and people counted once per usage answer.
  const usageIndex = useMemo(() => {
    const appRoles = new Map<string, PickerUsageRole[]>(), appHolders = new Map<string, Set<string>>()
    const featRoles = new Map<string, PickerUsageRole[]>(), featHolders = new Map<string, Set<string>>()
    const add = (rolesMap: Map<string, PickerUsageRole[]>, holdersMap: Map<string, Set<string>>, k: string, entry: PickerUsageRole, holders: readonly string[]) => {
      let roles = rolesMap.get(k)
      if (!roles) { roles = []; rolesMap.set(k, roles) }
      roles.push(entry)
      let people = holdersMap.get(k)
      if (!people) { people = new Set(); holdersMap.set(k, people) }
      for (const h of holders) people.add(h)
    }
    for (const r of used?.roles.items ?? []) {
      const entry = roleEntry(r)
      const seen = new Set<string>()
      for (const p of r.permissions) {
        const [full] = splitPermission(p), app = p.split(":")[0]!
        const key = `${app}:${full.startsWith(`${app}:`) ? full.slice(app.length + 1) : full}`
        if (!seen.has(app)) { seen.add(app); add(appRoles, appHolders, app, entry, r.holders) }
        if (!seen.has(key)) { seen.add(key); add(featRoles, featHolders, key, entry, r.holders) }
      }
    }
    const finish = (rolesMap: Map<string, PickerUsageRole[]>, holdersMap: Map<string, Set<string>>) => {
      const out = new Map<string, PickerUsage>()
      for (const [k, roles] of rolesMap) out.set(k, { roles, people: holdersMap.get(k)!.size })
      return out
    }
    return { apps: finish(appRoles, appHolders), features: finish(featRoles, featHolders) }
  }, [used, me.orgs, orgId])
  const usageOf = (app: string, resource: string | null): PickerUsage | undefined =>
    // An app says "0 roles" once that is known; a feature without a role says nothing.
    resource === null ? usageIndex.apps.get(app) ?? (used ? EMPTY_USAGE : undefined) : usageIndex.features.get(`${app}:${resource}`)
  // Who loses what: the roles that grant a taken feature inside the limit, and the people holding them, counted once.
  const impact = useMemo(() => {
    if (!taken.length || !used) return undefined
    const gone = new Set(taken)
    const affected = used.roles.items.map((r) => ({ r, entry: roleEntry(r), lost: r.permissions.filter((p) => gone.has(p)) })).filter((x) => x.lost.length)
    return { affected, people: new Set(affected.flatMap((x) => x.r.holders)).size }
  }, [taken, used, me.orgs, orgId])
  const nameOf = (entry: PickerUsageRole) => entry.link
    ? <Link to="/orgs/$orgId/roles/$roleId" params={entry.link} search={{ tab: "permissions" }} className="inline-flex max-w-full touch:min-h-11 touch:items-center font-medium text-foreground underline underline-offset-4 [overflow-wrap:anywhere] hover:text-primary">{entry.name}</Link>
    : <span className="font-medium text-foreground [overflow-wrap:anywhere]">{entry.name}</span>
  const reach = !usageReady
    ? usage.isError && !usage.isFetching
      ? "Could not read who uses these features, so the effect is unknown."
      : "Still reading who uses these features, so the effect is unknown."
    : taken.length === 0
      ? "No existing role loses access. Reaches members within 5 minutes."
      : impact?.affected.length
        ? "Review the roles above before saving."
        : !used?.app_roles_included
          ? "No role listed here loses access. App roles are not listed, so the effect on them is unknown."
          : "No existing role loses access. Reaches members within 5 minutes."
  if (!me.orgRead) return <p role="alert">You don’t have access to this directory.</p>
  return <>
    {leaveDialog}
    <PageHeader title={APPS_AND_FEATURES} description="What this organization can use. No role there can allow more than this."
      actions={canEdit && loaded && <div className="flex flex-wrap gap-2">
        {shown.length > 0 && <Button variant="outline" disabled={loadingCurrent} onClick={() => { setChoice(null); setStarting(true); void templates.refetch() }}>Start from template</Button>}
        <Button variant="outline" disabled={loadingCurrent} onClick={() => { setTemplateName(""); setTemplateDescription(""); setTemplateError(null); setSavingTemplate(true) }}>Save as template</Button>
      </div>} />
    {sameNow && <p className="text-sm text-muted-foreground">Same features as the template <Link to="/system/organization-templates/$id" params={{ id: sameNow.id }} className="underline underline-offset-4 hover:text-foreground">{sameNow.name}</Link>.</p>}
    {everything && <Alert><AlertDescription>This organization has everything, including apps added later.</AlertDescription></Alert>}
    {conflict && <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <span>Somebody else changed the apps and features of this organization. Nothing was saved.</span>
        {loadFailed && <p className="mt-0.5">Could not load the current list. Try again.</p>}
      </div>
      <Button type="button" variant="outline" size="sm" disabled={loadingCurrent} onClick={loadCurrent}>{loadingCurrent ? "Loading…" : "Load the current list"}</Button>
    </AlertDescription></Alert>}
    {!me.ceilingManage && <p className="text-sm text-muted-foreground">You can view this. Changing it needs the Instance manager or Instance owner role.</p>}
    {usage.isError && !usage.isFetching && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
      <span>Could not load who uses these features.</span><Button variant="outline" size="sm" onClick={() => void usage.refetch()}>Retry</Button>
    </div>}
    {used && !used.app_roles_included && <p className="text-sm text-muted-foreground">App roles are not listed: your access doesn’t include them.</p>}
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
          readOnly={!canEdit || busy || ceiling.waiting || loadingCurrent}
          onToggle={toggle}
          onToggleMany={toggleMany}
          usage={usageOf}
        />}
    {changed && canEdit && <UnsavedBar
      added={addedCount}
      removed={removedCount}
      nameChanged={false}
      isNew={false}
      selectedCount={selected.length}
      canSave={loaded && !ceiling.waiting && !loadingCurrent && !conflict /* it would be refused again: load the current list first */}
      busy={busy}
      onDiscard={() => { setDraft(null); setLoadedWas(null); setConflict(false); setLoadFailed(false); setLoadingCurrent(false); loadBefore.current = null }}
      onSave={() => void submit()}
      saveLabel="Save"
      reach={reach}
      note={impact && impact.affected.length > 0 && (
        <div className="min-w-0 rounded-lg border border-tone-warning/30 bg-tone-warning/10 px-3 py-2 text-xs">
          <p className="font-semibold text-tone-warning">
            Taking away {count(taken.length, "feature")} affects {count(impact.affected.length, "role")} ({count(impact.people, "person", "people")}){impact.affected.some((x) => x.r.from_above) ? ":" : " in this organization and the organizations below:"}
          </p>
          <ul className="mt-1 grid max-h-36 gap-1 overflow-y-auto pr-1">
            {impact.affected.map(({ r, entry, lost }) => (
              <li key={entry.key} className="min-w-0 [overflow-wrap:anywhere]">
                {nameOf(entry)}{" "}
                <span className="text-muted-foreground">
                  ({count(r.holders.length, "person", "people")}) {r.from_above ? "loses access here to" : r.kind === "builtin" ? "lose" : "loses"} {lost.map(lostFeature).join(", ")}.
                </span>
              </li>
            ))}
          </ul>
          {!used?.app_roles_included && <p className="mt-1 text-muted-foreground">App roles are not listed, so more roles may be affected.</p>}
        </div>
      )}
    />}
    {starting && canEdit && <Dialog open onOpenChange={(open) => { if (!open) setStarting(false) }}><DialogContent>
      <DialogHeader><DialogTitle>Start from template</DialogTitle>
        <DialogDescription>The template’s features are copied into this page. Nothing changes for the organization until you save.</DialogDescription></DialogHeader>
      <fieldset className="space-y-2">
        <legend className="sr-only">Templates</legend>
        {shown.map((t) => <label key={t.id} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary">
          <input type="radio" name="org-template" className="mt-1" checked={choice?.id === t.id && choice.version === t.version} onChange={() => setChoice({ id: t.id, version: t.version })} />
          <span className="min-w-0"><span className="font-medium [overflow-wrap:anywhere]">{t.name}</span>
            {t.description && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{t.description}</span>}</span>
        </label>)}
      </fieldset>
      {templates.isError && templates.fetchStatus === "idle"
        ? <p role="alert" className="text-sm text-destructive">Could not read the templates again, so none can be loaded. Close this and try again.</p>
        : choice && (templates.fetchStatus !== "idle"
        ? <p role="status" className="text-sm text-muted-foreground">The templates are being read again. Load is off until that is done.</p>
        : !chosen
          ? <p role="status" className="text-sm text-muted-foreground">That template is no longer in the list as it was chosen. Choose again.</p>
          : sameAsStored(chosen)
            ? <p role="status" className="text-sm text-muted-foreground">This organization already has exactly these features.</p>
            : <p role="status" className="text-sm text-muted-foreground">
              {(() => { const { added, removed } = againstScreen(chosen!); return <>+{added} added, −{removed} removed</> })()}
              {draft !== null && " Your unsaved changes below will be replaced."}
            </p>)}
      <DialogFooter>
        <Button variant="outline" onClick={() => setStarting(false)}>Cancel</Button>
        <Button disabled={!chosen || !ready || sameAsStored(chosen!)} onClick={() => chosen && load(chosen)}>Load into editor</Button>
      </DialogFooter>
    </DialogContent></Dialog>}
    {savingTemplate && canEdit && <Dialog open onOpenChange={(open) => { if (!open && !templateBusy) setSavingTemplate(false) }}><DialogContent>
      <DialogHeader><DialogTitle>Save as template</DialogTitle>
        <DialogDescription>A named set of the features on screen now. It gives nobody access; it can be copied onto any organization later.</DialogDescription></DialogHeader>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault()
        const name = templateName.trim(), permissions = [...effectiveSelected].filter((p) => knownSet.has(p)).sort()
        if (templateBusy || !name || !permissions.length) return
        setTemplateError(null)
        setTemplateBusy(true)
        saveOrgTemplate(crypto.randomUUID(), { name, description: templateDescription.trim(), permissions, version: 1 })
          .then(() => { toast.success(`${name} saved as a template`); setSavingTemplate(false); void cache.invalidateQueries({ queryKey: ["org-templates"] }) })
          .catch((e: unknown) => setTemplateError(e instanceof Error ? e.message : "Could not save the template."))
          .finally(() => setTemplateBusy(false))
      }}>
        {/* While it saves, nothing can be changed and the dialog stays: the answer belongs to what was sent. */}
        <fieldset disabled={templateBusy} className="space-y-4">
          <Field><FieldLabel htmlFor="template-name">Name</FieldLabel>
            <Input id="template-name" value={templateName} onChange={(e) => { setTemplateError(null); setTemplateName(e.target.value) }} placeholder="Field partner" maxLength={80} autoComplete="off" required /></Field>
          <Field><FieldLabel htmlFor="template-description">Description</FieldLabel>
            <Input id="template-description" value={templateDescription} onChange={(e) => setTemplateDescription(e.target.value)} placeholder="What an organization gets from it" maxLength={200} autoComplete="off" /></Field>
        </fieldset>
        <p className="text-sm text-muted-foreground">{count([...effectiveSelected].filter((p) => knownSet.has(p)).length, "registered feature")} on screen will be in it.</p>
        {templateError && <p role="alert" className="text-sm text-destructive">{templateError}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={templateBusy} onClick={() => setSavingTemplate(false)}>Cancel</Button>
          <Button disabled={templateBusy || !templateName.trim() || ![...effectiveSelected].some((p) => knownSet.has(p))}>{templateBusy ? "Saving…" : "Save template"}</Button>
        </DialogFooter>
      </form>
    </DialogContent></Dialog>}
  </>
}
