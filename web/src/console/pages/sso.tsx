import { useId, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Fingerprint, Plus } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { PageHeader, useMe } from "../shell"
import { ConfirmButton } from "../confirm"
import { ApiError, json } from "../directory-data"
import { ConfirmUserAction, type UserAction } from "./access"

// Organization single sign-on (design/sso-self-serve.md §5): one OIDC connection per organization. Reads need
// sso:connection:read (or a platform role); every write needs sso:connection:manage, the confirm gesture and a
// step-up code, carried by the same dialog as every other critical action (ConfirmUserAction).
const MANAGE = "sso:connection:manage"
const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
const touch = "max-md:h-11 pointer-coarse:h-11"
const key = (orgId: string) => ["sso", orgId] as const
const url = (providerId?: string, action = "") => `/v1/engine/sso/connections${providerId ? `/${encodeURIComponent(providerId)}${action}` : ""}`

type Connection = {
  providerId: string; organizationId: string; domain: string; domainVerified: boolean; domainVerificationToken?: string | null
  issuer: string; links: number; txtHost?: string; linkCallbackUrl?: string
  oidcConfig: { discoveryEndpoint?: string; clientId?: string; pkce?: boolean } | null
}
type Refused = Error & { code?: string }

/** Every refusal code the connection endpoints answer, in one plain sentence each. */
const REFUSALS: Record<string, string> = {
  invalid_domain: "Enter the email domain as a bare name such as example.com, with no @, path or spaces.",
  provider_id_reserved: "That provider ID is reserved for another sign-in method. Choose a different one.",
  domain_unclaimable: "That domain belongs to the platform’s own staff sign-in, so an organization can’t claim it.",
  conflict: "This organization already has a connection, or that provider ID or domain is already in use.",
  discovery_failed: "We couldn’t fetch the discovery URL. Check the address and that the identity provider is reachable.",
  discovery_incomplete: "The discovery document is missing endpoints we need (authorization, token or signing keys). Use the identity provider’s OpenID Connect discovery URL.",
  confirm_required: "Use the press-and-hold button to confirm, then try again.",
  step_up_required: "This needs a fresh code from your authenticator app or email. Try again.",
  invalid_request: "The request was incomplete. Check every field and try again.",
  invalid_discovery_url: "Enter the discovery URL starting with https://.",
  invalid_client_id: "Enter the client ID from your identity provider.",
  invalid_client_secret: "Enter the client secret from your identity provider. It is never shown again, so enter it each time you save.",
  identity_conflict: "This connection has linked accounts: its issuer and sign-in endpoints cannot change. Delete and re-register instead.",
  domain_not_proved: "No TXT record found yet — DNS can take a few minutes.",
  no_challenge: "Challenge the domain first, then publish the TXT record it shows.",
  challenge_changed: "The challenge changed while verifying. Use the new TXT value and verify again.",
  confirm_mismatch: "That isn’t the organization’s exact name. Nothing was deleted.",
  account_stranded: "Some accounts would keep no way to sign in.",
  forbidden: "You don’t have permission to change this connection.",
  not_found: "This connection no longer exists.",
  step_up_replayed: "That code was already used. Wait for the next one and enter it fresh.",
  step_up_rate_limit: "Too many attempts. Wait a few minutes, then request a new code.",
}

function refusal(e: Refused) {
  const code = e.code ?? ""
  if (code === "account_stranded" && e instanceof ApiError) {
    // The server returns the names top-level; `detail.accounts` is accepted too. Body may be JSON null (F7).
    const found = e.body?.accounts ?? (typeof e.body?.detail === "object" ? (e.body.detail as { accounts?: unknown })?.accounts : undefined)
    const emails = Array.isArray(found) ? found.filter((a): a is string => typeof a === "string") : []
    if (emails.length) return `These accounts would keep no way to sign in: ${emails.join(", ")}.`
  }
  return REFUSALS[code] ?? e.message
}

/** `back` handler for ConfirmUserAction: a nameable refusal closes the code dialog, shows the caller's message and
 *  refreshes the list — a refusal like not_found or identity_conflict reflects server state another actor changed
 *  (review F8), so the stale row must not sit there inviting a repeat. The step-up family stays inside the dialog,
 *  which words it itself and lets the operator retry. */
