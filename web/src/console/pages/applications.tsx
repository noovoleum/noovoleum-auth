import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult, Atom } from "effect/reactivity"
import { Schema } from "effect"
import {
  AppIcon, Badge, Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  EmptyRow, EmptyState, Field, FieldLabel, HoverCard, HoverCardContent, HoverCardTrigger, Input, Label, Skeleton,
  Textarea, cn, columnHeadClass, toast,
} from "@noovoleum/ui"
import { Building2, ChevronRight, Copy, ExternalLink, KeyRound, LayoutGrid, Plus, RefreshCw, Search, SearchX, Users } from "lucide-react"
import { PageHeader, SectionHeader, useMe } from "../shell"
import { ConfirmButton } from "../confirm"
import { appsAtom, metaAtom, myAppsAtom } from "../data"
import { ApiError } from "../directory-data"
import { ConfirmUserAction, type UserAction } from "./access"

const PermissionSpec = Schema.Struct({ actions: Schema.Array(Schema.String), description: Schema.optional(Schema.String) })
const PermissionMap = Schema.Record(Schema.String, PermissionSpec)
type PermissionMap = typeof PermissionMap.Type
const RegistryDiff = Schema.Struct({ current_version: Schema.NullOr(Schema.Number), candidate_version: Schema.Number,
  base_etag: Schema.NullOr(Schema.String), display_name_changed: Schema.Boolean, candidate_display_name: Schema.optional(Schema.String),
  added: Schema.Array(Schema.String), changed: Schema.Array(Schema.String),
  changed_descriptions: Schema.optional(Schema.Array(Schema.Struct({ permission: Schema.String, current: Schema.String, candidate: Schema.String }))),
  removed: Schema.Array(Schema.String), restores: Schema.Array(Schema.String), stale: Schema.optional(Schema.Boolean) })
const Client = Schema.Struct({ app: Schema.String, client_id: Schema.String, audience: Schema.String,
  disabled: Schema.NullOr(Schema.Boolean), redirects: Schema.NullOr(Schema.Array(Schema.String)),
  display_name: Schema.optional(Schema.String), display_name_override: Schema.optional(Schema.NullOr(Schema.String)),
  launch_url: Schema.optional(Schema.NullOr(Schema.String)), has_icon: Schema.optional(Schema.Boolean),
  scopes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))), machine_scopes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  grant_types: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))), token_auth_method: Schema.optional(Schema.NullOr(Schema.String)),
  require_pkce: Schema.optional(Schema.NullOr(Schema.Boolean)), skip_consent: Schema.optional(Schema.NullOr(Schema.Boolean)),
  rotation_pending: Schema.optional(Schema.Boolean), has_manifest: Schema.optional(Schema.Boolean),
  registry_url: Schema.optional(Schema.NullOr(Schema.String)), registry_hash: Schema.optional(Schema.NullOr(Schema.String)),
  registry_fetched_at: Schema.optional(Schema.NullOr(Schema.String)), registry_error: Schema.optional(Schema.NullOr(Schema.String)),
  registry_stale: Schema.optional(Schema.Boolean), registry_diff: Schema.optional(Schema.NullOr(RegistryDiff)),
  manifest_permissions: Schema.optional(PermissionMap), custom_permissions: Schema.optional(PermissionMap),
  agent_clients: Schema.optional(Schema.Array(Schema.Struct({ client_id: Schema.String, name: Schema.String, redirects: Schema.Array(Schema.String),
    disabled: Schema.Boolean, created_at: Schema.String, updated_at: Schema.String, registered_by: Schema.NullOr(Schema.String) }))) })
const Clients = Schema.Struct({ items: Schema.Array(Client) })
const IssuedClient = Schema.Struct({ app: Schema.String, client_id: Schema.String, client_secret: Schema.String })
const IssuedAgent = Schema.Struct({ client_id: Schema.String, name: Schema.String, redirects: Schema.Array(Schema.String) })
const Saved = Schema.Struct({ ok: Schema.Literal(true) })
const Pulled = Schema.Struct({ ok: Schema.Literal(true), hash: Schema.optional(Schema.NullOr(Schema.String)) })
const Applied = Schema.Struct({ etag: Schema.String })
const CustomSaved = Schema.Struct({ permissions: Schema.Array(Schema.String) })
const AppUsageOrg = Schema.Struct({ id: Schema.String, slug: Schema.String, name: Schema.String, allowed: Schema.Number, total: Schema.Number })
const AppUsageRole = Schema.Struct({ id: Schema.String, name: Schema.String, kind: Schema.String, org_id: Schema.String, org_slug: Schema.String, org_name: Schema.String, permissions: Schema.Number })
const AppUsagePerson = Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String, org_name: Schema.String, org_count: Schema.Number })
const AppUsage = Schema.Struct({
  organizations: Schema.optional(Schema.Struct({ total: Schema.Number, items: Schema.Array(AppUsageOrg) })),
  roles: Schema.optional(Schema.Struct({ total: Schema.Number, items: Schema.Array(AppUsageRole) })),
  people: Schema.optional(Schema.Struct({ total: Schema.Number, items: Schema.Array(AppUsagePerson) })),
})
type Client = typeof Client.Type
type IssuedClient = typeof IssuedClient.Type
type AppUsage = typeof AppUsage.Type
type RedirectDraft = { text: string; base: readonly string[] }
type ScopePicks = { profile?: boolean; email?: boolean }
type AppDrafts = { key: string; redirect: RedirectDraft | null; scopes: ScopePicks | null }
const registryKey = ["oauth-applications"] as const
// Unsaved redirect lines and scope ticks of the open application. Every tab is a route of its own, so the page mounts
// again on a tab change; holding them here keeps them across tabs of one application and drops them as soon as another
// application or no application is open.
const appDraftsAtom = Atom.make<AppDrafts | null>(null)
const engineUrl = (app?: string) => `/v1/engine/apps${app ? `/${encodeURIComponent(app)}` : ""}`
const detailPath = "/applications/clients/$app" as const
const generalPath = "/applications/clients/$app/general" as const
const permissionsPath = "/applications/clients/$app/permissions" as const
const agentsPath = "/applications/clients/$app/agents" as const
// No negative bottom margin inside overflow-x-auto: avoids creating a vertical scrollbar on desktop.
const appTabLink = "inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
const grid = "grid grid-cols-[minmax(0,1fr)_1.25rem] items-center gap-x-3 px-4 md:grid-cols-[minmax(0,236fr)_minmax(0,300fr)_minmax(0,232fr)_1.5rem]"

class AppRequestError extends Error {
  constructor(readonly status: number, readonly code: string, readonly permissions: string[] = []) { super(`Applications request failed (${status})`) }
}

async function request<A>(schema: Schema.Decoder<A>, app?: string, options?: RequestInit, action = ""): Promise<A> {
  const res = await fetch(engineUrl(app) + action, { ...options, cache: "no-store", redirect: "error", headers: {
    accept: "application/json", ...(options?.body === undefined ? {} : { "content-type": "application/json" }), ...options?.headers,
  } })
  if (!res.ok) {
    const problem = await res.json().catch(() => null) as { code?: string; permissions?: unknown } | null
    const permissions = Array.isArray(problem?.permissions) ? problem.permissions.filter((p): p is string => typeof p === "string") : []
    throw new AppRequestError(res.status, problem?.code ?? "", permissions)
  }
  return Schema.decodeUnknownSync(schema)(await res.json())
}

const appError = (e: unknown, fallback: string) => e instanceof AppRequestError && (e.status === 401 || e.status === 403)
  ? "You no longer have permission for this action."
  : fallback

const APP_DRAFT_REFUSALS = [
  "invalid_audience", "invalid_url", "resource_disabled", "conflict",
  "invalid_display_name", "invalid_scopes", "scope_policy_unset", "invalid_redirects",
  "unsafe_registry", "invalid_request", "not_found",
] as const
/** A create's nameable refusals, taken over by the register form when the confirmation dialog's retry hits one. */
const APP_CREATE_REFUSALS = [
  "invalid_app", "invalid_url", "invalid_audience", "invalid_redirects", "unsafe_registry", "conflict", "resource_disabled",
] as const

type PendingBaseline = { kind: "redirects" | "scopes"; values: readonly string[]; onStale: () => void }
type PendingStepUp = UserAction & { baseline?: PendingBaseline }
type PatchOptions = {
  title: string
  description: string
  onSuccess?: () => void
  onError?: (error: unknown) => void
  baseline?: PendingBaseline
}
type PatchApp = (body: Record<string, unknown>, options: PatchOptions) => Promise<boolean>
const sameSet = (a: readonly string[], b: readonly string[]) => {
  const sa = new Set(a), sb = new Set(b)
  return sa.size === sb.size && [...sa].every((x) => sb.has(x))
}
type StepMeta = { title: string; description: string; onSuccess?: (result: Record<string, unknown>) => void }
/** One engine POST that carries a step-up code: the plain call first, or the confirmation dialog when the server asks. */
type PostApp = <A>(path: string, schema: Schema.Decoder<A>, meta: StepMeta) => Promise<{ result: A } | { stepUp: true }>

function useAccessTokenTtl() {
  const meta = useAtomValue(metaAtom)
  const seconds = AsyncResult.isSuccess(meta) ? meta.value.accessTokenTtlSeconds : undefined
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}
function formatTtlShort(seconds: number) {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${Math.round(seconds)} s`
}
function formatTtlLong(seconds: number) {
  if (seconds % 60 === 0) {
    const minutes = seconds / 60
    return { within: `within ${minutes} minute${minutes === 1 ? "" : "s"}`, adj: `${minutes}-minute` }
  }
  const whole = Math.round(seconds)
  return { within: `within ${whole} second${whole === 1 ? "" : "s"}`, adj: `${whole}-second` }
}

const detailError = (e: unknown, fallback: string) => {
  if (e instanceof AppRequestError) {
    if (e.code === "invalid_audience") return "Use an API audience on a different origin from the issuer."
    if (e.code === "invalid_url") return "Enter a valid HTTPS URL without credentials or a fragment."
    if (e.code === "resource_disabled") return "This API resource is disabled."
    if (e.code === "conflict") return "Another application already uses this API audience."
    if (e.code === "invalid_display_name") return "Enter a display name of at most 100 characters."
    if (e.code === "invalid_scopes") return "Choose only the editable user scopes listed here."
    if (e.code === "scope_policy_unset") return "This client does not have an editable scope policy."
    if (e.code === "invalid_redirects") return "Use up to 32 exact HTTPS redirect URIs without credentials or fragments."
    if (e.code === "unsafe_registry") return PULL_ERRORS.unsafe_registry!
  }
  return appError(e, fallback)
}

const httpsUrl = (value: string) => {
  try { const url = new URL(value); return value.length <= 2048 && url.protocol === "https:" && !url.username && !url.password && !value.includes("#") && !/\s|\\/.test(value) }
  catch { return false }
}

function LoadFailure({ error, message, retry }: { error: unknown; message: string; retry: () => void }) {
  if (error instanceof AppRequestError) {
    if (error.status === 401 || error.status === 403) return <p role="alert" className="text-sm">You don’t have permission to view applications.</p>
    if (error.status === 404) return <p role="alert" className="text-sm">Application not found.</p>
  }
  return <div className="flex items-center gap-3 text-sm" role="alert"><span>{message}</span>
    <Button variant="outline" size="sm" onClick={retry}>Retry</Button></div>
}

async function copy(value: string, label?: string) {
  try { await navigator.clipboard.writeText(value); toast.success(label ? `Copied ${label}` : "Copied") }
  catch { toast.error("Could not copy. Select the value and copy it manually.") }
}

export function ApplicationsPage({ q }: { q: string }) {
  const { appRead, appManage } = useMe()
  const navigate = useNavigate({ from: "/applications" })
  const query = useQuery({ queryKey: registryKey, queryFn: ({ signal }) => request(Clients, undefined, { signal }), enabled: appRead === true, retry: false, staleTime: 0 })
  const needle = q.trim().toLowerCase()
  const hasAny = (query.data?.items.length ?? 0) > 0
  const trulyEmpty = query.isSuccess && !hasAny
  // ponytail: the existing API returns the whole registry; move filtering to the server if it becomes paged.
  const items = query.data?.items.filter((a) => `${a.app} ${a.display_name ?? ""} ${a.client_id}`.toLowerCase().includes(needle))
  return <>
    <PageHeader title="Applications" description="Find and manage OAuth clients."
      actions={appManage && !trulyEmpty ? <Button asChild><Link to="/applications/register" search={{ q }}><Plus /> Register application</Link></Button> : null} />
    {!appRead ? <p className="text-sm text-muted-foreground">You don’t have permission to view applications.</p> : <>
      <div className="relative w-full sm:max-w-xs">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input type="search" aria-label="Search by app ID or client ID" placeholder="Search by app ID or client ID" maxLength={100} value={q}
          className="pl-9" onChange={(event) => void navigate({ search: { q: event.target.value }, replace: true, resetScroll: false })} />
      </div>
      {query.isPending ? <Skeleton className="h-36 w-full" aria-label="Loading applications" /> : query.isError ?
        <LoadFailure error={query.error} message="Could not load applications." retry={() => void query.refetch()} /> :
        items?.length ? <div className="overflow-hidden rounded-lg border bg-card">
          <div aria-hidden="true" className={cn(columnHeadClass, grid, "hidden md:grid")}>
            <span>App ID</span><span>Client ID</span><span>API audience</span>
          </div>
          <ul aria-label="OAuth applications" className="divide-y border-t">
            {items.map((a) => <li key={a.app}>
              <Link to={detailPath} params={{ app: a.app }} search={{ q }} aria-label={a.display_name ?? a.app}
                className={`${grid} min-h-14 py-2 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-12 md:py-0`}>
                <span className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-semibold [overflow-wrap:anywhere]">{a.display_name ?? a.app}</span>
                  {a.disabled && <Badge variant="outline" className="h-5 bg-muted text-[11px]">Disabled</Badge>}
                  {a.registry_error != null && <Badge variant="destructive" className="h-5 text-[11px]">Registry error</Badge>}
                  {a.registry_stale === true && <Badge variant="outline" className="h-5 border-tone-warning/50 text-[11px] text-tone-warning">Registry stale</Badge>}
                </span>
                <code className="col-start-1 row-start-2 truncate text-xs text-muted-foreground md:col-start-2 md:row-start-1" title={a.client_id}>
                  <span className="md:hidden">{a.client_id.length > 16 ? `${a.client_id.slice(0, 8)}…${a.client_id.slice(-4)}` : a.client_id}</span>
                  <span className="hidden md:inline">{a.client_id}</span>
                </code>
                <span className="col-start-3 row-start-1 hidden truncate text-muted-foreground md:block" title={a.audience}>{a.audience}</span>
                <ChevronRight aria-hidden="true" className="col-start-2 row-span-2 row-start-1 size-4 justify-self-end text-muted-foreground md:col-start-4 md:row-span-1" />
              </Link>
            </li>)}
          </ul>
        </div> : hasAny ? (
          <EmptyState
            tone="no-results"
            icon={SearchX}
            title="No matching applications"
            description={`No registered application matches “${q.trim()}” — clear the search to see all applications.`}
            action={<Button variant="outline" onClick={() => void navigate({ search: { q: "" }, replace: true, resetScroll: false })}>Clear search</Button>}
          />
        ) : (
          <EmptyState
            icon={LayoutGrid}
            title="No applications registered yet"
            description="Register an OAuth client so an application can sign users in and receive organization permissions."
            action={appManage
              ? <Button asChild><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
              : <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
          />
        )}
    </>}
  </>
}

type Tab = "oauth" | "general" | "permissions" | "agents"
type ClientPageProps = { app: string; q: string; tab: Tab }

const isEmptyDiff = (diff: Client["registry_diff"] | undefined) =>
  !diff || (diff.current_version === diff.candidate_version && !diff.display_name_changed && !diff.added.length && !diff.changed.length && !diff.removed.length && !diff.restores.length)

const stagedBadgeCount = (diff: Client["registry_diff"] | undefined) => {
  if (!diff || isEmptyDiff(diff)) return null
  const n = diff.added.length + diff.changed.length + diff.removed.length
  return String(n > 0 ? n : 1)
}

function grantTypesSummary(grants: readonly string[] | null | undefined) {
  if (!grants?.length) return "Not set"
  const has = (g: string) => grants.includes(g)
  const parts: string[] = []
  if (has("authorization_code")) parts.push("Signs people in")
  if (has("refresh_token")) parts.push("can renew access")
  if (has("client_credentials")) parts.push("calls APIs as a service")
  if (!parts.length) return grants.join(", ")
  if (parts.length === 1) return parts[0]!
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`
  return `${parts[0]}, ${parts[1]}, and ${parts[2]}`
}

