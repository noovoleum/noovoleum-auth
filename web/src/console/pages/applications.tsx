import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { Link, useBlocker, useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Schema } from "effect"
import { AppIcon } from "@noovoleum/ui"
import { ChevronRight, LayoutGrid, Plus, RefreshCw, Search, SearchX } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader, useMe } from "../shell"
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
type Client = typeof Client.Type
type IssuedClient = typeof IssuedClient.Type
const registryKey = ["oauth-applications"] as const
const engineUrl = (app?: string) => `/v1/engine/apps${app ? `/${encodeURIComponent(app)}` : ""}`
const detailPath = "/applications/clients/$app" as const
const oauthPath = "/applications/clients/$app/oauth" as const
const redirectsPath = "/applications/clients/$app/redirects" as const
const permissionsPath = "/applications/clients/$app/permissions" as const
const agentsPath = "/applications/clients/$app/agents" as const
const touch = "max-md:h-11 pointer-coarse:h-11"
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

type PatchOptions = {
  title: string
  description: string
  onSuccess?: () => void
  onError?: (error: unknown) => void
}
type PatchApp = (body: Record<string, unknown>, options: PatchOptions) => Promise<boolean>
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
    <Button variant="outline" size="sm" className={touch} onClick={retry}>Retry</Button></div>
}

