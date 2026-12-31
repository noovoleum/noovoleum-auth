// Shared permission picker for role editors and organization Apps and features (ceiling).
// Apps fold open; each resource row shows title, two-line description (full on hover/focus, unclamped on touch), and its actions as labelled checkboxes.
import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import { ChevronDown, ChevronRight, Lock, Search } from "lucide-react"
import {
  Badge, Button, Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger, HoverCard, HoverCardContent, HoverCardTrigger, Popover, PopoverContent, PopoverTrigger,
  cn,
} from "@noovoleum/ui"
import { authPermissions, authRows } from "../role-permissions"
import { appDisplayNames, splitPermission } from "../data"

const RANK = ["view", "read", "create", "edit", "manage"]
export const actionRank = (action: string) => (RANK.indexOf(action) + 1) || 50
export const sortActions = (actions: readonly string[]) =>
  [...actions].sort((a, b) => actionRank(a) - actionRank(b) || a.localeCompare(b))

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
export const niceLabel = (s: string) => (s === "*" ? "Every action" : cap(s.replace(/[_-]/g, " ")))
export const resourceTitle = (id: string) => {
  if (id === "*") return "Every resource"
  const [first, ...rest] = id.split(".")
  return rest.length ? `${niceLabel(first!)}: ${niceLabel(rest.join(" ")).toLowerCase()}` : niceLabel(first!)
}

export type PickerApp = {
  app: string
  displayName?: string
  permissions: readonly string[]
  descriptions?: Readonly<Record<string, string>>
}

export type ExtraPermKind = "unregistered" | "not-grantable" | "wildcard"

/** Who uses an app or one of its features, for the Apps and features page: the roles that grant something of it inside the
 *  organization's limit, with the page of a role that has one, and the people holding them, counted once each. */
export type PickerUsageRole = { key: string; name: string; people: number; link?: { orgId: string; roleId: string } }
export type PickerUsage = { roles: readonly PickerUsageRole[]; people: number }

/** One shared classification for stored permissions outside the grantable catalog.
 *  Used identically by the page alert, app header badges, and extra removable rows. */
export function classifyExtraPermission(
  permission: string,
  grantable: ReadonlySet<string>,
  registered: ReadonlySet<string>,
): ExtraPermKind | null {
  if (grantable.has(permission)) return null
  if (permission.includes("*")) return "wildcard"
  if (registered.has(permission)) return "not-grantable"
  return "unregistered"
}

export function countExtraPermissions(
  permissions: Iterable<string>,
  grantable: ReadonlySet<string>,
  registered: ReadonlySet<string>,
) {
  let unregistered = 0
  let disallowed = 0
  for (const p of permissions) {
    const kind = classifyExtraPermission(p, grantable, registered)
    if (kind === "unregistered") unregistered++
    else if (kind === "not-grantable" || kind === "wildcard") disallowed++
  }
  return { unregistered, disallowed, total: unregistered + disallowed }
}

export function extraNoticeText(unregistered: number, disallowed: number) {
  const uWord = unregistered === 1 ? "permission" : "permissions"
  const dWord = disallowed === 1 ? "permission" : "permissions"
  if (unregistered > 0 && disallowed > 0) {
    return `This role includes ${unregistered} ${uWord} no longer registered and ${disallowed} that can’t be part of a role. Uncheck to remove before saving.`
  }
  if (unregistered > 0) {
    return `This role includes ${unregistered} ${uWord} no longer registered by ${unregistered === 1 ? "its app" : "their apps"}. Uncheck to remove before saving.`
  }
  return `This role includes ${disallowed} ${dWord} that can’t be part of a role. Uncheck to remove before saving.`
}

type ResourceRow = {
  key: string
  id: string
  fullResource: string
  description: string
  kind: "normal" | ExtraPermKind
  actions: { action: string; permission: string; kind: "normal" | ExtraPermKind }[]
}

