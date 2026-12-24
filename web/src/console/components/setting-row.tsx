import type { ReactNode } from "react"
import { Copy } from "lucide-react"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"

/** A settings page's rows in one card, with an optional foot for saving them together. */
export function SettingsCard({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return <div className="max-w-3xl rounded-lg border bg-card">
    <div className="divide-y">{children}</div>
    {footer && <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">{footer}</div>}
  </div>
}

/** One setting: what it is on the left, its value or control on the right; stacked on a phone. */
export function SettingRow({ label, hint, htmlFor, children }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const Name = htmlFor ? "label" : "div"
  return <div className="grid gap-2 px-4 py-3.5 text-sm sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-center sm:gap-6">
    <div><Name htmlFor={htmlFor} className="font-medium">{label}</Name>{hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}</div>
    <div className="flex min-w-0 flex-wrap items-center gap-3">{children}</div>
  </div>
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  return <>
    <code className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{value}</code>
    <Button type="button" variant="outline" size="sm" aria-label={`Copy ${label}`} onClick={async () => {
      try { await navigator.clipboard.writeText(value); toast.success("Copied") }
      catch { toast.error("Could not copy. Select the value and copy it manually.") }
    }}><Copy aria-hidden /> Copy</Button>
  </>
}
