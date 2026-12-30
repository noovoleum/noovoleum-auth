// Approval Settings (contract/designs/mcp-gateway.md, P11 to P16): for one app at a time, what this person's agents may do there —
// reads and changes apart, each action and each group with always allow, always ask or blocked. Titles and names come from the app,
// so they are shown as plain text. The server decides again on every call; this only shows and saves.
import { useEffect, useId, useState, type Dispatch, type SetStateAction } from "react"
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Ban, ChevronLeft, CircleCheck, Hand, Lock, ShieldCheck } from "lucide-react"
import { Button, EmptyState, Input, QueryState, RadioGroup, RadioOption, cn } from "@noovoleum/ui"
import { decide, type Asks, type Choice } from "../../../../shared/approval-setting.ts"
import { idUnlessSame } from "../components/grant-picker"
import { ApiError, json } from "../directory-data"
import { useMe } from "../shell"
import { AccessIcon, ConfirmIdentity, type Proof } from "./access"
import { ApprovalsHeader, plain } from "./proposals"
import { useUnsavedLeaveGuard } from "./role-parts"

type Stored = { tool: string; reads: boolean; setting: Choice }
type AppRow = { app: string; name: string; choices: Stored[] }
type Action = { tool: string; title: string; kind: Asks }
type Actions = { connected: boolean; error: string | null; tools: Action[] }
/** One choice as the server takes it: `from` is the stored row (null for none), `shown` only for a group set to allow. */
type Change = { tool: string; reads: boolean; from: Choice | null; to: Choice; shown?: string[] }

const choicesQuery = (user: string) => queryOptions({ queryKey: ["mcp-asks", user], retry: false, queryFn: ({ signal }) => json<AppRow[]>("/v1/mcp/asks", { signal }) })
// Every read asks the app itself and is recorded, so only when the page opens or the person asks again.
const actionsQuery = (user: string, app: string) => queryOptions({ queryKey: ["mcp-asks", user, "actions", app], retry: false, staleTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: ({ signal }) => json<Actions>(`/v1/mcp/asks/${encodeURIComponent(app)}`, { method: "POST", signal }) })

const WORDS: Record<Choice, string> = { allow: "Always allow", ask: "Always ask", block: "Blocked" }
const LEGEND: Record<Choice, string> = { allow: "just runs", ask: "you approve each time", block: "never" }
const ICONS: Record<Choice, typeof Ban> = { allow: CircleCheck, ask: Hand, block: Ban }
const TONE: Record<Choice, string> = { allow: "text-tone-success", ask: "text-tone-warning", block: "text-tone-error" }
const CHECKED: Record<Choice, string> = { allow: "data-checked:text-tone-success", ask: "data-checked:text-tone-warning", block: "data-checked:text-tone-error" }

/** The app's uploaded picture, else the shared mark for its ID, else the general symbol (AccessIcon). */
const iconOf = (app: string) => ({ id: app, icon: `/v1/engine/apps/${encodeURIComponent(app)}/icon` })

