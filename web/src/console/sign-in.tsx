// Sign-in v2 (contract/mockups/signin-v2, approved 2026-11-27): a one-time code by email is the primary sign-in and
// counts as both factors. "Continue with SSO" appears for email domains with SSO set up.
// Also the OAuth login page: it posts the signed authorize query back so the flow resumes at the app that asked.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { ArrowRight, Building2, Fingerprint, KeyRound, Mail, TriangleAlert, X } from "lucide-react"
import { OTPInput, OTPInputGroup, OTPInputSeparator, OTPInputSlot } from "@ui-sdk/react/otp-input"
import { AppIcon } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { getSetup } from "./setup"
import { metaAtom } from "./data"

const signedQuery = () => location.search.slice(1)

type Result = { url?: string; twoFactorRedirect?: boolean; user?: { name?: string }; rememberProfile?: Profile }
const MESSAGES: Record<string, string> = {
  "Invalid OTP": "That code isn't right. Check the email and try again.",
  "OTP expired": "That code has expired. Send a new one.",
  "Too many attempts": "Too many tries with that code. Send a new one.",
}
class InvalidMagicLink extends Error {}

async function post(path: string, body: Record<string, unknown>, resume = true, remember = false): Promise<Result> {
  const q = signedQuery()
  const r = await fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(remember && { "x-noov-remember-sign-in": "1" }) },
    body: JSON.stringify({ ...body, ...(resume && q.includes("client_id") && { oauth_query: q }) }),
  })
  const j = (await r.json().catch(() => ({}))) as Result & { code?: string; message?: string; error_description?: string }
  if (!r.ok && j.code === "INVALID_MAGIC_LINK") throw new InvalidMagicLink(j.message)
  if (r.status === 429) throw new Error("Too many attempts. Wait a minute and try again.")
  if (!r.ok) throw new Error(MESSAGES[j.message ?? ""] ?? j.message ?? j.error_description ?? "Sign-in failed")
  return j
}

const GoogleMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"/><path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.44.34-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.94l3.66-2.84Z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38Z"/></svg>
const MicrosoftMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#F25022" d="M2 2h9.5v9.5H2z"/><path fill="#7FBA00" d="M12.5 2H22v9.5h-9.5z"/><path fill="#00A4EF" d="M2 12.5h9.5V22H2z"/><path fill="#FFB900" d="M12.5 12.5H22V22h-9.5z"/></svg>
export const SOCIAL: Record<string, { label: string; Mark: () => ReactNode }> = { google: { label: "Google", Mark: GoogleMark }, microsoft: { label: "Microsoft", Mark: MicrosoftMark } }

// Passkeys use the browser's own WebAuthn JSON helpers (Chrome 129+, Safari 18.4+, Firefox 119+).
type JsonCredentialApi = typeof PublicKeyCredential & {
  parseRequestOptionsFromJSON?: (o: unknown) => PublicKeyCredentialRequestOptions
  parseCreationOptionsFromJSON?: (o: unknown) => PublicKeyCredentialCreationOptions
}
export const passkeySupported = () => typeof PublicKeyCredential !== "undefined" && !!(PublicKeyCredential as JsonCredentialApi).parseRequestOptionsFromJSON
export async function passkeyCredential(kind: "get" | "create", options: unknown, signal?: AbortSignal, mediation?: CredentialMediationRequirement) {
  const api = PublicKeyCredential as JsonCredentialApi
  const cred = kind === "get"
    ? await navigator.credentials.get({ publicKey: api.parseRequestOptionsFromJSON!(options), signal, ...(mediation && { mediation }) })
    : await navigator.credentials.create({ publicKey: api.parseCreationOptionsFromJSON!(options), signal })
  if (!cred) throw new Error("No passkey was used.")
  return (cred as PublicKeyCredential).toJSON()
}
const NOT_AVAILABLE = "That sign-in method isn't available. Use your email instead. You can link Google or Microsoft after you sign in."
// SSO is linked from Account settings too; the message above would send the user past its row. No method is named: whether an
// email code exists is only known once the page's settings have loaded, and this page shows the ways the account does have.
// The row is offered for an account on the SSO domains only, so the sentence stays conditional.
const SSO_NOT_LINKED = "That sign-in method isn't linked to this account yet. Sign in another way. If SSO is available in Account settings, under Security, link it there; if it is not, ask your administrator."
// The method this tab left for, so the refusal that comes back can name the next step. Per tab: another tab's start is
// not this page's, and a provider that returns in a different tab, or blocked storage, gets the ordinary message.
// Taken when read; the provider's own return address is not touched (it may be a signed query).
const PENDING_KEY = "noov.signin.pending"
const pendingMethod = {
  set(method: string) { try { sessionStorage.setItem(PENDING_KEY, method) } catch { /* storage blocked */ } },
  take() {
    try { const method = sessionStorage.getItem(PENDING_KEY); sessionStorage.removeItem(PENDING_KEY); return method } catch { return undefined }
  },
}

