import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "./cn.js"
import { Slot } from "./as-child.js"

const badgeBase = "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3"

const badgeVariants = cva(
  badgeBase,
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "bg-secondary text-secondary-foreground [a&]:hover:bg-secondary/90",
        destructive:
          "bg-destructive text-white focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 [a&]:hover:bg-destructive/90",
        outline:
          "border-border text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        ghost: "[a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        link: "text-primary underline-offset-4 [a&]:hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

// Status tones: words in a tone colour on a 10% tint of it. Each reads at least 4.5:1 in both themes, also on an
// open row (bg-accent): the light --tone-warning is darkened for that in styles.css; neutral is muted-foreground
// with 18% of the foreground, because --tone-neutral is 4.2:1 on an open row.
const tones = {
  neutral: "bg-muted text-[color-mix(in_srgb,var(--muted-foreground)_82%,var(--foreground))] rounded-md",
  info: "bg-tone-info/10 text-tone-info rounded-md",
  warning: "bg-tone-warning/10 text-tone-warning rounded-md",
} as const
type Tone = keyof typeof tones

type BadgeProps = React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean; tone?: Tone }

// A tone keeps the badge's base (its padding and size) and changes only the colour: the base always applies.
function Badge({ className, variant, tone, asChild, children, ...props }: BadgeProps) {
  const Comp = asChild ? Slot.Root : "span"
  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      data-tone={tone}
      className={tone ? cn(badgeBase, tones[tone], className) : cn(badgeVariants({ variant }), className)}
      {...props}
    >
      {children}
    </Comp>
  )
}

export { Badge, badgeVariants, type Tone }
