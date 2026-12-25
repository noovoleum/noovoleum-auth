// What a connected agent may do: per app, a level or an exact choice of that app's permissions. Only what the person holds can be chosen;
// what they lack is shown greyed, and what the agent asked for is marked (mcp-gateway.md rule 17).
import { useId, useState, type ReactNode } from "react"
import { Check, ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { AccessIcon } from "../pages/access"

type Action = { permission: string; label: string; view: boolean; lacking?: true }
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

const area = (permission: string) => permission.slice(0, permission.lastIndexOf(":"))
/** One list of both: apps and areas with something held come first, and in each area what is held, then what only reads. */
const joined = (grants: readonly Grant[], lacking: readonly Grant[]): Grant[] => [...new Set([...grants, ...lacking].map((g) => g.app))].map((app) => {
  const have = grants.find((g) => g.app === app), miss = lacking.find((g) => g.app === app), areas = new Map<string, Grant["resources"][number]>()
  for (const g of [have, miss]) for (const r of g?.resources ?? []) {
    const key = area(r.actions[0]!.permission), actions = [...r.actions].sort((a, b) => Number(b.view) - Number(a.view)).map((a) => g === miss ? { ...a, lacking: true as const } : a)
    areas.set(key, { name: r.name, actions: [...areas.get(key)?.actions ?? [], ...actions] })
  }
  return { ...(have ?? miss)!, resources: [...areas.values()] }
})

/** A button that says more on hover, on focus and, when it cannot be used, on a press or tap. It is never `disabled`, which would
 *  keep all three from it. The tooltip describes it to a screen reader, open or not, so the hint is not in its name too. With a
 *  `box`, it points at that and not at the middle of the button. */
function Hinted({ name, hint, off, box, className, children, ...props }: { name: string; hint: string; off: boolean; box?: ReactNode; className: string; children: ReactNode; role: "radio" | "checkbox"; "aria-checked": boolean; onClick?: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return <Tooltip toggleable={off} disabled={!hint}>
    <TooltipTrigger {...props} aria-label={name} aria-disabled={off || undefined} className={cn("outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50", off && "cursor-not-allowed", className)}>{box && <span ref={setAnchor} aria-hidden className="shrink-0">{box}</span>}{children}</TooltipTrigger>
    <TooltipContent anchor={anchor} sideOffset={box ? 11 : undefined} className="max-w-64">{hint}</TooltipContent>
  </Tooltip>
}

const LEVEL = "relative inline-flex h-7 items-center justify-center rounded-md border border-transparent text-[13px] whitespace-nowrap text-muted-foreground max-sm:text-xs touch:h-11"
const REQUESTED = "Requested by agents"
/** The outline says only that it was asked for. Ticked, unticked and greyed look the same with and without it. */
const Box = ({ on, wanted, off }: { on?: boolean; wanted: boolean; off?: boolean }) =>
  <span className={cn("block size-3.5 rounded-[4px]", wanted && "outline-2 outline-offset-2 outline-tone-info")}>
    <span className={cn("grid size-full place-content-center rounded-[4px] border border-muted-foreground", on && "border-primary bg-primary text-primary-foreground", off && "opacity-50")}>{on && <Check className="size-2.5" strokeWidth={3} />}</span>
  </span>
/** A phone has no hover, so there a key says what the outline means. */
export const RequestedKey = () => <p className="ml-1 hidden items-center gap-2.5 text-xs text-muted-foreground touch:flex"><span aria-hidden><Box wanted /></span>{REQUESTED}</p>

function AppGrant({ grant, asked, selected, onChange }: { grant: Grant; asked: ReadonlySet<string>; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  const actions = grant.resources.flatMap((r) => r.actions), held = actions.filter((a) => !a.lacking), views = held.filter((a) => a.view)
  // `picked`: the level the person chose, or Custom where something was asked for. It stays shown while the boxes match it, and Custom always.
  const [open, setOpen] = useState(actions.some((a) => asked.has(a.permission)))
  const [picked, setPicked] = useState<Level | null>(held.some((a) => asked.has(a.permission)) ? "custom" : null), id = useId()
  const gives = (l: Level, a: Action) => l === "all" || (l === "view" && a.view)
  const level = picked && (picked === "custom" || held.every((a) => selected.has(a.permission) === gives(picked, a))) ? picked : levelOf(held, selected)
  const set = (changed: Action[], on: (a: Action) => boolean) => {
    const next = new Set(selected)
    for (const a of changed) if (on(a)) next.add(a.permission); else next.delete(a.permission)
    onChange(next)
  }
  const pick = (l: Level) => {
    setPicked(l)
    if (l === "custom") setOpen(true); else set(held, (a) => gives(l, a))
  }
  // Every app shows all four levels, so the rows line up; one that could give nothing is off.
  const off = { none: false, view: !views.length, all: !held.length, custom: !held.length }, missing = `You don’t have this permission in ${grant.name}`
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <AccessIcon app={{ id: grant.app, icon: grant.icon ?? null }} className="size-6" />
        <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{grant.name}{idUnlessSame(grant.app, grant.name) && <>{" "}<span className="ml-1 font-mono text-xs font-normal text-muted-foreground">{grant.app}</span></>}</p>
        <fieldset className="order-last grid w-full grid-cols-[1.25fr_1fr_1fr_1fr] rounded-lg border bg-muted/50 p-0.5 @lg:order-none @lg:w-72">
          <legend className="sr-only">Access to {grant.name}</legend>
          {LEVELS.map(({ level: l, label, on }) => off[l]
            ? <Hinted key={l} role="radio" aria-checked={false} name={label} hint={missing} off className={LEVEL}><span className="opacity-50">{label}</span></Hinted>
            : <label key={l} className={cn(LEVEL, "cursor-pointer hover:text-foreground has-checked:font-semibold has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50", on)}>
              <input type="radio" name={id} value={l} checked={level === l} className="absolute inset-0 cursor-pointer opacity-0" onChange={() => pick(l)} />
              {label}
            </label>)}
        </fieldset>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 touch:size-11" aria-label={`Exact permissions in ${grant.name}`}>
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <ul aria-label={`Exact permissions in ${grant.name}`} className="divide-y border-t px-3 text-[12.5px]">
          {grant.resources.map((r) => (
            <li key={area(r.actions[0]!.permission)} className="py-1 @lg:grid @lg:grid-cols-[9rem_minmax(0,1fr)] @lg:gap-x-3 @lg:py-0.5">
              <span className="font-medium @lg:py-0.5">{r.name}</span>
              {/* The same columns in every row, wide enough for the longest names; a longer one breaks. */}
              <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]">
                {r.actions.map((a) => {
                  const on = selected.has(a.permission), wanted = asked.has(a.permission)
                  return <Hinted key={a.permission} role="checkbox" aria-checked={on} name={`${r.name}: ${a.label}`} hint={[wanted && REQUESTED, a.lacking && missing].filter(Boolean).join(". ")} off={!!a.lacking}
                    box={<Box on={on} wanted={wanted} off={a.lacking} />} onClick={a.lacking ? undefined : () => set([a], () => !on)} className="-ml-1 flex min-h-6 items-center gap-1.5 rounded pr-0.5 pl-1 text-left touch:min-h-8">
                    <span className={cn("min-w-0 [overflow-wrap:anywhere]", a.lacking && "text-muted-foreground opacity-50")}>{a.label}</span>
                  </Hinted>
                })}
              </div>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function GrantPicker({ grants, lacking, asked, selected, onChange }: { grants: readonly Grant[]; lacking: readonly Grant[]; asked: ReadonlySet<string>; selected: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  return <div className="@container divide-y rounded-lg border bg-card">
    {joined(grants, lacking).map((g) => <AppGrant key={g.app} grant={g} asked={asked} selected={selected} onChange={onChange} />)}
  </div>
}
