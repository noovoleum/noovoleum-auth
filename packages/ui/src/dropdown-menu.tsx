import * as React from "react"
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu"
import { cn } from "./cn.js"
import { popupClass } from "./popover.js"
import { asChildProps } from "./as-child.js"

const DropdownMenu = Menu

function DropdownMenuTrigger({ asChild, children, ...props }: React.ComponentProps<typeof MenuTrigger> & { asChild?: boolean }) {
  return <MenuTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

function DropdownMenuContent({ className, sideOffset = 4, ...props }: Omit<React.ComponentProps<typeof MenuContent>, "className"> & { className?: string }) {
  return (
    <MenuContent
      sideOffset={sideOffset}
      className={cn(popupClass, "max-h-(--available-height) min-w-[8rem] overflow-x-hidden overflow-y-auto p-1", className)}
      {...props}
    />
  )
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  asChild,
  children,
  ...props
}: Omit<React.ComponentProps<typeof MenuItem>, "className"> & { className?: string; inset?: boolean; variant?: "default" | "destructive"; asChild?: boolean }) {
  return (
    <MenuItem
      data-inset={inset}
      data-variant={variant}
      destructive={variant === "destructive"}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm touch:min-h-11 touch:py-2.5 outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-[inset]:pl-8 data-[variant=destructive]:text-destructive data-[variant=destructive]:data-highlighted:bg-destructive/10 data-[variant=destructive]:data-highlighted:text-destructive dark:data-[variant=destructive]:data-highlighted:bg-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground data-[variant=destructive]:*:[svg]:text-destructive!",
        className
      )}
      {...props}
      {...asChildProps(asChild, children as React.ReactNode)}
    />
  )
}

// A heading inside the menu, not a menu item.
function DropdownMenuLabel({ className, inset, ...props }: React.ComponentProps<"div"> & { inset?: boolean }) {
  return <div data-slot="dropdown-menu-label" data-inset={inset} className={cn("px-2 py-1.5 text-sm font-medium data-[inset]:pl-8", className)} {...props} />
}

function DropdownMenuSeparator({ className, ...props }: Omit<React.ComponentProps<typeof MenuSeparator>, "className"> & { className?: string }) {
  return <MenuSeparator className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="dropdown-menu-shortcut" aria-hidden className={cn("ml-auto text-xs tracking-widest text-muted-foreground", className)} {...props} />
}

export { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuLabel, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut }
