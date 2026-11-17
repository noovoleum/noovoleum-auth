import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

// Shared helpers for the design-system board pages.

export function Page({ title, description, children }: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

export function Sub({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{children}</p>
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("rounded-lg border p-5", className)}>{children}</div>
}

// Swatch: click copies the CSS variable reference.
export function Swatch({ name, className }: { name: string; className: string }) {
  const copy = () => copyText(`var(--${name})`, `Copied var(--${name})`)
  return (
    <button type="button" onClick={copy}
      className="group flex w-24 flex-col items-center gap-1.5 rounded-lg p-1.5 transition-colors hover:bg-muted"
      title={`Click to copy var(--${name})`}>
      <div className={`size-12 w-full rounded-lg border border-border transition-transform group-hover:scale-105 ${className}`} />
      <span className="font-mono text-[10px] text-muted-foreground">{name}</span>
    </button>
  )
}

export function Meter({ value, className }: { value: number; className?: string }) {
  return (
    <div className="h-2 w-full rounded-full bg-muted">
      <div className={cn("h-2 rounded-full", className ?? "bg-positive")} style={{ width: `${value}%` }} />
    </div>
  )
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
    Active: "default", Connected: "default", Running: "default",
    Warning: "secondary", Pending: "secondary", Maintenance: "secondary",
    Error: "destructive", Critical: "destructive", Offline: "outline",
    Deployed: "outline",
  }
  return <Badge variant={map[status] ?? "outline"}>{status}</Badge>
}

// Copy to the clipboard with a toast. Returns false when the API is unavailable (insecure context).
export function copyText(text: string, successMessage: string): boolean {
  if (!navigator.clipboard?.writeText) {
    toast.error("Clipboard unavailable")
    return false
  }
  navigator.clipboard.writeText(text).then(
    () => toast.success(successMessage),
    () => toast.error("Clipboard unavailable"),
  )
  return true
}

// ---------- fake query harness (query-state demo without the runtime dep) ----------

export type QueryMode = "success" | "empty" | "error" | "pending"

export const MEMBERS = [
  { id: "usr_01", name: "Raisal Wardana", email: "raisal@noovoleum.com", role: "owner", org: "Noovoleum", status: "Active" },
  { id: "usr_02", name: "Devi Anggraini", email: "devi@noovoleum.com", role: "admin", org: "Noovoleum", status: "Active" },
  { id: "usr_03", name: "Budi Santoso", email: "budi@agrinas.test", role: "member", org: "Agrinas", status: "Pending" },
  { id: "usr_04", name: "Sari Wulandari", email: "sari@agrinas.test", role: "member", org: "Agrinas", status: "Warning" },
]

export function useFakeQuery(mode: QueryMode) {
  const [nonce, setNonce] = useState(0)
  const [pending, setPending] = useState(true)
  useEffect(() => {
    if (mode === "pending") return // the pending scenario never settles
    setPending(true)
    const t = setTimeout(() => setPending(false), 900)
    return () => clearTimeout(t)
  }, [mode, nonce])
  const error = !pending && mode === "error"
    ? new Error("GET /v1/orgs/noovoleum/members → 503 Service Unavailable")
    : null
  return {
    pending,
    error,
    rows: !pending && !error && mode !== "empty" ? MEMBERS : [],
    refetch: () => setNonce((n) => n + 1),
  }
}

export function Bomb({ armed }: { armed: boolean }) {
  if (armed) throw new Error("Renderer exploded on purpose — boundary contained it")
  return <p className="text-sm text-muted-foreground">Rendering normally. Arm me and I throw.</p>
}

export function Initials({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("flex size-7 items-center justify-center rounded-full bg-muted text-[10px] font-medium", className)}>
      {name.split(" ").map((p) => p[0]).join("")}
    </span>
  )
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3 p-4">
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
