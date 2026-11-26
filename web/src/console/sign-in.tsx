// login-03 block, adapted: password + Noovoleum staff SSO. Also the OAuth login page: it posts the signed
// authorize query back so the flow resumes at the app that asked.
import { useEffect, useState } from "react"
import { getSetup } from "./setup"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { LockKeyhole, ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { metaAtom } from "./data"
import { Logo } from "./logo"

const signedQuery = () => location.search.slice(1)
/** Input border >= 3:1 on the card (light 3.4:1, dark 4.5:1); the shared `border-input` token is decorative. */
const FIELD = "border-muted-foreground/70"
/** OIDC-PARITY §2.2: the server signed a forced local sign-in into this query (prompt=login or an unmet max_age). */
const forcedLocal = () => new URLSearchParams(signedQuery()).get("noov_local") === "1"

async function post(path: string, body: Record<string, unknown>) {
  const q = signedQuery()
  const r = await fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, ...(q.includes("client_id") && { oauth_query: q }) }),
  })
  const j = (await r.json().catch(() => ({}))) as { url?: string; message?: string; error_description?: string; twoFactorRedirect?: boolean }
  if (!r.ok) throw new Error(j.message ?? j.error_description ?? "Sign-in failed")
  return j
}

export function SignIn() {
  const meta = useAtomValue(metaAtom)
  const [mfa, setMfa] = useState(false)
  const [backup, setBackup] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const client = new URLSearchParams(signedQuery()).get("client_id")
  const forced = !!client && forcedLocal()
  const sso = AsyncResult.isSuccess(meta) && meta.value.sso && !forced
  const [setup, setSetup] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    getSetup(controller.signal).then((platform) => setSetup(!!platform)).catch(() => {})
    return () => controller.abort()
  }, [])

  const run = (f: () => ReturnType<typeof post>) => {
    setBusy(true)
    setError(undefined)
    f().then((result) => {
      if (result.twoFactorRedirect) { setMfa(true); setBusy(false); return }
      if (result.url) { location.href = result.url; return }
      if (!client) { location.href = "/"; return }
      // review r1 M2: an app flow resumes only through the server's verified continuation. A new authorize request built
      // here would drop the signed freshness requirement, so without one the user starts over instead.
      setError("Signed in, but the app request could not be resumed. Start over, or go back to the app.")
      setBusy(false)
    }).catch((e: Error) => { setError(e.message); setBusy(false) })
  }

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <a href="/" className="flex items-center gap-2 self-center font-heading font-semibold">
          <Logo /> noovoleum
        </a>
        <Card className="bg-card">
          <CardHeader className="text-center">
            <h1 data-slot="card-title" className="text-xl leading-none font-semibold">{forced ? "Sign in again" : "Sign in"}</h1>
            <CardDescription className="text-balance">{forced ? "The app that sent you here needs you to confirm it's you." : client ? "Continue to the Noovoleum app that sent you here" : "Noovoleum and partner accounts"}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                if (mfa) run(() => post(backup ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp", { code: String(f.get("code") ?? "").trim() }))
                else run(() => post("/sign-in/email", { email: f.get("email"), password: f.get("password") }))
              }}
            >
              <FieldGroup>
                {forced && !mfa && (
                  <Alert className="border-tone-warning/45 bg-tone-warning/8 [&>svg]:text-tone-warning">
                    <LockKeyhole />
                    <AlertDescription>
                      <p>Enter your password, then your authenticator code. Staff SSO can't be used for this step.</p>
                      <p className="mt-1">SSO-only account? Return to the app, or ask a platform admin to set up a password and authenticator.</p>
                    </AlertDescription>
                  </Alert>
                )}
                {!mfa && sso && (
                  <>
                    <Field>
                      {/* §2.2: keep the signed query (mark included); the provider resumes the oauth_query it verified. */}
                      <Button variant="outline" type="button" disabled={busy}
                        onClick={() => run(() => post("/sign-in/social", { provider: AsyncResult.isSuccess(meta) ? meta.value.ssoProvider : "authentik", callbackURL: client ? `/api/auth/oauth2/authorize?${signedQuery()}` : "/" }))}>
                        <ShieldCheck /> Noovoleum staff SSO
                      </Button>
                    </Field>
                    <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">Partner account</FieldSeparator>
                  </>
                )}
                {mfa ? <Field key="totp"><FieldLabel htmlFor="code">{backup ? "Backup code" : "Authenticator code"}</FieldLabel>
                  <Input key={String(backup)} id="code" name="code" inputMode={backup ? "text" : "numeric"} pattern={backup ? undefined : "[0-9]{6}"} autoComplete="one-time-code" maxLength={backup ? 64 : 6} className={FIELD} required autoFocus />
                  <Button type="button" variant="link" disabled={busy} onClick={() => { setBackup(!backup); setError(undefined) }}>{backup ? "Use an authenticator code" : "Use a backup code"}</Button>
                </Field> : <div className="contents" key="credentials"><Field>
                  <FieldLabel htmlFor="email">Email</FieldLabel>
                  <Input id="email" name="email" type="email" autoComplete="username" placeholder="e.g. you@company.com" className={FIELD} required autoFocus />
                </Field>
                <Field>
                  <FieldLabel htmlFor="password">Password</FieldLabel>
                  <Input id="password" name="password" type="password" autoComplete="current-password" className={FIELD} required minLength={12} />
                </Field></div>}
                {error && (
                  <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
                )}
                <Field>
                  <Button type="submit" disabled={busy}>{busy ? "Signing in…" : mfa ? "Verify and sign in" : forced ? "Continue" : "Sign in"}</Button>
                  {mfa ? <a className="text-center text-sm underline" href={location.pathname + location.search}>Start over</a> : <FieldDescription className="text-center">No self sign-up. Your org admin invites you.</FieldDescription>}
                  {/* review r1 N1: the server checks the signed request and its registered callback before sending anyone back. */}
                  {forced && <a className="inline-flex min-h-11 items-center justify-center text-center text-sm underline" href={`/v1/sign-in/cancel?${signedQuery()}`}>Back to the app</a>}
                </Field>
              </FieldGroup>
            </form>
            {setup && (
              <FieldDescription className="mt-4 text-center">
                <a href="/setup" className="inline-flex min-h-11 items-center">Set up the first platform owner</a>
              </FieldDescription>
            )}
          </CardContent>
        </Card>
        <FieldDescription className="px-6 text-center">
          Developers: <a href="/docs">API and integration guide</a>
        </FieldDescription>
      </div>
    </div>
  )
}
