// What agents ask this person to approve (contract/designs/mcp-gateway.md, Proposals): the waiting ones and the last 30 days.
// Everything about a call comes from an agent or an app, so it is shown as plain text and in full.
import { Fragment, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronLeft, Lock, ShieldCheck } from "lucide-react"
import { QueryState, Button, Checkbox, EmptyState, cn } from "@noovoleum/ui"
import { idUnlessSame } from "../components/grant-picker"
import { ApiError, json } from "../directory-data"
import { proposalsQuery, waiting, type Proposal, type ProposalStatus as Status } from "../proposals-data"
import { APPROVAL_SETTINGS, PageHeader, tabLink, useMe } from "../shell"
import { ConfirmIdentity, type Proof } from "./access"

const ENDED: Record<Exclude<Status, "open">, { label: string; tone: string; note?: (app: string) => string }> = {
  running: { label: "Running", tone: "text-tone-info" },
  done: { label: "Done", tone: "text-tone-success" },
  failed: { label: "Failed", tone: "text-tone-error", note: (app) => `${app} refused it or reported an error.` },
  unknown: { label: "Outcome unknown", tone: "text-tone-warning", note: (app) => `${app} didn’t answer. It may have happened: check in ${app} before you ask again.` },
  not_sent: { label: "Not sent", tone: "text-tone-warning", note: (app) => `Nothing was sent: ${app} could not be reached, or the agent lost its access.` },
  tool_changed: { label: "Not sent", tone: "text-tone-warning", note: (app) => `This action changed in ${app} after it was proposed, so nothing was sent.` },
  denied: { label: "Denied", tone: "text-muted-foreground" },
  expired: { label: "Expired", tone: "text-muted-foreground" },
  cancelled: { label: "Cancelled", tone: "text-muted-foreground", note: () => "The details or access changed. Nothing ran." },
}
/** How long a waiting request has, in words. */
export const left = (p: Proposal) => {
  const minutes = Math.max(1, Math.ceil((Date.parse(p.expires_at) - Date.now()) / 60_000))
  return minutes > 60 ? `${Math.ceil(minutes / 60)} hours left` : `${minutes} min left`
}
const stateOf = (p: Proposal) => p.status !== "open" ? ENDED[p.status] : Date.parse(p.expires_at) > Date.now() ? { label: left(p), tone: "text-tone-warning" } : ENDED.expired
const appOf = (p: Proposal) => plain(p.app_name)
const agentOf = (p: Proposal) => plain(p.agent ?? "An agent")
const time = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
/** Characters that hide, that look like a plain space, or that turn the reading direction around, by their number. The ⟨ itself too, so that nobody can type such a mark. */
export const plain = (s: string) => s.replace(/(?! )[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800⟨]/gu, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`)

/** The title and the two pages below it. On a phone an opened request stands alone. */
export function ApprovalsHeader({ alone }: { alone?: boolean }) {
  return <div className={cn("space-y-2", alone && "max-md:hidden")}>
    <PageHeader title="Approvals" />
    <nav aria-label="Approvals pages" className="flex gap-[22px] overflow-x-auto border-b">
      <Link to="/approvals" search={{ id: undefined }} activeOptions={{ exact: true, includeSearch: false }} className={tabLink}>Requests</Link>
      <Link to="/approvals/settings" search={{ app: undefined }} activeOptions={{ exact: true, includeSearch: false }} className={tabLink}>{APPROVAL_SETTINGS}</Link>
    </nav>
  </div>
}

function Items({ title, items, selected }: { title: string; items: Proposal[]; selected?: string }) {
  return <section aria-label={title}>
    <h2 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h2>
    <ul className="divide-y overflow-hidden rounded-lg border bg-card">
      {items.map((p) => { const { label, tone } = stateOf(p); return <li key={p.id}>
        {/* Marked by class: the router sets aria-current itself, and only for the request named in the address. */}
        <Link to="/approvals" search={{ id: p.id }}
          className={cn("block px-3.5 py-2.5 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", p.id === selected && "md:bg-accent md:hover:bg-accent")}>
          <span className="flex justify-between gap-3"><span className="min-w-0 font-medium [overflow-wrap:anywhere]">{plain(p.title)}</span><span className={cn("shrink-0 text-xs leading-5 font-semibold", tone)}>{label}</span></span>
          <span className="flex justify-between gap-3 text-[13px] text-muted-foreground"><span className="min-w-0 [overflow-wrap:anywhere]"><bdi>{appOf(p)}</bdi> · <bdi>{agentOf(p)}</bdi></span>
            {/* The waiting ones have their minutes left; the others would often read the same without it. */}
            {!waiting([p]).length && <time dateTime={p.created_at} className="shrink-0 tabular-nums">{time.format(new Date(p.created_at))}</time>}</span>
        </Link>
      </li> })}
    </ul>
  </section>
}

/** Every text in quotes, as it is: "false" is not false, whatever letters it is written with. */
const written = (v: unknown) => JSON.stringify(v)
const nameOf = (k: string) => /^[\w.-]+$/.test(k) ? k : JSON.stringify(k)
/** What an address is called in a request and in its facts: shown the way a browser would go there, never as look-alikes. */
const ADDRESS = new Set(["audience", "redirects", "registry", "registry_url", "email"])
function Arguments({ value }: { value: string }) {
  const rows = Object.entries(JSON.parse(value) as Record<string, unknown>)
  if (!rows.length) return <p className="text-sm text-muted-foreground">Sent without any details.</p>
  return <dl className="overflow-hidden rounded-lg border text-[13px]">
    {rows.map(([k, v]) => <div key={k} className="grid border-t first:border-t-0 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="bg-muted/60 px-3 py-2 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(nameOf(k))}</dt>
      <dd className="px-3 py-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{(k === "secret_key" || k === "icon") && typeof v === "string"
        ? <details><summary className="cursor-pointer touch:min-h-11">Show {k === "icon" ? "PNG data" : "public key"}</summary><bdi>{plain(written(v))}</bdi></details>
        : <bdi>{(ADDRESS.has(k) ? ascii : plain)(written(v))}</bdi>}</dd>
    </div>)}
  </dl>
}

const ascii = (s: string) => plain(s).replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)
/** An address as a browser goes there: the host in its ASCII form, anything else outside ASCII by its number. */
const address = (s: string) => { try { return ascii(new URL(s).href) } catch { return ascii(s) } }
const quoted = (s: string) => <bdi className="font-medium">{plain(JSON.stringify(s))}</bdi>
type Args = { app?: string; display_name?: string | null; icon?: string | null; disabled?: boolean; permissions?: string[]; name?: string; role?: string; version?: number; member?: string; add?: string[]; remove?: string[] }
type Role = NonNullable<Proposal["facts"]>["roles"] extends (infer R)[] | undefined ? R : never
function Change({ proposal: p }: { proposal: Proposal }) {
  const facts = p.facts!, app = facts.app
  const a = JSON.parse(p.arguments!) as Args
  // Named twice is still once: the server stores a set, and a repeated name must not pad a list or its number.
  for (const k of ["permissions", "add", "remove"] as const) if (a[k]) a[k] = [...new Set(a[k])]
  const picture = (label: string, png?: string | null) => <figure className="space-y-1"><figcaption>{label}</figcaption>{png
    ? <img alt={label} src={`data:image/png;base64,${png}`} className="size-14 rounded-lg object-contain" /> : <span>Default icon</span>}</figure>
  // Permissions the organization does not allow now are marked where they are named; with everything allowed there is nothing to mark.
  const short = (permission: string) => !facts.everything && !facts.allowed?.includes(permission)
  const unknown = (permission: string) => !!facts.catalog && !facts.catalog.includes(permission)
  const permissions = (items: string[]) => items.length
    ? <span className="[overflow-wrap:anywhere]">{items.map((x, i) => <Fragment key={x}>{i > 0 && ", "}<code>{plain(x)}</code>{(unknown(x) || short(x)) && <span className="text-tone-warning"> ({unknown(x) ? "not a permission of any app" : "not allowed now"})</span>}</Fragment>)}</span>
    : <span className="text-muted-foreground">none</span>
  const role = (id: string) => facts.roles?.find((r) => r.id === id)
  const current = (r: Role) => <p key={r.uid}>Current role: {quoted(r.name)} · <code>{r.id}</code> · version {r.version}{r.members !== undefined && <> · {r.members} {r.members === 1 ? "member" : "members"}</>}<br />{permissions(r.permissions)}</p>
  // A role replaced: what the holders gain and lose, apart; what stays the same is folded with its number.
  const old = facts.roles?.[0]?.permissions ?? [], next = a.permissions ?? []
  const added = next.filter((x) => !old.includes(x)), removed = old.filter((x) => !next.includes(x)), kept = next.filter((x) => old.includes(x))
  const named = [...a.add ?? [], ...a.remove ?? []]
  // Taken off the list, but a wildcard entry still allows it: never shown as something that ends.
  const stays = (a.remove ?? []).filter((x) => facts.still_allowed?.includes(x)), ends = (a.remove ?? []).filter((x) => !stays.includes(x))
  const member = facts.people?.find((x) => x.member === a.member)
  const given = (id: string, verb: "allows" | "allowed") => { const r = role(id); return <p key={`${verb}-${id}`}>{verb === "allows" ? "Give" : "Take away"} role {r ? <>{quoted(r.name)} · <code>{r.id}</code>, which {verb} {permissions(r.permissions)}</> : <><code>{id}</code>, which no longer exists</>}</p> }
  return <section className="space-y-2 text-sm [overflow-wrap:anywhere]" aria-label="What changes">
    {p.tool === "app_register" && <>
      <p>Register {quoted(a.app!)} and give the agent its encrypted client secret.</p>
      {facts.audience && <p>Address: <bdi className="font-mono">{address(facts.audience)}</bdi></p>}
      <p>Sign-in callbacks: {facts.redirects?.length ? facts.redirects.map((u) => <bdi key={u} className="block font-mono">{address(u)}</bdi>) : <span className="text-muted-foreground">none</span>}</p>
      <p>Registry: {facts.registry ? <bdi className="font-mono">{address(facts.registry)}</bdi> : <span className="text-muted-foreground">none</span>}</p>
    </>}
    {app && <>
      <p>Current app: {quoted(app.name)} · <code>{app.app}</code> · {app.disabled ? "Off" : "On"}</p>
      {a.disabled !== undefined && <p>Switch this app <strong>{a.disabled ? "off" : "on"}</strong>.</p>}
      {a.display_name !== undefined && <p>Change the name to {quoted(a.display_name ?? app.original_name)}{a.display_name === null && " (app default)"}.</p>}
      {a.icon !== undefined && <div className="flex gap-6">{picture("Current icon", app.icon)}{picture("New icon", a.icon)}</div>}
    </>}
    {p.tool === "member_add" && <p>Add this person as a member without admin access.</p>}
    {p.tool === "member_app_roles_change" && <>
      <p>Change the app roles for {member ? <>member {quoted(member.name)} · <bdi>{ascii(member.email)}</bdi></> : <>member <code>{a.member}</code></>}:</p>
      {(a.add ?? []).map((id) => given(id, "allows"))}
      {(a.remove ?? []).map((id) => given(id, "allowed"))}
    </>}
    {p.tool === "app_role_save" && (facts.roles?.length
      ? <>
        <p>Replace role {quoted(facts.roles[0]!.name)} · <code>{a.role}</code> · version {a.version}{facts.roles[0]!.members !== undefined && <> · {facts.roles[0]!.members} {facts.roles[0]!.members === 1 ? "member" : "members"}</>}</p>
        {a.name !== facts.roles[0]!.name && <p>Change the name to {quoted(a.name!)}.</p>}
        <p>Added: {permissions(added)}</p>
        <p>Removed: {permissions(removed)}</p>
        {kept.length > 0 && <details><summary className="cursor-pointer text-muted-foreground touch:min-h-11">Unchanged: {kept.length} {kept.length === 1 ? "permission" : "permissions"}</summary>{permissions(kept)}</details>}
      </>
      : <p>Create role {quoted(a.name!)} with these permissions: {permissions(next)}</p>)}
    {p.tool === "allowed_permissions_change" && <>
      <p>{facts.everything ? "All permissions are already allowed. Nothing will change." : "Change which permissions the organization can grant."}</p>
      {!!a.add?.length && <p>Allow: {permissions(a.add)}</p>}
      {!!ends.length && <p>Stop allowing: {permissions(ends)}</p>}
      {!!stays.length && <p className="text-tone-warning">Still allowed after this, because a wider entry covers it: {permissions(stays)}</p>}
    </>}
    {p.tool === "allowed_permissions_change" && facts.roles?.map((r) => <div key={r.uid} className="space-y-1">{current(r)}
      <p className="text-muted-foreground">Named here: {permissions(named.filter((x) => r.permissions.includes(x)))}</p></div>)}
    {facts.people?.map((person) => <p key={person.id}>{person.member === a.member ? "Member" : "Person"}: {quoted(person.name)} · <bdi>{ascii(person.email)}</bdi> · {person.active ? "Active" : "Inactive"}<br /><code>{person.id}</code>{!!person.roles.length && <> · {person.roles.join(", ")}</>}</p>)}
    {facts.apps?.map((item) => <p key={item.app}>App: {quoted(item.name)} · <code>{item.app}</code> · {item.disabled ? "Off" : "On"}</p>)}
    <details><summary className="cursor-pointer text-muted-foreground touch:min-h-11">Current details</summary><Arguments value={JSON.stringify({ ...facts, ...(app && { app: { ...app, icon: undefined } }) })} /></details>
    <h3 className="font-medium">Exact request</h3>
  </section>
}

function Detail({ proposal: p }: { proposal: Proposal }) {
  const me = useMe(), cache = useQueryClient()
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const [checked, setChecked] = useState(false), [unsaved, setUnsaved] = useState(false), remember = checked && !!p.can_remember
  const irreversible = p.irreversible ?? p.locked
  const open = p.status === "open" && Date.parse(p.expires_at) > Date.now(), state = stateOf(p)
  const names = [idUnlessSame(p.app, p.app_name), p.title !== p.tool && plain(p.tool)].filter(Boolean).join(" · ")
  const note = p.status === "open" ? undefined : ENDED[p.status].note?.(appOf(p))
  // An approval goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, otherwise the
  // server asks and the confirmation shows. Its state is the server's: the stored mark, and whether this yes is "don't ask again".
  const decide = async (body: { decision: "deny" } | ({ decision: "approve" } & Partial<Proof>)) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      const r = await json<{ remembered?: boolean }>(`/v1/mcp/proposals/${encodeURIComponent(p.id)}`, { method: "POST", body: JSON.stringify({ ...body, digest: p.digest, ...(remember && body.decision === "approve" && { remember }) }) })
      setConfirming(false); setUnsaved(r.remembered === false)
      if (r.remembered) await cache.invalidateQueries({ queryKey: ["mcp-asks", me.user.id], exact: true })
    } catch (e) {
      if (body.decision === "approve" && !confirming && e instanceof ApiError && e.code === "step_up_required") { setConfirming(true); return }
      setError(e instanceof Error ? e.message : "Could not send your answer. Try again."); setAttempt((n) => n + 1)
    } finally { await cache.invalidateQueries({ queryKey: ["mcp-proposals", me.user.id] }); setBusy(false) }
  }
  return <article aria-labelledby="proposal" className="space-y-4 rounded-lg border bg-card p-4 md:p-6">
    <header>
      <div className="flex items-start justify-between gap-3"><h2 id="proposal" className="min-w-0 text-lg leading-tight font-semibold [overflow-wrap:anywhere]">{plain(p.title)}</h2>
        <span role="status" className={cn("shrink-0 text-xs leading-6 font-semibold", state.tone)}>{state.label}</span></div>
      <p className="mt-1 text-[13px] text-muted-foreground"><bdi>{agentOf(p)}</bdi> {open ? "asks" : "asked"} to do this in <bdi>{appOf(p)}</bdi>, as you.
        {names && <span className="block font-mono text-xs">{names}</span>}</p>
    </header>
    {!open && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!error && note && <p className={cn("rounded-lg border px-3 py-2.5 text-sm", state.tone === "text-tone-warning" && "border-tone-warning/45 bg-tone-warning/10")}>{note}</p>}
    {p.facts && p.arguments && <Change proposal={p} />}
    {p.arguments !== undefined && <Arguments value={p.arguments} />}
    {unsaved && !open && <p role="status" className="text-sm text-muted-foreground">“Don’t ask again” was not saved.</p>}
    {open && irreversible && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Lock aria-hidden className="size-4 shrink-0" />Always asks: this can’t be undone.</p>}
    {open && p.strong && p.proof === "window" && <p className="text-sm text-muted-foreground">Confirm with a passkey or authenticator, not a PIN.</p>}
    {open && !p.critical && p.can_remember && <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm font-medium touch:min-h-11"><Checkbox checked={checked} disabled={busy} onCheckedChange={(on) => { setChecked(on === true); setError("") }} />Don’t ask again for this action</label>}
    {/* The key: a confirmation is for the box as it is ticked now, never as it was. */}
    {open && (confirming
      ? <div className="border-t pt-4"><ConfirmIdentity key={String(remember)} busy={busy} error={error} setError={setError} attempt={attempt} submit="Approve" strong={p.strong} destructive={irreversible} cancel="Back"
          onProof={(proof) => void decide({ decision: "approve", ...proof })} onCancel={() => { setConfirming(false); setError("") }} /></div>
      : <>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-3"><Button variant="outline" className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => void decide({ decision: "deny" })}>Deny</Button>
          <Button variant={irreversible ? "destructive" : "default"} className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => { setError(""); void decide({ decision: "approve" }) }}>Approve</Button></div></>)}
  </article>
}

export function ProposalsPage({ id }: { id?: string }) {
  const me = useMe(), query = useQuery(proposalsQuery(me.user.id)), all = query.data ?? []
  const open = waiting(all), closed = all.filter((p) => !open.includes(p))
  // On a wide screen the first waiting one is open already; on a phone the list comes first.
  const chosen = all.find((p) => p.id === id), shown = chosen ?? (id ? undefined : open[0])
  return <>
    <ApprovalsHeader alone={!!id} />
    <QueryState pending={query.isPending} pendingLabel="Loading approvals" error={query.error} errorTitle="Could not load approvals" onRetry={() => void query.refetch()} retrying={query.isRefetching}>
      {!all.length ? <EmptyState icon={ShieldCheck} title="Nothing to approve" description="Requests from your agents appear here." />
        : <div className="grid items-start gap-6 md:grid-cols-[20rem_minmax(0,1fr)]">
          <div className={cn("space-y-5", id && "max-md:hidden")}>
            {open.length > 0 && <Items title="Waiting for you" items={open} selected={shown?.id} />}
            {closed.length > 0 && <Items title="Last 30 days" items={closed} selected={shown?.id} />}
          </div>
          <div className={cn(!id && "max-md:hidden")}>
            <Link to="/approvals" search={{ id: undefined }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Approvals</Link>
            {shown ? <Detail key={shown.id} proposal={shown} /> : id && <p className="text-sm text-muted-foreground">This request isn’t yours, or it is older than 30 days.</p>}
          </div>
        </div>}
    </QueryState>
  </>
}