/** One choice of three, drawn as a small bar of icons. A radio group: one tab stop, arrow keys move and choose, each has its name. */
function ChoiceRadio({ label, value, onValue, disabled, why }: { label: string; value: Choice | "mixed"; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>> }) {
  return <RadioGroup aria-label={label} value={value} onValueChange={(v) => onValue(v as Choice)} disabled={disabled} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {(["allow", "ask", "block"] as const).map((v) => {
      const Icon = ICONS[v], reason = why?.[v]
      return <RadioOption key={v} value={v} disabled={disabled || !!reason} aria-label={WORDS[v]} title={reason ?? WORDS[v]} className={cn(CHECKED[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </RadioOption>
    })}
  </RadioGroup>
}

/** The stored choices after these changes, as the server applies them (saveSettings in server/mcp-ask.ts). Only to show at once
 *  what was saved when the read that follows fails; the read answers with the server's own rows. */
function applied(rows: readonly Stored[], changes: readonly Change[]): Stored[] {
  let out = [...rows]
  for (const c of changes) {
    if (c.tool) out = [...out.filter((r) => r.tool !== c.tool), { tool: c.tool, reads: c.reads, setting: c.to }]
    else if (c.to === "allow") out = [...out.filter((r) => r.reads !== c.reads), ...(c.shown ?? []).map((tool) => ({ tool, reads: c.reads, setting: c.to }))]
    else out = [...out.filter((r) => r.reads !== c.reads), { tool: "", reads: c.reads, setting: c.to }, ...out.filter((r) => r.reads === c.reads && r.tool).map((r) => ({ ...r, setting: c.to }))]
  }
  return out
}

function AppChoices({ choices, drafts, setDrafts }: { choices: AppRow; drafts: ReadonlyMap<string, Choice>; setDrafts: Dispatch<SetStateAction<ReadonlyMap<string, Choice>>> }) {
  const me = useMe(), cache = useQueryClient(), ids = useId(), actions = useQuery(actionsQuery(me.user.id, choices.app))
  const [confirming, setConfirming] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [q, setQ] = useState("")
  const name = plain(choices.name), tools = actions.data?.tools ?? [], rows = choices.choices
  // The app answered with its list: only then can an action be allowed (the server asks the app again before it saves one).
  const answered = !!actions.data && actions.data.connected && !actions.data.error
  const prefix = `${choices.app}|`, local = (reads: boolean, tool: string) => `${reads ? "r" : "c"}|${tool}`, key = (reads: boolean, tool: string) => `${prefix}${local(reads, tool)}`
  const mine = new Map<string, Choice>()
  for (const [k, v] of drafts) if (k.startsWith(prefix)) mine.set(k.slice(prefix.length), v)
  const stored = (reads: boolean, tool: string) => rows.find((r) => r.reads === reads && r.tool === tool)?.setting ?? null
  const named = new Set(tools.map((t) => t.tool))
  // What the app names, then a saved choice for an action it did not name, under its own name.
  const groupRows = (reads: boolean): Action[] => [
    ...tools.filter((t) => (t.kind === "reads") === reads),
    ...rows.filter((r) => r.reads === reads && r.tool && !named.has(r.tool)).sort((a, b) => a.tool.localeCompare(b.tool))
      .map((r): Action => ({ tool: r.tool, title: r.tool, kind: reads ? "reads" : "runs" })),
  ]
  // What the server says this action does now, and what the page shows while a choice waits to be saved.
  const saved = (reads: boolean, t: Action) => decide(rows, t.tool, t.kind)
  const savedGroup = (reads: boolean, list: readonly Action[]): Choice | "mixed" => {
    if (!list.length) return stored(reads, "") ?? "ask"
    const first = saved(reads, list[0]!)
    return list.every((t) => saved(reads, t) === first) ? first : "mixed"
  }
  const shownValue = (reads: boolean, t: Action): Choice => {
    const group = mine.get(local(reads, ""))
    // A group set to allow never covers an action that always asks; the server leaves those out too.
    if (group && !(group === "allow" && t.kind === "always")) return group
    return mine.get(local(reads, t.tool)) ?? saved(reads, t)
  }
  // The group's control shows a choice only when every action in it shows the same one; the single choices count while they wait.
  const groupShown = (reads: boolean, list: readonly Action[]): Choice | "mixed" => {
    const group = mine.get(local(reads, ""))
    if (group) return group
    if (!list.length) return stored(reads, "") ?? "ask"
    const first = shownValue(reads, list[0]!)
    return list.every((t) => shownValue(reads, t) === first) ? first : "mixed"
  }

  // The changes to save, in one order, so that a confirmation is for exactly the list it was opened for.
  const changes: Change[] = []
  for (const reads of [true, false]) {
    const groupActions = groupRows(reads), group = mine.get(local(reads, "")), before = savedGroup(reads, groupActions)
    if (group && group !== before) {
      const names = tools.filter((t) => (t.kind === "reads") === reads && t.kind !== "always").map((t) => t.tool)
      if (group !== "allow" || names.length) changes.push({ tool: "", reads, from: stored(reads, ""), to: group, ...(group === "allow" && { shown: names }) })
    }
    for (const t of [...groupActions].sort((a, b) => a.tool.localeCompare(b.tool))) {
      const to = mine.get(local(reads, t.tool))
      if (to && to !== stored(reads, t.tool)) changes.push({ tool: t.tool, reads, from: stored(reads, t.tool), to })
    }
  }
  const list = JSON.stringify(changes), asking = changes.length > 0 && confirming === list
  // A choice that the saved rows caught up with is no change any more: a read that came in meanwhile drops it.
  const live = new Set(changes.map((c) => key(c.reads, c.tool)))
  useEffect(() => {
    if ([...mine.keys()].some((l) => !live.has(prefix + l))) setDrafts((old) => new Map([...old].filter(([k]) => !k.startsWith(prefix) || live.has(k))))
  }, [list]) // eslint-disable-line react-hooks/exhaustive-deps

  const titleOf = (tool: string) => plain(tools.find((t) => t.tool === tool)?.title ?? tool)
  const twin = (t: Action) => t.title !== t.tool && tools.filter((x) => x.title === t.title).length > 1
  const labelOf = (t: Action) => `${plain(t.title)}${twin(t) ? ` (${plain(t.tool)})` : ""}`

  const setValue = (reads: boolean, tool: string, to: Choice, groupList: readonly Action[]) => {
    setConfirming(""); setError("")
    setDrafts((old) => {
      const next = new Map(old)
      if (!tool) {
        // A group replaces the single choices in it; the server takes the group or the single ones, never both.
        for (const t of groupList) next.delete(key(reads, t.tool))
        if (to === savedGroup(reads, groupList)) next.delete(key(reads, "")); else next.set(key(reads, ""), to)
      } else if (to === saved(reads, groupList.find((t) => t.tool === tool)!)) next.delete(key(reads, tool))
      else next.set(key(reads, tool), to)
      return next
    })
  }
  const discard = () => {
    setConfirming(""); setError("")
    setDrafts((old) => new Map([...old].filter(([k]) => !k.startsWith(prefix))))
  }
  // The save goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and the confirmation
  // shows only if the server asks. Asking more never asks.
  const reread = () => cache.invalidateQueries({ queryKey: choicesQuery(me.user.id).queryKey, exact: true })
  const save = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError("")
    try {
      await json(`/v1/mcp/asks/${encodeURIComponent(choices.app)}`, { method: "PUT", body: JSON.stringify({ changes, ...proof }) })
      // What was saved shows at once, also when the read after it fails.
      cache.setQueryData<AppRow[]>(choicesQuery(me.user.id).queryKey, (old) => old?.map((a) => a.app === choices.app ? { ...a, choices: applied(a.choices, changes) } : a))
      setDrafts((old) => new Map([...old].filter(([k]) => !k.startsWith(prefix))))
      setConfirming("")
      await reread()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined
      if (!asking && code === "step_up_required") { setConfirming(list); await reread() }
      else if (code === "setting_changed") {
        // Read again, keep the draft, and say which action changed meanwhile.
        await reread()
        const fresh = cache.getQueryData<AppRow[]>(choicesQuery(me.user.id).queryKey)?.find((a) => a.app === choices.app)
        const moved = fresh && changes.find((c) => (fresh.choices.find((r) => r.reads === c.reads && r.tool === c.tool)?.setting ?? null) !== c.from)
        setError(moved ? `“${moved.tool ? titleOf(moved.tool) : moved.reads ? "All reads" : "All changes"}” was changed somewhere else. Check it and save again.`
          : "These settings were changed somewhere else. Check them and save again.")
        setAttempt((n) => n + 1)
      } else {
        setError(code === "app_not_connected" ? `Allowing can’t be saved: no agent is connected to ${name}. Asking and blocking can be saved.`
          : e instanceof Error ? e.message : "Could not save. Try again.")
        setAttempt((n) => n + 1); await reread()
      }
    } finally { setBusy(false) }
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
          {id && <span className="ml-1.5 font-mono text-xs">{id}</span>}</p>
      </div>
    </header>
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
      {(["allow", "ask", "block"] as const).map((v) => {
        const Icon = ICONS[v]
        return <li key={v} className="flex items-center gap-1.5"><Icon aria-hidden className={cn("size-4", TONE[v])} />{WORDS[v]}: {LEGEND[v]}</li>
      })}
    </ul>
    <p className="mt-1 text-xs text-muted-foreground">Ask and block for a whole group also hold for actions the app adds later.</p>
    <Input type="search" aria-label="Find an action" placeholder="Find an action" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} className="mt-3 w-full" />
    {actions.isPending ? <QueryState pending pendingLabel={`Loading what ${name} can do`} error={null} errorTitle="" onRetry={() => {}}>{null}</QueryState> : <>
      {(actions.error || actions.data?.error) && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        <p role="status">{name} didn’t answer, so some actions may be missing.</p>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={actions.isRefetching} onClick={() => void actions.refetch()}>Try again</Button></div>}
      {actions.data && !actions.data.connected && !actions.data.error && <p role="status" className="mt-2 text-sm text-muted-foreground">Connect an agent to {name} to see its actions. A saved choice can still be made stricter.</p>}
      {([true, false] as const).map((reads) => {
        const all = groupRows(reads), row = stored(reads, "")
        if (!all.length && row === null) return null
        const title = reads ? "Reads" : "Changes", shownRows = needle ? all.filter((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle)) : all
        if (needle && !shownRows.length) return null
        const group = groupShown(reads, all), allowNames = tools.filter((t) => (t.kind === "reads") === reads && t.kind !== "always").map((t) => t.tool)
        const why: Partial<Record<Choice, string>> = {}
        if (!answered) why.allow = `Connect an agent to ${name} to allow this`
        else if (!allowNames.length) why.allow = "No action here can be allowed"
        const held = busy || mine.has(local(reads, ""))
        return <section key={title} aria-label={title} className="mt-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
            <h3 className="text-sm font-medium">{title}</h3>
            <span className="rounded-md bg-foreground/10 px-1.5 text-xs leading-5 text-muted-foreground tabular-nums">{all.length}</span>
            {group === "mixed" && <span className="text-xs text-muted-foreground">Mixed</span>}
            {changes.some((c) => !c.tool && c.reads === reads) && <span className="text-xs text-tone-warning">Not saved</span>}
            <span className="flex-1" />
            <ChoiceRadio label={`All ${title.toLowerCase()}`} value={group} disabled={busy} why={why} onValue={(to) => setValue(reads, "", to, all)} />
          </div>
          <ul className="divide-y divide-border/60">{shownRows.map((t) => {
            const dirty = changes.some((c) => c.tool === t.tool && c.reads === reads), allow = whyAllow(t)
            return <li key={t.tool} className="flex min-h-12 items-center justify-between gap-3 py-1.5 touch:min-h-14">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 text-sm">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{plain(t.title)}</span>
                  {t.kind === "always" && <span title="This action always asks first" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3.5" />Always asks</span>}
                  {dirty && <span className="text-xs text-tone-warning">Not saved</span>}
                </div>
                {twin(t) && <span className="block font-mono text-xs text-muted-foreground">{plain(t.tool)}</span>}
              </div>
              <ChoiceRadio label={labelOf(t)} value={shownValue(reads, t)} disabled={held} why={allow ? { allow } : undefined} onValue={(to) => setValue(reads, t.tool, to, all)} />
            </li>
          })}</ul>
        </section>
      })}
      {needle && ![true, false].some((reads) => groupRows(reads).some((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle)))
        && <p className="mt-5 text-sm text-muted-foreground">No action with that name.</p>}
    </>}
    {asking && <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-popover p-3 shadow-lg">
      <ConfirmIdentity busy={busy} error={error} setError={setError} attempt={attempt} submit="Save" cancel="Back"
        onProof={(proof) => void save(proof)} onCancel={() => { setConfirming(""); setError("") }} /></div>}
    {/* Stays in view on a long list: nothing counts before it is saved. */}
    {!asking && (changes.length > 0 || error) && <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-popover px-3.5 py-2.5 shadow-lg">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-sm">
          {changes.length > 0 && <p className="font-medium">{changes.length} {changes.length === 1 ? "change" : "changes"} not saved</p>}
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        {changes.length > 0 && <div className="flex items-center gap-2">
          <Button type="button" variant="outline" className="touch:h-11" disabled={busy} onClick={discard}>Discard</Button>
          <Button type="button" className="touch:h-11" disabled={busy} onClick={() => { setError(""); void save() }}>{busy ? "Saving…" : "Save"}</Button>
        </div>}
      </div>
    </div>}
  </article>
}

export function AsksPage({ app }: { app?: string }) {
  const me = useMe(), query = useQuery(choicesQuery(me.user.id)), all = query.data ?? []
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Choice>>(new Map())
  const { dialog } = useUnsavedLeaveGuard(drafts.size > 0, "these approval settings")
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
              {[...drafts.keys()].some((k) => k.startsWith(`${a.app}|`)) && <span className="ml-auto text-xs font-normal text-tone-warning">Not saved</span>}
            </Link></li>)}</ul>
          </nav>
          <div className={cn(several && !chosen && "max-md:hidden")}>
            {several && <Link to="/approvals/settings" search={{ app: undefined }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Apps</Link>}
            <AppChoices key={shown.app} choices={shown} drafts={drafts} setDrafts={setDrafts} />
          </div>
        </div>}
    </QueryState>
    {dialog}
  </>
}
