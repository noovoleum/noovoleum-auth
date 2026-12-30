// Organization templates (CONSOLE §2 page 3): named sets of features an instance admin copies into an organization's draft
// on its Apps and features page. A template gives nobody access, and changing one reaches no organization: it is copied when applied.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { createColumnHelper, createSortedRowModel, rowSortingFeature, sortFn_basic, sortFn_text, tableFeatures, useTable } from "@tanstack/react-table"
import { LayoutTemplate, Plus } from "lucide-react"
import {
  Alert, AlertDescription, Button, EmptyState, Field, FieldLabel, HoverCard, HoverCardContent, HoverCardTrigger, Input,
  QueryState, Skeleton, toast,
} from "@noovoleum/ui"
import { DataTable, type ColumnMeta } from "@noovoleum/ui/table"
import { PermissionPicker, type PickerApp } from "../components/permission-picker"
import { ConfirmButton } from "../confirm"
import { ApiError, deleteOrgTemplate, orgTemplatesQuery, saveOrgTemplate, type OrgTemplate } from "../directory-data"
import { appDisplayNames, appsAtom } from "../data"
import { ORGANIZATION_TEMPLATES, PageHeader, useMe } from "../shell"
import { UnsavedBar, useUnsavedLeaveGuard } from "./role-parts"

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) }
/** Nothing that administers Auth, and no `*`: a template names features an ordinary organization can use. */
const grantableIn = (p: string) => !p.includes("*") && !/^(auth|platform|system):/.test(p)
const sortedKey = (xs: Iterable<string>) => [...new Set(xs)].sort().join("\n")
const message = (e: unknown) => e instanceof Error ? e.message : "Could not save the change."
const NEW_LABEL = "New template"

type TemplateRow = { id: string; name: string; description: string; organizations: OrgTemplate["organizations"]; updated_at: string }
const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel(), sortFns: { text: sortFn_text, number: sortFn_basic }, columnMeta: {} as ColumnMeta })
const col = createColumnHelper<typeof features, TemplateRow>()

