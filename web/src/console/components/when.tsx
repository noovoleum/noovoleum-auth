import type { ReactNode } from "react"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@noovoleum/ui"

const when = (iso: string, options: Intl.DateTimeFormatOptions) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("en-GB", options) }
export const day = (iso: string) => when(iso, { day: "numeric", month: "short", year: "numeric" })
export const clock = (iso: string) => when(iso, { hour: "2-digit", minute: "2-digit" })
/** The hover card's answer to "when exactly?": the date, the time to the second, and the zone it is in. */
const exact = (iso: string) => when(iso, { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" })

/** A date; hover or focus gives the exact time. */
export function When({ iso, children }: { iso: string; children: ReactNode }) {
  return (
    <HoverCard openDelay={200}>
      <HoverCardTrigger asChild><button type="button" className="rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring">{children}</button></HoverCardTrigger>
      <HoverCardContent align="start"><time dateTime={iso} className="text-sm">{exact(iso)}</time></HoverCardContent>
    </HoverCard>
  )
}
