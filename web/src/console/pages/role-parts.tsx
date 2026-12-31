// Shared building blocks for the Roles list and Role detail pages (platform app roles and tenant custom roles).
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Link, useBlocker, useNavigate } from "@tanstack/react-router"
import {
  createColumnHelper, createSortedRowModel, rowSortingFeature, sortFn_basic, sortFn_text, tableFeatures, useTable,
} from "@tanstack/react-table"
import { Search, SearchX } from "lucide-react"
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Avatar, AvatarFallback, AvatarImage, Button, DropdownMenuItem, EmptyState, HoverCard, HoverCardContent, HoverCardTrigger,
  Input, Badge, cn, initials,
} from "@noovoleum/ui"
import { DataTable, RowMenu, type ColumnMeta } from "@noovoleum/ui/table"
import { appDisplayNames, splitPermission, type AppNameInfo } from "../data"
import { niceLabel, resourceTitle, sortActions, type PickerApp } from "../components/permission-picker"
import { PLATFORM_DESCRIPTION, PLATFORM_RESOURCE, PLATFORM_ROLES } from "../../../../shared/platform-roles.ts"
import { authPermissions, authRows, type BuiltIn } from "../role-permissions"
import { orgRef, useMe } from "../shell"

export type RolePerson = { id: string; name: string; email?: string; image?: string }

export type RoleListRow = {
  /** URL segment for `/orgs/$orgId/roles/$roleId`. */
  key: string
  name: string
  monoName?: boolean
  builtin?: BuiltIn
  instance?: string
  unavailable?: string
  peopleNote?: string
  /** Undefined when the viewer cannot read permissions (e.g. outside operator). */
  permissions?: readonly string[]
  /** Undefined when members are not readable. */
  people?: readonly RolePerson[]
  peopleMore?: boolean
  /** Explicit member count (used for platform roles when members list is still loading). */
  peopleCount?: number
}

type WordChip = { id: string; text: string; detail?: string; vanished?: boolean }

/** One app's permissions inside a role row: shows resource chips while they fit in 2 lines, otherwise "N of M" with a HoverCard. */
function AppAccessLine({
  info,
  words,
  onCount,
  total,
}: {
  info: AppNameInfo
  words: readonly WordChip[]
  onCount: number
  total: number
}) {
  const slotRef = useRef<HTMLDivElement>(null)
  const chipsRef = useRef<HTMLSpanElement>(null)
  const lastWidthRef = useRef(-1)
  const [compact, setCompact] = useState(false)

  const measure = useCallback(() => {
    const el = chipsRef.current
    const slot = slotRef.current
    if (!el || !slot) return
    const width = slot.clientWidth
    if (width === 0) return
    lastWidthRef.current = width
    el.hidden = false
    // Two lines of 20px chips + 4px row gap = 44px; > 50px means 3+ lines.
    const fits = el.offsetHeight <= 50
    el.hidden = !fits
    setCompact(!fits)
  }, [])

  useLayoutEffect(() => {
    lastWidthRef.current = -1
    measure()
    const slot = slotRef.current
    if (!slot || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      if (slot.clientWidth !== lastWidthRef.current) measure()
    })
    ro.observe(slot)
    let cancelled = false
    document.fonts?.ready.then(() => { if (!cancelled) measure() })
    return () => { cancelled = true; ro.disconnect() }
  }, [measure, words])

  return (
    <div className="flex min-w-0 items-baseline gap-2.5 text-sm">
      <span className="max-w-[45%] shrink-0 truncate whitespace-nowrap text-muted-foreground">
        {info.text}
        {/* Hidden, not gone, when compact: the slot's width decides `compact`, so it must not depend on it. */}
        {info.text === "NoovAuth" && <span className={cn("ml-1.5 text-xs tabular-nums", compact && "invisible")}>{onCount} of {total}</span>}
      </span>
      <div ref={slotRef} className="min-w-0 flex-1">
        <span ref={chipsRef} hidden={compact} className="flex flex-wrap gap-x-1.5 gap-y-1">
          {words.map((w) => (
            <HoverCard key={w.id} openDelay={200}>
              <HoverCardTrigger asChild>
                <button type="button" className={cn("max-w-full truncate rounded-[5px] bg-foreground/[0.08] px-1.5 text-xs leading-5 text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  w.vanished && "text-tone-warning line-through")}>{w.text}</button>
              </HoverCardTrigger>
              <HoverCardContent className="max-h-72 w-72 overflow-y-auto p-3 text-xs">{w.detail ?? w.text}{w.vanished && " (no longer registered)"}</HoverCardContent>
            </HoverCard>
          ))}
        </span>
        {compact && (
          <HoverCard openDelay={200}>
            <HoverCardTrigger asChild>
              <button
                type="button"
                className="inline-block border-b border-dotted border-muted-foreground text-sm text-muted-foreground tabular-nums hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
              >
                {total > 0 ? `${onCount} of ${total}` : `${onCount} permissions`}
              </button>
            </HoverCardTrigger>
            <HoverCardContent align="start" className="max-h-72 w-80 overflow-y-auto p-3 text-xs">
              <p className="mb-1.5 font-medium text-foreground">
                {info.text} · {total > 0 ? `${onCount} of ${total}` : onCount}
              </p>
              <ul className="space-y-1 text-muted-foreground">
                {words.map((w) => (
                  <li key={w.id} className={cn(w.vanished && "text-tone-warning line-through")}>
                    {w.detail ?? w.text}
                  </li>
                ))}
              </ul>
            </HoverCardContent>
          </HoverCard>
        )}
      </div>
    </div>
  )
}

function InstanceAccess({ id }: { id: string }) {
  const permissions = PLATFORM_ROLES[id]!
  return <div className="grid justify-items-start gap-1 text-[13px] text-muted-foreground">
    <span>{PLATFORM_DESCRIPTION[id]}</span>
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild><button type="button" className="rounded-sm border-b border-dotted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{permissions.length} permissions</button></HoverCardTrigger>
      <HoverCardContent className="max-h-72 overflow-y-auto p-3 text-xs"><ul>
        {permissions.map((p) => {
          const [resource, action] = splitPermission(p)
          return <li key={p}>{PLATFORM_RESOURCE[resource]}: {action}</li>
        })}
      </ul></HoverCardContent>
    </HoverCard>
  </div>
}

function RoleAccessCell({ row, apps, names, known, access }: {
  row: RoleListRow
  apps: readonly PickerApp[]
  names: ReadonlyMap<string, AppNameInfo>
  known: ReadonlySet<string>
  access?: string
}) {
  const { permissions, builtin, instance, unavailable } = row
  if (instance) return <InstanceAccess id={instance} />
  if (builtin === "member") return <span className="text-muted-foreground">No permissions on its own.</span>
  if (unavailable) return <span className="text-muted-foreground">{unavailable}</span>
  if (!permissions) return <span className="text-muted-foreground">Only members of this organization can see its permissions.</span>
  if (access) return <span className="text-muted-foreground">{access}</span>
  if (!permissions.length) return <span className="text-muted-foreground">No permissions</span>
  const auth = permissions.filter((p) => authPermissions.includes(p))
  const words: WordChip[] = []
  for (const { title, actions } of authRows) {
    const labels = Object.entries(actions).filter(([p]) => auth.includes(p)).map(([, label]) => label.toLowerCase())
    if (!labels.length) continue
    const detail = `${title}: ${labels.join(", ")}`
    words.push({ id: title, text: builtin ? title : detail, detail })
  }
  const byApp = new Map<string, string[]>()
  for (const p of permissions) {
    if (auth.includes(p)) continue
    const app = p.split(":")[0]!
    byApp.set(app, [...(byApp.get(app) ?? []), p])
  }
  const appOrder = [...apps.map((a) => a.app).filter((id) => byApp.has(id)), ...[...byApp.keys()].filter((id) => !apps.some((a) => a.app === id)).sort()]

  return (
    <div className="grid min-w-0 gap-1.5">
      {!!auth.length && <AppAccessLine info={{ name: "NoovAuth", text: "NoovAuth" }} words={words} onCount={auth.length} total={authPermissions.length} />}
      {builtin ? byApp.size > 0 && <AppAccessLine info={{ name: "Apps", text: "Apps" }} onCount={permissions.length - auth.length}
        total={apps.filter((a) => byApp.has(a.app)).flatMap((a) => a.permissions).length} words={apps.filter((a) => byApp.has(a.app)).map((a) => {
          const held = byApp.get(a.app)!
          return { id: a.app, text: `${names.get(a.app)?.text} ${held.length} of ${a.permissions.length}`,
            detail: held.map((p) => p.slice(a.app.length + 1).replace(":", ": ")).join("; ") }
        })} /> : appOrder.map((appId) => {
        const on = byApp.get(appId)!
        const appEntry = apps.find((a) => a.app === appId)
        const info = names.get(appId) ?? { name: appId, text: appId }
        const byRes = new Map<string, string[]>()
        for (const p of on) {
          const [fullRes, act] = splitPermission(p)
          const resId = fullRes.startsWith(`${appId}:`) ? fullRes.slice(appId.length + 1) : fullRes
          byRes.set(resId, [...(byRes.get(resId) ?? []), act])
        }
        const words: WordChip[] = [...byRes.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([resId, acts]) => ({
            id: resId,
            text: `${resourceTitle(resId)}: ${sortActions(acts).map(niceLabel).join(", ").toLowerCase()}`,
            vanished: acts.every((a) => !a.includes("*") && !known.has(`${appId}:${resId}:${a}`)),
          }))
        const grantableSet = appEntry ? new Set(appEntry.permissions) : undefined
        return (
          <AppAccessLine
            key={appId}
            info={info}
            words={words}
            onCount={grantableSet ? on.filter((p) => grantableSet.has(p)).length : on.length}
            total={appEntry?.permissions.length ?? 0}
          />
        )
      })}
    </div>
  )
}

function RolePeopleCell({ people, count, more }: { people?: readonly RolePerson[]; count?: number; more?: boolean }) {
  const n = count ?? people?.length
  if (n === undefined || (n === 0 && more)) return <span className="text-muted-foreground">—</span>
  if (n === 0) return <span className="text-muted-foreground">Nobody</span>
  const label = more ? `${n.toLocaleString("en-US")}+ people` : `${n} ${n === 1 ? "person" : "people"}`
  const first = people?.[0]
  const content = (
    <span className="inline-flex items-center gap-2 whitespace-nowrap tabular-nums">
      {first && (
        <Avatar className="size-6 shrink-0">
          {first.image && <AvatarImage src={first.image} alt="" />}
          <AvatarFallback className="bg-muted text-[10px] font-semibold text-foreground">
            {initials(first.name)}
          </AvatarFallback>
        </Avatar>
      )}
      <span>{label}</span>
    </span>
  )
  if (!people?.length) return content
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild>
        <button type="button" className="inline-flex items-center rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {content}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-64 p-3 text-xs">
        <ul className="space-y-1.5">
          {people.slice(0, 10).map((p) => (
            <li key={p.id} className="min-w-0">
              <div className="truncate font-medium text-foreground">{p.name}</div>
              {p.email && p.email !== p.name && <div className="truncate text-muted-foreground">{p.email}</div>}
            </li>
          ))}
        </ul>
        {(people.length > 10 || more) && (
          <p className="mt-2 text-muted-foreground">
            {more ? "Only part of the list is available." : `And ${people.length - 10} more.`}
          </p>
        )}
      </HoverCardContent>
    </HoverCard>
  )
}

