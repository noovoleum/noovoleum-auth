import { useQuery } from "@tanstack/react-query"

const entry = "/v1/developer/design/index.html"
export function DesignPlayground() {
  const query = useQuery({ queryKey: ["design-access"], staleTime: 0, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(entry, { signal, cache: "no-store" })
      await res.body?.cancel()
      if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "You don’t have access to the design playground." : "Could not load the design playground.")
      return true
    } })
  if (query.isPending || query.isFetching) return <p role="status">Loading design playground…</p>
  if (query.isError) return <p role="alert">{query.error.message}</p>
  return <iframe title="Design playground" src={`${entry}${location.hash}`} className="h-[calc(100dvh-10rem)] min-h-96 w-full rounded-lg border" />
}
