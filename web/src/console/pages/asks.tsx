// What needs approval (contract/designs/mcp-gateway.md, P11 to P16): for one app at a time, what this person's agents ask before they do it.
// Titles and names come from the app, so they are shown as plain text. The server decides again on every call; this only shows and saves.
import { useId, useState } from "react"
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronLeft, Lock, ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { idUnlessSame } from "../components/grant-picker"
import { QueryState } from "../components/query-state"
import { ApiError, json } from "../directory-data"
import { useMe } from "../shell"
import { ConfirmIdentity, type AskChange, type Proof } from "./access"
import { ApprovalsHeader, plain } from "./proposals"

type Choices = { app: string; name: string; every: boolean; settings: { tool: string; ask: boolean }[] }
type Action = { tool: string; title: string; kind: "reads" | "runs" | "asks" | "always" }
type Actions = { connected: boolean; error: string | null; tools: Action[] }
const choicesQuery = (user: string) => queryOptions({ queryKey: ["mcp-asks", user], retry: false, queryFn: ({ signal }) => json<Choices[]>("/v1/mcp/asks", { signal }) })
// Every read asks the app itself and is recorded, so only when the page opens or the person asks again.
const actionsQuery = (user: string, app: string) => queryOptions({ queryKey: ["mcp-asks", user, "actions", app], retry: false, staleTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: ({ signal }) => json<Actions>(`/v1/mcp/asks/${encodeURIComponent(app)}`, { method: "POST", signal }) })

const ROW = "flex min-h-10 items-center justify-between gap-3 px-3.5 py-1.5 text-sm touch:min-h-11"
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section aria-label={title}><h3 className="mb-2 text-xs font-medium text-muted-foreground">{title}</h3><ul className="divide-y overflow-hidden rounded-lg border">{children}</ul></section>
}

function AppChoices({ choices }: { choices: Choices }) {
  const me = useMe(), cache = useQueryClient(), ids = useId(), actions = useQuery(actionsQuery(me.user.id, choices.app))
  const [draft, setDraft] = useState<ReadonlyMap<string, boolean>>(new Map()) // an empty name is "every change"
  const [confirming, setConfirming] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0)
  const name = plain(choices.name), tools = actions.data?.tools ?? [], saved = new Map(choices.settings.map((s) => [s.tool, s.ask]))
  const known = new Set(tools.map((t) => t.tool))
  // A saved choice shows also when the app did not name its action.
  const mine: Action[] = [...tools.filter((t) => t.kind === "runs" || t.kind === "asks"), ...actions.isPending ? [] : choices.settings.filter((s) => !known.has(s.tool)).map((s) => ({ tool: s.tool, title: s.tool, kind: "asks" as const }))]
  const always = tools.filter((t) => t.kind === "always"), reads = tools.filter((t) => t.kind === "reads").length
  const now = (t: Action) => saved.get(t.tool) ?? t.kind === "asks"
  const every = draft.get("") ?? choices.every
  const changes: AskChange[] = [...every !== choices.every ? [{ tool: "", from: choices.every, to: every }] : [],
    // While every change asks, the single choices are locked, so none of them is saved with it.
    ...(every ? [] : mine).flatMap((t) => { const to = draft.get(t.tool); return to === undefined || to === now(t) ? [] : [{ tool: t.tool, from: saved.get(t.tool) ?? null, to }] })]
  // A confirmation is for exactly the list it was opened for, also when that list changes because the page read the settings again.
  const list = JSON.stringify(changes), asking = changes.length > 0 && confirming === list
  // The save goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and the confirmation
  // shows only if the server asks, which it does for every choice except one that only asks more.
  // Two actions with one title are told apart by their own names.
  const twin = (t: Action) => t.title !== t.tool && [...mine, ...always].filter((x) => x.title === t.title).length > 1
  const label = (t: Action) => <span className="min-w-0 [overflow-wrap:anywhere]">{plain(t.title)}{twin(t) && <span className="block font-mono text-xs text-muted-foreground">{plain(t.tool)}</span>}</span>
  // Any change ends a confirmation that was made for the changes before it.
  const set = (tool: string, ask: boolean, was: boolean) => {
    const next = new Map(draft)
    if (ask === was) next.delete(tool); else next.set(tool, ask)
    setConfirming(""); setError(""); setDraft(next)
  }
  const save = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      await json(`/v1/mcp/asks/${encodeURIComponent(choices.app)}`, { method: "PUT", body: JSON.stringify({ changes, ...proof }) })
      // What was saved shows at once, also when the read after it fails.
      cache.setQueryData(choicesQuery(me.user.id).queryKey, (old) => old?.map((a) => a.app !== choices.app ? a : changes.reduce((b, x) =>
        x.tool ? { ...b, settings: [...b.settings.filter((s) => s.tool !== x.tool), { tool: x.tool, ask: x.to }] } : { ...b, every: x.to }, a)))
      setDraft(new Map()); setConfirming("")
      await cache.invalidateQueries({ queryKey: choicesQuery(me.user.id).queryKey, exact: true })
    } catch (e) {
      if (!asking && e instanceof ApiError && e.code === "step_up_required") setConfirming(list)
      else { setError(e instanceof Error ? e.message : "Could not save. Try again."); setAttempt((n) => n + 1) }
      await cache.invalidateQueries({ queryKey: choicesQuery(me.user.id).queryKey, exact: true })
    } finally { setBusy(false) }
  }
  const id = idUnlessSame(choices.app, choices.name)
  return <article aria-labelledby={`${ids}name`} className="rounded-lg border bg-card">
    <div className="space-y-[18px] p-4 md:p-6">
      <header><h2 id={`${ids}name`} className="text-lg leading-tight font-semibold [overflow-wrap:anywhere]">{name}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">For all your agents{id && <span className="block font-mono text-xs">{id}</span>}</p></header>
      <RadioGroup aria-label={`When agents ask you in ${name}`} value={every ? "every" : "matters"} onValueChange={(v) => set("", v === "every", choices.every)} disabled={busy} className="gap-2.5 sm:grid-cols-2">
        {([["every", "Ask before every change"], ["matters", "Ask only when it matters"]] as const).map(([value, text]) =>
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 text-sm font-medium has-[[data-checked]]:border-primary has-[[data-checked]]:bg-primary/6"><RadioGroupItem value={value} />{text}</label>)}
      </RadioGroup>
      {actions.isPending ? <QueryState pending pendingLabel={`Loading what ${name} can do`} error={null} errorTitle="" onRetry={() => {}}>{null}</QueryState> : <>
        {actions.error || actions.data.error
          ? <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground"><p role="status">{actions.error ? actions.error.message : `${name} didn’t answer, so some actions may be missing.`}</p>
            <Button size="sm" variant="outline" className="touch:h-11" disabled={actions.isRefetching} onClick={() => void actions.refetch()}>Try again</Button></div>
          : !actions.data.connected && <p className="text-sm text-muted-foreground">Connect an agent to {name} to see its actions here.</p>}
        {mine.length > 0 && <Group title="You decide">{mine.map((t) => {
          const asks = every || (draft.get(t.tool) ?? now(t)), changed = changes.some((x) => x.tool === t.tool)
          return <li key={t.tool}><label className={cn(ROW, !every && "cursor-pointer", changed && "bg-tone-warning/9")}>{label(t)}
            <span className="flex shrink-0 items-center gap-2.5"><span id={`${ids}${t.tool}`} className={cn("text-[13px]", !asks && "text-muted-foreground")}>{asks ? "Asks first" : "Runs"}{changed && <span className="sr-only">, not saved yet</span>}</span>
              <Switch aria-label={`Ask before: ${plain(t.title)}${twin(t) ? ` (${plain(t.tool)})` : ""}`} aria-describedby={`${ids}${t.tool}`} checked={asks} disabled={busy || every} onCheckedChange={(on) => set(t.tool, on, now(t))} className="data-unchecked:bg-muted-foreground/40 dark:data-unchecked:bg-muted-foreground/40" /></span></label></li>
        })}</Group>}
        {always.length > 0 && <Group title="Always asks">{always.map((t) => <li key={t.tool} className={ROW}>{label(t)}<span className="flex shrink-0 items-center gap-2.5 text-[13px] text-muted-foreground">Can’t be undone<Lock aria-hidden className="size-4" /></span></li>)}</Group>}
        {reads > 0 && <Group title="Never asks"><li className={ROW}>{reads === 1 ? "1 action that only reads" : `${reads} actions that only read`}</li></Group>}
      </>}
      {asking && <div className="border-t pt-4"><ConfirmIdentity busy={busy} error={error} setError={setError} attempt={attempt} submit="Save" cancel="Back"
        onProof={(proof) => void save(proof)} onCancel={() => { setConfirming(""); setError("") }} /></div>}
    </div>
    {/* Stays in view on a long list: nothing counts before it is saved. */}
    {!asking && (changes.length > 0 || error) && <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 rounded-b-lg border-t bg-card px-4 py-3 md:px-6">
      {error && <p role="alert" className="mr-auto min-w-0 text-sm text-destructive">{error}</p>}
      {changes.length > 0 && <><Button variant="outline" className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => { setDraft(new Map()); setError("") }}>Cancel</Button>
        <Button className="max-sm:flex-1 touch:h-11" disabled={busy} onClick={() => { setError(""); void save() }}>Save</Button></>}
    </div>}
  </article>
}

