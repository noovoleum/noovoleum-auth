import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertCircle, Calendar, Copy, Loader2, Plus, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { PlaygroundErrorBoundary } from "../playground-error-boundary"
import {
  Bomb, copyText, Initials, MEMBERS, Page, SkeletonRows, Spec, StatusBadge, Sub, useFakeQuery, type QueryMode,
} from "./shared"

// Query-state playground: the same four states (pending / empty / success / error)
// driven by real TanStack Query, next to the dependency-free harness for comparison,
// plus the PlaygroundErrorBoundary per-widget crash demo.

const MODES: QueryMode[] = ["success", "empty", "pending", "error"]
type Member = (typeof MEMBERS)[number]

// Mock queryFn: settles after 900ms like the members endpoint. The pending scenario
// never settles — it only ends when TanStack aborts it (refetch, key change, unmount).
function fetchMembers(mode: QueryMode, signal: AbortSignal): Promise<Member[]> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")) })
    if (mode === "pending") return
    timer = setTimeout(() => {
      if (mode === "error") reject(new Error("GET /v1/orgs/noovoleum/members → 503 Service Unavailable"))
      else resolve(mode === "empty" ? [] : MEMBERS)
    }, 900)
  })
}

function ScenarioBar({ mode, setMode, onRefetch, refetching }: {
  mode: QueryMode
  setMode: (m: QueryMode) => void
  onRefetch: () => void
  refetching?: boolean
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Sub>Scenario</Sub>
      {MODES.map((m) => (
        <Button key={m} size="sm" variant={mode === m ? "default" : "outline"} onClick={() => setMode(m)}>{m}</Button>
      ))}
      <Button size="sm" variant="ghost" onClick={onRefetch}>
        <RefreshCw className={cn("mr-2 size-3.5", refetching && "animate-spin")} /> refetch
      </Button>
    </div>
  )
}

