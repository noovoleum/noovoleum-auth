// Approval Settings (contract/designs/mcp-gateway.md, P11 to P16): for one app at a time, what this person's agents may do there —
// reads and changes apart, each action and each group with always allow, always ask or blocked. The editor freezes what the person
// started from (the rows, their version, the app's list) at the first change, so a refresh cannot move the ground under a draft.
// What every control shows is `decide(applyChanges(rows, changes))` for actions the app named now, and the stored setting
// otherwise. Titles and names come from the app, so they are shown as plain text. The server decides again on every call.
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
type AppRow = { app: string; name: string; version: string; choices: Stored[] }
type Action = { tool: string; title: string; kind: Asks }
type Actions = { connected: boolean; error: string | null; tools: Action[] }
/** One choice waiting to be saved: `from` is worked out when Save is pressed, `shown` is fixed when a group is set to allow. */
type Draft = ChoiceChange
/** What the person started from, taken at the first change: the rows and their version, the app's list (and whether it answered),
 *  and the choices so far. */
type Edit = { app: string; name: string; rows: Stored[]; version: string; tools: Action[]; answered: boolean; listError: boolean; changes: Draft[] }
/** What the editor draws: the frozen edit while there is one, the queries otherwise. */
type View = { app: string; name: string; rows: Stored[]; version: string; tools: Action[]; answered: boolean; reading: boolean; listError: boolean; changes: Draft[] }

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

/** The stored setting for an action the app has not named now: its own row, else the other group's row, else the group's rule. */
function storedFor(rows: readonly Stored[], reads: boolean, tool: string): Choice | null {
  return rows.find((r) => r.reads === reads && r.tool === tool)?.setting
    ?? rows.find((r) => r.reads !== reads && r.tool === tool)?.setting
    ?? rows.find((r) => r.reads === reads && !r.tool)?.setting ?? null
}

