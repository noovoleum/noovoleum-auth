import { useCallback, useId, useRef, useState, type FormEvent } from "react"
import { Link, useBlocker, useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Schema } from "effect"
import { ChevronRight, Plus, Search } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader, useMe } from "../shell"

const Client = Schema.Struct({ app: Schema.String, client_id: Schema.String, audience: Schema.String,
  disabled: Schema.NullOr(Schema.Boolean), redirects: Schema.NullOr(Schema.Array(Schema.String)) })
const Clients = Schema.Struct({ items: Schema.Array(Client) })
const IssuedClient = Schema.Struct({ app: Schema.String, client_id: Schema.String, client_secret: Schema.String })
const Saved = Schema.Struct({ ok: Schema.Literal(true) })
type Client = typeof Client.Type
type IssuedClient = typeof IssuedClient.Type
const registryKey = ["oauth-applications"] as const
const engineUrl = (app?: string) => `/v1/engine/apps${app ? `/${encodeURIComponent(app)}` : ""}`
const detailPath = "/applications/clients/$app" as const
const redirectsPath = "/applications/clients/$app/redirects" as const
const touch = "max-md:h-11 pointer-coarse:h-11"
const grid = "grid grid-cols-[minmax(0,1fr)_1.25rem] items-center gap-x-3 px-4 md:grid-cols-[minmax(0,236fr)_minmax(0,300fr)_minmax(0,232fr)_1.5rem]"

class AppRequestError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`Applications request failed (${status})`) }
}

async function request<A>(schema: Schema.Decoder<A>, app?: string, options?: RequestInit): Promise<A> {
  const res = await fetch(engineUrl(app), { ...options, cache: "no-store", redirect: "error", headers: {
    accept: "application/json", ...(options?.body === undefined ? {} : { "content-type": "application/json" }),
  } })
  if (!res.ok) {
    const problem = await res.json().catch(() => null) as { code?: string } | null
    throw new AppRequestError(res.status, problem?.code ?? "")
  }
  return Schema.decodeUnknownSync(schema)(await res.json())
}

const appError = (e: unknown, fallback: string) => e instanceof AppRequestError && (e.status === 401 || e.status === 403)
  ? "You no longer have permission for this action."
  : fallback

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
  // ponytail: the existing API returns the whole registry; move filtering to the server if it becomes paged.
  const items = query.data?.items.filter((a) => a.app.toLowerCase().includes(needle) || a.client_id.toLowerCase().includes(needle))
  return <>
    <PageHeader title="Applications" description="Find and manage OAuth clients."
      actions={appManage ? <Button asChild className={`${touch} max-md:w-full`}><Link to="/applications/register" search={{ q }}><Plus /> Register application</Link></Button> : null} />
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
              <Link to={detailPath} params={{ app: a.app }} search={{ q }} aria-label={a.app}
                className={`${grid} min-h-14 py-2 text-[13px] outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-10 md:py-0`}>
                <span className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="font-semibold [overflow-wrap:anywhere]">{a.app}</span>
                  {a.disabled && <Badge variant="outline" className="h-5 bg-muted text-[11px]">Disabled</Badge>}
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
        </div> : <p className="rounded-lg border px-4 py-6 text-sm text-muted-foreground">{query.data?.items.length ? "No matching applications." : "No applications registered yet."}</p>}
    </>}
  </>
}

function ApplicationsBack({ q }: { q: string }) {
  return <Link to="/applications" search={{ q }} className="rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground">Applications</Link>
}

export function ClientPage({ app, q, redirects }: { app: string; q: string; redirects?: boolean }) {
  const { appRead, appManage } = useMe()
  const query = useQuery({ queryKey: [...registryKey, app], queryFn: ({ signal }) => request(Client, app, { signal }), enabled: appRead === true, retry: false, staleTime: 0 })
  if (!appRead) return <p role="alert" className="text-sm">You don’t have permission to view applications.</p>
  if (query.isPending) return <Skeleton className="h-40 w-full" aria-label="Loading application" />
  if (query.isError) return <LoadFailure error={query.error} message="Could not load this application." retry={() => void query.refetch()} />
  const client = query.data
  const tab = "-mb-px inline-flex min-h-11 items-center border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
  return <>
    <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm"><ApplicationsBack q={q} /><ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="min-w-0 truncate">{client.app}</span></nav>
    <PageHeader title={client.app} description="OAuth client" />
    <nav aria-label="Application sections" className="flex gap-6 border-b">
      <Link to={detailPath} params={{ app }} search={{ q }} activeOptions={{ exact: true }} className={tab}>Client details</Link>
      <Link to={redirectsPath} params={{ app }} search={{ q }} activeOptions={{ exact: true }} className={tab}>Redirect URIs</Link>
    </nav>
    {redirects ? <Redirects key={app} client={client} canEdit={appManage === true} /> :
      <dl className="divide-y border-y text-sm">
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-center">
          <dt className="font-medium">Client ID</dt><dd className="flex min-w-0 items-center justify-between gap-2"><code className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{client.client_id}</code><Button variant="outline" size="sm" className={touch} aria-label="Copy client ID" onClick={() => void copy(client.client_id)}>Copy</Button></dd>
        </div>
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]"><dt className="font-medium">API audience</dt><dd className="text-muted-foreground [overflow-wrap:anywhere]">{client.audience}</dd></div>
        <div className="grid gap-2 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]"><dt className="font-medium">Status</dt><dd className="text-muted-foreground">{client.disabled ? "Disabled" : "Enabled"}</dd></div>
      </dl>}
  </>
}