async function copy(value: string) {
  try { await navigator.clipboard.writeText(value); toast.success("Copied") }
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
      actions={appManage && !trulyEmpty ? <Button asChild className={`${touch} max-md:w-full`}><Link to="/applications/register" search={{ q }}><Plus /> Register application</Link></Button> : null} />
    {!appRead ? <p className="text-sm text-muted-foreground">You don’t have permission to view applications.</p> : <>
      <div className="relative w-full md:w-[292px]">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input type="search" aria-label="Search by app ID or client ID" placeholder="Search by app ID or client ID" maxLength={100} value={q}
          className={`${touch} pl-9`} onChange={(event) => void navigate({ search: { q: event.target.value }, replace: true, resetScroll: false })} />
      </div>
      {query.isPending ? <Skeleton className="h-36 w-full" aria-label="Loading applications" /> : query.isError ?
        <LoadFailure error={query.error} message="Could not load applications." retry={() => void query.refetch()} /> :
        items?.length ? <div className="overflow-hidden rounded-lg border">
          <div aria-hidden="true" className={`${grid} hidden h-7 bg-muted/60 text-xs font-semibold text-muted-foreground md:grid`}>
            <span>App ID</span><span>Client ID</span><span>API audience</span>
          </div>
          <ul aria-label="OAuth applications" className="divide-y border-t">
            {items.map((a) => <li key={a.app}>
              <Link to={detailPath} params={{ app: a.app }} search={{ q }} aria-label={a.display_name ?? a.app}
                className={`${grid} min-h-14 py-2 text-[13px] outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-10 md:py-0`}>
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
            action={<Button variant="outline" className={touch} onClick={() => void navigate({ search: { q: "" }, replace: true, resetScroll: false })}>Clear search</Button>}
          />
        ) : (
          <EmptyState
            icon={LayoutGrid}
            title="No applications registered yet"
            description="Register an OAuth client so an application can sign users in and receive organization permissions."
            action={appManage
              ? <Button asChild className={touch}><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
              : <Button variant="outline" className={touch} disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>}
          />
        )}
    </>}
  </>
}

function ApplicationsBack({ q }: { q: string }) {
  return <Link to="/applications" search={{ q }} className="rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground">Applications</Link>
}

type Tab = "overview" | "oauth" | "redirects" | "permissions" | "agents"
type ClientPageProps = { app: string; q: string; tab: Tab }

export function ClientPage(props: ClientPageProps) {
  const { user, appRead, appManage } = useMe()
  return <ClientDetail key={`${user.id}:${props.app}:${appRead === true}:${appManage === true}`} {...props} />
}

function ClientDetail({ app, q, tab: current }: ClientPageProps) {
  const { appRead, appManage } = useMe()
  const cache = useQueryClient()
  const rotation = useRef(false)
  const sections = useRef<HTMLElement>(null)
  const [stepUp, setStepUp] = useState<UserAction>()
  const query = useQuery({ queryKey: [...registryKey, app], queryFn: ({ signal }) => request(Client, app, { signal }), enabled: () => appRead === true && !rotation.current, retry: false, staleTime: 0 })
  const client = query.data
  const refreshDetail = useCallback(
    () => Promise.all([cache.invalidateQueries({ queryKey: registryKey }), cache.invalidateQueries({ queryKey: ["app-overview"] })]),
    [cache],
  )
  const patchApp: PatchApp = useCallback(async (body, options) => {
    try {
      await request(Saved, app, { method: "PATCH", body: JSON.stringify(body) })
      return true
    } catch (e) {
      if (e instanceof AppRequestError && e.status === 403 && e.code === "step_up_required") {
        setStepUp({
          title: options.title,
          description: options.description,
          url: engineUrl(app),
          method: "PATCH",
          fields: body,
          onSuccess: options.onSuccess,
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
  const tab = "-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
  const canEdit = appManage === true && !query.isRefetchError
  return <>
    {stepUp && <ConfirmUserAction action={stepUp} blocked={query.isRefetchError} close={() => setStepUp(undefined)} refresh={refreshDetail} />}
    <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm"><ApplicationsBack q={q} /><ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="min-w-0 truncate">{client.app}</span></nav>
    <PageHeader title={client.display_name ?? client.app} description={client.display_name && client.display_name !== client.app ? `${client.app} · OAuth client` : "OAuth client"} />
    <nav ref={sections} aria-label="Application sections" className="flex gap-6 overflow-x-auto border-b">
      {([[detailPath, "Overview"], [oauthPath, "OAuth"], [redirectsPath, "Redirect URIs"], [permissionsPath, "Permissions"], [agentsPath, "Agents"]] as const).map(([to, label]) =>
        <Link key={to} to={to} params={{ app }} search={{ q }} activeOptions={{ exact: true }} className={tab}>{label}</Link>)}
    </nav>
    {query.isRefetchError && <LoadFailure error={query.error} message="Could not refresh this application. Retry before making more changes." retry={() => void query.refetch()} />}
    {current === "redirects" ? <Redirects key={app} client={client} canEdit={canEdit} patchApp={patchApp} />
      : current === "permissions" ? <Permissions key={app} client={client} canEdit={canEdit} patchApp={patchApp} />
      : current === "agents" ? <Agents key={app} client={client} canEdit={canEdit} />
      : <>{current === "overview" && <dl className="divide-y border-y text-sm">
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-center">
          <dt className="font-medium">Client ID</dt><dd className="flex min-w-0 items-center justify-between gap-2"><code className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{client.client_id}</code><Button variant="outline" size="sm" className={touch} aria-label="Copy client ID" onClick={() => void copy(client.client_id)}>Copy</Button></dd>
        </div>
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]"><dt className="font-medium">API audience</dt><dd className="text-muted-foreground [overflow-wrap:anywhere]">{client.audience}</dd></div>
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]"><dt className="font-medium">Status</dt><dd className="text-muted-foreground">{client.disabled ? "Disabled" : "Enabled"}</dd></div>
      </dl>}<ClientManagement section={current} client={client} canEdit={appManage === true} stale={query.isRefetchError} pauseDetail={(paused) => { rotation.current = paused }} patchApp={patchApp} postApp={postApp} steppingUp={stepUp !== undefined} /></>}
  </>
}

const Rotation = Schema.Struct({ client_secret: Schema.String })

function ProviderEndpoints() {
  const meta = useAtomValue(metaAtom)
  if (!AsyncResult.isSuccess(meta)) return null
  const discovery = `${meta.value.issuer}/.well-known/openid-configuration`
  return <dl className="grid gap-2 border-b pb-3 text-sm sm:grid-cols-2">
    {([["Issuer", meta.value.issuer], ["Discovery URL", discovery]] as const).map(([label, value]) =>
      <div key={label} className="min-w-0"><dt className="font-medium">{label}</dt><dd className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{value}</code>
        <Button variant="ghost" size="sm" className={`h-7 px-2 ${touch}`} aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(value)}>Copy</Button>
      </dd></div>)}
  </dl>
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
      <div className="space-y-1">
        <Label htmlFor={`${id}-display-name`}>Display name</Label>
        <Input id={`${id}-display-name`} name="display_name" maxLength={100} className={touch} defaultValue={client.display_name_override ?? ""} placeholder={client.display_name ?? client.app} />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-launch-url`}>Launch URL</Label>
        <Input id={`${id}-launch-url`} name="launch_url" type="url" maxLength={2048} className={touch} defaultValue={client.launch_url ?? ""} placeholder="https://app.example" />
        <p className="text-xs text-muted-foreground">Leave the name blank for the manifest name. A launch link does not grant access.</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-audience`}>API audience</Label>
        <Input id={`${id}-audience`} name="audience" type="url" required maxLength={2048} className={touch} value={audience} onChange={(e) => { setAudience(e.target.value); setError("") }} aria-describedby={`${id}-audience-help`} />
        <p id={`${id}-audience-help`} className="text-xs text-muted-foreground">Changing it breaks tokens and agent clients issued for the old audience; re-provision agent clients after. Access tokens already minted for the old audience stay valid {expiryCopy}.</p>
      </div>
      <div className={audienceChanged ? "pb-5" : undefined}>
        {audienceChanged
          ? <ConfirmButton key={JSON.stringify([client.audience, trimmedAudience])} mode="hold" destructive size="sm" className={touch} disabled={locked} label="Save changes"
              description="Changing the API audience breaks tokens and agent clients issued for the old audience; re-provision agent clients after."
              onConfirm={submit} />
          : <Button size="sm" className={touch}>Save changes</Button>}
      </div>
    </fieldset>
  </form>
}

type RunOutcome = void | typeof Rotation.Type | "step_up"

function ClientManagement({ section, client, canEdit, stale, pauseDetail, patchApp, postApp, steppingUp }: { section: "overview" | "oauth"; client: Client; canEdit: boolean; stale: boolean; pauseDetail: (paused: boolean) => void; patchApp: PatchApp; postApp: PostApp; steppingUp: boolean }) {
  const cache = useQueryClient()
  const id = useId()
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState<string | null>(null)
  const [iconRevision, setIconRevision] = useState(0)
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
  const save = (body: Record<string, unknown>, meta: { title: string; description: string }) => run(async (): Promise<RunOutcome> => {
    const applied = await patchApp(body, {
      ...meta,
      onSuccess: () => toast.success("Application updated"),
      onError: (e) => setError(detailError(e, "Could not confirm the change. Check the current client details before trying again.")),
    })
    if (!applied) return "step_up"
    toast.success("Application updated")
  })
  const rotate = () => run(async () => {
    // Pause synchronously before cancelling so an online event cannot start another read.
    pauseDetail(true)
    await cache.cancelQueries({ queryKey: [...registryKey, client.app], exact: true })
    const out = await postApp("/rotate-secret", Rotation, {
      title: `Rotate the secret for ${client.display_name ?? client.app}`,
      description: "A confirmation code is needed to issue a new client secret. The previous secret stays valid until you revoke it.",
      onSuccess: (result) => { if (typeof result.client_secret === "string") setSecret(result.client_secret) },
    })
    return "stepUp" in out ? "step_up" : out.result
  })
  const rotationPending = secret !== null || client.rotation_pending
  const revoke = () => run(async () => {
    const out = await postApp("/revoke-old", Saved, {
      title: `Revoke the previous secret for ${client.display_name ?? client.app}`,
      description: "A confirmation code is needed to revoke the previous client secret. Integrations still using it will stop authenticating.",
      onSuccess: () => toast.success("Previous secret revoked"),
    })
    if ("stepUp" in out) return "step_up"
    toast.success("Previous secret revoked")
  })
  const scopes = client.scopes ?? []
  return <div className="space-y-6">
    {section === "oauth" && <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${id}-oauth`}>
      <h2 id={`${id}-oauth`} className="font-semibold">OAuth / OIDC</h2>
      <ProviderEndpoints />
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className="font-medium">Grant types</dt><dd className="text-muted-foreground [overflow-wrap:anywhere]">{client.grant_types?.join(", ") || "Not set"}</dd></div>
        <div><dt className="font-medium">Token authentication</dt><dd className="text-muted-foreground">{client.token_auth_method ?? "Not set"}</dd></div>
        <div><dt className="font-medium">PKCE</dt><dd className="text-muted-foreground">{client.require_pkce ? "Required" : "Not required"}</dd></div>
        <div><dt className="font-medium">Consent</dt><dd className="text-muted-foreground">{client.skip_consent ? "Skipped for this client" : "Provider policy"}</dd></div>
        <div><dt className="font-medium">User scopes</dt><dd className="text-muted-foreground">{scopes.join(", ") || "Not set"}</dd></div>
        <div><dt className="font-medium">Machine scopes</dt><dd className="text-muted-foreground">{client.machine_scopes?.join(", ") || "Not set"}</dd></div>
      </dl>
      {canEdit && Array.isArray(client.scopes) && <form key={scopes.join(" ")} className="space-y-2 border-t pt-3" onSubmit={(e) => {
        e.preventDefault(); void save({ scopes: new FormData(e.currentTarget).getAll("scope") }, { title: `Update user scopes for ${client.display_name ?? client.app}`, description: "Changes which user scopes this client can request." })
      }}>
        <fieldset disabled={locked} className="space-y-2"><legend className="text-sm font-medium">Editable user scopes</legend>
          <div className="flex flex-wrap gap-4">{["profile", "email"].map((scope) => <label key={scope} className="flex min-h-9 items-center gap-2 text-sm"><input name="scope" type="checkbox" value={scope} defaultChecked={scopes.includes(scope)} />{scope}</label>)}</div>
          <p className="rounded-md bg-muted px-3 py-2 text-sm">OpenID and offline access are read-only. Removing a scope can cause existing refresh requests to fail; issued tokens stay unchanged. New sign-ins may receive an added scope without a consent prompt.</p>
          <Button size="sm" className={touch}>Save scopes</Button>
        </fieldset>
      </form>}
    </section>}
    {section === "overview" && <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${id}-branding`}>
      <h2 id={`${id}-branding`} className="font-semibold">Branding</h2>
      <div className="flex min-w-0 items-center gap-3">{client.has_icon ? <img src={`${engineUrl(client.app)}/icon${iconRevision ? `?v=${iconRevision}` : ""}`} alt="" className="size-10 rounded object-contain" /> : <AppIcon appId={client.app} className="size-10" />}<span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{client.display_name ?? client.app}</span></div>
      {canEdit ? <><OverviewEditForm key={`${client.display_name_override}:${client.launch_url}:${client.audience}`} client={client} locked={locked} save={save} setError={setError} />
      <form className="space-y-2 border-t pt-3" onSubmit={(e) => {
        e.preventDefault(); const file = new FormData(e.currentTarget).get("icon")
        if (!(file instanceof File) || !file.size || file.size > 256*1024) { setError("Choose a PNG of at most 256 KiB."); return }
        void run(async () => { await request(Saved, client.app, {method:"PUT",body:file,headers:{"content-type":"image/png"}}, "/icon"); setIconRevision(Date.now()); toast.success("Icon updated") })
      }}><fieldset disabled={locked} className="space-y-2">
        <label className="block text-sm font-medium">App icon<Input type="file" name="icon" accept="image/png" required /></label>
        <p className="text-xs text-muted-foreground">PNG only, up to 256 × 256 pixels and 256 KiB.</p>
        <div className="flex flex-wrap gap-2"><Button size="sm" className={touch}>Upload icon</Button>{client.has_icon && <ConfirmButton mode="hold" variant="outline" size="sm" className={touch} label="Remove icon" description="You can upload a new icon afterwards." disabled={locked} onConfirm={() => run(async () => { await request(Saved,client.app,{method:"DELETE"},"/icon"); setIconRevision(Date.now()); toast.success("Icon removed") })} />}</div>
      </fieldset></form></> : <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{client.launch_url ?? "No launch link"}</p>}
    </section>}
    {section === "oauth" && <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${id}-credentials`}>
      <h2 id={`${id}-credentials`} className="font-semibold">Credentials</h2>
      <p className="text-sm text-muted-foreground">{stale ? "Rotation status could not be refreshed." : busy && !secret ? "Checking rotation status…" : rotationPending ? "Two secrets are currently valid. Update the integration before revoking the previous secret." : "No rotation in progress."}</p>
      {canEdit && secret && <div role="status" className="space-y-2 rounded-md border bg-muted p-3"><p className="text-sm font-semibold">Copy the new secret now. It won’t be shown again.</p><code className="block select-all text-xs [overflow-wrap:anywhere]">{secret}</code><div className="flex gap-2"><Button size="sm" onClick={() => void copy(secret)}>Copy secret</Button><Button size="sm" variant="outline" onClick={() => void run()}>Done</Button></div></div>}
      {canEdit && !secret && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className={touch} disabled={locked} onClick={() => client.disabled ? void save({ disabled: false }, { title: `Enable ${client.display_name ?? client.app}`, description: "Re-enables sign-ins and token requests for this client." }) : setConfirm("disable")}>{client.disabled ? "Enable client" : "Disable client"}</Button>
        <Button size="sm" variant="outline" className={touch} disabled={locked} onClick={() => setConfirm(client.rotation_pending ? "revoke" : "rotate")}>{client.rotation_pending ? "Revoke previous secret" : "Rotate secret"}</Button>
      </div>}
      {canEdit && !stale && confirm && <div role="group" aria-label="Confirm credential change" className="space-y-2 rounded-md border p-3 text-sm">
        <p>{confirm === "disable" ? "Disable new sign-ins and token requests for this client? Already-issued offline-verified tokens may remain valid until expiry." : confirm === "revoke" ? "Revoke the previous secret? Integrations still using it will stop authenticating." : "Issue a new secret? The previous secret stays active until you revoke it."}</p>
        <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => setConfirm(null)}>Cancel</Button><ConfirmButton key={confirm} mode="hold" size="sm" label="Confirm" disabled={busy} onConfirm={() => confirm === "disable" ? save({ disabled: true }, { title: `Disable ${client.display_name ?? client.app}`, description: "Disables new sign-ins and token requests for this client." }) : confirm === "rotate" ? rotate() : revoke()} /></div>
      </div>}
    </section>}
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
    <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" className={touch} disabled={busy} onClick={() => { setPending(null); setConfirmed({}) }}>Cancel</Button>
      {pending.kind === "removals"
        ? <ConfirmButton key={pending.permissions.join("\n")} mode="hold" size="sm" destructive className={touch} disabled={busy} label="Remove and save"
            description="Members lose these permissions at their next token refresh."
            onConfirm={() => { const next = { ...confirmed, confirm_removals: pending.permissions }; setConfirmed(next); return saveCustom(next) }} />
        : <Button size="sm" className={touch} disabled={busy} onClick={() => {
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
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${id}-source`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`${id}-source`} className="font-semibold">Permission source</h2>
          <p className="mt-1 text-sm text-muted-foreground">Optional. If the app serves <code className="text-xs">/.well-known/permissions.json</code>, Auth can import its permissions from it. After updating the app, refetch. Apps that don’t serve this file can use custom permissions instead.</p>
        </div>
        {canEdit && client.registry_url && !editing && <Button className={touch} disabled={busy} onClick={() => void pull()}><RefreshCw className={busy ? "animate-spin" : ""} aria-hidden="true" /> {busy ? "Fetching…" : "Fetch permissions"}</Button>}
      </div>
      <dl className="divide-y border-y text-sm">
        <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"><dt className="font-medium">Registry URL</dt><dd className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{client.registry_url ? <code className="text-xs">{client.registry_url}</code> : "Not set"}</dd></div>
        <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"><dt className="font-medium">Last fetched</dt><dd className="text-muted-foreground tabular-nums">{fetched ? fetched.toLocaleString() : "Never"}</dd></div>
        <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"><dt className="font-medium">Content hash</dt><dd className="text-muted-foreground">{client.registry_hash ? <code className="text-xs" title={client.registry_hash}>sha256:{client.registry_hash.slice(0, 12)}</code> : "—"}</dd></div>
        <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)]"><dt className="font-medium">Fetch status</dt><dd className="flex flex-wrap items-center gap-2 text-muted-foreground">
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
            ? <ConfirmButton key={`${client.registry_hash}:${diff.base_etag}:${diff.removed.join("\n")}`} mode="hold" destructive size="sm" className={touch} disabled={busy} label="Remove and apply"
                description="The reviewed permissions are removed and the staged registry version is applied." onConfirm={() => apply(diff)} />
            : <Button size="sm" className={touch} disabled={busy} onClick={() => void apply(diff)}>{diff.restores.length > 0 ? "Restore and apply" : "Apply update"}</Button>}
          <span className="text-xs text-muted-foreground">Hash {client.registry_hash ? <code>sha256:{client.registry_hash.slice(0, 12)}</code> : "unknown"}</span>
        </div>}
      </div>}
      {canEdit && (editing ? <form onSubmit={saveUrl} className="space-y-2" onChange={() => setError("")}>
        <Label htmlFor={`${id}-url`}>Registry URL</Label>
        <Input id={`${id}-url`} name="registry_url" type="url" maxLength={2048} defaultValue={client.registry_url ?? ""} placeholder="https://app.example/.well-known/permissions.json" disabled={busy} className={touch} />
        <p className="text-xs text-muted-foreground">Exactly https://&lt;host&gt;/.well-known/permissions.json. Leave blank to stop fetching.</p>
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" className={touch} disabled={busy} onClick={() => { setEditing(false); setError("") }}>Cancel</Button><Button className={touch} disabled={busy}>Save registry URL</Button></div>
      </form> : <Button variant="outline" size="sm" className={touch} disabled={busy} onClick={() => { setEditing(true); setError("") }}>{client.registry_url ? "Edit registry URL" : "Set registry URL"}</Button>)}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby={`${id}-custom`}>
      <div>
        <h2 id={`${id}-custom`} className="font-semibold">Custom permissions</h2>
        <p className="mt-1 text-sm text-muted-foreground">Added by a system administrator. Refetching or the app registering its own permissions never removes these.</p>
      </div>
      {customRows.length ? <ul aria-label="Custom permissions" className="divide-y border-y text-sm">{customRows.map((p) =>
        <li key={`${p.resource}:${p.action}`} className="flex min-h-10 items-center justify-between gap-3 py-1.5">
          <span className="min-w-0"><code className="text-xs [overflow-wrap:anywhere]">{p.resource}:{p.action}</code>{p.description && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{p.description}</span>}</span>
          {canEdit && <ConfirmButton mode="double" variant="ghost" size="sm" className={touch} disabled={busy} aria-label={`Remove ${p.resource}:${p.action}`} label="Remove" onConfirm={() => removeCustom(p.resource, p.action)} />}
        </li>)}</ul>
        : <p className="text-sm text-muted-foreground">No custom permissions.</p>}
      {canEdit && <form onSubmit={addCustom} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.3fr)_auto] md:items-end" onChange={() => setCustomError("")}>
        <div className="space-y-1"><Label htmlFor={`${id}-res`}>Resource</Label><Input id={`${id}-res`} name="resource" required maxLength={200} autoCapitalize="none" spellCheck={false} placeholder="box.firmware" disabled={busy} className={`${touch} font-mono`} /></div>
        <div className="space-y-1"><Label htmlFor={`${id}-act`}>Action</Label><Input id={`${id}-act`} name="action" required maxLength={32} autoCapitalize="none" spellCheck={false} placeholder="read" disabled={busy} className={`${touch} font-mono`} /></div>
        <div className="space-y-1"><Label htmlFor={`${id}-desc`}>Description (optional)</Label><Input id={`${id}-desc`} name="description" maxLength={200} placeholder="What this lets someone do" disabled={busy} className={touch} /></div>
        <Button variant="outline" className={touch} disabled={busy}><Plus aria-hidden="true" /> Add</Button>
      </form>}
      {canEdit && draft !== null && !pending && <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Unsaved changes.</span>
        <Button type="button" variant="outline" size="sm" className={touch} disabled={busy} onClick={() => { setDraft(null); setPending(null); setConfirmed({}); setCustomError("") }}>Discard</Button>
        <Button type="button" size="sm" className={touch} disabled={busy} onClick={() => { setConfirmed({}); void saveCustom({}) }}>Save custom permissions</Button>
      </div>}
      {confirmStep()}
      {customError && <p role="alert" className="text-sm text-destructive">{customError}</p>}
    </section>
    <section className="space-y-3" aria-labelledby={`${id}-perms`}>
      <h2 id={`${id}-perms`} className="text-[17px] font-semibold">Registered permissions · {permissions.length}</h2>
      {AsyncResult.isSuccess(catalog) ? permissions.length
        ? <ul aria-label="Registered permissions" className="flex flex-wrap gap-1.5">{permissions.map((p) => {
          const app = fromApp.has(short(p)), own = fromCustom.has(short(p))
          return <li key={p}><Badge variant="secondary" className="gap-1.5 font-mono"><span>{short(p)}</span>
            {(app || own) && <span className={`rounded-sm border bg-background px-1 font-sans text-[11px] font-semibold ${own ? "border-tone-info/50 text-tone-info" : "border-border text-foreground"}`}>{app && own ? "App + Custom" : app ? "App" : "Custom"}</span>}</Badge></li>
        })}</ul>
        : <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">No permissions registered yet.</p>
        : AsyncResult.isFailure(catalog)
          ? <LoadFailure error={null} message="Could not load registered permissions." retry={refreshCatalog} />
          : <Skeleton className="h-16 w-full" aria-label="Loading permissions" />}
    </section>
  </div>
}

