import { useState, type ReactNode } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { KeyRound, LayoutGrid, ListChecks, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { EmptyState } from "@/components/ui/empty-state"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/components/ui/toast"
import { SettingsLayout, type SettingsSectionDef } from "../components/settings-layout"
import { QueryState } from "../components/query-state"
import { cn } from "@/lib/utils"
import { columnHeadClass } from "@/components/ui/table"
import { canOpenSection, PageHeader, SectionHeader, useMe, VERSION, versionOf } from "../shell"
import { json } from "../directory-data"
import { ConfirmUserAction } from "./access"
import { SecuritySection } from "./system-settings"
import { OverviewSection } from "./system-overview"

export type SystemSection = "overview" | "security" | "keys" | "changelog"

// Merged System settings page (CONSOLE §2 pages 1, 10 and 11): one destination
// with a section nav, deep-linkable via ?section=. Old paths redirect here.
const SECTIONS: (SettingsSectionDef & { id: SystemSection })[] = [
  { id: "overview", label: "Overview", icon: LayoutGrid },
  { id: "security", label: "Security policy", icon: ShieldCheck },
  { id: "keys", label: "Signing keys & build", icon: KeyRound },
  { id: "changelog", label: "Changelog", icon: ListChecks },
]

export function SystemSettingsPage({ section }: { section?: SystemSection }) {
  const me = useMe()
  const navigate = useNavigate()
  const allowed = SECTIONS.filter((s) => canOpenSection(me, s.id))
  // No deep link: default to the security policy section. A deep-linked section
  // without the capability is a refusal, not a silent redirect to another section.
  const requested = section
  // A refused deep link highlights nothing in the nav: no section matches the URL.
  const refused = requested !== undefined && !allowed.some((s) => s.id === requested)
  const active = refused
    ? undefined
    : requested ?? (allowed.find((s) => s.id === "security") ?? allowed[0])?.id
  const select = (id: string) => void navigate({ to: "/system/settings", search: { section: id as SystemSection } })
  return <>
    <PageHeader title="General" description="Security policy, signing keys, and runtime provenance for this identity provider." />
    {allowed.length === 0
      ? <p role="alert" className="text-sm">You don’t have permission to view any system settings.</p>
      : <SettingsLayout sections={allowed} active={active} onSelect={select}>
          {requested && !allowed.some((s) => s.id === requested)
            ? <p role="alert" className="text-sm">You don’t have permission to view this section.</p>
            : <>{active === "overview" && <OverviewSection />}{active === "security" && <SecuritySection />}{active === "keys" && <KeysSection />}{active === "changelog" && <ChangelogSection />}</>}
        </SettingsLayout>}
  </>
}

type SigningKey = {
  alg: "ES256" | "RS256"
  kid: string
  not_before: string
  created_at: string
  age_seconds?: number | null
  eligible?: boolean | null
}
type RotationRequest = {
  id: string
  requester: string
  alg: "ES256" | "RS256"
  created_at: string
  state: "pending" | "done" | "failed"
  done_at: string | null
  failed_at: string | null
  error: string | null
  kid: string | null
}
type SystemInfo = {
  image_sha: string | null
  migration_version?: number | null
  checked_at: string
  keys: SigningKey[]
  rotation_requests?: RotationRequest[]
  changelog?: Release[]
}
type Release = { at: string; kind: "new" | "fixed" | "changed" | "internal"; title: string; pr: number | null; url: string | null }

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
  return <div className="grid gap-1 px-4 py-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
    <dt className="font-medium">{label}<span className="block text-xs font-normal text-muted-foreground">{source}</span></dt>
    <dd className="text-muted-foreground [overflow-wrap:anywhere]">{value}</dd>
  </div>
}

