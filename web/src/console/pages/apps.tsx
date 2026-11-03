import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { PageHeader } from "../shell"
import { appsAtom } from "../data"

export function AppsPage() {
  const apps = useAtomValue(appsAtom)
  return (
    <>
      <PageHeader title="Registered apps" description={<>Each app registers its full permission list at deploy (<code className="font-mono">PUT /v1/apps/&#123;app&#125;</code>). Nothing here is edited by hand, and nothing needs a redeploy of noovoleum-auth.</>} />
      <div className="grid gap-4 md:grid-cols-2">
        {AsyncResult.builder(apps)
          .onInitial(() => <Card className="h-40 animate-pulse" />)
          .onError((e) => <Card><CardContent className="text-destructive">{e.message}</CardContent></Card>)
          .onSuccess((as) => as.map((a) => (
            <Card key={a.app} className="gap-3">
              <CardHeader>
                <CardTitle className="capitalize">{a.app}</CardTitle>
                <CardDescription className="font-mono text-xs">aud {a.audience}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-1">{a.permissions.map((p) => <Badge key={p} variant="secondary" className="font-mono">{p.slice(a.app.length + 1)}</Badge>)}</div>
                <p className="text-xs text-muted-foreground">Registered {new Date(a.updatedAt).toLocaleString()}</p>
              </CardContent>
            </Card>
          )))
          .render()}
      </div>
    </>
  )
}
