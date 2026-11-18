// Mock Noovoleum services. The browser only talks to the app's own BFF (/apps/:app/api/*) with an HttpOnly cookie;
// tokens never reach JS. Data via Effect atoms; a 401 means "go through /login" (silent if noovoleum-auth still has a session).
import { useEffect, useState } from "react"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Atom, AsyncResult } from "effect/reactivity"
import { Effect, Schema } from "effect"
import { ArrowRight, Boxes, ChartLine, LogOut, Radio, RefreshCw, Truck, UsersRound } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { AppSwitcher, Logo, ThemeToggle, TopBar, TopBarBrand } from "@noovoleum/ui"
import type { SwitcherApp } from "@noovoleum/ui"

class HttpError extends Schema.TaggedError<HttpError>()("HttpError", { status: Schema.Number, body: Schema.Unknown }) {}

const call = <A,>(path: string, body?: unknown) =>
  Effect.tryPromise({
    try: async () => {
      const r = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin",
        headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new HttpError({ status: r.status, body: j })
      return j as A
    },
    catch: (e) => (e instanceof HttpError ? e : new HttpError({ status: 0, body: String(e) })),
  })

type AppMeta = { title: string; tag: string; color: string; resource: string; actions: { permission: string; label: string }[]; permissions: Record<string, string[]> }
type Org = { id: string; slug: string; name: string; scope: string; roles: string[]; permissions: string[] }
type SessionView = { app: string; user: { email: string; name: string }; orgs: Org[]; token: { aud: string; azp?: string; iat: number; exp: number; sub: string }; refreshes: number; lastRefreshAt: string }

const catalogAtom = Atom.make(call<Record<string, AppMeta>>("/apps/_catalog"))
const sessionAtom = Atom.family((app: string) => Atom.make(call<SessionView>(`/apps/${app}/api/session`)))
const dataAtom = Atom.family((key: string) => {
  const [app, org] = key.split("|")
  return Atom.make(call<{ columns: string[]; rows: string[][] }>(`/apps/${app}/api/data?org=${org}`))
})

const icons: Record<string, typeof Boxes> = { nexus: Radio, warden: Truck, wellspring: ChartLine, ucoapp: UsersRound }
const appFromPath = () => location.pathname.split("/")[2] ?? ""

export function App() {
  const app = appFromPath()
  return app ? <Service app={app} /> : <Landing />
}

