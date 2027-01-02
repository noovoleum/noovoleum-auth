// What agents ask this person to approve (contract/designs/mcp-gateway.md, Proposals): the waiting ones and the last 30 days.
// Everything about a call comes from an agent or an app, so it is shown as plain text and in full.
import { Fragment, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import type { AdminChange } from "../../../../server/admin-tools.ts"
import { metaAtom } from "../data"
import { Link } from "@tanstack/react-router"
import { ChevronLeft, ShieldCheck } from "lucide-react"
import { QueryState, Badge, Card, Button, Checkbox, EmptyState, cn } from "@noovoleum/ui"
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

function useIssuer() {
  const meta = useAtomValue(metaAtom)
  return AsyncResult.isSuccess(meta) ? new URL(meta.value.issuer) : location
}
function Environment() {
  const { host, hostname } = useIssuer()
  return <Badge variant="secondary" className="max-w-full whitespace-normal [overflow-wrap:anywhere]">{hostname.split(".").includes("dev") && "dev · "}{host}</Badge>
}

/** The title and the two pages below it. On a phone an opened request stands alone. */
export function ApprovalsHeader({ alone }: { alone?: boolean }) {
  return <div className={cn("space-y-2", alone && "max-md:hidden")}>
    <PageHeader title="Approvals" count={<Environment />} />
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
          <span className="flex justify-between gap-3"><span className="min-w-0 font-medium [overflow-wrap:anywhere]">{explain(p).headline}</span><span className={cn("shrink-0 text-xs leading-5 font-semibold", tone)}>{label}</span></span>
          <span className="flex justify-between gap-3 text-[13px] text-muted-foreground"><span className="min-w-0 [overflow-wrap:anywhere]"><bdi>{agentOf(p)}</bdi>{appBeside(p)}</span>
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
  return <dl className="@container min-w-0 rounded-lg border text-[13px]">
    {rows.map(([k, v]) => <div key={k} className="grid border-t first:border-t-0 @xs:grid-cols-[minmax(0,30%)_minmax(0,1fr)]">
      <dt className="bg-muted/60 px-3 py-2 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(nameOf(k))}</dt>
      <dd className="px-3 py-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]"><bdi>{(ADDRESS.has(k) ? ascii : plain)(written(v))}</bdi></dd>
    </div>)}
  </dl>
}

const ascii = (s: string) => plain(s).replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)
/** An address as a browser goes there: the host in its ASCII form, anything else outside ASCII by its number. */
const address = (s: string) => { try { return ascii(new URL(s).href) } catch { return ascii(s) } }
const quoted = (s: string) => <bdi className="font-medium">{plain(JSON.stringify(s))}</bdi>
type Args = { app?: string; display_name?: string | null; icon?: string | null; disabled?: boolean; permissions?: string[]; name?: string; role?: string; version?: number; member?: string; add?: string[]; remove?: string[] }
type Facts = NonNullable<Proposal["facts"]>
type Role = Facts["roles"] extends (infer R)[] | undefined ? R : never

type Explanation = { headline: ReactNode; effect: ReactNode; undo: string }
const appLabel = (name: string, id: string) => <>{quoted(name)}{idUnlessSame(id, name) && <> · <code>{plain(id)}</code></>}</>
/** Beside the headline, which names the app of an app's action already: then only the ID, when the name says something else. */
export const appBeside = (p: Proposal) => p.kind === "admin" ? <> · {appLabel(p.app_name, p.app)}</> : idUnlessSame(p.app, p.app_name) && <> · App ID <code>{plain(p.app)}</code></>
const counts = (added: string[], removed: string[]) => `${added.length} added, ${removed.length} removed`

/** The name of a finished change. What it was about is deleted when it ends. */
const ENDED_CHANGE: Record<AdminChange, string> = { app_register: "Register an app", app_change: "Change an app’s name or icon", app_disable: "Switch an app on or off",
  allowed_permissions_change: "Change what roles may grant", app_role_save: "Save a role", member_add: "Add a member", member_app_roles_change: "Change a member’s roles" }