function tokenAuthSummary(method: string | null | undefined) {
  if (method === "client_secret_basic") return "Sends its client secret in the Authorization header"
  if (method === "client_secret_post") return "Sends its client secret in the request body"
  if (method === "none") return "Public client (no client secret)"
  return method ?? "Not set"
}

function userScopesSummary(scopes: readonly string[] | null | undefined) {
  if (!scopes?.length) return "Not set"
  const words: Record<string, string> = {
    openid: "sign-in identity",
    offline_access: "session renewal",
    profile: "name and picture",
    email: "email address",
  }
  const list = scopes.map((s) => words[s] ?? s)
  const joined = list.length === 1 ? list[0]! : list.length === 2 ? `${list[0]} and ${list[1]}` : `${list.slice(0, -1).join(", ")}, and ${list.at(-1)}`
  return joined[0]!.toUpperCase() + joined.slice(1)
}

function machineScopesSummary(scopes: readonly string[] | null | undefined) {
  if (!scopes?.length) return "None"
  const words: Record<string, string> = {
    "apps:register": "publish its permission list",
    decisions: "ask access decisions",
    "directory:read": "read the app directory",
  }
  const list = scopes.map((s) => words[s] ?? s)
  if (list.length === 1) return `Can ${list[0]}`
  if (list.length === 2) return `Can ${list[0]} and ${list[1]}`
  return `Can ${list.slice(0, -1).join(", ")}, and ${list.at(-1)}`
}

function AppBadgeIcon({ client, iconRevision, className = "size-10" }: { client: Client; iconRevision: number; className?: string }) {
  if (client.has_icon) {
    return <img src={`${engineUrl(client.app)}/icon${iconRevision ? `?v=${iconRevision}` : ""}`} alt="" className={cn(className, "shrink-0 rounded-lg border bg-background object-contain p-1")} />
  }
  return <span className={cn(className, "inline-flex shrink-0 items-center justify-center rounded-lg border bg-muted/50 p-1.5")} aria-hidden="true">
    <AppIcon appId={client.app} className="size-full" />
  </span>
}

function TechChip({ children }: { children: string }) {
  return <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{children}</code>
}

