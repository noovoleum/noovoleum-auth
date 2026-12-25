// What a connected agent may do: per app, a level or an exact choice of that app's permissions. Only what the person holds is offered.
import { useId, useState } from "react"
import { Boxes, ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import { APP_ICON } from "../pages/overview"

type Action = { permission: string; label: string; view: boolean }
export type Grant = { app: string; name: string; resources: { name: string; actions: Action[] }[] }

type Level = "none" | "view" | "all" | "custom"
/** The colour only repeats what the word says. */
const LEVELS: Record<Level, { label: string; on: string }> = {
  none: { label: "No access", on: "has-checked:border-tone-neutral has-checked:bg-tone-neutral/15 has-checked:text-foreground" },
  view: { label: "View", on: "has-checked:border-tone-info has-checked:bg-tone-info/15 has-checked:text-tone-info" },
  all: { label: "Full", on: "has-checked:border-tone-warning has-checked:bg-tone-warning/15 has-checked:text-tone-warning" },
  custom: { label: "Custom", on: "has-checked:border-tone-success has-checked:bg-tone-success/15 has-checked:text-tone-success" },
}
/** Opaque, so the names stay readable when a phone scrolls the actions under them. */
const TINT = "bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]"
const levelOf = (actions: Action[], selected: ReadonlySet<string>): Level => {
  const on = actions.filter((a) => selected.has(a.permission))
  return !on.length ? "none" : on.every((a) => a.view) && on.length === actions.filter((a) => a.view).length ? "view" : on.length === actions.length ? "all" : "custom"
}

function AppGrant({ grant, selected, onChange }: { grant: Grant; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  const [open, setOpen] = useState(false), group = useId()
  const actions = grant.resources.flatMap((r) => r.actions), level = levelOf(actions, selected), Icon = APP_ICON[grant.app] ?? Boxes
  const set = (changed: Action[], on: (a: Action) => boolean) => {
    const next = new Set(selected)
    for (const a of changed) if (on(a)) next.add(a.permission); else next.delete(a.permission)
    onChange(next)
  }
  const views = actions.filter((a) => a.view)
  const levels: Level[] = ["none", ...(views.length ? ["view" as const] : []), ...(views.length < actions.length ? ["all" as const] : []), ...(level === "custom" ? ["custom" as const] : [])]
  // What only reads comes first, in the columns as in the levels.
  const columns = [...new Set([...views, ...actions].map((a) => a.label))]
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{grant.name}</p>
        <fieldset className="flex shrink-0 max-sm:order-last max-sm:w-full">
          <legend className="sr-only">Access to {grant.name}</legend>
          {levels.map((l) => (
            <label key={l} className={cn("relative -ml-px inline-flex h-8 cursor-pointer items-center justify-center border px-3 text-[13px] text-muted-foreground first-of-type:ml-0 first-of-type:rounded-l-md last-of-type:rounded-r-md hover:bg-muted has-checked:z-[1] has-checked:font-semibold has-focus-visible:z-[2] has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 whitespace-nowrap max-sm:flex-auto max-sm:px-1 touch:h-11", LEVELS[l].on)}>
              <input type="radio" name={group} value={l} checked={level === l} className="absolute inset-0 cursor-pointer opacity-0"
                onChange={() => set(actions, (a) => l === "all" || (l === "view" && a.view))} />
              {LEVELS[l].label}
            </label>
          ))}
        </fieldset>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 touch:size-11" aria-label={`Exact permissions in ${grant.name}`}>
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className={cn("overflow-x-auto border-t pb-1", TINT)}>
          <table aria-label={`Exact permissions in ${grant.name}`} className="w-full border-separate border-spacing-0 text-[13px]">
            <thead><tr><td className={cn("sticky left-0", TINT)} />{columns.map((c) => <th key={c} scope="col" className="px-1 py-2 text-center text-xs font-medium text-muted-foreground">{c}</th>)}</tr></thead>
            <tbody>{grant.resources.map((r) => (
              <tr key={r.name}>
                <th scope="row" className={cn("sticky left-0 border-t py-1 pr-2 pl-3 text-left font-normal", TINT)}>{r.name}</th>
                {columns.map((c) => <td key={c} className="border-t text-center">{r.actions.filter((a) => a.label === c).map((a) => (
                  <label key={a.permission} className="inline-flex size-8 cursor-pointer items-center justify-center align-middle touch:size-11">
                    <Checkbox aria-label={`${r.name}: ${c}`} checked={selected.has(a.permission)} onCheckedChange={(on) => set([a], () => on === true)} />
                  </label>
                ))}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function GrantPicker({ grants, selected, onChange }: { grants: readonly Grant[]; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  return <div className="divide-y rounded-lg border">
    {grants.map((g) => <AppGrant key={g.app} grant={g} selected={selected} onChange={onChange} />)}
  </div>
}
