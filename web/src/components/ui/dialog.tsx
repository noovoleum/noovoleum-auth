import * as React from "react"
import { XIcon } from "lucide-react"
import {
  Dialog,
  DialogBackdrop,
  DialogClose as SdkDialogClose,
  DialogContent as SdkDialogContent,
  DialogDescription as SdkDialogDescription,
  DialogTitle as SdkDialogTitle,
  DialogTrigger as SdkDialogTrigger,
} from "@ui-sdk/react/dialog"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { asChildProps } from "./as-child"

type Cls = { className?: string }

// Shared by Dialog, AlertDialog and the command palette: a centered top-layer panel over a dimmed page.
export const overlayClass =
  "fixed inset-0 z-50 m-0 size-auto max-h-none max-w-none border-0 bg-black/60 p-0 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0"
export const panelClass =
  "fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] gap-4 overflow-y-auto rounded-lg border bg-background p-6 text-foreground shadow-lg outline-none transition-[opacity,scale] duration-200 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 sm:max-w-lg"
const closeIconClass =
  "absolute top-4 right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none pointer-coarse:top-1.5 pointer-coarse:right-1.5 pointer-coarse:grid pointer-coarse:size-11 pointer-coarse:place-items-center [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

function DialogTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkDialogTrigger> & { asChild?: boolean }) {
  return <SdkDialogTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function DialogClose({ asChild, children, ...props }: React.ComponentProps<typeof SdkDialogClose> & { asChild?: boolean }) {
  return <SdkDialogClose {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: Omit<React.ComponentProps<typeof SdkDialogContent>, "className"> & Cls & { showCloseButton?: boolean }) {
  return (
    <>
      <DialogBackdrop className={overlayClass} />
      <SdkDialogContent className={cn(panelClass, className)} {...props}>
        {children as React.ReactNode}
        {showCloseButton && (
          <SdkDialogClose className={closeIconClass} aria-label="Close">
            <XIcon />
          </SdkDialogClose>
        )}
      </SdkDialogContent>
    </>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-2 text-center sm:text-left", className)} {...props} />
}

function DialogFooter({ className, showCloseButton = false, children, ...props }: React.ComponentProps<"div"> & { showCloseButton?: boolean }) {
  return (
    <div data-slot="dialog-footer" className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props}>
      {children}
      {showCloseButton && <SdkDialogClose className={buttonVariants({ variant: "outline" })}>Close</SdkDialogClose>}
    </div>
  )
}

function DialogTitle({ className, ...props }: Omit<React.ComponentProps<typeof SdkDialogTitle>, "className"> & Cls) {
  return <SdkDialogTitle className={cn("text-lg leading-none font-semibold", className)} {...props} />
}

function DialogDescription({ className, ...props }: Omit<React.ComponentProps<typeof SdkDialogDescription>, "className"> & Cls) {
  return <SdkDialogDescription className={cn("text-sm text-muted-foreground", className)} {...props} />
}

export { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger }
