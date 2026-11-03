import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PageHeader } from "../shell"
import { auditAtom } from "../data"

const tone: Record<string, "default" | "secondary" | "outline"> = { register: "secondary", ceiling: "default", "role.create": "outline", "role.update": "outline" }

export function AuditPage() {
  const audit = useAtomValue(auditAtom)
  return (
    <>
      <PageHeader title="Audit log" description="Every app registration, ceiling change and role write. Newest first, last 200." />
      <Card className="py-0">
        <Table>
          <TableHeader><TableRow><TableHead className="pl-4">When</TableHead><TableHead>Who</TableHead><TableHead>What</TableHead><TableHead className="pr-4">Detail</TableHead></TableRow></TableHeader>
          <TableBody>
            {AsyncResult.builder(audit)
              .onInitial(() => <TableRow><TableCell colSpan={4} className="px-4 text-muted-foreground">Loading…</TableCell></TableRow>)
              .onError((e) => <TableRow><TableCell colSpan={4} className="px-4 text-destructive">{e.message}</TableCell></TableRow>)
              .onSuccess((rows) => rows.map((r, i) => (
                <TableRow key={i}>
                  <TableCell className="pl-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">{new Date(r.at).toLocaleString()}</TableCell>
                  <TableCell className="text-sm">{r.actor}</TableCell>
                  <TableCell><Badge variant={tone[r.what] ?? "outline"}>{r.what}</Badge></TableCell>
                  <TableCell className="max-w-[40ch] truncate pr-4 font-mono text-xs text-muted-foreground" title={JSON.stringify(r.detail)}>{JSON.stringify(r.detail)}</TableCell>
                </TableRow>
              )))
              .render()}
          </TableBody>
        </Table>
      </Card>
    </>
  )
}
