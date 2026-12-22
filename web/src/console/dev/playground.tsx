import { createElement } from "react"
import { useQuery } from "@tanstack/react-query"

// The board ships as a separate build behind the design permission, never in the public bundle.
// Every visit re-checks access; the server also checks each asset.
const base = "/v1/developer/design/"
const failed = "Could not load the design playground."
export function DesignPlayground() {
  const query = useQuery({ queryKey: ["design-access"], staleTime: 0, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${base}index.html`, { signal, cache: "no-store" })
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "You don’t have access to the design playground." : failed)
      const script = (await res.text()).match(/\bsrc="\.\/(assets\/[\w.-]+\.js)"/)?.[1]
      if (!script) throw new Error(failed)
      // An element name can be defined once per document, so a release that lands mid-session waits for a reload.
      if (!customElements.get("design-playground")) await import(/* @vite-ignore */ base + script).catch(() => { throw new Error(failed) })
      return true
    } })
  if (query.isPending || query.isFetching) return <p role="status">Loading design playground…</p>
  if (query.isError) return <p role="alert">{query.error.message}</p>
  return createElement("design-playground")
}
