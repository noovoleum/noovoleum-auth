import * as React from "react"
import { CircleIcon } from "lucide-react"
import { Radio, RadioGroup as SdkRadioGroup, RadioIndicator } from "@ui-sdk/react/radio"
import { cn } from "./cn.js"

type RadioGroupProps = Omit<React.ComponentProps<typeof SdkRadioGroup<string>>, "className" | "onValueChange"> & {
  className?: string
  onValueChange?: (value: string) => void
}

function RadioGroup({ className, onValueChange, ...props }: RadioGroupProps) {
  return (
    <SdkRadioGroup
      className={cn("grid gap-3", className)}
      onValueChange={(value) => { if (value != null) onValueChange?.(value) }}
      {...props}
    />
  )
}

function RadioGroupItem({ className, ...props }: Omit<React.ComponentProps<typeof Radio>, "className" | "children"> & { className?: string }) {
  return (
    <Radio
      className={cn(
        "relative aspect-square size-4 shrink-0 rounded-full border border-foreground/45 text-primary shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-checked:border-primary dark:bg-input/30 dark:aria-invalid:ring-destructive/40 dark:data-checked:border-primary",
        className
      )}
      {...props}
    >
      <RadioIndicator className="absolute inset-0 flex items-center justify-center">
        <CircleIcon className="size-2 fill-primary" />
      </RadioIndicator>
    </Radio>
  )
}

/** A radio drawn as a segment of a small bar: its own content in place of the dot, for a choice shown as an icon. */
function RadioOption({ className, children, ...props }: Omit<React.ComponentProps<typeof Radio>, "className"> & { className?: string; children?: React.ReactNode }) {
  return (
    <Radio
      className={cn(
        "relative inline-flex aspect-square size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-30 data-checked:bg-foreground/12",
        className
      )}
      {...props}
    >
      {children}
    </Radio>
  )
}

export { RadioGroup, RadioGroupItem, RadioOption }
