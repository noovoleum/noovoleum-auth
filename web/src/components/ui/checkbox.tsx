import * as React from "react"
import { CheckIcon, MinusIcon } from "lucide-react"
import { Checkbox as SdkCheckbox, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import { cn } from "@/lib/utils"

function Checkbox({ className, ...props }: Omit<React.ComponentProps<typeof SdkCheckbox>, "className" | "children"> & { className?: string }) {
  return (
    <SdkCheckbox
      className={cn(
        "peer size-4 shrink-0 rounded-[4px] border border-input shadow-xs transition-shadow outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground dark:border-foreground/30 dark:bg-input/30 dark:aria-invalid:ring-destructive/40 dark:data-checked:bg-primary dark:data-indeterminate:bg-primary",
        className
      )}
      {...props}
    >
      <CheckboxIndicator className="grid place-content-center text-current transition-none">
        {(state) => (state.indeterminate ? <MinusIcon className="size-3.5" /> : <CheckIcon className="size-3.5" />)}
      </CheckboxIndicator>
    </SdkCheckbox>
  )
}

export { Checkbox }