// With everything allowed there is nothing to mark.
const notAllowed = (f: Facts, x: string) => !f.everything && !f.allowed?.includes(x)
const notKnown = (f: Facts, x: string) => !!f.catalog && !f.catalog.includes(x)
/** What saveAppRole (engine.ts) refuses: the whole list for one permission out of reach, and any version but the next. */
const wrongVersion = (f: Facts, a: Args) => a.version !== (f.roles?.[0]?.version ?? 0) + 1
const outOfReach = (f: Facts, a: Args) => !!a.permissions?.some((x) => notAllowed(f, x) || notKnown(f, x))

/** Only sealed inputs here. In particular the agent's explanation is never part of the decision text. */
export function explain(p: Proposal): Explanation {
  if (p.kind !== "admin") {
    const title = [...p.title]
    return {
      headline: <>{quoted(title.slice(0, 160).join(""))}{title.length > 160 && " (title shortened)"} in {quoted(p.app_name)}</>,
      effect: <p>Auth asks {quoted(p.app_name)} to run this action with your access.</p>,
      undo: (p.irreversible ?? p.locked) ? "Treat this as permanent. The app does not clearly say it can be undone."
        : p.reads ? "Nothing to undo: the app says this only reads." : "The app does not mark this as permanent. Check there how to undo it.",
    }
  }
  if (!p.arguments || !p.facts) return { headline: Object.hasOwn(ENDED_CHANGE, p.tool) ? ENDED_CHANGE[p.tool as AdminChange] : plain(p.tool).replaceAll("_", " "), effect: "Check the exact request.", undo: "Not known." }
  if (p.reads) return {
    headline: plain(p.title),
    effect: "The agent can read the requested information as you. Nothing is changed.",
    undo: "You cannot take back information already shared.",
  }
  const { app, roles, people, redirects, everything, allowed, still_allowed } = p.facts
  const a = JSON.parse(p.arguments) as Args, off = app?.disabled ?? false // null is on, as for the server
  const changes: Record<AdminChange, () => Explanation> = {
    app_register: () => ({
      headline: <>Register a new app: {quoted(a.app!)}</>,
      effect: <><p>{redirects?.length ? "The app can use Noovoleum sign-in. No one can open it yet." : "No sign-in callback is set. People cannot sign in to this app."}</p>
        <p>The agent can collect the app’s secret, encrypted with the public key it sent.</p>
        <p>When the app publishes permissions, organization owners and admins get them where their organization allows it. Everyone else needs a role that grants access.</p></>,
      undo: "You can switch the app off, but not delete it.",
    }),
    app_change: () => ({
      headline: <>Change the {a.icon === undefined ? "name" : a.display_name === undefined ? "icon" : "name and icon"} of {appLabel(app!.name, app!.app)}</>,
      effect: "This sets how the app appears. Its address and access stay the same.",
      undo: a.icon === undefined ? "Set the old name again." : "Restore the defaults or set the old values again. Keep a copy of any custom icon.",
    }),
    app_disable: () => ({
      headline: <>{off === a.disabled ? "Keep" : "Switch"} {appLabel(app!.name, app!.app)} {a.disabled ? "off" : "on"}</>,
      effect: a.disabled ? "Nobody can sign in to the app while it is off." : "This lets the app request tokens. Sign-in still requires access and a callback.",
      undo: off === a.disabled ? "Already set this way." : `Switch the app ${a.disabled ? "on" : "off"} again.`,
    }),
    allowed_permissions_change: () => {
      const added = everything ? [] : unique(a.add).filter((x) => !allowed?.includes(x))
      const removed = everything ? [] : unique(a.remove).filter((x) => allowed?.includes(x) && !still_allowed?.includes(x))
      return {
        headline: <>Change what roles may grant: {counts(added, removed)}</>,
        effect: everything ? "All permissions are already allowed. Nothing will change." : <>
          {!!added.length && <p>Newly allowed permissions can take effect in roles that already list them.</p>}
          {!!removed.length && <p>Removed permissions stop working in every role that lists them, here and in organizations below.</p>}
          {!added.length && !removed.length && "No change to what is allowed now. Individual entries may still change."}</>,
        undo: everything ? "Nothing to undo." : "Reverse the list changes. Restoring a permission makes it work again in roles that still list it, not those saved without it meanwhile.",
      }
    },
    app_role_save: () => {
      const old = roles?.[0], { added, removed } = roleDiff(old, a)
      const holders = old?.members ?? 0
      const refused = (wrongVersion(p.facts!, a) || outOfReach(p.facts!, a)) && { effect: "Auth will refuse this request as it is. Nothing will change.", undo: "Nothing to undo." }
      return old ? {
        headline: <>Change the role {quoted(old.name)}: {counts(added, removed)}, {holders} {holders === 1 ? "person" : "people"}</>,
        effect: <><p>{!added.length && !removed.length ? "The permissions stay the same." : !holders ? "Nobody has this role now." : added.length ? "Everyone with this role gets the added permissions." : "Nobody gets new permissions."}</p>
          {removed.length > 0 && holders > 0 && <p className="text-tone-warning">Members lose the removed permissions from this role. Another role may still grant them.</p>}</>,
        undo: "Save the previous name and list again, if still allowed.", ...refused,
      } : {
        headline: <>Create the role {quoted(a.name!)}</>, effect: "This saves a permission list. It does not give anyone the role.",
        undo: "Delete it on the Roles page.", ...refused,
      }
    },
    member_add: () => {
      const person = people![0]!
      return {
        headline: <>Add {quoted(person.name)} to Noovoleum</>,
        effect: person.member ? "Already a member. Auth will refuse this request." : "This adds a plain member, without giving them admin access or app roles.",
        undo: person.member ? "Nothing to undo." : "Remove the member on the Members page.",
      }
    },
    member_app_roles_change: () => {
      const person = people!.find((x) => x.member === a.member)!
      const give = unique(a.add).filter((id) => !person.roles.includes(id)), take = unique(a.remove).filter((id) => person.roles.includes(id))
      const names = (ids: string[]) => ids.map((id, i) => <Fragment key={id}>{i > 0 && ", "}{quoted(roles?.find((r) => r.id === id)?.name ?? id)}</Fragment>)
      return {
        headline: <>{give.length ? <>Give {quoted(person.name)} {names(give)}{!!take.length && <> and take away {names(take)}</>}</>
          : take.length ? <>Take {names(take)} from {quoted(person.name)}</> : <>Keep the same roles for {quoted(person.name)}</>}</>,
        effect: <><p>Only the listed roles for this member are affected.</p>
          {!!take.length && <p className="text-tone-warning">They lose access through the roles taken away. Other roles can still give the same access.</p>}</>,
        undo: give.length || take.length ? "Reverse the changes on the Members page." : "Nothing to undo.",
      }
    },
  }
  return Object.hasOwn(changes, p.tool) ? changes[p.tool as AdminChange]() : {
    headline: quoted(p.tool), effect: "Check the exact request before approving.", undo: "Not known.",
  }
}

