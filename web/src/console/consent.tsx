// OAuth consent page (OIDC-PARITY §2.5). The provider redirects here with a signed offer; every fact shown comes from
// GET /v1/consent-context, which verifies that offer. Allow/Deny post the offer back unchanged and follow the reply.
import { useCallback, useEffect, useRef, useState } from "react"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { KeyRound, LayoutGrid, Mail, RefreshCw, TriangleAlert, User, type LucideIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { FieldDescription } from "@/components/ui/field"
import { DialogFooter } from "@/components/ui/dialog"
import { Logo } from "./logo"
import { cn } from "@/lib/utils"
import { meAtom } from "./data"
import { ApiError, json } from "./directory-data"
import { MeContext } from "./shell"
import { needsStrong } from "../../../shared/step-up.ts"
import { ConfirmIdentity, type Proof } from "./pages/access"
import { plain } from "./pages/proposals"
import { GrantPicker, type Grant } from "./components/grant-picker"

type Context = {
  client: string
  redirectHost: string
  user: { name: string; email: string }
  /** The account the facts were read for; sent back so a decision never applies to a different account. */
  binding: string
  permissions: { scope: string; title: string; detail: string }[]
  /** An MCP client: the person picks what to grant, and Allow asks for one confirmation first (the server refuses the code
   *  without it). "admin" reaches Auth's own tools, "app" the person's apps; never both. */
  kind?: "admin" | "app"
  grants?: Grant[]
  /** What the person does not hold, for showing only, and the permissions the agent asked for, held or not. */
  lacking?: Grant[]
  asked?: string[]
  /** Apps with an action that would ask, but this person chose that it runs. */
  unasked?: string[]
  /** App agents: the last day it can stay connected. */
  until?: string
}
const ICONS: Record<string, LucideIcon> = { profile: User, email: Mail, resource: LayoutGrid, offline_access: RefreshCw }
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join("")
/** Only the program on the person's own machine can be there; the server takes no other plain-http address. */
const LOOPBACK = /^(127\.0\.0\.1|\[::1\])(:\d+)?$/
/** Hosts and emails wrap at their dots and @, never mid-label (as the mockup's <wbr>s). */
const breakable = (s: string) => s.split(/(?<=[.@])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]))
const signedQuery = () => location.search.slice(1)
/** The navigation sink takes an absolute http(s) callback or a same-origin provider continuation ("/sign-in?…"); anything
 *  else (other schemes, "//host", malformed) is the error state, never a navigation. */
const navigable = (u: unknown) => {
  if (typeof u !== "string" || u.startsWith("//") || u.startsWith("/\\")) return null
  try {
    const t = new URL(u, location.origin) // one parse (no URL.canParse: older Safari/Firefox in the build target lack it)
    if (u.startsWith("/")) return t.origin === location.origin ? t.href : null
    // Absolute only: input that resolves differently with and without a base (e.g. "https:host") is ambiguous, refused.
    return ["https:", "http:"].includes(t.protocol) && new URL(u).href === t.href ? t.href : null
  } catch { return null }
}
const TITLE = "text-xl leading-none font-semibold outline-none"

/** Step two for an MCP client, once the server asked (Allow went out first with no proof, CONSOLE §3); one that gets a permission of the strong kind takes no PIN. The proof is sent
 *  with the signed request, then `onConfirmed` allows it. `onStale`: the account or the request changed since the page was read, so no proof can succeed here. */
function ConfirmConnection({ binding, permissions, busy, onBack, onStale, onConfirmed }: { binding: string; permissions: string[]; busy: boolean; onBack: () => void; onStale: () => void; onConfirmed: () => void }) {
  const me = useAtomValue(meAtom), refreshMe = useAtomRefresh(meAtom)
  const [sending, setSending] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const stale = () => { refreshMe(); onStale() }
  const send = async (proof: Proof) => {
    if (sending || busy) return
    setSending(true); setError("")
    try {
      await json("/v1/mcp/connections", { method: "POST", headers: { "x-noov-consent-user": binding }, body: JSON.stringify({ oauth_query: signedQuery(), permissions, ...proof }) })
      onConfirmed()
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.code === "account_changed" || e.code === "invalid_signature")) return stale()
      setAttempt((n) => n + 1); setError(e instanceof Error ? e.message : "Could not confirm. Try again.")
    } finally { setSending(false) }
  }
  return <CardContent className="flex flex-col gap-5">
    {AsyncResult.isSuccess(me) ? <MeContext.Provider value={me.value}>
      <ConfirmIdentity busy={sending || busy} error={error} setError={setError} attempt={attempt} onProof={(p) => void send(p)} onCancel={onBack} onSignedOut={stale} cancel="Back" submit="Allow" strong={needsStrong(permissions)} />
    </MeContext.Provider> : AsyncResult.isFailure(me) ? <>
      <p role="alert" className="text-center text-sm text-destructive">Could not load your account.</p>
      <DialogFooter><Button variant="outline" onClick={onStale}>Back</Button><Button disabled={me.waiting} onClick={refreshMe}>Try again</Button></DialogFooter>
    </> : <p aria-busy="true" className="text-center text-sm text-muted-foreground">Loading…</p>}
  </CardContent>
}

