// What agents ask this person to approve, for the page and for the count in the sidebar.
import { queryOptions } from "@tanstack/react-query"
import { ApiError, json } from "./directory-data"

export type ProposalStatus = "open" | "running" | "done" | "failed" | "unknown" | "not_sent" | "tool_changed" | "denied" | "expired" | "cancelled"
export type Proposal = { id: string; app: string; app_name: string; tool: string; title: string; agent: string | null; status: ProposalStatus
  kind?: "admin" | "app"; reason?: string; mcp_host?: string; reads?: boolean; critical?: boolean; irreversible?: boolean; proof?: "plain" | "window"; strong?: boolean
  facts?: { org: string; audience?: string; redirects?: string[]; registry?: string | null; app?: { app: string; name: string; original_name: string; disabled: boolean; icon: string | null; icon_hash: string | null }
    roles?: { uid: string; id: string; version: number; name: string; permissions: string[]; members?: number }[]
    people?: { id: string; member: string | null; name: string; email: string; active: boolean; roles: string[] }[]
    apps?: { app: string; name: string; icon_hash: string | null; disabled: boolean }[]; catalog?: string[]; allowed?: string[]; still_allowed?: string[]; everything?: boolean }
  created_at: string; expires_at: string; finished_at: string | null; locked: boolean; can_remember?: boolean; digest?: string; arguments?: string }

export const proposalsQuery = (user: string) => queryOptions({ queryKey: ["mcp-proposals", user], retry: false, refetchInterval: 15_000,
  queryFn: ({ signal }) => json<Proposal[]>("/v1/mcp/proposals", { signal }).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e }) })
/** Still to decide, soonest first. The server says "expired" too, but only when it is asked again. */
export const waiting = (all: readonly Proposal[]) => all.filter((p) => p.status === "open" && Date.parse(p.expires_at) > Date.now()).sort((a, b) => a.expires_at.localeCompare(b.expires_at))
