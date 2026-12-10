import {useState, type ReactNode, useId} from "react"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { AsyncResult } from "effect/reactivity"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { toast } from "@/components/ui/toast"
import { QueryState } from "../components/query-state"
import { MailedCodePrompt, useMailedCode } from "./access"
import { metaAtom } from "../data"
import { useMe } from "../shell"
import { Code } from "../sign-in"

type SettingValue = string | number | boolean | string[]
type SecuritySetting = {
  key: string
  label: string
  type: "text" | "boolean" | "duration" | "domains" | "list"
  configured: SettingValue
  effective: SettingValue
  applies: "live" | "next-sign-in" | "restart"
  editable: boolean
  pending: boolean
  source: "database" | "environment" | "default" | "code"
  note?: string
}
type SettingsResponse = { items: SecuritySetting[]; readAt: string }
type Method = "totp" | "email"

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string, readonly body: Record<string, unknown> = {}) { super(message) }
}

const problemMessage = (status: number, code?: string) => {
  if (code === "invalid_setting_value") return "Enter up to 100 valid domain names, separated by commas — ASCII only; use the punycode (xn--) form for internationalized names. Leave the list empty to show SSO for every address."
  if (code === "invalid_setting") return "That setting cannot be edited here."
  if (code === "step_up_required") return "This needs a fresh code. Enter one from your authenticator app, or ask for an email code."
  if (code === "step_up_failed") return "That code isn’t right. Check it and try again."
  if (code === "step_up_locked") return "Too many wrong tries. Send a new code."
  if (code === "step_up_replayed") return "That authenticator code was already used. Wait for the next one."
  if (code === "step_up_email_unavailable") return "Email codes aren’t available here. Use your authenticator app."
  if (code === "step_up_send_limit") return "Too many codes sent. Wait a few seconds, then send a new code."
  if (code === "step_up_send_budget") return "Too many codes were sent to this address in 15 minutes. Try again later."
  if (status === 429) return "Too many attempts. Try again in five minutes."
  if (status === 401 || status === 403) return "You don’t have access to this action."
  if (status === 409) return "This change conflicts with current state."
  return "Could not complete the request."
}

async function request<A>(url: string, options?: RequestInit): Promise<A> {
  const res = await fetch(url, { ...options, cache: "no-store", redirect: "error", headers: { accept: "application/json", ...(options?.body ? { "content-type": "application/json" } : {}) } })
  const text = await res.text()
  let parsed: unknown = undefined
  try { parsed = text.length ? JSON.parse(text) : undefined } catch { parsed = undefined }
  if (res.ok && (parsed === undefined || parsed === null || typeof parsed !== "object"))
    throw new Error("The settings endpoint answered with something that is not JSON — check for a proxy serving HTML instead of the API.")
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { code?: string; detail?: string }
  if (!res.ok) throw new HttpError(res.status, body.code, problemMessage(res.status, body.code), body as Record<string, unknown>)
  return body as A
}

