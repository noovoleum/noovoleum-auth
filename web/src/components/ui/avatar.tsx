import * as React from "react"
import { Avatar as SdkAvatar, AvatarFallback as SdkAvatarFallback, AvatarImage as SdkAvatarImage } from "@ui-sdk/react/avatar"
import { cn } from "@/lib/utils"

function Avatar({
  className,
  size = "default",
  ...props
}: Omit<React.ComponentProps<typeof SdkAvatar>, "className"> & { className?: string; size?: "default" | "sm" | "lg" }) {
  return (
    <SdkAvatar
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 overflow-hidden rounded-full select-none data-[size=lg]:size-10 data-[size=sm]:size-6",
        className
      )}
      {...props}
    />
  )
}

function AvatarImage({ className, ...props }: Omit<React.ComponentProps<typeof SdkAvatarImage>, "className"> & { className?: string }) {
  return <SdkAvatarImage className={cn("aspect-square size-full", className)} {...props} />
}

function AvatarFallback({ className, ...props }: Omit<React.ComponentProps<typeof SdkAvatarFallback>, "className"> & { className?: string }) {
  return (
    <SdkAvatarFallback
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-sm text-muted-foreground group-data-[size=sm]/avatar:text-xs",
        className
      )}
      {...props}
    />
  )
}

export { Avatar, AvatarImage, AvatarFallback }
