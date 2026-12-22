import "../../styles.css"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Toaster } from "@/components/ui/toast"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DesignSystemApp } from "./design-system/app"

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } } })

// A custom element, so the console can show this permission-gated bundle in its own page without
// compiling it into the public one, and leaving the route unmounts it.
customElements.define("design-playground", class extends HTMLElement {
  root?: Root
  connectedCallback() {
    // The console's React root shares this document; the prefix keeps generated ids apart.
    this.root = createRoot(this, { identifierPrefix: "ds-" })
    this.root.render(<QueryClientProvider client={queryClient}><TooltipProvider><DesignSystemApp /><Toaster /></TooltipProvider></QueryClientProvider>)
  }
  disconnectedCallback() { this.root?.unmount() }
})