// Saved profile: this browser only, never a credential. Choosing it starts that method again.
type Method = "email" | "sso" | "google" | "microsoft"
type Profile = { email: string; name?: string; method: Method }
const PROFILE_KEY = "noov.signin.profile"
const isProfile = (p: Profile | null): p is Profile => !!p && typeof p.email === "string" &&
  (p.method === "email" || p.method === "sso" || p.method === "google" || p.method === "microsoft")
const completionCookie = () => `${location.protocol === "https:" ? "__Host-" : ""}noov.signin.completed=`
const readProfile = (): Profile | null => {
  const cookie = completionCookie()
  const pending = document.cookie.split(/;\s*/).find((part) => part.startsWith(cookie))
  if (pending) {
    clearCompletion()
    try {
      const p = JSON.parse(decodeURIComponent(pending.slice(cookie.length))) as Profile | null
      if (isProfile(p)) writeProfile(p)
    } catch { /* ignore malformed hints */ }
  }
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "null") as Profile | null
    return isProfile(p) ? p : null
  } catch { return null }
}
const clearCompletion = () => {
  document.cookie = `${completionCookie()}; Path=/; Max-Age=0; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`
}
const writeProfile = (p: Profile | null) => {
  // A newer local save or an explicit removal supersedes earlier OAuth completions.
  clearCompletion()
  try { if (p) localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); else localStorage.removeItem(PROFILE_KEY) } catch { /* storage blocked */ }
}
const initials = (p: Profile) => (p.name || p.email).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("")
const profileMethod = (method: Method) => SOCIAL[method] ?? (method === "sso"
  ? { label: "SSO", Mark: Building2 } : { label: "Email", Mark: Mail })

export const Or = () => <div className="flex items-center gap-3.5 text-[13px] text-muted-foreground before:flex-1 before:border-t before:border-muted-foreground/35 after:flex-1 after:border-t after:border-muted-foreground/35">or</div>
const big = "h-[42px] text-sm [&_svg:not([class*='size-'])]:size-[18px]"

/** `pin`: dots instead of digits, and nothing that makes a browser or password manager offer to keep or fill it: unlike a
 *  code, a PIN works again, for whoever holds the unlocked device. The attributes are the ones 1Password, LastPass, Bitwarden
 *  and Dashlane read. */
