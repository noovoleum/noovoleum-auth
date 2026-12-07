import * as React from "react"
import { Progress as SdkProgress, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress"
import { cn } from "@/lib/utils"

function Progress({
  className,
  indicatorClassName,
  ...props
}: Omit<React.ComponentProps<typeof SdkProgress>, "className" | "children"> & { className?: string; indicatorClassName?: string }) {
  return (
    <SdkProgress className="w-full" {...props}>
      <ProgressTrack className={cn("relative h-2 w-full overflow-hidden rounded-full bg-muted", className)}>
        <ProgressIndicator className={cn("h-full bg-primary transition-all", indicatorClassName)} />
      </ProgressTrack>
    </SdkProgress>
  )
}

export { Progress }
