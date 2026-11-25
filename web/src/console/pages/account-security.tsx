import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageHeader, useMe } from "../shell"

export function AccountSecurity() {
  const me = useMe()
  const [setup, setSetup] = useState<{totpURI: string; backupCodes: string[]}>()
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget, fields = new FormData(form)
    form.reset(); setBusy(true); setError("")
    try {
      const headers = new Headers({ "content-type": "application/json" })
      if (setup) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(setup.backupCodes)))
        headers.set("x-auth-enrollment", Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""))
      }
      const res = await fetch(`/api/auth/two-factor/${setup ? "verify-totp" : "enable"}`, {
        method: "POST", cache: "no-store", redirect: "error", headers,
        body: JSON.stringify(setup ? { code: fields.get("code") } : { password: fields.get("password") }),
      })
      if (setup && (res.status === 409 || (res.ok && res.headers.get("x-auth-enrollment-confirmed") !== "true"))) {
        setSetup(undefined)
        throw new Error("Could not confirm these backup codes. Reload Account security to check your setup before trying again.")
      }
      if (!res.ok) throw new Error(setup ? "Could not verify that code. Check your authenticator and try again." : "Could not start setup. A local password is required.")
      if (setup) setConfirmed(true)
      else setSetup(await res.json())
    } catch (e) { setError(e instanceof Error ? e.message : "Could not set up an authenticator.") }
    finally { setBusy(false) }
  }
  return <><PageHeader title="Account security" description="Use an authenticator app with your local Auth password." />
    {confirmed ? <section className="space-y-3 rounded-lg border p-4">
      <p role="status">Authenticator enabled. Keep these single-use backup codes somewhere safe. They cannot authorize System changes.</p>
      {setup && <ul className="grid gap-1 font-mono text-sm sm:grid-cols-2">{setup.backupCodes.map((code) => <li key={code}>{code}</li>)}</ul>}
      <Button onClick={() => { setSetup(undefined); location.replace("/") }}>Done</Button>
    </section> : me.mfaEnabled ? <p>Authenticator enabled.</p> : <form onSubmit={submit} className="max-w-lg rounded-lg border p-4">
      <fieldset disabled={busy} className="space-y-3">
        {setup ? <>
          <p className="text-sm">Add this key in your authenticator app using the time-based option, then enter its six-digit code.</p>
          <label className="block text-sm">Setup key<Input readOnly value={new URL(setup.totpURI).searchParams.get("secret") ?? ""} onFocus={(e) => e.currentTarget.select()} /></label>
          <label className="block text-sm">Authenticator code<Input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required /></label>
        </> : <label className="block text-sm">Your password<Input type="password" name="password" autoComplete="current-password" maxLength={128} required /></label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button>{busy ? "Working…" : setup ? "Verify setup" : "Set up authenticator"}</Button>
      </fieldset>
    </form>}
  </>
}