export function Code({ label, onCommit, busy, name = "code", pin = false, invalid = false, autoFocus = true }: { label: string; onCommit: (code: string) => void; busy: boolean; name?: string; pin?: boolean; invalid?: boolean; autoFocus?: boolean }) {
  const slot = "relative grid h-14 w-[52px] place-items-center border border-muted-foreground/55 bg-background font-mono text-[22px] font-semibold -ml-px first:ml-0 first:rounded-l-md last:rounded-r-md data-active:z-10 data-active:border-ring data-active:ring-[3px] data-active:ring-ring/25 max-[420px]:h-[50px] max-[420px]:w-[42px]"
  const slots = (from: number) => [from, from + 1, from + 2].map((i) => (
    <OTPInputSlot key={i} index={i} className={cn(slot, invalid && "border-destructive")}>
      {(s) => (s.hasFakeCaret ? <span className="h-6 w-[1.5px] animate-pulse bg-foreground motion-reduce:animate-none" /> : pin && s.char ? <span className="size-[9px] rounded-full bg-foreground" /> : s.char)}
    </OTPInputSlot>
  ))
  const unmanaged = (box: HTMLDivElement | null) => {
    const input = pin ? box?.querySelector("input") : null
    for (const [key, value] of [["data-1p-ignore", ""], ["data-lpignore", "true"], ["data-bwignore", ""], ["data-form-type", "other"]] as const) input?.setAttribute(key, value)
  }
  const boxes = (
    <OTPInput name={name} maxLength={6} autoFocus={autoFocus} required aria-label={label} aria-invalid={invalid || undefined} readOnly={busy} autoComplete={pin ? "off" : undefined}
      onValueCommit={(value) => onCommit(value)} className="flex items-center justify-center gap-2.5">
      <OTPInputGroup className="flex">{slots(0)}</OTPInputGroup>
      <OTPInputSeparator className="h-0.5 w-2.5 rounded-full bg-muted-foreground" />
      <OTPInputGroup className="flex">{slots(3)}</OTPInputGroup>
    </OTPInput>
  )
  return pin ? <div ref={unmanaged}>{boxes}</div> : boxes
}

export function Title({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-col gap-1.5 text-center">
      <h1 className="font-heading text-[22px] leading-[30px] font-semibold tracking-tight">{children}</h1>
      {sub && <p className="text-sm text-balance text-muted-foreground">{sub}</p>}
    </div>
  )
}

export const Notice = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="flex gap-2.5 rounded-md bg-destructive/10 p-3 text-[13px] leading-normal">
    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />{children}
  </div>
)

type Step = { kind: "start" } | { kind: "saved" } | { kind: "profiles" } | { kind: "code"; email: string; remember: boolean; link?: boolean; typing?: boolean } | { kind: "totp" }

