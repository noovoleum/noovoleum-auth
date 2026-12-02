import * as React from "react"
import {
  ScrollArea as SdkScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area"
import { cn } from "@/lib/utils"

function ScrollArea({ className, children, ...props }: Omit<React.ComponentProps<typeof SdkScrollArea>, "className"> & { className?: string }) {
  return (
    <SdkScrollArea className={cn("relative flex flex-col overflow-hidden", className)} {...props}>
      <ScrollAreaViewport className="size-full max-h-[inherit] min-h-0 flex-1 rounded-[inherit] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ScrollAreaContent>{children as React.ReactNode}</ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollBar />
    </SdkScrollArea>
  )
}

function ScrollBar({ className, orientation = "vertical", ...props }: Omit<React.ComponentProps<typeof ScrollAreaScrollbar>, "className"> & { className?: string }) {
  return (
    <ScrollAreaScrollbar
      orientation={orientation}
      className={cn(
        "flex touch-none p-px opacity-0 transition-opacity select-none data-visible:opacity-100",
        orientation === "vertical" && "h-full w-2.5 border-l border-l-transparent",
        orientation === "horizontal" && "h-2.5 flex-col border-t border-t-transparent",
        className
      )}
      {...props}
    >
      <ScrollAreaThumb className="relative flex-1 rounded-full bg-border" />
    </ScrollAreaScrollbar>
  )
}

export { ScrollArea, ScrollBar }
