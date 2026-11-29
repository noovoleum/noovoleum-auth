import * as React from "react"
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose as SdkAlertDialogClose,
  AlertDialogContent as SdkAlertDialogContent,
  AlertDialogDescription as SdkAlertDialogDescription,
  AlertDialogTitle as SdkAlertDialogTitle,
  AlertDialogTrigger as SdkAlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { overlayClass, panelClass } from "@/components/ui/dialog"
import { asChildProps } from "./as-child"

type Cls = { className?: string }

function AlertDialogTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkAlertDialogTrigger> & { asChild?: boolean }) {
  return <SdkAlertDialogTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function AlertDialogContent({ className, ...props }: Omit<React.ComponentProps<typeof SdkAlertDialogContent>, "className"> & Cls) {
  return (
    <>
      <AlertDialogBackdrop className={overlayClass} />
      <SdkAlertDialogContent className={cn(panelClass, className)} {...props} />
    </>
  )
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-dialog-header" className={cn("flex flex-col gap-2 text-center sm:text-left", className)} {...props} />
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-dialog-footer" className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />
}

function AlertDialogTitle({ className, ...props }: Omit<React.ComponentProps<typeof SdkAlertDialogTitle>, "className"> & Cls) {
  return <SdkAlertDialogTitle className={cn("text-lg font-semibold", className)} {...props} />
}

function AlertDialogDescription({ className, ...props }: Omit<React.ComponentProps<typeof SdkAlertDialogDescription>, "className"> & Cls) {
  return <SdkAlertDialogDescription className={cn("text-sm text-muted-foreground", className)} {...props} />
}

type CloseProps = Omit<React.ComponentProps<typeof SdkAlertDialogClose>, "className" | "value"> & Cls

function AlertDialogAction({ className, ...props }: CloseProps) {
  return <SdkAlertDialogClose value="confirm" className={cn(buttonVariants(), className)} {...props} />
}

function AlertDialogCancel({ className, ...props }: CloseProps) {
  return <SdkAlertDialogClose value="cancel" className={cn(buttonVariants({ variant: "outline" }), className)} {...props} />
}

// Close part without a preset value or variant; `action` can hold the dialog open while it settles.
function AlertDialogClose({ className, ...props }: CloseProps) {
  return <SdkAlertDialogClose className={cn(buttonVariants(), className)} {...props} />
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
}
