import * as React from "react"
import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"

type EmptyStateProps = Omit<React.ComponentProps<"div">, "title"> & {
  icon: LucideIcon
  title: React.ReactNode
  description: React.ReactNode
  action?: React.ReactNode
  /** "empty" = dashed first-run card with tinted icon badge; "no-results" = solid card with muted icon. */
  tone?: "empty" | "no-results"
  headingLevel?: 2 | 3
}

function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  tone = "empty",
  headingLevel = 2,
  className,
  ...props
}: EmptyStateProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2"
  return (
    <div
      data-slot="empty-state"
      data-tone={tone}
      className={cn(
        "flex min-h-56 flex-col items-center justify-center gap-2 rounded-lg border px-6 py-8 text-center",
        tone === "empty" ? "border-dashed bg-card/40" : "bg-card",
        className,
      )}
      {...props}
    >
      {tone === "empty" ? (
        <div className="grid size-11 place-items-center rounded-full bg-primary/10 text-primary">
          <Icon className="size-5" aria-hidden="true" />
        </div>
      ) : (
        <Icon className="size-7 text-muted-foreground" aria-hidden="true" />
      )}
      <Heading className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{title}</Heading>
      <p className="max-w-md text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</p>
      {action && <div className="mt-2 flex flex-col items-center gap-1">{action}</div>}
    </div>
  )
}

/** One line for a list inside a page section that has nothing in it yet. A whole empty page uses EmptyState. */
function EmptyRow({ className, ...props }: React.ComponentProps<"p">) {
  return <p className={cn("rounded-lg border border-dashed bg-card/40 px-4 py-6 text-center text-sm text-muted-foreground", className)} {...props} />
}

export { EmptyRow, EmptyState, type EmptyStateProps }
