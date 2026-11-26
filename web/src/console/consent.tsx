// OAuth consent page (OIDC-PARITY §2.5). The provider redirects here with a signed offer; every fact shown comes from
// GET /v1/consent-context, which verifies that offer. Allow/Deny post the offer back unchanged and follow the reply.
import { useEffect, useState } from "react"
import { KeyRound, LayoutGrid, Mail, RefreshCw, TriangleAlert, User, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { FieldDescription } from "@/components/ui/field"
import { Logo } from "./logo"

type Context = {
  client: string
  redirectHost: string
  user: { name: string; email: string }
  permissions: { scope: string; title: string; detail: string }[]
}
const ICONS: Record<string, LucideIcon> = { profile: User, email: Mail, resource: LayoutGrid, offline_access: RefreshCw }
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")
/** Hosts and emails wrap at their dots and @, never mid-label (as the mockup's <wbr>s). */
const breakable = (s: string) => s.split(/(?<=[.@])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]))
const signedQuery = () => location.search.slice(1)

export function Consent() {
  const [ctx, setCtx] = useState<Context | "expired">()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    fetch(`/v1/consent-context?${signedQuery()}`, { signal: controller.signal, headers: { accept: "application/json" } }).then(async (r) => {
      if (r.status === 401) return location.replace(`/sign-in?${signedQuery()}`)
      setCtx(r.ok ? await r.json() as Context : "expired")
    }).catch(() => { if (!controller.signal.aborted) setCtx("expired") })
    return () => controller.abort()
  }, [])

  const decide = async (accept: boolean) => {
    setBusy(true)
    setError(undefined)
    try {
      const r = await fetch("/api/auth/oauth2/consent", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept, oauth_query: signedQuery() }) })
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string; message?: string; error_description?: string }
      if (r.ok && j.url) return location.assign(j.url)
      if (j.error === "invalid_signature") { setCtx("expired"); return }
      throw new Error(j.message ?? j.error_description ?? "Could not continue. Try again.")
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const notYou = async () => {
    await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {})
    location.assign(`/sign-in?${signedQuery()}`)
  }

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-6 md:p-10">
      <div className="flex w-full max-w-[440px] flex-col gap-6">
        <a href="/" className="flex items-center gap-2 self-center font-heading font-semibold">
          <Logo /> noovoleum
        </a>
        <Card className="bg-card">
          {ctx === "expired" ? <>
            <CardHeader className="text-center">
              <CardTitle className="text-xl">This request has expired</CardTitle>
              <CardDescription>Nothing was shared.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <Alert className="border-tone-warning/45 bg-tone-warning/8">
                <TriangleAlert className="text-tone-warning!" />
                <AlertDescription>Go back to the app and start signing in again. Requests last 10 minutes.</AlertDescription>
              </Alert>
              <Button variant="outline" className="w-full max-sm:h-11" onClick={() => location.assign("/")}>Back to Noovoleum</Button>
            </CardContent>
          </> : !ctx ? (
            <CardHeader className="text-center"><CardDescription aria-busy="true">Loading…</CardDescription></CardHeader>
          ) : <>
            <CardHeader className="text-center text-balance">
              <CardTitle className="text-xl">Allow {ctx.client}?</CardTitle>
              <CardDescription>It is asking to use your Noovoleum account.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="flex items-center gap-3 rounded-lg border p-3">
                <Avatar className="size-8"><AvatarFallback className="text-xs font-semibold">{initials(ctx.user.name || ctx.user.email)}</AvatarFallback></Avatar>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{ctx.user.name}</p>
                  <p className="text-xs break-words text-muted-foreground">{breakable(ctx.user.email)}</p>
                </div>
                {!busy && <button type="button" onClick={notYou} className="ml-auto inline-flex min-h-11 items-center px-1 text-sm whitespace-nowrap underline">Not you?</button>}
              </div>
              {!busy && <>
                <div>
                  <h3 className="mb-1 text-xs font-medium text-muted-foreground">It will be able to</h3>
                  <ul className="flex flex-col">
                    {ctx.permissions.map((p) => {
                      const Icon = ICONS[p.scope] ?? KeyRound
                      return (
                        <li key={p.scope} className="flex items-start gap-2.5 border-t py-2.5 first:border-t-0">
                          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                          <span className="text-sm text-pretty"><span className="block font-medium">{p.title}</span><span className="text-muted-foreground">{p.detail}</span></span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
                <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 rounded-lg bg-muted p-3 text-[13px]">
                  <dt className="text-muted-foreground">Returns to</dt><dd className="font-semibold break-words">{breakable(ctx.redirectHost)}</dd>
                  <dt className="text-muted-foreground">Registered by</dt><dd>Noovoleum platform admins</dd>
                </dl>
              </>}
              {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
              <div className="flex gap-3">
                <Button variant="outline" className="flex-1 max-sm:h-11" disabled={busy} onClick={() => decide(false)}>Deny</Button>
                <Button className="flex-1 max-sm:h-11 aria-busy:cursor-progress aria-busy:opacity-85" aria-busy={busy} onClick={() => { if (!busy) void decide(true) }}>{busy ? "Returning…" : "Allow"}</Button>
              </div>
            </CardContent>
          </>}
        </Card>
        <FieldDescription className="px-6 text-center">
          Developers: <a href="/docs">API and integration guide</a>
        </FieldDescription>
      </div>
    </div>
  )
}
