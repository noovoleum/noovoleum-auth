import * as React from "react"
import { SearchIcon } from "lucide-react"
import {
  Command as SdkCommand,
  CommandEmpty as SdkCommandEmpty,
  CommandGroup as SdkCommandGroup,
  CommandGroupLabel,
  CommandInput as SdkCommandInput,
  CommandItem as SdkCommandItem,
  CommandList as SdkCommandList,
  CommandSeparator as SdkCommandSeparator,
} from "@ui-sdk/react/command"
import { cn } from "@/lib/utils"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

type Cls = { className?: string }

function Command({ className, autoHighlight = true, ...props }: Omit<React.ComponentProps<typeof SdkCommand>, "className"> & Cls) {
  return (
    <SdkCommand
      autoHighlight={autoHighlight}
      className={cn("flex h-full w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground", className)}
      {...props}
    />
  )
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof Dialog> & { title?: string; description?: string; className?: string; showCloseButton?: boolean }) {
  return (
    <Dialog {...props}>
      <DialogContent className={cn("overflow-hidden p-0", className)} showCloseButton={showCloseButton}>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{description}</DialogDescription>
        <Command className="**:data-[slot=command-group-label]:px-2 **:data-[slot=command-group-label]:font-medium **:data-[slot=command-group-label]:text-muted-foreground **:data-[slot=command-group]:px-2 **:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input-wrapper]:[&_svg]:size-5 **:data-[slot=command-input]:h-12 **:data-[slot=command-item]:px-2 **:data-[slot=command-item]:py-3 **:data-[slot=command-item]:[&_svg]:size-5">
          {children as React.ReactNode}
        </Command>
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({ className, ...props }: Omit<React.ComponentProps<typeof SdkCommandInput>, "className"> & Cls) {
  return (
    <div data-slot="command-input-wrapper" className="flex h-9 items-center gap-2 border-b px-3">
      <SearchIcon className="size-4 shrink-0 opacity-50" aria-hidden />
      <SdkCommandInput
        aria-label={props["aria-label"] ?? props.placeholder}
        className={cn("flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50", className)}
        {...props}
      />
    </div>
  )
}

function CommandEmpty({ className, ...props }: Omit<React.ComponentProps<typeof SdkCommandEmpty>, "className"> & Cls) {
  return <SdkCommandEmpty className={cn("py-6 text-center text-sm empty:hidden", className)} {...props} />
}

// ui-sdk wants the empty message beside the listbox, not inside it; lift it out so call sites keep the cmdk layout.
function CommandList({ className, children, ...props }: Omit<React.ComponentProps<typeof SdkCommandList>, "className"> & Cls) {
  const kids = React.Children.toArray(children as React.ReactNode)
  const isEmpty = (k: React.ReactNode) => React.isValidElement(k) && k.type === CommandEmpty
  return (
    <>
      {kids.filter(isEmpty)}
      <SdkCommandList className={cn("max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto", className)} {...props}>
        {kids.filter((k) => !isEmpty(k))}
      </SdkCommandList>
    </>
  )
}

function CommandGroup({ className, heading, children, ...props }: Omit<React.ComponentProps<typeof SdkCommandGroup>, "className"> & Cls & { heading?: React.ReactNode }) {
  return (
    <SdkCommandGroup className={cn("overflow-hidden p-1 text-foreground", className)} {...props}>
      {heading && <CommandGroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{heading}</CommandGroupLabel>}
      {children as React.ReactNode}
    </SdkCommandGroup>
  )
}

function CommandSeparator({ className, ...props }: Omit<React.ComponentProps<typeof SdkCommandSeparator>, "className"> & Cls) {
  return <SdkCommandSeparator className={cn("-mx-1 h-px bg-border", className)} {...props} />
}

// cmdk searched an item's `value`; ui-sdk searches its text and keywords, so the value joins the keywords.
function CommandItem({ className, value, keywords, ...props }: Omit<React.ComponentProps<typeof SdkCommandItem>, "className"> & Cls) {
  return (
    <SdkCommandItem
      value={value}
      keywords={value ? [value, ...(keywords ?? [])] : keywords}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="command-shortcut" aria-hidden className={cn("ml-auto text-xs tracking-widest text-muted-foreground", className)} {...props} />
}

export { Command, CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem, CommandShortcut, CommandSeparator }