function ApplicationFactsCard({ client, q, className }: { client: Client; q: string; className?: string }) {
  const id = useId()
  const hasStaged = !isEmptyDiff(client.registry_diff)
  const showPermissionList = hasStaged || client.registry_error != null || client.registry_stale === true || !!client.registry_url
  return (
    <section aria-labelledby={`${id}-facts`} className={cn("overflow-hidden rounded-lg border bg-card", className)}>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h2 id={`${id}-facts`} className="text-sm font-semibold">Application facts</h2>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium">
          <span aria-hidden="true" className={cn("size-2 rounded-full", client.disabled ? "bg-destructive" : "bg-tone-success")} />
          {client.disabled ? "Disabled" : "Enabled"}
        </span>
      </div>
      <dl className="divide-y text-sm">
        <div className="space-y-1 px-4 py-2.5">
          <dt className="text-xs font-medium text-muted-foreground">App ID</dt>
          <dd className="flex min-w-0 items-center justify-between gap-2">
            <code className="min-w-0 truncate font-mono text-xs">{client.app}</code>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy app ID" onClick={() => void copy(client.app, "App ID")}><Copy className="size-3.5" aria-hidden="true" /></Button>
          </dd>
        </div>
        <div className="space-y-1 px-4 py-2.5">
          <dt className="text-xs font-medium text-muted-foreground">Client ID</dt>
          <dd className="flex min-w-0 items-center justify-between gap-2">
            <code className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{client.client_id}</code>
            <Button type="button" variant="outline" size="sm" aria-label="Copy client ID" onClick={() => void copy(client.client_id, "Client ID")}><Copy className="size-3.5" aria-hidden="true" /> Copy</Button>
          </dd>
        </div>
        <div className="space-y-1 px-4 py-2.5">
          <dt className="text-xs font-medium text-muted-foreground">Environment address</dt>
          <dd className="flex min-w-0 items-center justify-between gap-2">
            {client.launch_url ? <>
              <a href={client.launch_url} target="_blank" rel="noopener noreferrer" title={client.launch_url}
                className="inline-flex min-w-0 items-center gap-1 truncate text-xs underline decoration-border underline-offset-4 hover:decoration-foreground touch:min-h-11">
                <span className="truncate">{client.launch_url.replace(/^https:\/\//, "")}</span>
                <ExternalLink className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              </a>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy environment address" onClick={() => void copy(client.launch_url!, "environment address")}><Copy className="size-3.5" aria-hidden="true" /></Button>
            </> : <span className="text-xs text-muted-foreground">Not set</span>}
          </dd>
        </div>
        <div className="space-y-1 px-4 py-2.5">
          <dt className="text-xs font-medium text-muted-foreground">API audience</dt>
          <dd className="flex min-w-0 items-center justify-between gap-2">
            <code className="min-w-0 truncate font-mono text-xs" title={client.audience}>{client.audience}</code>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Copy API audience" onClick={() => void copy(client.audience, "API audience")}><Copy className="size-3.5" aria-hidden="true" /></Button>
          </dd>
        </div>
        {showPermissionList && (
          <div className="space-y-1 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">Permission list</dt>
            <dd className="flex min-w-0 items-center justify-between gap-2">
              {hasStaged ? <Badge tone="warning">New permissions</Badge>
                : client.registry_error != null ? <Badge variant="destructive">Registry error</Badge>
                : client.registry_stale === true ? <Badge tone="warning">Registry stale</Badge>
                : <Badge tone="neutral">Current</Badge>}
              <Link to={permissionsPath} params={{ app: client.app }} search={{ q }}
                className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline touch:inline-flex touch:min-h-11 touch:items-center">
                {hasStaged ? "Review" : "View"}
              </Link>
            </dd>
          </div>
        )}
      </dl>
    </section>
  )
}

type UsageKind = "organizations" | "roles" | "people"

function WhereUsedCard({ appName, usage, pending, error, onRetry, expectAny, className }: {
  appName: string
  usage: AppUsage | undefined
  pending: boolean
  error: boolean
  onRetry: () => void
  expectAny: boolean
  className?: string
}) {
  const id = useId()
  const { orgs, orgManage } = useMe()
  const [openKind, setOpenKind] = useState<UsageKind | null>(null)
  const hasAny = usage !== undefined && (usage.organizations !== undefined || usage.roles !== undefined || usage.people !== undefined)
  if (!hasAny) {
    if (!expectAny) return null
    if (pending) return <Skeleton className={cn("h-36 w-full", className)} aria-label="Loading application usage" />
    if (error) return (
      <section aria-labelledby={`${id}-used`} className={cn("overflow-hidden rounded-lg border bg-card", className)}>
        <div className="border-b px-4 py-3"><h2 id={`${id}-used`} className="text-sm font-semibold">Where it is used</h2></div>
        <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm" role="alert">
          <span className="text-muted-foreground">Could not load usage.</span>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry</Button>
        </div>
      </section>
    )
    return null
  }
  const rows: { kind: UsageKind; label: string; count: number; icon: typeof Building2; preview: { key: string; title: string; detail: string }[] }[] = []
  if (usage.organizations !== undefined) {
    rows.push({
      kind: "organizations",
      label: `Organizations with ${appName}`,
      count: usage.organizations.total,
      icon: Building2,
      preview: usage.organizations.items.slice(0, 5).map((o) => ({
        key: o.id,
        title: o.name,
        detail: o.total > 0 && o.allowed === o.total ? "All features" : `${o.allowed} of ${o.total} features`,
      })),
    })
  }
  if (usage.roles !== undefined) {
    rows.push({
      kind: "roles",
      label: `Roles granting ${appName}`,
      count: usage.roles.total,
      icon: KeyRound,
      preview: usage.roles.items.slice(0, 5).map((r) => ({
        key: `${r.org_id}:${r.kind}:${r.id}`,
        title: r.name,
        detail: `${r.org_name} · ${r.permissions} ${r.permissions === 1 ? "permission" : "permissions"}`,
      })),
    })
  }
  if (usage.people !== undefined) {
    rows.push({
      kind: "people",
      label: "People with access",
      count: usage.people.total,
      icon: Users,
      preview: usage.people.items.slice(0, 5).map((p) => ({
        key: p.id,
        title: p.name || p.email,
        detail: p.org_count > 1 ? `${p.org_name} +${p.org_count - 1}` : p.org_name,
      })),
    })
  }
  return (
    <section aria-labelledby={`${id}-used`} className={cn("overflow-hidden rounded-lg border bg-card", className)}>
      <div className="border-b px-4 py-3">
        <h2 id={`${id}-used`} className="text-sm font-semibold">Where it is used</h2>
      </div>
      <ul className="divide-y">
        {rows.map((row) => {
          const Icon = row.icon
          return (
            <li key={row.kind}>
              <HoverCard openDelay={200}>
                <HoverCardTrigger asChild>
                  <button
                    type="button"
                    aria-label={`${row.label} ${row.count}`}
                    onClick={() => setOpenKind(row.kind)}
                    className="flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate">{row.label}</span>
                    </span>
                    <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums">{row.count}</span>
                  </button>
                </HoverCardTrigger>
                <HoverCardContent align="end" className="w-72 space-y-2 p-3 text-xs">
                  <p className="font-semibold text-foreground">{row.label} ({row.count})</p>
                  {row.preview.length ? (
                    <ul className="space-y-1.5">
                      {row.preview.map((item) => (
                        <li key={item.key} className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate font-medium text-foreground">{item.title}</span>
                          <span className="shrink-0 text-muted-foreground">{item.detail}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted-foreground">None yet.</p>
                  )}
                  <p className="border-t pt-2 text-muted-foreground">Click to see them with links.</p>
                </HoverCardContent>
              </HoverCard>
            </li>
          )
        })}
      </ul>
      <Dialog open={openKind !== null} onOpenChange={(open) => { if (!open) setOpenKind(null) }}>
        <DialogContent>
          {openKind === "organizations" && usage.organizations && <>
            <DialogHeader>
              <DialogTitle>Organizations with {appName} ({usage.organizations.total})</DialogTitle>
              <DialogDescription>Organizations whose allowed apps and features include {appName}.</DialogDescription>
            </DialogHeader>
            {usage.organizations.items.length ? (
              <ul className="divide-y border-y text-sm">
                {usage.organizations.items.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{o.name}</div>
                      <div className="text-xs text-muted-foreground">{o.total > 0 && o.allowed === o.total ? "All features allowed" : `${o.allowed} of ${o.total} features allowed`}</div>
                    </div>
                    <Button variant="outline" size="sm" asChild>
                      <Link to="/system/organizations/$id/apps" params={{ id: o.slug }} onClick={() => setOpenKind(null)}>Open</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">No organizations have {appName} allowed yet.</p>}
            {usage.organizations.total > usage.organizations.items.length && (
              <p className="text-xs text-muted-foreground">Showing {usage.organizations.items.length} of {usage.organizations.total} organizations.</p>
            )}
          </>}
          {openKind === "roles" && usage.roles && <>
            <DialogHeader>
              <DialogTitle>Roles granting {appName} ({usage.roles.total})</DialogTitle>
              <DialogDescription>Roles that carry at least one allowed permission of {appName}.{orgManage !== true && " App roles are not listed: your access doesn’t include them."}</DialogDescription>
            </DialogHeader>
            {usage.roles.items.length ? (
              <ul className="divide-y border-y text-sm">
                {usage.roles.items.map((r) => (
                  <li key={`${r.org_id}:${r.kind}:${r.id}`} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className={cn("truncate font-medium", r.kind === "custom" && "font-mono text-xs")}>{r.name}</div>
                      <div className="text-xs text-muted-foreground">{r.org_name} · {r.permissions} {r.permissions === 1 ? "permission" : "permissions"}</div>
                    </div>
                    {/* Only the platform organization has a page for an app role. */}
                    {(r.kind === "custom" || orgs.some((o) => o.id === r.org_id && o.pinned)) && <Button variant="outline" size="sm" asChild>
                      <Link to="/orgs/$orgId/roles/$roleId" params={{ orgId: r.org_slug, roleId: r.id }} search={{ tab: "permissions" }} onClick={() => setOpenKind(null)}>Open</Link>
                    </Button>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">No custom or app roles grant {appName} yet.</p>}
            {usage.roles.total > usage.roles.items.length && (
              <p className="text-xs text-muted-foreground">Showing {usage.roles.items.length} of {usage.roles.total} roles.</p>
            )}
          </>}
          {openKind === "people" && usage.people && <>
            <DialogHeader>
              <DialogTitle>People with access ({usage.people.total})</DialogTitle>
              <DialogDescription>Active people who hold a role granting access to {appName}.</DialogDescription>
            </DialogHeader>
            {usage.people.items.length ? (
              <ul className="divide-y border-y text-sm">
                {usage.people.items.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.name || p.email}</div>
                      <div className="truncate text-xs text-muted-foreground">{p.email} · {p.org_name}{p.org_count > 1 ? ` +${p.org_count - 1}` : ""}</div>
                    </div>
                    <Button variant="outline" size="sm" asChild>
                      <Link to="/system/users/$id" params={{ id: p.id }} onClick={() => setOpenKind(null)}>Open</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">No people currently have access to {appName}.</p>}
            {usage.people.total > usage.people.items.length && (
              <p className="text-xs text-muted-foreground">Showing {usage.people.items.length} of {usage.people.total} people with access.</p>
            )}
          </>}
        </DialogContent>
      </Dialog>
    </section>
  )
}

export function ClientPage(props: ClientPageProps) {
  const { user, appRead, appManage } = useMe()
  return <ClientDetail key={`${user.id}:${props.app}:${appRead === true}:${appManage === true}`} {...props} />
}

function ClientDetail({ app, q, tab: current }: ClientPageProps) {
  const { user, appRead, appManage, orgRead, orgManage, userRead } = useMe()
  const cache = useQueryClient()
  const router = useRouter()
  const rotation = useRef(false)
  const sections = useRef<HTMLElement>(null)
  const [stepUp, setStepUp] = useState<PendingStepUp>()
  const [confirmBusy, setConfirmBusy] = useState(false)
  const confirmSent = useRef(false)
  const [iconRevision, setIconRevision] = useState(0)
  const draftKey = `${user.id}:${app}`
  const [allDrafts, setAllDrafts] = useAtom(appDraftsAtom)
  const redirectDraft = allDrafts?.key === draftKey ? allDrafts.redirect : null
  const scopePicks = allDrafts?.key === draftKey ? allDrafts.scopes : null
  const setRedirectDraft = useCallback(
    (next: RedirectDraft | null | ((prev: RedirectDraft | null) => RedirectDraft | null)) => {
      setAllDrafts((cur) => {
        if (cur && cur.key !== draftKey) return typeof next === "function" || next === null ? cur : { key: draftKey, redirect: next, scopes: null }
        const base = cur ?? { key: draftKey, redirect: null, scopes: null }
        const redirect = typeof next === "function" ? next(base.redirect) : next
        return redirect === null && base.scopes === null ? null : { ...base, redirect }
      })
    },
    [draftKey, setAllDrafts],
  )
  const setScopePicks = useCallback(
    (next: ScopePicks | null | ((prev: ScopePicks | null) => ScopePicks | null)) => {
      setAllDrafts((cur) => {
        if (cur && cur.key !== draftKey) return typeof next === "function" || next === null ? cur : { key: draftKey, redirect: null, scopes: next }
        const base = cur ?? { key: draftKey, redirect: null, scopes: null }
        const scopes = typeof next === "function" ? next(base.scopes) : next
        return base.redirect === null && scopes === null ? null : { ...base, scopes }
      })
    },
    [draftKey, setAllDrafts],
  )
  useEffect(() => {
    setAllDrafts((cur) => cur && cur.key !== draftKey ? null : cur)
    return () => {
      const path = router.state.location.pathname
      const prefix = `/applications/clients/${encodeURIComponent(app)}`
      const sameApp = path === prefix || path.startsWith(`${prefix}/`)
      if (!sameApp) setAllDrafts((cur) => cur?.key === draftKey ? null : cur)
    }
  }, [draftKey, app, router, setAllDrafts])
  const query = useQuery({ queryKey: [...registryKey, app], queryFn: ({ signal }) => request(Client, app, { signal }), enabled: () => appRead === true && !rotation.current, retry: false, staleTime: 0 })
  const usageQuery = useQuery({
    queryKey: [...registryKey, app, "usage", orgRead === true, orgManage === true, userRead === true],
    queryFn: ({ signal }) => request(AppUsage, app, { signal }, "/usage"),
    enabled: () => appRead === true && !rotation.current && (orgRead === true || userRead === true),
    retry: false,
    staleTime: 0,
  })
  const client = query.data
  const savedProfile = (client?.scopes ?? []).includes("profile")
  const savedEmail = (client?.scopes ?? []).includes("email")
  // Reconcile scope ticks against settled reads across every tab so an external match then revert never resurrects a tick.
  // Not while a confirmed save runs: it clears the very ticks it sent, and only knows them unchanged.
  useEffect(() => {
    if (!client || confirmBusy || query.isFetching || !query.isSuccess || !scopePicks) return
    const next: ScopePicks = { ...scopePicks }
    if (next.profile === savedProfile) delete next.profile
    if (next.email === savedEmail) delete next.email
    if (next.profile !== scopePicks.profile || next.email !== scopePicks.email) {
      setScopePicks(Object.keys(next).length ? next : null)
    }
  }, [client, confirmBusy, query.isFetching, query.isSuccess, scopePicks, savedProfile, savedEmail, setScopePicks])
  // A settled read shows that another editor changed the saved values before anything was sent. Known in the same render
  // that shows them, so the waiting confirmation is blocked at once; the effect then retires it.
  const baseline = stepUp?.baseline
  const confirmStale = !!baseline && !!client && !confirmBusy && !confirmSent.current && !query.isFetching && query.isSuccess
    && !sameSet(baseline.kind === "redirects" ? client.redirects ?? [] : (client.scopes ?? []).filter((s) => s === "profile" || s === "email"), baseline.values)
  useEffect(() => {
    if (!confirmStale) return
    setStepUp(undefined)
    baseline?.onStale()
  }, [confirmStale, baseline])
  const refreshDetail = useCallback(
    () => Promise.all([cache.invalidateQueries({ queryKey: registryKey }), cache.invalidateQueries({ queryKey: ["app-overview"] })]),
    [cache],
  )
  const refreshAfterConfirm = useCallback(async () => {
    confirmSent.current = true
    await refreshDetail()
  }, [refreshDetail])
  const patchApp: PatchApp = useCallback(async (body, options) => {
    try {
      await request(Saved, app, { method: "PATCH", body: JSON.stringify(body) })
      return true
    } catch (e) {
      if (e instanceof AppRequestError && e.status === 403 && e.code === "step_up_required") {
        confirmSent.current = false
        setConfirmBusy(false)
        setStepUp({
          title: options.title,
          description: options.description,
          url: engineUrl(app),
          method: "PATCH",
          fields: body,
          onSuccess: options.onSuccess,
          baseline: options.baseline,
          back: options.onError ? (err) => {
            const code = err.code ?? ""
            if (!code || !(APP_DRAFT_REFUSALS as readonly string[]).includes(code)) return false
            options.onError!(new AppRequestError(err instanceof ApiError ? err.status : 400, code))
            void cache.invalidateQueries({ queryKey: registryKey })
            return true
          } : undefined,
        })
        return false
      }
      throw e
    }
  }, [app, cache])
  const postApp: PostApp = useCallback(async (path, schema, meta) => {
    try {
      return { result: await request(schema, app, { method: "POST", body: "{}" }, path) }
    } catch (e) {
      if (e instanceof AppRequestError && e.status === 403 && e.code === "step_up_required") {
        confirmSent.current = false
        setConfirmBusy(false)
        setStepUp({ title: meta.title, description: meta.description, url: engineUrl(app) + path, method: "POST", fields: {},
          onSuccess: (result) => meta.onSuccess?.(result) })
        return { stepUp: true }
      }
      throw e
    }
  }, [app])
  useEffect(() => {
    sections.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" })
  }, [current, client?.app])
  if (!appRead) return <p role="alert" className="text-sm">You don’t have permission to view applications.</p>
  if (query.isPending) return <Skeleton className="h-40 w-full" aria-label="Loading application" />
  const unavailable = query.error instanceof AppRequestError && [401, 403, 404].includes(query.error.status)
  if (!client || unavailable) return <LoadFailure error={query.error} message="Could not load this application." retry={() => void query.refetch()} />
  const canEdit = appManage === true && !query.isRefetchError
  const appName = client.display_name ?? client.app
  const permBadge = stagedBadgeCount(client.registry_diff)
  const agentCount = client.agent_clients?.length ? String(client.agent_clients.length) : null
  const orgTotal = usageQuery.data?.organizations?.total
  const tabs = [
    { to: detailPath, label: "OAuth", badge: null, warn: false },
    { to: generalPath, label: "General", badge: null, warn: false },
    { to: permissionsPath, label: "Permissions", badge: permBadge, warn: true },
    { to: agentsPath, label: "Agents", badge: agentCount, warn: false },
  ] as const
  return <div className="space-y-5">
    {stepUp && <ConfirmUserAction action={{ ...stepUp, strong: true }} asked blocked={query.isRefetchError || query.isFetching || confirmStale} onBusyChange={setConfirmBusy} close={() => setStepUp(undefined)} refresh={refreshAfterConfirm} />}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <AppBadgeIcon client={client} iconRevision={iconRevision} className="size-11" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[24px] leading-tight font-semibold tracking-tight [overflow-wrap:anywhere]">{appName}</h1>
            {permBadge && <Badge tone="warning">New permissions to review</Badge>}
            {client.disabled && <Badge variant="destructive">Disabled</Badge>}
            {client.registry_error != null && <Badge variant="destructive">Registry error</Badge>}
            {client.registry_stale === true && client.registry_error == null && <Badge tone="warning">Registry stale</Badge>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
            <code className="font-mono text-xs">{client.app}</code>
            <span aria-hidden="true">·</span>
            <span>OAuth client</span>
            {orgTotal !== undefined && <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{orgTotal} {orgTotal === 1 ? "organization" : "organizations"}</span>
            </>}
          </div>
        </div>
      </div>
      {client.launch_url && (
        <Button variant="outline" size="sm" asChild>
          <a href={client.launch_url} target="_blank" rel="noopener noreferrer">Open app <ExternalLink className="size-3.5" aria-hidden="true" /></a>
        </Button>
      )}
    </div>
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_21.5rem] lg:grid-rows-[auto_auto_1fr] lg:items-start lg:gap-x-6 lg:gap-y-4">
      <ApplicationFactsCard client={client} q={q} className="lg:col-start-2 lg:row-start-1" />
      <div className="min-w-0 space-y-5 lg:col-start-1 lg:row-start-1 lg:row-span-3">
        <nav
          ref={sections}
          aria-label="Application sections"
          className="flex items-center gap-6 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((t) => (
            <Link key={t.to} to={t.to} params={{ app }} search={{ q }} activeOptions={{ exact: true }} className={appTabLink}>
              <span>{t.label}</span>
              {t.badge && (
                <span aria-hidden="true" className={cn("rounded px-1.5 py-0.5 text-[11px] leading-none font-semibold tabular-nums", t.warn ? "bg-tone-warning/15 text-tone-warning" : "bg-muted text-muted-foreground")}>
                  {t.badge}
                </span>
              )}
            </Link>
          ))}
        </nav>
        {query.isRefetchError && <LoadFailure error={query.error} message="Could not refresh this application. Retry before making more changes." retry={() => void query.refetch()} />}
        {current === "permissions" ? <Permissions key={app} client={client} canEdit={canEdit} patchApp={patchApp} />
          : current === "agents" ? <Agents key={app} client={client} canEdit={canEdit} confirm={setStepUp} />
          : <ClientManagement section={current} client={client} canEdit={appManage === true} stale={query.isRefetchError} fetching={query.isFetching} pauseDetail={(paused) => { rotation.current = paused }} patchApp={patchApp} postApp={postApp} steppingUp={stepUp !== undefined} iconRevision={iconRevision} setIconRevision={setIconRevision} redirectDraft={redirectDraft} setRedirectDraft={setRedirectDraft} scopePicks={scopePicks} setScopePicks={setScopePicks} />}
      </div>
      <WhereUsedCard
        appName={appName}
        usage={usageQuery.data}
        pending={usageQuery.isPending}
        error={usageQuery.isError}
        onRetry={() => void usageQuery.refetch()}
        expectAny={orgRead === true || userRead === true}
        className="lg:col-start-2 lg:row-start-2"
      />
    </div>
  </div>
}

const Rotation = Schema.Struct({ client_secret: Schema.String })

function ConnectionDetailsCard({ client }: { client: Client }) {
  const id = useId()
  const meta = useAtomValue(metaAtom)
  const issuer = AsyncResult.isSuccess(meta) ? meta.value.issuer : null
  const discovery = issuer ? `${issuer}/.well-known/openid-configuration` : null
  const envSnippet = [
    `AUTH_CLIENT_ID=${client.client_id}`,
    ...(issuer ? [`AUTH_ISSUER=${issuer}`] : []),
    ...(discovery ? [`AUTH_DISCOVERY_URL=${discovery}`] : []),
  ].join("\n")
  const rows = [
    { label: "Client ID", value: client.client_id, copyLabel: "client ID" },
    ...(issuer ? [{ label: "Issuer", value: issuer, copyLabel: "issuer" }] : []),
    ...(discovery ? [{ label: "Discovery URL", value: discovery, copyLabel: "discovery URL" }] : []),
  ]
  return (
    <section className="overflow-hidden rounded-lg border bg-card" aria-labelledby={`${id}-conn`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 id={`${id}-conn`} className="text-sm font-semibold">Connection details</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Copy these values together into this application’s OAuth / OIDC configuration.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy(envSnippet, "OAuth env values")}>
          <Copy className="size-3.5" aria-hidden="true" /> Copy all (.env)
        </Button>
      </div>
      <div className="space-y-2.5 p-4">
        {rows.map((row) => (
          <div key={row.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md border bg-muted/40 px-3 py-2 sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
            <span className="col-span-2 text-xs font-medium text-muted-foreground sm:col-span-1">{row.label}</span>
            <code className="min-w-0 truncate font-mono text-xs" title={row.value}>{row.value}</code>
            <Button type="button" variant="outline" size="sm" aria-label={`Copy ${row.copyLabel}`} onClick={() => void copy(row.value, row.copyLabel)}>
              <Copy className="size-3.5" aria-hidden="true" /> Copy
            </Button>
          </div>
        ))}
      </div>
    </section>
  )
}

function OverviewEditForm({ client, locked, save, setError }: {
  client: Client; locked: boolean; save: (body: Record<string, unknown>, meta: { title: string; description: string }) => Promise<void>; setError: (message: string) => void
}) {
  const id = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const ttl = useAccessTokenTtl()
  const expiryCopy = ttl ? `until they expire (${formatTtlShort(ttl)})` : "until they expire"
  const [audience, setAudience] = useState(client.audience)
  const trimmedAudience = audience.trim()
  const audienceChanged = trimmedAudience !== client.audience
  function submit() {
    const form = formRef.current
    if (!form) return
    const data = new FormData(form)
    const nextDisplayName = String(data.get("display_name") ?? "").trim() || null
    const nextLaunchUrl = String(data.get("launch_url") ?? "").trim() || null
    const nextAudience = String(data.get("audience") ?? "").trim()
    const currentLaunchUrl = client.launch_url ?? null
    const audienceEdited = nextAudience !== client.audience
    if (audienceEdited && !httpsUrl(nextAudience)) {
      setError("Enter a valid HTTPS API audience without credentials or a fragment.")
      return
    }
    const body: Record<string, unknown> = nextDisplayName !== (client.display_name_override ?? null) ? { display_name: nextDisplayName } : {} // the field edits the override
    if (nextLaunchUrl !== currentLaunchUrl) body.launch_url = nextLaunchUrl
    if (audienceEdited) body.audience = nextAudience
    const name = client.display_name ?? client.app
    return save(body, audienceEdited
      ? { title: `Change API audience for ${name}`, description: `Changes the API audience to ${nextAudience}. Old-audience bindings and agent clients stop working; access tokens already minted stay valid ${expiryCopy}. Re-provision agent clients after.` }
      : { title: `Update ${name}`, description: "Saves the updated application settings." })
  }
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (audienceChanged) return // changing API audience goes through the hold button only
    void submit()
  }
  return <form ref={formRef} className="space-y-3" onSubmit={onSubmit} onChange={() => setError("")}>
    <fieldset disabled={locked} className="space-y-3">
      <Field>
        <FieldLabel htmlFor={`${id}-display-name`}>Display name</FieldLabel>
        <Input id={`${id}-display-name`} name="display_name" maxLength={100} defaultValue={client.display_name_override ?? ""} placeholder={client.display_name ?? client.app} />
        <p className="text-xs text-muted-foreground">Leave blank to use the name the application gives itself.</p>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-launch-url`}>Environment address (Launch URL)</FieldLabel>
        <Input id={`${id}-launch-url`} name="launch_url" type="url" maxLength={2048} defaultValue={client.launch_url ?? ""} placeholder="https://app.example" />
        <p className="text-xs text-muted-foreground">Opened from Home and the app switcher. A launch link does not grant access.</p>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-audience`}>API audience</FieldLabel>
        <Input id={`${id}-audience`} name="audience" type="url" required maxLength={2048} value={audience} onChange={(e) => { setAudience(e.target.value); setError("") }} aria-describedby={`${id}-audience-help`} className="font-mono" />
        <p id={`${id}-audience-help`} className="text-xs text-muted-foreground">Changing it breaks tokens and agent clients issued for the old audience; re-provision agent clients after. Access tokens already minted for the old audience stay valid {expiryCopy}.</p>
      </Field>
      <div className={cn("flex justify-end", audienceChanged && "pb-5")}>
        {audienceChanged
          ? <ConfirmButton key={JSON.stringify([client.audience, trimmedAudience])} mode="hold" destructive size="sm" disabled={locked} label="Save changes"
              description="Changing the API audience breaks tokens and agent clients issued for the old audience; re-provision agent clients after."
              onConfirm={submit} />
          : <Button size="sm">Save changes</Button>}
      </div>
    </fieldset>
  </form>
}

function EditableScopesCard({ client, locked, fetching, save, picks, onPicks }: {
  client: Client
  locked: boolean
  fetching: boolean
  save: (body: Record<string, unknown>, meta: { title: string; description: string; onSuccess?: () => void; baseline?: PendingBaseline }) => Promise<void>
  /** Only the ticks changed from what is saved; null while clean. Untouched ticks follow the saved value. */
  picks: ScopePicks | null
  onPicks: (picks: ScopePicks | null | ((prev: ScopePicks | null) => ScopePicks | null)) => void
}) {
  const id = useId()
  const [staleNote, setStaleNote] = useState("")
  const savedProfile = (client.scopes ?? []).includes("profile")
  const savedEmail = (client.scopes ?? []).includes("email")
  const profile = picks?.profile ?? savedProfile
  const email = picks?.email ?? savedEmail
  const pick = (key: "profile" | "email", on: boolean) => {
    setStaleNote("")
    const next: ScopePicks = { ...picks }
    if (on === (key === "profile" ? savedProfile : savedEmail)) delete next[key]
    else next[key] = on
    onPicks(Object.keys(next).length ? next : null)
  }
  const dirty = profile !== savedProfile || email !== savedEmail
  const saveDisabled = locked || fetching || !dirty
  const nextScopes = [...(profile ? ["profile"] : []), ...(email ? ["email"] : [])]
  const savedOptional = [...(savedProfile ? ["profile"] : []), ...(savedEmail ? ["email"] : [])]
  return (
    <section className="overflow-hidden rounded-lg border bg-card" aria-labelledby={`${id}-scopes`}>
      <div className="border-b px-4 py-3">
        <h2 id={`${id}-scopes`} className="text-sm font-semibold">Editable user scopes</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">Choose which optional account details this application receives when people sign in.</p>
      </div>
      <form className="space-y-3 p-4" onSubmit={(e) => {
        e.preventDefault()
        if (saveDisabled) return
        const submitted = picks
        setStaleNote("")
        void save(
          { scopes: nextScopes },
          {
            title: `Update user scopes for ${client.display_name ?? client.app}`,
            description: "Changes which user scopes this client can request.",
            onSuccess: () => onPicks((cur) => cur === submitted ? null : cur),
            baseline: {
              kind: "scopes",
              values: savedOptional,
              onStale: () => setStaleNote("The saved user scopes changed while you were confirming. Check them and save again."),
            },
          },
        )
      }}>
        <fieldset disabled={locked} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label htmlFor={`${id}-profile`} className="flex cursor-pointer items-start gap-2.5 rounded-lg border bg-background p-3 transition-colors hover:bg-accent">
              <Checkbox id={`${id}-profile`} checked={profile} onCheckedChange={(v) => pick("profile", v === true)} disabled={locked} aria-label="Name and picture (profile)" className="mt-0.5" />
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">Name and picture <TechChip>profile</TechChip></span>
                <span className="mt-0.5 block text-xs text-muted-foreground">Shares the person’s display name and avatar.</span>
              </span>
            </label>
            <label htmlFor={`${id}-email`} className="flex cursor-pointer items-start gap-2.5 rounded-lg border bg-background p-3 transition-colors hover:bg-accent">
              <Checkbox id={`${id}-email`} checked={email} onCheckedChange={(v) => pick("email", v === true)} disabled={locked} aria-label="Email address (email)" className="mt-0.5" />
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">Email address <TechChip>email</TechChip></span>
                <span className="mt-0.5 block text-xs text-muted-foreground">Shares the verified email address on the account.</span>
              </span>
            </label>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            Sign-in identity (<code className="font-mono">openid</code>) and session renewal (<code className="font-mono">offline_access</code>) are always included and cannot be turned off here. Removing a scope can cause existing refresh requests to fail; issued tokens stay unchanged. New sign-ins may receive an added scope without a consent prompt.
          </p>
          {staleNote && <p role="alert" className="text-sm text-destructive">{staleNote}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {dirty && <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => { setStaleNote(""); onPicks(null) }}>Discard</Button>}
            <Button size="sm" disabled={saveDisabled}>Save scopes</Button>
          </div>
        </fieldset>
      </form>
    </section>
  )
}

type RunOutcome = void | typeof Rotation.Type | "step_up"

function ClientManagement({ section, client, canEdit, stale, fetching, pauseDetail, patchApp, postApp, steppingUp, iconRevision, setIconRevision, redirectDraft, setRedirectDraft, scopePicks, setScopePicks }: {
  section: "oauth" | "general"
  client: Client
  canEdit: boolean
  stale: boolean
  fetching: boolean
  pauseDetail: (paused: boolean) => void
  patchApp: PatchApp
  postApp: PostApp
  steppingUp: boolean
  iconRevision: number
  setIconRevision: (n: number) => void
  redirectDraft: RedirectDraft | null
  setRedirectDraft: (draft: RedirectDraft | null | ((prev: RedirectDraft | null) => RedirectDraft | null)) => void
  scopePicks: ScopePicks | null
  setScopePicks: (picks: ScopePicks | null | ((prev: ScopePicks | null) => ScopePicks | null)) => void
}) {
  const cache = useQueryClient()
  const id = useId()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState<string | null>(null)
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState<"disable" | "rotate" | "revoke" | null>(null)
  // The navigation guard also covers a live step-up dialog: from its open through the confirmed POST until the issued
  // secret is stored (cancel releases it), so navigation can never unmount the one-time handoff target.
  const block = useCallback(() => pending.current || steppingUp || secret !== null, [steppingUp, secret])
  useBlocker({ shouldBlockFn: block, enableBeforeUnload: block })
  const locked = busy || stale || secret !== null
  async function run(work?: () => Promise<RunOutcome>) {
    if (!canEdit || pending.current || (work ? locked : secret === null)) return
    pending.current = true; setBusy(true); setError(""); setConfirm(null)
    try {
      if (work) {
        const outcome = await work()
        if (outcome === "step_up") return
        // Finish the one-time handoff before a refetch can replace this page.
        if (outcome) { setSecret(outcome.client_secret); return }
      } else { setSecret(null); pauseDetail(false) }
      await Promise.all([cache.invalidateQueries({ queryKey: registryKey }), cache.invalidateQueries({ queryKey: ["app-overview"] })])
    } catch (e) {
      pauseDetail(false)
      setError(detailError(e, "Could not confirm the change. Check the current client details before trying again."))
      void cache.invalidateQueries({ queryKey: registryKey })
    } finally { pending.current = false; setBusy(false) }
  }
  const save = (body: Record<string, unknown>, meta: { title: string; description: string; onSuccess?: () => void; baseline?: PendingBaseline }) => run(async (): Promise<RunOutcome> => {
    const applied = await patchApp(body, {
      ...meta,
      onSuccess: () => { meta.onSuccess?.(); toast.success("Application updated") },
      onError: (e) => setError(detailError(e, "Could not confirm the change. Check the current client details before trying again.")),
    })
    if (!applied) return "step_up"
    meta.onSuccess?.()
    toast.success("Application updated")
  })
  const rotate = () => run(async () => {
    // Pause synchronously before cancelling so an online event cannot start another read.
    pauseDetail(true)
    await cache.cancelQueries({ queryKey: [...registryKey, client.app], exact: true })
    const out = await postApp("/rotate-secret", Rotation, {
      title: `Rotate the secret for ${client.display_name ?? client.app}`,
      description: "Issues a new client secret. The previous secret stays valid until you revoke it.",
      onSuccess: (result) => { if (typeof result.client_secret === "string") setSecret(result.client_secret) },
    })
    return "stepUp" in out ? "step_up" : out.result
  })
  const rotationPending = secret !== null || client.rotation_pending
  const revoke = () => run(async () => {
    const out = await postApp("/revoke-old", Saved, {
      title: `Revoke the previous secret for ${client.display_name ?? client.app}`,
      description: "Revokes the previous client secret. Integrations still using it will stop authenticating.",
      onSuccess: () => toast.success("Previous secret revoked"),
    })
    if ("stepUp" in out) return "step_up"
    toast.success("Previous secret revoked")
  })
  const scopes = client.scopes ?? []
  const appName = client.display_name ?? client.app
  return <div className="space-y-5">
    {section === "oauth" && <>
      <ConnectionDetailsCard client={client} />
      <Redirects key={client.app} client={client} canEdit={canEdit && !locked} fetching={fetching} patchApp={patchApp} draft={redirectDraft} onDraft={setRedirectDraft} />
      {canEdit && Array.isArray(client.scopes) && (
        <EditableScopesCard client={client} locked={locked} fetching={fetching} save={save} picks={scopePicks} onPicks={setScopePicks} />
      )}
      <section className="overflow-hidden rounded-lg border bg-card" aria-labelledby={`${id}-behavior`}>
        <div className="border-b px-4 py-3">
          <h2 id={`${id}-behavior`} className="text-sm font-semibold">Client behavior (read-only)</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Fixed OAuth rules enforced by Auth for this client.</p>
        </div>
        <dl className="grid gap-x-6 gap-y-4 p-4 text-sm sm:grid-cols-2">
          <div className="space-y-1">
            <dt className="text-xs font-semibold">How it signs in and renews (Grant types)</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{grantTypesSummary(client.grant_types)}</p>
              {!!client.grant_types?.length && <div className="flex flex-wrap gap-1">{client.grant_types.map((g) => <TechChip key={g}>{g}</TechChip>)}</div>}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs font-semibold">How the server proves its identity (Token authentication)</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{tokenAuthSummary(client.token_auth_method)}</p>
              {client.token_auth_method && <div className="flex flex-wrap gap-1"><TechChip>{client.token_auth_method}</TechChip></div>}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs font-semibold">Browser sign-in proof (PKCE)</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{client.require_pkce ? "Required on every browser sign-in" : "Not required"}</p>
              {client.require_pkce && <div className="flex flex-wrap gap-1"><TechChip>PKCE S256</TechChip></div>}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs font-semibold">Consent prompt</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{client.skip_consent ? "Skipped for this application" : "Asked on first sign-in (provider policy)"}</p>
              <div className="flex flex-wrap gap-1"><TechChip>{client.skip_consent ? "skip_consent: true" : "skip_consent: false"}</TechChip></div>
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs font-semibold">User scopes</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{userScopesSummary(scopes)}</p>
              {scopes.length > 0 && <div className="flex flex-wrap gap-1">{scopes.map((s) => <TechChip key={s}>{s}</TechChip>)}</div>}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-xs font-semibold">Machine scopes</dt>
            <dd className="space-y-1.5 text-xs text-muted-foreground">
              <p className="text-foreground">{machineScopesSummary(client.machine_scopes)}</p>
              {!!client.machine_scopes?.length && <div className="flex flex-wrap gap-1">{client.machine_scopes.map((s) => <TechChip key={s}>{s}</TechChip>)}</div>}
            </dd>
          </div>
        </dl>
      </section>
      <section className="overflow-hidden rounded-lg border border-destructive/30 bg-card" aria-labelledby={`${id}-danger`}>
        <div className="border-b px-4 py-3">
          <h2 id={`${id}-danger`} className="text-sm font-semibold">Secret and access</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">These ask you to confirm it’s you and can stop {appName} from working.</p>
        </div>
        <div className="divide-y">
          {canEdit && secret && (
            <div className="p-4">
              <div role="status" className="space-y-2 rounded-md border border-tone-warning/40 bg-tone-warning/10 p-3">
                <p className="text-sm font-semibold">Copy the new secret now. It won’t be shown again.</p>
                <code className="block select-all rounded border bg-background px-2.5 py-2 font-mono text-xs [overflow-wrap:anywhere]">{secret}</code>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={() => void copy(secret, "new client secret")}><Copy className="size-3.5" aria-hidden="true" /> Copy secret</Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void run()}>Done</Button>
                </div>
              </div>
            </div>
          )}
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-semibold">Client secret</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {stale ? "Rotation status could not be refreshed."
                    : busy && !secret ? "Checking rotation status…"
                    : rotationPending ? "Two secrets are currently valid. Update the integration before revoking the previous secret."
                    : "No rotation in progress. Rotating issues a new secret while keeping the current one valid until revoked."}
                </p>
              </div>
              {canEdit && !secret && (
                <Button type="button" size="sm" variant="outline" className={client.rotation_pending ? "text-destructive hover:text-destructive" : undefined} disabled={locked} onClick={() => setConfirm(client.rotation_pending ? "revoke" : "rotate")}>
                  {client.rotation_pending ? "Revoke previous secret" : "Rotate secret"}
                </Button>
              )}
            </div>
            {canEdit && !stale && (confirm === "rotate" || confirm === "revoke") && (
              <div role="group" aria-label="Confirm credential change" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p>{confirm === "revoke" ? "Revoke the previous secret? Integrations still using it will stop authenticating." : "Issue a new secret? The previous secret stays active until you revoke it."}</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(null)}>Cancel</Button>
                  <ConfirmButton key={confirm} mode="hold" destructive={confirm === "revoke"} size="sm" label="Confirm" disabled={busy} onConfirm={() => confirm === "rotate" ? rotate() : revoke()} />
                </div>
              </div>
            )}
          </div>
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-semibold">{client.disabled ? "Enable client" : "Disable client"}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {client.disabled
                    ? `${appName} is currently disabled. People and agents cannot sign in or refresh tokens.`
                    : `Stops new sign-ins, token refreshes, and agent calls through Auth to ${appName}. Tokens already issued can last until they expire.`}
                </p>
              </div>
              {canEdit && !secret && (
                <Button type="button" size="sm" variant="outline" className={!client.disabled ? "text-destructive hover:text-destructive" : undefined} disabled={locked}
                  onClick={() => client.disabled ? void save({ disabled: false }, { title: `Enable ${appName}`, description: "Re-enables sign-ins and token requests for this client." }) : setConfirm("disable")}>
                  {client.disabled ? "Enable client" : "Disable client"}
                </Button>
              )}
            </div>
            {canEdit && !stale && confirm === "disable" && (
              <div role="group" aria-label="Confirm credential change" className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
                <p>Disable new sign-ins and token requests for this client? Already-issued offline-verified tokens may remain valid until expiry.</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(null)}>Cancel</Button>
                  <ConfirmButton key="disable" mode="hold" destructive size="sm" label="Confirm" disabled={busy} onConfirm={() => save({ disabled: true }, { title: `Disable ${appName}`, description: "Disables new sign-ins and token requests for this client." })} />
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </>}
    {section === "general" && (
      <section className="overflow-hidden rounded-lg border bg-card" aria-labelledby={`${id}-branding`}>
        <div className="border-b px-4 py-3">
          <h2 id={`${id}-branding`} className="text-sm font-semibold">Branding and addresses</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">How {appName} appears on Home, in consent screens, and in token audiences.</p>
        </div>
        <div className="space-y-4 p-4">
          <div className="flex min-w-0 items-center gap-3">
            <AppBadgeIcon client={client} iconRevision={iconRevision} className="size-10" />
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{appName}</span>
          </div>
          {canEdit ? <>
            <OverviewEditForm key={`${client.display_name_override}:${client.launch_url}:${client.audience}`} client={client} locked={locked} save={save} setError={setError} />
            <form className="space-y-2 border-t pt-4" onSubmit={(e) => {
              e.preventDefault(); const file = new FormData(e.currentTarget).get("icon")
              if (!(file instanceof File) || !file.size || file.size > 256*1024) { setError("Choose a PNG of at most 256 KiB."); return }
              void run(async () => { await request(Saved, client.app, {method:"PUT",body:file,headers:{"content-type":"image/png"}}, "/icon"); setIconRevision(Date.now()); toast.success("Icon updated") })
            }}>
              <fieldset disabled={locked} className="space-y-2">
                <Field>
                  <FieldLabel htmlFor={`${id}-icon`}>App icon</FieldLabel>
                  <Input id={`${id}-icon`} type="file" name="icon" accept="image/png" required />
                  <p className="text-xs text-muted-foreground">PNG only, up to 256 × 256 pixels and 256 KiB.</p>
                </Field>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm">Upload icon</Button>
                  {client.has_icon && <ConfirmButton mode="hold" variant="outline" size="sm" label="Remove icon" description="You can upload a new icon afterwards." disabled={locked} onConfirm={() => run(async () => { await request(Saved,client.app,{method:"DELETE"},"/icon"); setIconRevision(Date.now()); toast.success("Icon removed") })} />}
                </div>
              </fieldset>
            </form>
          </> : (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs font-medium text-muted-foreground">Display name</dt><dd className="mt-0.5 [overflow-wrap:anywhere]">{appName}</dd></div>
              <div><dt className="text-xs font-medium text-muted-foreground">Environment address (Launch URL)</dt><dd className="mt-0.5 text-muted-foreground [overflow-wrap:anywhere]">{client.launch_url ?? "No launch link"}</dd></div>
            </dl>
          )}
        </div>
      </section>
    )}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

const redirectLines = (field: FormDataEntryValue | null) => String(field ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
const checkRedirects = (uris: string[]) => uris.length > 32 ? "Enter at most 32 redirect URIs." : uris.some((uri) => !httpsUrl(uri))
  ? "Use exact HTTPS URLs without credentials or fragments, one per line." : undefined

// Mirrors server/registry.ts; the server still enforces it and also requires an operator egress pin for the host.
const registryUrl = (value: string) => {
  try {
    const u = new URL(value)
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && !value.includes("#") && !value.includes("?")
      && u.pathname === "/.well-known/permissions.json" && !/^[\d.]+$|^\[/.test(u.hostname)
  } catch { return false }
}
const PULL_ERRORS: Record<string, string> = {
  unsafe_registry: "This registry URL is not allowed. It must be exactly https://<host>/.well-known/permissions.json, and an operator must add the host’s egress pin (REGISTRY_EGRESS_PINS) before Auth can fetch it.",
  registry_response: "The app did not return its permissions as uncompressed JSON with status 200. Redirects are not followed.",
  registry_too_large: "The app’s permissions file is larger than 256 KiB.",
  registry_json: "The app’s permissions file is not a valid permissions manifest.",
  registry_timeout: "The app did not answer within 5 seconds. Try again later.",
  registry_changed: "The registry URL changed while fetching. Reload and try again.",
  registry_unconfigured: "Set a registry URL first.",
  registry_unavailable: "The registry could not be reached. Try again later.",
  unavailable: "The registry could not be reached. Try again later.",
  registry_pull_in_progress: "Another registry fetch is already running. Wait for it to finish.",
  staged_candidate_stale: "The staged permissions changed since this page loaded. Fetch again and review the new diff.",
  removal_unconfirmed: "The removal was not confirmed. Review the staged diff and confirm it deliberately.",
  restore_unconfirmed: "The restore was not confirmed. Review the staged diff and confirm it deliberately.",
  precondition_failed: "This app’s permissions changed since the page loaded. Reload and try again.",
  stale_manifest: "The app serves an older manifest version than the one registered. Bump manifest_version in the app.",
  manifest_conflict: "The app serves different permissions under the same manifest_version. Bump manifest_version in the app.",
  invalid_request: "The app’s permissions file is not a valid permissions manifest.",
  not_found: "Set a registry URL first.",
}
const RESOURCE = /^[a-z][a-z0-9_-]{0,31}(\.[a-z][a-z0-9_-]{0,31})*$/, ACTION = /^[a-z][a-z0-9_-]{0,31}$/
const flatPerms = (m: PermissionMap | undefined) => Object.entries(m ?? {}).flatMap(([r, p]) => p.actions.map((a) => `${r}:${a}`))
type Pending = { kind: "removals" | "restores"; permissions: string[] }

function Permissions({ client, canEdit, patchApp }: { client: Client; canEdit: boolean; patchApp: PatchApp }) {
  const cache = useQueryClient()
  const id = useId()
  const catalog = useAtomValue(appsAtom)
  const refreshCatalog = useAtomRefresh(appsAtom)
  const refreshLauncher = useAtomRefresh(myAppsAtom)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [customError, setCustomError] = useState("")
  const [editing, setEditing] = useState(false)
  // Unsaved custom permissions; null = showing what is saved.
  const [draft, setDraft] = useState<PermissionMap | null>(null)
  // Destructive diffs: what the server asked to confirm, plus what this administrator already confirmed.
  const [pending, setPending] = useState<Pending | null>(null)
  const [confirmed, setConfirmed] = useState<{ confirm_removals?: string[]; confirm_restores?: string[] }>({})
  const permissions = AsyncResult.isSuccess(catalog) ? catalog.value.find((a) => a.app === client.app)?.permissions ?? [] : []
  const short = (p: string) => p.startsWith(`${client.app}:`) ? p.slice(client.app.length + 1) : p
  const fromApp = new Set(flatPerms(client.manifest_permissions)), fromCustom = new Set(flatPerms(client.custom_permissions))
  const custom = draft ?? client.custom_permissions ?? {}
  const confirmable = (e: unknown) => {
    if (!(e instanceof AppRequestError) || (e.code !== "removal_unconfirmed" && e.code !== "restore_unconfirmed")) return false
    setPending({ kind: e.code === "removal_unconfirmed" ? "removals" : "restores", permissions: e.permissions })
    return true
  }
  async function changed(message: string) {
    setPending(null); setConfirmed({})
    refreshCatalog(); refreshLauncher()
    await cache.invalidateQueries({ queryKey: registryKey })
    toast.success(message)
  }
  async function pull() {
    if (!canEdit || busy) return
    setBusy(true); setError("")
    try {
      await request(Pulled, client.app, { method: "POST", body: "{}" }, "/pull")
      await cache.invalidateQueries({ queryKey: registryKey })
      const fresh = cache.getQueryData<Client>([...registryKey, client.app])
      toast.success(fresh?.registry_diff ? "Registry update staged" : "Permissions are up to date")
    } catch (e) {
      setError(e instanceof AppRequestError ? PULL_ERRORS[e.code] ?? appError(e, "Could not fetch permissions. Try again.") : "Could not fetch permissions. Try again.")
    } finally { setBusy(false) }
  }
  async function apply(diff: NonNullable<Client["registry_diff"]>) {
    if (!canEdit || busy || !client.registry_hash) return
    setBusy(true); setError("")
    try {
      await request(Applied, client.app, { method: "POST", body: JSON.stringify({ candidate_hash: client.registry_hash,
        ...(diff.removed.length && { confirm_removals: diff.removed }), ...(diff.restores.length && { confirm_restores: diff.restores }), base_etag: diff.base_etag }) }, "/pull/apply")
      await changed("Registry update applied")
    } catch (e) {
      setError(e instanceof AppRequestError ? PULL_ERRORS[e.code] ?? appError(e, "Could not apply the staged registry update. Try again.") : "Could not apply the staged registry update. Try again.")
    } finally { setBusy(false) }
  }
  async function saveCustom(confirmations = confirmed) {
    if (!canEdit || busy || draft === null) return
    setBusy(true); setCustomError("")
    try {
      await request(CustomSaved, client.app, { method: "PUT", body: JSON.stringify({ permissions: draft, ...confirmations }) }, "/custom-permissions")
      // Show the saved draft until the detail refetch lands.
      cache.setQueryData([...registryKey, client.app], { ...client, custom_permissions: draft })
      setDraft(null)
      await changed("Custom permissions saved")
    } catch (e) {
      if (!confirmable(e)) setCustomError(e instanceof AppRequestError && e.code === "invalid_request"
        ? "Use lowercase names: resource like orders or box.firmware, action like read; at most 32 characters each."
        : e instanceof AppRequestError && e.code === "not_found" ? "This application no longer exists." : appError(e, "Could not save custom permissions. Try again."))
    } finally { setBusy(false) }
  }
  function addCustom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const resource = String(form.get("resource") ?? "").trim(), action = String(form.get("action") ?? "").trim(), description = String(form.get("description") ?? "").trim()
    if (!RESOURCE.test(resource)) { setCustomError("Resource: start with a lowercase letter; use a–z, 0–9, - or _, and dots between parts (e.g. box.firmware); at most 32 characters per part."); return }
    if (!ACTION.test(action)) { setCustomError("Action: start with a lowercase letter; use a–z, 0–9, - or _; at most 32 characters (e.g. read)."); return }
    if (`${client.app}:${resource}:${action}`.length > 128) { setCustomError("The full permission name must be at most 128 characters."); return }
    const current = custom[resource], desc = description || current?.description
    setDraft({ ...custom, [resource]: { actions: [...new Set([...(current?.actions ?? []), action])].sort(), ...(desc ? { description: desc } : {}) } })
    setCustomError(""); setPending(null); setConfirmed({})
    event.currentTarget.reset()
  }
  function removeCustom(resource: string, action: string) {
    const actions = custom[resource]!.actions.filter((a) => a !== action)
    setDraft(actions.length ? { ...custom, [resource]: { ...custom[resource]!, actions } } : Object.fromEntries(Object.entries(custom).filter(([r]) => r !== resource)))
    setCustomError(""); setPending(null); setConfirmed({})
  }
  async function saveUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit || busy) return
    const value = String(new FormData(event.currentTarget).get("registry_url") ?? "").trim()
    if (value && !registryUrl(value)) { setError("Use exactly https://<host>/.well-known/permissions.json, without credentials, query or fragment."); return }
    setBusy(true); setError("")
    const onUrlError = (e: unknown) => setError(e instanceof AppRequestError ? PULL_ERRORS[e.code] ?? appError(e, "Could not save the registry URL.") : "Could not save the registry URL.")
    const onUrlSaved = () => {
      setEditing(false); setPending(null); setConfirmed({})
      toast.success(value ? "Registry URL saved" : "Registry URL removed")
    }
    try {
      const applied = await patchApp({ registry_url: value || null }, {
        title: `Update registry URL for ${client.display_name ?? client.app}`,
        description: value ? `Sets the permission registry URL to ${value}.` : "Removes the permission registry URL and stops fetching.",
        onSuccess: onUrlSaved,
        onError: onUrlError,
      })
      if (applied) {
        await cache.invalidateQueries({ queryKey: registryKey })
        onUrlSaved()
      }
    } catch (e) { onUrlError(e) }
    finally { setBusy(false) }
  }
  const confirmStep = () => pending && <div role="group" aria-label="Confirm permission changes" className="space-y-2 rounded-md border border-tone-warning/40 p-3 text-sm">
    <p className="font-semibold">{pending.kind === "removals" ? "These permissions are still granted by roles or templates and will be removed:" : "These previously removed permissions will come back:"}</p>
    <ul className="flex flex-wrap gap-1">{pending.permissions.map((p) => <li key={p}><Badge variant="outline" className="font-mono">{short(p)}</Badge></li>)}</ul>
    <p className="text-muted-foreground">{pending.kind === "removals" ? "Members lose them at their next token refresh. Roles keep showing them as stale." : "Roles that still reference them grant them again."}</p>
    <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={() => { setPending(null); setConfirmed({}) }}>Cancel</Button>
      {pending.kind === "removals"
        ? <ConfirmButton key={pending.permissions.join("\n")} mode="hold" size="sm" destructive disabled={busy} label="Remove and save"
            description="Members lose these permissions at their next token refresh."
            onConfirm={() => { const next = { ...confirmed, confirm_removals: pending.permissions }; setConfirmed(next); return saveCustom(next) }} />
        : <Button size="sm" disabled={busy} onClick={() => {
            const next = { ...confirmed, confirm_restores: pending.permissions }
            setConfirmed(next); void saveCustom(next)
          }}>Restore and save</Button>}</div>
  </div>
  const fetched = client.registry_fetched_at ? new Date(client.registry_fetched_at) : null
  const diff = client.registry_diff ?? null
  const emptyDiff = !!diff && diff.current_version === diff.candidate_version && !diff.display_name_changed && !diff.added.length && !diff.changed.length && !diff.removed.length && !diff.restores.length
  // Unknown staleness (older server) is treated as stale: never offer an Apply the server may refuse.
  const staleDiff = diff?.stale !== false
  const descriptions = new Map((diff?.changed_descriptions ?? []).map((c) => [c.permission, c]))
  const customRows = Object.entries(custom).flatMap(([r, p]) => p.actions.map((a) => ({ resource: r, action: a, description: p.description })))
  return <div className="space-y-6">
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-labelledby={`${id}-source`}>
      <SectionHeader id={`${id}-source`} title="Permission source"
        description={<>Optional. If the app serves <code className="text-xs">/.well-known/permissions.json</code>, Auth can import its permissions from it. After updating the app, refetch. Apps that don’t serve this file can use custom permissions instead.</>}
        actions={canEdit && client.registry_url && !editing && <Button disabled={busy} onClick={() => void pull()}><RefreshCw className={busy ? "animate-spin" : ""} aria-hidden="true" /> {busy ? "Fetching…" : "Fetch permissions"}</Button>} />
      <dl className="grid gap-x-6 gap-y-3 border-y py-3 text-sm sm:grid-cols-2">
        <div className="min-w-0 space-y-0.5"><dt className="text-xs font-medium text-muted-foreground">Registry URL</dt><dd className="min-w-0 text-foreground [overflow-wrap:anywhere]">{client.registry_url ? <code className="text-xs">{client.registry_url}</code> : "Not set"}</dd></div>
        <div className="min-w-0 space-y-0.5"><dt className="text-xs font-medium text-muted-foreground">Last fetched</dt><dd className="text-foreground tabular-nums">{fetched ? fetched.toLocaleString() : "Never"}</dd></div>
        <div className="min-w-0 space-y-0.5"><dt className="text-xs font-medium text-muted-foreground">Content hash</dt><dd className="text-foreground">{client.registry_hash ? <code className="text-xs" title={client.registry_hash}>sha256:{client.registry_hash.slice(0, 12)}</code> : "—"}</dd></div>
        <div className="min-w-0 space-y-0.5"><dt className="text-xs font-medium text-muted-foreground">Fetch status</dt><dd className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {client.registry_error != null && <Badge variant="destructive" className="h-5 text-[11px]">Registry error</Badge>}
          {client.registry_stale === true && <Badge variant="outline" className="h-5 border-tone-warning/50 text-[11px] text-tone-warning">Registry stale</Badge>}
          <span>{client.registry_error ? PULL_ERRORS[client.registry_error] ?? `Last fetch failed: ${client.registry_error}.` : client.registry_stale === true ? "No successful fetch in the last 2 hours." : client.registry_url ? (client.registry_stale === false ? "Current" : "Unknown") : "Not configured"}</span>
        </dd></div>
      </dl>
      {diff && !emptyDiff && <div role="group" aria-label="Staged registry update" className="space-y-3 rounded-md border border-tone-info/50 bg-tone-info/5 p-3 text-sm">
        <div>
          <h3 className="font-semibold">Staged registry update</h3>
          <p className="mt-1 font-medium">{`Version ${diff.current_version ?? "new"} → ${diff.candidate_version}`}</p>
          <p className="mt-1 text-muted-foreground">Staged only: registered permissions do not change until you apply this exact fetched version. Review every addition, description change and removal first.</p>
          {diff.display_name_changed && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">{diff.candidate_display_name ? `The app display name changes to “${diff.candidate_display_name}” when applied.` : "The app display name changes when applied."}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {([["Added", diff.added], ["Changed", diff.changed], ["Removed", diff.removed]] as const).map(([label, list]) => list.length > 0 && <div key={label} className="min-w-0">
            <h4 className="text-[13px] font-semibold">{label}</h4>
            <ul className="mt-1.5 flex flex-wrap gap-1">{list.map((perm) => { const d = label === "Changed" ? descriptions.get(perm) : undefined
              return <li key={`${label}:${perm}`} className={d ? "w-full" : undefined}><Badge variant="outline" className="font-mono">{short(perm)}</Badge>
                {d && <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere]">{d.current || "No description"} → <span className="text-foreground">{d.candidate || "No description"}</span></span>}</li> })}</ul>
          </div>)}
        </div>
        {diff.restores.length > 0 && <p className="text-muted-foreground">Restores previously removed permissions: {diff.restores.map(short).join(", ")}. Roles that still reference them grant them again.</p>}
        {diff.removed.length > 0 && <p className="text-muted-foreground">Applying removes the listed permissions from the catalog. Roles or templates that still grant them lose that access.</p>}
        {staleDiff ? <p role="status" className="rounded-md border border-tone-warning/40 px-3 py-2 text-tone-warning">The live permissions changed since this update was fetched. Pull again to review it.</p>
          : canEdit && <div className="flex flex-wrap items-center gap-2">
          {diff.removed.length > 0
            ? <ConfirmButton key={`${client.registry_hash}:${diff.base_etag}:${diff.removed.join("\n")}`} mode="hold" destructive size="sm" disabled={busy} label="Remove and apply"
                description="The reviewed permissions are removed and the staged registry version is applied." onConfirm={() => apply(diff)} />
            : <Button size="sm" disabled={busy} onClick={() => void apply(diff)}>{diff.restores.length > 0 ? "Restore and apply" : "Apply update"}</Button>}
          <span className="text-xs text-muted-foreground">Hash {client.registry_hash ? <code>sha256:{client.registry_hash.slice(0, 12)}</code> : "unknown"}</span>
        </div>}
      </div>}
      {canEdit && (editing ? <form onSubmit={saveUrl} className="space-y-2" onChange={() => setError("")}>
        <Label htmlFor={`${id}-url`}>Registry URL</Label>
        <Input id={`${id}-url`} name="registry_url" type="url" maxLength={2048} defaultValue={client.registry_url ?? ""} placeholder="https://app.example/.well-known/permissions.json" disabled={busy} />
        <p className="text-xs text-muted-foreground">Exactly https://&lt;host&gt;/.well-known/permissions.json. Leave blank to stop fetching.</p>
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => { setEditing(false); setError("") }}>Cancel</Button><Button disabled={busy}>Save registry URL</Button></div>
      </form> : <Button variant="outline" size="sm" disabled={busy} onClick={() => { setEditing(true); setError("") }}>{client.registry_url ? "Edit registry URL" : "Set registry URL"}</Button>)}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
    <section className="space-y-3 rounded-lg border bg-card p-4" aria-labelledby={`${id}-custom`}>
      <SectionHeader id={`${id}-custom`} title="Custom permissions" description="Added by a system administrator. Refetching or the app registering its own permissions never removes these." />
      {customRows.length ? <ul aria-label="Custom permissions" className="divide-y border-y text-sm">{customRows.map((p) =>
        <li key={`${p.resource}:${p.action}`} className="flex min-h-10 items-center justify-between gap-3 py-1.5">
          <span className="min-w-0"><code className="text-xs [overflow-wrap:anywhere]">{p.resource}:{p.action}</code>{p.description && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{p.description}</span>}</span>
          {canEdit && <ConfirmButton mode="double" variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${p.resource}:${p.action}`} label="Remove" onConfirm={() => removeCustom(p.resource, p.action)} />}
        </li>)}</ul>
        : <EmptyRow>No custom permissions.</EmptyRow>}
      {canEdit && <form onSubmit={addCustom} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.3fr)_auto] md:items-end" onChange={() => setCustomError("")}>
        <Field><FieldLabel htmlFor={`${id}-res`}>Resource</FieldLabel><Input id={`${id}-res`} name="resource" required maxLength={200} autoCapitalize="none" spellCheck={false} placeholder="box.firmware" disabled={busy} className="font-mono" /></Field>
        <Field><FieldLabel htmlFor={`${id}-act`}>Action</FieldLabel><Input id={`${id}-act`} name="action" required maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="read" disabled={busy} className="font-mono" /></Field>
        <Field><FieldLabel htmlFor={`${id}-desc`}>Description (optional)</FieldLabel><Input id={`${id}-desc`} name="description" maxLength={200} placeholder="What this lets someone do" disabled={busy} /></Field>
        <Button variant="outline" disabled={busy}><Plus aria-hidden="true" /> Add</Button>
      </form>}
      {canEdit && draft !== null && !pending && <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Unsaved changes.</span>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setDraft(null); setPending(null); setConfirmed({}); setCustomError("") }}>Discard</Button>
        <Button type="button" size="sm" disabled={busy} onClick={() => { setConfirmed({}); void saveCustom({}) }}>Save custom permissions</Button>
      </div>}
      {confirmStep()}
      {customError && <p role="alert" className="text-sm text-destructive">{customError}</p>}
    </section>
    <section className="space-y-3" aria-labelledby={`${id}-perms`}>
      <SectionHeader id={`${id}-perms`} title={<>Registered permissions · {permissions.length}</>} />
      {AsyncResult.isSuccess(catalog) ? permissions.length
        ? <ul aria-label="Registered permissions" className="flex flex-wrap gap-1.5">{permissions.map((p) => {
          const app = fromApp.has(short(p)), own = fromCustom.has(short(p))
          return <li key={p}><Badge variant="secondary" className="gap-1.5 font-mono"><span>{short(p)}</span>
            {(app || own) && <span className={`rounded-sm border bg-background px-1 font-sans text-[11px] font-semibold ${own ? "border-tone-info/50 text-tone-info" : "border-border text-foreground"}`}>{app && own ? "App + Custom" : app ? "App" : "Custom"}</span>}</Badge></li>
        })}</ul>
        : <EmptyRow>No permissions registered yet.</EmptyRow>
        : AsyncResult.isFailure(catalog)
          ? <LoadFailure error={null} message="Could not load registered permissions." retry={refreshCatalog} />
          : <Skeleton className="h-16 w-full" aria-label="Loading permissions" />}
    </section>
  </div>
}

function Redirects({ client, canEdit, fetching, patchApp, draft, onDraft: setDraft }: {
  client: Client
  canEdit: boolean
  fetching: boolean
  patchApp: PatchApp
  draft: RedirectDraft | null
  onDraft: (draft: RedirectDraft | null | ((prev: RedirectDraft | null) => RedirectDraft | null)) => void
}) {
  const cache = useQueryClient()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const id = useId()
  const values = client.redirects ?? []
  // The old /redirects address arrives here as #redirects, before this section exists for the router to scroll to.
  useEffect(() => { if (window.location.hash === "#redirects") document.getElementById("redirects")?.scrollIntoView() }, [])
  const kept = draft === null ? null : new Set(redirectLines(draft.text))
  const removing = kept === null ? [] : values.filter((uri) => !kept.has(uri))
  const baseSet = draft === null ? null : new Set(draft.base)
  const currentSet = new Set(values)
  const addedElsewhere = baseSet === null || fetching ? [] : values.filter((uri) => !baseSet.has(uri))
  const removedElsewhere = draft === null || fetching ? [] : draft.base.filter((uri) => !currentSet.has(uri))
  const drifted = addedElsewhere.length > 0 || removedElsewhere.length > 0
  const saveDisabled = saving || fetching
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!removing.length && !saveDisabled) return submit() // removals go through the hold button only
  }
  async function submit() {
    if (!canEdit || saveDisabled || draft === null) return
    const submitted = draft
    const redirects = redirectLines(submitted.text)
    const invalid = checkRedirects(redirects)
    if (invalid) { setError(invalid); return }
    setSaving(true)
    setError("")
    const onRedirectError = (e: unknown) => setError(detailError(e, "Could not confirm the update. Check the saved redirect URIs before trying again."))
    // ConfirmUserAction refreshes the detail before calling this: do not overwrite fresh data with the captured client.
    const onRedirectSaved = () => setDraft((cur) => cur === submitted ? null : cur)
    try {
      const applied = await patchApp({ redirects }, {
        title: `Update redirect URIs for ${client.display_name ?? client.app}`,
        description: redirects.length ? `Saves ${redirects.length} authorized redirect URI${redirects.length === 1 ? "" : "s"} for this client.` : "Clears all redirect URIs and disables redirect-based sign-in for this client.",
        onSuccess: onRedirectSaved,
        onError: onRedirectError,
        baseline: {
          kind: "redirects",
          values,
          onStale: () => setError("The saved redirect URIs changed while you were confirming. Check them and save again."),
        },
      })
      if (applied) {
        // Direct success (no dialog) has no refresh: update the cache from the captured client here only.
        cache.setQueryData([...registryKey, client.app], { ...client, redirects: [...new Set(redirects)] })
        onRedirectSaved()
        void cache.invalidateQueries({ queryKey: registryKey })
      }
    } catch (e) { onRedirectError(e) }
    finally { setSaving(false) }
  }
  return <section id="redirects" className="overflow-hidden rounded-lg border bg-card" aria-labelledby={`${id}-title`}>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 id={`${id}-title`} className="text-sm font-semibold">Redirect URIs</h2>
          <Badge tone="neutral">{values.length}</Badge>
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">Exact HTTPS callback addresses allowed after sign-in.</p>
      </div>
      {canEdit && draft === null && <Button type="button" variant="outline" size="sm" onClick={() => { setError(""); setDraft({ text: values.join("\n"), base: values }) }}>Edit redirect URIs</Button>}
    </div>
    <div className="p-4">
      {canEdit && draft !== null ? <form onSubmit={save} className="space-y-3">
        {drifted && (
          <div role="status" className="space-y-1 rounded-md border border-tone-warning/30 bg-tone-warning/10 px-3 py-2 text-xs text-foreground">
            <p className="font-medium">The saved redirect URIs changed while you were editing.</p>
            {addedElsewhere.length > 0 && <p>Added: <span className="font-mono [overflow-wrap:anywhere]">{addedElsewhere.join(", ")}</span></p>}
            {removedElsewhere.length > 0 && <p>Removed: <span className="font-mono [overflow-wrap:anywhere]">{removedElsewhere.join(", ")}</span></p>}
          </div>
        )}
        <Label htmlFor={id}>Allowed callback URLs (one per line)</Label>
        <Textarea id={id} className="min-h-24 font-mono text-xs" value={draft.text} disabled={saving} onChange={(event) => { setDraft({ text: event.target.value, base: draft.base }); setError("") }} aria-invalid={!!error} aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`} />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">One exact HTTPS URL per line. Removing an address stops sign-ins that use it immediately. An empty list turns off redirect-based sign-in for this client.</p>
        {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => { setDraft(null); void cache.invalidateQueries({ queryKey: [...registryKey, client.app] }) }}>Cancel</Button>{removing.length
          ? <ConfirmButton key={JSON.stringify([removing, redirectLines(draft.text)])} mode="hold" destructive size="sm" disabled={saveDisabled} label="Save redirects"
              description={`Removes ${removing.length} redirect URI${removing.length > 1 ? "s" : ""}. Sign-ins to ${removing.length > 1 ? "them" : "it"} stop working.`} onConfirm={submit} />
          : <Button size="sm" disabled={saveDisabled}>{saving ? "Saving…" : "Save redirects"}</Button>}</div>
      </form> : values.length ? <ul aria-label="Redirect URIs" className="divide-y rounded-md border">{values.map((uri) =>
          <li key={uri} className="flex min-h-10 items-center justify-between gap-2 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">
            <span className="min-w-0">{uri}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Copy ${uri}`} onClick={() => void copy(uri, "redirect URI")}><Copy className="size-3.5" aria-hidden="true" /></Button>
          </li>)}</ul>
        : <EmptyRow>No redirect URIs configured.</EmptyRow>}
    </div>
  </section>
}

const loopbackRedirect = (value: string) => {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?]|$)/.test(value)) return false
  try {
    const url = new URL(value)
    return !url.username && !url.password && !value.includes("#") && (url.port === "" || (Number(url.port) >= 1 && Number(url.port) <= 65535))
  } catch { return false }
}
const agentRedirect = (value: string) => httpsUrl(value) || loopbackRedirect(value)
const checkAgentRedirects = (uris: string[]) => !uris.length ? "Enter at least one redirect URI." : uris.length > 32 ? "Enter at most 32 redirect URIs."
  : new Set(uris).size !== uris.length ? "Remove duplicate redirect URIs."
  : uris.some((uri) => !agentRedirect(uri)) ? "Use loopback http URLs on 127.0.0.1 or [::1], or exact HTTPS URLs. localhost, credentials and fragments are not allowed." : undefined

type AgentClient = NonNullable<Client["agent_clients"]>[number]

function Agents({ client, canEdit, confirm }: { client: Client; canEdit: boolean; confirm: (action: UserAction) => void }) {
  const cache = useQueryClient()
  const id = useId()
  const ttl = useAccessTokenTtl()
  const ttlLong = ttl ? formatTtlLong(ttl) : null
  const disableDescription = ttlLong
    ? `Everyone using it is cut off at their next refresh, ${ttlLong.within}. This can't be undone; to bring it back, register a new agent client and people sign in again. A sign-in finishing at this moment may still receive one ${ttlLong.adj} token.`
    : "Everyone using it is cut off at their next refresh, until their tokens expire. This can't be undone; to bring it back, register a new agent client and people sign in again. A sign-in finishing at this moment may still receive one token until it expires."
  const formRef = useRef<HTMLFormElement>(null)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<AgentClient | null>(null)
  const [issued, setIssued] = useState<typeof IssuedAgent.Type | null>(null)
  const [redirectDraft, setRedirectDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; field?: "name" | "redirects" }>()
  const [disableError, setDisableError] = useState<{ client_id: string; message: string }>()
  const agents = client.agent_clients
  const draftRedirects = redirectLines(redirectDraft)
  const draftSet = new Set(draftRedirects)
  // Compare against the saved row, not the edit-time snapshot, so a redirect another admin added meanwhile also needs the hold.
  const saved = editing ? agents?.find((x) => x.client_id === editing.client_id) ?? editing : null
  const removing = saved ? saved.redirects.filter((uri) => !draftSet.has(uri)) : []
  const refresh = () => Promise.all([cache.invalidateQueries({ queryKey: registryKey }), cache.invalidateQueries({ queryKey: [...registryKey, client.app] })])
  async function save() {
    if (!canEdit || busy || !formRef.current) return
    const form = new FormData(formRef.current)
    const name = String(form.get("name") ?? "").trim(), redirects = draftRedirects
    if (!name || name.length > 100) { setError({ field: "name", message: "Enter a name of at most 100 characters." }); return }
    const invalid = checkAgentRedirects(redirects)
    if (invalid) { setError({ field: "redirects", message: invalid }); return }
    setBusy(true); setError(undefined)
    const path = editing ? `/agent-clients/${encodeURIComponent(editing.client_id)}` : "/agent-clients", method = editing ? "PATCH" : "POST"
    const done = (result: unknown) => {
      if (editing) { setEditing(null); toast.success("Agent client saved") }
      else { setIssued(Schema.decodeUnknownSync(IssuedAgent)(result)); setAdding(false) }
      void refresh()
    }
    const refuse = (e: unknown) => setError({ message: appError(e, editing ? "Could not save. Check the name and redirect URIs, then try again." : "Check the name and redirect URIs, then try again.") })
    try { done(await request(Schema.Unknown, client.app, { method, body: JSON.stringify({ name, redirects }) }, path)) }
    catch (e) {
      if (e instanceof AppRequestError && e.status === 403 && e.code === "step_up_required") confirm({
        title: editing ? `Save ${name}` : `Register ${name}`, description: editing ? "Saves its name and redirect URIs." : `Creates an agent client for ${client.display_name ?? client.app}.`,
        url: engineUrl(client.app) + path, method, fields: { name, redirects }, onSuccess: done,
        // A refusal of the draft goes back to the form; a refusal of the confirmation stays in the dialog. A create without
        // an answer may have happened, so it does not invite a second one.
        back: (err) => !editing && !(err instanceof ApiError && err.status < 500)
          ? (setError({ message: "No answer came back. Look in the list before you try again." }), void refresh(), true)
          : err instanceof ApiError && [400, 404, 409].includes(err.status) && !err.code?.startsWith("step_up") ? (refuse(err), true) : false,
      })
      else refuse(e)
    }
    finally { setBusy(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (editing && removing.length) return
    void save()
  }
  async function disableAgent(agent: AgentClient) {
    if (busy) return
    setBusy(true); setDisableError(undefined)
    try {
      await request(Saved, client.app, { method: "POST", body: "{}" }, `/agent-clients/${encodeURIComponent(agent.client_id)}/disable`)
      toast.success("Agent client disabled"); void refresh()
    } catch (e) {
      const status = e instanceof AppRequestError ? e.status : 0
      if (status === 404 || status === 409) { await refresh(); return }
      // Don't await the refetch here: offline it pauses until reconnect and would keep the dialog undismissable.
      setDisableError({ client_id: agent.client_id, message: appError(e, "Could not disable this agent client. Check the current agent clients before trying again.") })
      void refresh()
      throw e
    } finally { setBusy(false) }
  }
  const closeForm = () => { setAdding(false); setEditing(null); setRedirectDraft(""); setError(undefined) }
  const startEdit = (agent: AgentClient) => {
    setEditing(agent); setAdding(false); setIssued(null); setRedirectDraft(agent.redirects.join("\n")); setError(undefined)
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ block: "start" }))
  }
  const described = (field: "name" | "redirects") => ({ "aria-invalid": error?.field === field, "aria-describedby": `${id}-${field}-help${error?.field === field ? ` ${id}-error` : ""}` })
  return <div className="space-y-6">
    <section className="space-y-3" aria-labelledby={`${id}-intro`}>
      <SectionHeader id={`${id}-intro`} title="Agent clients"
        description="Programs that act as a signed-in person in this app: CLIs, editor plugins and MCP clients. Each one is approved here. People sign in to them; they never get more than that person's roles allow."
        actions={canEdit && !adding && !editing && !issued && <Button onClick={() => { setAdding(true); setRedirectDraft(""); setError(undefined) }}><Plus aria-hidden="true" /> Register agent client</Button>} />
      <div className="rounded-lg border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Public client, PKCE required, no secret. No machine scopes or sensitive-action approval. Agent clients never use client credentials. Registration is the approval; people are not asked again unless the agent explicitly requests consent.</div>
    </section>
    {issued && <section className="max-w-xl space-y-4 rounded-lg border bg-card p-4" aria-labelledby={`${id}-issued`}>
      <SectionHeader id={`${id}-issued`} title="Agent client registered" description="There is no secret to copy. Put the client ID in the agent's config; it signs people in through the browser." />
      <dl className="space-y-3 text-sm">
        <div><dt className="mb-1 font-medium">Name</dt><dd>{issued.name}</dd></div>
        <div><dt className="mb-1 font-medium">Client ID</dt><dd className="flex items-center gap-2 rounded-md border pl-3"><code className="min-w-0 flex-1 select-all py-2 text-xs [overflow-wrap:anywhere]">{issued.client_id}</code><Button variant="ghost" aria-label="Copy agent client ID" onClick={() => void copy(issued.client_id)}>Copy</Button></dd></div>
      </dl>
      <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setIssued(null)}>Done</Button>{canEdit && <Button variant="outline" onClick={() => { setIssued(null); setAdding(true); setRedirectDraft("") }}>Register another</Button>}</div>
    </section>}
    {(adding || editing) && <form key={editing?.client_id ?? "new"} ref={formRef} className="max-w-xl space-y-4 rounded-lg border bg-card p-4" onSubmit={submit} onChange={() => setError(undefined)} aria-labelledby={`${id}-register`}>
      <SectionHeader id={`${id}-register`} title={editing ? `Edit ${editing.name}` : "Register agent client"} />
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <Field><FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel><Input id={`${id}-name`} name="name" required maxLength={100} placeholder="Noovoleum CLI" defaultValue={editing?.name ?? ""} {...described("name")} />
          <p id={`${id}-name-help`} className="text-xs text-muted-foreground">Shown to administrators in this list.</p></Field>
        <div className="space-y-1.5"><Label>Type</Label><p className="text-sm text-muted-foreground">Public client, PKCE required, no secret.</p></div>
        <Field><FieldLabel htmlFor={`${id}-redirects`}>Redirect URIs</FieldLabel><Textarea id={`${id}-redirects`} name="redirects" required spellCheck={false} className="min-h-24 font-mono text-xs" placeholder={"http://127.0.0.1/callback\nhttp://[::1]:4321/callback"} value={redirectDraft} onChange={(event) => setRedirectDraft(event.target.value)} {...described("redirects")} />
          <p id={`${id}-redirects-help`} className="text-xs text-muted-foreground">Use http://127.0.0.1/… or http://[::1]/…; any port is allowed and everything else must match exactly. Otherwise use exact HTTPS. localhost, fragments and user info are refused.</p></Field>
        <div className="space-y-1.5"><Label>Access</Label><p className="text-sm text-muted-foreground">User scopes only: openid, profile, email and offline_access. No machine scopes or sensitive-action approval.</p></div>
      </fieldset>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={closeForm}>Cancel</Button>{editing && removing.length
        ? <ConfirmButton key={JSON.stringify([removing, draftRedirects])} mode="hold" destructive disabled={busy} label="Save agent client"
            description={`Removes ${removing.length} redirect URI${removing.length > 1 ? "s" : ""}. Sign-ins to ${removing.length > 1 ? "them" : "it"} stop working.`} onConfirm={save} />
        : <Button disabled={busy}>{busy ? editing ? "Saving…" : "Registering…" : editing ? "Save agent client" : "Register agent client"}</Button>}</div>
    </form>}
    <section className="space-y-3" aria-labelledby={`${id}-list`}>
      <SectionHeader id={`${id}-list`} title={`Registered agents${agents ? ` · ${agents.length}` : ""}`} />
      {agents === undefined ? <p role="alert" className="rounded-lg border border-destructive/40 px-4 py-6 text-sm text-destructive">Could not load agent clients. The application response did not include their state.</p>
      : agents.length ? <div className="overflow-hidden rounded-lg border bg-card">
        <div aria-hidden="true" className={cn(columnHeadClass, "hidden grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_7rem_12rem] items-center gap-3 px-4 md:grid")}><span>Name</span><span>Client ID</span><span>Redirects</span><span>Status</span><span /></div>
        <ul aria-label="Agent clients" className="divide-y border-t">
          {agents.map((agent) => <li key={agent.client_id} className="grid min-h-14 gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_7rem_12rem] md:items-center md:gap-3 md:py-2">
            <div className="min-w-0"><div className="font-medium [overflow-wrap:anywhere]">{agent.name}</div><div className="text-xs text-muted-foreground">Registered {new Date(agent.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}{agent.registered_by ? ` by ${agent.registered_by}` : ""}</div></div>
            <div className="min-w-0">
              <HoverCard openDelay={200}>
                <HoverCardTrigger asChild>
                  <code tabIndex={0} className="block max-w-full truncate font-mono text-xs text-muted-foreground underline decoration-dotted decoration-muted-foreground/60 underline-offset-4 hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring" title={agent.client_id}>
                    {agent.client_id}
                  </code>
                </HoverCardTrigger>
                <HoverCardContent align="start" className="w-80 space-y-2 p-3 text-xs">
                  <p className="font-semibold text-foreground">Agent Client ID</p>
                  <code className="block select-all rounded border bg-muted/50 px-2 py-1.5 font-mono text-[11px] [overflow-wrap:anywhere]">{agent.client_id}</code>
                  <div className="flex justify-end">
                    <Button type="button" variant="outline" size="xs" onClick={() => void copy(agent.client_id, "agent client ID")}><Copy className="size-3" aria-hidden="true" /> Copy</Button>
                  </div>
                </HoverCardContent>
              </HoverCard>
            </div>
            <div className="min-w-0 text-xs text-muted-foreground">{agent.redirects.length} redirect{agent.redirects.length === 1 ? "" : "s"}<div className="truncate font-mono" title={agent.redirects[0]}>{agent.redirects[0]}</div></div>
            <div>{agent.disabled ? <Badge variant="outline" className="bg-muted">Disabled</Badge> : <Badge variant="outline">Enabled</Badge>}</div>
            <div className="flex flex-wrap gap-2 md:justify-end">{canEdit && !agent.disabled && <><Button variant="outline" size="sm" onClick={() => startEdit(agent)}>Edit</Button><ConfirmButton mode="type" destructive size="sm" label="Disable…" title={`Disable ${agent.name} permanently?`} confirmText={agent.name} disabled={busy} error={disableError?.client_id === agent.client_id ? disableError.message : undefined}
              description={disableDescription} onConfirm={() => disableAgent(agent)} /></>}</div>
          </li>)}
        </ul>
      </div> : <EmptyRow>No agent clients registered yet.</EmptyRow>}
    </section>
    {error && !adding && !editing && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    <p className="text-xs text-muted-foreground">To cut off one person's agent, end the browser session it came from on the Access page. Disabling here stops it for everyone.</p>
  </div>
}

export function RegisterApplication({ q }: { q: string }) {
  const { appRead, appManage } = useMe()
  const cache = useQueryClient()
  const id = useId()
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [stepUp, setStepUp] = useState<UserAction>()
  const isPending = useCallback(() => pending.current, [])
  const blockNavigation = useCallback(() => {
    if (!isPending()) return false
    toast.info("Wait for registration to finish so you can copy the client secret.", { id: "registration-pending" })
    return true
  }, [isPending])
  useBlocker({ shouldBlockFn: blockNavigation, enableBeforeUnload: isPending })
  // Keep the issued secret in this mounted page only: never in router/query state or storage.
  const [issued, setIssued] = useState<IssuedClient | null>(null)
  const [uncertain, setUncertain] = useState("")
  const [error, setError] = useState<{ message: string; field?: "app" | "audience" | "redirects" }>()
  if (!appManage) return <p role="alert" className="text-sm">You don’t have permission to register applications.</p>
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!appManage || pending.current || uncertain || issued) return
    const form = new FormData(event.currentTarget)
    const app = String(form.get("app") ?? "").trim(), audience = String(form.get("audience") ?? "").trim()
    const redirects = redirectLines(form.get("redirects"))
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(app) || ["auth", "system", "platform"].includes(app)) {
      setError({ field: "app", message: "Choose a non-reserved app ID: 2–32 characters, starting with a lowercase letter." }); return
    }
    if (!httpsUrl(audience)) { setError({ field: "audience", message: "Enter a valid HTTPS API audience without credentials or a fragment." }); return }
    const invalid = checkRedirects(redirects)
    if (invalid) { setError({ field: "redirects", message: invalid }); return }
    pending.current = true
    setSaving(true)
    setError(undefined)
    const finish = (result: IssuedClient) => {
      if (result.app !== app || !result.client_id || !result.client_secret) throw new Error("Invalid registration response")
      setIssued(result)
      void cache.invalidateQueries({ queryKey: registryKey })
    }
    const refuse = (e: AppRequestError) => {
      if (e.code === "invalid_audience") setError({ field: "audience", message: "Use an API audience on a different origin from the issuer." })
      else setError({ message: appError(e, e.code === "resource_disabled" ? "This API resource is disabled." : e.status === 409 ? "An application already uses this app ID or API audience." : "Check the app ID, audience and redirect URIs.") })
    }
    let handedOff = false
    try {
      finish(await request(IssuedClient, app, { method: "POST", body: JSON.stringify({ audience, redirects }) }))
    } catch (e) {
      if (e instanceof AppRequestError && e.status === 403 && e.code === "step_up_required") {
        // The create needs a code: the dialog retries this exact body and takes over any refusal it can name. The
        // pending state stays on through the dialog so the blocker still guards the in-flight registration.
        handedOff = true
        setStepUp({ title: `Register ${app}`, description: "Creates a client and its secret.", url: engineUrl(app),
          method: "POST", fields: { audience, redirects }, onSuccess: (result) => finish(result as IssuedClient),
          back: (err) => {
            const code = err.code ?? ""
            if (!(err instanceof ApiError) || !(APP_CREATE_REFUSALS as readonly string[]).includes(code)) return false
            refuse(new AppRequestError(err.status, code))
            return true
          } })
      } else if (e instanceof AppRequestError && [400, 401, 403, 409].includes(e.status)) {
        refuse(e)
      } else {
        setUncertain(app)
        void cache.invalidateQueries({ queryKey: registryKey })
      }
    } finally { if (!handedOff) { pending.current = false; setSaving(false) } }
  }
  const description = (field: "app" | "audience" | "redirects") => ({
    "aria-invalid": error?.field === field,
    "aria-describedby": `${id}-${field}-help${error?.field === field ? ` ${id}-error` : ""}`,
  })
  return <>
    {stepUp && <ConfirmUserAction action={{ ...stepUp, strong: true }} asked close={() => { pending.current = false; setSaving(false); setStepUp(undefined) }} refresh={() => cache.invalidateQueries({ queryKey: registryKey })} />}
    {issued ? <>
      <PageHeader title="Application registered" description={issued.app} />
      <div className="max-w-xl space-y-4">
        <div className="rounded-lg border bg-muted/60 px-4 py-3 text-sm"><p className="font-semibold">Copy the client secret now.</p><p className="mt-1 text-muted-foreground">It won’t be shown again.</p></div>
        <dl className="space-y-4 text-sm">{([["Client ID", issued.client_id], ["Client secret", issued.client_secret]] as const).map(([label, value]) =>
          <div key={label}><dt className="mb-2 font-medium">{label}</dt><dd className="flex items-center gap-2 rounded-md border pl-3"><code className="min-w-0 flex-1 select-all py-2 text-xs [overflow-wrap:anywhere]">{value}</code><Button variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(value)}>Copy</Button></dd></div>)}</dl>
        {appRead ? <Button asChild><Link to={detailPath} params={{ app: issued.app }} search={{ q }}>Open client</Link></Button>
          : <Button asChild><Link to="/applications" search={{ q }} replace>Done</Link></Button>}
      </div>
    </> : <>
      <PageHeader title="Register application" description="Create a platform-wide OAuth client." />
      <form className="max-w-xl space-y-4" onSubmit={submit} onChange={() => setError(undefined)}>
        <fieldset className="min-w-0 space-y-4" disabled={saving || !!uncertain}>
          <Field><FieldLabel htmlFor={`${id}-app`}>App ID</FieldLabel><Input id={`${id}-app`} name="app" autoCapitalize="none" spellCheck={false} required maxLength={32} placeholder="e.g. partner-portal" {...description("app")} />
            <p id={`${id}-app-help`} className="text-xs text-muted-foreground">2–32 characters; start with a lowercase letter.</p></Field>
          <Field><FieldLabel htmlFor={`${id}-audience`}>API audience</FieldLabel><Input id={`${id}-audience`} name="audience" type="url" required maxLength={2048} placeholder="https://api.partner.example" {...description("audience")} />
            <p id={`${id}-audience-help`} className="text-xs text-muted-foreground">Use an HTTPS URL on a different origin from the issuer.</p></Field>
          <Field><FieldLabel htmlFor={`${id}-redirects`}>Redirect URIs (optional)</FieldLabel><Textarea id={`${id}-redirects`} name="redirects" spellCheck={false} className="min-h-20" placeholder="https://partner.example/auth/callback" {...description("redirects")} />
            <p id={`${id}-redirects-help`} className="text-xs text-muted-foreground">Exact HTTPS callback URLs, one per line.</p></Field>
        </fieldset>
        {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.message}</p>}
        {uncertain && <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm"><p>Could not confirm registration. Check whether <strong>{uncertain}</strong> already exists before trying again.</p><Button variant="outline" asChild><Link to="/applications" search={{ q: uncertain }}>Check Applications</Link></Button></div>}
        <div className="flex flex-wrap gap-2">
          {saving ? <Button variant="outline" disabled type="button">Cancel</Button> : <Button variant="outline" asChild><Link to="/applications" search={{ q }}>Cancel</Link></Button>}
          <Button disabled={saving || !!uncertain}>{saving ? "Registering…" : "Register application"}</Button>
        </div>
      </form>
    </>}
  </>
}
