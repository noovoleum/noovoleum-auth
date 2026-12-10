import type { ReactNode } from "react"
import { AlertTriangle, Copy, RefreshCw } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"

import { cn } from "@/lib/utils"

// One pending/error/empty/data wrapper for console queries. The real page owns
// the data branch; QueryState owns the transient branches so their look and
// copy stay identical across pages.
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
  rows = 4,
  children,
  className,
}: {
  pending: boolean
  pendingLabel?: string
  error: Error | null
  errorTitle: string
  isEmpty?: boolean
  empty?: ReactNode
  onRetry: () => void
  retrying?: boolean
  onCopyError?: () => void
  rows?: number
  children: ReactNode
  className?: string
}) {
  if (pending) {
    return (
      <div className={cn("space-y-3 rounded-lg border bg-card p-4", className)} aria-label={pendingLabel}>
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
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={onRetry} disabled={retrying}>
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

  return <>{children}</>
}
