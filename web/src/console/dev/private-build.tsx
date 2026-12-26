import { createElement, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"

// A private build (`vite build --mode private-<section>`, vite.config.ts) ships behind one developer permission, never
// in the public bundle. Every visit re-checks access; the server also checks each asset.
const BUILDS = { design: { name: "design playground", tag: "design-playground" }, docs: { name: "internal docs", tag: "internal-docs" } } as const

export function PrivateBuild({ section, children }: { section: keyof typeof BUILDS; children: ReactNode }) {
  const { name, tag } = BUILDS[section]
  const failed = `Could not load the ${name}.`
  const query = useQuery({ queryKey: [`${section}-access`], staleTime: 0, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const base = `/v1/developer/${section}/`
      const res = await fetch(`${base}index.html`, { signal, cache: "no-store" })
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? `You don’t have access to the ${name}.` : failed)
      const script = (await res.text()).match(/\bsrc="\.\/(assets\/[\w.-]+\.js)"/)?.[1]
      if (!script) throw new Error(failed)
      // An element name can be defined once per document, so a release that lands mid-session waits for a reload.
      if (!customElements.get(tag)) await import(/* @vite-ignore */ base + script).catch(() => { throw new Error(failed) })
      return true
    } })
  if (query.isPending || query.isFetching) return <p role="status">Loading {name}…</p>
  if (query.isError) return <p role="alert">{query.error.message}</p>
  return children
}

export function DesignPlayground() {
  return <PrivateBuild section="design">{createElement("design-playground")}</PrivateBuild>
}
