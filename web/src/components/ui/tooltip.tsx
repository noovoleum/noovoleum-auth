import * as React from "react"
import { Tooltip as SdkTooltip, TooltipArrow, TooltipContent as SdkTooltipContent, TooltipTrigger as SdkTooltipTrigger } from "@ui-sdk/react/tooltip"
import { cn } from "@/lib/utils"
import { asChildProps } from "./as-child"

// ui-sdk needs no provider; this only carries the default open delay for the tooltips below it.
const DelayContext = React.createContext(0)

function TooltipProvider({ delayDuration = 0, children }: { delayDuration?: number; children?: React.ReactNode }) {
  return <DelayContext.Provider value={delayDuration}>{children}</DelayContext.Provider>
}

function Tooltip({ delay, ...props }: React.ComponentProps<typeof SdkTooltip>) {
  const fallback = React.useContext(DelayContext)
  return <SdkTooltip delay={delay ?? fallback} {...props} />
}

function TooltipTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkTooltipTrigger> & { asChild?: boolean }) {
  return <SdkTooltipTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkTooltipContent>, "className"> & { className?: string }) {
  return (
    <SdkTooltipContent
      sideOffset={sideOffset}
      className={cn(
        "z-50 w-fit origin-(--transform-origin) rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
        className
      )}
      {...props}
    >
      {children as React.ReactNode}
      <TooltipArrow className="size-2.5 rotate-45 rounded-[2px] bg-foreground data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1" />
    </SdkTooltipContent>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
