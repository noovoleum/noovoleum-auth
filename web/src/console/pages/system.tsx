import { type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { KeyRound } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { EmptyState } from "@/components/ui/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, useMe } from "../shell"
import { json } from "../directory-data"

type SigningKey = {
  alg: "ES256" | "RS256"
  kid: string
  not_before: string
  created_at: string
  age_seconds?: number | null
  eligible?: boolean | null
}
type SystemInfo = {
  image_sha: string | null
  migration_version?: number | null
  checked_at: string
  keys: SigningKey[]
}

const systemQuery = (userId: string) => ({
  queryKey: ["system", userId],
  retry: false,
  queryFn: ({ signal }: { signal: AbortSignal }) => json<SystemInfo>("/v1/engine/system", { signal }),
})

function age(seconds: number | null | undefined) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return unknown(null)
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? "" : "s"}`
}

function unknown(value: string | number | null | undefined) {
  return value === null || value === undefined ? <span className="font-medium text-foreground">Unknown</span> : value
}

function when(value: string | null | undefined) {
  const date = value ? new Date(value) : undefined
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : unknown(null)
}

function Fact({ label, value, source }: { label: string; value: ReactNode; source: string }) {
  return <div className="grid gap-1 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
    <dt className="font-medium">{label}<span className="block text-xs font-normal text-muted-foreground">{source}</span></dt>
    <dd className="text-muted-foreground [overflow-wrap:anywhere]">{value}</dd>
  </div>
}

export function SystemPage() {
  const me = useMe()
  const query = useQuery({ ...systemQuery(me.user.id), enabled: !!me.systemRead })
  // While a background refresh runs, retained data may be out of date: claim no eligibility until it settles.
  const refreshing = query.isFetching || query.isPaused
  return <>
    <PageHeader title="System" description="Signing keys and the running build of this identity provider." />
    {!me.systemRead ? <p role="alert" className="text-sm">You don’t have permission to view system state.</p> : <>
      {query.isPending ? <Skeleton className="h-72" aria-label="Loading system state" /> : query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        Could not load system state. <Button variant="outline" className="pointer-coarse:h-11" onClick={() => void query.refetch()}>Retry</Button>
      </div> : <>
        <section className="space-y-3">
          <div>
            <h2 className="text-[17px] font-semibold">Build and schema</h2>
            <p className="text-sm text-muted-foreground">Values come from the running process environment and the database. A missing value reads Unknown.</p>
          </div>
          <dl className="divide-y border-y text-sm">
            <Fact label="Image SHA" source="IMAGE_SHA, GIT_SHA or SOURCE_SHA environment" value={query.data.image_sha ? <code>{query.data.image_sha}</code> : unknown(null)} />
            <Fact label="Migration version" source="noov_schema_version table" value={unknown(query.data.migration_version)} />
            <Fact label="Checked" source="database clock" value={when(query.data.checked_at)} />
          </dl>
        </section>
        <section className="space-y-3">
          <div>
            <h2 className="text-[17px] font-semibold">Signing keys</h2>
            <p className="text-sm text-muted-foreground">Public metadata from the signing_key and signing_key_rsa tables. Private key material never leaves the server. A new key is published at once but cannot sign until its not-before time.</p>
            {refreshing && <p role="status" className="text-sm text-muted-foreground">Refreshing… eligibility shows once the current read settles.</p>}
            {me.systemManage && <p className="text-sm text-muted-foreground">Signing-key rotation runs from the operator CLI: <code className="whitespace-nowrap">cli key rotate</code></p>}
          </div>
          {query.data.keys.length ? <Card className="gap-0 py-0">
            <div className="hidden grid-cols-[5rem_minmax(14rem,1fr)_10rem_5rem_11rem] gap-3 border-b px-4 py-2 text-xs font-medium text-muted-foreground xl:grid">
              <span>Algorithm</span><span>Key ID</span><span>Not before</span><span>Age</span><span>Eligibility</span>
            </div>
            <ul aria-label="Signing keys" className="divide-y">
              {query.data.keys.map((key) => <li key={key.kid} className="grid gap-3 px-4 py-3 text-sm xl:grid-cols-[5rem_minmax(14rem,1fr)_10rem_5rem_11rem] xl:items-center">
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Algorithm</span><span className="font-medium">{key.alg}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Key ID</span><span className="block font-mono text-xs [overflow-wrap:anywhere] xl:truncate">{key.kid}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Not before</span><span className="text-xs text-muted-foreground">{when(key.not_before)}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Age</span><span className="text-xs text-muted-foreground">{age(key.age_seconds)}</span></div>
                <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Eligibility</span>{refreshing ? <span className="text-muted-foreground">Checking…</span> : key.eligible === true ? <Badge variant="secondary">Eligible now</Badge> : key.eligible === false ? <Badge variant="outline">Published · not eligible yet</Badge> : unknown(null)}</div>
              </li>)}
            </ul>
          </Card> : <EmptyState
            headingLevel={3}
            icon={KeyRound}
            title="No signing keys stored"
            description={me.systemManage
              ? "Tokens cannot be signed until an operator provisions a signing key from the CLI (cli key rotate)."
              : "Tokens cannot be signed until a platform operator provisions a signing key."}
            action={<Button variant="outline" className="pointer-coarse:h-11" disabled={refreshing} onClick={() => void query.refetch()}>{refreshing ? "Refreshing…" : "Refresh"}</Button>}
          />}
        </section>
      </>}
    </>}
  </>
}