/** Signing-keys & build section of the merged System settings page (CONSOLE §2 page 11). */
function KeysSection() {
  const me = useMe()
  const cache = useQueryClient()
  const [requestAlg, setRequestAlg] = useState<"ES256" | "RS256">("ES256")
  const [requesting, setRequesting] = useState<"ES256" | "RS256" | null>(null)
  const query = useQuery({ ...systemQuery(me.user.id), enabled: !!me.systemRead })
  const refreshSystem = () => cache.invalidateQueries({ queryKey: ["system", me.user.id] })
  // While a background refresh runs, retained data may be out of date: claim no eligibility until it settles.
  const refreshing = query.isFetching || query.isPaused
  return <section className="space-y-3">
    <SectionHeader title={<>Signing keys &amp; build</>} description="The running build of this identity provider and the keys that sign its tokens." />
    <QueryState
      pending={query.isPending}
      pendingLabel="Loading system state"
      error={query.isError ? query.error : null}
      errorTitle="Could not load system state."
      onRetry={() => void query.refetch()}
    >
      {query.data && <>
        <section className="space-y-3 pt-2">
          <SectionHeader level={3} title="Build and schema" description="Values come from the running process environment and the database. A missing value reads Unknown." />
          <dl className="divide-y rounded-lg border bg-card text-sm">
            <Fact label="Image SHA" source="IMAGE_SHA, GIT_SHA or SOURCE_SHA environment" value={query.data.image_sha ? <code>{query.data.image_sha}</code> : unknown(null)} />
            <Fact label="Migration version" source="noov_schema_version table" value={unknown(query.data.migration_version)} />
            <Fact label="Checked" source="database clock" value={when(query.data.checked_at)} />
          </dl>
        </section>
        <section className="space-y-3">
          <SectionHeader level={3} title="Signing keys" description="Public metadata from the signing_key and signing_key_rsa tables. Private key material never leaves the server. A new key is published at once but cannot sign until its not-before time." />
          {refreshing && <p role="status" className="text-sm text-muted-foreground">Refreshing… eligibility shows once the current read settles.</p>}
          <p className="text-sm text-muted-foreground">Requests wait here until an operator runs <code className="whitespace-nowrap">cli key rotate --requests</code>.</p>
          {me.systemManage && <div className="flex flex-wrap items-center gap-2">
            <Select value={requestAlg} onValueChange={(value) => setRequestAlg(value as "ES256" | "RS256")}>
              <SelectTrigger aria-label="Requested algorithm"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="ES256">ES256</SelectItem><SelectItem value="RS256">RS256</SelectItem></SelectContent>
            </Select>
            <Button onClick={() => setRequesting(requestAlg)}>Request rotation</Button>
          </div>}
          {query.data.keys.length ? <Card className="gap-0 overflow-hidden py-0">
            <div className={cn(columnHeadClass, "hidden grid-cols-[4rem_minmax(8rem,1fr)_8rem_4rem_11rem] items-center gap-3 border-b px-4 xl:grid")}>
              <span>Algorithm</span><span>Key ID</span><span>Not before</span><span>Age</span><span>Eligibility</span>
            </div>
            <ul aria-label="Signing keys" className="divide-y">
              {query.data.keys.map((key) => <li key={key.kid} className="grid gap-3 px-4 py-3 text-sm xl:grid-cols-[4rem_minmax(8rem,1fr)_8rem_4rem_11rem] xl:items-center">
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
            description="Tokens cannot be signed until a platform operator provisions a signing key."
            action={<Button variant="outline" disabled={refreshing} onClick={() => void query.refetch()}>{refreshing ? "Refreshing…" : "Refresh"}</Button>}
          />}
          <section aria-labelledby="rotation-requests" className="space-y-3">
            <SectionHeader level={3} id="rotation-requests" title="Rotation requests" description="Newest console requests first. Pending rows have not yet been processed by the operator CLI." />
            <Card className="gap-0 overflow-hidden py-0">
              <div className={cn(columnHeadClass, "hidden grid-cols-[5rem_4rem_minmax(8rem,1fr)_8rem_minmax(8rem,1fr)] items-center gap-3 border-b px-4 xl:grid")}>
                <span>State</span><span>Algorithm</span><span>Requester</span><span>Requested</span><span>Result</span>
              </div>
              <ul aria-label="Rotation requests" className="divide-y">
                {(query.data.rotation_requests ?? []).length ? (query.data.rotation_requests ?? []).map((request) => <li key={request.id} className="grid gap-3 px-4 py-3 text-sm xl:grid-cols-[5rem_4rem_minmax(8rem,1fr)_8rem_minmax(8rem,1fr)] xl:items-center">
                  <div><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">State</span>{request.state === "pending" ? <Badge variant="outline">Pending</Badge> : request.state === "done" ? <Badge variant="secondary">Done</Badge> : <Badge variant="destructive">Failed</Badge>}</div>
                  <div><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Algorithm</span><span className="font-medium">{request.alg}</span></div>
                  <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Requester</span><span className="block font-mono text-xs [overflow-wrap:anywhere] xl:truncate">{request.requester}</span></div>
                  <div><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Requested</span><span className="text-xs text-muted-foreground">{when(request.created_at)}</span></div>
                  <div className="min-w-0"><span className="mb-0.5 block text-xs font-medium text-muted-foreground xl:hidden">Result</span><span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {request.state === "pending" ? "Waiting for operator" : request.state === "done" ? <>Key <span className="font-mono">{request.kid}</span> published {when(request.done_at)}</> : <>Failed {when(request.failed_at)}{request.error ? <> · <span className="font-mono">{request.error}</span></> : null}</>}
                  </span></div>
                </li>) : <li className="px-4 py-3 text-sm text-muted-foreground">No rotation requests.</li>}
              </ul>
            </Card>
          </section>
        </section>
      </>}
    </QueryState>
    {requesting && <ConfirmUserAction
      action={{ title: `Request ${requesting} key rotation`, url: "/v1/engine/system/key-rotation-requests", method: "POST", fields: { alg: requesting },
        description: "Create an audited request. The operator CLI publishes the key when it processes the request. The key can sign 24 hours after publication.",
        onSuccess: () => toast.success("Rotation request added") }}
      close={() => setRequesting(null)} refresh={refreshSystem} />}
  </section>
}

const KIND = { new: ["New", "default"], fixed: ["Fixed", "secondary"], changed: ["Changed", "secondary"], internal: ["Internal", "outline"] } as const

/** What each release changed, newest first. The version at the foot of the sidebar opens it. */
function ChangelogSection() {
  const me = useMe()
  const query = useQuery({ ...systemQuery(me.user.id), enabled: !!me.systemRead })
  const releases = query.data?.changelog ?? []
  return <section className="space-y-3">
    <SectionHeader title="Changelog" description="Every change merged to main is a release, newest first. Its version is the time of the merge, in UTC." />
    <QueryState
      pending={query.isPending}
      pendingLabel="Loading changelog"
      error={query.isError ? query.error : null}
      errorTitle="Could not load the changelog."
      onRetry={() => void query.refetch()}
    >
      {releases.length ? <Card className="gap-0 overflow-hidden py-0">
        <ol aria-label="Releases" className="divide-y">
          {releases.map((r) => {
            const version = versionOf(new Date(r.at))
            const [label, variant] = KIND[r.kind]
            return <li key={r.at + r.title} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[9rem_5rem_minmax(0,1fr)_auto]">
              <span className="font-mono text-xs text-muted-foreground" title={new Date(r.at).toLocaleString()}>{version}</span>
              <Badge variant={variant}>{label}</Badge>
              <span className="order-last col-span-3 min-w-0 [overflow-wrap:anywhere] first-letter:uppercase sm:order-none sm:col-span-1"><span>{r.title}</span>{version === VERSION && <Badge variant="outline" className="ml-2">This version</Badge>}</span>
              {r.url && <a href={r.url} target="_blank" rel="noreferrer" aria-label={`Pull request ${r.pr}`} className="w-fit rounded-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">#{r.pr}</a>}
            </li>
          })}
        </ol>
      </Card> : <EmptyState headingLevel={3} icon={ListChecks} title="No changelog in this build" description="Released images carry one. A development build does not." />}
    </QueryState>
  </section>
}
