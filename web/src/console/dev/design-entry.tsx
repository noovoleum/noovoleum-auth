import "../../styles.css"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DesignSystemApp } from "./design-system/app"

const syncTheme = () => document.documentElement.classList.toggle("dark", parent.document.documentElement.classList.contains("dark"))
if (parent !== window) {
  syncTheme()
  new MutationObserver(syncTheme).observe(parent.document.documentElement, { attributes: true, attributeFilter: ["class"] })
} else {
  let dark = matchMedia("(prefers-color-scheme: dark)").matches
  try { dark = (localStorage.theme ?? (dark ? "dark" : "light")) === "dark" } catch { /* storage unavailable */ }
  document.documentElement.classList.toggle("dark", dark)
}
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } } })
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><TooltipProvider><main className="p-4"><DesignSystemApp /></main><Toaster /></TooltipProvider></QueryClientProvider>)