function summary(row: RoleListRow, names: ReadonlyMap<string, AppNameInfo>, grantable: ReadonlySet<string>, access?: string) {
  if (row.instance) return PLATFORM_DESCRIPTION[row.instance]
  if (row.unavailable) return row.unavailable
  if (row.builtin === "member") return "Nothing on its own"
  if (row.builtin === "admin") return "Everything but making owners"
  if (row.builtin === "owner") return "Everything available here"
  if (!row.permissions) return "Permissions unavailable"
  if (access) return access
  const counts = new Map<string, number>()
  for (const p of row.permissions) {
    const id = p.split(":")[0]!
    const title = authPermissions.includes(p) ? "NoovAuth" : !grantable.has(p) ? "Unavailable" : names.get(id)?.text ?? id
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  return [...counts].map(([name, n]) => `${name} ${n}`).join(" · ") || "No permissions"
}

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { text: sortFn_text, number: sortFn_basic },
  columnMeta: {} as ColumnMeta,
})
const col = createColumnHelper<typeof features, RoleListRow>()

export function RolesTable({
  orgId,
  rows,
  apps,
  known,
  stale,
  access,
}: {
  orgId: string
  rows: readonly RoleListRow[]
  apps: readonly PickerApp[]
  known: ReadonlySet<string>
  stale: boolean
  access?: string
}) {
  const me = useMe()
  const navigate = useNavigate()
  const slug = orgRef(me, orgId)
  const [q, setQ] = useState("")

  const allAppsForNames = useMemo(() => {
    const map = new Map<string, { app: string; displayName?: string }>()
    for (const a of apps) map.set(a.app, { app: a.app, displayName: a.displayName })
    for (const r of rows) {
      for (const p of r.permissions ?? []) {
        const id = p.split(":")[0]!
        if (!map.has(id)) map.set(id, { app: id })
      }
    }
    return [...map.values()]
  }, [apps, rows])
  const names = useMemo(() => appDisplayNames(allAppsForNames), [allAppsForNames])
  const grantable = useMemo(() => new Set(apps.flatMap((a) => a.permissions)), [apps])

  const needle = q.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!needle) return [...rows]
    const words = needle.split(/\s+/).filter(Boolean)
    return rows.filter((r) => {
      const appTexts = [...new Set((r.permissions ?? []).map((p) => names.get(p.split(":")[0]!)?.text ?? p.split(":")[0]!))]
      const hay = [r.name, summary(r, names, grantable, access), r.instance || r.builtin ? "built-in" : "", ...(r.permissions ?? []), ...appTexts].join(" ").toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [rows, needle, names, grantable, access])

  const go = useCallback(
    (roleKey: string, tab: "permissions" | "people") => {
      void navigate({
        to: "/orgs/$orgId/roles/$roleId",
        params: { orgId: slug, roleId: roleKey },
        search: { tab },
      })
    },
    [navigate, slug],
  )

  const columns = useMemo(
    () =>
      col.columns([
        col.accessor((r) => r.name, {
          id: "name",
          header: "Role",
          sortFn: "text",
          meta: { className: "w-[24%] whitespace-normal", phone: "primary" },
          cell: ({ row }) => {
            const r = row.original
            const badge = (r.instance || r.builtin) && <Badge className="ml-2 max-lg:hidden">Built-in</Badge>
            if (r.instance) return <><span className="font-medium">{r.name}</span>{badge}</>
            if (stale && !r.builtin) {
              return (
                <button
                  type="button"
                  disabled
                  className={cn("max-w-full truncate text-left font-medium opacity-50", r.monoName && "font-mono text-xs")}
                >
                  {r.name}
                </button>
              )
            }
            return (
              <><Link
                to="/orgs/$orgId/roles/$roleId"
                params={{ orgId: slug, roleId: r.key }}
                search={{ tab: "permissions" }}
                className={cn(
                  "inline-block max-w-full truncate rounded-sm align-middle font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:inline-flex touch:min-h-11 touch:items-center",
                  r.monoName && "font-mono text-xs",
                )}
              >
                {r.name}
              </Link>{badge}</>
            )
          },
        }),
        col.display({
          id: "access",
          header: "Access",
          meta: { className: "whitespace-normal", phone: "secondary" },
          cell: ({ row }) => (
            <>
              <div className="max-lg:hidden"><RoleAccessCell row={row.original} apps={apps} names={names} known={known} access={access} /></div>
              <div className="truncate text-xs lg:hidden">{summary(row.original, names, grantable, access)}</div>
            </>
          ),
        }),
        col.accessor((r) => r.peopleCount ?? r.people?.length ?? -1, {
          id: "people",
          header: "People",
          sortFn: "number",
          meta: { className: "w-36 whitespace-nowrap", phone: "status" },
          cell: ({ row }) => (
            row.original.peopleNote ? <span className="text-xs text-muted-foreground">{row.original.peopleNote}</span> : <RolePeopleCell
              people={row.original.people}
              count={row.original.peopleCount}
              more={row.original.peopleMore}
            />
          ),
        }),
        col.display({
          id: "kind", header: () => <span className="sr-only">Kind</span>,
          meta: { className: "lg:hidden", phone: "time" },
          cell: ({ row }) => (row.original.builtin || row.original.instance) && <Badge>Built-in</Badge>,
        }),
        col.display({
          id: "actions",
          header: () => <span className="sr-only">Actions</span>,
          meta: { className: "w-12 text-right", phone: "menu" },
          cell: ({ row }) => {
            const r = row.original
            if (r.instance) {
              const developer = r.instance === "platform_developer"
              if (!(developer ? me.userRead : me.platformRead)) return null
              return <RowMenu label={`Actions for ${r.name}`}>
                <DropdownMenuItem onSelect={() => void navigate({ to: developer ? "/system/users" : "/system/staff" })}>
                  {developer ? "Users" : "Instance admins"} →
                </DropdownMenuItem>
              </RowMenu>
            }
            return (
              <RowMenu label={`Actions for ${r.name}`} disabled={!r.builtin && stale}>
                <DropdownMenuItem onClick={() => go(r.key, "permissions")}>Open</DropdownMenuItem>
                <DropdownMenuItem onClick={() => go(r.key, "people")}>People</DropdownMenuItem>
              </RowMenu>
            )
          },
        }),
      ]),
    [apps, names, known, grantable, stale, slug, go, me.platformRead, me.userRead, navigate, access],
  )

  const table = useTable({
    features,
    columns,
    data: filtered,
    getRowId: (r) => r.instance ? `instance:${r.instance}` : r.key,
    enableSortingRemoval: false,
  })

  return (
    <div className="space-y-3">
      <div className="relative min-w-0 sm:max-w-sm">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search roles" placeholder="Search roles" className="pl-9" />
      </div>
      <DataTable
        table={table}
        label="Roles"
        tableClassName="table-fixed"
        empty={
          <EmptyState
            tone="no-results"
            icon={SearchX}
            title="No role matches"
            description={`Nothing matches “${q.trim()}”.`}
            action={<Button type="button" variant="outline" onClick={() => setQ("")}>Clear search</Button>}
          />
        }
      />
    </div>
  )
}