const redirectLines = (field: FormDataEntryValue | null) => String(field ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
const httpsUrl = (value: string) => {
  try { const url = new URL(value); return value.length <= 2048 && url.protocol === "https:" && !url.username && !url.password && !value.includes("#") && !/\s|\\/.test(value) }
  catch { return false }
}
const checkRedirects = (uris: string[]) => uris.length > 32 ? "Enter at most 32 redirect URIs." : uris.some((uri) => !httpsUrl(uri))
  ? "Use exact HTTPS URLs without credentials or fragments, one per line." : undefined

function Redirects({ client, canEdit }: { client: Client; canEdit: boolean }) {
  const cache = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const id = useId()
  const values = client.redirects ?? []
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit || saving || draft === null) return
    const redirects = redirectLines(draft)
    const invalid = checkRedirects(redirects)
    if (invalid) { setError(invalid); return }
    setSaving(true)
    setError("")
    try {
      await request(Saved, client.app, { method: "PATCH", body: JSON.stringify({ redirects }) })
      cache.setQueryData([...registryKey, client.app], { ...client, redirects: [...new Set(redirects)] })
      void cache.invalidateQueries({ queryKey: registryKey })
      setDraft(null)
    } catch (e) { setError(appError(e, "Could not confirm the update. Check the saved redirect URIs before trying again.")) }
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
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" className={touch} disabled={saving} onClick={() => { setDraft(null); void cache.invalidateQueries({ queryKey: [...registryKey, client.app] }) }}>Cancel</Button><Button className={touch} disabled={saving}>{saving ? "Saving…" : "Save redirects"}</Button></div>
      </form> : <div className="max-md:mt-3 max-md:overflow-hidden max-md:rounded-lg max-md:border">
        <div aria-hidden="true" className="flex h-10 items-center bg-muted/60 px-3 text-[13px] font-semibold md:hidden">Redirect URIs · {values.length}</div>
        {values.length ? <ul className="divide-y border-t">{values.map((uri) =>
          <li key={uri} className="flex min-h-10 items-center px-4 py-2 font-mono text-[13px] [overflow-wrap:anywhere] max-md:px-3 max-md:text-xs"><span className="min-w-0">{uri}</span></li>)}</ul>
          : <p className="border-t px-4 py-3 text-sm text-muted-foreground">No redirect URIs configured.</p>}
      </div>}
    </div>
  </section>
}

export function RegisterApplication({ q }: { q: string }) {
  const { appRead, appManage } = useMe()
  const cache = useQueryClient()
  const id = useId()
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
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
    try {
      const result = await request(IssuedClient, app, { method: "POST", body: JSON.stringify({ audience, redirects }) })
      if (result.app !== app || !result.client_id || !result.client_secret) throw new Error("Invalid registration response")
      setIssued(result)
      void cache.invalidateQueries({ queryKey: registryKey })
    } catch (e) {
      if (e instanceof AppRequestError && [400, 401, 403, 409].includes(e.status)) {
        if (e.code === "invalid_audience") setError({ field: "audience", message: "Use an API audience on a different origin from the issuer." })
        else setError({ message: appError(e, e.code === "resource_disabled" ? "This API resource is disabled." : e.status === 409 ? "An application already uses this app ID or API audience." : "Check the app ID, audience and redirect URIs.") })
      } else {
        setUncertain(app)
        void cache.invalidateQueries({ queryKey: registryKey })
      }
    } finally { pending.current = false; setSaving(false) }
  }
  const description = (field: "app" | "audience" | "redirects") => ({
    "aria-invalid": error?.field === field,
    "aria-describedby": `${id}-${field}-help${error?.field === field ? ` ${id}-error` : ""}`,
  })
  return <>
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
