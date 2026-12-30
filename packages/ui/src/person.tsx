"use client"
import * as React from "react"
import { Avatar, AvatarFallback, AvatarImage } from "./avatar.js"
import { cn } from "./cn.js"

type PersonProps = {
  /** The name. Without one the email stands in, with "No name set" below. */
  name?: string | null
  email?: string | null
  /** Address of a picture; until one is given (or while it loads) the initials show. */
  picture?: string | null
  /** Marks the signed-in person: "Name (you)". */
  you?: boolean
  className?: string
}

/** Up to two initials from a name or an address: a whole character each, so a rare first letter is never cut in half. */
const initials = (name: string) => name.split(/[\s@.:]+/).filter(Boolean).slice(0, 2).map((part) => [...part][0]!.toUpperCase()).join("")

/** A person: picture or initials, name, email below. Put it in a link carrying `group/person` to underline the name on hover. */
function Person({ name, email, picture, you, className }: PersonProps) {
  const full = (name ?? "").trim(), mail = (email ?? "").trim()
  const shown = full || mail || "Unnamed user"
  const below = full ? mail : "No name set"
  return (
    <span data-slot="person" className={cn("flex min-h-11 min-w-0 items-center gap-3", className)}>
      <Avatar aria-hidden className="size-[34px] shrink-0">
        {picture && <AvatarImage src={picture} alt="" />}
        <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">{initials(shown)}</AvatarFallback>
      </Avatar>
      <span data-slot="person-names" className="grid min-w-0 leading-[1.35]">
        <b className="truncate text-sm font-[570] group-hover/person:underline group-hover/person:underline-offset-3 max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {shown}{you && <span className="font-normal text-muted-foreground"> (you)</span>}
        </b>
        {below && <span className="truncate text-[12.5px] font-normal text-[color-mix(in_srgb,var(--muted-foreground)_85%,var(--foreground))] max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">{below}</span>}
      </span>
    </span>
  )
}

export { Person, initials, type PersonProps }