const unique = (items?: string[]) => [...new Set(items)]
function roleDiff(role: Role | undefined, a: Args) {
  const old = role?.permissions ?? [], next = unique(a.permissions)
  return { added: next.filter((x) => !old.includes(x)), removed: old.filter((x) => !next.includes(x)), kept: next.filter((x) => old.includes(x)) }
}

function Callback({ url, audience, mcp, auth }: { url: string; audience: string; mcp?: string; auth: string }) {
  const callback = new URL(url), host = callback.hostname.replace(/\.+$/, "")
  const reserved = host === auth.replace(/\.+$/, "") ? "Auth" : host === mcp?.replace(/\.+$/, "") ? "MCP" : null
  return <p><bdi className="block font-mono">{address(url)}</bdi>
    {callback.host === new URL(audience).host ? <span className="text-muted-foreground">Same host as the app address</span>
      : <span className="text-tone-warning">Different host. Check that the same operator controls both addresses.</span>}
    {reserved && <strong className="block text-tone-warning">This callback goes to the {reserved} host.</strong>}</p>
}

function Change({ proposal: p }: { proposal: Proposal }) {
  const issuer = useIssuer()
  const facts = p.facts!, app = facts.app
  const a = JSON.parse(p.arguments!) as Args
  // Named twice is still once: the server stores a set, and a repeated name must not pad a list or its number.
  for (const k of ["permissions", "add", "remove"] as const) if (a[k]) a[k] = unique(a[k])
  const picture = (label: string, png?: string | null) => <figure className="space-y-1"><figcaption>{label}</figcaption>{png
    ? <img alt={label} src={`data:image/png;base64,${png}`} className="size-14 rounded-lg object-contain" /> : <span>Default icon</span>}</figure>
  const short = (permission: string) => notAllowed(facts, permission), unknown = (permission: string) => notKnown(facts, permission)
  const permissions = (items: string[]) => items.length
    ? <span className="[overflow-wrap:anywhere]">{items.map((x, i) => <Fragment key={x}>{i > 0 && ", "}<code>{plain(x)}</code>{(unknown(x) || short(x)) && <span className="text-tone-warning"> ({unknown(x) ? "not a permission of any app" : "not allowed now"})</span>}</Fragment>)}</span>
    : <span className="text-muted-foreground">none</span>
  const role = (id: string) => facts.roles?.find((r) => r.id === id)
  const { added, removed, kept } = roleDiff(facts.roles?.[0], a)
  const current = (r: Role) => <p key={r.uid}>Current role: {quoted(r.name)} · <code>{r.id}</code> · version {r.version}{r.members !== undefined && <> · {r.members} {r.members === 1 ? "member" : "members"}</>}<br />{permissions(r.permissions)}</p>
  const named = [...a.add ?? [], ...a.remove ?? []]
  // Taken off the list, but a wildcard entry still allows it: never shown as something that ends.
  const stays = (a.remove ?? []).filter((x) => facts.still_allowed?.includes(x)), ends = (a.remove ?? []).filter((x) => !facts.everything && !short(x) && !stays.includes(x))
  const member = facts.people?.find((x) => x.member === a.member)
  const given = (id: string, verb: "allows" | "allowed") => {
    const r = role(id), unchanged = member?.roles.includes(id) === (verb === "allows")
    return <p key={`${verb}-${id}`}>{verb === "allows" ? "Give" : "Take away"} role {r ? <>{quoted(r.name)} · <code>{r.id}</code>, which {verb} {permissions(r.permissions)}</> : <><code>{id}</code>, which does not exist</>}{unchanged && " (no change)"}</p>
  }
  return <>
    {p.tool === "app_register" && <>
      {facts.audience && <p>App address: <bdi className="font-mono">{address(facts.audience)}</bdi></p>}
      <p>After sign-in, people go to:{!facts.redirects?.length && " none"}</p>
      {facts.redirects?.map((url) => <Callback key={url} url={url} audience={facts.audience!} auth={issuer.hostname} mcp={p.mcp_host} />)}
      <p>Permission registry: {facts.registry ? <bdi className="font-mono">{address(facts.registry)}</bdi> : <span className="text-muted-foreground">none</span>}</p>
    </>}
    {app && <>
      <p>Current app: {quoted(app.name)} · <code>{app.app}</code> · {app.disabled ? <strong className="text-tone-warning">Off</strong> : "On"}</p>
      {a.disabled !== undefined && <p>Switch this app <strong>{a.disabled ? "off" : "on"}</strong>.</p>}
      {a.display_name !== undefined && <p>Change the name to {quoted(a.display_name ?? app.original_name)}{a.display_name === null && " (app default)"}.</p>}
      {a.icon !== undefined && <div className="flex gap-6">{picture("Current icon", app.icon)}{picture("New icon", a.icon)}</div>}
    </>}
    {p.tool === "member_app_roles_change" && <>
      <p>Change the app roles for {member ? <>member {quoted(member.name)} · <bdi>{ascii(member.email)}</bdi></> : <>member <code>{a.member}</code></>}:</p>
      {(a.add ?? []).map((id) => given(id, "allows"))}
      {(a.remove ?? []).map((id) => given(id, "allowed"))}
    </>}
    {p.tool === "app_role_save" && wrongVersion(facts, a) && <p className="text-tone-warning">Wrong role version. Auth will refuse this request.</p>}
    {p.tool === "app_role_save" && outOfReach(facts, a) && <p className="text-tone-warning">Auth cannot save this list while it includes unavailable permissions.</p>}
    {p.tool === "app_role_save" && (facts.roles?.length
      ? <>
        <p>Replace role {quoted(facts.roles[0]!.name)} · <code>{a.role}</code> · version {a.version}{facts.roles[0]!.members !== undefined && <> · {facts.roles[0]!.members} {facts.roles[0]!.members === 1 ? "member" : "members"}</>}</p>
        {a.name !== facts.roles[0]!.name && <p>Change the name to {quoted(a.name!)}.</p>}
        <p>Added: {permissions(added)}</p>
        <p>Removed: {permissions(removed)}</p>
        {kept.some((x) => short(x) || unknown(x)) && <p>Unchanged but unavailable: {permissions(kept.filter((x) => short(x) || unknown(x)))}</p>}
        {kept.length > 0 && <details><summary className="cursor-pointer text-muted-foreground touch:min-h-11">Unchanged: {kept.length} {kept.length === 1 ? "permission" : "permissions"}</summary>{permissions(kept)}</details>}
      </>
      : <p>Create role {quoted(a.name!)} with these permissions: {permissions(a.permissions ?? [])}</p>)}
    {p.tool === "allowed_permissions_change" && <>
      {a.remove?.some(short) && <p>Already not allowed: {permissions(a.remove.filter(short))}</p>}
      {!!a.add?.length && <p>Allow: {permissions(a.add)}</p>}
      {!!ends.length && <p className="text-tone-warning">Stop allowing: {permissions(ends)}</p>}
      {!!stays.length && <p className="text-tone-warning">Still allowed after this, because a wider entry covers it: {permissions(stays)}</p>}
    </>}
    {p.tool === "allowed_permissions_change" && facts.roles?.map((r) => <div key={r.uid} className="space-y-1">{current(r)}
      <p className="text-muted-foreground">Named here: {permissions(named.filter((x) => r.permissions.includes(x)))}</p></div>)}
    {facts.people?.map((person) => <p key={person.id}>{person.member === a.member ? "Member" : "Person"}: {quoted(person.name)} · <bdi>{ascii(person.email)}</bdi> · {person.active ? "Active" : "Inactive"}{!!person.roles.length && <> · {person.roles.join(", ")}</>}</p>)}
    {facts.apps?.map((item) => <p key={item.app}>App: {quoted(item.name)} · <code>{item.app}</code> · {item.disabled ? <strong className="text-tone-warning">Off</strong> : "On"}</p>)}
  </>
}