/** The list. Who may only read sees the same table and no button. */
export function OrgTemplatesPage() {
  const me = useMe()
  const mayWrite = !!me.ceilingManage
  const templates = useQuery({ ...orgTemplatesQuery(me.user.id), enabled: !!me.orgRead })
  const apps = useAtomValue(appsAtom)
  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const names = useMemo(() => appDisplayNames(appList), [appList])
  // Per template and app: the template's features of that app, and how many the app registers that a template may name.
  const perApp = useMemo(() => {
    const out = new Map<string, [app: string, had: number, total: number][]>()
    for (const t of templates.data ?? []) {
      const mine: [string, number, number][] = []
      for (const a of appList) {
        const offer = a.permissions.filter(grantableIn).length
        const had = t.permissions.filter((p) => a.permissions.includes(p) && grantableIn(p)).length
        if (had && offer) mine.push([a.app, had, offer])
      }
      out.set(t.id, mine)
    }
    return out
  }, [templates.data, appList])
  const rows = useMemo(() => (templates.data ?? []).map(({ permissions: _permissions, version: _version, ...t }) => t), [templates.data])

  const newButton = mayWrite
    ? <Button asChild><Link to="/system/organization-templates/new"><Plus aria-hidden />New template</Link></Button>
    : null

  const columns = useMemo(() => col.columns([
    col.accessor((r) => r.name, {
      id: "name",
      header: "Template",
      sortFn: "text",
      meta: { className: "w-[30%] whitespace-normal", phone: "primary" },
      cell: ({ row }) => {
        const r = row.original
        return <div className="min-w-0">
          <Link to="/system/organization-templates/$id" params={{ id: r.id }} className="touch:inline-flex touch:min-h-11 touch:items-center font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring [overflow-wrap:anywhere]">{r.name}</Link>
          {r.description && <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.description}</div>}
        </div>
      },
    }),
    col.display({
      id: "apps",
      header: "Included apps & features",
      meta: { className: "whitespace-normal", phone: "secondary" }, // a phone: the second line under the name
      cell: ({ row }) => {
        const mine = perApp.get(row.original.id)
        return <div className="flex flex-wrap gap-1.5">{(mine ?? []).map(([app, had, total]) => {
          const info = names.get(app)
          return <span key={app} title={`${info?.text ?? app}: ${had} of ${total} features`} className="rounded-[5px] bg-foreground/[0.08] px-1.5 text-xs leading-5 text-foreground">
            {info?.name ?? app} · {had}/{total}{info?.disambiguate && <span className="ml-1 font-mono">{info.disambiguate}</span>}
          </span>
        })}</div>
      },
    }),
    col.display({
      id: "organizations",
      header: "Same features now",
      meta: { className: "whitespace-nowrap", phone: "status" }, // a phone: the second line, beside the chips; the date has the first
      cell: ({ row }) => <SameFeaturesCell template={row.original} />,
    }),
    col.accessor((r) => r.updated_at, {
      id: "updated",
      header: "Updated",
      sortFn: "number",
      meta: { className: "w-36 whitespace-nowrap", phone: "time" },
      cell: ({ row }) => <span className="text-sm text-muted-foreground">{day(row.original.updated_at)}</span>,
    }),
  ]), [perApp, names])

  const table = useTable({ features, columns, data: rows, getRowId: (r) => r.id, initialState: { sorting: [{ id: "name", desc: false }] }, enableSortingRemoval: false })

  if (!me.orgRead) return <p role="alert">You don’t have access to this directory.</p>
  return <>
    <PageHeader title="Organization templates" description="Named sets of apps and features you can copy onto any organization when setting it up." />
    <Alert><AlertDescription className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <span><strong className="font-medium text-foreground">Templates are copied when applied.</strong> Changing one doesn’t change organizations that already used it.</span>
      {mayWrite && newButton}
    </AlertDescription></Alert>
    {AsyncResult.isFailure(apps) && <p role="alert" className="text-sm text-destructive">Could not load the apps, so each template’s features can’t be counted. Reload the page to try again.</p>}
    <QueryState pending={templates.isPending} pendingLabel="Loading templates" error={templates.error} errorTitle="Could not load templates" onRetry={() => void templates.refetch()} retrying={templates.isFetching}>
      {rows.length
        ? <DataTable table={table} label="Organization templates" tableClassName="table-fixed" />
        : <EmptyState icon={LayoutTemplate} title="No templates yet" description="Create a named set of apps and features to copy onto an organization when setting it up."
            action={newButton ?? <Button asChild variant="outline"><Link to="/system/organizations">View organizations</Link></Button>} />}
    </QueryState>
  </>
}

/** The organizations that allow exactly this template's registered features now; a hover, a focus, a tap or Enter lists them,
 *  linked. As the picker's usage badge: a press pins the card, so it stays when the pointer leaves; the next press or another close unpins it. */
function SameFeaturesCell({ template }: { template: Pick<TemplateRow, "name" | "organizations"> }) {
  const [open, setOpen] = useState(false)
  const pinned = useRef(false)
  const n = template.organizations.length
  if (!n) return <span className="text-muted-foreground">None</span>
  const label = count(n, "organization")
  return <HoverCard open={open} openDelay={200} onOpenChange={(next, details) => {
    if (!next && pinned.current && details.reason === "trigger-hover") return details.cancel()
    if (!next) pinned.current = false
    setOpen(next)
  }}>
    <HoverCardTrigger asChild>
      <button type="button" aria-expanded={open} aria-label={`Organizations with exactly the features of ${template.name}: ${label}`}
        onClick={() => { if (open && pinned.current) { pinned.current = false; setOpen(false) } else { pinned.current = true; setOpen(true) } }}
        className="touch:inline-flex touch:min-h-11 touch:items-center rounded-sm text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">{label}</button>
    </HoverCardTrigger>
    <HoverCardContent align="end" className="w-64 p-3 text-xs">
      <p className="mb-1.5 font-medium text-foreground">Same features as {template.name} now</p>
      {/* Every organization, in a list that scrolls as the picker's usage card does. */}
      <ul className="max-h-72 space-y-1.5 overflow-y-auto">{template.organizations.map((o) => <li key={o.id} className="min-w-0">
        <Link to="/system/organizations/$id/apps" params={{ id: o.id }} className="touch:inline-flex touch:min-h-11 touch:items-center font-medium text-foreground underline underline-offset-4 hover:text-primary [overflow-wrap:anywhere]">{o.name}</Link>
        <div className="truncate text-muted-foreground">{o.slug}</div>
      </li>)}</ul>
    </HoverCardContent>
  </HoverCard>
}

