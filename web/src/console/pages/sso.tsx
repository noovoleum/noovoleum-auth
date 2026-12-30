import { useId, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Download, Fingerprint, Plus } from "lucide-react"
import {
  Alert, AlertDescription, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, EmptyState, Field, FieldLabel, Input, Label, RadioGroup, RadioGroupItem, Skeleton, Switch, Textarea,
  toast,
} from "@noovoleum/ui"
import { isOrgAdmin, PageHeader, useMe } from "../shell"
import { ConfirmButton } from "../confirm"
import { ApiError, directoryDetailQuery, json } from "../directory-data"
import { ConfirmUserAction, type UserAction } from "./access"

// Organization single sign-on (design/sso-self-serve.md §5): one OIDC or SAML connection per organization. Every write
// needs management access and the confirm gesture, then goes out
// with no proof: a confirmation from the last ten minutes is enough, and the shared dialog asks only if the server does.
const MANAGE = "sso:connection:manage"
const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
const key = (orgId: string) => ["sso", orgId] as const
const url = (providerId?: string, action = "") => `/v1/engine/sso/connections${providerId ? `/${encodeURIComponent(providerId)}${action}` : ""}`

type Connection = {
  providerId: string; organizationId: string; domain: string; domainVerified: boolean; domainVerificationToken?: string | null
  issuer: string; links: number; txtHost?: string; linkCallbackUrl?: string; protocol?: "oidc" | "saml"
  oidcConfig: { discoveryEndpoint?: string; clientId?: string; pkce?: boolean } | null
  samlConfig?: { entryPoint?: string; idpMetadata?: { metadata?: string; entityID?: string; cert?: string | string[] }; spMetadata?: { metadata?: string } } | null
  saml?: { spEntityId: string; acsUrl: string | null; idpEntityId: string | null; ssoUrl: string }
}
type Source = "url" | "xml" | "manual"
type Refused = Error & { code?: string }