function Detail({ proposal: p }: { proposal: Proposal }) {
  const me = useMe(), cache = useQueryClient()
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const [checked, setChecked] = useState(false), [unsaved, setUnsaved] = useState(false), remember = checked && !!p.can_remember
  const irreversible = p.irreversible ?? p.locked
  const open = p.status === "open" && Date.parse(p.expires_at) > Date.now(), state = stateOf(p)
  const { headline, effect, undo } = explain(p)
  const note = p.status === "open" ? undefined : ENDED[p.status].note?.(appOf(p))
  // An approval goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, otherwise the
  // server asks and the confirmation shows. Its state is the server's: the stored mark, and whether this yes is "don't ask again".
  const decide = async (body: { decision: "deny" } | ({ decision: "approve" } & Partial<Proof>)) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      const r = await json<{ remembered?: boolean }>(`/v1/mcp/proposals/${encodeURIComponent(p.id)}`, { method: "POST", body: JSON.stringify({ ...body, digest: p.digest, ...(remember && body.decision === "approve" && { remember }) }) })
      setConfirming(false); setUnsaved(r.remembered === false)
      if (r.remembered) await cache.invalidateQueries({ queryKey: ["mcp-asks", me.user.id] })
    } catch (e) {
      if (body.decision === "approve" && !confirming && e instanceof ApiError && e.code === "step_up_required") { setConfirming(true); return }
      setError(e instanceof Error ? e.message : "Could not send your answer. Try again."); setAttempt((n) => n + 1)
    } finally { await cache.invalidateQueries({ queryKey: ["mcp-proposals", me.user.id] }); setBusy(false) }
  }
  return <Card role="article" aria-labelledby="proposal" className="@container min-w-0 px-4 [overflow-wrap:anywhere]">
    <header>
      <div className="flex items-start justify-between gap-3"><h2 id="proposal" className="min-w-0 text-lg leading-tight font-semibold [overflow-wrap:anywhere]">{headline}</h2>
        <span role="status" className={cn("shrink-0 text-xs leading-6 font-semibold", state.tone)}>{state.label}</span></div>
      <p className="mt-1 text-[13px] text-muted-foreground">Asked by <bdi>{agentOf(p)}</bdi>, as you · <time dateTime={p.created_at}>{time.format(new Date(p.created_at))}</time>{appBeside(p)}</p>
    </header>
    {!open && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!error && note && <p className={cn("rounded-lg border px-3 py-2.5 text-sm", state.tone === "text-tone-warning" && "border-tone-warning/45 bg-tone-warning/10")}>{note}</p>}
    {p.reason && (open || p.status === "unknown") && <div className="rounded-lg bg-muted px-3 py-2 text-sm">
      <p className="text-xs text-muted-foreground">Why, in the agent’s words</p>{quoted(p.reason)}
    </div>}
    {p.arguments !== undefined && <>
      <div className="grid items-start gap-2.5 text-sm @xl:grid-cols-[1fr_1.15fr]">
        {open && <Card role="region" aria-label="If you approve" className="min-w-0 gap-2 px-3 py-2.5">
          <h3 className="text-xs font-semibold text-muted-foreground">If you approve</h3>
          {effect}
          <p><strong>Undo:</strong> {undo}</p>
        </Card>}
        <Card role="region" aria-label="Check this" className={cn("min-w-0 gap-2 px-3 py-2.5", !open && "col-span-full")}>
          <h3 className="text-xs font-semibold text-muted-foreground">Check this</h3>
          {p.facts && !p.reads ? <Change proposal={p} /> : <Arguments value={p.arguments} />}
        </Card>
      </div>
      <details className="rounded-lg border px-3 text-[13px] open:space-y-2 open:pb-2">
        <summary className="cursor-pointer py-2 text-muted-foreground touch:py-3">Technical details</summary>
        <p>Tool: {quoted(p.tool)} · App ID: {quoted(p.app)} · Request ID: {quoted(p.id)}</p>
        <p>Title: {quoted(p.title)}</p>
        {p.facts && <><h3 className="font-medium">Current details</h3><Arguments value={JSON.stringify(p.facts)} /></>}
        <h3 className="font-medium">Exact request</h3>
        <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{(p.kind === "admin" ? ascii : plain)(p.arguments)}</pre>
      </details>
    </>}
    {unsaved && !open && <p role="status" className="text-sm text-muted-foreground">“Don’t ask again” was not saved.</p>}
    {open && p.strong && p.proof === "window" && <p className="text-sm text-muted-foreground">Confirm with a passkey or authenticator, not a PIN.</p>}
    {open && !p.critical && p.can_remember && <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm font-medium touch:min-h-11"><Checkbox checked={checked} disabled={busy} onCheckedChange={(on) => { setChecked(on === true); setError("") }} />Don’t ask again for this action</label>}
    {/* The key: a confirmation is for the box as it is ticked now, never as it was. */}
    {open && (confirming
      ? <div className="border-t pt-4"><ConfirmIdentity key={String(remember)} busy={busy} error={error} setError={setError} attempt={attempt} submit="Approve" strong={p.strong} destructive={irreversible} cancel="Back"
          onProof={(proof) => void decide({ decision: "approve", ...proof })} onCancel={() => { setConfirming(false); setError("") }} /></div>
      : <>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-3"><Button variant="outline" className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => void decide({ decision: "deny" })}>Deny</Button>
          <Button variant={irreversible ? "destructive" : "default"} className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => { setError(""); void decide({ decision: "approve" }) }}>Approve</Button></div></>)}
  </Card>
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
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 md:hidden">
              <Link to="/approvals" search={{ id: undefined }} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground"><ChevronLeft aria-hidden className="size-4" />Approvals</Link>
              <Environment />
            </div>
            {shown ? <Detail key={shown.id} proposal={shown} /> : id && <p className="text-sm text-muted-foreground">This request isn’t yours, or it is older than 30 days.</p>}
          </div>
        </div>}
    </QueryState>
  </>
}