const take = (show: (message: string) => void, refresh?: () => void) => (e: Refused) => {
  const code = e.code ?? ""
  if (code === "step_up_required" || !Object.hasOwn(REFUSALS, code)) return false
  show(refusal(e))
  refresh?.()
  return true
}

async function copy(value: string) {
  try { await navigator.clipboard.writeText(value); toast.success("Copied") }
  catch { toast.error("Could not copy. Select the value and copy it manually.") }
}

function ConnectionDialog({ orgId, existing, close, refresh }: { orgId: string; existing?: Connection; close: () => void; refresh: () => Promise<unknown> }) {
  const id = useId()
  const [providerId, setProviderId] = useState(existing?.providerId ?? "")
  const [domain, setDomain] = useState(existing?.domain ?? "")
  const [discoveryUrl, setDiscoveryUrl] = useState(existing?.oidcConfig?.discoveryEndpoint ?? "")
  const [clientId, setClientId] = useState(existing?.oidcConfig?.clientId ?? "")
  const [clientSecret, setClientSecret] = useState("")
  const [pkce, setPkce] = useState(existing?.oidcConfig?.pkce ?? true)
  const [error, setError] = useState("")
  const [step, setStep] = useState<UserAction>()
  const idOk = existing !== undefined || CONNECTION_ID.test(providerId)
  const valid = idOk && !!domain.trim() && !!discoveryUrl.trim() && !!clientId.trim() && !!clientSecret
  const label = existing ? "Save connection" : "Create connection"
  // The draft lives here, not in the dialog body: the code dialog replaces the form while it is open and hands it back,
  // untouched, with the refusal when the server says no.
  const begin = () => {
    setError("")
    setStep({
      title: label,
      description: existing
        ? "Saving checks the discovery URL again and replaces the stored client secret. A new domain must be proved again."
        : "Creating checks the discovery URL once and stores what it finds. The domain signs nobody in until its TXT record is proved.",
      url: url(existing?.providerId), method: "POST",
      fields: { ...(existing ? {} : { organizationId: orgId, providerId }), domain: domain.trim(), discoveryUrl: discoveryUrl.trim(), clientId: clientId.trim(), clientSecret, pkce, confirm: true },
      back: take((message) => { setError(message); setStep(undefined) }, () => void refresh()),
      onSuccess: () => { toast.success(existing ? "Connection saved" : "Connection created. Challenge the domain next."); close() },
    })
  }
  const field = (name: string, text: string, value: string, set: (v: string) => void, extra: { type?: string; placeholder?: string; disabled?: boolean; hint?: string } = {}) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{text}</Label>
      <Input id={`${id}-${name}`} type={extra.type ?? "text"} value={value} onChange={(e) => set(e.target.value)} placeholder={extra.placeholder}
        disabled={extra.disabled} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={2048} className={touch} />
      {extra.hint && <p className="text-xs text-muted-foreground">{extra.hint}</p>}
    </div>
  )
  return <>
    <Dialog open={!step} onOpenChange={(open) => { if (!open && !step) close() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${existing.providerId}` : "Add connection"}</DialogTitle>
          <DialogDescription>An OpenID Connect identity provider for this organization’s email domain. Press and hold to continue; you’ll confirm with a code next.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(e) => e.preventDefault()}>
          {field("provider", "Provider ID", providerId, (v) => setProviderId(v.toLowerCase()), { disabled: existing !== undefined,
            hint: existing ? "The provider ID can’t change." : "Lowercase letters, digits and dashes. It can’t be changed later." })}
          {field("domain", "Email domain", domain, setDomain, { placeholder: "example.com", hint: "Exact domain only; subdomains are not included." })}
          {field("discovery", "Discovery URL", discoveryUrl, setDiscoveryUrl, { placeholder: "https://idp.example.com/.well-known/openid-configuration" })}
          {field("client", "Client ID", clientId, setClientId)}
          {field("secret", "Client secret", clientSecret, setClientSecret, { type: "password", hint: "Write-only: it is never shown again, so enter it each time you save." })}
          <div className="flex items-center gap-2">
            <Switch id={`${id}-pkce`} checked={pkce} onCheckedChange={setPkce} aria-label="Use PKCE" />
            <Label htmlFor={`${id}-pkce`}>Use PKCE <span className="font-normal text-muted-foreground">(recommended)</span></Label>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" className={`${touch} h-11`} onClick={close}>Cancel</Button>
            <ConfirmButton mode="hold" label={label} disabled={!valid} className={`${touch} h-11`} description="Then confirm with a code." onConfirm={begin} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {step && <ConfirmUserAction action={step} close={() => setStep(undefined)} refresh={refresh} />}
  </>
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd className="[overflow-wrap:anywhere]">{children}</dd></div>
}

function TxtPanel({ c }: { c: Connection }) {
  const host = c.txtHost ?? `_noovoleum-auth.${c.domain}`
  const value = c.domainVerificationToken ?? ""
  return <div role="group" aria-label={`DNS record for ${c.providerId}`} className="mx-4 mb-3 grid gap-2 rounded-md border border-tone-warning/40 bg-muted/40 p-3 text-sm">
    <p className="font-medium">Add this TXT record at your DNS provider, then press Verify domain.</p>
    {([["TXT host", host], ["TXT value", value]] as const).map(([label, text]) => <div key={label} className="flex min-w-0 items-center gap-2">
      <span className="w-20 shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">{text}</code>
      <Button type="button" variant="outline" size="sm" className={touch} aria-label={`Copy ${label}`} onClick={() => void copy(text)}><Copy aria-hidden /> Copy</Button>
    </div>)}
    <p className="text-xs text-muted-foreground">DNS changes can take a few minutes to show up.</p>
  </div>
}

export function SsoPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const cache = useQueryClient()
  const org = me.orgs.find((o) => o.id === orgId)
  // ponytail: the capability is read from this member's own org entry; an ancestor's subtree grant is not shown here
  // (the server still allows it). Surface it through /v1/me if that case matters.
  const canManage = !!org?.permissions.includes(MANAGE)
  const [dialog, setDialog] = useState<"create" | Connection>()
  const [step, setStep] = useState<UserAction>()
  const [notice, setNotice] = useState("")
  const query = useQuery({
    queryKey: [...key(orgId), me.user.id], retry: false, staleTime: 0,
    queryFn: ({ signal }) => json<{ items: Connection[] }>(`${url()}?${new URLSearchParams({ orgId })}`, { signal }),
  })
  const refresh = () => cache.invalidateQueries({ queryKey: key(orgId) })
  const items = query.data?.items ?? []
  const act = (title: string, description: ReactNode, c: Connection, action: string, fields: Record<string, unknown>, done: string) => {
    setNotice("")
    setStep({ title, description, url: url(c.providerId, action), method: "POST", fields, back: take(setNotice, () => void refresh()), onSuccess: () => toast.success(done) })
  }
  // One connection per organization (server-enforced): creation lives in the empty state only, so the header carries
  // no add action that could only ever end in a conflict refusal (review F2).
  const add = <Button className={touch} onClick={() => { setNotice(""); setDialog("create") }}><Plus aria-hidden />Add connection</Button>
  const denied = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403)
  return <>
    <PageHeader title="Single sign-on" description="Let people at your email domain sign in with your own identity provider (OpenID Connect)." />
    {!canManage && !query.isError && <Alert><AlertDescription>You can view this organization’s connection. Changing it needs the <code className="font-mono text-xs">{MANAGE}</code> permission.</AlertDescription></Alert>}
    {notice && <Alert variant="destructive"><AlertDescription>{notice}</AlertDescription></Alert>}
    {query.isPending ? <Skeleton className="h-36 w-full" aria-label="Loading connections" />
      : denied ? <p role="alert" className="text-sm">You don’t have permission to view this organization’s single sign-on connections.</p>
      : query.isError ? <div role="alert" className="flex items-center gap-3 text-sm"><span>Could not load connections.</span>
        <Button variant="outline" size="sm" className={touch} onClick={() => void query.refetch()}>Retry</Button></div>
      : items.length === 0 ? <EmptyState icon={Fingerprint} title="No single sign-on connection yet"
        description={canManage ? "Connect your identity provider so people at your email domain can sign in with it." : "This organization hasn’t connected an identity provider."}
        action={canManage ? add : undefined} />
      : <ul aria-label="Single sign-on connections" className="grid gap-3">
        {items.map((c) => {
          const pending = !c.domainVerified
          return <li key={c.providerId} aria-label={c.providerId} className="rounded-lg border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5">
              <span className="font-mono text-sm font-semibold">{c.providerId}</span>
              {c.domainVerified
                ? <Badge variant="outline" className="border-positive/50 text-positive">Domain verified</Badge>
                : <Badge variant="outline" className="border-tone-warning/50 text-tone-warning">Domain not verified</Badge>}
              <Badge variant="outline" className={c.links > 0 ? "" : "text-muted-foreground"}>{c.links} linked account{c.links === 1 ? "" : "s"}</Badge>
            </div>
            <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-2">
              <Field label="Domain">{c.domain}</Field>
              <Field label="Issuer"><code className="text-xs">{c.issuer}</code></Field>
              {c.linkCallbackUrl && <Field label="Redirect URI at your identity provider">
                <span className="flex min-w-0 items-center gap-2"><code className="min-w-0 text-xs [overflow-wrap:anywhere]">{c.linkCallbackUrl}</code>
                <Button type="button" variant="outline" size="sm" className={touch} aria-label={`Copy redirect URI for ${c.providerId}`} onClick={() => void copy(c.linkCallbackUrl!)}><Copy aria-hidden /> Copy</Button></span>
                <span className="text-xs text-muted-foreground">Register this URL at your identity provider or sign-in and linking fail with redirect_uri_mismatch.</span></Field>}
              <Field label="Linked accounts">{c.links}</Field>
              <Field label="Sign-in">{c.domainVerified
                ? <span className="text-positive">Open: people at {c.domain} can sign in through this connection.</span>
                : <span className="text-tone-warning">Closed: nobody can sign in through this connection until the domain is proved.</span>}</Field>
            </dl>
            {canManage && pending && c.domainVerificationToken && <TxtPanel c={c} />}
            {canManage && <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
              {pending && <ConfirmButton mode="hold" size="sm" variant="outline" className={touch} label="Challenge domain" aria-label={`Challenge domain for ${c.providerId}`}
                description="Then confirm with a code."
                onConfirm={() => act("Challenge domain", `Issue a new TXT record to prove you control ${c.domain}. Any earlier challenge stops working.`, c, "/challenge", { confirm: true }, "Challenge issued. Add the TXT record shown.")} />}
              {pending && c.domainVerificationToken && <ConfirmButton mode="hold" size="sm" variant="outline" className={touch} label="Verify domain" aria-label={`Verify domain for ${c.providerId}`}
                description="Then confirm with a code."
                onConfirm={() => act("Verify domain", `Look for the TXT record on ${c.domain}. Nobody can sign in through this connection before it is found.`, c, "/verify", {}, "Domain verified")} />}
              <Button type="button" variant="outline" size="sm" className={touch} aria-label={`Edit ${c.providerId}`} onClick={() => { setNotice(""); setDialog(c) }}>Edit</Button>
              {org && <ConfirmButton mode="type" size="sm" destructive className={touch} label="Delete" aria-label={`Delete ${c.providerId}`}
                title={`Delete ${c.providerId}`} confirmText={org.name}
                description={`This removes the connection and its ${c.links} linked account${c.links === 1 ? "" : "s"}’ links. They stop working for new sign-ins; nobody is signed out and no user is deleted. Accounts that would keep no other way to sign in block the deletion.`}
                onConfirm={() => act(`Delete ${c.providerId}`, "Confirm with a code to remove this connection and its links.", c, "/delete", { confirm: org.name }, "Connection deleted")} />}
            </div>}
          </li>
        })}
      </ul>}
    {dialog && <ConnectionDialog key={dialog === "create" ? "create" : dialog.providerId} orgId={orgId} existing={dialog === "create" ? undefined : dialog} close={() => setDialog(undefined)} refresh={refresh} />}
    {step && <ConfirmUserAction action={step} close={() => setStep(undefined)} refresh={refresh} />}
  </>
}
