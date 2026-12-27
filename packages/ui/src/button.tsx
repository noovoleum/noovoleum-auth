import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Button as SdkButton } from "@ui-sdk/react/button"
import { cn } from "./cn.js"
import { asChildProps } from "./as-child.js"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-[color-mix(in_srgb,var(--tone-error)_80%,var(--foreground))] text-background hover:opacity-90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3 touch:h-11",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5 touch:h-11",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4 touch:h-11",
        icon: "size-9 touch:size-11",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 touch:size-11",
        "icon-lg": "size-10 touch:size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type ButtonProps = Omit<React.ComponentProps<typeof SdkButton>, "className" | "type" | "onClick"> &
  VariantProps<typeof buttonVariants> & {
    className?: string
    asChild?: boolean
    type?: "button" | "submit" | "reset"
    onClick?: React.MouseEventHandler<HTMLButtonElement>
  }

function Button({ className, variant = "default", size = "default", asChild, children, type = "submit", onClick, ...props }: ButtonProps) {
  return (
    <SdkButton
      // ui-sdk defaults to type="button"; keep the native default so existing forms still submit.
      type={type}
      // Screens own their busy state; drop handler return values so ui-sdk doesn't add its own pending lock.
      onClick={onClick && ((event) => { onClick(event as React.MouseEvent<HTMLButtonElement>) })}
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
      {...asChildProps(asChild, children as React.ReactNode)}
    />
  )
}

export { Button, buttonVariants }
