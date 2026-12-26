import { useEffect, useRef } from "react"
import { cn } from "@noovoleum/ui"
import { apiDocuments, buildApiReference } from "./api-reference-document"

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
  hideClientButton: true,
  hideTestRequestButton: true, // Scalar applies this to the whole document, including the draft.
  documentDownloadType: "none", // Link to the original contracts instead of downloading the display document.
  defaultOpenFirstTag: false,
  defaultOpenAllTags: false,
  urlRouting: false, // the app owns the URL (board hash / route) — Scalar must not write fragments
  customCss: ":root{--scalar-color-accent:#0a5914;--scalar-font:'Inter Variable',system-ui,sans-serif}",
}

export function ApiReferencePage({ className, heading = true }: { className?: string; heading?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const controller = new AbortController()
    let instance: { destroy?: () => void } | undefined
    const getDocument = async (url: string) => {
      const response = await fetch(url, { signal: controller.signal })
      if (!response.ok) throw new Error(`Couldn't load ${url}`)
      return response.json()
    }
    Promise.all([
      loadScalar(), getDocument(apiDocuments.auth), getDocument(apiDocuments.betterAuth), getDocument(apiDocuments.approvals),
    ]).then(([, auth, betterAuth, approvals]) => {
      if (controller.signal.aborted) return
      if (!window.Scalar) throw new Error("Scalar unavailable")
      const content = buildApiReference(auth, betterAuth, approvals)
      const mount = document.createElement("div")
      mount.id = "scalar-embed"
      host.replaceChildren(mount)
      instance = window.Scalar.createApiReference("#scalar-embed", { ...OPTIONS, content }) ?? undefined
    }).catch(() => {
      if (controller.signal.aborted) return
      host.replaceChildren("Couldn't load the combined API reference. Open a source document: ")
      for (const [title, href] of [["Noovoleum Auth", apiDocuments.auth], ["Better Auth", apiDocuments.betterAuth], ["Approvals draft", apiDocuments.approvals]] as const) {
        const link = document.createElement("a")
        link.href = href
        link.textContent = title
        link.className = "mr-4 underline"
        host.append(link)
      }
    })
    return () => {
      controller.abort()
      instance?.destroy?.()
      host.replaceChildren()
    }
  }, [])

  return (
    <div className={cn(className, "h-full")}>
      {heading && (
        <div className="mb-4 px-4">
          <h2 className="text-2xl font-bold tracking-tight">API reference</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Browse and search Noovoleum Auth, Better Auth, and the approvals draft in one reference.
          </p>
        </div>
      )}
      <div ref={hostRef} className="h-full" />
    </div>
  )
}
