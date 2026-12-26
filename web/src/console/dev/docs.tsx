import { createElement, lazy, Suspense, useLayoutEffect, useRef } from "react"
import { useNavigate } from "@tanstack/react-router"
import { PrivateBuild } from "./private-build"

// The renderer, the element map and the public documents load only when this page is opened.
const PublicDocs = lazy(() => import("./docs/public-view"))

type Props = { internal?: boolean; doc?: string }

export function DocsPage({ internal = false, doc }: Props) {
  return internal ? <InternalDocs doc={doc} /> : <Suspense fallback={<p role="status">Loading…</p>}><PublicDocs doc={doc} /></Suspense>
}

/** Internal documents are a private build behind their own permission (server/developer.ts): the page loads it through
 *  PrivateBuild and shows it as the `internal-docs` element, with the open document in the address (`?doc=`). */
function InternalDocs({ doc }: { doc?: string }) {
  const navigate = useNavigate()
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = host.current!
    const onNavigate = (e: Event) => {
      const { slug, hash } = (e as CustomEvent<{ slug: string; hash?: string }>).detail
      navigate({ to: "/dev/docs", search: { doc: slug }, hash })
    }
    el.addEventListener("docs-navigate", onNavigate)
    return () => el.removeEventListener("docs-navigate", onNavigate)
  }, [navigate])
  return <div ref={host} className="min-w-0"><PrivateBuild section="docs">{createElement("internal-docs", { doc })}</PrivateBuild></div>
}
