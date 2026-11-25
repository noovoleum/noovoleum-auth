import * as React from "react"
import { CircleIcon } from "lucide-react"
import { Radio, RadioGroup as SdkRadioGroup, RadioIndicator } from "@ui-sdk/react/radio"
import { cn } from "@/lib/utils"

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
        "relative aspect-square size-4 shrink-0 rounded-full border border-input text-primary shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-checked:border-primary dark:border-foreground/45 dark:bg-input/30 dark:aria-invalid:ring-destructive/40 dark:data-checked:border-primary",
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

export { RadioGroup, RadioGroupItem }
