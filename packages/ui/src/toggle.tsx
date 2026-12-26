import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Toggle as SdkToggle } from "@ui-sdk/react/toggle"
import { cn } from "./cn.js"

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none hover:bg-muted hover:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-pressed:bg-primary/12 data-pressed:text-primary data-pressed:hover:bg-primary/18 data-pressed:hover:text-primary dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "border border-input bg-transparent shadow-xs hover:bg-accent hover:text-accent-foreground data-pressed:border-primary/50",
        // A filter view in a list toolbar: words with a line under the one in use, both in the primary colour.
        underline:
          "rounded-none bg-transparent px-0 text-muted-foreground hover:bg-transparent hover:text-foreground data-pressed:bg-transparent data-pressed:text-primary data-pressed:hover:bg-transparent data-pressed:hover:text-primary data-pressed:shadow-[inset_0_-2px_0]",
      },
      size: {
        default: "h-9 min-w-9 px-2 touch:h-11",
        sm: "h-8 min-w-8 px-2.5 touch:h-11",
        lg: "h-10 min-w-10 px-2.5 touch:h-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: Omit<React.ComponentProps<typeof SdkToggle>, "className"> & { className?: string } & VariantProps<typeof toggleVariants>) {
  return <SdkToggle className={cn(toggleVariants({ variant, size, className }))} {...props} />
}

export { Toggle, toggleVariants }