type AppSection = {
  app: string
  displayName?: string
  resources: ResourceRow[]
  registeredPermissions: string[]
  extraPermissions: { permission: string; kind: ExtraPermKind }[]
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
const notHeld = "You don’t have this yourself, so you can’t give it."
const missing = "This organization does not have this."
function LockedAction({ reason, permission, action, selected, readOnly, orgId, canOpenAppsAndFeatures, onUntick }: {
  permission: string
  action: string
  selected: boolean
  readOnly?: boolean
  orgId?: string
  canOpenAppsAndFeatures?: boolean
  reason?: string
  onUntick: () => void
}) {
  const [open, setOpen] = useState(false)
  const dismissedByEscape = useRef(false)

  return (
    <span className="inline-flex min-h-6 touch:min-h-11 items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground/75">
      <Checkbox className="dark:data-disabled:opacity-100 dark:border-muted-foreground/75"
        checked={selected}
        disabled={readOnly || !selected}
        aria-label={permission}
        onCheckedChange={(v) => { if (v !== true && selected) onUntick() }}
      />
      <Popover
        open={open}
        openOnHover
        delay={0}
        closeDelay={150}
        onOpenChange={(next, details) => {
          if (!next && details?.reason === "escape-key") dismissedByEscape.current = true
          setOpen(next)
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Why ${permission} is unavailable`}
            onFocus={(e) => {
              if (dismissedByEscape.current) { dismissedByEscape.current = false; return }
              if (e.currentTarget.matches(":focus-visible")) setOpen(true)
            }}
            onBlur={(e) => {
              dismissedByEscape.current = false
              if (!e.relatedTarget || !(e.relatedTarget as Element).closest('[data-slot="popover-content"]')) {
                setOpen(false)
              }
            }}
            className="inline-flex touch:min-h-11 items-center gap-1 rounded-sm text-muted-foreground/75 hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{niceLabel(action)}</span>
            <Lock className="size-3 shrink-0" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 p-3 text-xs leading-relaxed">
          <p className="text-foreground">{reason ?? "This organization does not have this feature."}</p>
          {reason === notHeld ? null : canOpenAppsAndFeatures && orgId ? (
            <Link
              to="/system/organizations/$id/apps"
              params={{ id: orgId }}
              className="mt-1.5 inline-flex touch:min-h-11 touch:items-center font-medium text-foreground underline underline-offset-4 hover:text-primary"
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

function ResourceDescription({ description, kind }: { description: string; kind: "normal" | ExtraPermKind }) {
  if (kind === "unregistered") {
    return <p className="text-[13px] leading-snug text-muted-foreground">No longer registered by the app.</p>
  }
  if (kind === "not-grantable" || kind === "wildcard") {
    return <p className="text-[13px] leading-snug text-muted-foreground">Can’t be part of a role.</p>
  }
  if (!description) return <span />
  const parts = description.split("; ")
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          className="line-clamp-2 touch:line-clamp-none max-w-full text-left text-[13px] leading-snug text-muted-foreground hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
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

/** "2 roles · 5 people" on an app, "3 roles" on a feature: the roles behind it on hover, focus, tap and Enter, each with its people. */
function UsageBadge({ usage, label, of }: { usage: PickerUsage; label: string; of: string }) {
  const [open, setOpen] = useState(false)
  const pinned = useRef(false)
  const peopleText = `${usage.people} ${usage.people === 1 ? "person" : "people"}`
  return (
    <HoverCard
      open={open}
      openDelay={200}
      onOpenChange={(next, details) => {
        // Pinned by a press: the pointer leaving does not close it.
        if (!next && pinned.current && details.reason === "trigger-hover") return details.cancel()
        if (!next) pinned.current = false
        setOpen(next)
      }}
    >
      <HoverCardTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${of}: ${label}, ${peopleText}`}
          onClick={() => {
            if (open && pinned.current) { pinned.current = false; setOpen(false) }
            else { pinned.current = true; setOpen(true) }
          }}
          className="inline-flex min-h-6 touch:min-h-11 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>{label}</span>{" "}
          <span className="text-muted-foreground">· {peopleText}</span>
        </button>
      </HoverCardTrigger>
      <HoverCardContent align="end" className="w-72 p-3 text-xs">
        <p className="mb-1.5 font-medium text-foreground">{label} · {peopleText}</p>
        <ul className="max-h-72 space-y-1.5 overflow-y-auto">
          {usage.roles.map((r) => (
            <li key={r.key} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {r.link
                  ? <Link to="/orgs/$orgId/roles/$roleId" params={r.link} search={{ tab: "permissions" }} className="inline-flex touch:min-h-11 touch:items-center underline underline-offset-4 hover:text-primary">{r.name}</Link>
                  : r.name}
              </span>
              <span className="shrink-0 text-muted-foreground">{r.people} {r.people === 1 ? "person" : "people"}</span>
            </li>
          ))}
        </ul>
      </HoverCardContent>
    </HoverCard>
  )
}

export function PermissionPicker({
  apps,
  registered,
  allApps,
  selected,
  stored,
  hideWildcards,
  onToggle,
  onToggleMany,
  allowed,
  tenant,
  held,
  orgId,
  orgName,
  canOpenAppsAndFeatures,
  usage,
  readOnly,
}: {
  /** Grantable apps and their grantable permissions (decides what may be ticked). */
  apps: readonly PickerApp[]
  /** Unfiltered set of every registered permission across all apps. */
  registered: ReadonlySet<string>
  /** Optional unfiltered app list for resolving display names of apps whose permissions are all non-grantable. */
  allApps?: ReadonlyArray<{ app: string; displayName?: string }>
  selected: ReadonlySet<string>
  /** Stored permissions from the server so non-grantable, wildcard, and unregistered ones stay visible and removable during editing. */
  stored?: readonly string[]
  /** Ceiling editor keeps `*` represented via covered permissions rather than as extra rows. */
  hideWildcards?: boolean
  onToggle?: (permission: string, on: boolean) => void
  onToggleMany?: (changes: ReadonlyArray<{ permission: string; on: boolean }>) => void
  allowed?: (permission: string) => boolean
  /** Include the organization’s own permissions. An empty built-in starts folded. */
  tenant?: "builtin" | "custom"
  held?: (permission: string) => boolean
  orgId?: string
  /** The organization's name, for the sentence under a feature it may not use. */
  orgName?: string
  canOpenAppsAndFeatures?: boolean
  /** Who uses an app (`resource` null) or one of its features; absent while unknown, and nothing is shown then. */
  usage?: (app: string, resource: string | null) => PickerUsage | undefined
  readOnly?: boolean
}) {
  const [query, setQuery] = useState("")

  const grantableSet = useMemo(() => new Set([...(tenant ? authPermissions : []), ...apps.flatMap((a) => a.permissions)]), [apps, tenant])
  const displayNameByApp = useMemo(() => {
    const map = new Map<string, string | undefined>()
    for (const a of allApps ?? []) map.set(a.app, a.displayName)
    for (const a of apps) if (a.displayName !== undefined) map.set(a.app, a.displayName)
    return map
  }, [apps, allApps])

  // Build unified app sections: grantable catalog + any stored/selected extra permissions (unregistered, not-grantable, or `*`).
  const sections = useMemo<AppSection[]>(() => {
    const extraAll = new Set<string>()
    for (const p of selected) if (!grantableSet.has(p) && (!hideWildcards || !p.includes("*"))) extraAll.add(p)
    for (const p of stored ?? []) if (!grantableSet.has(p) && (!hideWildcards || !p.includes("*"))) extraAll.add(p)

    const extraByApp = new Map<string, { permission: string; kind: ExtraPermKind }[]>()
    for (const p of [...extraAll].sort()) {
      const kind = classifyExtraPermission(p, grantableSet, registered)
      if (!kind) continue
      const app = p.split(":")[0]!
      extraByApp.set(app, [...(extraByApp.get(app) ?? []), { permission: p, kind }])
    }

    const buildSection = (
      app: string,
      displayName: string | undefined,
      grantablePerms: readonly string[],
      descriptions: Readonly<Record<string, string>> | undefined,
      extras: readonly { permission: string; kind: ExtraPermKind }[],
    ): AppSection => {
      const normalByResource = new Map<string, string[]>()
      for (const p of grantablePerms) {
        const [fullRes, act] = splitPermission(p)
        const resId = fullRes.startsWith(`${app}:`) ? fullRes.slice(app.length + 1) : fullRes
        normalByResource.set(resId, [...(normalByResource.get(resId) ?? []), act])
      }

      const extraByResourceAndKind = new Map<string, { resId: string; kind: ExtraPermKind; acts: { action: string; permission: string }[] }>()
      for (const { permission: p, kind } of extras) {
        const [fullRes, act] = splitPermission(p)
        const resId = p === "*" ? "*" : fullRes.startsWith(`${app}:`) ? fullRes.slice(app.length + 1) : fullRes
        const bucketKey = `${resId}\0${kind}`
        let bucket = extraByResourceAndKind.get(bucketKey)
        if (!bucket) { bucket = { resId, kind, acts: [] }; extraByResourceAndKind.set(bucketKey, bucket) }
        if (!bucket.acts.some((a) => a.permission === p)) bucket.acts.push({ action: act, permission: p })
      }

      const rows: ResourceRow[] = []
      const allResIds = new Set([...normalByResource.keys(), ...[...extraByResourceAndKind.values()].map((b) => b.resId)])
      for (const resId of [...allResIds].sort((a, b) => a.localeCompare(b))) {
        const fullResource = resId === "*" && app === "*" ? "*" : `${app}:${resId}`
        const normalActs = normalByResource.get(resId)
        if (normalActs?.length) {
          rows.push({
            key: `${resId}:normal`,
            id: resId,
            fullResource,
            description: descriptions?.[resId] ?? descriptions?.[fullResource] ?? "",
            kind: "normal",
            actions: sortActions(normalActs).map((act) => ({ action: act, permission: `${app}:${resId}:${act}`, kind: "normal" })),
          })
        }
        for (const kind of ["not-grantable", "wildcard", "unregistered"] as const) {
          const bucket = extraByResourceAndKind.get(`${resId}\0${kind}`)
          if (!bucket) continue
          rows.push({
            key: `${resId}:${kind}`,
            id: resId,
            fullResource,
            description: "",
            kind,
            actions: [...bucket.acts]
              .sort((a, b) => actionRank(a.action) - actionRank(b.action) || a.action.localeCompare(b.action))
              .map((a) => ({ action: a.action, permission: a.permission, kind })),
          })
        }
      }

      return {
        app,
        displayName,
        resources: rows,
        registeredPermissions: [...grantablePerms],
        extraPermissions: [...extras],
      }
    }

    const out: AppSection[] = apps.map((a) =>
      buildSection(a.app, a.displayName ?? displayNameByApp.get(a.app), a.permissions, a.descriptions, extraByApp.get(a.app) ?? []),
    )
    const knownApps = new Set(apps.map((a) => a.app))
    for (const [app, extras] of [...extraByApp.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (!knownApps.has(app)) out.push(buildSection(app, displayNameByApp.get(app), [], undefined, extras))
    }
    if (tenant) out.unshift({
      app: "@organization", displayName: "NoovAuth", registeredPermissions: authPermissions, extraPermissions: [],
      resources: authRows.map(({ title, description, actions }) => ({
        key: title, id: title, fullResource: title, description, kind: "normal",
        actions: Object.entries(actions).map(([permission, action]) => ({ permission, action, kind: "normal" })),
      })),
    })
    return out
  }, [apps, grantableSet, registered, selected, stored, hideWildcards, displayNameByApp, tenant])

  const names = useMemo(() => appDisplayNames(sections), [sections])

  const autoOpenedRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const [openApps, setOpenApps] = useState<Set<string>>(() => {
    if (!sections.length) return new Set<string>()
    initializedRef.current = true
    const initial = new Set<string>()
    if (tenant === "builtin") {
      for (const s of sections) if (s.registeredPermissions.some((p) => selected.has(p))) initial.add(s.app)
    } else if (sections.length <= 3) {
      for (const s of sections) initial.add(s.app)
    } else {
      for (const s of sections) {
        if (s.extraPermissions.length > 0 || s.registeredPermissions.some((p) => selected.has(p))) {
          initial.add(s.app)
        }
      }
      if (initial.size === 0 && sections[0]) initial.add(sections[0].app)
    }
    for (const s of sections) if (s.extraPermissions.length > 0) autoOpenedRef.current.add(s.app)
    return initial
  })

  // Handle async catalog arrival once, and auto-open newly appearing extra-permission apps at most once (so folded apps stay folded).
  useEffect(() => {
    if (!sections.length) return
    if (!initializedRef.current) {
      initializedRef.current = true
      const next = new Set<string>()
      if (sections.length <= 3) {
        for (const s of sections) next.add(s.app)
      } else {
        for (const s of sections) {
          if (s.extraPermissions.length > 0 || s.registeredPermissions.some((p) => selected.has(p))) next.add(s.app)
        }
        if (next.size === 0 && sections[0]) next.add(sections[0].app)
      }
      for (const s of sections) if (s.extraPermissions.length > 0) autoOpenedRef.current.add(s.app)
      setOpenApps(next)
      return
    }
    const newlyExtra = sections
      .filter((s) => s.extraPermissions.length > 0 && !autoOpenedRef.current.has(s.app))
      .map((s) => s.app)
    if (newlyExtra.length > 0) {
      for (const app of newlyExtra) autoOpenedRef.current.add(app)
      setOpenApps((prev) => new Set([...prev, ...newlyExtra]))
    }
  }, [sections, selected])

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

  const reason = (p: string) => allowed && !allowed(p) ? missing : held && !held(p) ? notHeld : undefined
  const isAllowed = (p: string) => !reason(p)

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
    () => filteredSections.flatMap((s) =>
      s.resources.flatMap((r) =>
        r.kind === "normal"
          ? r.actions.filter((a) => isAllowed(a.permission)).map((a) => a.permission)
          : [],
      ),
    ),
    [filteredSections, allowed, held],
  )

  return (
    <div className="@container space-y-2">
      {/* Search + global Bulk select bar */}
      {sections.length > 0 && (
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
      )}

      {/* Collapsible app sections */}
      {sections.length === 0 ? null : filteredSections.length === 0 ? (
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
            const appUsage = usage?.(section.app, null)
            const isOpen = words.length > 0 || openApps.has(section.app)
            const fullSection = sections.find((x) => x.app === section.app) ?? section
            const grantable = fullSection.registeredPermissions.filter(isAllowed)
            const total = fullSection.registeredPermissions.length
            const on = fullSection.registeredPermissions.filter((p) => selected.has(p)).length
            const extraUnregistered = fullSection.extraPermissions.filter((x) => x.kind === "unregistered" && selected.has(x.permission)).length
            const extraDisallowed = fullSection.extraPermissions.filter((x) => (x.kind === "not-grantable" || x.kind === "wildcard") && selected.has(x.permission)).length

            return (
              <section key={section.app} aria-label={info.text}>
                <div className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 py-1 @[480px]:flex-nowrap @[480px]:py-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenApps((prev) => {
                      const next = new Set(prev)
                      if (next.has(section.app)) next.delete(section.app)
                      else next.add(section.app)
                      return next
                    })}
                    className="flex min-w-36 flex-1 touch:min-h-11 items-center gap-2.5 rounded-md px-1.5 py-3 text-left text-sm font-medium hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} aria-hidden />
                    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="max-w-full truncate">{info.name}</span>
                      {info.disambiguate && (
                        <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">{info.disambiguate}</span>
                      )}
                      {extraUnregistered > 0 && (
                        <Badge tone="warning" className="shrink-0">{extraUnregistered} unregistered</Badge>
                      )}
                      {extraDisallowed > 0 && (
                        <Badge tone="warning" className="shrink-0">{extraDisallowed} not allowed in roles</Badge>
                      )}
                    </span>
                  </button>
                  {appUsage && (appUsage.roles.length
                    ? <UsageBadge usage={appUsage} label={`${appUsage.roles.length} ${appUsage.roles.length === 1 ? "role" : "roles"}`} of={info.text} />
                    : <span className="shrink-0 rounded-md border px-2 py-1 text-xs font-medium text-muted-foreground">0 roles</span>)}

                  {total > 0 && (!readOnly && grantable.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`${info.text}: ${on} of ${total} allowed. Select several`}
                          className={cn(
                            "shrink-0 rounded-md border px-2 py-1 font-mono text-xs font-medium tabular-nums transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11 touch:px-3",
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
                        key={res.key}
                        className="grid grid-cols-1 items-center gap-x-4 gap-y-1.5 border-t border-dashed py-2.5 pr-1.5 pl-3 @[560px]:grid-cols-[minmax(0,10.5rem)_minmax(0,1fr)_auto] @[560px]:pl-8"
                      >
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <div
                              title={res.fullResource}
                              className={cn(
                                "min-w-0 truncate text-sm font-medium",
                                res.kind === "unregistered" && "text-muted-foreground line-through decoration-destructive/60",
                                (res.kind === "not-grantable" || res.kind === "wildcard") && "text-muted-foreground",
                              )}
                            >
                              {section.app === "@organization" ? res.id : resourceTitle(res.id)}
                            </div>
                            {res.kind === "normal" && (() => {
                              const u = usage?.(section.app, res.id)
                              return u?.roles.length ? <UsageBadge usage={u} label={`${u.roles.length} ${u.roles.length === 1 ? "role" : "roles"}`} of={`${info.text}, ${resourceTitle(res.id)}`} /> : null
                            })()}
                          </div>
                          {res.kind === "unregistered" && (
                            <span className="text-xs text-tone-warning">No longer registered</span>
                          )}
                        </div>

                        <div className="min-w-0">
                          {section.app === "@organization"
                            ? <p className="text-[13px] leading-snug text-muted-foreground">{res.description}</p>
                            : <ResourceDescription description={res.description} kind={res.kind} />}
                        </div>

                        <div className={cn("flex max-w-full flex-wrap justify-start gap-x-3.5 gap-y-1 @[560px]:max-w-[19.5rem] @[560px]:justify-end @[560px]:justify-self-end", !tenant && "rounded-lg border px-2.5 py-1.5")}>
                          {res.actions.map(({ action, permission, kind }) => {
                            const checked = selected.has(permission)
                            if (kind !== "normal") {
                              return (
                                <label
                                  key={permission}
                                  className={cn(
                                    "inline-flex min-h-6 touch:min-h-11 items-center gap-2 whitespace-nowrap text-sm text-muted-foreground select-none",
                                    !readOnly && checked && "cursor-pointer",
                                  )}
                                >
                                  <Checkbox
                                    checked={checked}
                                    disabled={readOnly || !checked}
                                    aria-label={permission}
                                    onCheckedChange={(v) => { if (v !== true && checked) applyOne(permission, false) }}
                                  />
                                  <span className={cn(kind === "unregistered" && "line-through decoration-destructive/60")}>
                                    {niceLabel(action)}
                                  </span>
                                </label>
                              )
                            }
                            if (!isAllowed(permission)) {
                              return (
                                <LockedAction
                                  key={permission}
                                  permission={permission}
                                  action={action}
                                  reason={tenant ? reason(permission) : undefined}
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
                                  "inline-flex min-h-6 touch:min-h-11 items-center gap-2 whitespace-nowrap text-sm select-none",
                                  !readOnly && "cursor-pointer",
                                )}
                              >
                                <Checkbox className={tenant && readOnly ? "data-disabled:opacity-100 dark:border-muted-foreground/75" : undefined}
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
                        {tenant && res.kind === "normal" && [missing, notHeld].map((why) => {
                          const locked = res.actions.filter((a) => reason(a.permission) === why)
                          return locked.length ? <p key={why} className="border-t border-dashed bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground @[560px]:col-span-3">
                            <Lock aria-hidden className="mr-1 inline size-3" />
                            {locked.length < res.actions.length && `${locked.map((a) => niceLabel(a.action)).join(", ")}: `}{why}
                          </p> : null
                        })}
                        {!tenant && res.kind === "normal" && res.actions.every((a) => !isAllowed(a.permission)) && (
                          // Visible without a hover, so a phone reads the reason too; the link only for those who may open the page.
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-dashed bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground @[560px]:col-span-3">
                            <span>{orgName ? `${orgName} may not use this.` : "This organization may not use this."}</span>
                            {canOpenAppsAndFeatures && orgId
                              ? <Link to="/system/organizations/$id/apps" params={{ id: orgId }} className="inline-flex touch:min-h-11 touch:items-center font-medium text-foreground underline underline-offset-4 hover:text-primary">Allow in Apps and features →</Link>
                              : <span>To add it, contact Noovoleum.</span>}
                          </div>
                        )}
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
