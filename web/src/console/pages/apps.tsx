import { useId, useState, type FormEvent } from "react"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { toast } from "sonner"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PageHeader } from "../shell"
import { appsAtom, myAppsAtom } from "../data"

function LaunchUrlField({ app, launchUrl }: { app: string; launchUrl: string | null }) {
  const id = useId()
  const refreshApps = useAtomRefresh(appsAtom)
  const refreshLauncher = useAtomRefresh(myAppsAtom)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const url = String(new FormData(event.currentTarget).get("launchUrl") ?? "").trim() || null
    setSaving(true)
    setError("")
    try {
      const response = await fetch(`/v1/engine/apps/${encodeURIComponent(app)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ launch_url: url }),
      })
      if (!response.ok) {
        setError(response.status === 400 ? "Enter a valid HTTPS URL without credentials or a fragment." :
          response.status === 403 ? "You no longer have permission to edit this app." : "Could not save the URL. Try again.")
        return
      }
      refreshApps()
      refreshLauncher()
      toast.success(url ? "Launch URL saved" : "App hidden from the launcher")
    } catch {
      setError("Could not save the URL. Try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="space-y-2 border-t pt-3" onSubmit={save}>
      <Label htmlFor={id}>Launch URL</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input id={id} name="launchUrl" type="url" maxLength={2048} defaultValue={launchUrl ?? ""}
          placeholder="https://…" disabled={saving} className="min-w-0 flex-1 basis-44 pointer-coarse:h-11"
          aria-invalid={!!error} aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`} onChange={() => setError("")} />
        <Button type="submit" disabled={saving} className="pointer-coarse:h-11">{saving ? "Saving…" : "Save URL"}</Button>
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">Leave blank to hide this app from the switcher.</p>
      {error && <p id={`${id}-error`} role="alert" className="text-xs text-destructive">{error}</p>}
    </form>
  )
}

export function AppsPage() {
  const apps = useAtomValue(appsAtom)
  return (
    <>
      <PageHeader title="Registered apps" description="Apps register their permissions at deploy. Platform app managers can set where each app opens from the switcher." />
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
                {a.launchUrl !== undefined && <LaunchUrlField key={a.launchUrl ?? ""} app={a.app} launchUrl={a.launchUrl} />}
              </CardContent>
            </Card>
          )))
          .render()}
      </div>
    </>
  )
}
