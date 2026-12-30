// Approval Settings (contract/designs/mcp-gateway.md, P11 to P16): for one app at a time, what this person's agents may do there —
// reads and changes apart, each action and each group with always allow, always ask or blocked. Titles and names come from the app,
// so they are shown as plain text. The draft is the list of changes itself; what every control shows is `decide(applyChanges(rows,
// draft))`, the same two functions the server uses, so the page cannot disagree with it. The server decides again on every call.
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useBlocker } from "@tanstack/react-router"
import { Ban, ChevronLeft, CircleCheck, Hand, Lock, ShieldCheck } from "lucide-react"
import { Button, EmptyState, Input, QueryState, RadioGroup, RadioOption, cn } from "@noovoleum/ui"
import { applyChanges, decide, type Asks, type Choice, type ChoiceChange, type SavedChoice, type SettingChange } from "../../../../shared/approval-setting.ts"
import { idUnlessSame } from "../components/grant-picker"
import { ApiError, json } from "../directory-data"
import { useMe } from "../shell"
import { AccessIcon, ConfirmIdentity, type Proof } from "./access"
import { ApprovalsHeader, plain } from "./proposals"
import { useUnsavedLeaveGuard } from "./role-parts"

type Stored = SavedChoice
type AppRow = { app: string; name: string; choices: Stored[] }
type Action = { tool: string; title: string; kind: Asks }
type Actions = { connected: boolean; error: string | null; tools: Action[] }
/** One choice waiting to be saved: `from` is worked out when Save is pressed, `shown` is fixed when a group is set to allow. */
type Draft = ChoiceChange

const choicesQuery = (user: string) => queryOptions({ queryKey: ["mcp-asks", user], retry: false, queryFn: ({ signal }) => json<AppRow[]>("/v1/mcp/asks", { signal }) })
// Every read asks the app itself and is recorded, so only when the page opens, after a save that allowed something, or when the person asks again.
const actionsQuery = (user: string, app: string) => queryOptions({ queryKey: ["mcp-asks", user, "actions", app], retry: false, staleTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: ({ signal }) => json<Actions>(`/v1/mcp/asks/${encodeURIComponent(app)}`, { method: "POST", signal }) })

const WORDS: Record<Choice, string> = { allow: "Always allow", ask: "Always ask", block: "Blocked" }
const LEGEND: Record<Choice, string> = { allow: "just runs", ask: "you approve each time", block: "never" }
const ICONS: Record<Choice, typeof Ban> = { allow: CircleCheck, ask: Hand, block: Ban }
const TONE: Record<Choice, string> = { allow: "text-tone-success", ask: "text-tone-warning", block: "text-tone-error" }
const CHECKED: Record<Choice, string> = { allow: "data-checked:text-tone-success", ask: "data-checked:text-tone-warning", block: "data-checked:text-tone-error" }
const PRESSED: Record<Choice, string> = { allow: "aria-pressed:text-tone-success", ask: "aria-pressed:text-tone-warning", block: "aria-pressed:text-tone-error" }
const CHOICES = ["allow", "ask", "block"] as const

/** The app's uploaded picture, else the shared mark for its ID, else the general symbol (AccessIcon). */
const iconOf = (app: string) => ({ id: app, icon: `/v1/engine/apps/${encodeURIComponent(app)}/icon` })

/** The same rows as a set keyed by group and tool: two lists of rows are the same when they say the same thing. */
function sameRows(a: readonly Stored[], b: readonly Stored[]): boolean {
  const map = (rows: readonly Stored[]) => new Map(rows.map((r) => [`${r.reads}|${r.tool}`, r.setting]))
  const one = map(a), two = map(b)
  return one.size === two.size && [...one].every(([k, v]) => two.get(k) === v)
}

