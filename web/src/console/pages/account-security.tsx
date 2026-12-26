import { useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Building2, Fingerprint, Monitor, Plug, Smartphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConfirmButton } from "../confirm"
import { CopyValue, SettingRow, SettingsCard } from "../components/setting-row"
import { Picture } from "../components/picture"
import { PageHeader, SectionHeader, useMe } from "../shell"
import { meAtom, metaAtom } from "../data"
import { Code, SOCIAL, passkeySupported, ssoDomain } from "../sign-in"
import { AddPasskey, ConfirmIdentity, MailedCodePrompt, PinForm, useMailedCode, type Proof } from "./access"
import { ApiError, json } from "../directory-data"
import type { Grant } from "../components/grant-picker"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

const call = async <A,>(path: string, body?: unknown): Promise<A> => {
  const r = await fetch(`/api/auth${path}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  const j = await r.json().catch(() => ({})) as A & { message?: string; code?: string }
  if (r.status === 403 && j.code === "SESSION_NOT_FRESH") throw new Error("Sign in again first. This needs a sign-in from the last 24 hours.")
  if (!r.ok) throw new Error(j.message ?? "Could not complete that.")
  return j
}

/** Linked identities and the local password: which of them can sign in, and whether enrolment still needs the password. */
const linkedAccounts = { queryKey: ["linked-accounts"], queryFn: () => call<{ id: string; providerId: string }[]>("/list-accounts").then((a) => (Array.isArray(a) ? a : [])) }
/** The console's proof that the verify step confirmed the backup codes the page received. */
const bind = async (codes: string[]) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(codes)))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** One page action at a time: busy while it runs, its message or error afterwards. */
const useAction = (initialError = "") => {
  const [busy, setBusy] = useState(false), [done, setDone] = useState(""), [error, setError] = useState(initialError)
  const run = async (f: () => Promise<string | void>) => {
    setBusy(true); setError(""); setDone("")
    try { setDone((await f()) || "") } catch (e) { setError(e instanceof Error ? e.message : "Could not complete that.") } finally { setBusy(false) }
  }
  return { busy, done, error, run }
}
const Notes = ({ done, error }: { done: string; error: string }) => <>
  {done && <p role="status" className="text-sm">{done}</p>}
  {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
</>

/** Your profile in every Noovoleum app. The email address is the sign-in identity and stays read-only. */
export function AccountGeneral() {
  const { user } = useMe()
  const refreshMe = useAtomRefresh(meAtom)
  const { busy, done, error, run } = useAction()
  const [name, setName] = useState(user.name), [username, setUsername] = useState(user.username ?? "")
  const changed = name.trim() !== user.name || username !== (user.username ?? "")
  return <>
    <PageHeader title="General" description="Your profile in every Noovoleum app." />
    <form onSubmit={(event) => {
      event.preventDefault()
      void run(async () => {
        if (!name.trim()) throw new Error("Enter a name.")
        if (username !== (user.username ?? "")) await json("/v1/engine/me", { method: "PATCH", body: JSON.stringify({ username }) })
        if (name.trim() !== user.name) await call("/update-user", { name: name.trim() })
        setName(name.trim())
        refreshMe()
        return "Saved."
      })
    }}>
      <SettingsCard footer={<><Notes done={done} error={error} /><Button className="ml-auto" disabled={busy || !changed}>{busy ? "Saving…" : "Save changes"}</Button></>}>
        <SettingRow label="Avatar" hint="Shown in Auth, cropped to a square">
          <Picture image={user.image} name={user.name} url="/v1/engine/me/avatar" canEdit onSaved={refreshMe} />
        </SettingRow>
        <SettingRow label="Display name" htmlFor="account-name"><Input id="account-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" required className="max-w-sm" /></SettingRow>
        <SettingRow label="Username" htmlFor="account-username" hint="Lowercase letters, numbers and hyphens">
          <Input id="account-username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} maxLength={39} autoCapitalize="none" spellCheck={false} className="max-w-sm font-mono text-sm" />
        </SettingRow>
        <SettingRow label="Email address" hint="You sign in with this, so it can’t be changed here"><span className="[overflow-wrap:anywhere]">{user.email}</span></SettingRow>
        <SettingRow label="User ID" hint="For support and integrations"><CopyValue value={user.id} label="user ID" /></SettingRow>
      </SettingsCard>
    </form>
  </>
}

/** Removing a passkey takes the same confirmation as adding one, in the request that removes it. */
function RemovePasskey({ id, name, close, removed }: { id: string; name: string; close: () => void; removed: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const remove = async (proof: Proof) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      await json("/api/auth/passkey/delete-passkey", { method: "POST", headers: { "x-auth-confirm": JSON.stringify(proof) }, body: JSON.stringify({ id }) })
      removed()
    } catch (e) { setError(e instanceof Error ? e.message : "Could not remove the passkey."); setAttempt((n) => n + 1) } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader><DialogTitle>Remove {name}</DialogTitle><DialogDescription>It will no longer sign you in or confirm anything.</DialogDescription></DialogHeader>
    <ConfirmIdentity purpose="passkey" submit="Remove" busy={busy} error={error} setError={setError} attempt={attempt} onProof={(proof) => void remove(proof)} onCancel={close} />
  </DialogContent></Dialog>
}

/** The PIN confirms actions; it never signs in, so it has its own card. There is no way to remove it, only to change it. */
function Pin() {
  const me = useMe()
  const refreshMe = useAtomRefresh(meAtom)
  const [open, setOpen] = useState(false), [done, setDone] = useState("")
  const label = me.pin ? "Change PIN" : "Set a PIN"
  return <section className="max-w-3xl space-y-3 rounded-lg border bg-card p-4">
    <div className="flex items-center gap-3"><div className="flex-1"><SectionHeader title="PIN" description={me.pin ? "Set. Confirms actions while you’re signed in." : "Confirms actions while you’re signed in."} /></div>
      <Button size="sm" variant="outline" onClick={() => { setDone(""); setOpen(true) }}>{label}</Button></div>
    {done && <p role="status" className="text-sm">{done}</p>}
    {open && <Dialog open onOpenChange={setOpen}><DialogContent>
      <DialogHeader><DialogTitle>{label}</DialogTitle><DialogDescription className="sr-only">Six digits, entered twice.</DialogDescription></DialogHeader>
      <PinForm onCancel={() => setOpen(false)} saved={() => { setOpen(false); setDone("PIN saved."); refreshMe() }} />
    </DialogContent></Dialog>}
  </section>
}

/** Sign-in methods: link or unlink SSO, Google or Microsoft (same email, signed in), add or remove passkeys. Linked methods
 *  are the only way Google and Microsoft can sign in; they never create an account. SSO also creates one on a first login, and
 *  an account that already exists links it here. A new SSO link is offered where the sign-in page offers the button, on this
 *  installation's SSO domains; a link that already exists stays listed, so it can be removed. The last way to sign in cannot
 *  be removed (the server refuses it too: signin-lock.ts keepSignIn). */
function SignInMethods({ email }: { email: string }) {
  const meta = useAtomValue(metaAtom)
  const me = useMe(), refreshMe = useAtomRefresh(meAtom) // it says whether a passkey can confirm an action
  const [adding, setAdding] = useState(false), [removing, setRemoving] = useState<{ id: string; name: string }>()
  const social = AsyncResult.isSuccess(meta) ? meta.value.social ?? [] : []
  const accounts = useQuery(linkedAccounts)
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: () => call<{ id: string; name?: string | null; createdAt?: string }[]>("/passkey/list-user-passkeys").then((a) => (Array.isArray(a) ? a : [])) })
  // A failed Google/Microsoft link returns here with ?error=… (Better Auth's errorCallbackURL); say so once.
  const { busy, done, error, run } = useAction((() => {
    const code = new URLSearchParams(location.search).get("error")
    if (!code) return ""
    return code === "unable_to_link_account"
      ? "Linking didn't finish: your organization's sign-in provider didn't confirm your email address as verified, or your sign-in here had changed. Start again, and ask your administrator if it keeps failing."
      : code === "account_already_linked_to_different_user"
      ? "That account is already linked to another Noovoleum user. Link a different account here, or sign in as that user instead."
      : "Linking didn't finish. Use an account with the same email address, then try again."
  })())
  const linked = new Map(accounts.data?.map((a) => [a.providerId, a.id]))
  // Every way in, as the server counts them (signin-lock.ts keepSignIn): the password, linked accounts whose provider is configured
  // here (Google / Microsoft from /v1/meta, the SSO provider), passkeys, and the email code where this installation sends one.
  const info = AsyncResult.isSuccess(meta) ? meta.value : undefined
  const emailCode = !!info?.emailCode
  // SSO first, then the social providers: one row template for every provider that can be linked here.
  const providers = [
    // Offered on the SSO domains. A link that already exists stays listed whatever the domains say now, so it can be unlinked.
    ...(info?.sso && (ssoDomain(info, email) || linked.has(info.ssoProvider)) ? [{ id: info.ssoProvider, label: "SSO", Mark: Building2 }] : []),
    ...social.filter((id) => SOCIAL[id]).map((id) => ({ id, ...SOCIAL[id]! })),
  ]
  const configured = (providerId: string) => providerId === "credential" || social.includes(providerId) || (!!info?.sso && providerId === info.ssoProvider)
  const live = (accounts.data ?? []).filter((a) => configured(a.providerId))
  const ways = live.length + (passkeys.data?.length ?? 0) + (emailCode ? 1 : 0)
  const loading = accounts.isPending || passkeys.isPending
  const last = loading || ways <= 1
  // The last way to confirm stays too (server: signin-lock.ts last_factor).
  const lastFactor = passkeys.data?.length === 1 && !me.pin && !(me.mfaEnabled && me.authenticator !== false)
  // Name the one way left, so "only way to sign in" always points at something on the page or in the account.
  // With only the email code left there is nothing here to remove, so nothing to explain (R-pr69-r2 n1).
  const only = live[0] ? (live[0].providerId === "credential" ? "Your password" : SOCIAL[live[0].providerId]?.label ?? "Noovoleum SSO")
    : passkeys.data?.length ? "Your passkey" : undefined
  return <section className="max-w-3xl space-y-3 rounded-lg border bg-card p-4">
    <SectionHeader title="Sign-in methods" description={<>{emailCode && "Your email code always works. "}Linked accounts must use the same email address as this account.</>} />
    <ul className="divide-y rounded-md border">
      {providers.map(({ id, label, Mark }) => {
        const accountId = linked.get(id)
        return <li key={id} className="flex flex-wrap items-center gap-3 p-3 text-sm [&_svg]:size-4">
          <Mark /><span className="flex-1">{label}</span>
          {accountId ? <>
            <span className="text-muted-foreground">Linked</span>
            <ConfirmButton size="sm" variant="outline" mode="double" label="Unlink" aria-label={`Unlink ${label}`} disabled={busy || last}
              description={`${label} will no longer sign in to this account.`}
              onConfirm={() => run(async () => { await call("/unlink-account", { accountId }); await accounts.refetch(); return `${label} unlinked.` })} />
          </> : <Button size="sm" variant="outline" disabled={busy || accounts.isPending} onClick={() => run(async () => {
              const r = await call<{ url?: string }>("/link-social", { provider: id, callbackURL: "/account/security", errorCallbackURL: "/account/security" })
              if (r.url) location.href = r.url
            })}>Link</Button>}
        </li>
      })}
      <li className="flex items-center gap-3 p-3 text-sm">
        <Fingerprint className="size-4" /><span className="flex-1">Passkeys{passkeys.data?.length ? ` · ${passkeys.data.length} added` : ""}</span>
        {passkeySupported() && <Button size="sm" variant="outline" disabled={busy} onClick={() => setAdding(true)}>Add passkey</Button>}
      </li>
      {passkeys.data?.map((p) => <li key={p.id} className="flex flex-wrap items-center gap-3 p-3 pl-10 text-sm">
        <span className="min-w-0 flex-1">{p.name || "Passkey"}{p.createdAt && <span className="block text-xs text-muted-foreground">Added {new Date(p.createdAt).toLocaleDateString()}</span>}</span>
        <Button size="sm" variant="outline" aria-label={`Remove ${p.name || "Passkey"}`} disabled={busy || last || lastFactor} onClick={() => setRemoving({ id: p.id, name: p.name || "Passkey" })}>Remove</Button>
      </li>)}
    </ul>
    {!loading && ways <= 1 && only && <p role="status" className="text-sm text-muted-foreground">{only} is your only way to sign in, so it can't be removed. Add another method first.</p>}
    {!last && lastFactor && <p role="status" className="text-sm text-muted-foreground">Add another passkey or a PIN before you remove this one.</p>}
    {adding && <Dialog open onOpenChange={setAdding}><DialogContent>
      <DialogHeader><DialogTitle>Add a passkey</DialogTitle><DialogDescription>It signs you in and confirms actions.</DialogDescription></DialogHeader>
      <AddPasskey onCancel={() => setAdding(false)} added={() => { setAdding(false); void run(async () => { await passkeys.refetch(); refreshMe(); return "Passkey added." }) }} />
    </DialogContent></Dialog>}
    {removing && <RemovePasskey {...removing} close={() => setRemoving(undefined)} removed={() => { setRemoving(undefined); void run(async () => { await passkeys.refetch(); refreshMe(); return "Passkey removed." }) }} />}
    <Notes done={done} error={error} />
  </section>
}

/** Browser and system from the user agent: enough to recognise a device, never the address it came from. */
const device = (ua?: string | null) => {
  const browser = !ua ? "Browser" : /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser"
  const system = !ua ? "" : /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : ""
  return { label: system ? `${browser} on ${system}` : browser, phone: /iPhone|Android.*Mobile/.test(ua ?? "") }
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

/** Where you're signed in, with sign-out for one device or for all the others. The page never shows an IP address. */
export function AccountDevices() {
  const sessions = useQuery({
    queryKey: ["my-sessions"],
    queryFn: async () => {
      const [list, current] = await Promise.all([
        call<{ id: string; token: string; createdAt: string; expiresAt: string; userAgent?: string | null }[]>("/list-sessions"),
        call<{ session?: { id: string } } | null>("/get-session"),
      ])
      return { list: Array.isArray(list) ? list : [], current: current?.session?.id }
    },
  })
  const connections = useQuery(connectionsQuery)
  const { busy, done, error, run } = useAction()
  const list = sessions.data?.list ?? []
  // No MCP address answers an empty list: then nothing can be connected.
  const someConnection = connections.data?.some((a) => a.kind === "app") ?? false
  return <><PageHeader title="Devices" description="Where you’re signed in. Sign out any you don’t recognize." /><section className="max-w-3xl space-y-3 rounded-lg border bg-card p-4">
    {sessions.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading sessions…</p>
      : sessions.isError ? <p role="alert" className="text-sm text-destructive">{sessions.error instanceof Error ? sessions.error.message : "Could not load your sessions."}</p>
      : <ul className="divide-y rounded-md border">
        {list.map((s) => {
          const { label, phone } = device(s.userAgent), here = s.id === sessions.data?.current, Icon = phone ? Smartphone : Monitor
          return <li key={s.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            <Icon aria-hidden className="size-4" />
            <span className="min-w-0 flex-1">{label}{here && <span className="ml-2 rounded-full border px-2 py-0.5 text-xs">This device</span>}
              <span className="block text-xs text-muted-foreground">Signed in {when(s.createdAt)} · expires {when(s.expiresAt)}</span></span>
            {!here && <ConfirmButton size="sm" variant="outline" mode="double" label="Sign out" aria-label={`Sign out ${label}`} disabled={busy}
              description="Apps and agents approved in this sign-in disconnect."
              onConfirm={() => run(async () => { await call("/revoke-session", { token: s.token }); await Promise.all([sessions.refetch(), connections.refetch()]); return "Device signed out." })} />}
          </li>
        })}
      </ul>}
    {/* The list fails when this sign-in is older than a day; ending the others still works then, and also when the connections cannot be read. */}
    {(list.length > 1 || sessions.isError || connections.isError || someConnection) && <ConfirmButton variant="outline" mode="double" label="Sign out everywhere else" disabled={busy}
      description="Also disconnects apps and agents with access to your apps."
      onConfirm={() => run(async () => { await call("/revoke-other-sessions", {}); await Promise.all([sessions.refetch(), connections.refetch()]); return "Signed out everywhere else." })} />}
    <Notes done={done} error={error} />
  </section></>
}

/** What acts as a person: apps, agents and automations. Whether there is an MCP address at all is the shell's question (it asks
 *  the proposals address, once, for Approvals and Connections together); a 404 here then only means nothing can be connected. */
export const connectionsQuery = {
  queryKey: ["mcp-connections"], retry: false,
  queryFn: () => json<Connection[]>("/v1/mcp/connections").catch((e) => { if (e instanceof ApiError && e.status === 404) return []; throw e }),
}
export type Connection = { id: string; name: string | null; kind: "admin" | "app"; created_at: string; used: string | null; browser: string | null; grants: Grant[] }

/** Apps, agents and automations that act as you, with only the access you gave them, and a way to end one. */
export function AccountConnections() {
  const connections = useQuery(connectionsQuery)
  const { busy, done, error, run } = useAction()
  // Read once, and only when there is an answer: on the first render, before any, `data` is undefined.
  const list = connections.data ?? []
  return <><PageHeader title="Connections" description="Apps, agents and automations that act as you, with only the access you gave them. One that isn’t used for 30 days disconnects." /><section className="max-w-3xl space-y-3 rounded-lg border bg-card p-4">
    {connections.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading connections…</p>
      : connections.isError ? <p role="alert" className="text-sm text-destructive">Could not load your connections.</p>
      : !list.length ? <p className="text-sm text-muted-foreground">Nothing is connected.</p>
      : <ul className="divide-y rounded-md border">
      {list.map((a) => <li key={a.id} className="flex flex-wrap items-start gap-3 p-3 text-sm">
        <Plug aria-hidden className="mt-0.5 size-4" />
        <div className="min-w-0 flex-1">{a.name || "Agent"}
          <span className="block text-xs text-muted-foreground">Approved {when(a.created_at)}{a.browser && ` in ${device(a.browser).label}`}{a.used && <span className="block">Last used {when(a.used)}</span>}</span>
          {a.grants.map((g) => <dl key={g.app} className="mt-2 grid gap-1 text-xs">
            <dt className="font-medium">{g.name}</dt>
            {g.resources.map((r) => <dd key={r.name} className="text-muted-foreground">{r.name}: {r.actions.map((x) => x.label.toLowerCase()).join(", ")}</dd>)}
          </dl>)}
        </div>
        <ConfirmButton size="sm" variant="outline" mode="double" label="Disconnect" aria-label={`Disconnect ${a.name || "agent"}`} disabled={busy}
          description="It stops at once and has to ask you again."
          onConfirm={() => run(async () => { await json(`/v1/mcp/connections/${a.id}`, { method: "DELETE" }); await connections.refetch(); return `${a.name || "Agent"} disconnected.` })} />
      </li>)}
    </ul>}
    {list.length > 0 && <p className="text-xs text-muted-foreground">To change what one of them may do, connect it again.</p>}
    <Notes done={done} error={error} />
  </section></>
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
        totp_already_set_up: "This authenticator is already set up. Reload this page to check it.",
        TOTP_ALREADY_ENABLED: "This authenticator is already set up. Reload this page to check it.",
      }
      const code = body.code ?? ""
      const startOver = emailed ? refusals[code] : undefined
      const refusal = startOver || waits[code] || changed[code]
      if (startOver) { setSetup(undefined); setEnrol(""); setAttempt((n) => n + 1) }
      if (changed[code]) setSetup(undefined)
      if (!refusal && confirming && (res.status === 409 || (res.ok && res.headers.get("x-auth-enrollment-confirmed") !== "true"))) {
        setSetup(undefined); setEnrol("")
        throw new Error("Could not confirm these backup codes. Reload this page to check your setup before trying again.")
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
  return <><PageHeader title="Security" description="How you sign in, and how you confirm sensitive changes." />
    <SignInMethods email={me.user.email} />
    <Pin />
    <section className="max-w-3xl space-y-3 rounded-lg border bg-card p-4">
    <SectionHeader title="Authenticator app" description="Critical actions ask for a code from this app instead of your password." />
    {confirmed ? <>
      <p role="status">Authenticator enabled. Keep these single-use backup codes somewhere safe. They cannot authorize System changes.</p>
      {setup && <ul className="grid gap-1 font-mono text-sm sm:grid-cols-2">{setup.backupCodes.map((code) => <li key={code}>{code}</li>)}</ul>}
      <Button onClick={() => { setSetup(undefined); location.replace("/") }}>Done</Button>
    </> : support || (me.mfaEnabled && me.authenticator === false)
      ? <p role="alert" className="text-sm">We can’t set up an authenticator on this account right now. Contact support.</p>
    : me.mfaEnabled ? <p className="text-sm">Authenticator enabled.</p> : noEmail
      ? <p className="text-sm">Adding an authenticator needs a code by email, and email codes aren’t available here.</p>
      : <form ref={setForm} onSubmit={submit}>
      <fieldset disabled={busy} className="space-y-3">
        {setup && notice && <p role="status" className="text-sm">{notice}</p>}
        {setup ? <>
          <p className="text-sm">Add this key in your authenticator app using the time-based option, then enter its six-digit code.</p>
          <Field><FieldLabel>Setup key</FieldLabel><Input readOnly value={new URL(setup.totpURI).searchParams.get("secret") ?? ""} onFocus={(e) => e.currentTarget.select()} /></Field>
          <Field><FieldLabel>Authenticator code</FieldLabel><Input name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" required /></Field>
        </> : <>{hasPassword ? <Field><FieldLabel>Your password</FieldLabel><Input type="password" name="password" autoComplete="current-password" maxLength={128} required /></Field>
            : emailed && <><MailedCodePrompt email={me.user.email} mail={mail} onSend={send} /><Code key={attempt} label="Email code" busy={busy} onCommit={() => form?.requestSubmit()} /></>}</>}
        {metaFailed && <div role="alert" className="flex items-center gap-3 text-sm">Could not check whether email codes are available.
          <Button type="button" variant="outline" onClick={refreshMeta}>Retry</Button></div>}
        {!metaFailed && unavailable && <p role="status" className="text-sm text-muted-foreground">Checking available setup methods…</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button disabled={busy || unavailable}>{busy ? "Working…" : setup ? "Verify setup" : "Set up authenticator"}</Button>
      </fieldset>
    </form>}
    </section>
  </>
}
