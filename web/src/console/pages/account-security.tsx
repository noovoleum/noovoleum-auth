import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Fingerprint } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageHeader, useMe } from "../shell"
import { metaAtom } from "../data"
import { SOCIAL, passkeyCredential, passkeySupported } from "../sign-in"

const call = async <A,>(path: string, body?: unknown): Promise<A> => {
  const r = await fetch(`/api/auth${path}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  const j = await r.json().catch(() => ({})) as A & { message?: string; code?: string }
  if (r.status === 403 && j.code === "SESSION_NOT_FRESH") throw new Error("Sign in again first. Adding a sign-in method needs a sign-in from the last 24 hours.")
  if (!r.ok) throw new Error(j.message ?? "Could not complete that.")
  return j
}

/** Sign-in methods: link Google / Microsoft (same email, signed in) and add passkeys. Linked methods are the only
 *  way those providers can sign in; they never create an account. */
function SignInMethods() {
  const meta = useAtomValue(metaAtom)
  const social = AsyncResult.isSuccess(meta) ? meta.value.social ?? [] : []
  const accounts = useQuery({ queryKey: ["linked-accounts"], queryFn: () => call<{ providerId: string }[]>("/list-accounts").then((a) => (Array.isArray(a) ? a : [])) })
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: () => call<{ id: string }[]>("/passkey/list-user-passkeys").then((a) => (Array.isArray(a) ? a : [])) })
  // A failed Google/Microsoft link returns here with ?error=… (Better Auth's errorCallbackURL); say so once.
  const [busy, setBusy] = useState(false), [done, setDone] = useState("")
  const [error, setError] = useState(() => {
    const code = new URLSearchParams(location.search).get("error")
    if (!code) return ""
    return code === "account_already_linked_to_different_user"
      ? "That account is already linked to another Noovoleum user. Sign in as that user to manage it, or link a different account."
      : "Linking didn't finish. Use an account with the same email address, then try again."
  })
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(""); setDone("")
    try { await f() } catch (e) { setError(e instanceof Error ? e.message : "Could not complete that.") } finally { setBusy(false) }
  }
  const linked = new Set(accounts.data?.map((a) => a.providerId))
  return <section className="max-w-lg space-y-3 rounded-lg border p-4">
    <h2 className="font-semibold">Sign-in methods</h2>
    <p className="text-sm text-muted-foreground">Your email code always works. Linked accounts must use the same email address as this account.</p>
    <ul className="divide-y rounded-md border">
      {social.filter((id) => SOCIAL[id]).map((id) => {
        const { label, Mark } = SOCIAL[id]!
        return <li key={id} className="flex items-center gap-3 p-3 text-sm [&_svg]:size-4">
          <Mark /><span className="flex-1">{label}</span>
          {linked.has(id) ? <span className="text-muted-foreground">Linked</span>
            : <Button size="sm" variant="outline" disabled={busy || accounts.isPending} onClick={() => run(async () => {
              const r = await call<{ url?: string }>("/link-social", { provider: id, callbackURL: "/account/security", errorCallbackURL: "/account/security" })
              if (r.url) location.href = r.url
            })}>Link</Button>}
        </li>
      })}
      <li className="flex items-center gap-3 p-3 text-sm">
        <Fingerprint className="size-4" /><span className="flex-1">Passkeys{passkeys.data?.length ? ` · ${passkeys.data.length} added` : ""}</span>
        {passkeySupported() && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => {
          const options = await call("/passkey/generate-register-options")
          await call("/passkey/verify-registration", { response: await passkeyCredential("create", options) })
          await passkeys.refetch()
          setDone("Passkey added.")
        })}>Add passkey</Button>}
      </li>
    </ul>
    {done && <p role="status" className="text-sm">{done}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}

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
  return <><PageHeader title="Account security" description="How you sign in, and the authenticator app for sensitive changes." />
    <SignInMethods />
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
