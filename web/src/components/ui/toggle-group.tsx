import * as React from "react"
import { type VariantProps } from "class-variance-authority"
import { Toggle as SdkToggle, ToggleGroup as SdkToggleGroup } from "@ui-sdk/react/toggle"
import { cn } from "@/lib/utils"
import { toggleVariants } from "@/components/ui/toggle"

const ToggleGroupContext = React.createContext<VariantProps<typeof toggleVariants>>({
  size: "default",
  variant: "default",
})

type Base = Omit<React.ComponentProps<typeof SdkToggleGroup<string>>, "className" | "value" | "defaultValue" | "onValueChange" | "multiple"> &
  VariantProps<typeof toggleVariants> & { className?: string }
// ui-sdk groups always report arrays; `type="single"` keeps the one-value API the screens use.
type Single = Base & { type: "single"; value?: string; defaultValue?: string; onValueChange?: (value: string) => void }
type Multiple = Base & { type: "multiple"; value?: string[]; defaultValue?: string[]; onValueChange?: (value: string[]) => void }

function ToggleGroup(allProps: Single | Multiple) {
  const { className, variant, size, children, type, value, defaultValue, onValueChange, ...rest } = allProps
  const group = type === "multiple"
    ? {
        multiple: true,
        value: value as string[] | undefined,
        defaultValue: defaultValue as string[] | undefined,
        onValueChange: (v: string[]) => (onValueChange as ((v: string[]) => void) | undefined)?.(v),
      }
    : {
        multiple: false,
        value: value === undefined ? undefined : value ? [value as string] : [],
        defaultValue: defaultValue === undefined ? undefined : [defaultValue as string],
        onValueChange: (v: string[]) => (onValueChange as ((v: string) => void) | undefined)?.(v[0] ?? ""),
      }
  return (
    <SdkToggleGroup
      data-variant={variant}
      data-size={size}
      className={cn("group/toggle-group flex w-fit items-center rounded-md data-[variant=outline]:shadow-xs", className)}
      {...rest}
      {...group}
    >
      <ToggleGroupContext.Provider value={{ variant, size }}>{children as React.ReactNode}</ToggleGroupContext.Provider>
    </SdkToggleGroup>
  )
}

function ToggleGroupItem({
  className,
  variant,
  size,
  ...props
}: Omit<React.ComponentProps<typeof SdkToggle>, "className"> & { className?: string; value: string } & VariantProps<typeof toggleVariants>) {
  const context = React.useContext(ToggleGroupContext)
  return (
    <SdkToggle
      data-variant={context.variant || variant}
      data-size={context.size || size}
      className={cn(
        toggleVariants({ variant: context.variant || variant, size: context.size || size }),
        "min-w-0 flex-1 shrink-0 rounded-none shadow-none first:rounded-l-md last:rounded-r-md focus:z-10 focus-visible:z-10 data-[variant=outline]:-ml-px data-[variant=outline]:first:ml-0 data-pressed:z-[1]",
        className
      )}
      {...props}
    />
  )
}

export { ToggleGroup, ToggleGroupItem }