function Redirects({ client, canEdit, patchApp }: { client: Client; canEdit: boolean; patchApp: PatchApp }) {
  const cache = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const id = useId()
  const values = client.redirects ?? []
  const kept = draft === null ? null : new Set(redirectLines(draft))
  const removing = kept === null ? [] : values.filter((uri) => !kept.has(uri))
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!removing.length) return submit() // removals go through the hold button only
  }
  async function submit() {
    if (!canEdit || saving || draft === null) return
    const redirects = redirectLines(draft)
    const invalid = checkRedirects(redirects)
    if (invalid) { setError(invalid); return }
    setSaving(true)
    setError("")
    const onRedirectError = (e: unknown) => setError(detailError(e, "Could not confirm the update. Check the saved redirect URIs before trying again."))
    // ConfirmUserAction refreshes the detail before calling this: do not overwrite fresh data with the captured client.
    const onRedirectSaved = () => setDraft(null)
    try {
      const applied = await patchApp({ redirects }, {
        title: `Update redirect URIs for ${client.display_name ?? client.app}`,
        description: redirects.length ? `Saves ${redirects.length} authorized redirect URI${redirects.length === 1 ? "" : "s"} for this client.` : "Clears all redirect URIs and disables redirect-based sign-in for this client.",
        onSuccess: onRedirectSaved,
        onError: onRedirectError,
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
  return <section aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`} className="text-[17px] font-semibold">Authorized redirect URIs</h2>
    <p className="mt-1 text-[13px] text-muted-foreground">Sign-in responses go only to these exact URLs.</p>
    <div className="mt-4 flex flex-col rounded-lg border max-md:contents">
      <div className="flex min-h-10 items-center justify-between gap-3 rounded-t-lg bg-muted/60 px-4 max-md:sr-only">
        <span className="text-[13px] font-semibold">Redirect URIs · {values.length}</span>
        {canEdit && draft === null && <Button variant="outline" className="hidden h-8 w-[148px] md:inline-flex pointer-coarse:h-auto pointer-coarse:min-h-11" onClick={() => { setError(""); setDraft(values.join("\n")) }}>Edit redirect URIs</Button>}
      </div>
      {canEdit && draft === null && <Button variant="outline" className="mt-4 h-11 w-full md:hidden" onClick={() => { setError(""); setDraft(values.join("\n")) }}>Edit redirect URIs</Button>}
      {canEdit && draft !== null ? <form onSubmit={save} className="space-y-3 border-t p-4 max-md:mt-3 max-md:rounded-lg max-md:border">
        <Label htmlFor={id}>Redirect URIs</Label>
        <Textarea id={id} className="min-h-24 font-mono text-xs" value={draft} disabled={saving} onChange={(event) => { setDraft(event.target.value); setError("") }} aria-invalid={!!error} aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`} />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">One exact HTTPS URL per line. An empty list turns off redirect-based sign-in for this client.</p>
        {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" className={touch} disabled={saving} onClick={() => { setDraft(null); void cache.invalidateQueries({ queryKey: [...registryKey, client.app] }) }}>Cancel</Button>{removing.length
          ? <ConfirmButton key={JSON.stringify([removing, redirectLines(draft)])} mode="hold" destructive className={touch} disabled={saving} label="Save redirects"
              description={`Removes ${removing.length} redirect URI${removing.length > 1 ? "s" : ""}. Sign-ins to ${removing.length > 1 ? "them" : "it"} stop working.`} onConfirm={submit} />
          : <Button className={touch} disabled={saving}>{saving ? "Saving…" : "Save redirects"}</Button>}</div>
      </form> : <div className="max-md:mt-3 max-md:overflow-hidden max-md:rounded-lg max-md:border">
        <div aria-hidden="true" className="flex h-10 items-center bg-muted/60 px-3 text-[13px] font-semibold md:hidden">Redirect URIs · {values.length}</div>
        {values.length ? <ul className="divide-y border-t">{values.map((uri) =>
          <li key={uri} className="flex min-h-10 items-center px-4 py-2 font-mono text-[13px] [overflow-wrap:anywhere] max-md:px-3 max-md:text-xs"><span className="min-w-0">{uri}</span></li>)}</ul>
          : <p className="border-t px-4 py-3 text-sm text-muted-foreground">No redirect URIs configured.</p>}
      </div>}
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

function Agents({ client, canEdit }: { client: Client; canEdit: boolean }) {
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
    try {
      if (editing) {
        await request(Saved, client.app, { method: "PATCH", body: JSON.stringify({ name, redirects }) }, `/agent-clients/${encodeURIComponent(editing.client_id)}`)
        setEditing(null); toast.success("Agent client saved"); void refresh()
      } else {
        const result = await request(IssuedAgent, client.app, { method: "POST", body: JSON.stringify({ name, redirects }) }, "/agent-clients")
        setIssued(result); setAdding(false); void refresh()
      }
    } catch (e) { setError({ message: appError(e, editing ? "Could not save. Check the name and redirect URIs, then try again." : "Check the name and redirect URIs, then try again.") }) }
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[620px] space-y-1">
          <h2 id={`${id}-intro`} className="text-[17px] font-semibold">Agent clients</h2>
          <p className="text-sm text-muted-foreground">Programs that act as a signed-in person in this app: CLIs, editor plugins and MCP clients. Each one is approved here. People sign in to them; they never get more than that person's roles allow.</p>
        </div>
        {canEdit && !adding && !editing && !issued && <Button className={touch} onClick={() => { setAdding(true); setRedirectDraft(""); setError(undefined) }}><Plus aria-hidden="true" /> Register agent client</Button>}
      </div>
      <div className="rounded-lg border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">Public client, PKCE required, no secret. No machine scopes or sensitive-action approval. Agent clients never use client credentials. Registration is the approval; people are not asked again unless the agent explicitly requests consent.</div>
    </section>
    {issued && <section className="max-w-[620px] space-y-4 rounded-lg border p-4" aria-labelledby={`${id}-issued`}>
      <h2 id={`${id}-issued`} className="text-[17px] font-semibold">Agent client registered</h2>
      <p className="text-sm text-muted-foreground">There is no secret to copy. Put the client ID in the agent's config; it signs people in through the browser.</p>
      <dl className="space-y-3 text-sm">
        <div><dt className="mb-1 font-medium">Name</dt><dd>{issued.name}</dd></div>
        <div><dt className="mb-1 font-medium">Client ID</dt><dd className="flex items-center gap-2 rounded-md border pl-3"><code className="min-w-0 flex-1 select-all py-2 text-xs [overflow-wrap:anywhere]">{issued.client_id}</code><Button variant="ghost" className={touch} aria-label="Copy agent client ID" onClick={() => void copy(issued.client_id)}>Copy</Button></dd></div>
      </dl>
      <div className="flex flex-wrap gap-2"><Button variant="outline" className={touch} onClick={() => setIssued(null)}>Done</Button>{canEdit && <Button variant="outline" className={touch} onClick={() => { setIssued(null); setAdding(true); setRedirectDraft("") }}>Register another</Button>}</div>
    </section>}
    {(adding || editing) && <form key={editing?.client_id ?? "new"} ref={formRef} className="max-w-[620px] space-y-5 rounded-lg border p-4" onSubmit={submit} onChange={() => setError(undefined)} aria-labelledby={`${id}-register`}>
      <h2 id={`${id}-register`} className="text-[17px] font-semibold">{editing ? `Edit ${editing.name}` : "Register agent client"}</h2>
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <div className="space-y-2"><Label htmlFor={`${id}-name`}>Name</Label><Input id={`${id}-name`} name="name" required maxLength={100} className={touch} placeholder="Noovoleum CLI" defaultValue={editing?.name ?? ""} {...described("name")} />
          <p id={`${id}-name-help`} className="text-xs text-muted-foreground">Shown to administrators in this list.</p></div>
        <div className="space-y-2"><Label>Type</Label><p className="pt-1 text-sm">Public client, PKCE required, no secret.</p></div>
        <div className="space-y-2"><Label htmlFor={`${id}-redirects`}>Redirect URIs</Label><Textarea id={`${id}-redirects`} name="redirects" required spellCheck={false} className="min-h-24 font-mono text-xs" placeholder={"http://127.0.0.1/callback\nhttp://[::1]:4321/callback"} value={redirectDraft} onChange={(event) => setRedirectDraft(event.target.value)} {...described("redirects")} />
          <p id={`${id}-redirects-help`} className="text-xs text-muted-foreground">Use http://127.0.0.1/… or http://[::1]/…; any port is allowed and everything else must match exactly. Otherwise use exact HTTPS. localhost, fragments and user info are refused.</p></div>
        <div className="space-y-1"><Label>Access</Label><p className="text-sm text-muted-foreground">User scopes only: openid, profile, email and offline_access. No machine scopes or sensitive-action approval.</p></div>
      </fieldset>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" className={touch} disabled={busy} onClick={closeForm}>Cancel</Button>{editing && removing.length
        ? <ConfirmButton key={JSON.stringify([removing, draftRedirects])} mode="hold" destructive className={touch} disabled={busy} label="Save agent client"
            description={`Removes ${removing.length} redirect URI${removing.length > 1 ? "s" : ""}. Sign-ins to ${removing.length > 1 ? "them" : "it"} stop working.`} onConfirm={save} />
        : <Button className={touch} disabled={busy}>{busy ? editing ? "Saving…" : "Registering…" : editing ? "Save agent client" : "Register agent client"}</Button>}</div>
    </form>}
    <section className="space-y-3" aria-labelledby={`${id}-list`}>
      <h2 id={`${id}-list`} className="text-[17px] font-semibold">Registered agents{agents ? ` · ${agents.length}` : ""}</h2>
      {agents === undefined ? <p role="alert" className="rounded-lg border border-destructive/40 px-4 py-6 text-sm text-destructive">Could not load agent clients. The application response did not include their state.</p>
      : agents.length ? <div className="overflow-hidden rounded-lg border">
        <div aria-hidden="true" className="hidden h-8 grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_7rem_12rem] items-center gap-3 bg-muted/60 px-4 text-xs font-semibold text-muted-foreground md:grid"><span>Name</span><span>Client ID</span><span>Redirects</span><span>Status</span><span /></div>
        <ul aria-label="Agent clients" className="divide-y border-t">
          {agents.map((agent) => <li key={agent.client_id} className="grid min-h-14 gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_7rem_12rem] md:items-center md:gap-3 md:py-2">
            <div className="min-w-0"><div className="font-medium [overflow-wrap:anywhere]">{agent.name}</div><div className="text-xs text-muted-foreground">Registered {new Date(agent.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}{agent.registered_by ? ` by ${agent.registered_by}` : ""}</div></div>
            <code className="min-w-0 truncate text-xs text-muted-foreground" title={agent.client_id}>{agent.client_id}</code>
            <div className="min-w-0 text-xs text-muted-foreground">{agent.redirects.length} redirect{agent.redirects.length === 1 ? "" : "s"}<div className="truncate font-mono" title={agent.redirects[0]}>{agent.redirects[0]}</div></div>
            <div>{agent.disabled ? <Badge variant="outline" className="bg-muted">Disabled</Badge> : <Badge variant="outline">Enabled</Badge>}</div>
            <div className="flex flex-wrap gap-2 md:justify-end">{canEdit && !agent.disabled && <><Button variant="outline" size="sm" className={touch} onClick={() => startEdit(agent)}>Edit</Button><ConfirmButton mode="type" destructive size="sm" className={touch} label="Disable…" title={`Disable ${agent.name} permanently?`} confirmText={agent.name} disabled={busy} error={disableError?.client_id === agent.client_id ? disableError.message : undefined}
              description={disableDescription} onConfirm={() => disableAgent(agent)} /></>}</div>
          </li>)}
        </ul>
      </div> : <p className="rounded-lg border px-4 py-6 text-sm text-muted-foreground">No agent clients registered yet.</p>}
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
        setStepUp({ title: `Register ${app}`, description: "Creating a client and its secret needs a confirmation code.", url: engineUrl(app),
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
    {stepUp && <ConfirmUserAction action={stepUp} close={() => { pending.current = false; setSaving(false); setStepUp(undefined) }} refresh={() => cache.invalidateQueries({ queryKey: registryKey })} />}
    <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm"><ApplicationsBack q={q} /><ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" /><span>{issued?.app ?? "Register"}</span></nav>
    {issued ? <>
      <PageHeader title="Application registered" description={issued.app} />
      <div className="max-w-[560px] space-y-5">
        <div className="rounded-lg border bg-muted/60 px-4 py-3 text-sm"><p className="font-semibold">Copy the client secret now.</p><p className="mt-1 text-muted-foreground">It won’t be shown again.</p></div>
        <dl className="space-y-4 text-sm">{([["Client ID", issued.client_id], ["Client secret", issued.client_secret]] as const).map(([label, value]) =>
          <div key={label}><dt className="mb-2 font-medium">{label}</dt><dd className="flex items-center gap-2 rounded-md border pl-3"><code className="min-w-0 flex-1 select-all py-2 text-xs [overflow-wrap:anywhere]">{value}</code><Button variant="ghost" className={touch} aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy(value)}>Copy</Button></dd></div>)}</dl>
        {appRead ? <Button asChild className={touch}><Link to={detailPath} params={{ app: issued.app }} search={{ q }}>Open client</Link></Button>
          : <Button asChild className={touch}><Link to="/applications" search={{ q }} replace>Done</Link></Button>}
      </div>
    </> : <>
      <PageHeader title="Register application" description="Create a platform-wide OAuth client." />
      <form className="max-w-[560px] space-y-5" onSubmit={submit} onChange={() => setError(undefined)}>
        <fieldset className="min-w-0 space-y-5" disabled={saving || !!uncertain}>
          <div className="space-y-2"><Label htmlFor={`${id}-app`}>App ID</Label><Input id={`${id}-app`} name="app" autoCapitalize="none" spellCheck={false} required maxLength={32} className={touch} placeholder="e.g. partner-portal" {...description("app")} />
            <p id={`${id}-app-help`} className="text-xs text-muted-foreground">2–32 characters; start with a lowercase letter.</p></div>
          <div className="space-y-2"><Label htmlFor={`${id}-audience`}>API audience</Label><Input id={`${id}-audience`} name="audience" type="url" required maxLength={2048} className={touch} placeholder="https://api.partner.example" {...description("audience")} />
            <p id={`${id}-audience-help`} className="text-xs text-muted-foreground">Use an HTTPS URL on a different origin from the issuer.</p></div>
          <div className="space-y-2"><Label htmlFor={`${id}-redirects`}>Redirect URIs (optional)</Label><Textarea id={`${id}-redirects`} name="redirects" spellCheck={false} className="min-h-20" placeholder="https://partner.example/auth/callback" {...description("redirects")} />
            <p id={`${id}-redirects-help`} className="text-xs text-muted-foreground">Exact HTTPS callback URLs, one per line.</p></div>
        </fieldset>
        {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.message}</p>}
        {uncertain && <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm"><p>Could not confirm registration. Check whether <strong>{uncertain}</strong> already exists before trying again.</p><Button variant="outline" asChild className={touch}><Link to="/applications" search={{ q: uncertain }}>Check Applications</Link></Button></div>}
        <div className="flex flex-wrap gap-2">
          {saving ? <Button variant="outline" className={touch} disabled type="button">Cancel</Button> : <Button variant="outline" asChild className={touch}><Link to="/applications" search={{ q }}>Cancel</Link></Button>}
          <Button className={touch} disabled={saving || !!uncertain}>{saving ? "Registering…" : "Register application"}</Button>
        </div>
      </form>
    </>}
  </>
}