/** One choice of three for a single action, drawn as a small bar of icons. A radio group: one tab stop, arrow keys move and choose, each has its name. */
function ChoiceRadio({ label, value, onValue, disabled, why }: { label: string; value: Choice | "mixed"; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>> }) {
  return <RadioGroup aria-label={label} value={value} onValueChange={(v) => onValue(v as Choice)} disabled={disabled} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {CHOICES.map((v) => {
      const Icon = ICONS[v], reason = why?.[v]
      return <RadioOption key={v} value={v} disabled={disabled || !!reason} aria-label={WORDS[v]} title={reason ?? WORDS[v]} className={cn(CHECKED[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </RadioOption>
    })}
  </RadioGroup>
}

/** One choice of three for a whole group: three buttons, the one every action in the group shows is pressed. A press always applies,
 *  also when it is pressed already: that is how a stored rule is set or replaced. */
function ChoiceButtons({ label, value, onValue, disabled, why }: { label: string; value: Choice | "mixed"; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>> }) {
  return <div role="group" aria-label={label} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {CHOICES.map((v) => {
      const Icon = ICONS[v], reason = why?.[v]
      return <button key={v} type="button" aria-pressed={value === v} aria-label={WORDS[v]} title={reason ?? WORDS[v]} disabled={disabled || !!reason} onClick={() => onValue(v)}
        className={cn("relative inline-flex aspect-square size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 aria-pressed:bg-foreground/12", PRESSED[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </button>
    })}
  </div>
}

function AppChoices({ choices }: { choices: AppRow }) {
  const me = useMe(), cache = useQueryClient(), ids = useId(), actions = useQuery(actionsQuery(me.user.id, choices.app))
  const [draft, setDraft] = useState<Draft[]>([])
  // The body the confirmation was opened for: it closes for good as soon as the body differs, and comes back only if the server asks again.
  const [confirming, setConfirming] = useState(""), [strong, setStrong] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [q, setQ] = useState("")
  // While a save is under way, navigation waits (the same pattern as applications.tsx).
  const pending = useRef(false), block = useCallback(() => pending.current, [])
  useBlocker({ shouldBlockFn: block, enableBeforeUnload: block })

  const name = plain(choices.name), tools = actions.data?.tools ?? [], rows = choices.choices
  // The app answered with its list: only then can an action be allowed (the server asks the app again before it saves one).
  const answered = !actions.isPending && !actions.isError && !!actions.data?.connected && !actions.data.error
  const preview = applyChanges(rows, draft)
  const named = new Set(tools.map((t) => t.tool))
  // What the app names, then a saved choice for an action it did not name, under its own name.
  const groupRows = (reads: boolean): Action[] => [
    ...tools.filter((t) => (t.kind === "reads") === reads),
    ...rows.filter((r) => r.reads === reads && r.tool && !named.has(r.tool)).sort((a, b) => a.tool.localeCompare(b.tool))
      .map((r): Action => ({ tool: r.tool, title: r.tool, kind: reads ? "reads" : "runs" })),
  ]
  // What the action does now, and what it will do once the draft is saved. Both are the server's own decision.
  const before = (t: Action) => decide(rows, t.tool, t.kind), valueOf = (t: Action) => decide(preview, t.tool, t.kind)
  const everyRow = [...groupRows(true), ...groupRows(false)]
  const twin = (t: Action) => t.title !== t.tool && everyRow.filter((x) => x.title === t.title).length > 1
  const labelOf = (t: Action) => `${plain(t.title)}${twin(t) ? ` (${plain(t.tool)})` : ""}`
  const actionFor = (tool: string, reads: boolean): Action => everyRow.find((t) => t.tool === tool) ?? { tool, title: tool, kind: reads ? "reads" : "runs" }
  const titleOf = (c: { tool: string; reads: boolean }) => c.tool ? labelOf(actionFor(c.tool, c.reads)) : c.reads ? "All reads" : "All changes"

  // What Save sends: `from` is the stored row as it is now, `shown` is what it was when the group was set to allow.
  const changes: SettingChange[] = draft.map(({ tool, reads, to, shown }) => ({ tool, reads, from: rows.find((r) => r.reads === reads && r.tool === tool)?.setting ?? null, to, ...(shown && { shown }) }))
  const body = JSON.stringify({ changes }), dirty = draft.length > 0
  const leave = useUnsavedLeaveGuard(dirty, `You have unsaved changes to the approval settings for ${name}. Leaving will discard them.`, { search: true })
  const asking = confirming !== "" && confirming === body && !leave.blocked
  useEffect(() => {
    if (confirming && confirming !== body) { setConfirming(""); setStrong(false) }
  }, [body, confirming])

  const reset = () => { setConfirming(""); setStrong(false); setError("") }
  const keep = (next: Draft[]) => setDraft(sameRows(applyChanges(rows, next), rows) ? [] : next)
  const setGroup = (reads: boolean, to: Choice) => {
    reset()
    const shown = to === "allow" ? tools.filter((t) => (t.kind === "reads") === reads && t.kind !== "always").map((t) => t.tool) : undefined
    // A group choice replaces the drafts of single actions in that group: the server takes the group or the single ones, never both.
    keep([...draft.filter((c) => c.reads !== reads), { tool: "", reads, to, ...(shown && { shown }) }])
  }
  const setOne = (reads: boolean, tool: string, to: Choice) => {
    reset()
    const rest = draft.filter((c) => !(c.reads === reads && c.tool === tool))
    // A choice that is what the action would do anyway (with the other drafts applied, without this one) is no change at all.
    keep(to === decide(applyChanges(rows, rest), tool, actionFor(tool, reads).kind) ? rest : [...rest, { tool, reads, to }])
  }
  const discard = () => { reset(); setDraft([]) }

  // The save goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and the confirmation
  // shows only if the server asks. Asking more never asks.
  const reread = () => cache.invalidateQueries({ queryKey: choicesQuery(me.user.id).queryKey, exact: true })
  const save = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError(""); pending.current = true
    const submitted = body, sent = changes
    try {
      const res = await json<{ ok: boolean; choices: Stored[] }>(`/v1/mcp/asks/${encodeURIComponent(choices.app)}`, { method: "PUT", body: JSON.stringify({ changes: sent, ...proof }) })
      // The rows the server stored are what the page shows next; the read after it only confirms them.
      cache.setQueryData<AppRow[]>(choicesQuery(me.user.id).queryKey, (old) => old?.map((a) => a.app === choices.app ? { ...a, choices: res.choices } : a))
      setDraft([]); setConfirming(""); setStrong(false)
      // Allowing something can change what the app offers; the list is read again then, never under a draft.
      if (sent.some((c) => c.to === "allow")) void actions.refetch()
      await reread()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined
      if (code === "step_up_required" && !asking) { setConfirming(submitted); await reread() }
      else if (code === "step_up_strong_required") { setStrong(true); setError(e instanceof Error ? e.message : "This needs a passkey or an authenticator.") }
      else if (code === "setting_changed") {
        // Read again, keep the draft, and say which action changed meanwhile.
        await reread()
        const fresh = cache.getQueryData<AppRow[]>(choicesQuery(me.user.id).queryKey)?.find((a) => a.app === choices.app)
        const moved = fresh && sent.find((c) => (fresh.choices.find((r) => r.reads === c.reads && r.tool === c.tool)?.setting ?? null) !== c.from)
        setError(moved ? `“${titleOf(moved)}” was changed somewhere else. Check it and save again.` : "These settings were changed somewhere else. Check them and save again.")
        setAttempt((n) => n + 1)
      } else {
        setError(code === "app_not_connected" ? `Allowing can’t be saved: no agent is connected to ${name}. Asking and blocking can be saved.`
          : e instanceof Error ? e.message : "Could not save. Try again.")
        setAttempt((n) => n + 1); await reread()
      }
    } finally { pending.current = false; setBusy(false) }
  }

  const whyAllow = (t: Action) => !answered ? `Connect an agent to ${name} to allow this`
    : t.kind === "always" ? "This action always asks first"
    : !named.has(t.tool) ? `${name} no longer offers this action` : undefined
  const id = idUnlessSame(choices.app, choices.name)
  const needle = q.trim().toLowerCase()

  return <article aria-labelledby={`${ids}name`} className="min-w-0">
    <header className="flex items-center gap-3">
      <AccessIcon app={iconOf(choices.app)} className="size-10" />
      <div className="min-w-0">
        <h2 id={`${ids}name`} className="text-[17px] leading-tight font-semibold [overflow-wrap:anywhere]">{name}</h2>
        <p className="text-[13px] text-muted-foreground">What your agents may do here. They never get more than you can do yourself.
          {id && <span className="ml-1.5 font-mono text-xs [overflow-wrap:anywhere]">{id}</span>}</p>
      </div>
    </header>
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
      {CHOICES.map((v) => {
        const Icon = ICONS[v]
        return <li key={v} className="flex items-center gap-1.5"><Icon aria-hidden className={cn("size-4", TONE[v])} />{WORDS[v]}: {LEGEND[v]}</li>
      })}
    </ul>
    <p className="mt-1 text-xs text-muted-foreground">Ask and block for a whole group also hold for actions the app adds later.</p>
    <Input type="search" aria-label="Find an action" placeholder="Find an action" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} className="mt-3 w-full" />
    {actions.isPending ? <QueryState pending pendingLabel={`Loading what ${name} can do`} error={null} errorTitle="" onRetry={() => {}}>{null}</QueryState> : <>
      {(actions.error || actions.data?.error) && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        <p role="status">{name} didn’t answer, so some actions may be missing.</p>
        <span title={dirty ? "Save or discard first" : undefined}>
          <Button size="sm" variant="outline" className="touch:h-11" disabled={actions.isRefetching || dirty} onClick={() => void actions.refetch()}>Try again</Button>
        </span></div>}
      {actions.data && !actions.data.connected && !actions.data.error && <p role="status" className="mt-2 text-sm text-muted-foreground">Connect an agent to {name} to see its actions. A saved choice can still be made stricter.</p>}
      {([true, false] as const).map((reads) => {
        const all = groupRows(reads), rule = preview.find((r) => r.reads === reads && !r.tool)?.setting
        if (!all.length) return null
        const title = reads ? "Reads" : "Changes", shownRows = needle ? all.filter((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle)) : all
        if (needle && !shownRows.length) return null
        const values = all.map(valueOf), first = values[0]
        const group: Choice | "mixed" = first && values.every((v) => v === first) ? first : "mixed"
        const allowNames = tools.filter((t) => (t.kind === "reads") === reads && t.kind !== "always").map((t) => t.tool)
        const why: Partial<Record<Choice, string>> = {}
        if (!answered) why.allow = `Connect an agent to ${name} to allow this`
        else if (!allowNames.length) why.allow = "No action here can be allowed"
        const held = busy || draft.some((c) => c.reads === reads && !c.tool)
        return <section key={title} aria-label={title} className="mt-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
            <h3 className="text-sm font-medium">{title}</h3>
            <span className="rounded-md bg-foreground/10 px-1.5 text-xs leading-5 text-muted-foreground tabular-nums">{all.length}</span>
            {group === "mixed" && <span className="text-xs text-muted-foreground">Mixed</span>}
            {(rule === "ask" || rule === "block") && <span className="text-xs text-muted-foreground">Actions added later: {WORDS[rule]}</span>}
            <span className="flex-1" />
            <span title={needle ? "Clear the search to change all of them" : undefined} className="flex">
              <ChoiceButtons label={`All ${title.toLowerCase()}`} value={group} disabled={busy || !!needle} why={why} onValue={(to) => setGroup(reads, to)} />
            </span>
          </div>
          <ul className="divide-y divide-border/60">{shownRows.map((t) => {
            const now = before(t), next = valueOf(t), changed = now !== next, allow = whyAllow(t)
            return <li key={t.tool} className="flex min-h-12 items-center justify-between gap-3 py-1.5 touch:min-h-14">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 text-sm">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{plain(t.title)}</span>
                  {t.kind === "always" && <span title="This action always asks first" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3.5" />Always asks</span>}
                  {changed && <span className="text-xs text-tone-warning">Not saved</span>}
                </div>
                {twin(t) && <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{plain(t.tool)}</span>}
              </div>
              <ChoiceRadio label={labelOf(t)} value={next} disabled={held} why={allow ? { allow } : undefined} onValue={(to) => setOne(reads, t.tool, to)} />
            </li>
          })}</ul>
        </section>
      })}
      {needle && !everyRow.some((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle))
        && <p className="mt-5 text-sm text-muted-foreground">No action with that name.</p>}
    </>}
    {asking && <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-popover p-3 shadow-lg">
      <ConfirmIdentity busy={busy} error={error} setError={setError} attempt={attempt} submit="Save" cancel="Back" strong={strong}
        onProof={(proof) => void save(proof)} onCancel={() => { setConfirming(""); setStrong(false); setError("") }} /></div>}
    {/* Stays in view on a long list: nothing counts before it is saved. */}
    {!asking && (dirty || error) && <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-popover px-3.5 py-2.5 shadow-lg">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-sm">
          {dirty && <p className="font-medium">{draft.length} {draft.length === 1 ? "change" : "changes"} not saved</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        {dirty && <div className="flex items-center gap-2">
          <Button type="button" variant="outline" className="touch:h-11" disabled={busy} onClick={discard}>Discard</Button>
          <Button type="button" className="touch:h-11" disabled={busy} onClick={() => { setError(""); void save() }}>{busy ? "Saving…" : "Save"}</Button>
        </div>}
      </div>
    </div>}
    {leave.dialog}
  </article>
}

export function AsksPage({ app }: { app?: string }) {
  const me = useMe(), query = useQuery(choicesQuery(me.user.id)), all = query.data ?? []
  // The first app is open already; on a phone the list comes first when there is more than one.
  const chosen = all.find((a) => a.app === app), shown = chosen ?? all[0], several = all.length > 1
  return <>
    <ApprovalsHeader />
    <QueryState pending={query.isPending} pendingLabel="Loading the approval settings" error={query.data ? null : query.error} errorTitle="Could not load the approval settings" onRetry={() => void query.refetch()} retrying={query.isRefetching}>
      {query.data && query.error && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground"><p role="status">Could not check for newer settings.</p>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={query.isRefetching} onClick={() => void query.refetch()}>Try again</Button></div>}
      {!shown ? <EmptyState icon={ShieldCheck} title="No apps yet" description="Here you choose what agents ask you before they change something in your apps." />
        : <div className="grid items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
          <nav aria-label="Apps" className={cn((!several || chosen) && "max-md:hidden")}>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Apps</h2>
            <ul className="grid gap-0.5">{all.map((a) => <li key={a.app}><Link to="/approvals/settings" search={{ app: a.app }}
              className={cn("flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium outline-none [overflow-wrap:anywhere] hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11", a.app === shown.app && "md:bg-foreground/10 md:hover:bg-foreground/10")}>
              <AccessIcon app={iconOf(a.app)} className="size-6" />{plain(a.name)}
            </Link></li>)}</ul>
          </nav>
          <div className={cn(several && !chosen && "max-md:hidden")}>
            {several && <Link to="/approvals/settings" search={{ app: undefined }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Apps</Link>}
            <AppChoices key={shown.app} choices={shown} />
          </div>
        </div>}
    </QueryState>
  </>
}
