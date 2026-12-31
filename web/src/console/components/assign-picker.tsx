// Choosing from a long list: search it, tick what applies, save once. The same control gives a person roles and a role people.
import { useEffect, useState, type Dispatch, type SetStateAction } from "react"
import { Check } from "lucide-react"
import {
  Badge, Button, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, Person, ToggleGroup,
  ToggleGroupItem, cn,
} from "@noovoleum/ui"

/** A person of this list is drawn with their picture: `person` carries what `Person` shows. */
export type PickItem = { id: string; name: string; group: string; detail?: string; person?: { name?: string | null; email?: string | null; picture?: string | null } }

const Mark = ({ state }: { state: "direct" | "inherited" | "none" }) => (
  <span aria-hidden className={cn("grid size-4.5 shrink-0 place-items-center rounded-[5px] border",
    state === "direct" ? "border-primary bg-primary text-primary-foreground" : state === "inherited" ? "border-transparent bg-foreground/15 text-foreground/65" : "border-foreground/35")}>
    {state !== "none" && <Check className="size-3.5 text-current" strokeWidth={3} />}
  </span>
)

/** `held` is what the server says now; only the differences are kept here and sent, so a refreshed list never undoes them and
 *  they never undo somebody else's change. `inherited` names where an item also comes from: it shows a muted check, and
 *  ticking it gives it directly as well. `picks` and `saving` belong to the page, which keeps the unsaved differences and
 *  the running save itself, so they outlive a picker the page replaces (a failed read and its retry). */
export function AssignPicker({ noun, items, held, inherited, disabled, partial, picks, saving, save }: {
  noun: { one: string; many: string }; items: PickItem[]; held: ReadonlySet<string>; inherited?: ReadonlyMap<string, string[]>; disabled?: boolean
  /** The list is not the whole list: its counts are of what was loaded, so none are shown. */ partial?: boolean
  picks: [ReadonlyMap<string, boolean>, Dispatch<SetStateAction<ReadonlyMap<string, boolean>>>]
  saving: [boolean, Dispatch<SetStateAction<boolean>>]
  save: (add: string[], remove: string[]) => Promise<unknown>
}) {
  const [draft, setDraft] = picks
  const [view, setView] = useState("all")
  const [busy, setBusy] = saving
  const [error, setError] = useState<string | null>(null)
  const direct = (id: string) => draft.get(id) ?? held.has(id)
  const from = (id: string) => inherited?.get(id) ?? []
  const has = (id: string) => direct(id) || from(id).length > 0
  const changed = items.filter((i) => direct(i.id) !== held.has(i.id)).map((i) => i.id)
  const add = changed.filter(direct), remove = changed.filter((id) => !direct(id))
  // A pick whose item is no longer in the list cannot be sent or judged: it waits for Undo, never cleared on its own.
  const present = new Set(items.map((i) => i.id))
  // A pick that is already true is no pick: when the list or `held` changes, every pick that matches what its item holds
  // now goes — it was saved, or somebody else made it true. The same map comes back when nothing goes, so no loop.
  useEffect(() => {
    if (busy) return
    setDraft((d) => {
      const next = new Map([...d].filter(([id, on]) => !(present.has(id) && held.has(id) === on)))
      return next.size === d.size ? d : next
    })
  }, [busy, items, held, setDraft])
  const unresolved = [...draft.keys()].filter((id) => !present.has(id))
  const blocked = unresolved.length > 0
  const shown = view === "all" ? items : items.filter((i) => has(i.id) || held.has(i.id))
  const off = disabled || busy
  const toggle = (id: string) => { if (!off) { setError(null); setDraft((d) => { const next = new Map(d), on = !direct(id); if (on === held.has(id)) next.delete(id); else next.set(id, on); return next }) } }
  const submit = async () => {
    if (blocked) return
    setBusy(true)
    setError(null)
    // Only what was saved goes: the page may have taken newer picks while the save was running. Picks whose item is
    // missing from the list were not sent, so they stay.
    const sent = new Set([...add, ...remove])
    try { await save(add, remove); setDraft((d) => new Map([...d].filter(([id, on]) => !sent.has(id) || draft.get(id) !== on))) }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save the change.") }
    finally { setBusy(false) }
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <ToggleGroup type="single" variant="outline" size="sm" value={view} onValueChange={(v) => { if (v) setView(v) }} aria-label={`Which ${noun.many} to show`} className="justify-self-start">
        <ToggleGroupItem value="all" className="flex-none px-3">{partial ? "All" : `All ${items.length}`}</ToggleGroupItem>
        <ToggleGroupItem value="selected" className="flex-none px-3">{partial ? "Selected" : `Selected ${items.filter((i) => has(i.id)).length}`}</ToggleGroupItem>
      </ToggleGroup>
      <div className="overflow-hidden rounded-lg border bg-card">
        <Command className="h-auto rounded-none bg-transparent">
          <CommandInput placeholder={`Search ${noun.many}`} />
          <CommandList className={cn("max-h-[50svh]", items.length > 6 && "h-[22rem]")} aria-label={noun.many} aria-multiselectable>
            <CommandEmpty>No {noun.many} match.</CommandEmpty>
            {[...new Set(shown.map((i) => i.group))].map((group) => {
              const rows = shown.filter((i) => i.group === group)
              return <CommandGroup key={group} heading={partial ? <span>{group}</span>
                : <span className="flex justify-between gap-3"><span>{group}</span><span className="tabular-nums">{rows.filter((i) => has(i.id)).length} of {rows.length}</span></span>}>
                {rows.map((i) => {
                  const on = direct(i.id), via = from(i.id)
                  return <CommandItem key={i.id} value={i.id} keywords={[i.name, i.group, i.detail ?? ""]} disabled={off} aria-checked={on ? true : via.length ? "mixed" : false} onSelect={() => toggle(i.id)} className="gap-3 py-2 touch:min-h-11">
                    <Mark state={on ? "direct" : via.length ? "inherited" : "none"} />
                    {i.person ? <Person name={i.person.name} email={i.person.email} picture={i.person.picture} className="min-w-0 flex-1" />
                    : <span className="min-w-0 flex-1">
                        <span className="block font-medium [overflow-wrap:anywhere]">{i.name}</span>
                        {i.detail && <span className="block truncate text-xs text-muted-foreground" title={i.detail}>{i.detail}</span>}
                      </span>}
                    {via.length > 0 && <Badge variant="secondary" className="max-w-[45%]" title={via.join(", ")}><span className="truncate">{on ? "Also from" : "From"} {via.join(", ")}</span></Badge>}
                  </CommandItem>
                })}
              </CommandGroup>
            })}
          </CommandList>
        </Command>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
          <p role="status" className="text-sm text-muted-foreground">{blocked && !busy
            ? `${unresolved.length} ${unresolved.length === 1 ? noun.one : noun.many} you picked ${unresolved.length === 1 ? "is" : "are"} no longer in this list. Undo to start again.`
            : changed.length ? `${[add.length && `${add.length} added`, remove.length && `${remove.length} removed`].filter(Boolean).join(", ")}, not saved yet` : "No changes"}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy || (!changed.length && !blocked)} onClick={() => { setDraft(new Map()); setError(null) }}>Undo</Button>
            <Button type="button" size="sm" disabled={off || blocked || !changed.length} onClick={() => void submit()}>{busy ? "Saving…" : `Save ${noun.many}`}</Button>
          </div>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!!inherited?.size && <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><Mark state="direct" />Given directly</span>
        <span className="inline-flex items-center gap-1.5"><Mark state="inherited" />From a group</span>
      </div>}
    </div>
  )
}
