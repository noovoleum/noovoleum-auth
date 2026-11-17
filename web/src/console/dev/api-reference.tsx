import { useEffect, useRef } from "react"
import { cn } from "@/lib/utils"

// Scalar API reference rendered inside the app. Loads the build-copied
// /scalar.js (same origin) and mounts it unboxed: Scalar lays out at its own
// natural height and the page scrolls normally. Scalar follows
// prefers-color-scheme, not the in-app theme toggle.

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
    { title: "Better Auth (sign-in, OAuth, orgs, roles)", slug: "better-auth", url: "/api/auth/open-api/generate-schema" },
  ],
}

export function ApiReferencePage({ className, heading = true }: { className?: string; heading?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    let instance: { destroy?: () => void } | undefined
    loadScalar().then(() => {
      const host = hostRef.current
      if (cancelled || !host || !window.Scalar) return
      host.replaceChildren()
      const mount = document.createElement("div")
      mount.id = "scalar-embed"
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
    <div className={cn(className, "h-full")}>
      {heading && (
        <div className="mb-4 px-4">
          <h2 className="text-2xl font-bold tracking-tight">API reference</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Scalar rendering of <code className="font-mono text-xs">/v1/openapi.json</code> and the Better Auth schema.
            The machine-facing documents stay at <code className="font-mono text-xs">/v1/openapi.json</code>.
          </p>
        </div>
      )}
      <div ref={hostRef} className="h-full" />
    </div>
  )
}
