import * as React from "react"
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle, toast } from "@ui-sdk/react/toast"
import { buttonVariants } from "./button.js"
import { cn } from "./cn.js"

// Owner 2026-11-17: keep the toast surface neutral (popover bg, normal border); status colour appears ONLY on the
// icon via --tone-* tokens (≥4.5:1 on --popover in both themes). Description is popover-foreground at 85% — never muted.
const ICON = {
  success: <CircleCheckIcon className="size-4 text-tone-success" />,
  info: <InfoIcon className="size-4 text-tone-info" />,
  warning: <TriangleAlertIcon className="size-4 text-tone-warning" />,
  error: <OctagonXIcon className="size-4 text-tone-error" />,
  loading: <Loader2Icon className="size-4 animate-spin text-muted-foreground" />,
  default: null,
}

// Stack geometry lives in styles.css ([data-slot=toast]); this only draws the card.
function Toaster({ side = "bottom", align = "end" }: { side?: "top" | "bottom"; align?: "start" | "center" | "end" }) {
  return (
    <ToastRegion side={side} align={align} maxVisible={4} aria-label="Notifications" className="m-4 w-[356px] max-w-[calc(100vw-2rem)]">
      {(item) => (
        <Toast className="flex items-start gap-2.5 rounded-(--radius) border bg-popover p-4 text-sm text-popover-foreground shadow-lg">
          {ICON[item.type] && <span className="mt-0.5 shrink-0">{ICON[item.type]}</span>}
          <div className="min-w-0 flex-1">
            <ToastTitle className="font-medium text-popover-foreground" />
            <ToastDescription className="mt-0.5 text-popover-foreground/85" />
            {(item.action || item.cancel) && (
              <div className="mt-2.5 flex gap-2">
                {item.cancel && <ToastClose action={item.cancel.onCancel} className={cn(buttonVariants({ size: "xs", variant: "secondary" }), "touch:min-h-10")}>{item.cancel.label}</ToastClose>}
                <ToastAction className={cn(buttonVariants({ size: "xs" }), "touch:min-h-10")} />
              </div>
            )}
          </div>
          {item.dismissible !== false && (
            <ToastClose aria-label="Close" className="-mt-1 -mr-1 rounded-sm p-1 opacity-60 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring touch:-mt-1.5 touch:-mr-1.5 touch:grid touch:h-11 touch:w-11 touch:place-items-center">
              <XIcon className="size-3.5" />
            </ToastClose>
          )}
        </Toast>
      )}
    </ToastRegion>
  )
}

export { Toaster, toast }