// The four-state surface both harnesses render — identical markup, so the comparison is about data plumbing only.
function MembersStates({ pending, error, rows, onRetry, retrying }: {
  pending: boolean
  error: Error | null
  rows: readonly Member[]
  onRetry: () => void
  retrying?: boolean
}) {
  return (
    <div className="rounded-lg border">
      {pending ? (
        <SkeletonRows rows={4} />
      ) : error ? (
        <div className="p-4">
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 size-4 text-destructive" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-destructive">Could not load members</p>
                <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{error.message}</p>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
                    {retrying ? <Loader2 className="mr-2 size-3.5 animate-spin" /> : <RefreshCw className="mr-2 size-3.5" />}
                    {retrying ? "Retrying…" : "Retry"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => copyText(error.message, "Copied for support")}>
                    <Copy className="mr-2 size-3.5" /> Copy error
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-center">
          <Calendar className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">No members yet</p>
          <p className="text-xs text-muted-foreground">Invite your first member to get started.</p>
          <Button size="sm" variant="outline" className="mt-1"><Plus className="mr-2 size-3.5" /> Invite member</Button>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Org</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((m) => (
              <TableRow key={m.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Avatar className="size-7">
                      <AvatarFallback>{m.name.split(" ").map((p) => p[0]).join("")}</AvatarFallback>
                    </Avatar>
                    <div>
                      <p className="text-sm font-medium">{m.name}</p>
                      <p className="text-xs text-muted-foreground">{m.email}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell>{m.org}</TableCell>
                <TableCell><Badge variant={m.role === "member" ? "outline" : "secondary"}>{m.role}</Badge></TableCell>
                <TableCell><StatusBadge status={m.status} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}

// Live query-state chip: key + value, value colored by state.
function Fact({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px]">
      <span className="text-muted-foreground">{k}</span>
      <span className={cn("font-semibold", tone)}>{v}</span>
    </span>
  )
}

const STATE_TONE: Record<string, string> = {
  pending: "text-warning", success: "text-positive", error: "text-destructive",
  fetching: "text-primary", idle: "text-muted-foreground", paused: "text-muted-foreground",
}

function TanStackQueryDemo() {
  const [mode, setMode] = useState<QueryMode>("success")
  const q = useQuery({
    queryKey: ["ds", "members", mode],
    queryFn: ({ signal }) => fetchMembers(mode, signal),
    retryDelay: 400, // client default retry: 1 — shortened delay so the retry is visible on the board
  })
  const updated = q.dataUpdatedAt ? new Date(q.dataUpdatedAt).toLocaleTimeString("en-GB") : "—"

  return (
    <Spec level="organism" title="With TanStack Query — useQuery">
      <div className="space-y-3">
        <ScenarioBar mode={mode} setMode={setMode} onRefetch={() => void q.refetch()} refetching={q.isFetching && !q.isPending} />
        <div className="flex flex-wrap items-center gap-1.5">
          <Fact k="status" v={q.status} tone={STATE_TONE[q.status]} />
          <Fact k="fetchStatus" v={q.fetchStatus} tone={STATE_TONE[q.fetchStatus]} />
          <Fact k="failureCount" v={String(q.failureCount)} tone={q.failureCount ? "text-destructive" : undefined} />
          <Fact k="isStale" v={String(q.isStale)} />
          <Fact k="updated" v={updated} />
        </div>
        <MembersStates
          pending={q.isPending}
          error={q.error}
          rows={q.data ?? []}
          onRetry={() => void q.refetch()}
          retrying={q.isFetching}
        />
        <p className="text-xs text-muted-foreground">
          <code className="font-mono">["ds","members","{mode}"]</code> · staleTime 30s · retry 1. Flip to empty and back — success
          renders instantly from cache; error retries once before surfacing; refetch keeps rows on screen while it runs.
        </p>
      </div>
    </Spec>
  )
}

function FakeHarnessDemo() {
  const [mode, setMode] = useState<QueryMode>("success")
  const q = useFakeQuery(mode)
  return (
    <Spec level="organism" title="Without TanStack Query — useFakeQuery harness">
      <div className="space-y-3">
        <ScenarioBar mode={mode} setMode={setMode} onRefetch={q.refetch} />
        <div className="flex flex-wrap items-center gap-1.5">
          <Fact k="pending" v={String(q.pending)} tone={q.pending ? "text-warning" : undefined} />
          <Fact k="error" v={q.error ? "503" : "null"} tone={q.error ? "text-destructive" : undefined} />
          <Fact k="rows" v={String(q.rows.length)} />
          <Fact k="cache" v="none" tone="text-muted-foreground" />
        </div>
        <MembersStates pending={q.pending} error={q.error} rows={q.rows} onRetry={q.refetch} />
        <p className="text-xs text-muted-foreground">
          Hand-rolled <code className="font-mono">useState</code> + <code className="font-mono">setTimeout</code>: no cache, no retry,
          no abort — every scenario switch and refetch blanks back to the skeleton.
        </p>
      </div>
    </Spec>
  )
}

export function QueryBoundaryPage() {
  const [armed, setArmed] = useState(false)

  return (
    <Page title="Query states & error boundary" description="Every fetched surface renders one of four states. Crashes are contained per-widget by PlaygroundErrorBoundary — one broken card never takes down the page. · organism"
      composes={["useQuery", "Table", "Avatar", "Badge", "Skeleton", "Button"]}>
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-6 2xl:grid-cols-2">
          <TanStackQueryDemo />
          <FakeHarnessDemo />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <Sub>Crash boundary (per-widget)</Sub>
            <div className="mt-2 rounded-lg border p-4">
              <PlaygroundErrorBoundary name="Crash demo" onReset={() => setArmed(false)}>
                <Bomb armed={armed} />
              </PlaygroundErrorBoundary>
              <Button size="sm" variant="destructive" className="mt-3" onClick={() => setArmed(true)} disabled={armed}>
                Arm crash
              </Button>
            </div>
          </div>
          <div>
            <Sub>Route error surface</Sub>
            <div className="mt-2 rounded-lg border p-4 text-sm text-muted-foreground">
              Route-level crashes render the router's <code className="font-mono text-xs">errorComponent</code>{" "}
              with the same destructive card language. The boundary on the left is for <em>widget</em> isolation.
            </div>
          </div>
        </div>

        <div>
          <Sub>Members fixture</Sub>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {MEMBERS.map((m) => (
              <div key={m.id} className="flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm">
                <Initials name={m.name} />
                <span>{m.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">{m.role} · {m.status}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Page>
  )
}
