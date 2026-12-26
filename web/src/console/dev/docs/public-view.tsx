import { useCallback } from "react"
import { useNavigate } from "@tanstack/react-router"
import { DocsView } from "./view"
import { publicDocs } from "./public"

// The public documents at /dev/integration. Lazy-loaded by docs.tsx, so none of it is in the entry bundle.
const href = (slug: string) => `/dev/integration?doc=${slug}`
export default function PublicDocs({ doc }: { doc?: string }) {
  const navigate = useNavigate()
  const go = useCallback((slug: string, hash?: string) => navigate({ to: "/dev/integration", search: { doc: slug }, hash }), [navigate])
  return <DocsView docs={publicDocs} doc={doc} href={href} go={go} />
}
