import * as React from "react"
import { renderElement } from "@ui-sdk/react/primitive"

// Keeps the `asChild` call-site API on top of ui-sdk's `render` prop: the child becomes the rendered element.
export function asChildProps(asChild: boolean | undefined, children: React.ReactNode) {
  return asChild && React.isValidElement(children) ? { render: children as React.ReactElement } : { children }
}

// Drop-in for Radix `Slot.Root`: merges its props onto its single child element.
function SlotRoot({ children, ...props }: { children?: React.ReactNode } & Record<string, any>) {
  return React.isValidElement(children) ? renderElement("span", props, children as React.ReactElement) : null
}

export const Slot = { Root: SlotRoot }
