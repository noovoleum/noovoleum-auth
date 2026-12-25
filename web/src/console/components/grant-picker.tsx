// What a connected agent may do: per app, a level or an exact choice of that app's permissions. Only what the person holds is offered.
import { useId, useState } from "react"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import { AccessIcon } from "../pages/access"

type Action = { permission: string; label: string; view: boolean }
export type Grant = { app: string; name: string; icon?: string; resources: { name: string; actions: Action[] }[] }

/** An app chooses its own display name, so its ID is shown too, unless the name is simply that ID. Any other character counts as a
 *  difference. Auth's own name is not chosen by an app. */
export const idUnlessSame = (app: string, name: string) => app === "auth" || name.toLowerCase().replace(/[ ._-]/g, "") === app.replace(/[_-]/g, "") ? null : app

type Level = "none" | "view" | "all" | "custom"
/** The colour only repeats what the word says. */
const LEVELS: { level: Level; label: string; on: string }[] = [
  { level: "none", label: "No access", on: "has-checked:border-tone-neutral has-checked:bg-tone-neutral/15 has-checked:text-foreground" },
  { level: "view", label: "View", on: "has-checked:border-tone-info has-checked:bg-tone-info/15 has-checked:text-tone-info" },
  { level: "all", label: "Full", on: "has-checked:border-tone-warning has-checked:bg-tone-warning/15 has-checked:text-tone-warning" },
  { level: "custom", label: "Custom", on: "has-checked:border-violet-500 has-checked:bg-violet-500/15 has-checked:text-violet-700 dark:has-checked:text-violet-300" },
]
const levelOf = (actions: Action[], selected: ReadonlySet<string>): Level => {
  const on = actions.filter((a) => selected.has(a.permission))
  return !on.length ? "none" : on.every((a) => a.view) && on.length === actions.filter((a) => a.view).length ? "view" : on.length === actions.length ? "all" : "custom"
}

function AppGrant({ grant, selected, onChange }: { grant: Grant; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  // `exact`: the person picked Custom, which stays shown while the boxes happen to match another level.
  const [open, setOpen] = useState(false), [exact, setExact] = useState(false), id = useId()
  const actions = grant.resources.flatMap((r) => r.actions), views = actions.filter((a) => a.view), level = exact ? "custom" : levelOf(actions, selected)
  const set = (changed: Action[], on: (a: Action) => boolean) => {
    const next = new Set(selected)
    for (const a of changed) if (on(a)) next.add(a.permission); else next.delete(a.permission)
    onChange(next)
  }
  const pick = (l: Level) => {
    setExact(l === "custom")
    if (l === "custom") setOpen(true); else set(actions, (a) => l === "all" || (l === "view" && a.view))
  }
  // Every app shows all four levels, so the rows line up; one that would mean the same as another is off.
  const off = { none: false, view: !views.length, all: views.length === actions.length, custom: actions.length < 2 }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3">
        <AccessIcon app={{ id: grant.app, icon: grant.icon ?? null }} className="size-6" />
        <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{grant.name}{idUnlessSame(grant.app, grant.name) && <>{" "}<span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{grant.app}</span></>}</p>
        <fieldset className="order-last grid w-full grid-cols-[1.25fr_1fr_1fr_1fr] rounded-lg border bg-muted/50 p-0.5 @lg:order-none @lg:w-72">
          <legend className="sr-only">Access to {grant.name}</legend>
          {LEVELS.map(({ level: l, label, on }) => (
            <label key={l} className={cn("relative inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-transparent text-[13px] whitespace-nowrap text-muted-foreground hover:text-foreground has-checked:font-semibold has-disabled:cursor-not-allowed has-disabled:opacity-40 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 max-sm:text-xs touch:h-11", on)}>
              <input type="radio" name={id} value={l} checked={level === l} disabled={off[l]} className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-not-allowed" onChange={() => pick(l)} />
              {label}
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
        <ul aria-label={`Exact permissions in ${grant.name}`} className="divide-y border-t px-3 text-[13px]">
          {grant.resources.map((r) => (
            <li key={r.name} className="flex flex-wrap items-center gap-x-5 py-1.5">
              <span className="w-full font-medium @lg:w-40">{r.name}</span>
              {/* What only reads comes first, as in the levels. */}
              {[...r.actions].sort((a, b) => Number(b.view) - Number(a.view)).map((a) => (
                <label key={a.permission} className="inline-flex min-h-8 cursor-pointer items-center gap-2 touch:min-h-11 touch:min-w-11">
                  <Checkbox aria-label={`${r.name}: ${a.label}`} className="border-muted-foreground dark:border-muted-foreground" checked={selected.has(a.permission)} onCheckedChange={(on) => set([a], () => on === true)} />
                  {a.label}
                </label>
              ))}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function GrantPicker({ grants, selected, onChange }: { grants: readonly Grant[]; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  return <div className="@container divide-y rounded-lg border bg-card">
    {grants.map((g) => <AppGrant key={g.app} grant={g} selected={selected} onChange={onChange} />)}
  </div>
}