export function AsksPage({ app }: { app?: string }) {
  const me = useMe(), query = useQuery(choicesQuery(me.user.id)), all = query.data ?? []
  // The first app is open already; on a phone the list comes first when there is more than one.
  const chosen = all.find((a) => a.app === app), shown = chosen ?? all[0], several = all.length > 1
  return <>
    <ApprovalsHeader />
    <QueryState pending={query.isPending} pendingLabel="Loading what needs approval" error={query.data ? null : query.error} errorTitle="Could not load what needs approval" onRetry={() => void query.refetch()} retrying={query.isRefetching}>
      {query.data && query.error && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground"><p role="status">Could not check for newer settings.</p>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={query.isRefetching} onClick={() => void query.refetch()}>Try again</Button></div>}
      {!shown ? <EmptyState icon={ShieldCheck} title="No apps yet" description="Here you choose what agents ask you before they change something in your apps." />
        : <div className="grid items-start gap-6 md:grid-cols-[20rem_minmax(0,1fr)]">
          <nav aria-label="Apps" className={cn((!several || chosen) && "max-md:hidden")}>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Apps</h2>
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">{all.map((a) => <li key={a.app}><Link to="/approvals/settings" search={{ app: a.app }}
              className={cn("flex min-h-10 items-center border-l-[3px] border-transparent px-3.5 py-2.5 text-sm font-medium outline-none [overflow-wrap:anywhere] hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11", a.app === shown.app && "md:border-primary md:bg-muted")}>{plain(a.name)}</Link></li>)}</ul>
          </nav>
          <div className={cn(several && !chosen && "max-md:hidden")}>
            {several && <Link to="/approvals/settings" search={{ app: undefined }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Apps</Link>}
            <AppChoices key={shown.app} choices={shown} />
          </div>
        </div>}
    </QueryState>
  </>
}