/** Sticky bar at the bottom of the role editor while changes are unsaved. `note` sits above the summary (the Apps and features
 *  page says there what taking features away does), `reach` replaces the reach sentence, `saveLabel` names the save,
 *  `detailsChanged` adds "details changed" (a name or a description), and `newLabel` replaces "New role" for a new empty one. */
export function UnsavedBar({
  added,
  removed,
  nameChanged,
  detailsChanged,
  isNew,
  newLabel = "New role",
  selectedCount,
  peopleCount,
  canSave,
  busy,
  onDiscard,
  onSave,
  note,
  reach,
  saveLabel = "Save role",
}: {
  added: number
  removed: number
  nameChanged: boolean
  detailsChanged?: boolean
  isNew: boolean
  newLabel?: string
  selectedCount: number
  peopleCount?: number
  canSave: boolean
  busy: boolean
  onDiscard: () => void
  onSave: () => void
  note?: ReactNode
  reach?: ReactNode
  saveLabel?: string
}) {
  const parts = isNew
    ? [selectedCount > 0 ? `${selectedCount} ${selectedCount === 1 ? "permission" : "permissions"} selected` : newLabel]
    : [added && `${added} added`, removed && `${removed} removed`, nameChanged && "name changed", detailsChanged && "details changed"].filter(Boolean) as string[]

  const reachText = isNew
    ? "You can add people after saving."
    : peopleCount === undefined
      ? "Changes reach members within 5 minutes."
      : peopleCount === 0
        ? "Reaches nobody yet."
        : peopleCount === 1
          ? "Reaches 1 person within 5 minutes."
          : `Reaches ${peopleCount} people within 5 minutes.`

  return (
    <div className="sticky bottom-3 z-20 mt-4">
      <div
        role="region"
        aria-label="Unsaved changes"
        className={cn(
          "flex gap-3 rounded-xl border bg-popover px-3.5 py-2.5 shadow-lg",
          note ? "flex-col items-stretch" : "flex-wrap items-center",
        )}
      >
        {note}
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1 text-sm">
            <p className="font-medium text-foreground">{parts.join(", ")}</p>
            <p className="text-xs text-muted-foreground">{reach ?? reachText}</p>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onDiscard}>
              Discard
            </Button>
            <Button type="button" disabled={busy || !canSave} onClick={onSave}>
              {busy ? "Saving…" : saveLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Asks before leaving a page with unsaved changes. Switching tabs on the same path is never blocked, unless `search` says a change
 *  of the address is a different page too; `ignore` names search keys that are not part of this page's identity. */
export function useUnsavedLeaveGuard(dirty: boolean, message = "You have unsaved changes to this role. Leaving will discard them.", options?: { search?: boolean; ignore?: string[] }) {
  const bypassRef = useRef(false)
  const sameSearch = (a: object, b: object) => {
    const norm = (s: object) => JSON.stringify(Object.keys(s).filter((k) => !options?.ignore?.includes(k)).sort().map((k) => [k, (s as Record<string, unknown>)[k]]))
    return norm(a) === norm(b)
  }
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => dirty && !bypassRef.current
      && (current.pathname !== next.pathname || (!!options?.search && !sameSearch(current.search, next.search))),
    withResolver: true,
    enableBeforeUnload: () => dirty && !bypassRef.current,
  })
  const allowLeave = useCallback(() => {
    bypassRef.current = true
  }, [])
  const dialog: ReactNode = blocker.status === "blocked" ? (
    <AlertDialog open onOpenChange={(open) => { if (!open) blocker.reset() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>
            {message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="outline" onClick={() => blocker.reset()}>Stay</Button>
          <Button type="button" variant="destructive" onClick={() => blocker.proceed()}>Discard and leave</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null
  return { allowLeave, dialog, blocked: blocker.status === "blocked" }
}