/** Every refusal code the connection endpoints answer, in one plain sentence each. */
const REFUSALS: Record<string, string> = {
  invalid_domain: "Enter the email domain as a bare name such as example.com, with no @, path or spaces.",
  provider_id_reserved: "That provider ID is reserved for another sign-in method. Choose a different one.",
  domain_unclaimable: "That domain belongs to Noovoleum’s own staff sign-in, so an organization can’t claim it.",
  conflict: "This organization already has a connection, or that provider ID or domain is already in use.",
  discovery_failed: "We couldn’t fetch the discovery URL. Check the address and that the identity provider is reachable.",
  discovery_incomplete: "The discovery document is missing endpoints we need (authorization, token or signing keys). Use the identity provider’s OpenID Connect discovery URL.",
  confirm_required: "Use the press-and-hold button to confirm, then try again.",
  step_up_required: "That confirmation is no longer valid. Confirm it’s you again.",
  invalid_request: "The request was incomplete. Check every field and try again.",
  endpoint_not_allowed: "The discovery document names an address we can’t use. Every endpoint must be a public https:// address.",
  invalid_discovery_url: "Enter the discovery URL starting with https://.",
  invalid_client_id: "Enter the client ID from your identity provider.",
  invalid_client_secret: "Enter the client secret from your identity provider. It is never shown again, so enter it each time you save.",
  identity_conflict: "This connection has linked accounts: its issuer and sign-in endpoints cannot change. Delete and re-register instead.",
  invalid_saml_source: "Give exactly one of: the metadata URL, the metadata XML, or the entity ID, sign-in URL and certificate.",
  invalid_metadata_url: "Enter the metadata URL starting with https://.",
  metadata_fetch_failed: "We couldn’t fetch the metadata URL. Check the address and that the identity provider is reachable.",
  invalid_saml_metadata: "That isn’t usable SAML metadata. Use the identity provider’s full metadata XML, with its entity ID.",
  saml_metadata_incomplete: "The metadata has no redirect sign-in URL or no signing certificate. Use the identity provider’s full SAML metadata.",
  invalid_idp_entity_id: "Enter the identity provider’s entity ID (its SAML issuer).",
  invalid_sso_url: "Enter the identity provider’s sign-in URL starting with https://.",
  invalid_certificate: "That isn’t an X.509 certificate. Paste the PEM text (BEGIN CERTIFICATE) or upload the .pem file.",
  sso_provider_changed: "This connection changed while you were saving. Reload the page and try again.",
  domain_not_proved: "No TXT record found yet — DNS can take a few minutes.",
  no_challenge: "Challenge the domain first, then publish the TXT record it shows.",
  challenge_changed: "The challenge changed while verifying. Use the new TXT value and verify again.",
  confirm_mismatch: "That isn’t the organization’s exact name. Nothing was deleted.",
  account_stranded: "Some accounts would keep no way to sign in.",
  forbidden: "You don’t have permission to change this connection.",
  not_found: "This connection no longer exists.",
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
 *  which words it itself and lets the operator retry; `step_up_required` is the server asking, which opens it. */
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
  // §6.3: the protocol is chosen once, at creation; an edit keeps it. SAML takes the IdP's metadata (by URL, fetched
  // once, or pasted) or its entity ID, sign-in URL and signing certificate.
  const stored = existing?.samlConfig
  const storedCerts = [stored?.idpMetadata?.cert ?? ""].flat().filter((c): c is string => !!c)
  const [protocol, setProtocol] = useState<"oidc" | "saml">(existing?.protocol ?? "oidc")
  const [source, setSource] = useState<Source>(stored?.idpMetadata?.metadata ? "xml" : stored ? "manual" : "url")
  const [metadataUrl, setMetadataUrl] = useState("")
  const [metadataXml, setMetadataXml] = useState(stored?.idpMetadata?.metadata ?? "")
  const [idpEntityId, setIdpEntityId] = useState(stored?.idpMetadata?.entityID ?? "")
  const [ssoUrl, setSsoUrl] = useState(stored?.entryPoint ?? "")
  const [certificate, setCertificate] = useState(storedCerts[0] ?? "")
  const [error, setError] = useState("")
  const [step, setStep] = useState<UserAction>()
  const saml = protocol === "saml"
  const idOk = existing !== undefined || CONNECTION_ID.test(providerId)
  // A metadata import can store several signing certificates; an untouched certificate box keeps the whole set.
  const keepCerts = existing !== undefined && storedCerts.length > 1 && certificate === storedCerts[0]
  const samlFields = source === "url" ? { metadataUrl: metadataUrl.trim() } : source === "xml" ? { metadataXml }
    : { idpEntityId: idpEntityId.trim(), ssoUrl: ssoUrl.trim(), certificate: keepCerts ? storedCerts : certificate }
  const samlOk = Object.values(samlFields).every((v) => Array.isArray(v) ? v.length > 0 : typeof v === "string" && !!v.trim())
  const valid = idOk && !!domain.trim() && (saml ? samlOk : !!discoveryUrl.trim() && !!clientId.trim() && !!clientSecret)
  const label = existing ? "Save connection" : "Create connection"
  // The draft lives here, not in the dialog body: the code dialog replaces the form while it is open and hands it back,
  // untouched, with the refusal when the server says no.
  const begin = () => {
    setError("")
    setStep({
      title: label, atOnce: true,
      description: saml
        ? existing
          ? "Saving reads the identity provider’s configuration again. A new signing certificate replaces the old one; a new domain must be proved again."
          : "Creating reads the identity provider’s configuration once and stores it. The domain signs nobody in until its TXT record is proved."
        : existing
          ? "Saving checks the discovery URL again and replaces the stored client secret. A new domain must be proved again."
          : "Creating checks the discovery URL once and stores what it finds. The domain signs nobody in until its TXT record is proved.",
      url: url(existing?.providerId), method: "POST",
      fields: { ...(existing ? {} : { organizationId: orgId, providerId, ...(saml ? { protocol: "saml" } : {}) }), domain: domain.trim(),
        ...(saml ? samlFields : { discoveryUrl: discoveryUrl.trim(), clientId: clientId.trim(), clientSecret, pkce }), confirm: true },
      back: take((message) => { setError(message); setStep(undefined) }, () => void refresh()),
      onSuccess: () => { toast.success(existing ? "Connection saved" : "Connection created. Challenge the domain next."); close() },
    })
  }
  const field = (name: string, text: string, value: string, set: (v: string) => void, extra: { type?: string; placeholder?: string; disabled?: boolean; hint?: string } = {}) => (
    <Field>
      <FieldLabel htmlFor={`${id}-${name}`}>{text}</FieldLabel>
      <Input id={`${id}-${name}`} type={extra.type ?? "text"} value={value} onChange={(e) => set(e.target.value)} placeholder={extra.placeholder}
        disabled={extra.disabled} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={2048} />
      {extra.hint && <p className="text-xs text-muted-foreground">{extra.hint}</p>}
    </Field>
  )
  // Paste or upload: a file's text lands in the same box, so what is sent is always what is shown.
  const area = (name: string, text: string, value: string, set: (v: string) => void, accept: string, hint: string) => (
    <div className="grid gap-1.5">
      {/* Field names every control inside it, so the upload, which has its own name, stays outside. */}
      <Field><FieldLabel htmlFor={`${id}-${name}`}>{text}</FieldLabel>
        <Textarea id={`${id}-${name}`} value={value} onChange={(e) => set(e.target.value)} spellCheck={false} className="max-h-40 min-h-20 font-mono text-xs" /></Field>
      <Input type="file" accept={accept} aria-label={`Upload ${text.toLowerCase()}`}
        onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then(set) }} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  )
  const choice = (name: string, value: string, text: string) => <div className="flex items-center gap-2">
    <RadioGroupItem value={value} id={`${id}-${name}-${value}`} />
    <Label htmlFor={`${id}-${name}-${value}`} className="font-normal">{text}</Label>
  </div>
  return <>
    <Dialog open={!step} onOpenChange={(open) => { if (!open && !step) close() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${existing.providerId}` : "Add connection"}</DialogTitle>
          <DialogDescription>An identity provider (OpenID Connect or SAML) for this organization’s email domain. Press and hold to continue; you’ll confirm it’s you next.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => e.preventDefault()}>
          {field("provider", "Provider ID", providerId, (v) => setProviderId(v.toLowerCase()), { disabled: existing !== undefined,
            hint: existing ? "The provider ID can’t change." : "Lowercase letters, digits and dashes. It can’t be changed later." })}
          {field("domain", "Email domain", domain, setDomain, { placeholder: "example.com", hint: "Exact domain only; subdomains are not included." })}
          {existing ? <p className="text-sm"><span className="text-muted-foreground">Protocol: </span>{saml ? "SAML" : "OpenID Connect"} <span className="text-xs text-muted-foreground">(can’t change)</span></p>
            : <RadioGroup value={protocol} onValueChange={(v) => setProtocol(v as "oidc" | "saml")} aria-label="Protocol" className="flex flex-wrap gap-4">
              {choice("protocol", "oidc", "OpenID Connect")}{choice("protocol", "saml", "SAML")}
            </RadioGroup>}
          {saml ? <>
            <RadioGroup value={source} onValueChange={(v) => setSource(v as Source)} aria-label="Identity provider configuration" className="flex flex-wrap gap-4">
              {choice("source", "url", "Metadata URL")}{choice("source", "xml", "Metadata XML")}{choice("source", "manual", "Enter manually")}
            </RadioGroup>
            {source === "url" && field("metadata-url", "Metadata URL", metadataUrl, setMetadataUrl, { placeholder: "https://idp.example.com/saml/metadata", hint: "Fetched once when you save; its entity ID, sign-in URLs and signing certificates are stored, not the link." })}
            {source === "xml" && area("metadata-xml", "Metadata XML", metadataXml, setMetadataXml, ".xml,application/xml,text/xml", "The identity provider’s SAML metadata, parsed once when you save: its entity ID, sign-in URL and signing certificates are stored, not the document.")}
            {source === "manual" && <>
              {field("entity", "IdP entity ID", idpEntityId, setIdpEntityId, { placeholder: "https://idp.example.com/saml" })}
              {field("sso", "IdP sign-in URL", ssoUrl, setSsoUrl, { placeholder: "https://idp.example.com/saml/sso", hint: "The single sign-on URL for the HTTP-Redirect binding." })}
              {area("certificate", "Signing certificate", certificate, setCertificate, ".pem,.crt,.cer",
                keepCerts ? `This connection trusts ${storedCerts.length} signing certificates from its metadata. Leave this box unchanged to keep all ${storedCerts.length}; editing it replaces the whole set with one certificate.`
                  : "PEM text (BEGIN CERTIFICATE). Every assertion must be signed with this certificate.")}
            </>}
            <p className="text-xs text-muted-foreground">After saving, give your identity provider our SP metadata from the connection card. Assertions must be signed; unsigned ones are refused.</p>
          </> : <>
            {field("discovery", "Discovery URL", discoveryUrl, setDiscoveryUrl, { placeholder: "https://idp.example.com/.well-known/openid-configuration" })}
            {field("client", "Client ID", clientId, setClientId)}
            {field("secret", "Client secret", clientSecret, setClientSecret, { type: "password", hint: "Write-only: it is never shown again, so enter it each time you save." })}
            <div className="flex items-center gap-2">
              <Switch id={`${id}-pkce`} checked={pkce} onCheckedChange={setPkce} aria-label="Use PKCE" />
              <Label htmlFor={`${id}-pkce`}>Use PKCE <span className="font-normal text-muted-foreground">(recommended)</span></Label>
            </div>
          </>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <ConfirmButton mode="hold" label={label} disabled={!valid} description="Then confirm it’s you." onConfirm={begin} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {step && <ConfirmUserAction action={{ ...step, strong: true }} close={() => setStep(undefined)} refresh={refresh} />}
  </>
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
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
      <Button type="button" variant="outline" size="sm" aria-label={`Copy ${label}`} onClick={() => void copy(text)}><Copy aria-hidden /> Copy</Button>
    </div>)}
    <p className="text-xs text-muted-foreground">DNS changes can take a few minutes to show up.</p>
  </div>
}

export function SsoPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const cache = useQueryClient()
  const membership = me.orgs.find((o) => o.id === orgId)
  // Outside their memberships, the directory answers for the organization: its name, whether it is pinned and whether it
  // is active decide the buttons and the sentence. Until that answer is in, the page says nothing about who may change it.
  const detail = useQuery({ ...directoryDetailQuery("orgs", me.user.id, orgId), enabled: !membership && !!me.orgRead })
  const org = membership ?? (me.orgRead && detail.isSuccess ? detail.data : undefined)
  // ponytail: the capability is read from this member's own org entry; an ancestor's subtree grant is not shown here
  // (the server still allows it). Surface it through /v1/me if that case matters.
  const canManage = org && !org.pinned && org.eligible !== false && (me.orgManage || membership?.permissions.includes(MANAGE))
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
    setStep({ title, description, url: url(c.providerId, action), method: "POST", fields, atOnce: true, back: take(setNotice, () => void refresh()), onSuccess: () => toast.success(done) })
  }
  // One connection per organization (server-enforced): creation lives in the empty state only, so the header carries
  // no add action that could only ever end in a conflict refusal (review F2).
  const add = <Button onClick={() => { setNotice(""); setDialog("create") }}><Plus aria-hidden />Add connection</Button>
  const denied = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403)
  const admin = membership && isOrgAdmin(membership.role) ? membership : undefined
  const explanation = org?.pinned ? "Staff sign-in is set up on the server, not here."
    : org?.eligible === false && (admin || !denied) ? "Single sign-on can’t be changed while this organization or a parent organization is inactive."
    : !denied ? "Instance owners and instance managers, and members allowed to manage single sign-on, can change this connection."
    // Only a refusal says it isn't included: the right to read can also come from an organization above, which /v1/me leaves out.
    : admin && !admin.permissions.includes("sso:connection:read") ? "Single sign-on isn’t included in this organization’s apps and features. An instance owner or instance manager can add it."
    : "You don’t have permission to view this organization’s single sign-on connections."
  return <>
    <PageHeader title="Single sign-on" description="Let people at your email domain sign in with your own identity provider (OpenID Connect or SAML)." />
    {!org && detail.isError ? <div role="alert" className="flex items-center gap-3 text-sm"><span>The organization could not be loaded.</span>
      <Button variant="outline" size="sm" onClick={() => void detail.refetch()}>Retry</Button></div>
      : org && !canManage && query.isSuccess && <Alert><AlertDescription><p>{explanation}</p></AlertDescription></Alert>}
    {notice && <Alert variant="destructive"><AlertDescription>{notice}</AlertDescription></Alert>}
    {query.isPending ? <Skeleton className="h-36 w-full" aria-label="Loading connections" />
      : denied ? <p role="alert" className="text-sm">{explanation}</p>
      : query.isError ? <div role="alert" className="flex items-center gap-3 text-sm"><span>Could not load connections.</span>
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>Retry</Button></div>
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
              <Badge variant="secondary">{c.protocol === "saml" ? "SAML" : "OpenID Connect"}</Badge>
            </div>
            <dl className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-2">
              <Fact label="Domain">{c.domain}</Fact>
              {c.saml ? <>
                <Fact label="IdP entity ID"><code className="text-xs">{c.saml.idpEntityId ?? "—"}</code></Fact>
                <Fact label="IdP sign-in URL"><code className="text-xs">{c.saml.ssoUrl}</code></Fact>
                {([["SP entity ID", c.saml.spEntityId], ["ACS URL", c.saml.acsUrl]] as const).map(([label, text]) => text && <Fact key={label} label={label}>
                  <span className="flex min-w-0 items-center gap-2"><code className="min-w-0 text-xs [overflow-wrap:anywhere]">{text}</code>
                  <Button type="button" variant="outline" size="sm" aria-label={`Copy ${label} for ${c.providerId}`} onClick={() => void copy(text!)}><Copy aria-hidden /> Copy</Button></span></Fact>)}
              </> : <Fact label="Issuer"><code className="text-xs">{c.issuer}</code></Fact>}
              {c.linkCallbackUrl && <Fact label="Redirect URI at your identity provider">
                <span className="flex min-w-0 items-center gap-2"><code className="min-w-0 text-xs [overflow-wrap:anywhere]">{c.linkCallbackUrl}</code>
                <Button type="button" variant="outline" size="sm" aria-label={`Copy redirect URI for ${c.providerId}`} onClick={() => void copy(c.linkCallbackUrl!)}><Copy aria-hidden /> Copy</Button></span>
                <span className="text-xs text-muted-foreground">Register this URL at your identity provider or sign-in and linking fail with redirect_uri_mismatch.</span></Fact>}
              <Fact label="Linked accounts">{c.links}</Fact>
              <Fact label="Sign-in">{c.domainVerified
                ? <span className="text-positive">Open: people at {c.domain} can sign in through this connection.</span>
                : <span className="text-tone-warning">Closed: nobody can sign in through this connection until the domain is proved.</span>}</Fact>
            </dl>
            {c.saml && <div role="group" aria-label={`SP metadata for ${c.providerId}`} className="flex flex-wrap items-center gap-2 px-4 pb-3 text-sm">
              <span className="text-xs text-muted-foreground">Import our SP metadata at your identity provider:</span>
              {c.samlConfig?.spMetadata?.metadata && <Button type="button" variant="outline" size="sm" aria-label={`Copy SP metadata for ${c.providerId}`}
                onClick={() => void copy(c.samlConfig!.spMetadata!.metadata!)}><Copy aria-hidden /> Copy SP metadata</Button>}
              <Button asChild variant="outline" size="sm"><a href={url(c.providerId, "/sp-metadata")} download aria-label={`Download SP metadata for ${c.providerId}`}><Download aria-hidden /> Download</a></Button>
            </div>}
            {canManage && pending && c.domainVerificationToken && <TxtPanel c={c} />}
            {canManage && <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
              {pending && <ConfirmButton mode="hold" size="sm" variant="outline" label="Challenge domain" aria-label={`Challenge domain for ${c.providerId}`}
                description="Then confirm it’s you."
                onConfirm={() => act("Challenge domain", `Issue a new TXT record to prove you control ${c.domain}. Any earlier challenge stops working.`, c, "/challenge", { confirm: true }, "Challenge issued. Add the TXT record shown.")} />}
              {pending && c.domainVerificationToken && <ConfirmButton mode="hold" size="sm" variant="outline" label="Verify domain" aria-label={`Verify domain for ${c.providerId}`}
                description="Then confirm it’s you."
                onConfirm={() => act("Verify domain", `Look for the TXT record on ${c.domain}. Nobody can sign in through this connection before it is found.`, c, "/verify", {}, "Domain verified")} />}
              <Button type="button" variant="outline" size="sm" aria-label={`Edit ${c.providerId}`} onClick={() => { setNotice(""); setDialog(c) }}>Edit</Button>
              {org && <ConfirmButton mode="type" size="sm" destructive label="Delete" aria-label={`Delete ${c.providerId}`}
                title={`Delete ${c.providerId}`} confirmText={org.name}
                description={`This removes the connection and its ${c.links} linked account${c.links === 1 ? "" : "s"}’ links. They stop working for new sign-ins; nobody is signed out and no user is deleted. Accounts that would keep no other way to sign in block the deletion.`}
                onConfirm={() => act(`Delete ${c.providerId}`, "Removes this connection and its links.", c, "/delete", { confirm: org.name }, "Connection deleted")} />}
            </div>}
          </li>
        })}
      </ul>}
    {dialog && <ConnectionDialog key={dialog === "create" ? "create" : dialog.providerId} orgId={orgId} existing={dialog === "create" ? undefined : dialog} close={() => setDialog(undefined)} refresh={refresh} />}
    {step && <ConfirmUserAction action={{ ...step, strong: true }} close={() => setStep(undefined)} refresh={refresh} />}
  </>
}
