import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Effect } from "effect"
import { toast } from "@/components/ui/toast"
import { Card } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, useMe } from "../shell"
import { ba, orgAtom, rolesAtom } from "../data"

export function Members({ orgId }: { orgId: string }) {
  const me = useMe()
  const org = useAtomValue(orgAtom(orgId))
  const roles = useAtomValue(rolesAtom(orgId))
  const refresh = useAtomRefresh(orgAtom(orgId))
  const myRole = me.orgs.find((o) => o.id === orgId)?.role ?? ""
  const canEdit = me.user.platformAdmin || /owner|admin/.test(myRole)
  const roleNames = ["owner", "admin", "member", ...(AsyncResult.isSuccess(roles) ? roles.value.map((r) => r.role) : [])]

  const setRole = (memberId: string, role: string) =>
    Effect.runPromise(ba("/organization/update-member-role", { organizationId: orgId, memberId, role }))
      .then(() => { toast.success(`Role changed to ${role}. Applies at the member's next token refresh (≤ 5 min).`); refresh() })
      .catch((e: { message: string }) => toast.error(e.message))

  return (
    <>
      <PageHeader title="Members" description={`Manage who can access ${me.orgs.find((o) => o.id === orgId)?.name ?? "this organization"}.`} />
      {myRole && <p className="text-sm text-muted-foreground">Your organization role: <span className="capitalize">{myRole.split(",").map((role) => role.trim().replaceAll("_", " ")).map((role) => role.charAt(0).toUpperCase() + role.slice(1)).join(", ")}</span></p>}
      <Card className="py-0">
        <Table>
          <TableHeader>
            <TableRow><TableHead className="pl-4">Member</TableHead><TableHead>Role</TableHead><TableHead className="pr-4 text-right">Since</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {AsyncResult.builder(org)
              .onInitial(() => [0, 1, 2].map((i) => <TableRow key={i}><TableCell colSpan={3} className="px-4"><Skeleton className="h-8 w-full" /></TableCell></TableRow>))
              .onError((e) => <TableRow><TableCell colSpan={3} className="px-4 text-destructive">{e.message}</TableCell></TableRow>)
              .onSuccess((o) => o.members.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-8"><AvatarFallback className="bg-accent text-xs text-accent-foreground">{m.user.name.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>
                      <div><div className="font-medium">{m.user.name}</div><div className="text-xs text-muted-foreground">{m.user.email}</div></div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Select value={m.role} onValueChange={(v) => setRole(m.id, v)} disabled={!canEdit || m.user.id === me.user.id}>
                      <SelectTrigger className="w-44" aria-label={`Role of ${m.user.email}`}><SelectValue /></SelectTrigger>
                      <SelectContent>{roleNames.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="pr-4 text-right text-sm text-muted-foreground tabular-nums">{new Date(m.createdAt).toLocaleDateString()}</TableCell>
                </TableRow>
              )))
              .render()}
          </TableBody>
        </Table>
      </Card>
    </>
  )
}
