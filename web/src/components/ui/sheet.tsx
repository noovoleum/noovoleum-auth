import * as React from "react"
import { XIcon } from "lucide-react"
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "@ui-sdk/react/drawer"
import { cn } from "@/lib/utils"
import { asChildProps } from "./as-child"

type Side = "top" | "right" | "bottom" | "left"
const SideContext = React.createContext<Side>("right")

function Sheet({ side = "right", ...props }: React.ComponentProps<typeof Drawer> & { side?: Side }) {
  return (
    <SideContext.Provider value={side}>
      <Drawer side={side} {...props} />
    </SideContext.Provider>
  )
}

function SheetTrigger({ asChild, children, ...props }: React.ComponentProps<typeof DrawerTrigger> & { asChild?: boolean }) {
  return <DrawerTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: Omit<React.ComponentProps<typeof DrawerContent>, "className"> & { className?: string; showCloseButton?: boolean }) {
  const side = React.useContext(SideContext)
  return (
    <>
      <DrawerBackdrop className="fixed inset-0 z-50 bg-black/50" />
      <DrawerContent
        className={cn(
          "flex flex-col gap-4 bg-background shadow-lg outline-none",
          (side === "left" || side === "right") && "h-full w-3/4 sm:max-w-sm",
          side === "left" && "border-r",
          side === "right" && "border-l",
          (side === "top" || side === "bottom") && "h-auto w-full",
          side === "top" && "border-b",
          side === "bottom" && "border-t",
          className
        )}
        {...props}
      >
        {children as React.ReactNode}
        {showCloseButton && (
          <DrawerClose aria-label="Close" className="absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none">
            <XIcon className="size-4" />
          </DrawerClose>
        )}
      </DrawerContent>
    </>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1.5 p-4", className)} {...props} />
}

function SheetTitle({ className, ...props }: Omit<React.ComponentProps<typeof DrawerTitle>, "className"> & { className?: string }) {
  return <DrawerTitle className={cn("font-semibold text-foreground", className)} {...props} />
}

function SheetDescription({ className, ...props }: Omit<React.ComponentProps<typeof DrawerDescription>, "className"> & { className?: string }) {
  return <DrawerDescription className={cn("text-sm text-muted-foreground", className)} {...props} />
}

export { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription }
