import type { ReactNode } from "react"
import { AlertTriangle, Copy, Lock, RefreshCw } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "./alert.js"
import { Button } from "./button.js"
import { cn } from "./cn.js"
import { Skeleton } from "./skeleton.js"

// One pending/error/empty/data wrapper for a page's query, a table's or a list's. The real page owns the data
// branch and its empty views (nothing yet, or nothing matching the filters); QueryState owns the transient branches
// so their look and copy stay identical everywhere.
export function QueryState({
  pending,
  pendingLabel,
  error,
  errorTitle,
  isEmpty = false,
  empty,
  onRetry,
  retrying = false,
  onCopyError,
  readOnly,
  rows = 4,
  children,
  className,
}: {
  pending: boolean
  pendingLabel?: string
  error: Error | null
  errorTitle: string
  isEmpty?: boolean
  /** Replaces the list while it has nothing: a first-run EmptyState, or "no results" with a way to clear the filters. */
  empty?: ReactNode
  onRetry: () => void
  retrying?: boolean
  onCopyError?: () => void
  /** The list shows, but this person may only see it. One line that says so, over the list; the page hides its write actions. */
  readOnly?: ReactNode
  rows?: number
  children: ReactNode
  className?: string
}) {
  if (pending) {
    return (
      <div role="status" className={cn("space-y-3 rounded-lg border bg-card p-4", className)} aria-label={pendingLabel}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-3 w-64" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (error) {
    return (
      <Alert variant="destructive" className={className}>
        <AlertTriangle className="size-4" />
        <AlertTitle>{errorTitle}</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span>{error.message || "The request failed."}</span>
          <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
            {retrying ? <RefreshCw className="size-3.5 animate-spin" /> : null}
            Retry
          </Button>
          {onCopyError ? (
            <Button size="sm" variant="ghost" onClick={onCopyError}>
              <Copy className="size-3.5" /> Copy error
            </Button>
          ) : null}
        </AlertDescription>
      </Alert>
    )
  }

  if (isEmpty) {
    return empty != null ? <>{empty}</> : null
  }

  return (
    <>
      {readOnly && <p role="status" className="mb-3 flex items-start gap-2 text-sm text-muted-foreground"><Lock className="mt-0.5 size-4 shrink-0" aria-hidden />{readOnly}</p>}
      {children}
    </>
  )
}
