// Approval Settings (contract/designs/mcp-gateway.md, P11 to P16 and P19 to P21): for one app at a time, what agents may do
// there — reads and changes apart, each action and each group with three choices. One editor serves both sides: the person's
// own choices (`?side=` absent) and an organization's limits (`?side=organization`), the latter for the organization chosen
// in the top bar and only for those who may set them. The address says which app is open: without ?app= a wide screen goes to
// the first app's address, a phone with several apps shows the list. The editor is keyed by side, organization and app, so a
// draft, its confirmation and its message go with them; it freezes what the person started from (the rows, their version,
// the app's list and the organization limits that reach them) at the first change, so a refresh cannot move the ground under
// a draft. What every control shows is `decide(applyChanges(rows, changes))` for actions the app named now, and the stored
// setting otherwise. Titles and names come from the app, so they are shown as plain text. The server decides again on every
// call. On the personal side an organization's ask or block locks the looser choices and never enters the person's own rows.
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, Navigate, useBlocker, useNavigate } from "@tanstack/react-router"
import { Ban, ChevronLeft, CircleCheck, Hand, Lock, ShieldCheck, Users } from "lucide-react"
import { Button, EmptyState, Input, QueryState, RadioGroup, RadioOption, cn } from "@noovoleum/ui"
import { useIsMobile } from "@/hooks/use-mobile"
import { applyChanges, decide, kindIn, orgAllowReason, personalAnswer, type Asks, type Choice, type ChoiceChange, type SavedChoice, type SettingChange } from "../../../../shared/approval-setting.ts"
import { idUnlessSame } from "../components/grant-picker"
import { ApiError, json } from "../directory-data"
import { findOrg, isOrgAdmin, useCurrentOrg, useMe } from "../shell"
import { AccessIcon, ConfirmIdentity, type Proof } from "./access"
import { ApprovalsHeader, plain } from "./proposals"
import { useUnsavedLeaveGuard } from "./role-parts"

type Stored = SavedChoice
type Limit = { orgId: string; name: string; covers: string[]; canManage: boolean; choices: Stored[] }
type AppRow = { app: string; name: string; version: string; choices: Stored[]; orgs?: string[]; limits?: Limit[] }
type Action = { tool: string; title: string; kind: Asks; kinds?: Asks[] }
type Actions = { connected: boolean; error: string | null; tools: Action[] }
/** One choice waiting to be saved: `from` is worked out when Save is pressed, `shown` is fixed when a group is set to allow. */
type Draft = ChoiceChange
/** What the person started from, taken at the first change: the rows and their version, the app's list (and whether it answered),
 *  the organization limits that reach the person (and the organizations they cover), and the choices so far. */
type Edit = { name: string; rows: Stored[]; version: string; tools: Action[]; answered: boolean; listError: boolean; listRefusal?: string; orgs?: string[]; limits?: Limit[]; changes: Draft[] }
/** What the editor draws: the frozen edit while there is one, the queries otherwise. */
type View = { app: string; name: string; rows: Stored[]; version: string; tools: Action[]; answered: boolean; reading: boolean; listError: boolean; listRefusal?: string; orgs?: string[]; limits?: Limit[]; changes: Draft[] }
type Side = "personal" | "organization"
type NamedOrg = { orgId: string; name: string; canManage: boolean }

const permissionText = (name: string) => `You don’t have permission to change the limits for ${plain(name)}.`
const TOO_MUCH = "Your access to this app is too large to fit in one token, so its actions can’t be checked. Asking and blocking still work."

const RANK: Record<Choice, number> = { allow: 0, ask: 1, block: 2 }
const strictest = (a: Choice, b: Choice): Choice => RANK[a] >= RANK[b] ? a : b
const CHOICES = ["allow", "ask", "block"] as const

