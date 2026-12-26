import * as React from "react"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger as SdkCollapsibleTrigger } from "@ui-sdk/react/collapsible"
import { asChildProps } from "./as-child.js"

function CollapsibleTrigger({ asChild, children, ...props }: React.ComponentProps<typeof SdkCollapsibleTrigger> & { asChild?: boolean }) {
  return <SdkCollapsibleTrigger {...props} {...asChildProps(asChild, children as React.ReactNode)} />
}

const CollapsibleContent = CollapsiblePanel

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
