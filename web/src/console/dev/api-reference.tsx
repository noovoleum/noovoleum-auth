import { useEffect, useRef } from "react"
import { cn } from "@/lib/utils"

// Scalar API reference rendered inside the app. Loads the same /scalar.js the
// standalone /docs page uses (build-copied, same origin) and mounts it into a
// host div. Scalar follows prefers-color-scheme, not the in-app theme toggle.

interface ScalarGlobal {
  createApiReference: (selectorOrElement: string, options: unknown) => {
    destroy?: () => void
  }
}

declare global {
  interface Window {
    Scalar?: ScalarGlobal
  }
}

let scalarScript: Promise<void> | null = null

function loadScalar(): Promise<void> {
  if (window.Scalar) return Promise.resolve()
  scalarScript ??= new Promise((resolve, reject) => {
    const s = document.createElement("script")
    s.src = "/scalar.js"
    s.onload = () => resolve()
    s.onerror = () => {
      scalarScript = null
      reject(new Error("scalar.js failed to load"))
    }
    document.head.appendChild(s)
  })
  return scalarScript
}

const OPTIONS = {
  theme: "default",
  layout: "modern",
  showDeveloperTools: "never",
  agent: { disabled: true },
  hideClientButton: false,
  defaultOpenAllTags: false,
  urlRouting: false, // the app owns the URL (board hash / route) — Scalar must not write fragments
  customCss: ":root{--scalar-color-accent:#0a5914;--scalar-font:'Inter Variable',system-ui,sans-serif}",
  sources: [
    { title: "noovoleum-auth", slug: "noovoleum-auth", url: "/v1/openapi.json" },
  ],
}

export function ApiReferencePage({ className }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let instance: { destroy?: () => void } | undefined
    loadScalar().then(() => {
      const host = hostRef.current
      if (cancelled || !host || !window.Scalar) return
      host.replaceChildren()
      // ponytail: Scalar's own layout sets min-height:100dvh — the mount scrolls
      // inside the bordered host instead of matching it; swap for exact-height
      // integration if Scalar grows a proper embedded sizing mode.
      const mount = document.createElement("div")
      mount.id = "scalar-embed"
      mount.style.height = "100%"
      mount.style.overflowY = "auto"
      host.appendChild(mount)
      instance = window.Scalar.createApiReference("#scalar-embed", OPTIONS) ?? undefined
    }).catch(() => {
      if (!cancelled && hostRef.current) {
        hostRef.current.replaceChildren("Failed to load the API reference — try /docs.")
      }
    })
    return () => {
      cancelled = true
      instance?.destroy?.()
      hostRef.current?.replaceChildren()
    }
  }, [])

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">API reference</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Scalar rendering of <code className="font-mono text-xs">/v1/openapi.json</code> and the Better Auth schema.
          The standalone page stays at <code className="font-mono text-xs">/docs</code>.
        </p>
      </div>
      <div ref={hostRef} className={cn("overflow-hidden rounded-lg border bg-background", className ?? "h-[calc(100vh-13rem)] min-h-[28rem]")} />
    </div>
  )
}