type Copy = {
  words: Record<Choice, string>
  legend: Record<Choice, string>
  icons: Record<Choice, typeof Ban>
  legendTone: Record<Choice, string>
  checked: Record<Choice, string>
  pressed: Record<Choice, string>
}
const COPY: Record<Side, Copy> = {
  personal: {
    words: { allow: "Always allow", ask: "Always ask", block: "Blocked" },
    legend: { allow: "just runs", ask: "you approve each time", block: "never" },
    icons: { allow: CircleCheck, ask: Hand, block: Ban },
    legendTone: { allow: "text-tone-success", ask: "text-tone-warning", block: "text-tone-error" },
    checked: { allow: "data-checked:text-tone-success", ask: "data-checked:text-tone-warning", block: "data-checked:text-tone-error" },
    pressed: { allow: "aria-pressed:text-tone-success", ask: "aria-pressed:text-tone-warning", block: "aria-pressed:text-tone-error" },
  },
  organization: {
    words: { allow: "Members choose", ask: "Always ask", block: "Blocked" },
    legend: { allow: "no limit", ask: "the person approves each time", block: "never" },
    icons: { allow: Users, ask: Hand, block: Ban },
    legendTone: { allow: "", ask: "text-tone-warning", block: "text-tone-error" },
    checked: { allow: "data-checked:text-foreground", ask: "data-checked:text-tone-warning", block: "data-checked:text-tone-error" },
    pressed: { allow: "aria-pressed:text-foreground", ask: "aria-pressed:text-tone-warning", block: "aria-pressed:text-tone-error" },
  },
}

