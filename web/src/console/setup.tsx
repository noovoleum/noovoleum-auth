import { useState } from "react"
import { AppIcon } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription } from "@/components/ui/alert"

// Fragments aren't sent to the server. Strip the invite before the router captures the URL.
let setupToken: string | null = null
const hasInviteFragment = () => /^\/setup\/?$/.test(location.pathname) && location.hash.startsWith("#token=")
// Opening a new invite on the existing setup page may only change its fragment.
addEventListener("hashchange", () => { if (hasInviteFragment()) location.reload() })
if (hasInviteFragment()) {
  setupToken = new URLSearchParams(location.hash.slice(1)).get("token")
  history.replaceState(history.state, "", location.pathname + location.search)
}

type SetupStatus = { platform: string; installer?: string; emailInvite?: boolean; email?: string; invalidInvite?: boolean; inviteCheckFailed?: boolean }

export async function getSetup(signal: AbortSignal, validateInvite = false): Promise<SetupStatus | null> {
  const response = await fetch("/v1/setup", { cache: "no-store", signal })
  if (response.status === 404) return null
  if (!response.ok) throw new Error("Could not check first-time setup.")
  const status = (await response.json()) as { platform: string; installer?: string; emailInvite?: boolean }
  if (!validateInvite || !status.emailInvite || !setupToken) return status
  try {
    const invite = await fetch("/v1/setup/check", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: setupToken }), signal,
    })
    if (invite.status === 404) return { ...status, invalidInvite: true }
    if (invite.ok) return { ...status, email: (await invite.json() as { email: string }).email }
  } catch (error) {
    if (signal.aborted) throw error
  }
  return { ...status, inviteCheckFailed: true }
}

export function Setup({ status }: { status: Awaited<ReturnType<typeof getSetup>> }) {
  const [busy, setBusy] = useState(false)
  const [complete, setComplete] = useState(false)
  const [error, setError] = useState("")
  const showForm = !complete && status && !status.installer && (!status.emailInvite || status.email)
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-4 sm:p-8">
      <div className="flex items-center gap-2 font-heading font-semibold"><AppIcon appId="auth" className="size-6" /> noovoleum</div>
      <Card className="w-full max-w-md bg-card">
        <CardHeader>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">First-time setup</p>
          <CardTitle className="text-xl">{complete ? "Instance owner created" : status ? "Create the first instance owner" : "Setup is unavailable"}</CardTitle>
          <CardDescription>{complete ? "Sign in with the local account you just created." : status?.invalidInvite
            ? "This setup link is invalid or expired. Ask your Auth administrator for a new one."
            : status?.inviteCheckFailed
            ? "Could not verify the setup link. Reopen the link from your email to try again."
            : status?.emailInvite && !status.email
            ? "Open the setup link sent to the configured email address. If you need a new link, contact your Auth administrator."
            : status?.installer
            ? `Finish setting up ${status.platform} on the private installer. Open it on the Auth host or through your Kubernetes port-forward.`
            : status ? `Set up the first instance owner for ${status.platform}. This account signs in without SSO.`
            : "First-time setup is not available on this connection."}</CardDescription>
        </CardHeader>
        <CardContent>
          {!showForm ? (
            <div className="flex flex-col gap-2">
              {status?.installer && <Button asChild><a href={status.installer}>Open private installer</a></Button>}
              <Button asChild variant={status?.installer ? "outline" : "default"}><a href="/sign-in">Go to sign in</a></Button>
            </div>
          ) : (
            <form method="post" onSubmit={async (event) => {
              event.preventDefault()
              const form = event.currentTarget, fields = new FormData(form)
              const password = fields.get("password")
              if (password !== fields.get("confirmation")) { setError("The passwords do not match."); return }
              setBusy(true)
              setError("")
              try {
                const identity = status.emailInvite ? { token: setupToken } : { email: fields.get("email") }
                const response = await fetch("/v1/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: fields.get("name"), ...identity, password }) })
                if (!response.ok) {
                  const problem = await response.json().catch(() => null) as { detail?: string } | null
                  setError(problem?.detail ?? "Could not complete setup. Try again.")
                  return
                }
                form.reset()
                setupToken = null
                setComplete(true)
              } catch { setError("Could not reach Auth. Check your connection and try again.") }
              finally { setBusy(false) }
            }}>
              <FieldGroup className="gap-4">
                <Field><FieldLabel htmlFor="setup-name">Full name</FieldLabel>
                  <Input id="setup-name" name="name" autoComplete="name" maxLength={128} required />
                </Field>
                <Field><FieldLabel htmlFor="setup-email">Email</FieldLabel>
                  <Input id="setup-email" name="email" type="email" autoComplete="username" maxLength={254} defaultValue={status.email} readOnly={status.emailInvite} required />
                </Field>
                <Field><FieldLabel htmlFor="setup-password">Password</FieldLabel>
                  <Input id="setup-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} aria-describedby="setup-password-help" required />
                  <FieldDescription id="setup-password-help">At least 12 characters.</FieldDescription>
                </Field>
                <Field><FieldLabel htmlFor="setup-confirmation">Confirm password</FieldLabel>
                  <Input id="setup-confirmation" name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <Button type="submit" disabled={busy}>{busy ? "Creating owner…" : "Create instance owner"}</Button>
              </FieldGroup>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