/** One choice of three for a single action, drawn as a small bar of icons. A radio group: one tab stop, arrow keys move and choose, each has its name. */
function ChoiceRadio({ label, value, onValue, disabled, why }: { label: string; value: string; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>> }) {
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
function ChoiceButtons({ label, value, onValue, disabled, why, describedBy }: { label: string; value: string; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>>; describedBy?: string }) {
  return <div role="group" aria-label={label} aria-describedby={describedBy} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {CHOICES.map((v) => {
      const Icon = ICONS[v], reason = why?.[v]
      return <button key={v} type="button" aria-pressed={value === v} aria-label={WORDS[v]} title={reason ?? WORDS[v]} disabled={disabled || !!reason} onClick={() => onValue(v)}
        className={cn("relative inline-flex aspect-square size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 aria-pressed:bg-foreground/12", PRESSED[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </button>
    })}
  </div>
}

function Editor({ view, onChanges, onDiscard, leaveBlocked, retryActions }: { view: View; onChanges: (next: Draft[]) => void; onDiscard: () => void; leaveBlocked: boolean; retryActions: () => void }) {
  const me = useMe(), cache = useQueryClient(), ids = useId()
  // The body the confirmation was opened for: it closes for good as soon as the body differs, and comes back only if the server asks again.
  const [confirming, setConfirming] = useState(""), [strong, setStrong] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [q, setQ] = useState("")
  // While a save is under way, navigation waits (the same pattern as applications.tsx).
  const pending = useRef(false), block = useCallback(() => pending.current, [])
  useBlocker({ shouldBlockFn: block, enableBeforeUnload: block })

  const { app, rows, version, tools, answered, reading, listError, changes: draft } = view
  const name = plain(view.name)
  const preview = applyChanges(rows, draft)
  const named = new Set(tools.map((t) => t.tool))
  // What the app names, then a saved choice for an action it did not name, under its own name.
  const groupRows = (reads: boolean): Action[] => [
    ...tools.filter((t) => (t.kind === "reads") === reads),
    ...rows.filter((r) => r.reads === reads && r.tool && !named.has(r.tool)).sort((a, b) => a.tool.localeCompare(b.tool))
      .map((r): Action => ({ tool: r.tool, title: r.tool, kind: reads ? "reads" : "runs" })),
  ]
  const everyRow = [...groupRows(true), ...groupRows(false)]
  // `decide` only for an action the app named now; otherwise the stored setting, and nothing at all when nothing is stored.
  const valueIn = (table: readonly Stored[], reads: boolean, t: Action): Choice | null =>
    named.has(t.tool) ? decide(table, t.tool, t.kind) : storedFor(table, reads, t.tool)
  const before = (reads: boolean, t: Action) => valueIn(rows, reads, t), valueOf = (reads: boolean, t: Action) => valueIn(preview, reads, t)
  const twin = (t: Action) => t.title !== t.tool && everyRow.filter((x) => x.title === t.title).length > 1
  const labelOf = (t: Action) => `${plain(t.title)}${twin(t) ? ` (${plain(t.tool)})` : ""}`
  const actionFor = (tool: string, reads: boolean): Action => everyRow.find((t) => t.tool === tool) ?? { tool, title: tool, kind: reads ? "reads" : "runs" }

  // What Save sends: the rows of the frozen edit give `from`, and `version` says which rows the person chose on.
  const changes: SettingChange[] = draft.map(({ tool, reads, to, shown }) => ({ tool, reads, from: rows.find((r) => r.reads === reads && r.tool === tool)?.setting ?? null, to, ...(shown && { shown }) }))
  const body = JSON.stringify({ changes, version }), dirty = draft.length > 0
  const asking = confirming !== "" && confirming === body && !leaveBlocked
  useEffect(() => {
    if (confirming && confirming !== body) { setConfirming(""); setStrong(false) }
  }, [body, confirming])

  const reset = () => { setConfirming(""); setStrong(false); setError("") }
  const keep = (next: Draft[]) => onChanges(sameRows(applyChanges(rows, next), rows) ? [] : next)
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
    keep(to === valueIn(applyChanges(rows, rest), reads, actionFor(tool, reads)) ? rest : [...rest, { tool, reads, to }])
  }
  const discard = () => { reset(); onDiscard() }

  // The save goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and the confirmation
  // shows only if the server asks. Asking more never asks.
  const reread = () => cache.invalidateQueries({ queryKey: choicesQuery(me.user.id).queryKey, exact: true })
  const save = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError(""); pending.current = true
    const submitted = body, sent = changes
    try {
      const res = await json<{ ok: boolean; choices: Stored[]; version: string }>(`/v1/mcp/asks/${encodeURIComponent(app)}`, { method: "PUT", body: JSON.stringify({ changes: sent, version, ...proof }) })
      // The rows the server stored are what the page shows next; the read after it only confirms them.
      cache.setQueryData<AppRow[]>(choicesQuery(me.user.id).queryKey, (old) => old?.map((a) => a.app === app ? { ...a, choices: res.choices, version: res.version } : a))
      setConfirming(""); setStrong(false); onDiscard()
      // Allowing something can change what the app offers; the list is read again then, never under a draft.
      if (sent.some((c) => c.to === "allow")) retryActions()
      await reread()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined
      if (code === "step_up_required" && !asking) { setConfirming(submitted); await reread() }
      else if (code === "step_up_strong_required") { setStrong(true); setError(e instanceof Error ? e.message : "This needs a passkey or an authenticator.") }
      else if (code === "setting_changed") {
        // Nothing was saved: the rows or the app's list changed meanwhile. Read both again and let the person choose again.
        onDiscard(); setConfirming(""); setStrong(false)
        setError("These settings or the app’s actions changed meanwhile. Nothing was saved: check them and choose again.")
        retryActions(); await reread()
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
  const id = idUnlessSame(app, view.name)
  const needle = q.trim().toLowerCase()
  const held = busy || reading

  return <article aria-labelledby={`${ids}name`} className="min-w-0">
    <header className="flex items-center gap-3">
      <AccessIcon app={iconOf(app)} className="size-10" />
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
    {listError && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
      <p role="status">{name} didn’t answer, so some actions may be missing.</p>
      <span title={dirty ? "Save or discard first" : undefined}>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={reading || dirty} onClick={retryActions}>Try again</Button>
      </span></div>}
    {!reading && !listError && !answered && <p role="status" className="mt-2 text-sm text-muted-foreground">Connect an agent to {name} to see its actions. A saved choice can still be made stricter.</p>}
    {([true, false] as const).map((reads) => {
      const all = groupRows(reads), rule = preview.find((r) => r.reads === reads && !r.tool)?.setting ?? null
      // A stored or waiting group rule shows even without a single action; the buttons then mark the rule.
      if (!all.length && !rule) return null
      const title = reads ? "Reads" : "Changes", shownRows = needle ? all.filter((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle)) : all
      if (needle && !shownRows.length) return null
      const values = all.map((t) => valueOf(reads, t)), first = values[0] ?? "none"
      const group = all.length ? (values.every((v) => (v ?? "none") === first) ? first : "mixed") : rule ?? "none"
      const allowNames = tools.filter((t) => (t.kind === "reads") === reads && t.kind !== "always").map((t) => t.tool)
      const why: Partial<Record<Choice, string>> = {}
      if (!answered) why.allow = `Connect an agent to ${name} to allow this`
      else if (!allowNames.length) why.allow = "No action here can be allowed"
      const heldGroup = held || draft.some((c) => c.reads === reads && !c.tool)
      const mixedId = `${ids}${reads ? "reads" : "changes"}mixed`
      return <section key={title} aria-label={title} className="mt-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
          <h3 className="text-sm font-medium">{title}</h3>
          <span className="rounded-md bg-foreground/10 px-1.5 text-xs leading-5 text-muted-foreground tabular-nums">{all.length}</span>
          {group === "mixed" && <span id={mixedId} className="text-xs text-muted-foreground">Mixed</span>}
          {(rule === "ask" || rule === "block") && <span className="text-xs text-muted-foreground">Actions added later: {WORDS[rule]}</span>}
          <span className="flex-1" />
          <span title={needle ? "Clear the search to change all of them" : undefined} className="flex">
            <ChoiceButtons label={`All ${title.toLowerCase()}`} value={group} disabled={held || !!needle} why={why} describedBy={group === "mixed" ? mixedId : undefined}
              onValue={(to) => setGroup(reads, to)} />
          </span>
        </div>
        <ul className="divide-y divide-border/60">{shownRows.map((t) => {
          const now = before(reads, t), next = valueOf(reads, t), changed = now !== next, allow = whyAllow(t)
          return <li key={t.tool} className="flex min-h-12 items-center justify-between gap-3 py-1.5 touch:min-h-14">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{plain(t.title)}</span>
                {t.kind === "always" && <span title="This action always asks first" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3.5" />Always asks</span>}
                {next === null && <span className="text-xs text-muted-foreground">Not set</span>}
                {changed && <span className="text-xs text-tone-warning">Not saved</span>}
              </div>
              {twin(t) && <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{plain(t.tool)}</span>}
            </div>
            <ChoiceRadio label={labelOf(t)} value={next ?? "none"} disabled={heldGroup} why={allow ? { allow } : undefined} onValue={(to) => setOne(reads, t.tool, to)} />
          </li>
        })}</ul>
      </section>
    })}
    {needle && !everyRow.some((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle))
      && <p className="mt-5 text-sm text-muted-foreground">No action with that name.</p>}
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
  </article>
}

export function AsksPage({ app }: { app?: string }) {
  const me = useMe(), query = useQuery(choicesQuery(me.user.id)), all = query.data ?? []
  // One edit at a time: the app, its rows and their version, its list, and the choices, frozen at the first change.
  const [edit, setEdit] = useState<Edit | null>(null)
  const chosen = all.find((a) => a.app === app), open = edit?.app ?? chosen?.app ?? all[0]?.app
  const actions = useQuery({ ...actionsQuery(me.user.id, open ?? ""), enabled: !!open })
  const answered = !actions.isPending && !actions.isError && !!actions.data?.connected && !actions.data.error
  const row = all.find((a) => a.app === open)
  const view: View | null = edit
    ? { app: edit.app, name: edit.name, rows: edit.rows, version: edit.version, tools: edit.tools, answered: edit.answered, reading: false, listError: edit.listError, changes: edit.changes }
    : row ? { app: row.app, name: row.name, rows: row.choices, version: row.version, tools: answered ? actions.data?.tools ?? [] : [], answered,
      reading: actions.isFetching, listError: !!actions.error || !!actions.data?.error, changes: [] } : null
  const name = plain(view?.name ?? "")
  // The app the page opens for an address: going to the address of the app that is open anyway is no leaving.
  const openApp = (search: Record<string, unknown>) => typeof search.app === "string" ? search.app : all[0]?.app
  const leave = useUnsavedLeaveGuard(!!edit, `You have unsaved changes to the approval settings for ${name}. Leaving will discard them.`,
    { search: (current, next) => openApp(next) !== openApp(current), onDiscard: () => setEdit(null) })
  const change = (next: Draft[]) => {
    if (!next.length) { setEdit(null); return }
    setEdit((old) => old ? { ...old, changes: next }
      : view && { app: view.app, name: view.name, rows: view.rows, version: view.version, tools: view.tools, answered: view.answered, listError: view.listError, changes: next })
  }
  const several = all.length > 1
  return <>
    <ApprovalsHeader />
    <QueryState pending={query.isPending} pendingLabel="Loading the approval settings" error={query.data ? null : query.error} errorTitle="Could not load the approval settings" onRetry={() => void query.refetch()} retrying={query.isRefetching}>
      {query.data && query.error && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground"><p role="status">Could not check for newer settings.</p>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={query.isRefetching} onClick={() => void query.refetch()}>Try again</Button></div>}
      {!view ? <EmptyState icon={ShieldCheck} title="No apps yet" description="Here you choose what agents ask you before they change something in your apps." />
        : <div className="grid items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
          <nav aria-label="Apps" className={cn((!several || chosen) && "max-md:hidden")}>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Apps</h2>
            <ul className="grid gap-0.5">{all.map((a) => <li key={a.app}><Link to="/approvals/settings" search={{ app: a.app }}
              className={cn("flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium outline-none [overflow-wrap:anywhere] hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11", a.app === view.app && "md:bg-foreground/10 md:hover:bg-foreground/10")}>
              <AccessIcon app={iconOf(a.app)} className="size-6" />{plain(a.name)}
            </Link></li>)}</ul>
          </nav>
          <div className={cn(several && !chosen && "max-md:hidden")}>
            {several && <Link to="/approvals/settings" search={{ app: undefined }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Apps</Link>}
            <Editor key={view.app} view={view} onChanges={change} onDiscard={() => setEdit(null)} leaveBlocked={leave.blocked} retryActions={() => void actions.refetch()} />
          </div>
        </div>}
    </QueryState>
    {leave.dialog}
  </>
}
