import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PageHeader, isOrgAdmin, useMe } from "../shell"
import { auditAtom, orgAuditAtom } from "../data"
import type { AuditEntry } from "../../../../shared/api.ts"

type Row = typeof AuditEntry.Type
const tone: Record<string, "default" | "secondary" | "outline"> = { register: "secondary", ceiling: "default", "role.create": "outline", "role.update": "outline" }
const LABEL: Record<string, string> = {
  register: "App permissions registered", "app.custom_permissions": "Custom permissions changed", ceiling: "Allowed permissions changed", "role.create": "Role created", "role.update": "Role updated",
  "member.add": "Member added", "member.remove": "Member removed", "member.role": "Member role changed",
  "invitation.create": "Invitation sent", "invitation.cancel": "Invitation cancelled",
  "organization.status": "Organization status changed", "organization.rename": "Organization renamed",
  "bootstrap-owner": "First platform owner created", boot: "Server started",
}

function AuditTable({ rows }: { rows: AsyncResult.AsyncResult<readonly Row[], { readonly message: string }> }) {
  return (
    <Card className="py-0">
      <Table>
        <TableHeader><TableRow><TableHead className="pl-4">When</TableHead><TableHead>Who</TableHead><TableHead>What</TableHead><TableHead className="pr-4">Detail</TableHead></TableRow></TableHeader>
        <TableBody>
          {AsyncResult.builder(rows)
            .onInitial(() => <TableRow><TableCell colSpan={4} className="px-4 text-muted-foreground">Loading…</TableCell></TableRow>)
            .onError((e) => <TableRow><TableCell colSpan={4} className="px-4 text-destructive">{e.message}</TableCell></TableRow>)
            .onSuccess((rs) => rs.length ? rs.map((r, i) => (
              <TableRow key={i}>
                <TableCell className="pl-4 whitespace-nowrap text-xs text-muted-foreground tabular-nums">{new Date(r.at).toLocaleString()}</TableCell>
                <TableCell className="text-sm">{r.actor}</TableCell>
                <TableCell><Badge variant={tone[r.what] ?? "outline"} title={r.what}>{LABEL[r.what] ?? r.what}</Badge></TableCell>
                <TableCell className="max-w-[40ch] truncate pr-4 font-mono text-xs text-muted-foreground" title={JSON.stringify(r.detail)}>{JSON.stringify(r.detail)}</TableCell>
              </TableRow>
            )) : <TableRow><TableCell colSpan={4} className="px-4 text-muted-foreground">No changes recorded yet.</TableCell></TableRow>)
            .render()}
        </TableBody>
      </Table>
    </Card>
  )
}

export function AuditPage() {
  return <>
    <PageHeader title="Audit log" description="Every app registration, ceiling change and role write across the system. Newest first, last 200." />
    <AuditTable rows={useAtomValue(auditAtom)} />
  </>
}

export function OrgAuditPage({ orgId }: { orgId: string }) {
  const me = useMe()
  const org = me.orgs.find((o) => o.id === orgId)
  const allowed = !!me.auditRead || (!!org && isOrgAdmin(org.role))
  return <>
    <PageHeader title="Audit log" description={`Membership, invitation, role and allowed-permission changes in ${org?.name ?? "this organization"}. Newest first, last 200.`} />
    {allowed ? <OrgAuditRows orgId={orgId} /> : <p role="alert" className="text-sm">You don’t have permission to view this organization’s audit log.</p>}
  </>
}

function OrgAuditRows({ orgId }: { orgId: string }) {
  return <AuditTable rows={useAtomValue(orgAuditAtom(orgId))} />
}
