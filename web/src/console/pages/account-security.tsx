import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Building2, Fingerprint } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PageHeader, useMe } from "../shell"
import { metaAtom } from "../data"
import { Code, SOCIAL, passkeyCredential, passkeySupported, ssoDomain } from "../sign-in"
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
/** The console's proof that the verify step confirmed the backup codes the page received. */
const bind = async (codes: string[]) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(codes)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** Sign-in methods: link SSO, Google or Microsoft (same email, signed in) and add passkeys. Google and Microsoft sign in
 *  linked accounts only; an account that already exists can sign in with SSO only once it is linked here. */
function SignInMethods({ email }: { email: string }) {
  const meta = useAtomValue(metaAtom)
  const m = AsyncResult.isSuccess(meta) ? meta.value : undefined
  const social = m?.social ?? []
  // Offered where the sign-in page offers the button: on this installation's SSO domains.
  const sso = m?.sso && ssoDomain(m, email) ? { id: m.ssoProvider, label: "SSO", Mark: Building2 } : undefined
  const accounts = useQuery(linkedAccounts)
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: () => call<{ id: string }[]>("/passkey/list-user-passkeys").then((a) => (Array.isArray(a) ? a : [])) })
  // A failed SSO/Google/Microsoft link returns here with ?error=… (Better Auth's errorCallbackURL); say so once.
  const [busy, setBusy] = useState(false), [done, setDone] = useState("")
  const [error, setError] = useState(() => {
    const code = new URLSearchParams(location.search).get("error")
    if (!code) return ""
    return code === "unable_to_link_account"
      ? "Linking didn't finish: your organization's sign-in provider didn't confirm your email address as verified, or your sign-in here had changed. Start again, and ask your administrator if it keeps failing."
      : code === "account_already_linked_to_different_user"
      ? "That account is already linked to another Noovoleum user. Link a different account here, or sign in as that user instead."
      : "Linking didn't finish. Use an account with the same email address, then try again."
  })
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(""); setDone("")
    try { await f() } catch (e) { setError(e instanceof Error ? e.message : "Could not complete that.") } finally { setBusy(false) }
  }
  const linked = new Set(accounts.data?.map((a) => a.providerId))
  const link = (provider: string) => run(async () => {
    const r = await call<{ url?: string }>("/link-social", { provider, callbackURL: "/account/security", errorCallbackURL: "/account/security" })
    if (r.url) location.href = r.url
  })
  return <section className="max-w-lg space-y-3 rounded-lg border p-4">
    <h2 className="font-semibold">Sign-in methods</h2>
    <p className="text-sm text-muted-foreground">Your email code always works. Linked accounts must use the same email address as this account.</p>
    <ul className="divide-y rounded-md border">
      {[...(sso ? [sso] : []), ...social.filter((id) => SOCIAL[id]).map((id) => ({ id, ...SOCIAL[id]! }))].map(({ id, label, Mark }) => (
        <li key={id} className="flex items-center gap-3 p-3 text-sm [&_svg]:size-4">
          <Mark /><span className="flex-1">{label}</span>
          {linked.has(id) ? <span className="text-muted-foreground">Linked</span>
            : <Button size="sm" variant="outline" disabled={busy || accounts.isPending} onClick={() => link(id)}>Link</Button>}
        </li>
      ))}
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
  const refreshMeta = useAtomRefresh(metaAtom)
  const accounts = useQuery(linkedAccounts)
  // The provider drops the password only for an account that has none (twoFactor allowPasswordless); an account with
  // one still gives it to enrol. Unknown (the list failed) asks for it.
  const hasPassword = accounts.isError || !!accounts.data?.some((a) => a.providerId === "credential")
  const emailed = accounts.isSuccess && !hasPassword && AsyncResult.isSuccess(meta) && !!meta.value.emailCode
  const noEmail = accounts.isSuccess && !hasPassword && AsyncResult.isSuccess(meta) && !meta.value.emailCode
  const unavailable = accounts.isPending || (!hasPassword && !emailed)
  const metaFailed = accounts.isSuccess && !hasPassword && AsyncResult.isFailure(meta) && !meta.waiting
  // Without a password the server wants the code mailed to this session on both steps (server enrollment.ts): it is
  // checked on the step that starts the setup and verified and spent by the step that confirms it, in the same
  // transaction that writes the authenticator, so the code that started it is kept for that step.
  const mail = useMailedCode("enroll")
  const [setup, setSetup] = useState<{totpURI: string; backupCodes: string[]}>()
  const [confirmed, setConfirmed] = useState(false)
  const [enrol, setEnrol] = useState(""), [attempt, setAttempt] = useState(0)
  const [form, setForm] = useState<HTMLFormElement | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  // An account whose authenticator state nothing on this page can repair: two setups, or the flag with no usable factor.
  // Nothing is deleted or replaced for it; the page stops offering a setup.
  const [support, setSupport] = useState(false)
  // This page already started the setup again after one that no longer matched the account. A second such refusal is
  // not a page left behind.
  const [restarted, setRestarted] = useState(false)
  const [notice, setNotice] = useState("")
  const send = async () => {
    setBusy(true); setError("")
    try { await mail.send() } catch (e) { setError(e instanceof Error ? e.message : "Could not send the code.") } finally { setBusy(false) }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || unavailable) return
    const form = event.currentTarget, fields = new FormData(form)
    form.reset(); setBusy(true); setError(""); setNotice("")
    // The field's own value (the form insists on six digits before it submits); the confirm step re-sends it from memory.
    const typed = String(fields.get("code") ?? "")
    const request = async (step: "enable" | "verify-totp", body: unknown, mailed: string, acknowledgement?: string) => {
      const headers = new Headers({ "content-type": "application/json" })
      if (emailed) headers.set("x-auth-enroll-code", mailed)
      if (acknowledgement) headers.set("x-auth-enrollment", acknowledgement)
      const res = await fetch(`/api/auth/two-factor/${step}`, {
        method: "POST", cache: "no-store", redirect: "error", headers, body: JSON.stringify(body),
      })
      return { res, body: await res.json().catch(() => ({})) as { code?: string; totpURI?: string; backupCodes?: string[] } }
    }
    // The first step as this page sends it: the password, or the mailed code in the header.
    const first = { step: "enable" as const, body: hasPassword ? { password: fields.get("password") } : {} }
    const stale = (body: { code?: string }) => body.code === "enrollment_changed"
    try {
      let confirming = !!setup, mailed = confirming ? enrol : typed
      let answering = confirming
        ? await request("verify-totp", { code: fields.get("code") }, mailed, setup && await bind(setup.backupCodes))
        : await request(first.step, first.body, mailed)
      if (stale(answering.body)) {
        // A page left behind (its setup replaced or finished elsewhere) repairs itself: the stale setup goes and the first
        // step runs once more. A refusal that repeats cannot be fixed from here. A password account's confirm step no
        // longer has the password, so that page asks for it again instead.
        setSetup(undefined)
        if (confirming && !emailed) { setRestarted(true); throw new Error("The authenticator setup changed since this page loaded. Set it up again.") }
        if (restarted) { setSupport(true); return }
        setRestarted(true)
        setNotice("That setup no longer matched your account, so a new one was started. Add its key to your authenticator app.")
        confirming = false
        answering = await request(first.step, first.body, mailed)
        if (stale(answering.body)) { setSupport(true); return }
      }
      const { res, body } = answering
      // The mailed code is spent by the step that confirms the setup. Expired, used, or wrong three times: start again.
      const refusals: Record<string, string> = {
        enroll_code_required: "That emailed code has expired or was used. Send a new code and try again.",
        enroll_code_failed: "That emailed code isn’t right. Check it and try again.",
        enroll_code_locked: "Too many wrong tries. Send a new code.",
      }
      // The setup itself stays: the account waits a few minutes, or another request is already working on it.
      const waits: Record<string, string> = {
        enroll_totp_limit: "Too many wrong authenticator codes. Wait a few minutes, then try again.",
        enroll_busy: "Authenticator setup is already in progress. Try again in a moment.",
      }
      // An authenticator that is already set up is not this page's to replace: read the account again.
      const changed: Record<string, string> = {
        totp_already_set_up: "This authenticator is already set up. Reload Account security to check it.",
        TOTP_ALREADY_ENABLED: "This authenticator is already set up. Reload Account security to check it.",
      }
      const code = body.code ?? ""
      const startOver = emailed ? refusals[code] : undefined
      const refusal = startOver || waits[code] || changed[code]
      if (startOver) { setSetup(undefined); setEnrol(""); setAttempt((n) => n + 1) }
      if (changed[code]) setSetup(undefined)
      if (!refusal && confirming && (res.status === 409 || (res.ok && res.headers.get("x-auth-enrollment-confirmed") !== "true"))) {
        setSetup(undefined); setEnrol("")
        throw new Error("Could not confirm these backup codes. Reload Account security to check your setup before trying again.")
      }
      if (!res.ok) throw new Error(refusal || (confirming ? "Could not verify that code. Check your authenticator and try again."
        : hasPassword ? "Could not start setup. Check your password and try again." : "Could not start setup. Try again."))
      if (confirming) setConfirmed(true)
      else if (body.totpURI && body.backupCodes) {
        if (emailed) setEnrol(mailed)
        setSetup({ totpURI: body.totpURI, backupCodes: body.backupCodes }); setRestarted(false)
      } else throw new Error("Could not start setup. Try again.")
    } catch (e) { setError(e instanceof Error ? e.message : "Could not set up an authenticator.") }
    finally { setBusy(false) }
  }
  return <><PageHeader title="Account security" description="How you sign in, and the authenticator app for sensitive changes." />
    <SignInMethods email={me.user.email} />
    {confirmed ? <section className="space-y-3 rounded-lg border p-4">
      <p role="status">Authenticator enabled. Keep these single-use backup codes somewhere safe. They cannot authorize System changes.</p>
      {setup && <ul className="grid gap-1 font-mono text-sm sm:grid-cols-2">{setup.backupCodes.map((code) => <li key={code}>{code}</li>)}</ul>}
      <Button onClick={() => { setSetup(undefined); location.replace("/") }}>Done</Button>
    </section> : support || (me.mfaEnabled && me.authenticator === false)
      ? <p role="alert" className="max-w-lg text-sm">We can’t set up an authenticator on this account right now. Contact support.</p>
    : me.mfaEnabled ? <p>Authenticator enabled.</p> : noEmail
      ? <p className="max-w-lg text-sm">Adding an authenticator needs a code by email, and email codes aren’t available here.</p>
      : <form ref={setForm} onSubmit={submit} className="max-w-lg rounded-lg border p-4">
      <fieldset disabled={busy} className="space-y-3">
        {setup && notice && <p role="status" className="text-sm">{notice}</p>}
        {setup ? <>
          <p className="text-sm">Add this key in your authenticator app using the time-based option, then enter its six-digit code.</p>
          <label className="block text-sm">Setup key<Input readOnly value={new URL(setup.totpURI).searchParams.get("secret") ?? ""} onFocus={(e) => e.currentTarget.select()} /></label>
          <label className="block text-sm">Authenticator code<Input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required /></label>
        </> : <><p className="text-sm text-muted-foreground">Critical actions ask for a code from this app instead of your password.</p>
          {hasPassword ? <label className="block text-sm">Your password<Input type="password" name="password" autoComplete="current-password" maxLength={128} required /></label>
            : emailed && <><MailedCodePrompt email={me.user.email} mail={mail} onSend={send} /><Code key={attempt} label="Email code" busy={busy} onCommit={() => form?.requestSubmit()} /></>}</>}
        {metaFailed && <div role="alert" className="flex items-center gap-3 text-sm">Could not check whether email codes are available.
          <Button type="button" variant="outline" onClick={refreshMeta}>Retry</Button></div>}
        {!metaFailed && unavailable && <p role="status" className="text-sm text-muted-foreground">Checking available setup methods…</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button disabled={busy || unavailable}>{busy ? "Working…" : setup ? "Verify setup" : "Set up authenticator"}</Button>
      </fieldset>
    </form>}
  </>
}