const listQuery = (user: string, side: Side, orgId: string | undefined) => queryOptions({
  queryKey: side === "organization" ? ["mcp-asks", user, "organization", orgId ?? ""] : ["mcp-asks", user, "personal"], retry: false,
  queryFn: ({ signal }) => side === "organization"
    ? json<AppRow[]>(`/v1/mcp/limits/${encodeURIComponent(orgId ?? "")}`, { signal })
    : json<AppRow[]>("/v1/mcp/asks", { signal }),
})
// Every read asks the app itself and is recorded, so only when the page opens, after a save, or when the person asks again.
// The personal side never has an organization in its key.
const actionsQuery = (user: string, side: Side, orgId: string | undefined, app: string) => queryOptions({
  queryKey: side === "organization" ? ["mcp-asks", user, "organization", orgId ?? "", "actions", app] : ["mcp-asks", user, "personal", "actions", app], retry: false, staleTime: 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: ({ signal }) => json<Actions>(side === "organization"
    ? `/v1/mcp/limits/${encodeURIComponent(orgId ?? "")}/${encodeURIComponent(app)}`
    : `/v1/mcp/asks/${encodeURIComponent(app)}`, { method: "POST", signal }),
})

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
function ChoiceRadio({ copy, label, value, onValue, disabled, why, describedBy }: { copy: Copy; label: string; value: string; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>>; describedBy?: string }) {
  return <RadioGroup aria-label={label} aria-describedby={describedBy} value={value} onValueChange={(v) => onValue(v as Choice)} disabled={disabled} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {CHOICES.map((v) => {
      const Icon = copy.icons[v], reason = why?.[v]
      return <RadioOption key={v} value={v} disabled={disabled || !!reason} aria-label={copy.words[v]} title={reason ?? copy.words[v]} className={cn(copy.checked[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </RadioOption>
    })}
  </RadioGroup>
}

/** One choice of three for a whole group: three buttons, the one every action in the group shows is pressed. A press always applies,
 *  also when it is pressed already: that is how a stored rule is set or replaced. */
function ChoiceButtons({ copy, label, value, onValue, disabled, why, describedBy }: { copy: Copy; label: string; value: string; onValue: (value: Choice) => void; disabled: boolean; why?: Partial<Record<Choice, string>>; describedBy?: string }) {
  return <div role="group" aria-label={label} aria-describedby={describedBy} className="flex w-fit shrink-0 gap-0.5 rounded-lg bg-foreground/6 p-0.5">
    {CHOICES.map((v) => {
      const Icon = copy.icons[v], reason = why?.[v]
      return <button key={v} type="button" aria-pressed={value === v} aria-label={copy.words[v]} title={reason ?? copy.words[v]} disabled={disabled || !!reason} onClick={() => onValue(v)}
        className={cn("relative inline-flex aspect-square size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 aria-pressed:bg-foreground/12", copy.pressed[v], "touch:size-11")}>
        <Icon aria-hidden className="size-4" />
      </button>
    })}
  </div>
}

/** The organizations that set a limit: at most two by name and "+N", all of them in the title. A name links to that
 *  organization's side only when this person may set its limits there. */
function OrgNames({ entries, app }: { entries: NamedOrg[]; app: string }) {
  const shown = entries.slice(0, 2), more = entries.length - shown.length
  return <span title={entries.map((e) => plain(e.name)).join(", ")}>{shown.map((e, i) => <span key={e.orgId}>{i > 0 && ", "}
    {e.canManage ? <Link to="/approvals/settings" search={{ app, side: "organization", org: e.orgId }} className="underline underline-offset-2 [overflow-wrap:anywhere] hover:text-foreground">{plain(e.name)}</Link> : plain(e.name)}</span>)}{more > 0 && ` +${more}`}</span>
}

/** One app: the edit lives here, and the editor is keyed by side, organization and app in the address, so a draft, its
 *  confirmation and its message go with them. It draws the frozen edit while there is one, and the queries otherwise. */
function Editor({ app, side, org, live, retryActions, onEditing, onRefused }: { app: string; side: Side; org: { id: string; name: string } | undefined; live: Omit<View, "changes"> | null; retryActions: () => void; onEditing: (app: string | null) => void; onRefused: (name: string) => void }) {
  const me = useMe(), cache = useQueryClient(), ids = useId()
  const copy = COPY[side], organization = side === "organization"
  const [edit, setEdit] = useState<Edit | null>(null)
  // The body the confirmation was opened for: every change of the body clears it, and it comes back only if the server asks again.
  const [confirming, setConfirming] = useState(""), [strong, setStrong] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [q, setQ] = useState("")
  // While a save is under way, navigation waits (the same pattern as applications.tsx) and leaving is no question but a wait.
  const pending = useRef(false), block = useCallback(() => pending.current, [])
  useBlocker({ shouldBlockFn: block, enableBeforeUnload: block })
  const view: View | null = edit ? { app, ...edit, reading: false } : live && { ...live, changes: [] }
  const name = plain(view?.name ?? ""), dirty = !!edit
  // Leaving is any change of path or of ?app= or ?side=; on the Organization side also ?org=. The personal side never
  // depends on the top bar's organization, so a change of ?org= there is not leaving.
  const leave = useUnsavedLeaveGuard(dirty && !busy, `You have unsaved changes to the approval settings for ${name}. Leaving will discard them.`, { search: true, ignore: organization ? [] : ["org"] })
  // The page keeps this app on screen while the edit is here, also after the app has left the list.
  useEffect(() => { onEditing(dirty ? app : null) }, [app, dirty, onEditing])
  useEffect(() => () => onEditing(null), [onEditing])
  if (!view) return null // the app is gone and nothing is being edited; no hook may stand below this line

  const { rows, version, tools, answered, reading, listError, listRefusal, orgs, changes: draft } = view
  const limits = view.limits
  const preview = applyChanges(rows, draft, organization)
  const named = new Set(tools.map((t) => t.tool))
  // What the app names, in each group it was seen in (P16: both, when two connections disagree), then a saved choice for an
  // action it did not name, under its own name.
  const groupRows = (reads: boolean): Action[] => [
    ...tools.flatMap((t) => { const kind = kindIn(t, reads); return kind ? [{ tool: t.tool, title: t.title, kind }] : [] }),
    ...rows.filter((r) => r.reads === reads && r.tool && !named.has(r.tool)).sort((a, b) => a.tool.localeCompare(b.tool))
      .map((r): Action => ({ tool: r.tool, title: r.tool, kind: reads ? "reads" : "runs" })),
  ]
  const everyRow = [...groupRows(true), ...groupRows(false)]
  // `decide` only for an action the app named now; otherwise the stored setting, and nothing at all when nothing is stored.
  // An organization's default for any change is "Members choose" (no limit), never the person's asks/runs default.
  const valueIn = (table: readonly Stored[], reads: boolean, t: Action): Choice | null =>
    named.has(t.tool) ? decide(table, t.tool, organization ? (reads ? "reads" : "runs") : t.kind)
      : storedFor(table, reads, t.tool) ?? (organization ? "allow" : null)
  const before = (reads: boolean, t: Action) => valueIn(rows, reads, t), valueOf = (reads: boolean, t: Action) => valueIn(preview, reads, t)
  // The strictest limit of every organization that reaches this action on the personal side, decided by the same rule as the
  // gate (P21): kept organizations are those no block covers; none kept locks Blocked; an ask covering a kept one locks at
  // least Always ask; a block beside a kept one is a note. Several organizations count by the strictest, named at most two
  // with "+N", all of them in the title; a name links only when this person may set that organization's limits there.
  const limitInfo = (reads: boolean, tool: string): { floor: Choice; label: NamedOrg[]; note: NamedOrg[] } => {
    if (organization || !limits?.length || !orgs) return { floor: "allow", label: [], note: [] }
    const sets = limits.map((l) => ({ ...l, setting: decide(l.choices, tool, reads ? "reads" : "runs") })).filter((l) => l.setting !== "allow")
    if (!sets.length) return { floor: "allow", label: [], note: [] }
    const answer = personalAnswer(orgs, sets.map((l) => ({ id: l.orgId, setting: l.setting, covers: l.covers })), "allow")
    const blockers = sets.filter((l) => l.setting === "block"), askers = sets.filter((l) => answer.asks.includes(l.orgId))
    const floor: Choice = answer.choice
    const toNamed = (l: Limit) => ({ orgId: l.orgId, name: l.name, canManage: l.canManage && me.orgs.some((o: { id: string }) => o.id === l.orgId) })
    return { floor, label: (floor === "block" ? blockers : askers).map(toNamed),
      note: floor !== "block" ? blockers.map(toNamed) : [] }
  }
  const shownValue = (reads: boolean, t: Action, own: Choice | null): Choice | null => {
    const { floor } = limitInfo(reads, t.tool)
    return own === null ? (floor === "allow" ? null : floor) : strictest(own, floor)
  }
  const shownNext = (reads: boolean, t: Action) => shownValue(reads, t, valueOf(reads, t))
  const twin = (t: Action) => t.title !== t.tool && new Set(everyRow.filter((x) => x.title === t.title).map((x) => x.tool)).size > 1
  const labelOf = (t: Action) => `${plain(t.title)}${twin(t) ? ` (${plain(t.tool)})` : ""}`
  const actionFor = (tool: string, reads: boolean): Action => groupRows(reads).find((t) => t.tool === tool) ?? { tool, title: tool, kind: reads ? "reads" : "runs" }

  // What Save sends: the rows of the frozen edit give `from`, and `version` says which rows the person chose on. A group allow names
  // what it allows and, apart, what the page showed there that always asks: the server refuses it when the app has another one.
  // On an organization side "Members choose" for a group sends neither: it removes the group's rows without asking the app.
  const changes: SettingChange[] = draft.map(({ tool, reads, to, shown }) => ({ tool, reads, from: rows.find((r) => r.reads === reads && r.tool === tool)?.setting ?? null, to, ...(shown && { shown, always: tools.filter((t) => kindIn(t, reads) === "always").map((t) => t.tool) }) }))
  const body = JSON.stringify({ changes, version })
  const asking = confirming !== "" && confirming === body && !leave.blocked

  const reset = () => { setConfirming(""); setStrong(false); setError("") }
  const change = (next: Draft[]) => {
    if (!next.length) { setEdit(null); return }
    setEdit((old) => old ? { ...old, changes: next }
      : view && { name: view.name, rows: view.rows, version: view.version, tools: view.tools, answered: view.answered, listError: view.listError, listRefusal: view.listRefusal, orgs: view.orgs, limits: view.limits, changes: next })
  }
  const keep = (next: Draft[]) => change(sameRows(applyChanges(rows, next, organization), rows) ? [] : next)
  const setGroup = (reads: boolean, to: Choice) => {
    reset()
    const shown = !organization && to === "allow" ? tools.filter((t) => { const k = kindIn(t, reads); return k !== null && k !== "always" }).map((t) => t.tool) : undefined
    // A group choice replaces the drafts of single actions in that group: the server takes the group or the single ones, never both.
    keep([...draft.filter((c) => c.reads !== reads), { tool: "", reads, to, ...(shown && { shown }) }])
  }
  const setOne = (reads: boolean, tool: string, to: Choice) => {
    reset()
    // A single choice removes the action's row in the other group anyway (applyChanges), so the later choice replaces the
    // draft of the same tool in BOTH groups: one action, one change.
    const rest = draft.filter((c) => c.tool !== tool)
    // A choice that is what the action would do anyway (with the other drafts applied, without this one) is no change at all.
    keep(to === valueIn(applyChanges(rows, rest, organization), reads, actionFor(tool, reads)) ? rest : [...rest, { tool, reads, to }])
  }
  const discard = () => { reset(); setEdit(null) }

  // The save goes out first with no proof (CONSOLE §3): a confirmation from the last ten minutes is enough, and the confirmation
  // shows only if the server asks. Asking more never asks.
  const listKey = listQuery(me.user.id, side, org?.id).queryKey
  const reread = () => cache.invalidateQueries({ queryKey: listKey, exact: true })
  const save = async (proof?: Proof) => {
    if (busy) return
    setBusy(true); setError(""); pending.current = true
    const submitted = body, sent = changes
    const url = organization ? `/v1/mcp/limits/${encodeURIComponent(org!.id)}/${encodeURIComponent(app)}` : `/v1/mcp/asks/${encodeURIComponent(app)}`
    try {
      const res = await json<{ ok: boolean; choices: Stored[]; version: string }>(url, { method: "PUT", body: JSON.stringify({ changes: sent, version, ...proof }) })
      // The rows the server stored are what the page shows next; the read after it only confirms them.
      cache.setQueryData<AppRow[]>(listKey, (old) => old?.map((a) => a.app === app ? { ...a, choices: res.choices, version: res.version } : a))
      setConfirming(""); setStrong(false); setEdit(null)
      // Every save can change what the app offers, so the list is read again after each of them.
      retryActions(); await reread()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined
      if (code === "step_up_required" && !asking) { setConfirming(submitted); await reread() }
      else if (code === "step_up_strong_required") { setStrong(true); setError(e instanceof Error ? e.message : "This needs a passkey or an authenticator.") }
      else if (code === "setting_changed") {
        // Nothing was saved: the rows or the app's list changed meanwhile. Read both again and let the person choose again. The
        // page says it, not this editor, which goes when the app has left the list.
        setEdit(null); setConfirming(""); setStrong(false); onRefused(name)
        retryActions(); await reread()
      } else if (code === "too_much_access") {
        setError(TOO_MUCH)
        setAttempt((n) => n + 1); await reread()
      } else if (organization && e instanceof ApiError && e.status === 403) {
        setError(code === "forbidden" ? permissionText(org?.name ?? "this organization") : e.message)
        setAttempt((n) => n + 1); await reread()
      } else {
        setError(code === "app_not_connected" ? `${organization ? "Members choose" : "Allowing"} can’t be saved: no agent is connected to ${name}. Asking and blocking can be saved.`
          : e instanceof Error ? e.message : "Could not save. Try again.")
        setAttempt((n) => n + 1); await reread()
      }
    } finally { pending.current = false; setBusy(false) }
  }

  const allowProblem = listError ? (listRefusal ?? `${name} didn’t answer`) : undefined
  const personalAllowWhy = (t: Action) => allowProblem ?? (!answered ? `Connect an agent to ${name} to allow this`
    : t.kind === "always" ? "This action always asks first"
    : !named.has(t.tool) ? `${name} no longer offers this action` : undefined)
  // On the Organization side "Members choose" for a single action is an exception only when a group rule is stored, and the
  // server checks the live list for it. Without a group rule it removes a limit or a draft and needs no list.
  const orgAllowWhy = (reads: boolean, t: Action) => {
    const why = orgAllowReason(rows.some((r) => r.reads === reads && !r.tool), answered, named.has(t.tool), name)
    return why && (allowProblem ?? why)
  }
  const id = idUnlessSame(app, view.name)
  const needle = q.trim().toLowerCase()
  const held = busy || reading

  return <article aria-labelledby={`${ids}name`} className="min-w-0">
    <header className="flex items-center gap-3">
      <AccessIcon app={iconOf(app)} className="size-10" />
      <div className="min-w-0">
        <h2 id={`${ids}name`} className="text-[17px] leading-tight font-semibold [overflow-wrap:anywhere]">{name}</h2>
        <p className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {organization
            ? <>The most any agent may do here, for everyone in {plain(org?.name ?? "")}. People can be stricter for themselves, never looser.</>
            : <>What your agents may do here. They never get more than you can do yourself.</>}
          {id && <span className="ml-1.5 font-mono text-xs [overflow-wrap:anywhere]">{id}</span>}
        </p>
      </div>
    </header>
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
      {CHOICES.map((v) => {
        const Icon = copy.icons[v]
        return <li key={v} className="flex items-center gap-1.5"><Icon aria-hidden className={cn("size-4", copy.legendTone[v])} />{copy.words[v]}: {copy.legend[v]}</li>
      })}
    </ul>
    <p className="mt-1 text-xs text-muted-foreground">Ask and block for a whole group also hold for actions the app adds later.</p>
    {organization && <p className="mt-1 text-xs text-muted-foreground">The list shows the actions your own access here lets you see; a group choice covers the rest.</p>}
    <Input type="search" aria-label="Find an action" placeholder="Find an action" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} className="mt-3 w-full" />
    {listError && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
      <p role="status">{listRefusal ?? `${name} didn’t answer, so some actions may be missing.`}</p>
      {!listRefusal && <span title={dirty ? "Save or discard first" : undefined}>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={reading || dirty} onClick={retryActions}>Try again</Button>
      </span>}</div>}
    {!reading && !listError && !answered && <p role="status" className="mt-2 text-sm text-muted-foreground">Connect an agent to {name} to see its actions. A saved choice can still be made stricter.</p>}
    {([true, false] as const).map((reads) => {
      const all = groupRows(reads), rule = preview.find((r) => r.reads === reads && !r.tool)?.setting ?? null
      // A stored or waiting group rule shows even without a single action; the buttons then mark the rule.
      if (!all.length && !rule) return null
      const title = reads ? "Reads" : "Changes", shownRows = needle ? all.filter((t) => `${t.title} ${t.tool}`.toLowerCase().includes(needle)) : all
      if (needle && !shownRows.length) return null
      const values = all.map((t) => shownNext(reads, t)), first = values[0] ?? "none"
      const group = all.length ? (values.every((v) => (v ?? "none") === first) ? first : "mixed") : rule ?? "none"
      const allowNames = tools.filter((t) => { const k = kindIn(t, reads); return k !== null && k !== "always" }).map((t) => t.tool)
      const why: Partial<Record<Choice, string>> = {}
      if (!organization) {
        if (allowProblem) why.allow = allowProblem
        else if (!answered) why.allow = `Connect an agent to ${name} to allow this`
        else if (!allowNames.length) why.allow = "No action here can be allowed"
      }
      const heldGroup = held || draft.some((c) => c.reads === reads && !c.tool)
      const mixedId = `${ids}${reads ? "reads" : "changes"}mixed`
      return <section key={title} aria-label={title} className="mt-5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
          <h3 className="text-sm font-medium">{title}</h3>
          <span className="rounded-md bg-foreground/10 px-1.5 text-xs leading-5 text-muted-foreground tabular-nums">{all.length}</span>
          {group === "mixed" && <span id={mixedId} className="text-xs text-muted-foreground">Mixed</span>}
          {(rule === "ask" || rule === "block") && <span className="text-xs text-muted-foreground">Actions added later: {copy.words[rule]}</span>}
          <span className="flex-1" />
          <span title={needle ? "Clear the search to change all of them" : undefined} className="flex">
            <ChoiceButtons copy={copy} label={`All ${title.toLowerCase()}`} value={group} disabled={held || !!needle} why={why} describedBy={group === "mixed" ? mixedId : undefined}
              onValue={(to) => setGroup(reads, to)} />
          </span>
        </div>
        <ul className="divide-y divide-border/60">{shownRows.map((t, i) => {
          const ownNow = before(reads, t), ownNext = valueOf(reads, t)
          const next = shownNext(reads, t), changed = ownNow !== ownNext
          const limit = organization ? null : limitInfo(reads, t.tool)
          const setBy = limit?.label.length ? `Set by ${limit.label.slice(0, 2).map((l) => plain(l.name)).join(", ")}${limit.label.length > 2 ? ` +${limit.label.length - 2}` : ""}` : ""
          const setById = setBy ? `${ids}setby-${reads ? "reads" : "changes"}-${i}` : undefined
          const why: Partial<Record<Choice, string>> = {}
          const allowWhy = organization ? orgAllowWhy(reads, t) : personalAllowWhy(t)
          if (allowWhy) why.allow = allowWhy
          if (limit?.floor === "ask" && setBy) why.allow = setBy
          if (limit?.floor === "block" && setBy) { why.allow = setBy; why.ask = setBy }
          return <li key={t.tool} className="flex min-h-12 items-center justify-between gap-3 py-1.5 touch:min-h-14">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{plain(t.title)}</span>
                {t.kind === "always" && <span title="This action always asks first" className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Lock aria-hidden className="size-3.5" />Always asks</span>}
                {!organization && next === null && <span className="text-xs text-muted-foreground">Not set</span>}
                {limit && limit.label.length > 0 && <span id={setById} className="inline-flex min-w-0 flex-wrap items-center gap-1 text-xs text-tone-info"><Lock aria-hidden className="size-3.5" />Set by <OrgNames entries={limit.label} app={app} /></span>}
                {limit && limit.note.length > 0 && <span className="inline-flex min-w-0 flex-wrap items-center gap-1 text-xs text-tone-info"><Lock aria-hidden className="size-3.5" />Blocked in <OrgNames entries={limit.note} app={app} /></span>}
                {changed && <span className="text-xs text-tone-warning">Not saved</span>}
              </div>
              {twin(t) && <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{plain(t.tool)}</span>}
            </div>
            <ChoiceRadio copy={copy} label={labelOf(t)} value={next ?? "none"} disabled={heldGroup} why={why} describedBy={setById} onValue={(to) => setOne(reads, t.tool, to)} />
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
    {leave.dialog}
  </article>
}

export function AsksPage({ app, side: requested, org: orgParam }: { app?: string; side?: "organization"; org?: string }) {
  const me = useMe(), navigate = useNavigate(), current = useCurrentOrg()
  // The named organization comes from the route's own search until it is committed, so a new location cannot pair with
  // the old search and read another organization's limits in between.
  const org = orgParam !== undefined ? findOrg(me, orgParam) : current.org
  const mayManage = !!org && org.eligible === true && (!!me.orgManage || (!org.pinned && isOrgAdmin(org.role)))
  const side: Side = requested === "organization" && mayManage ? "organization" : "personal"
  const organization = side === "organization"
  // An organization named in the address that this person cannot find is never replaced by another: say so, send no limits
  // request, and offer the personal side.
  const blocked = requested === "organization" && orgParam !== undefined && !org
  const query = useQuery({ ...listQuery(me.user.id, side, org?.id), enabled: !blocked })
  const all = query.data ?? []
  const narrow = useIsMobile(), several = all.length > 1, first = all[0]?.app
  const chosen = all.find((a) => a.app === app)
  // An edit keeps its app on screen, also after the app has left the list.
  const [editing, setEditing] = useState<string | null>(null)
  // The app whose save was refused: said until the next change, whatever happens to its editor.
  const [refused, setRefused] = useState("")
  const onEditing = useCallback((who: string | null) => { setEditing(who); if (who) setRefused("") }, [])
  const held = !!app && editing === app
  const actions = useQuery({ ...actionsQuery(me.user.id, side, org?.id, app ?? ""), enabled: !!app && !blocked })
  const answered = !actions.isPending && !actions.isError && !!actions.data?.connected && !actions.data.error
  const actionsRefusal = actions.error instanceof ApiError && actions.error.status === 403
    ? actions.error.code === "too_much_access" ? TOO_MUCH : organization ? permissionText(org?.name ?? "this organization") : "" : ""
  const live: Omit<View, "changes"> | null = chosen ? { app: chosen.app, name: chosen.name, rows: chosen.choices, version: chosen.version, tools: answered ? actions.data?.tools ?? [] : [], answered,
    reading: actions.isFetching, listError: !!actions.error || !!actions.data?.error, listRefusal: actionsRefusal || undefined, orgs: organization ? undefined : chosen.orgs, limits: organization ? undefined : chosen.limits } : null
  // The address is the only source: without ?app= (or with one not in the list) a wide screen goes to the first app's address, and a
  // phone with several apps shows the list.
  const listed = narrow && several && !chosen && !held
  const kept = organization ? { side: "organization" as const, org: org?.id } : {}
  if (blocked) return <>
    <ApprovalsHeader />
    <div className="max-w-xl rounded-lg border bg-card p-4 md:p-6">
      <h2 className="text-lg font-semibold">This organization cannot be opened here.</h2>
      <p className="mt-1 text-sm text-muted-foreground">It is not one of your organizations, or the address no longer names one you can open.</p>
      <p className="mt-3 text-sm"><Link to="/approvals/settings" search={{ app }} className="font-medium underline underline-offset-2">Personal</Link></p>
    </div>
  </>
  if (query.data && !chosen && !held && !listed && first) return <Navigate to="/approvals/settings" search={{ app: first, ...kept }} replace />
  const queryError = organization && query.error instanceof ApiError && query.error.status === 403
    ? new Error(query.error.code === "too_much_access" ? TOO_MUCH : permissionText(org?.name ?? "this organization")) : query.error
  return <>
    <ApprovalsHeader />
    {mayManage && <div role="group" aria-label="Whose settings" className="mb-4 inline-flex w-fit rounded-lg bg-foreground/6 p-0.5 max-sm:flex max-sm:w-full">
      {(["personal", "organization"] as const).map((s) => <button key={s} type="button" aria-pressed={side === s}
        onClick={() => void navigate({ to: "/approvals/settings", search: s === "organization" ? { app, side: "organization", org: org?.id } : { app } })}
        className="h-8 rounded-md px-3.5 text-sm font-medium text-muted-foreground outline-none aria-pressed:bg-foreground/12 aria-pressed:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:h-11 max-sm:flex-1">
        {s === "personal" ? "Personal" : "Organization"}</button>)}
    </div>}
    <QueryState pending={query.isPending} pendingLabel="Loading the approval settings" error={query.data ? null : queryError} errorTitle="Could not load the approval settings" onRetry={() => void query.refetch()} retrying={query.isRefetching}>
      {query.data && query.error && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground"><p role="status">Could not check for newer settings.</p>
        <Button size="sm" variant="outline" className="touch:h-11" disabled={query.isRefetching} onClick={() => void query.refetch()}>Try again</Button></div>}
      {!all.length && !held ? <EmptyState icon={ShieldCheck} title="No apps yet" description={organization ? "Here you set what agents may do in this organization’s apps." : "Here you choose what agents ask you before they change something in your apps."} />
        : <div className="grid items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)]">
          <nav aria-label="Apps" className={cn((!several || chosen || held) && "max-md:hidden")}>
            <h2 className="mb-2 text-xs font-medium text-muted-foreground">Apps</h2>
            <ul className="grid gap-0.5">{all.map((a) => <li key={a.app}><Link to="/approvals/settings" search={{ app: a.app, ...kept }}
              className={cn("flex min-h-10 items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium outline-none [overflow-wrap:anywhere] hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11", a.app === app && "md:bg-foreground/10 md:hover:bg-foreground/10")}>
              <AccessIcon app={iconOf(a.app)} className="size-6" />{plain(a.name)}
            </Link></li>)}</ul>
          </nav>
          <div className={cn(several && !chosen && !held && "max-md:hidden")}>
            {several && <Link to="/approvals/settings" search={{ app: undefined, ...kept }} className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground md:hidden"><ChevronLeft aria-hidden className="size-4" />Apps</Link>}
            {app && (chosen || held) && <Editor key={organization ? `organization:${org?.id ?? ""}:${app}` : `personal:${app}`} app={app} side={side} org={org} live={live} retryActions={() => void actions.refetch()} onEditing={onEditing} onRefused={setRefused} />}
          </div>
        </div>}
    </QueryState>
    {refused && <div className="sticky bottom-3 z-20 mt-4 rounded-xl border bg-popover px-3.5 py-2.5 text-sm shadow-lg">
      <p role="alert" className="text-destructive">Nothing was saved: the settings or the actions of {refused} changed meanwhile. Check them and choose again.</p></div>}
  </>
}
