import * as React from "react"
import {
  Popover,
  PopoverContent as SdkPopoverContent,
  PopoverDescription as SdkPopoverDescription,
  PopoverTitle as SdkPopoverTitle,
  PopoverTrigger as SdkPopoverTrigger,
} from "@ui-sdk/react/popover"
import { cn } from "@/lib/utils"
import { asChildProps } from "./as-child"

// Shared surface for every anchored popup (popover, menu, select, hover card).
export const popupClass =
  "z-50 origin-(--transform-origin) rounded-md border bg-popover text-popover-foreground shadow-md outline-hidden transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"

function PopoverTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkPopoverTrigger> & { asChild?: boolean }) {
  return <SdkPopoverTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: Omit<React.ComponentProps<typeof SdkPopoverContent>, "className"> & { className?: string }) {
  return <SdkPopoverContent align={align} sideOffset={sideOffset} className={cn(popupClass, "w-72 p-4", className)} {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="popover-header" className={cn("flex flex-col gap-1 text-sm", className)} {...props} />
}

function PopoverTitle({ className, ...props }: Omit<React.ComponentProps<typeof SdkPopoverTitle>, "className"> & { className?: string }) {
  return <SdkPopoverTitle className={cn("text-sm font-medium", className)} {...props} />
}

function PopoverDescription({ className, ...props }: Omit<React.ComponentProps<typeof SdkPopoverDescription>, "className"> & { className?: string }) {
  return <SdkPopoverDescription className={cn("text-muted-foreground", className)} {...props} />
}

export { Popover, PopoverTrigger, PopoverContent, PopoverHeader, PopoverTitle, PopoverDescription }
