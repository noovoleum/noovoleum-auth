// login-03 block, adapted: password + Noovoleum staff SSO. Also the OAuth login page: it posts the signed
// authorize query back so the flow resumes at the app that asked.
import { useEffect, useState } from "react"
import { getSetup } from "./setup"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { metaAtom } from "./data"
import { Logo } from "./logo"

const signedQuery = () => location.search.slice(1)
const resumeAuthorize = () => {
  const q = new URLSearchParams(signedQuery())
  if (!q.get("client_id")) return "/"
  for (const k of ["sig", "exp", "ba_iat", "ba_pl", "ba_param"]) q.delete(k)
  return `/api/auth/oauth2/authorize?${q}`
}

async function post(path: string, body: Record<string, unknown>) {
  const q = signedQuery()
  const r = await fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, ...(q.includes("client_id") && { oauth_query: q }) }),
  })
  const j = (await r.json().catch(() => ({}))) as { url?: string; message?: string; error_description?: string }
  if (!r.ok) throw new Error(j.message ?? j.error_description ?? "Sign-in failed")
  location.href = j.url ?? "/"
}

export function SignIn() {
  const meta = useAtomValue(metaAtom)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const client = new URLSearchParams(signedQuery()).get("client_id")
  const sso = AsyncResult.isSuccess(meta) && meta.value.sso
  const [setup, setSetup] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    getSetup(controller.signal).then((platform) => setSetup(!!platform)).catch(() => {})
    return () => controller.abort()
  }, [])

  const run = (f: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    f().catch((e: Error) => { setError(e.message); setBusy(false) })
  }

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <a href="/" className="flex items-center gap-2 self-center font-heading font-semibold">
          <Logo /> noovoleum
        </a>
        <Card className="bg-card">
          <CardHeader className="text-center">
            <CardTitle className="text-xl">Sign in</CardTitle>
            <CardDescription>{client ? "Continue to the Noovoleum app that sent you here" : "Noovoleum and partner accounts"}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                run(() => post("/sign-in/email", { email: f.get("email"), password: f.get("password") }))
              }}
            >
              <FieldGroup>
                {sso && (
                  <>
                    <Field>
                      <Button variant="outline" type="button" disabled={busy}
                        onClick={() => run(() => post("/sign-in/social", { provider: AsyncResult.isSuccess(meta) ? meta.value.ssoProvider : "authentik", callbackURL: resumeAuthorize() }))}>
                        <ShieldCheck /> Noovoleum staff SSO
                      </Button>
                    </Field>
                    <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">Partner account</FieldSeparator>
                  </>
                )}
                <Field>
                  <FieldLabel htmlFor="email">Email</FieldLabel>
                  <Input id="email" name="email" type="email" autoComplete="username" placeholder="you@company.com" required autoFocus />
                </Field>
                <Field>
                  <FieldLabel htmlFor="password">Password</FieldLabel>
                  <Input id="password" name="password" type="password" autoComplete="current-password" required minLength={12} />
                </Field>
                {error && (
                  <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>
                )}
                <Field>
                  <Button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
                  <FieldDescription className="text-center">No self sign-up. Your org admin invites you.</FieldDescription>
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
