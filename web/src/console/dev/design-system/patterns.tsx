import { useState } from "react"
import { AlertCircle, Calendar, Copy, Plus, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { PlaygroundErrorBoundary } from "../playground-error-boundary"
import { Bomb, copyText, Initials, MEMBERS, Page, SkeletonRows, StatusBadge, Sub, useFakeQuery, type QueryMode } from "./shared"

// Query-state playground: pending / empty / success / error with refetch,
// plus the PlaygroundErrorBoundary per-widget crash demo.

const MODES: QueryMode[] = ["success", "empty", "pending", "error"]

export function QueryBoundaryPage() {
  const [mode, setMode] = useState<QueryMode>("success")
  const [armed, setArmed] = useState(false)
  const q = useFakeQuery(mode)

  return (
    <Page title="Query states & error boundary" description="Every fetched surface renders one of four states. Crashes are contained per-widget by PlaygroundErrorBoundary — one broken card never takes down the page.">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <Sub>Scenario</Sub>
          <div className="flex flex-wrap gap-2">
            {MODES.map((m) => (
              <Button key={m} size="sm" variant={mode === m ? "default" : "outline"} onClick={() => setMode(m)}>{m}</Button>
            ))}
            <Button size="sm" variant="ghost" onClick={q.refetch}><RefreshCw className="mr-2 size-3.5" /> refetch</Button>
          </div>
        </div>

        <div className="rounded-lg border">
          {q.pending ? (
            <SkeletonRows rows={4} />
          ) : q.error ? (
            <div className="p-4">
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                <div className="flex items-start gap-3">
                  <AlertCircle className="mt-0.5 size-4 text-destructive" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-destructive">Could not load members</p>
                    <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{q.error.message}</p>
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" variant="outline" onClick={q.refetch}><RefreshCw className="mr-2 size-3.5" /> Retry</Button>
                      <Button size="sm" variant="ghost" onClick={() => q.error && copyText(q.error.message, "Copied for support")}>
                        <Copy className="mr-2 size-3.5" /> Copy error
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : q.rows.length === 0 ? (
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
                {q.rows.map((m) => (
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

        <div className="grid gap-4 lg:grid-cols-2">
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
