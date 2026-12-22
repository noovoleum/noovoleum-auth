import * as React from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import {
  Select as SdkSelect,
  SelectContent as SdkSelectContent,
  SelectItem as SdkSelectItem,
  SelectItemIndicator,
  SelectTrigger as SdkSelectTrigger,
  SelectValue as SdkSelectValue,
} from "@ui-sdk/react/select"
import { cn } from "@/lib/utils"
import { popupClass } from "@/components/ui/popover"

type SelectProps = Omit<React.ComponentProps<typeof SdkSelect<string>>, "onValueChange" | "multiple" | "value" | "defaultValue"> & {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
}

function Select({ onValueChange, ...props }: SelectProps) {
  return <SdkSelect<string> onValueChange={(value) => { if (typeof value === "string") onValueChange?.(value) }} {...props} />
}

function SelectValue(props: React.ComponentProps<typeof SdkSelectValue>) {
  return <SdkSelectValue className="line-clamp-1 flex items-center gap-2" {...props} />
}

function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectTrigger>, "className"> & { className?: string; size?: "sm" | "default" }) {
  return (
    <SdkSelectTrigger
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 touch:data-[size=default]:h-11 touch:data-[size=sm]:h-11 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      {...props}
    >
      {children as React.ReactNode}
      <ChevronDownIcon className="size-4 opacity-50" aria-hidden />
    </SdkSelectTrigger>
  )
}

// keepMounted registers the items up front, so the trigger shows the selected label before the list first opens.
function SelectContent({ className, keepMounted = true, ...props }: Omit<React.ComponentProps<typeof SdkSelectContent>, "className"> & { className?: string }) {
  return (
    <SdkSelectContent
      keepMounted={keepMounted}
      sideOffset={4}
      className={cn(popupClass, "max-h-(--available-height) min-w-(--anchor-width) overflow-x-hidden overflow-y-auto p-1", className)}
      {...props}
    />
  )
}

function SelectItem({ className, children, ...props }: Omit<React.ComponentProps<typeof SdkSelectItem<string>>, "className"> & { className?: string }) {
  return (
    <SdkSelectItem<string>
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm touch:min-h-11 touch:py-2.5 outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      {...props}
    >
      {children as React.ReactNode}
      <SelectItemIndicator className="absolute right-2 flex size-3.5 items-center justify-center">
        <CheckIcon className="size-4" />
      </SelectItemIndicator>
    </SdkSelectItem>
  )
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue }
