// What a connected agent may do: per app, a level or an exact choice of that app's permissions. Only what the person holds is offered.
import { useState } from "react"
import { Boxes, ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { NativeSelect } from "@/components/ui/native-select"
import { cn } from "@/lib/utils"
import { APP_ICON } from "../pages/overview"

type Action = { permission: string; label: string; view: boolean }
export type Grant = { app: string; name: string; resources: { name: string; detail?: string; actions: Action[] }[] }

const actionsOf = (g: Grant) => g.resources.flatMap((r) => r.actions)
/** Where the page starts: nothing that changes anything is given unless the person picks it. */
export const viewOnly = (grants: readonly Grant[]) => new Set(grants.flatMap(actionsOf).filter((a) => a.view).map((a) => a.permission))

type Level = "none" | "view" | "all" | "custom"
const levelOf = (actions: Action[], selected: ReadonlySet<string>): Level => {
  const on = actions.filter((a) => selected.has(a.permission))
  return !on.length ? "none" : on.length === actions.length ? "all" : on.every((a) => a.view) && actions.every((a) => !a.view || selected.has(a.permission)) ? "view" : "custom"
}

function AppGrant({ grant, selected, onChange, open: initial }: { grant: Grant; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void; open: boolean }) {
  const [open, setOpen] = useState(initial)
  const actions = actionsOf(grant), level = levelOf(actions, selected), Icon = APP_ICON[grant.app] ?? Boxes
  const set = (on: (a: Action) => boolean) => {
    const next = new Set(selected)
    for (const a of actions) if (on(a)) next.add(a.permission); else next.delete(a.permission)
    onChange(next)
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex items-center gap-3 p-3">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground max-sm:hidden" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium [overflow-wrap:anywhere]">{grant.name}</p>
          <p className="text-xs text-muted-foreground tabular-nums">{actions.filter((a) => selected.has(a.permission)).length} of {actions.length}<span className="max-sm:sr-only"> permissions</span></p>
        </div>
        <NativeSelect aria-label={`Access to ${grant.name}`} className="w-32 shrink-0" value={level}
          onChange={(e) => { const to = e.target.value; if (to === "custom") setOpen(true); else set((a) => to === "all" || (to === "view" && a.view)) }}>
          <option value="none">No access</option>
          {actions.some((a) => a.view) && !actions.every((a) => a.view) && <option value="view">View only</option>}
          <option value="all">Full access</option>
          {level === "custom" && <option value="custom">Custom</option>}
        </NativeSelect>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 touch:size-11" aria-label={`Permissions in ${grant.name}`}>
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <ul className="divide-y border-t">
          {grant.resources.map((r) => (
            <li key={r.name} role="group" aria-label={r.name} className="px-3 py-2.5">
              <p className="text-sm">{r.name}</p>
              {r.detail && <p className="text-xs text-pretty text-muted-foreground">{r.detail}</p>}
              <div className="mt-1 flex flex-wrap gap-x-5">
                {r.actions.map((a) => (
                  <label key={a.permission} className="inline-flex min-h-8 items-center gap-2 text-sm touch:min-h-11">
                    <Checkbox checked={selected.has(a.permission)} onCheckedChange={(on) => {
                      const next = new Set(selected)
                      if (on === true) next.add(a.permission); else next.delete(a.permission)
                      onChange(next)
                    }} />
                    {a.label}
                  </label>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function GrantPicker({ grants, selected, onChange }: { grants: readonly Grant[]; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  return <div className="divide-y rounded-lg border">
    {grants.map((g) => <AppGrant key={g.app} grant={g} selected={selected} onChange={onChange} open={grants.length === 1} />)}
  </div>
}
