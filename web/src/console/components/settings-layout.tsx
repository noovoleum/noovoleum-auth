import { useLayoutEffect, useRef, type ReactNode } from "react"
import type { LucideIcon } from "lucide-react"

import { cn } from "@noovoleum/ui"

export type SettingsSectionDef = {
  id: string
  label: string
  icon: LucideIcon
  tone?: "destructive"
}

// Section nav + content grid for multi-section settings pages. The section
// switcher stays a plain list so deep links and coarse-pointer targets keep
// working; the active section is owned by the page (search param), not here.
export function SettingsLayout({
  sections,
  active,
  onSelect,
  children,
  className,
}: {
  sections: SettingsSectionDef[]
  active: string | undefined
  onSelect: (id: string) => void
  children: ReactNode
  className?: string
}) {
  const nav = useRef<HTMLElement>(null)
  // On a phone the sections scroll sideways: bring the open one into view. scrollIntoView could move the page as well.
  useLayoutEffect(() => {
    const tab = nav.current?.querySelector<HTMLElement>('[aria-current="page"]')
    if (nav.current && tab) nav.current.scrollLeft += tab.getBoundingClientRect().left - nav.current.getBoundingClientRect().left - (nav.current.clientWidth - tab.offsetWidth) / 2
  }, [active])
  return (
    <div className={cn("grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-6", className)}>
      <nav ref={nav} aria-label="Settings sections" className="flex gap-1 overflow-x-auto border-b pb-2 md:flex-col md:border-b-0 md:pb-0">
        {sections.map((section) => {
          const isActive = section.id === active
          const destructive = section.tone === "destructive"
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => onSelect(section.id)}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm whitespace-nowrap transition-colors touch:min-h-11",
                isActive
                  ? destructive ? "bg-accent font-medium text-destructive" : "bg-accent font-medium"
                  : destructive
                    ? "text-destructive hover:bg-accent/50 hover:text-destructive"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <section.icon className="size-4 shrink-0" aria-hidden="true" /> {section.label}
            </button>
          )
        })}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  )
}
