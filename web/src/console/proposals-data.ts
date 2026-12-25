// What agents ask this person to approve, for the page and for the count in the sidebar.
import { queryOptions } from "@tanstack/react-query"
import { ApiError, json } from "./directory-data"

export type ProposalStatus = "open" | "running" | "done" | "failed" | "unknown" | "not_sent" | "tool_changed" | "denied" | "expired" | "cancelled"
export type Proposal = { id: string; app: string; app_name: string; tool: string; title: string; agent: string | null; status: ProposalStatus
  created_at: string; expires_at: string; finished_at: string | null; locked: boolean; can_remember?: boolean; digest?: string; arguments?: string }

export const proposalsQuery = (user: string) => queryOptions({ queryKey: ["mcp-proposals", user], retry: false, refetchInterval: 15_000,
  queryFn: ({ signal }) => json<Proposal[]>("/v1/mcp/proposals", { signal }).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e }) })
/** Still to decide, soonest first. The server says "expired" too, but only when it is asked again. */
export const waiting = (all: readonly Proposal[]) => all.filter((p) => p.status === "open" && Date.parse(p.expires_at) > Date.now()).sort((a, b) => a.expires_at.localeCompare(b.expires_at))