function duration(seconds: number) {
  for (const [size, unit] of [[86400, "day"], [3600, "hour"], [60, "minute"]] as const) {
    if (seconds >= size && seconds % size === 0) return `${seconds / size} ${unit}${seconds === size ? "" : "s"}`
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`
}

function valueText(value: SettingValue, type: SecuritySetting["type"]) {
  if (type === "boolean") return value === true ? "Enabled" : value === false ? "Disabled" : "Unknown"
  if (type === "duration") return typeof value === "number" ? duration(value) : "Unknown"
  if (type === "domains") return Array.isArray(value) && value.length ? value.join(", ") : "All domains"
  if (type === "list") return Array.isArray(value) && value.length ? value.join(", ") : "None"
  return String(value)
}

const appliesText = { live: "Applies live", "next-sign-in": "Applies at next sign-in", restart: "Applies after restart" } as const
/** The only live setting is SSO domain display, and it is editable only while the federation is mounted. Live but
 *  not editable means inactive: the row must not suggest anyone sees SSO or that a change is staged. */
const inactive = (setting: SecuritySetting) => setting.applies === "live" && !setting.editable
const effectiveText = (setting: SecuritySetting) =>
  inactive(setting) && Array.isArray(setting.effective) && setting.effective.length === 0 ? "None" : valueText(setting.effective, setting.type)
const appliesLabel = (setting: SecuritySetting) => inactive(setting) ? "Inactive until SSO is enabled" : appliesText[setting.applies]
const sourceText = { database: "database", environment: "environment", default: "server default", code: "this build" } as const
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
/** The server's rule: a last label URL reads as an IPv4 number (all digits, or 0x + hex) is an IP address, not a domain. */
const IP_SHAPED = /\.(?:[0-9]+|0x[0-9a-f]*)$/

/** Security-policy section of the merged System settings page (CONSOLE §2 page 10). */
export function SecuritySection() {
  return <section className="space-y-3">
    <div>
      <h2 className="text-[17px] font-semibold">Security policy</h2>
      <p className="text-sm text-muted-foreground">Configured and effective sign-in and token settings for this identity provider.</p>
    </div>
    <ProviderSettings />
  </section>
}

function ProviderSettings() {
  const [editing, setEditing] = useState<SecuritySetting>()
  const query = useQuery({
    queryKey: ["security-settings"],
    retry: false,
    queryFn: ({ signal }) => request<SettingsResponse>("/v1/engine/settings", { signal }),
  })
  // request() throws when an intermediary answers 200 with a non-JSON body (e.g. an
  // SPA fallback); a real settings payload always carries items and readAt.
  const items = query.data?.items ?? []
  const readAt = query.data?.readAt ? new Date(query.data.readAt) : undefined
  return <QueryState
    pending={query.isPending}
    pendingLabel="Loading security settings"
    error={query.isError ? query.error : null}
    errorTitle="Could not load security settings."
    onRetry={() => void query.refetch()}
  >
    {query.data && <>
    <ul aria-label="Security settings" className="divide-y rounded-lg border sm:hidden">
      {items.map((setting) => <SettingCard key={setting.key} setting={setting} onEdit={setting.key === "signin.sso_email_domains" ? () => setEditing(setting) : undefined} />)}
    </ul>
    <div className="hidden rounded-lg border sm:block">
      <Table className="table-fixed min-w-[40rem]">
        <TableHeader><TableRow>
          <TableHead className="w-[31%] whitespace-normal pl-4">Setting</TableHead>
          <TableHead className="w-[24%] whitespace-normal">Configured</TableHead>
          <TableHead className="w-[24%] whitespace-normal">Effective</TableHead>
          <TableHead className="w-[21%] whitespace-normal pr-4">When it applies</TableHead>
        </TableRow></TableHeader>
        <TableBody>{items.map((setting) => <SettingRow key={setting.key} setting={setting} onEdit={setting.key === "signin.sso_email_domains" ? () => setEditing(setting) : undefined} />)}</TableBody>
      </Table>
    </div>
    {readAt && <p className="text-sm text-muted-foreground">Read at {readAt.toLocaleString()}. Environment, default and build values are read when the server starts; database values are read for each request.</p>}
    {editing && <EditSsoDomains setting={editing} close={() => setEditing(undefined)} />}
    </>}
  </QueryState>
}

function EditControl({ setting, noteId, onEdit }: { setting: SecuritySetting; noteId: string; onEdit?: () => void }) {
  const me = useMe()
  const canManage = me.settingsManage === true
  if (!setting.editable || !onEdit) return null
  return canManage
    ? <Button size="sm" variant="outline" className="mt-3 pointer-coarse:h-11" aria-describedby={setting.note ? noteId : undefined} onClick={onEdit}>Edit domains</Button>
    : <>
        <Button size="sm" variant="outline" className="mt-3" disabled aria-describedby={`${noteId}-manage`}>Edit domains</Button>
        <p id={`${noteId}-manage`} className="mt-1 text-xs text-muted-foreground">Requires the security settings management permission.</p>
      </>
}

function SettingHeading({ setting, noteId }: { setting: SecuritySetting; noteId: string }) {
  return <>
    <div className="font-medium">{setting.label}</div>
    <div className="mt-0.5 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{setting.key}</div>
    {setting.note && <p id={noteId} className="mt-2 max-w-[34rem] text-xs leading-5 text-muted-foreground">{setting.note}</p>}
  </>
}

/** Phone layout: each setting stacks its four labelled values instead of hiding columns behind a sideways scroll. */
function SettingCard({ setting, onEdit }: { setting: SecuritySetting; onEdit?: () => void }) {
  const noteId = useId()
  const rows: [string, ReactNode][] = [
    ["Configured", valueText(setting.configured, setting.type)],
    ["Effective", <>
      {effectiveText(setting)}
      {setting.pending && <Badge variant="secondary" className="ml-2">Pending</Badge>}
    </>],
    ["Source", sourceText[setting.source]],
    ["When it applies", appliesLabel(setting)],
  ]
  return <li className="px-4 py-3">
    <SettingHeading setting={setting} noteId={noteId} />
    <dl className="mt-3 grid grid-cols-[7rem_minmax(0,1fr)] gap-y-1.5 text-sm">
      {rows.map(([name, value]) => <div key={name} className="contents">
        <dt className="text-muted-foreground">{name}</dt><dd className="[overflow-wrap:anywhere]">{value}</dd>
      </div>)}
    </dl>
    <EditControl setting={setting} noteId={noteId} onEdit={onEdit} />
  </li>
}

function SettingRow({ setting, onEdit }: { setting: SecuritySetting; onEdit?: () => void }) {
  const noteId = useId()
  return <TableRow>
    <TableCell className="whitespace-normal align-top pl-4">
      <SettingHeading setting={setting} noteId={noteId} />
      <EditControl setting={setting} noteId={noteId} onEdit={onEdit} />
    </TableCell>
    <TableCell className="whitespace-normal align-top">
      <div className="[overflow-wrap:anywhere]">{valueText(setting.configured, setting.type)}</div>
      <div className="mt-1 text-xs text-muted-foreground">Source: {sourceText[setting.source]}</div>
    </TableCell>
    <TableCell className="whitespace-normal align-top">
      <div className="[overflow-wrap:anywhere]">{effectiveText(setting)}</div>
      {setting.pending && <Badge variant="secondary" className="mt-2">Pending</Badge>}
    </TableCell>
    <TableCell className="whitespace-normal align-top pr-4 text-muted-foreground">{appliesLabel(setting)}</TableCell>
  </TableRow>
}

function EditSsoDomains({ setting, close }: { setting: SecuritySetting; close: () => void }) {
  const me = useMe()
  const meta = useAtomValue(metaAtom)
  const refreshMeta = useAtomRefresh(metaAtom)
  const cache = useQueryClient()
  const [draft, setDraft] = useState(Array.isArray(setting.configured) ? setting.configured.join(", ") : "")
  const [expected, setExpected] = useState(setting.configured)
  const [phase, setPhase] = useState<"edit" | "confirm">("edit")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const email = AsyncResult.isSuccess(meta) && meta.value.emailCode === true
  const totp = me.mfaEnabled === true && me.authenticator === true
  const methods = ([["totp", totp], ["email", email]] as const).filter(([, on]) => on).map(([m]) => m)
  const [chosen, setChosen] = useState<Method>()
  const method = chosen && methods.includes(chosen) ? chosen : methods[0]
  const mail = useMailedCode("confirm")
  const domains = () => draft.split(/[\n,]+/).map((domain) => domain.trim().toLowerCase()).filter(Boolean)
  // ASCII is checked on the raw token before any folding: a non-ASCII letter must not lowercase into an ASCII one.
  const invalid = () => /[^\x00-\x7f]/.test(draft)
    || domains().some((domain) => !DOMAIN.test(domain) || IP_SHAPED.test(domain)) || domains().length > 100
  const run = async (fallback: string, f: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError("")
    try { await f() } catch (e) {
      if (e instanceof HttpError && e.code === "setting_changed") {
        // The list changed under the editor: say so with the fresh value, keep the draft, and re-seed the
        // expectation so a deliberate retry can apply on top of it.
        const current = Array.isArray(e.body.current) ? (e.body.current as string[]).join(", ") : ""
        setExpected(Array.isArray(e.body.current) ? e.body.current as string[] : expected)
        setError(`Someone else changed this setting. It is now: ${current || "all domains"}. Your draft is unchanged — reapply it only if it is still wanted.`)
        setPhase("edit")
      } else if (e instanceof HttpError && e.status === 400 && e.code === "invalid_setting_value") {
        // Draft-correctable refusals return to the editable form with the draft intact (CONSOLE §3 lessons).
        setError(e.message)
        setPhase("edit")
      } else if (e instanceof HttpError && e.status === 400) {
        // Any other 400 is not a draft verdict: say so generically and close rather than blame the input.
        toast.error("Could not complete the request.")
        close()
        setBusy(false)
        return
      } else setError(e instanceof Error ? e.message : fallback)
      setAttempt((n) => n + 1)
    } finally { setBusy(false) }
  }
  const send = () => run("Could not send the code.", mail.send)
  // Continue asks the server first, with no proof: it runs every value, conflict and no-op check, then answers
  // step_up_required without charging an attempt. So nothing the server would refuse ever reaches the code prompt.
  const preflight = () => run("Could not check the setting.", async () => {
    try {
      const result = await request<{ unchanged?: boolean }>("/v1/engine/settings", { method: "PATCH", body: JSON.stringify({ key: setting.key, value: domains(), expected }) })
      if (result.unchanged) {
        // Someone may have saved this exact value meanwhile: refresh before saying so, so the table matches the toast.
        await cache.invalidateQueries({ queryKey: ["security-settings"] })
        refreshMeta()
        toast.success("Already up to date — nothing changed.")
        close()
      }
    } catch (e) {
      if (e instanceof HttpError && e.code === "step_up_required") { setPhase("confirm"); return }
      throw e
    }
  })
  const confirm = (code: string) => run("Could not save the setting.", async () => {
    const result = await request<{ unchanged?: boolean }>("/v1/engine/settings", { method: "PATCH", body: JSON.stringify({ key: setting.key, value: domains(), expected, method, code }) })
    await cache.invalidateQueries({ queryKey: ["security-settings"] })
    refreshMeta()
    toast.success(result.unchanged ? "Already up to date — nothing changed." : "SSO email domains updated. Applies live.")
    close()
  })
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader>
      <DialogTitle>Edit SSO email domains</DialogTitle>
      <DialogDescription>This changes which email domains see the Noovoleum SSO button. It applies live and is audited.</DialogDescription>
    </DialogHeader>
    {phase === "edit" ? <form onSubmit={(event) => {
      event.preventDefault()
      if (invalid()) { setError("Enter valid domain names such as noovoleum.example, separated by commas. IP addresses aren’t supported."); return }
      void preflight()
    }}><fieldset disabled={busy} className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="sso-domains">Email domains</Label>
        <Textarea id="sso-domains" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} aria-describedby="sso-domains-help" placeholder="noovoleum.example, nusantara.example" />
        <p id="sso-domains-help" className="text-sm text-muted-foreground">Separate domains with commas. Leave empty to show SSO for every address. Display only: this does not create or disable the SSO connection.</p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={close}>Cancel</Button>
        <Button className="pointer-coarse:h-11">Continue</Button>
      </div>
    </fieldset></form> : <form onSubmit={(event) => {
      event.preventDefault()
      confirm(String(new FormData(event.currentTarget).get("code") ?? ""))
    }}><fieldset disabled={busy} className="space-y-3">
      <h3 className="text-sm font-semibold">Confirm it’s you</h3>
      {!method ? <p className="text-sm">This change needs an authenticator code or an emailed code, and neither is available for your account.</p> : <>
        {methods.length > 1 && <ToggleGroup type="single" variant="outline" size="sm" value={method} aria-label="Confirm with"
          onValueChange={(next) => { if (next) setChosen(next as Method); setError(""); setAttempt((n) => n + 1) }}>
          <ToggleGroupItem value="totp" className="pointer-coarse:h-11">Authenticator app</ToggleGroupItem>
          <ToggleGroupItem value="email" className="pointer-coarse:h-11">Email me a code</ToggleGroupItem>
        </ToggleGroup>}
        {method === "totp" ? <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app.</p> : <MailedCodePrompt email={me.user.email} mail={mail} onSend={send} />}
        <Code key={attempt} label={method === "email" ? "Email code" : "Authenticator code"} busy={busy} onCommit={confirm} />
      </>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={() => setPhase("edit")}>Back</Button>
        <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={close}>Cancel</Button>
        {method && <Button className="pointer-coarse:h-11">{busy ? "Verifying…" : "Verify and save"}</Button>}
      </div>
    </fieldset></form>}
  </DialogContent></Dialog>
}
