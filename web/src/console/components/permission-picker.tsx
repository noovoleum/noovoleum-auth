// Shared permission picker for role editors and organization Apps and features (ceiling).
// Apps fold open; each resource row shows title, two-line description (full on hover/focus), and its actions as labelled checkboxes.
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { ChevronDown, ChevronRight, Lock, Search } from "lucide-react"
import {
  Badge, Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger, HoverCard, HoverCardContent, HoverCardTrigger, Popover, PopoverContent, PopoverTrigger, cn,
} from "@noovoleum/ui"
import { appDisplayNames, splitPermission } from "../data"

const RANK = ["view", "read", "create", "edit", "manage"]
export const actionRank = (action: string) => (RANK.indexOf(action) + 1) || 50
export const sortActions = (actions: readonly string[]) =>
  [...actions].sort((a, b) => actionRank(a) - actionRank(b) || a.localeCompare(b))

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
export const niceLabel = (s: string) => cap(s.replace(/[_-]/g, " "))
export const resourceTitle = (id: string) => {
  const [first, ...rest] = id.split(".")
  return rest.length ? `${niceLabel(first!)}: ${niceLabel(rest.join(" ")).toLowerCase()}` : niceLabel(first!)
}

export type PickerApp = {
  app: string
  displayName?: string
  permissions: readonly string[]
  descriptions?: Readonly<Record<string, string>>
}

type ResourceRow = {
  id: string
  fullResource: string
  description: string
  actions: { action: string; permission: string; vanished: boolean }[]
  vanishedOnly: boolean
}

type AppSection = {
  app: string
  displayName?: string
  resources: ResourceRow[]
  registeredPermissions: string[]
  vanishedPermissions: string[]
}

/** Counts actions that appear more than once in `permissions`, sorted in canonical action order. */
function repeatedActions(permissions: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const p of permissions) {
    const [, act] = splitPermission(p)
    counts.set(act, (counts.get(act) ?? 0) + 1)
  }
  return sortActions([...counts.entries()].filter(([, n]) => n > 1).map(([a]) => a))
}

function BulkMenuItems({ permissions, onSelect }: { permissions: readonly string[]; onSelect: (mode: string) => void }) {
  const acts = repeatedActions(permissions)
  return (
    <>
      {acts.map((act) => (
        <DropdownMenuItem key={act} onClick={() => onSelect(act)}>
          Select all {niceLabel(act)}
        </DropdownMenuItem>
      ))}
      {acts.length > 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem onClick={() => onSelect("*")}>Select everything</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onSelect("")}>Clear selection</DropdownMenuItem>
    </>
  )
}

