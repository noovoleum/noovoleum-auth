// What agents ask this person to approve (contract/designs/mcp-gateway.md, Proposals): the waiting ones and the last 30 days.
// Everything about a call comes from an agent or an app, so it is shown as plain text and in full.
import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useLocation } from "@tanstack/react-router"
import { ChevronLeft, Lock, ShieldCheck } from "lucide-react"
import { Button, Checkbox, EmptyState, cn } from "@noovoleum/ui"
import { idUnlessSame } from "../components/grant-picker"
import { QueryState } from "../components/query-state"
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
  cancelled: { label: "Cancelled", tone: "text-muted-foreground", note: () => "The agent was disconnected or lost its access." },
}
const left = (p: Proposal) => `${Math.max(1, Math.ceil((Date.parse(p.expires_at) - Date.now()) / 60_000))} min left`
const stateOf = (p: Proposal) => p.status !== "open" ? ENDED[p.status] : Date.parse(p.expires_at) > Date.now() ? { label: left(p), tone: "text-tone-warning" } : ENDED.expired
const appOf = (p: Proposal) => plain(p.app_name)
const agentOf = (p: Proposal) => plain(p.agent ?? "An agent")
const time = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
/** Characters that hide, that look like a plain space, or that turn the reading direction around, by their number. The ⟨ itself too, so that nobody can type such a mark. */
export const plain = (s: string) => s.replace(/(?! )[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800⟨]/gu, (c) => c === "\n" || c === "\t" ? c : `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`)

/** The title and the two pages below it. On a phone an opened request stands alone. */
export function ApprovalsHeader({ alone }: { alone?: boolean }) {
  const settings = useLocation({ select: (location) => location.pathname === "/approvals/settings" })
  return <div className={cn("space-y-2", alone && "max-md:hidden")}>
    <PageHeader title={settings ? APPROVAL_SETTINGS : "Approvals"} />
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
          <span className="flex justify-between gap-3 text-[13px] text-muted-foreground"><span className="min-w-0 [overflow-wrap:anywhere]">{appOf(p)} · {agentOf(p)}</span>
            {/* The waiting ones have their minutes left; the others would often read the same without it. */}
            {!waiting([p]).length && <time dateTime={p.created_at} className="shrink-0 tabular-nums">{time.format(new Date(p.created_at))}</time>}</span>
        </Link>
      </li> })}
    </ul>
  </section>
}

/** Every text in quotes, as it is: "false" is not false, whatever letters it is written with. */
const written = (v: unknown) => typeof v === "string" ? `"${v}"` : JSON.stringify(v, null, 2)
const nameOf = (k: string) => /^[\w.-]+$/.test(k) ? k : JSON.stringify(k)
function Arguments({ value }: { value: string }) {
  const rows = Object.entries(JSON.parse(value) as Record<string, unknown>)
  if (!rows.length) return <p className="text-sm text-muted-foreground">Sent without any details.</p>
  return <dl className="overflow-hidden rounded-lg border text-[13px]">
    {rows.map(([k, v]) => <div key={k} className="grid border-t first:border-t-0 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="bg-muted/60 px-3 py-2 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(nameOf(k))}</dt>
      <dd className="px-3 py-2 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{plain(written(v))}</dd>
    </div>)}
  </dl>
}

function Detail({ proposal: p }: { proposal: Proposal }) {
  const me = useMe(), cache = useQueryClient()
  const [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const [checked, setChecked] = useState(false), [unsaved, setUnsaved] = useState(false), remember = checked && !!p.can_remember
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
      <p className="mt-1 text-[13px] text-muted-foreground">{open ? `${agentOf(p)} asks to do this in ${appOf(p)}, as you.` : `${agentOf(p)} asked to do this in ${appOf(p)}, as you.`}
        {names && <span className="block font-mono text-xs">{names}</span>}</p>
    </header>
    {note && <p className={cn("rounded-lg border px-3 py-2.5 text-sm", state.tone === "text-tone-warning" && "border-tone-warning/45 bg-tone-warning/10")}>{note}</p>}
    {p.arguments !== undefined && <Arguments value={p.arguments} />}
    {unsaved && !open && <p role="status" className="text-sm text-muted-foreground">“Don’t ask again” was not saved.</p>}
    {open && p.locked && <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Lock aria-hidden className="size-4 shrink-0" />Always asks: this can’t be undone.</p>}
    {open && p.can_remember && <label className="flex w-fit cursor-pointer items-center gap-2.5 text-sm font-medium touch:min-h-11"><Checkbox checked={checked} disabled={busy} onCheckedChange={(on) => { setChecked(on === true); setError("") }} />Don’t ask again for this action</label>}
    {/* The key: a confirmation is for the box as it is ticked now, never as it was. */}
    {open && (confirming
      ? <div className="border-t pt-4"><ConfirmIdentity key={String(remember)} busy={busy} error={error} setError={setError} attempt={attempt} submit="Approve" destructive={p.locked} cancel="Back"
          onProof={(proof) => void decide({ decision: "approve", ...proof })} onCancel={() => { setConfirming(false); setError("") }} /></div>
      : <>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-3"><Button variant="outline" className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => void decide({ decision: "deny" })}>Deny</Button>
          <Button variant={p.locked ? "destructive" : "default"} className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => { setError(""); void decide({ decision: "approve" }) }}>Approve</Button></div></>)}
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
      {!all.length ? <EmptyState icon={ShieldCheck} title="Nothing to approve" description="When an agent wants to delete or overwrite something as you, it asks here first." />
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
