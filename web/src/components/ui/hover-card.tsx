import * as React from "react"
import { HoverCard as SdkHoverCard, HoverCardContent as SdkHoverCardContent, HoverCardTrigger as SdkHoverCardTrigger } from "@ui-sdk/react/hover-card"
import { cn } from "@/lib/utils"
import { popupClass } from "@/components/ui/popover"
import { asChildProps } from "./as-child"

function HoverCard({ openDelay, ...props }: React.ComponentProps<typeof SdkHoverCard> & { openDelay?: number }) {
  return <SdkHoverCard delay={openDelay} {...props} />
}

function HoverCardTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkHoverCardTrigger> & { asChild?: boolean }) {
  return <SdkHoverCardTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function HoverCardContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: Omit<React.ComponentProps<typeof SdkHoverCardContent>, "className"> & { className?: string }) {
  return <SdkHoverCardContent align={align} sideOffset={sideOffset} className={cn(popupClass, "w-64 p-4", className)} {...props} />
}

export { HoverCard, HoverCardTrigger, HoverCardContent }