// Matching converts the typed domain to its punycode A-label form (the same IDNA rules the server enforces),
// so an internationalized address matches the stored xn-- form; case folding stays because DNS ignores case.
const domainOf = (address: string) => {
  // Only ordinary spaces around the address are forgiven; everything else must be one local@domain mailbox.
  const parts = address.replace(/^ +| +$/g, "").toLowerCase().split("@")
  if (parts.length !== 2) return ""
  const [local, raw] = parts as [string, string]
  // Whitespace or controls anywhere, and URL delimiters in the domain, never match rather than letting the URL parser
  // drop or cut them. ZWNJ/ZWJ pass only in the domain, where URL judges them in context; nothing judges the local part.
  if (!local || !raw || /\s|\p{C}/u.test(local) || /\s|(?![\u200c\u200d])\p{C}/u.test(raw) || /[/?#:@\\[\]%]/.test(raw)) return ""
  try {
    const host = new URL(`http://${raw}`).hostname
    // A plain ASCII domain whose last label isn't all digits, the same rule the server applies: URL turns IPv4 forms
    // like 127.1 into 127.0.0.1, which is never a mail domain; digit-leading names like accounts.3com still match.
    return /^(?:[a-z0-9-]+\.)+(?![0-9]+$)[a-z0-9-]+$/.test(host) ? host : ""
  } catch { return "" }
}

/** Whether the staff IdP answers for an address: every address until domains are configured. */
export const ssoDomain = (m: { ssoDomains?: readonly string[] } | undefined, address: string) =>
  !m?.ssoDomains?.length || m.ssoDomains.includes(domainOf(address))

export function SignIn() {
  const [magic, setMagic] = useState<string>()
  const [magicRefused, setMagicRefused] = useState(false)
  useEffect(() => {
    const readLink = () => {
      const token = /^#magic=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1]
      if (!token) return
      history.replaceState(history.state, "", location.pathname + location.search)
      setMagic(token)
      setMagicRefused(false)
      setError(undefined)
    }
    readLink()
    window.addEventListener("hashchange", readLink)
    return () => window.removeEventListener("hashchange", readLink)
  }, [])
  const meta = useAtomValue(metaAtom)
  const refreshMeta = useAtomRefresh(metaAtom)
  const m = AsyncResult.isSuccess(meta) ? meta.value : undefined
  const metaFailed = AsyncResult.isFailure(meta)
  const metaLoading = !m && !metaFailed
  const [passwordMode, setPasswordMode] = useState(() => location.hash === "#password")
  useEffect(() => {
    const update = () => setPasswordMode(location.hash === "#password")
    window.addEventListener("hashchange", update)
    return () => window.removeEventListener("hashchange", update)
  }, [])
  const query = new URLSearchParams(signedQuery())
  const client = query.get("client_id")
  // Display hint only; the server authenticates the signed requirement before resuming.
  const forced = !!client && query.has("sig") && query.has("noov_mark") && query.get("noov_local") === "1"
  const emailCode = m?.emailCode === true
  const emailUnavailable = !!m && !emailCode
  const showEmail = passwordMode || emailCode || metaLoading || (!forced && !!m?.sso)
  const [profile, setProfile] = useState(readProfile)
  const [step, setStep] = useState<Step>(() => (profile && !forced ? { kind: "saved" } : { kind: "start" }))
  const [email, setEmail] = useState(profile?.email ?? "")
  const [save, setSave] = useState(false)
  const [busy, setBusyState] = useState(false)
  // The same fact as `busy`, read when a request starts: the passkey the browser offers by itself calls `run` from an
  // effect that may be older than the last render, and must not start while another sign-in is in flight.
  const inFlight = useRef(false)
  const setBusy = (value: boolean) => { inFlight.current = value; setBusyState(value) }
  const [error, setError] = useState<string>()
  const [backup, setBackup] = useState(false)
  const [wait, setWait] = useState(0)
  const [attempt, setAttempt] = useState(0) // remounts the code boxes empty after a failed try
  const [setup, setSetup] = useState(false)
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    if (!q.has("error")) return
    const refused = q.get("error")
    q.delete("error"); q.delete("error_description")
    history.replaceState(null, "", `${location.pathname}${q.size ? `?${q}` : ""}${location.hash}`)
    setStep({ kind: "start" })
    const fromSso = refused === "account_not_linked" && pendingMethod.take() === "sso"
    setError(fromSso ? SSO_NOT_LINKED : NOT_AVAILABLE)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    getSetup(controller.signal).then((platform) => setSetup(!!platform)).catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const canSso = (address: string) => !forced && !!m?.sso && ssoDomain(m, address)
  const ssoHere = canSso(email)
  const social = forced ? undefined : m?.social
  const go = (next: Step) => { setError(undefined); setStep(next) }
  const useAnotherProfile = () => { setEmail(""); setSave(false); go({ kind: "start" }) }

  const run = async (f: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(undefined)
    try { await f() } catch (e) { setError(e instanceof Error ? e.message : "Sign-in failed"); setBusy(false); setAttempt((n) => n + 1) }
  }
  const finish = (result: Result) => {
    // Starting a new authorize request would discard the signed freshness requirement.
    if (client && !result.url) throw new Error("Signed in, but the app request could not be resumed. Start over, or go back to the app.")
    location.href = result.url ?? "/"
  }
  const callbackURL = client ? `/api/auth/oauth2/authorize?${signedQuery()}` : "/"

  const sendLink = (to: string, remember: boolean, typing = false) => run(async () => {
    await post("/sign-in/send-magic-link", { email: to, ...(remember && { remember: true }) })
    setWait(60)
    setBusy(false)
    go({ kind: "code", email: to, remember, link: true, typing })
  })
  const sendCode = (to: string, remember: boolean) => run(async () => {
    await post("/email-otp/send-verification-otp", { email: to, type: "sign-in" }, false)
    setWait(60)
    setBusy(false)
    go({ kind: "code", email: to, remember })
  })
  // One email entry point: the link email also carries a code, so links win whenever they are on.
  const sendEmail = (to: string, remember: boolean) => (m?.emailMagicLink ? sendLink : sendCode)(to, remember)
  const verifyCode = ({ email: to, remember }: Extract<Step, { kind: "code" }>, otp: string) => run(async () => {
    const result = await post("/sign-in/email-otp", { email: to, otp })
    if (remember && (!client || result.url)) writeProfile({ email: to, name: result.user?.name, method: "email" })
    finish(result)
  })
  const startSso = (hint?: string) => run(async () => {
    pendingMethod.set("sso")
    finish(await post("/sign-in/social", { provider: m?.ssoProvider ?? "authentik", callbackURL, errorCallbackURL, ...(hint && { loginHint: hint }) }))
  })
  const errorCallbackURL = `${location.pathname}${location.search}`
  const startSocial = (provider: string, remember = false) => run(async () => {
    pendingMethod.set(provider)
    finish(await post("/sign-in/social", { provider, callbackURL, errorCallbackURL }, true, remember))
  })
  const suggestion = useRef<AbortController | undefined>(undefined)
  const startPasskey = () => run(async () => {
    suggestion.current?.abort() // the browser answers one passkey request at a time
    const r = await fetch("/api/auth/passkey/generate-authenticate-options", { cache: "no-store" })
    if (!r.ok) throw new Error("Passkey sign-in is unavailable. Use your email instead.")
    let response: unknown
    // The plugin asks for "preferred" UV; the server refuses assertions without it, so require it up front.
    try { response = await passkeyCredential("get", { ...await r.json(), userVerification: "required" }) } catch { throw new Error("Passkey sign-in was cancelled or failed. Try again or use your email.") }
    finish(await post("/passkey/verify-authentication", { response }))
  })
  // WebAuthn is bound to the Auth host; on a service alias the passkey button is hidden.
  const passkeyHere = !!m && passkeySupported() && location.host === new URL(m.issuer).host
  // A browser that knows a passkey for this site offers it under the email field, without a click. Nothing is said when it
  // has none, or cannot. ponytail: the offer lasts as long as its challenge (5 minutes); after that the button still works.
  const suggest = passkeyHere && step.kind === "start" && !magic
  useEffect(() => {
    if (!suggest) return
    const mine = suggestion.current = new AbortController()
    void (async () => {
      if (!await PublicKeyCredential.isConditionalMediationAvailable?.()) return
      const r = await fetch("/api/auth/passkey/generate-authenticate-options", { cache: "no-store", signal: mine.signal })
      if (!r.ok) return
      const response = await passkeyCredential("get", { ...await r.json(), userVerification: "required" }, mine.signal, "conditional")
      void run(async () => finish(await post("/passkey/verify-authentication", { response })))
    })().catch(() => {})
    return () => mine.abort()
  }, [suggest]) // eslint-disable-line react-hooks/exhaustive-deps
  const resume = (p: Profile) => {
    setEmail(p.email)
    if (!passwordMode && p.method === "sso" && canSso(p.email)) startSso(p.email)
    else if (!passwordMode && p.method === "email" && emailCode) sendEmail(p.email, false)
    else if (!passwordMode && (p.method === "google" || p.method === "microsoft") && social?.includes(p.method)) startSocial(p.method)
    else go({ kind: "start" })
  }

  const ssoButton = (hint?: string) => (
    <Button type="button" variant="outline" className={cn(big, "border-primary/55 dark:border-primary/55")} disabled={busy} onClick={() => startSso(hint)}>
      <Building2 /> Continue with SSO
    </Button>
  )
  const foot = (
    <div className="mt-1.5 flex flex-col items-center gap-2.5 text-center text-sm text-balance">
      {profile && !forced && <button type="button" className="font-semibold text-foreground" onClick={() => go({ kind: "profiles" })}>View saved profile</button>}
      <span className="text-muted-foreground">No account? Ask your admin for an invite.</span>
    </div>
  )

  const method = profile && profileMethod(profile.method)
  const resend = (step: Extract<Step, { kind: "code" }>) => (
    <div className="mt-1.5 flex flex-col items-center gap-2.5 text-center text-sm">
      <span className="text-muted-foreground">Didn't get it?{" "}
        {wait > 0
          ? <span aria-live="polite">Resend {step.link ? "email" : "code"} in {Math.floor(wait / 60)}:{String(wait % 60).padStart(2, "0")}</span>
          : <button type="button" className="underline" disabled={busy} onClick={() => (step.link ? sendLink(step.email, step.remember, step.typing) : sendCode(step.email, step.remember))}>Resend {step.link ? "email" : "code"}</button>}
      </span>
      <button type="button" className="text-muted-foreground underline" onClick={() => go({ kind: "start" })}>Use a different email</button>
    </div>
  )
  let body: ReactNode
  if (magic) {
    body = <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault()
      if (magicRefused) return
      run(async () => {
        try {
          const result = await post("/sign-in/magic-link", { token: magic }, false)
          if (result.rememberProfile) writeProfile(result.rememberProfile)
          finish(result)
        } catch (e) { if (e instanceof InvalidMagicLink) setMagicRefused(true); throw e }
      })
    }}>
      <Title sub={!magicRefused ? "Confirm to finish signing in. The link only works in the browser profile that requested it." : undefined}>{magicRefused ? "Sign-in link unavailable" : "Confirm email sign-in"}</Title>
      {error && <Notice>{error}</Notice>}
      {!magicRefused && <Button className="min-h-11 text-sm font-semibold" disabled={busy}>{busy ? "Signing in…" : "Confirm sign-in"}</Button>}
      <a className="inline-flex min-h-11 items-center justify-center text-center text-sm underline" href={`/sign-in${location.search}`}>Start over or use an email code</a>
    </form>
  } else if (step.kind === "saved" && profile && method) {
    body = <>
      <Title>Sign in to Noovoleum</Title>
      <button type="button" disabled={busy || !AsyncResult.isSuccess(meta) && !AsyncResult.isFailure(meta)} onClick={() => resume(profile)}
        className="flex h-[46px] w-full items-center gap-2.5 rounded-md border border-muted-foreground/40 pr-3.5 pl-4 text-left text-sm font-medium hover:bg-accent disabled:opacity-60">
        <span aria-hidden="true" className="size-4 shrink-0 text-muted-foreground [&>svg]:size-full"><method.Mark /></span>
        <span className="min-w-0 flex-1 truncate">{profile.email}</span>
        <span className="ml-auto inline-flex h-[22px] shrink-0 items-center rounded-full bg-primary/15 px-2.5 text-xs font-medium text-primary">Last used</span>
        <ArrowRight className="size-4 shrink-0" />
      </button>
      {error && <Notice>{error}</Notice>}
      <Or />
      <button type="button" className="flex h-[42px] items-center justify-center rounded-md text-sm font-semibold hover:bg-accent" onClick={useAnotherProfile}>
        Sign in with another profile
      </button>
      <div className="mt-1.5 text-center text-sm text-muted-foreground">No account? Ask your admin for an invite.</div>
    </>
  } else if (step.kind === "profiles" && profile && method) {
    body = <>
      <Title sub="Kept in this browser only. You still sign in each time.">Saved profile</Title>
      <button type="button" disabled={busy || !AsyncResult.isSuccess(meta) && !AsyncResult.isFailure(meta)} onClick={() => resume(profile)}
        className="flex w-full items-center gap-2.5 rounded-md border border-muted-foreground/40 px-3.5 py-3 text-left hover:bg-accent disabled:opacity-60">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/15 text-[13px] font-semibold">{initials(profile)}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          {profile.name && <b className="font-semibold">{profile.name}</b>}
          <span className="text-[13px] break-all text-muted-foreground">{profile.email}</span>
        </span>
        <span className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-primary/15 px-2.5 text-xs font-medium text-primary">
          <span aria-hidden="true" className="size-3 [&>svg]:size-full"><method.Mark /></span>{method.label}
        </span>
        <ArrowRight className="size-4 shrink-0" />
      </button>
      {error && <Notice>{error}</Notice>}
      <Button type="button" variant="ghost" className="h-[38px] text-destructive" onClick={() => { writeProfile(null); setProfile(null); useAnotherProfile() }}>
        <X /> Remove from this device
      </Button>
      <Or />
      <button type="button" className="flex h-[42px] items-center justify-center rounded-md text-sm font-semibold hover:bg-accent" onClick={useAnotherProfile}>
        Sign in with another profile
      </button>
    </>
  } else if (step.kind === "code" && step.link && !step.typing) {
    body = <div className="flex flex-col gap-4">
      <Title sub={<>We sent a sign-in link to <b className="[overflow-wrap:anywhere] text-foreground">{step.email}</b>. Open it in this browser to finish. It expires in 5 minutes.</>}>Check your email</Title>
      {error && <Notice>{error}</Notice>}
      <Button type="button" variant="outline" className={big} disabled={busy} onClick={() => go({ ...step, typing: true })}>Use a code instead</Button>
      {resend(step)}
    </div>
  } else if (step.kind === "code") {
    body = <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault()
      verifyCode(step, String(new FormData(e.currentTarget).get("code") ?? ""))
    }}>
      <Title sub={step.link
        ? <>Enter the 6-digit code from the email sent to <b className="[overflow-wrap:anywhere] text-foreground">{step.email}</b>. It works on any device for 5 minutes.</>
        : <>We sent a 6-digit code to <b className="whitespace-nowrap text-foreground">{step.email}</b>. It expires in 5 minutes.</>}>Check your email</Title>
      <Code key={attempt} label="Sign-in code" busy={busy} onCommit={(code) => verifyCode(step, code)} />
      {error && <Notice>{error}</Notice>}
      <Button className={cn(big, "font-semibold")} disabled={busy}>{busy ? "Verifying…" : "Verify"}</Button>
      {resend(step)}
    </form>
  } else if (step.kind === "totp") {
    body = <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault()
      const code = String(new FormData(e.currentTarget).get("code") ?? "").trim()
      run(async () => finish(await post(backup ? "/two-factor/verify-backup-code" : "/two-factor/verify-totp", { code })))
    }}>
      <Title sub={backup ? "Enter one of your backup codes." : "Enter the 6-digit code from your authenticator app."}>Two-factor authentication</Title>
      {backup
        ? <Input key="backup" name="code" aria-label="Backup code" autoComplete="one-time-code" maxLength={64} required autoFocus className={big} />
        : <Code key={`totp-${attempt}`} label="Authenticator code" busy={busy} onCommit={(code) => run(async () => finish(await post("/two-factor/verify-totp", { code })))} />}
      {error && <Notice>{error}</Notice>}
      <Button className={cn(big, "font-semibold")} disabled={busy}>{busy ? "Verifying…" : "Verify"}</Button>
      <div className="mt-1.5 flex flex-col items-center gap-2.5 text-sm">
        <button type="button" className="text-muted-foreground underline" onClick={() => { setBackup(!backup); setError(undefined) }}>{backup ? "Use an authenticator code" : "Use a backup code"}</button>
        <a className="text-muted-foreground underline" href={location.pathname + location.search + location.hash}>Start over</a>
      </div>
    </form>
  } else {
    body = <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault()
      const to = email.trim().toLowerCase()
      if (!passwordMode) {
        if (emailCode) sendEmail(to, !forced && save)
        else if (emailUnavailable && to && canSso(to)) startSso(to)
        return
      }
      const password = String(new FormData(e.currentTarget).get("password") ?? "")
      run(async () => {
        const result = await post("/sign-in/email", { email: to, password })
        if (result.twoFactorRedirect) { setBusy(false); go({ kind: "totp" }); return }
        finish(result)
      })
    }}>
      <Title sub={forced ? "The app that sent you here needs you to confirm it’s you." : undefined}>{forced ? "Sign in again" : "Sign in to Noovoleum"}</Title>
      {error && <Notice>{error}</Notice>}
      {!!social?.length && <div className={cn("grid gap-2", social.length > 1 && "grid-cols-2")}>
        {social.filter((id) => SOCIAL[id]).map((id) => {
          const { label, Mark } = SOCIAL[id]!
          return <Button key={id} type="button" variant="outline" className={cn(big, "px-2")} disabled={busy} onClick={() => startSocial(id, !passwordMode && save)}><Mark />{label}</Button>
        })}
      </div>}
      {passkeyHere && <Button type="button" variant="outline" className={big} disabled={busy} onClick={startPasskey}><Fingerprint /> Sign in with a passkey</Button>}
      {showEmail && (!!social?.length || passkeyHere) && <Or />}
      {showEmail && <>
        <label htmlFor="email" className="sr-only">Email</label>
        <Input id="email" name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete={passkeyHere ? "username webauthn" : "username"}
          placeholder="you@company.com" required={passwordMode || emailCode} autoFocus className={cn(big, "px-3")} />
      </>}
      {passwordMode && <>
        <label htmlFor="password" className="sr-only">Password</label>
        <Input id="password" name="password" type="password" autoComplete="current-password" placeholder="Password" required minLength={12} className={cn(big, "px-3")} />
      </>}
      {(emailCode || !!social?.length) && !passwordMode && !forced && <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={save} onCheckedChange={(next) => setSave(next === true)} className="mt-0.5" />
        Remember my sign-in method on this device
      </label>}
      {!passwordMode && metaFailed && <>
        <Notice>Could not load sign-in options.</Notice>
        <Button type="button" variant="outline" disabled={meta.waiting} onClick={refreshMeta}>Retry</Button>
      </>}
      {!passwordMode && emailUnavailable && <Notice>Email codes are unavailable right now.</Notice>}
      {(passwordMode || emailCode || metaLoading) && <Button className={cn(big, "font-semibold")} disabled={busy || (!emailCode && !passwordMode)}>
        {passwordMode ? <><KeyRound /> {busy ? "Signing in…" : "Sign in"}</> : busy ? "Sending…" : "Continue with email"}
      </Button>}
      {ssoHere && ssoButton(email.trim() || undefined)}
      {foot}
      {setup && <p className="mt-2 border-t pt-3.5 text-center text-[13px]">
        <a href="/setup" className="inline-flex min-h-11 items-center font-semibold text-primary no-underline">Set up the first instance owner</a>
      </p>}
    </form>
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-background px-6 py-10 max-[420px]:justify-start max-[420px]:px-4 max-[420px]:py-7">
      <div className="flex w-full max-w-[368px] flex-col gap-4">
        <a href="/" aria-label="Noovoleum" className="self-center"><AppIcon appId="auth" className="size-9" /></a>
        {body}
        {forced && <a className="inline-flex min-h-11 items-center justify-center text-sm text-muted-foreground underline" href={`/v1/sign-in/cancel?${signedQuery()}`}>Back to the app</a>}
      </div>
    </main>
  )
}
