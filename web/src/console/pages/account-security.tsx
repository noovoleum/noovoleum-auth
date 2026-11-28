import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Fingerprint } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageHeader, useMe } from "../shell"
import { metaAtom } from "../data"
import { Code, SOCIAL, passkeyCredential, passkeySupported } from "../sign-in"
import { MailedCodePrompt, useMailedCode } from "./access"

const call = async <A,>(path: string, body?: unknown): Promise<A> => {
  const r = await fetch(`/api/auth${path}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  const j = await r.json().catch(() => ({})) as A & { message?: string; code?: string }
  if (r.status === 403 && j.code === "SESSION_NOT_FRESH") throw new Error("Sign in again first. Adding a sign-in method needs a sign-in from the last 24 hours.")
  if (!r.ok) throw new Error(j.message ?? "Could not complete that.")
  return j
}

/** Linked identities and the local password: which of them can sign in, and whether enrolment still needs the password. */
const linkedAccounts = { queryKey: ["linked-accounts"], queryFn: () => call<{ providerId: string }[]>("/list-accounts").then((a) => (Array.isArray(a) ? a : [])) }

/** Sign-in methods: link Google / Microsoft (same email, signed in) and add passkeys. Linked methods are the only
 *  way those providers can sign in; they never create an account. */
function SignInMethods() {
  const meta = useAtomValue(metaAtom)
  const social = AsyncResult.isSuccess(meta) ? meta.value.social ?? [] : []
  const accounts = useQuery(linkedAccounts)
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: () => call<{ id: string }[]>("/passkey/list-user-passkeys").then((a) => (Array.isArray(a) ? a : [])) })
  // A failed Google/Microsoft link returns here with ?error=… (Better Auth's errorCallbackURL); say so once.
  const [busy, setBusy] = useState(false), [done, setDone] = useState("")
  const [error, setError] = useState(() => {
    const code = new URLSearchParams(location.search).get("error")
    if (!code) return ""
    return code === "account_already_linked_to_different_user"
      ? "That account is already linked to another Noovoleum user. Link a different account here, or sign in as that user instead."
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
  const meta = useAtomValue(metaAtom)
  const accounts = useQuery(linkedAccounts)
  // The provider drops the password only for an account that has none (twoFactor allowPasswordless); an account with
  // one still gives it to enrol. Unknown (the list failed) asks for it.
  const hasPassword = accounts.isError || !!accounts.data?.some((a) => a.providerId === "credential")
  const emailed = accounts.isSuccess && !hasPassword && AsyncResult.isSuccess(meta) && !!meta.value.emailCode
  const noEmail = accounts.isSuccess && !hasPassword && AsyncResult.isSuccess(meta) && !meta.value.emailCode
  // Without a password the server wants the code mailed to this session on both steps (server enrollment.ts): it is
  // checked on the step that starts the setup and verified and spent by the step that confirms it, in the same
  // transaction that writes the authenticator, so the code that started it is kept for that step.
  const mail = useMailedCode("enroll")
  const [setup, setSetup] = useState<{totpURI: string; backupCodes: string[]}>()
  const [confirmed, setConfirmed] = useState(false)
  const [enrol, setEnrol] = useState(""), [attempt, setAttempt] = useState(0)
  const [form, setForm] = useState<HTMLFormElement | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  const send = async () => {
    setBusy(true); setError("")
    try { await mail.send() } catch (e) { setError(e instanceof Error ? e.message : "Could not send the code.") } finally { setBusy(false) }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget, fields = new FormData(form)
    form.reset(); setBusy(true); setError("")
    try {
      const headers = new Headers({ "content-type": "application/json" })
      // The field's own value (the form insists on six digits before it submits); the confirm step re-sends it from memory.
      const mailed = String(fields.get("code") ?? "")
      if (emailed) headers.set("x-auth-enroll-code", setup ? enrol : mailed)
      if (setup) {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(setup.backupCodes)))
        headers.set("x-auth-enrollment", Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""))
      }
      const res = await fetch(`/api/auth/two-factor/${setup ? "verify-totp" : "enable"}`, {
        method: "POST", cache: "no-store", redirect: "error", headers,
        body: JSON.stringify(setup ? { code: fields.get("code") } : hasPassword ? { password: fields.get("password") } : {}),
      })
      const body = await res.json().catch(() => ({})) as { code?: string; totpURI?: string; backupCodes?: string[] }
      // The mailed code is spent by the step that confirms the setup. Expired, used, or wrong three times: start again.
      const refusals: Record<string, string> = {
        enroll_code_required: "That emailed code has expired or was used. Send a new code and try again.",
        enroll_code_failed: "That emailed code isn’t right. Check it and try again.",
        enroll_code_locked: "Too many wrong tries. Send a new code.",
      }
      // Too many wrong authenticator codes: the account waits a few minutes; the setup itself is still pending.
      const waits: Record<string, string> = { enroll_totp_limit: "Too many wrong authenticator codes. Wait a few minutes, then try again." }
      // The setup this page shows no longer matches the account (replaced, or confirmed in another tab): drop it.
      const changed: Record<string, string> = {
        enrollment_changed: "The authenticator setup changed since this page loaded. Reload Account security before trying again.",
        totp_already_set_up: "This authenticator is already set up. Reload Account security to check it.",
      }
      const code = body.code ?? ""
      const startOver = emailed ? refusals[code] : undefined
      const refusal = startOver || waits[code] || changed[code]
      if (startOver) { setSetup(undefined); setEnrol(""); setAttempt((n) => n + 1) }
      if (changed[code]) setSetup(undefined)
      if (!refusal && setup && (res.status === 409 || (res.ok && res.headers.get("x-auth-enrollment-confirmed") !== "true"))) {
        setSetup(undefined); setEnrol("")
        throw new Error("Could not confirm these backup codes. Reload Account security to check your setup before trying again.")
      }
      if (!res.ok) throw new Error(refusal || (setup ? "Could not verify that code. Check your authenticator and try again."
        : hasPassword ? "Could not start setup. Check your password and try again." : "Could not start setup. Try again."))
      if (setup) setConfirmed(true)
      else if (body.totpURI && body.backupCodes) { if (emailed) setEnrol(mailed); setSetup({ totpURI: body.totpURI, backupCodes: body.backupCodes }) }
      else throw new Error("Could not start setup. Try again.")
    } catch (e) { setError(e instanceof Error ? e.message : "Could not set up an authenticator.") }
    finally { setBusy(false) }
  }
  return <><PageHeader title="Account security" description="How you sign in, and the authenticator app for sensitive changes." />
    <SignInMethods />
    {confirmed ? <section className="space-y-3 rounded-lg border p-4">
      <p role="status">Authenticator enabled. Keep these single-use backup codes somewhere safe. They cannot authorize System changes.</p>
      {setup && <ul className="grid gap-1 font-mono text-sm sm:grid-cols-2">{setup.backupCodes.map((code) => <li key={code}>{code}</li>)}</ul>}
      <Button onClick={() => { setSetup(undefined); location.replace("/") }}>Done</Button>
    </section> : me.mfaEnabled ? <p>Authenticator enabled.</p> : noEmail
      ? <p className="max-w-lg text-sm">Adding an authenticator needs a code by email, and email codes aren’t available here.</p>
      : <form ref={setForm} onSubmit={submit} className="max-w-lg rounded-lg border p-4">
      <fieldset disabled={busy} className="space-y-3">
        {setup ? <>
          <p className="text-sm">Add this key in your authenticator app using the time-based option, then enter its six-digit code.</p>
          <label className="block text-sm">Setup key<Input readOnly value={new URL(setup.totpURI).searchParams.get("secret") ?? ""} onFocus={(e) => e.currentTarget.select()} /></label>
          <label className="block text-sm">Authenticator code<Input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required /></label>
        </> : <><p className="text-sm text-muted-foreground">Critical actions ask for a code from this app instead of your password.</p>
          {hasPassword ? <label className="block text-sm">Your password<Input type="password" name="password" autoComplete="current-password" maxLength={128} required /></label>
            : emailed && <><MailedCodePrompt email={me.user.email} mail={mail} onSend={send} /><Code key={attempt} label="Email code" busy={busy} onCommit={() => form?.requestSubmit()} /></>}</>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button disabled={busy || accounts.isPending}>{busy ? "Working…" : setup ? "Verify setup" : "Set up authenticator"}</Button>
      </fieldset>
    </form>}
  </>
}
