import { useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { KeyRound } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { PageHeader, useMe } from "../shell"
import { metaAtom } from "../data"
import { json } from "../directory-data"
import { MailedCodePrompt, useMailedCode } from "./access"
import { Code } from "../sign-in"

type SigningKey = {
  alg: "ES256" | "RS256"
  kid: string
  not_before: string
  created_at: string
  age_seconds: number
  eligible: boolean
}
type SystemInfo = {
  image_sha: string | null
  migration_version: number | null
  checked_at: string
  keys: SigningKey[]
}
type Method = "totp" | "email"

const systemQuery = (userId: string) => ({
  queryKey: ["system", userId],
  retry: false,
  queryFn: ({ signal }: { signal: AbortSignal }) => json<SystemInfo>("/v1/engine/system", { signal }),
})

function age(seconds: number) {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? "" : "s"}`
}

function unknown(value: string | number | null) {
  return value === null ? <span className="font-medium text-foreground">Unknown</span> : value
}

function Fact({ label, value, source }: { label: string; value: ReactNode; source: string }) {
  return <div className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
    <dt className="font-medium">{label}<span className="block text-xs font-normal text-muted-foreground">{source}</span></dt>
    <dd className="text-muted-foreground [overflow-wrap:anywhere]">{value}</dd>
  </div>
}

export function SystemPage() {
  const me = useMe()
  const queryClient = useQueryClient()
  const [rotating, setRotating] = useState(false)
  const query = useQuery({ ...systemQuery(me.user.id), enabled: !!me.systemRead })
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ["system", me.user.id] }) }
  return <>
    <PageHeader title="System" description="Signing keys and the running build of this identity provider."
      actions={me.systemRead && me.systemManage && !rotating ? <Button className="pointer-coarse:h-11" onClick={() => setRotating(true)}><KeyRound aria-hidden /> Schedule key rotation</Button> : null} />
    {!me.systemRead ? <p role="alert" className="text-sm">You don’t have permission to view system state.</p> : <>
      {rotating && me.systemManage && <RotateKey close={() => setRotating(false)} refresh={refresh} />}
      {query.isPending ? <Skeleton className="h-72" aria-label="Loading system state" /> : query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        Could not load system state. <Button variant="outline" onClick={() => void query.refetch()}>Retry</Button>
      </div> : <>
        <section className="space-y-3">
          <div>
            <h2 className="text-[17px] font-semibold">Build and schema</h2>
            <p className="text-sm text-muted-foreground">Values come from the running process environment and the database. A missing value reads Unknown.</p>
          </div>
          <dl className="divide-y border-y text-sm">
            <Fact label="Image SHA" source="IMAGE_SHA, GIT_SHA or SOURCE_SHA environment" value={query.data.image_sha ? <code>{query.data.image_sha}</code> : unknown(null)} />
            <Fact label="Migration version" source="noov_schema_version table" value={unknown(query.data.migration_version)} />
            <Fact label="Checked" source="database clock" value={new Date(query.data.checked_at).toLocaleString()} />
          </dl>
        </section>
        <section className="space-y-3">
          <div>
            <h2 className="text-[17px] font-semibold">Signing keys</h2>
            <p className="text-sm text-muted-foreground">Public metadata from the signing_key and signing_key_rsa tables. Private key material never leaves the server. A newly scheduled key is published now but cannot sign until its not-before time, 24 hours later.</p>
          </div>
          <Card className="gap-0 py-0">
            <div className="hidden grid-cols-[5rem_minmax(14rem,1fr)_10rem_5rem_11rem] gap-3 border-b px-4 py-2 text-xs font-medium text-muted-foreground lg:grid">
              <span>Algorithm</span><span>Key ID</span><span>Not before</span><span>Age</span><span>Eligibility</span>
            </div>
            <ul aria-label="Signing keys" className="divide-y">
              {query.data.keys.length ? query.data.keys.map((key) => <li key={key.kid} className="grid gap-3 px-4 py-3 text-sm lg:grid-cols-[5rem_minmax(14rem,1fr)_10rem_5rem_11rem] lg:items-center">
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground lg:hidden">Algorithm</span><span className="font-medium">{key.alg}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground lg:hidden">Key ID</span><span className="block font-mono text-xs [overflow-wrap:anywhere] lg:truncate">{key.kid}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground lg:hidden">Not before</span><span className="text-xs text-muted-foreground">{new Date(key.not_before).toLocaleString()}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground lg:hidden">Age</span><span className="text-xs text-muted-foreground">{age(key.age_seconds)}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground lg:hidden">Eligibility</span><Badge variant={key.eligible ? "secondary" : "outline"}>{key.eligible ? "Eligible now" : "Published · not eligible yet"}</Badge></div>
              </li>) : <li className="px-4 py-3 text-sm text-muted-foreground">No signing keys are stored.</li>}
            </ul>
          </Card>
        </section>
      </>}
    </>}
  </>
}

function RotateKey({ close, refresh }: { close: () => void; refresh: () => Promise<unknown> }) {
  const me = useMe()
  const meta = useAtomValue(metaAtom)
  const email = AsyncResult.isSuccess(meta) && !!meta.value.emailCode
  const methods = ([["totp", !!me.mfaEnabled], ["email", email]] as const).filter(([, on]) => on).map(([m]) => m)
  const [chosen, setChosen] = useState<Method>(methods[0]!)
  const method = methods.includes(chosen) ? chosen : methods[0]
  const [alg, setAlg] = useState<"ES256" | "RS256">("ES256")
  const mail = useMailedCode("confirm")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = async (fallback: string, f: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError("")
    try { await f() } catch (e) { setError(e instanceof Error ? e.message : fallback); setAttempt((n) => n + 1) }
    finally { setBusy(false) }
  }
  const send = () => run("Could not send the code.", mail.send)
  const confirm = (code: string) => run("Could not schedule key rotation.", async () => {
    await json("/v1/engine/system/keys", { method: "POST", body: JSON.stringify({ alg, method, code }) })
    await refresh()
    close()
  })
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader>
      <DialogTitle>Schedule key rotation</DialogTitle>
      <DialogDescription>Create and publish a new signing key now. It becomes eligible for signing 24 hours later; this dialog cannot rotate a key immediately.</DialogDescription>
    </DialogHeader>
    {!method ? <p className="text-sm">Scheduling a key needs an authenticator code or an emailed code, and neither is available for your account.</p> : <form onSubmit={(event) => {
      event.preventDefault()
      confirm(String(new FormData(event.currentTarget).get("code") ?? ""))
    }}><fieldset disabled={busy} className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Key algorithm</h3>
        <ToggleGroup type="single" variant="outline" size="sm" value={alg} aria-label="Key algorithm" onValueChange={(next) => { if (next) setAlg(next as "ES256" | "RS256") }}>
          <ToggleGroupItem value="ES256" className="pointer-coarse:h-11">ES256</ToggleGroupItem>
          <ToggleGroupItem value="RS256" className="pointer-coarse:h-11">RS256</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Confirm it’s you</h3>
        {methods.length > 1 && <ToggleGroup type="single" variant="outline" size="sm" value={method} aria-label="Confirm with"
          onValueChange={(next) => { if (next) setChosen(next as Method); setError(""); setAttempt((n) => n + 1) }}>
          <ToggleGroupItem value="totp" className="pointer-coarse:h-11">Authenticator app</ToggleGroupItem>
          <ToggleGroupItem value="email" className="pointer-coarse:h-11">Email me a code</ToggleGroupItem>
        </ToggleGroup>}
        {method === "totp" ? <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app.</p> : <MailedCodePrompt email={me.user.email} mail={mail} onSend={send} />}
        <Code key={attempt} label={method === "email" ? "Email code" : "Authenticator code"} busy={busy} onCommit={confirm} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" type="button" className="pointer-coarse:h-11" onClick={close}>Cancel</Button><Button className="pointer-coarse:h-11">{busy ? "Scheduling…" : "Verify and schedule"}</Button></div>
      </div>
    </fieldset></form>}
  </DialogContent></Dialog>
}