/** Locked permission: greyed, cannot be ticked (only unticked if already stored), and explains why on hover, focus, and tap. */
function LockedAction({ permission, action, selected, readOnly, orgId, canOpenAppsAndFeatures, onUntick }: {
  permission: string
  action: string
  selected: boolean
  readOnly?: boolean
  orgId?: string
  canOpenAppsAndFeatures?: boolean
  onUntick: () => void
}) {
  const [open, setOpen] = useState(false)
  const pinnedRef = useRef(false)
  const justClosedRef = useRef(false)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clearClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current)
      closeTimer.current = undefined
    }
  }
  const scheduleClose = () => {
    clearClose()
    if (pinnedRef.current) return
    closeTimer.current = setTimeout(() => setOpen(false), 150)
  }
  const markClosed = () => {
    pinnedRef.current = false
    justClosedRef.current = true
    if (suppressTimer.current) clearTimeout(suppressTimer.current)
    suppressTimer.current = setTimeout(() => { justClosedRef.current = false }, 250)
  }
  useEffect(() => () => {
    clearClose()
    if (suppressTimer.current) clearTimeout(suppressTimer.current)
  }, [])

  return (
    <span
      className="inline-flex min-h-6 touch:min-h-10 items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground/75"
      onMouseEnter={() => { if (!justClosedRef.current) { clearClose(); setOpen(true) } }}
      onMouseLeave={scheduleClose}
    >
      <Checkbox
        checked={selected}
        disabled={readOnly || !selected}
        aria-label={permission}
        onCheckedChange={(v) => { if (v !== true && selected) onUntick() }}
      />
      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) markClosed() }}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Why ${permission} is unavailable`}
            onFocus={() => { if (!justClosedRef.current) { clearClose(); setOpen(true) } }}
            onBlur={scheduleClose}
            onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); markClosed(); setOpen(false) } }}
            onClick={(e) => {
              e.preventDefault()
              clearClose()
              const next = !pinnedRef.current
              pinnedRef.current = next
              if (!next) markClosed()
              setOpen(next)
            }}
            className="inline-flex items-center gap-1 rounded-sm text-muted-foreground/75 hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{niceLabel(action)}</span>
            <Lock className="size-3 shrink-0" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-64 p-3 text-xs leading-relaxed"
          onMouseEnter={clearClose}
          onMouseLeave={scheduleClose}
          onFocus={clearClose}
          onBlur={scheduleClose}
        >
          <p className="text-foreground">This organization does not have this feature.</p>
          {canOpenAppsAndFeatures && orgId ? (
            <Link
              to="/system/organizations/$id/apps"
              params={{ id: orgId }}
              className="mt-1.5 inline-block font-medium text-foreground underline underline-offset-4 hover:text-primary"
            >
              Apps and features
            </Link>
          ) : (
            <p className="mt-1 text-muted-foreground">To add it, contact Noovoleum.</p>
          )}
        </PopoverContent>
      </Popover>
    </span>
  )
}

function ResourceDescription({ description, vanished }: { description: string; vanished: boolean }) {
  if (vanished && !description) {
    return <p className="text-[13px] leading-snug text-muted-foreground">No longer registered by the app.</p>
  }
  if (!description) return <span />
  const parts = description.split("; ")
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          title={description}
          className="line-clamp-2 max-w-full text-left text-[13px] leading-snug text-muted-foreground hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
        >
          {description}
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 p-3 text-xs leading-relaxed">
        {parts.length > 1 ? (
          <ul className="space-y-1">
            {parts.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        ) : (
          <p>{description}</p>
        )}
      </HoverCardContent>
    </HoverCard>
  )
}

export function PermissionPicker({
  apps,
  selected,
  stored,
  onToggle,
  onToggleMany,
  allowed,
  orgId,
  canOpenAppsAndFeatures,
  readOnly,
}: {
  apps: readonly PickerApp[]
  selected: ReadonlySet<string>
  /** Stored permissions from the server so unregistered ones stay visible and removable during editing. */
  stored?: readonly string[]
  onToggle?: (permission: string, on: boolean) => void
  onToggleMany?: (changes: ReadonlyArray<{ permission: string; on: boolean }>) => void
  allowed?: (permission: string) => boolean
  orgId?: string
  canOpenAppsAndFeatures?: boolean
  readOnly?: boolean
}) {
  const [query, setQuery] = useState("")

  // Build unified app sections: registered catalog + any stored/selected vanished permissions.
  const sections = useMemo<AppSection[]>(() => {
    const known = new Set(apps.flatMap((a) => a.permissions))
    const vanishedAll = new Set<string>()
    for (const p of selected) if (!p.includes("*") && !known.has(p)) vanishedAll.add(p)
    for (const p of stored ?? []) if (!p.includes("*") && !known.has(p)) vanishedAll.add(p)

    const vanishedByApp = new Map<string, string[]>()
    for (const p of [...vanishedAll].sort()) {
      const app = p.split(":")[0]!
      vanishedByApp.set(app, [...(vanishedByApp.get(app) ?? []), p])
    }

    const buildSection = (app: string, displayName: string | undefined, registered: readonly string[], descriptions: Readonly<Record<string, string>> | undefined, vanished: readonly string[]): AppSection => {
      const byResource = new Map<string, Map<string, { action: string; permission: string; vanished: boolean }>>()
      const addPerm = (p: string, isVanished: boolean) => {
        const [fullRes, act] = splitPermission(p)
        const resId = fullRes.startsWith(`${app}:`) ? fullRes.slice(app.length + 1) : fullRes
        let acts = byResource.get(resId)
        if (!acts) { acts = new Map(); byResource.set(resId, acts) }
        if (!acts.has(act)) acts.set(act, { action: act, permission: p, vanished: isVanished })
      }
      for (const p of registered) addPerm(p, false)
      for (const p of vanished) addPerm(p, true)

      const resources: ResourceRow[] = [...byResource.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, actsMap]) => {
          const sortedNames = sortActions([...actsMap.keys()])
          const actions = sortedNames.map((a) => actsMap.get(a)!)
          const fullResource = `${app}:${id}`
          const description = descriptions?.[id] ?? descriptions?.[fullResource] ?? ""
          return {
            id,
            fullResource,
            description,
            actions,
            vanishedOnly: actions.every((a) => a.vanished),
          }
        })

      return {
        app,
        displayName,
        resources,
        registeredPermissions: [...registered],
        vanishedPermissions: [...vanished],
      }
    }

    const out: AppSection[] = apps.map((a) =>
      buildSection(a.app, a.displayName, a.permissions, a.descriptions, vanishedByApp.get(a.app) ?? []),
    )
    const knownApps = new Set(apps.map((a) => a.app))
    for (const [app, perms] of [...vanishedByApp.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!knownApps.has(app)) out.push(buildSection(app, undefined, [], undefined, perms))
    }
    return out
  }, [apps, selected, stored])

  const names = useMemo(() => appDisplayNames(sections), [sections])

  const [openApps, setOpenApps] = useState<Set<string>>(() => {
    if (sections.length <= 3) return new Set(sections.map((s) => s.app))
    const initial = new Set<string>()
    for (const s of sections) {
      if (s.vanishedPermissions.length > 0 || s.registeredPermissions.some((p) => selected.has(p))) {
        initial.add(s.app)
      }
    }
    if (initial.size === 0 && sections[0]) initial.add(sections[0].app)
    return initial
  })

  // When sections load asynchronously (e.g. apps catalog arrives after mount), ensure sensible initial open state once.
  const initializedRef = useRef(sections.length > 0)
  useEffect(() => {
    if (!sections.length) return
    if (!initializedRef.current) {
      initializedRef.current = true
      if (sections.length <= 3) {
        setOpenApps(new Set(sections.map((s) => s.app)))
      } else {
        const next = new Set<string>()
        for (const s of sections) {
          if (s.vanishedPermissions.length > 0 || s.registeredPermissions.some((p) => selected.has(p))) next.add(s.app)
        }
        if (next.size === 0 && sections[0]) next.add(sections[0].app)
        setOpenApps(next)
      }
      return
    }
    // Always surface any app that gains vanished permissions so they are never hidden.
    const withVanished = sections.filter((s) => s.vanishedPermissions.length > 0).map((s) => s.app)
    if (withVanished.some((app) => !openApps.has(app))) {
      setOpenApps((prev) => new Set([...prev, ...withVanished]))
    }
  }, [sections])

  const needle = query.trim().toLowerCase()
  const words = needle ? needle.split(/\s+/).filter(Boolean) : []

  const filteredSections = useMemo(() => {
    if (!words.length) return sections
    return sections
      .map((s) => {
        const appName = names.get(s.app)?.text ?? s.app
        const resources = s.resources.filter((r) => {
          const haystack = [
            appName, s.app, r.id, resourceTitle(r.id), r.description,
            ...r.actions.flatMap((a) => [a.action, niceLabel(a.action), a.permission]),
          ].join(" ").toLowerCase()
          return words.every((w) => haystack.includes(w))
        })
        return { ...s, resources }
      })
      .filter((s) => s.resources.length > 0)
  }, [sections, words, names])

  const isAllowed = (p: string) => allowed?.(p) ?? true

  const applyOne = (p: string, on: boolean) => {
    if (readOnly) return
    onToggle?.(p, on)
  }

  const applyBulk = (targetPerms: readonly string[], mode: string) => {
    if (readOnly) return
    const changes: { permission: string; on: boolean }[] = []
    for (const p of targetPerms) {
      if (!isAllowed(p)) continue
      const want = mode === "" ? false : mode === "*" ? true : p.endsWith(`:${mode}`) ? true : null
      if (want === null) continue
      if (selected.has(p) !== want) changes.push({ permission: p, on: want })
    }
    if (!changes.length) return
    if (onToggleMany) onToggleMany(changes)
    else for (const c of changes) onToggle?.(c.permission, c.on)
  }

  const shownGrantable = useMemo(
    () => filteredSections.flatMap((s) => s.resources.flatMap((r) => r.actions.filter((a) => !a.vanished && isAllowed(a.permission)).map((a) => a.permission))),
    [filteredSections, allowed],
  )

  return (
    <div className="@container space-y-2">
      {/* Search + global Bulk select bar */}
      <div className="flex items-stretch overflow-hidden rounded-lg border border-input bg-transparent focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
        <label className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none ml-3 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search permissions…"
            aria-label="Search permissions"
            className="h-9.5 touch:h-11 w-full min-w-0 bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground"
          />
        </label>
        {!readOnly && shownGrantable.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1.5 border-l px-3.5 text-sm font-medium hover:bg-muted focus-visible:bg-muted focus-visible:outline-none touch:min-h-11"
              >
                <span>Bulk select</span>
                <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <BulkMenuItems permissions={shownGrantable} onSelect={(m) => applyBulk(shownGrantable, m)} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {/* Collapsible app sections */}
      {filteredSections.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 py-6 text-sm text-muted-foreground">
          <p role="status">No permission matches this search.</p>
          {query && (
            <Button type="button" variant="outline" size="sm" onClick={() => setQuery("")}>
              Clear search
            </Button>
          )}
        </div>
      ) : (
        <div className="divide-y border-b">
          {filteredSections.map((section) => {
            const info = names.get(section.app) ?? { name: section.app, text: section.app }
            const isOpen = words.length > 0 || openApps.has(section.app)
            const fullSection = sections.find((x) => x.app === section.app) ?? section
            const grantable = fullSection.registeredPermissions.filter(isAllowed)
            const total = fullSection.registeredPermissions.length
            const on = fullSection.registeredPermissions.filter((p) => selected.has(p)).length
            const vanishedSelected = fullSection.vanishedPermissions.filter((p) => selected.has(p)).length

            return (
              <section key={section.app} aria-label={info.text}>
                <div className="flex min-h-12 items-center gap-2">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenApps((prev) => {
                      const next = new Set(prev)
                      if (next.has(section.app)) next.delete(section.app)
                      else next.add(section.app)
                      return next
                    })}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 py-3 text-left text-sm font-medium hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} aria-hidden />
                    <span className="truncate">{info.name}</span>
                    {info.disambiguate && (
                      <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">{info.disambiguate}</span>
                    )}
                    {vanishedSelected > 0 && (
                      <Badge tone="warning" className="shrink-0">{vanishedSelected} unregistered</Badge>
                    )}
                  </button>

                  {total > 0 && (!readOnly && grantable.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${info.text}: ${on} of ${total} allowed. Select several`}
                          className={cn(
                            "shrink-0 rounded-md border px-2 py-1 font-mono text-xs font-medium tabular-nums transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:min-h-10 touch:px-3",
                            on > 0
                              ? "border-tone-info/40 bg-tone-info/10 text-tone-info"
                              : "border-border text-muted-foreground",
                          )}
                        >
                          <strong className={cn("font-semibold", on > 0 ? "text-inherit" : "text-foreground")}>{on}</strong>/{total}
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-48">
                        <BulkMenuItems permissions={grantable} onSelect={(m) => applyBulk(grantable, m)} />
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <span
                      aria-label={`${info.text}: ${on} of ${total} allowed`}
                      className={cn(
                        "shrink-0 rounded-md border px-2 py-1 font-mono text-xs font-medium tabular-nums",
                        on > 0
                          ? "border-tone-info/40 bg-tone-info/10 text-tone-info"
                          : "border-border text-muted-foreground",
                      )}
                    >
                      <strong className={cn("font-semibold", on > 0 ? "text-inherit" : "text-foreground")}>{on}</strong>/{total}
                    </span>
                  ))}
                </div>

                {isOpen && (
                  <div>
                    {section.resources.map((res) => (
                      <div
                        key={res.id}
                        className="grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-t border-dashed py-2.5 pr-1.5 pl-3 @[560px]:grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)_auto] @[560px]:pl-8"
                      >
                        <div className="min-w-0">
                          <div
                            title={res.fullResource}
                            className={cn("truncate text-sm font-medium", res.vanishedOnly && "text-muted-foreground line-through decoration-destructive/60")}
                          >
                            {resourceTitle(res.id)}
                          </div>
                          {res.vanishedOnly && (
                            <span className="text-xs text-tone-warning">No longer registered</span>
                          )}
                        </div>

                        <div className="min-w-0">
                          <ResourceDescription description={res.description} vanished={res.vanishedOnly} />
                        </div>

                        <div className="flex max-w-full flex-wrap justify-start gap-x-3.5 gap-y-1 rounded-lg border px-2.5 py-1.5 @[560px]:max-w-[19.5rem] @[560px]:justify-end @[560px]:justify-self-end">
                          {res.actions.map(({ action, permission, vanished }) => {
                            const checked = selected.has(permission)
                            if (vanished) {
                              return (
                                <label
                                  key={permission}
                                  title="No longer registered by the app"
                                  className={cn(
                                    "inline-flex min-h-6 touch:min-h-10 items-center gap-2 whitespace-nowrap text-sm text-muted-foreground select-none",
                                    !readOnly && "cursor-pointer",
                                  )}
                                >
                                  <Checkbox
                                    checked={checked}
                                    disabled={readOnly}
                                    aria-label={permission}
                                    onCheckedChange={(v) => applyOne(permission, v === true)}
                                  />
                                  <span className="line-through decoration-destructive/60">{niceLabel(action)}</span>
                                </label>
                              )
                            }
                            if (!isAllowed(permission)) {
                              return (
                                <LockedAction
                                  key={permission}
                                  permission={permission}
                                  action={action}
                                  selected={checked}
                                  readOnly={readOnly}
                                  orgId={orgId}
                                  canOpenAppsAndFeatures={canOpenAppsAndFeatures}
                                  onUntick={() => applyOne(permission, false)}
                                />
                              )
                            }
                            return (
                              <label
                                key={permission}
                                className={cn(
                                  "inline-flex min-h-6 touch:min-h-10 items-center gap-2 whitespace-nowrap text-sm select-none",
                                  !readOnly && "cursor-pointer",
                                )}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={readOnly}
                                  aria-label={permission}
                                  onCheckedChange={(v) => applyOne(permission, v === true)}
                                />
                                <span>{niceLabel(action)}</span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