export function Consent() {
  const [ctx, setCtx] = useState<Context | "expired">()
  const [busy, setBusy] = useState<"allow" | "deny" | "sign-out">()
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const [granted, setGranted] = useState<ReadonlySet<string>>(new Set())
  const title = useRef<HTMLHeadingElement>(null)
  // One in-flight guard for Allow, Deny and Not you? (a ref, so two clicks before a re-render still send one request).
  const inflight = useRef(false)
  const begin = (b: "allow" | "deny" | "sign-out") => {
    if (inflight.current) return false
    inflight.current = true
    setBusy(b)
    setError(undefined)
    return true
  }
  const end = () => { inflight.current = false; setBusy(undefined) }
  const load = useCallback((signal?: AbortSignal) => {
    fetch(`/v1/consent-context?${signedQuery()}`, { signal, headers: { accept: "application/json" } }).then(async (r) => {
      if (r.status === 401) return location.replace(`/sign-in?${signedQuery()}`)
      const next = r.ok ? await r.json() as Context : "expired"
      // Ticked from the start: what the agent asked for and this person holds.
      const held = next === "expired" ? [] : next.grants?.flatMap((g) => g.resources.flatMap((x) => x.actions.map((a) => a.permission))) ?? []
      setGranted(new Set(next === "expired" ? [] : next.asked?.filter((p) => held.includes(p))))
      setCtx(next)
    }).catch(() => { if (!signal?.aborted) setCtx("expired") })
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])
  // Every state change (loaded, expired, reloaded for another account) moves focus to the new heading.
  useEffect(() => { title.current?.focus() }, [ctx, confirming])

  /** Reads the offer again: for the account signed in now, or as expired, or through sign-in. */
  const startOver = () => { setCtx(undefined); setConfirming(false); load() }
  const decide = async (accept: boolean) => {
    if (!ctx || ctx === "expired" || !begin(accept ? "allow" : "deny")) return
    try {
      const r = await fetch("/api/auth/oauth2/consent", { method: "POST",
        headers: { "content-type": "application/json", "x-noov-consent-user": ctx.binding },
        body: JSON.stringify({ accept, oauth_query: signedQuery() }) })
      if (r.status === 401) return location.replace(`/sign-in?${signedQuery()}`) // signed out in another tab: sign in again, same offer
      const j = (await r.json().catch(() => ({}))) as { url?: unknown; error?: string; message?: string; error_description?: string }
      const next = r.ok ? navigable(j.url) : null
      if (next) return location.assign(next)
      if (j.error === "invalid_signature") { setCtx("expired"); end(); return }
      if (j.error === "account_changed") {
        // The signed-in account changed in another tab: show who is signed in now and ask again.
        end()
        return startOver()
      }
      throw new Error(j.message ?? j.error_description ?? "Could not continue. Try again.")
    } catch (e) {
      end()
      setError((e as Error).message)
    }
  }
  /** Allow for an agent: the connection is confirmed first, with no proof. A confirmation from the last ten minutes is enough; otherwise the
   *  server asks and step two shows. Then the offer is allowed like any other. */
  const allowAgent = async () => {
    if (!ctx || ctx === "expired" || !begin("allow")) return
    try {
      await json("/v1/mcp/connections", { method: "POST", headers: { "x-noov-consent-user": ctx.binding }, body: JSON.stringify({ oauth_query: signedQuery(), permissions: [...granted] }) })
    } catch (e) {
      end()
      // Signed out, another account, or an offer that is no longer valid: read the offer again, as for the decision itself.
      if (e instanceof ApiError && (e.status === 401 || e.code === "account_changed" || e.code === "invalid_signature")) return startOver()
      if (e instanceof ApiError && e.code === "step_up_required") { setConfirming(true); return }
      setError(e instanceof Error ? e.message : "Could not confirm. Try again.")
      return
    }
    end()
    await decide(true)
  }
  const notYou = async () => {
    if (!begin("sign-out")) return
    const r = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null)
    if (r?.ok) return location.assign(`/sign-in?${signedQuery()}`)
    end()
    setError("Could not sign out. Try again.")
  }

  const facts = ctx === "expired" ? undefined : ctx, deciding = busy === "allow" || busy === "deny"
  const account = facts && <div className="rounded-lg border p-3">
    <div className="flex items-center gap-3">
      <Avatar className="size-8"><AvatarFallback className="text-xs font-semibold">{initials(facts.user.name || facts.user.email)}</AvatarFallback></Avatar>
      <p className="min-w-0 text-sm font-semibold break-words">{facts.user.name}</p>
      {!deciding && <button type="button" onClick={notYou} disabled={!!busy}
        className="ml-auto inline-flex min-h-11 items-center px-1 text-sm whitespace-nowrap underline disabled:opacity-50">Not you?</button>}
    </div>
    <p className="mt-1 text-xs break-words text-muted-foreground">{breakable(facts.user.email)}</p>
  </div>
  const unasked = facts?.grants?.filter((g) => facts.unasked?.includes(g.app)).map((g) => plain(g.name)) ?? []
  const unchosen = !!facts?.grants && !granted.size
  const decision = <>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {unchosen && <p id="choose-first" className="text-[13px] text-muted-foreground">Choose access for at least one app</p>}
    <div className="flex gap-3">
      <Button variant="outline" className="flex-1 max-sm:h-11" disabled={!!busy} onClick={() => decide(false)}>Deny</Button>
      <Button className="flex-1 max-sm:h-11 aria-busy:cursor-progress aria-busy:opacity-85" aria-busy={busy === "allow"} aria-describedby={unchosen ? "choose-first" : undefined}
        disabled={busy === "deny" || busy === "sign-out" || unchosen} onClick={() => facts?.grants ? void allowAgent() : void decide(true)}>{busy === "allow" ? "Returning…" : "Allow"}</Button>
    </div>
  </>

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-6 md:p-10">
      <div className={cn("flex w-full max-w-[440px] flex-col gap-6", facts?.grants && !confirming && "md:max-w-5xl")}>
        <a href="/" className="flex items-center gap-2 self-center font-heading font-semibold">
          <Logo /> noovoleum
        </a>
        <Card className={cn("bg-card", facts?.grants && !confirming && "gap-0 py-0")}>
          {ctx === "expired" ? <>
            <CardHeader className="text-center">
              <h1 ref={title} tabIndex={-1} className={TITLE}>This request has expired</h1>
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
          ) : confirming ? <>
            <CardHeader className="text-center"><h1 ref={title} tabIndex={-1} className={TITLE}>Allow {ctx.client}</h1></CardHeader>
            <ConfirmConnection binding={ctx.binding} permissions={[...granted]} busy={!!busy} onBack={() => setConfirming(false)} onStale={startOver} onConfirmed={() => void decide(true)} />
            {error && <CardContent><Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert></CardContent>}
          </> : ctx.grants ? (
            // Read in this order on a phone; on a wide screen the list gets the right side, and the buttons stay with who is asking.
            <div className="md:grid md:grid-cols-[18rem_minmax(0,1fr)] md:grid-rows-[auto_1fr]">
              <div className="flex min-w-0 flex-col gap-4 p-4 md:p-6">
                <div>
                  <h1 ref={title} tabIndex={-1} className="text-xl leading-tight font-semibold text-balance outline-none">{ctx.kind === "admin" ? `Allow ${ctx.client} to manage Noovoleum Auth?` : `Allow ${ctx.client} to use your apps?`}</h1>
                  <CardDescription className="mt-1.5">Acts as you.</CardDescription>
                </div>
                {account}
                {LOOPBACK.test(ctx.redirectHost)
                  ? <p className="text-[13px] font-semibold">Returns to this computer <span className="block text-xs font-normal text-muted-foreground">{ctx.redirectHost}</span></p>
                  : <p className="text-[13px] text-muted-foreground">Returns to <span className="font-semibold break-words text-foreground">{breakable(ctx.redirectHost)}</span></p>}
              </div>
              <div className="flex min-w-0 flex-col gap-3 border-y bg-muted/40 p-4 md:col-start-2 md:row-span-2 md:row-start-1 md:rounded-r-lg md:border-y-0 md:border-l md:p-6">
                <h2 className="text-sm font-semibold">Choose what it can use</h2>
                <GrantPicker grants={ctx.grants} lacking={ctx.lacking ?? []} asked={new Set(ctx.asked)} selected={granted} onChange={setGranted} />
                <p className="text-[13px] text-pretty text-muted-foreground">{ctx.kind === "admin" ? "It can’t delete apps or remove people." : `Changes that can’t be undone always ask you first.${unasked.length ? ` Some others in ${unasked.join(", ")} run without asking, because you chose so.` : ""}`}<br />
                  {ctx.until ? `Stays connected after you sign out, until ${new Date(ctx.until).toLocaleDateString(undefined, { day: "numeric", month: "long" })} at the latest. Disconnect it any time in Account › Devices.`
                    : "Stays connected until you sign out here or disconnect it in Account › Devices."}</p>
              </div>
              <div className="flex flex-col gap-3 p-4 md:p-6 md:pt-0">{decision}</div>
            </div>
          ) : <>
            <CardHeader className="text-center text-balance">
              <h1 ref={title} tabIndex={-1} className={TITLE}>Allow {ctx.client}?</h1>
              <CardDescription>It is asking to use your Noovoleum account.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              {account}
              {!deciding && <>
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
                  <dt className="text-muted-foreground">Registered by</dt><dd>Noovoleum administrators</dd>
                </dl>
              </>}
              {decision}
            </CardContent>
          </>}
        </Card>
        {!facts?.grants && <FieldDescription className="px-6 text-center">
          Developers: <a href="/docs">API and integration guide</a>
        </FieldDescription>}
      </div>
    </div>
  )
}