function Landing() {
  const catalog = useAtomValue(catalogAtom)
  return (
    <div className="min-h-svh bg-muted/30 dark:bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-4">
          <Logo className="size-8" />
          <div className="flex-1"><div className="font-heading font-semibold">Noovoleum services</div><div className="text-xs text-muted-foreground">Demo apps, each a separate OIDC client of noovoleum-auth</div></div>
          <Button variant="outline" asChild><a href="/">Auth console</a></Button>
          <Button variant="ghost" asChild><a href="/docs">API docs</a></Button>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-6 px-6 py-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {AsyncResult.builder(catalog)
            .onInitial(() => [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />))
            .onError(() => <Alert variant="destructive"><AlertTitle>Catalog unavailable</AlertTitle></Alert>)
            .onSuccess((c) => Object.entries(c).map(([k, a]) => {
              const Icon = icons[k] ?? Boxes
              return (
                <Card key={k} className="group gap-3 transition-colors hover:border-foreground/20">
                  <CardHeader>
                    <div className="flex items-center gap-2"><span className="grid size-8 place-items-center rounded-lg border bg-muted/50"><Icon className="size-4" /></span><CardTitle>{a.title}</CardTitle></div>
                    <CardDescription>{a.tag}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-wrap gap-1">
                    <p className="font-mono text-xs leading-5 text-muted-foreground">{Object.entries(a.permissions).flatMap(([r, as]) => as.map((x) => `${r}.${x}`)).join("  ·  ")}</p>
                  </CardContent>
                  <CardFooter className="mt-auto">
                    <Button asChild className="w-full" variant="outline"><a href={`/apps/${k}/`}>Open <ArrowRight className="transition-transform group-hover:translate-x-0.5" /></a></Button>
                  </CardFooter>
                </Card>
              )
            }))
            .render()}
        </div>
        <Card>
          <CardHeader><CardTitle>Demo accounts</CardTitle><CardDescription>One password for all, shared privately.</CardDescription></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead className="pl-6">Account</TableHead><TableHead>Org · role</TableHead><TableHead className="pr-6">Try</TableHead></TableRow></TableHeader>
              <TableBody>
                {[
                  ["admin@noovoleum.test", "Noovoleum platform admin", "Raise Nusantara's ceiling; read the audit log"],
                  ["owner@nusantara.test", "Nusantara · owner", "Edit site_manager in Roles, then refresh the token in Nexus"],
                  ["staff@nusantara.test", "Nusantara · site_manager", "Nexus: see boxes, open doors, cannot push firmware"],
                  ["owner@bangchak.test", "Bangchak · owner", "Only Bangchak data; narrower ceiling"],
                ].map(([a, b, c]) => (
                  <TableRow key={a}><TableCell className="pl-6 font-mono text-sm">{a}</TableCell><TableCell>{b}</TableCell><TableCell className="pr-6 text-muted-foreground">{c}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </main>
    </div>
  )
}

function Service({ app }: { app: string }) {
  const catalog = useAtomValue(catalogAtom)
  const session = useAtomValue(sessionAtom(app))
  const meta = AsyncResult.isSuccess(catalog) ? catalog.value[app] : undefined
  const all = AsyncResult.isSuccess(catalog) ? catalog.value : {}
  useEffect(() => {
    if (AsyncResult.isFailure(session)) {
      const e = AsyncResult.builder(session).onError((x) => x).orNull()
      if (e?.status === 401) location.href = `/apps/${app}/login`
    }
  }, [session, app])
  return AsyncResult.builder(session)
    .onInitial(() => <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">Signing in through noovoleum-auth…</div>)
    .onError((e) => <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">{e.status === 401 ? "Redirecting to sign-in…" : `Error ${e.status}`}</div>)
    .onSuccess((s) => (meta ? <ServiceView app={app} meta={meta} s={s} catalog={all} /> : null))
    .render()
}

function ServiceView({ app, meta, s, catalog }: { app: string; meta: AppMeta; s: SessionView; catalog: Record<string, AppMeta> }) {
  const [org, setOrg] = useState(s.orgs[0]?.slug ?? "")
  const refreshSession = useAtomRefresh(sessionAtom(app))
  const current = s.orgs.find((o) => o.slug === org && o.scope === "org")
  const perms = new Set(current?.permissions ?? [])
  const can = (p: string) => perms.has(`${app}:${p}`)
  const Icon = icons[app] ?? Boxes
  const switcherApps: SwitcherApp[] = Object.entries(catalog).map(([k, a]) => {
    const AppIcon = icons[k] ?? Boxes
    return { id: k, title: a.title, description: a.tag, href: `/apps/${k}/`, icon: <AppIcon /> }
  })

  const doRefresh = () => Effect.runPromise(call(`/apps/${app}/api/refresh`, {}))
    .then(() => { refreshSession(); toast.success("New access token from noovoleum-auth (refresh token rotated).") })
    .catch(() => (location.href = `/apps/${app}/login`))
  const signOut = () => Effect.runPromise(call<{ redirect: string }>(`/apps/${app}/api/logout`, {})).then((r) => (location.href = r.redirect))

  return (
    <div className="min-h-svh bg-muted/30 dark:bg-background">
      <TopBar>
        <TopBarBrand icon={<span className="grid size-9 place-items-center rounded-lg border bg-muted/50"><Icon className="size-4" /></span>}
          title={meta.title} subtitle={`${meta.tag} · mock service`} />
        <Select value={org} onValueChange={setOrg}>
          <SelectTrigger className="w-56" aria-label="Organisation"><SelectValue /></SelectTrigger>
          <SelectContent>{s.orgs.filter((o) => o.scope === "org").map((o) => <SelectItem key={o.slug} value={o.slug}>{o.name} · {o.roles.join(", ")}</SelectItem>)}</SelectContent>
        </Select>
        <span className="hidden text-sm text-muted-foreground md:inline">{s.user.email}</span>
        <AppSwitcher apps={switcherApps} current={app} footer={<a className="hover:text-foreground" href="/apps/">All apps</a>} />
        <ThemeToggle />
        <Button variant="outline" size="sm" onClick={signOut}><LogOut /> Sign out</Button>
      </TopBar>
      <main className="mx-auto grid max-w-7xl gap-6 px-6 py-6 lg:grid-cols-[1fr_380px]">
        <DataCard app={app} meta={meta} org={org} can={can} />
        <TokenCard app={app} meta={meta} s={s} current={current} onRefresh={doRefresh} />
      </main>
    </div>
  )
}

function DataCard({ app, meta, org, can }: { app: string; meta: AppMeta; org: string; can: (p: string) => boolean }) {
  const data = useAtomValue(dataAtom(`${app}|${org}`))
  const act = (permission: string, id: string, label: string) =>
    Effect.runPromise(call<{ message: string }>(`/apps/${app}/api/action`, { org, permission, id }))
      .then((r) => toast.success(r.message))
      .catch((e: HttpError) => toast.error(`${label} refused (${e.status})`, { description: (e.body as { message?: string }).message }))
  return (
    <Card className="h-fit gap-0 py-0">
      <CardHeader className="border-b py-4">
        <CardTitle className="capitalize">{meta.resource === "box" ? "boxes" : `${meta.resource}s`}</CardTitle>
        <CardDescription>Data scoped to the selected organisation. Greyed actions still call the server, which refuses them: the UI only hints.</CardDescription>
      </CardHeader>
      {AsyncResult.builder(data)
        .onInitial(() => <div className="p-6"><Skeleton className="h-32" /></div>)
        .onError((e) => (
          <div className="p-6"><Alert variant="destructive"><AlertTitle>403 from {meta.title}</AlertTitle>
            <AlertDescription>{(e.body as { message?: string }).message ?? `HTTP ${e.status}`}</AlertDescription></Alert></div>
        ))
        .onSuccess((d) => (
          <Table>
            <TableHeader><TableRow>{d.columns.map((c, i) => <TableHead key={c} className={cn(i === 0 && "pl-6")}>{c}</TableHead>)}<TableHead className="pr-6 text-right">Actions</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.rows.map((r) => (
                <TableRow key={r[0]}>
                  {r.map((v, i) => (
                    <TableCell key={i} className={cn(i === 0 && "pl-6 font-mono", "tabular-nums")}>
                      {d.columns[i] === "Status" || d.columns[i] === "State"
                        ? <Badge variant={/online|done/.test(v) ? "secondary" : "outline"} className={cn(/online|done/.test(v) && "border-positive/30 bg-positive/10 text-positive", /offline|full/.test(v) && "border-destructive/40 text-destructive")}>{v}</Badge>
                        : v}
                    </TableCell>
                  ))}
                  <TableCell className="pr-6 text-right">
                    <div className="flex justify-end gap-1.5">
                      {meta.actions.map((a) => (
                        <Tooltip key={a.permission}>
                          <TooltipTrigger asChild>
                            <Button size="sm" variant={can(a.permission) ? "outline" : "ghost"} className={cn("h-7", !can(a.permission) && "text-muted-foreground/70")}
                              onClick={() => act(a.permission, r[0]!, a.label)}>{a.label}</Button>
                          </TooltipTrigger>
                          <TooltipContent className="font-mono">{app}:{a.permission}{can(a.permission) ? "" : " (missing)"}</TooltipContent>
                        </Tooltip>
                      ))}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ))
        .render()}
    </Card>
  )
}

function TokenCard({ app, meta, s, current, onRefresh }: { app: string; meta: AppMeta; s: SessionView; current?: Org; onRefresh: () => void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, Math.round(s.token.exp - now / 1000))
  const total = Math.max(1, s.token.exp - s.token.iat)
  const all = Object.entries(meta.permissions).flatMap(([r, as]) => as.map((a) => `${app}:${r}:${a}`))
  return (
    <Card className="h-fit gap-4">
      <CardHeader>
        <CardTitle>Access token</CardTitle>
        <CardDescription>What {meta.title} received from noovoleum-auth for <b className="text-foreground">{current?.name}</b> ({current?.roles.join(", ")}).</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div>
          <div className="mb-1 flex justify-between text-xs"><span className="text-muted-foreground">Expires in</span><span className="font-mono tabular-nums">{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} · {Math.round((left / total) * 100)}%</span></div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear" style={{ width: `${(left / total) * 100}%` }} /></div>
          <p className="mt-1 text-xs text-muted-foreground">The BFF refreshes when under 60 s are left. Refreshes this session: <b className="tabular-nums">{s.refreshes}</b></p>
        </div>
        <div className="flex flex-wrap gap-1">
          {all.map((p) => (
            <Badge key={p} variant={current?.permissions.includes(p) ? "secondary" : "outline"}
              className={cn("font-mono text-[11px]", !current?.permissions.includes(p) && "text-muted-foreground line-through")}>{p.slice(app.length + 1)}</Badge>
          ))}
        </div>
        <Button variant="outline" onClick={onRefresh}><RefreshCw /> Refresh token now</Button>
        <p className="text-xs text-muted-foreground">Change roles in the <a className="text-primary underline-offset-4 hover:underline" href="/" target="_blank" rel="noreferrer">auth console</a>, then refresh here.</p>
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Decoded claims</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">{JSON.stringify({ ...s.token, email: s.user.email, orgs: s.orgs }, null, 2)}</pre>
        </details>
      </CardContent>
    </Card>
  )
}
