import { useState } from "react"
import { AppIcon } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Alert, AlertDescription } from "@/components/ui/alert"

export async function getSetup(signal: AbortSignal) {
  const response = await fetch("/v1/setup", { cache: "no-store", signal })
  if (response.status === 404) return null
  if (!response.ok) throw new Error("Could not check first-time setup.")
  return (await response.json()) as { platform: string; installer?: string }
}

export function Setup({ status }: { status: Awaited<ReturnType<typeof getSetup>> }) {
  const [busy, setBusy] = useState(false)
  const [complete, setComplete] = useState(false)
  const [error, setError] = useState("")
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-background p-4 sm:p-8">
      <div className="flex items-center gap-2 font-heading font-semibold"><AppIcon appId="auth" className="size-6" /> noovoleum</div>
      <Card className="w-full max-w-md bg-card">
        <CardHeader>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">First-time setup</p>
          <CardTitle className="text-xl">{complete ? "Platform owner created" : status ? "Create the first platform owner" : "Setup is unavailable"}</CardTitle>
          <CardDescription>{complete ? "Sign in with the local account you just created." : status?.installer
            ? `Finish setting up ${status.platform} on the private installer. Open it on the Auth host or through your Kubernetes port-forward.`
            : status ? `Set up the first super admin for ${status.platform}. This account signs in without SSO.`
            : "First-time setup is not available on this connection."}</CardDescription>
        </CardHeader>
        <CardContent>
          {complete || !status || status.installer ? (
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
                const response = await fetch("/v1/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: fields.get("name"), email: fields.get("email"), password }) })
                if (!response.ok) {
                  const problem = await response.json().catch(() => null) as { detail?: string } | null
                  setError(problem?.detail ?? "Could not complete setup. Try again.")
                  return
                }
                form.reset()
                setComplete(true)
              } catch { setError("Could not reach Auth. Check your connection and try again.") }
              finally { setBusy(false) }
            }}>
              <FieldGroup className="gap-4">
                <Field><FieldLabel htmlFor="setup-name">Full name</FieldLabel>
                  <Input id="setup-name" name="name" autoComplete="name" maxLength={128} required />
                </Field>
                <Field><FieldLabel htmlFor="setup-email">Email</FieldLabel>
                  <Input id="setup-email" name="email" type="email" autoComplete="username" maxLength={254} required />
                </Field>
                <Field><FieldLabel htmlFor="setup-password">Password</FieldLabel>
                  <Input id="setup-password" name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} aria-describedby="setup-password-help" required />
                  <FieldDescription id="setup-password-help">At least 12 characters.</FieldDescription>
                </Field>
                <Field><FieldLabel htmlFor="setup-confirmation">Confirm password</FieldLabel>
                  <Input id="setup-confirmation" name="confirmation" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <Button type="submit" disabled={busy}>{busy ? "Creating owner…" : "Create platform owner"}</Button>
              </FieldGroup>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