type Snapshot = { name: string; description: string; permissions: string[]; version: number }

/** One template: `/new` and `/$id`. Who may only read sees it without controls; `/new` refuses them. */
export function OrgTemplatePage({ id }: { id: string | null }) {
  const me = useMe()
  const navigate = useNavigate()
  const cache = useQueryClient()
  const isNew = id === null
  const allowed = !!me.ceilingManage
  const templates = useQuery({ ...orgTemplatesQuery(me.user.id), enabled: !!me.orgRead && !isNew })
  const apps = useAtomValue(appsAtom)

  const appList = AsyncResult.isSuccess(apps) ? apps.value : []
  const registered = useMemo(() => new Set(appList.flatMap((a) => a.permissions)), [appList])
  const grantable: PickerApp[] = useMemo(() => appList
    .map((a) => ({ app: a.app, displayName: a.displayName, descriptions: a.descriptions, permissions: a.permissions.filter(grantableIn) }))
    .filter((a) => a.permissions.length), [appList])
  const ready = AsyncResult.isSuccess(apps)
  const catalogFailed = AsyncResult.isFailure(apps)
  const template: OrgTemplate | undefined = !isNew ? templates.data?.find((t) => t.id === id) : undefined
  // Features of the stored template that no app registers any more: not selected, not a change by themselves, gone at the next save.
  const vanished = useMemo(() => template?.permissions.filter((p) => !registered.has(p)) ?? [], [template, registered])

  const nameId = useId(), descriptionId = useId()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [deletedElsewhere, setDeletedElsewhere] = useState(false)
  const trimmed = name.trim(), described = description.trim()

  // Initialize from a fresh copy only; detect a concurrent version change without overwriting unsaved edits. Never from
  // data that a failed read left behind.
  const take = (t: OrgTemplate) => {
    const permissions = t.permissions.filter((p) => registered.has(p))
    setSnapshot({ name: t.name, description: t.description, permissions, version: t.version })
    setName(t.name)
    setDescription(t.description)
    setSelected(new Set(permissions))
    setConflict(null)
    setDeletedElsewhere(false)
  }
  const CONFLICT = "Someone else changed this template while you were editing. Reloading shows the latest version and discards your changes."
  // The version a reload took: the effect below must not raise the conflict again from an older closure while that lands.
  const reloaded = useRef<number | null>(null)
  useEffect(() => {
    if (isNew || !template || !ready || templates.isError || templates.fetchStatus !== "idle") return
    if (!snapshot) { take(template); return }
    if (template.version !== snapshot.version) {
      if (reloaded.current === template.version) return
      if (trimmed === snapshot.name && described === snapshot.description && sortedKey(selected) === sortedKey(snapshot.permissions)) take(template)
      else setConflict(CONFLICT)
    }
  }, [isNew, template, ready, templates.isError, templates.fetchStatus, snapshot]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (isNew || !snapshot || templates.fetchStatus !== "idle" || templates.isError) return
    if (templates.isSuccess && !template) { setDeletedElsewhere(true); setConflict("This template was deleted elsewhere.") }
  }, [isNew, snapshot, templates.fetchStatus, templates.isSuccess, templates.isError, template])

  const baseSet = useMemo(() => new Set(snapshot?.permissions ?? []), [snapshot])
  const added = useMemo(() => [...selected].filter((p) => !baseSet.has(p)).length, [selected, baseSet])
  const removed = useMemo(() => [...baseSet].filter((p) => !selected.has(p)).length, [selected, baseSet])
  const nameChanged = !isNew && snapshot !== null && trimmed !== snapshot.name
  const descriptionChanged = !isNew && snapshot !== null && described !== snapshot.description
  const dirty = isNew ? trimmed.length > 0 || described.length > 0 || selected.size > 0 : snapshot !== null && (added > 0 || removed > 0 || nameChanged || descriptionChanged)
  const { allowLeave, dialog: leaveDialog } = useUnsavedLeaveGuard(dirty, "You have unsaved changes to this template. Leaving will discard them.")
  const stale = !isNew && templates.fetchStatus !== "idle"
  const canSave = ready && !stale && !conflict && trimmed.length > 0 && selected.size > 0 && (isNew || dirty)

  const discard = () => {
    setError(null)
    if (isNew) { setName(""); setDescription(""); setSelected(new Set()) }
    else if (snapshot) { setName(snapshot.name); setDescription(snapshot.description); setSelected(new Set(snapshot.permissions)) }
  }
  const reload = async () => {
    setError(null)
    // The edit goes only when the fresh read has succeeded: after a failed one it is still here, and the conflict too.
    const fresh = await templates.refetch()
    if (!fresh.isSuccess) { setError("Could not read the template again. Your changes are still here."); return }
    const latest = fresh.data?.find((t: OrgTemplate) => t.id === id)
    if (!latest) { setDeletedElsewhere(true); setConflict("This template was deleted elsewhere."); return }
    reloaded.current = latest.version
    take(latest)
  }
  const save = async () => {
    if (busy || !canSave) return
    setBusy(true)
    setError(null)
    const targetId = isNew ? crypto.randomUUID() : id!
    const nextVersion = (snapshot?.version ?? 0) + 1
    const permissions = [...selected].sort()
    try {
      await saveOrgTemplate(targetId, { name: trimmed, description: described, permissions, version: nextVersion })
      toast.success(`${trimmed} saved`)
      if (isNew) allowLeave()
      else {
        setName(trimmed)
        setDescription(described)
        setSnapshot({ name: trimmed, description: described, permissions, version: nextVersion })
        setSelected(new Set(permissions))
        setConflict(null)
        setDeletedElsewhere(false)
        setBusy(false)
      }
      await cache.invalidateQueries({ queryKey: ["org-templates"] })
      if (isNew) void navigate({ to: "/system/organization-templates/$id", params: { id: targetId }, replace: true })
    } catch (e) {
      if (e instanceof ApiError && e.code === "org_template_version") setConflict(CONFLICT)
      else setError(message(e))
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!template) return
    setError(null)
    try {
      await deleteOrgTemplate(template.id)
      toast.success(`${template.name} deleted`)
      allowLeave()
      // Leave first: read again here, the list would say this template was deleted elsewhere.
      await navigate({ to: ORGANIZATION_TEMPLATES, replace: true })
      void cache.invalidateQueries({ queryKey: ["org-templates"] })
    } catch (e) { setError(message(e)) }
  }
  const toggle = (p: string, on: boolean) => { setError(null); setSelected((prev) => { const next = new Set(prev); if (on) next.add(p); else next.delete(p); return next }) }
  const toggleMany = (changes: ReadonlyArray<{ permission: string; on: boolean }>) => {
    setError(null)
    setSelected((prev) => { const next = new Set(prev); for (const c of changes) { if (c.on) next.add(c.permission); else next.delete(c.permission) } return next })
  }

  const crumb = <div className="mb-1 text-sm text-muted-foreground"><Link to={ORGANIZATION_TEMPLATES} className="hover:text-foreground hover:underline">Templates</Link><span className="mx-1.5">/</span></div>
  let body: ReactNode
  if (!me.orgRead) {
    body = <><PageHeader title={isNew ? NEW_LABEL : "Template"} /><p role="alert">You don’t have access to this directory.</p></>
  } else if (isNew && !allowed) {
    body = <>{crumb}<PageHeader title={NEW_LABEL} /><p role="alert">Creating a template needs the Instance manager or Instance owner role.</p></>
  } else if (!isNew && templates.isError && !snapshot) {
    // Nothing to show yet. With a copy in hand, a failed read keeps the editor and says so beside the draft.
    body = <>{crumb}<QueryState pending={false} error={templates.error} errorTitle="Could not load template" onRetry={() => void templates.refetch()} retrying={templates.isFetching}>{null}</QueryState></>
  } else if (!isNew && template && catalogFailed && !snapshot) {
    // The template is here but its features cannot be: said at once, not under a loading state that never ends.
    body = <>{crumb}<PageHeader title={template.name} />
      <p role="alert" className="text-sm text-destructive">Could not load the apps, so the features can’t be edited. Reload the page to try again.</p></>
  } else if (!isNew && (templates.isPending || (templates.isSuccess && !snapshot && (template || templates.isFetching)))) {
    body = <>{crumb}<QueryState pending pendingLabel="Loading template" error={null} errorTitle="Could not load template" onRetry={() => void templates.refetch()}>{null}</QueryState></>
  } else if (!isNew && !template && !snapshot) {
    body = <>{crumb}<EmptyState icon={LayoutTemplate} title="Template not found" description="This template may have been deleted."
      action={<Button asChild variant="outline"><Link to={ORGANIZATION_TEMPLATES}>Back to templates</Link></Button>} /></>
  } else {
    const heading = isNew ? (trimmed || NEW_LABEL) : (trimmed || "Unnamed template")
    const readOnly = !allowed || busy || !!conflict
    body = <div className="space-y-4">
      <div>
        {crumb}
        <PageHeader title={heading} description={isNew ? "Pick what it allows in each app. It is copied onto an organization when somebody starts from it there." : undefined}
          actions={allowed && !isNew && template && !deletedElsewhere && (
            <ConfirmButton mode="hold" label="Delete" variant="outline" className="text-tone-error hover:text-tone-error" disabled={stale || templates.isError || busy || !!conflict}
              aria-label={`Delete ${template.name}`} description={`Delete ${template.name}. Organizations that already used it keep their apps and features.`} onConfirm={remove} />
          )} />
      </div>
      {!allowed && <p className="text-sm text-muted-foreground">You can view this. Changing it needs the Instance manager or Instance owner role.</p>}
      <div className="space-y-4">
        {catalogFailed && <p role="alert" className="text-sm text-destructive">Could not load the apps, so the features can’t be edited. Reload the page to try again.</p>}
        {conflict && <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{conflict}</span>
          {template && !deletedElsewhere && <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>Reload template</Button>}
        </AlertDescription></Alert>}
        {/* After a save the name on screen may be newer than the list's: no Delete until the list has been read. */}
        {!isNew && templates.isError && !conflict && <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>Could not read this template again, so it may not be the latest version.</span>
          <Button type="button" variant="outline" size="sm" disabled={stale} onClick={() => void templates.refetch()}>Retry</Button>
        </AlertDescription></Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor={nameId}>Name</FieldLabel>
            <Input id={nameId} disabled={readOnly} value={name} onChange={(e) => { setError(null); setName(e.target.value) }} placeholder="Field partner" maxLength={80} autoComplete="off" /></Field>
          <Field><FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
            <Input id={descriptionId} disabled={readOnly} value={description} onChange={(e) => { setError(null); setDescription(e.target.value) }} placeholder="What an organization gets from it" maxLength={200} autoComplete="off" /></Field>
        </div>
        {vanished.length > 0 && <p role="status" className="text-sm text-muted-foreground">{count(vanished.length, "feature")} of this template {vanished.length === 1 ? "is" : "are"} no longer registered by any app: {vanished.join(", ")}. {vanished.length === 1 ? "It is" : "They are"} left out here and dropped at the next save.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {catalogFailed ? null : !ready ? <Skeleton className="h-32 w-full" aria-label="Loading features" />
          : <PermissionPicker apps={grantable} registered={registered} allApps={appList} selected={selected} readOnly={readOnly} onToggle={toggle} onToggleMany={toggleMany} />}
      </div>
      {allowed && dirty && <UnsavedBar added={added} removed={removed} nameChanged={nameChanged} detailsChanged={descriptionChanged} isNew={isNew} newLabel={NEW_LABEL}
        selectedCount={selected.size} canSave={canSave} busy={busy} onDiscard={discard} onSave={() => void save()} saveLabel="Save template" reach="Applies to new setups only." />}
    </div>
  }
  return <>{body}{leaveDialog}</>
}
