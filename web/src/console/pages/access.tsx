import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { AppIcon } from "@noovoleum/ui"
import { cn } from "@/lib/utils"
import { ArrowUpRight, Building2, Fingerprint, LayoutGrid, Mail, Plus, SearchX, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { EmptyRow, EmptyState } from "@/components/ui/empty-state"
import { Field, FieldLabel } from "@/components/ui/field"
import { NativeSelect } from "@/components/ui/native-select"
import { toast } from "@/components/ui/toast"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { QueryState } from "../components/query-state"
import { PageHeader, SectionHeader, useAddress, useMe } from "../shell"
import { ConfirmButton } from "../confirm"
import { metaAtom } from "../data"
import { OrgAppsSection } from "./ceiling"
import { Code, passkeyCredential, passkeySupported } from "../sign-in"
import { ApiError, directoryDetailQuery, instanceRoles, json, orgRole, path, useRefreshAccess, type Detail, type Row } from "../directory-data"
import type { PersonalApp } from "../../../../shared/api.ts"

type App = typeof PersonalApp.Type

export function AccessIcon({ app, className = "size-9" }: { app: Pick<App, "id" | "icon">; className?: string }) {
  const [failed, setFailed] = useState(false)
  return app.icon && !failed ? <img src={app.icon} alt="" className={cn("shrink-0 rounded-md object-contain", className)} onError={() => setFailed(true)} />
    : <AppIcon appId={app.id} className={className} />
}

export function AppAccessList({ apps }: { apps: readonly App[] }) {
  return apps.length ? <ul aria-label="Accessible apps" className="divide-y rounded-lg border bg-card">
    {apps.map((app) => <li key={app.id} className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3">
      <AccessIcon key={app.icon ?? ""} app={app} />
      <div className="min-w-0 flex-1"><p className="text-sm font-medium [overflow-wrap:anywhere]">{app.title}</p><p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{app.organizations.map((o) => o.name).join(", ")}</p></div>
      {app.href ? <Button asChild variant="outline" size="sm"><a href={app.href} referrerPolicy="no-referrer">Open app <ArrowUpRight aria-hidden /></a></Button> : <span className="text-xs text-muted-foreground">No launch link</span>}
    </li>)}
  </ul> : <EmptyRow>No accessible apps.</EmptyRow>
}
export function MyApps() {
  const me = useMe()
  const [search, setSearch] = useState("")
  const query = useQuery({ queryKey: ["app-overview", me.user.id], queryFn: ({signal}) => json<App[]>("/v1/me/apps/overview", {signal}), staleTime: 0 })
  const needle = search.trim().toLowerCase()
  const filtered = query.data?.filter((a) => `${a.title} ${a.id}`.toLowerCase().includes(needle)) ?? []
  const firstOrg = me.orgs[0]
  return <><PageHeader title="My apps" description="Applications you can access across your organizations." />
    <Input type="search" aria-label="Search my apps" placeholder="Search apps" maxLength={100} value={search} onChange={(e) => setSearch(e.target.value)} className="sm:max-w-xs" />
    <QueryState pending={query.isPending} pendingLabel="Loading apps" error={query.error} errorTitle="Could not load your apps" onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {filtered.length ? <AppAccessList apps={filtered} />
      : query.data?.length ? <EmptyState
          tone="no-results"
          icon={SearchX}
          title="No matching apps"
          description={`No accessible app matches “${search.trim()}” — clear the search to see all of your apps.`}
          action={<Button variant="outline" onClick={() => setSearch("")}>Clear search</Button>}
        />
      : <EmptyState
          icon={LayoutGrid}
          title="No accessible apps yet"
          description="Apps you can open appear here once your role in an organization includes app permissions."
          action={firstOrg
            ? <Button asChild variant="outline"><Link to="/orgs/$orgId/overview" params={{ orgId: firstOrg.slug }}>View organization</Link></Button>
            : me.appManage
              ? <Button asChild><Link to="/applications/register" search={{ q: "" }}><Plus aria-hidden />Register application</Link></Button>
              : <Button asChild variant="outline"><Link to="/account/security">Account settings</Link></Button>}
        />}
    </QueryState>
  </>
}
type Draft = { email: string; name: string }
function AddUserDialog({ close, review, draft, error }: { close: () => void; review: (draft: Draft) => void; draft?: Draft; error?: string }) {
  return <Dialog open onOpenChange={(open) => { if (!open) close() }}><DialogContent>
    <DialogHeader><DialogTitle>Add user</DialogTitle><DialogDescription>Create a passwordless account. The person signs in with a code emailed to this address.</DialogDescription></DialogHeader>
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget, fields = new FormData(form), name = form.elements.namedItem("name") as HTMLInputElement
      const draft = { email: String(fields.get("email") ?? "").trim().toLowerCase(), name: String(fields.get("name") ?? "").trim() }
      // The server refuses a blank or control-character name; catch it here, while the draft is still editable.
      name.setCustomValidity(!draft.name || /[\u0000-\u001f\u007f]/.test(draft.name) ? "Enter a name." : "")
      if (!form.reportValidity()) return
      review(draft)
    }}>
      <Field><FieldLabel>Email</FieldLabel><Input name="email" type="email" required maxLength={254} autoComplete="off" autoFocus defaultValue={draft?.email} /></Field>
      <Field><FieldLabel>Name</FieldLabel><Input name="name" required maxLength={120} autoComplete="off" defaultValue={draft?.name} onInput={(e) => e.currentTarget.setCustomValidity("")} /></Field>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter><Button variant="outline" type="button" onClick={close}>Cancel</Button><Button>Continue</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
}

export function Directory({ kind }: { kind: "orgs" | "users" }) {
  const me = useMe()
  const navigate = useNavigate(), cache = useQueryClient()
  const org = kind==="orgs", title = org ? "Organizations" : "Users"
  const [q,setQ] = useState(""), [after,setAfter] = useState("")
  const [creating,setCreating] = useState(false), [adding,setAdding] = useState<false | { draft?: Draft; error?: string }>(false)
  const [showDeleted,setShowDeleted] = useState(false)
  const [action,setAction] = useState<UserAction>()
  const canRead = org ? me.orgRead : me.userRead
  // Known on, known off, or not known yet (loading, refreshing, failed, field missing): only a settled, explicit
  // value counts; anything else keeps Add user disabled without claiming email sign-in is off (R-pr66-r3 R1).
  const meta = useAtomValue(metaAtom), settled = AsyncResult.isSuccess(meta) && !meta.waiting ? meta.value.emailCode : undefined
  const emailSignIn = settled === true, emailSignInOff = settled === false
  const query = useQuery({ queryKey: ["directory",kind,me.user.id,q,after,showDeleted], enabled: !!canRead, retry: false,
    queryFn: ({signal}) => json<{items: Row[]; next: string | null}>(`${path(kind)}?${new URLSearchParams({q,after,...(showDeleted ? {deleted:"true"} : {})})}`,{signal}) })
  const trimmed = q.trim()
  const trulyEmpty = query.isSuccess && !query.data.items.length && !trimmed && !after
  const addUserAction = (align: "end" | "center") => <div className={`flex flex-col gap-1 ${align === "end" ? "items-start sm:items-end" : "items-center"}`}>
    {emailSignInOff && <p id="add-user-off" className={`order-last text-sm text-muted-foreground ${align === "end" ? "sm:text-right" : "text-center"}`}>Adding users needs email sign-in, which is off here.</p>}
    <Button disabled={!emailSignIn} aria-describedby={emailSignInOff ? "add-user-off" : undefined} onClick={() => setAdding({})}><Plus aria-hidden />Add user</Button>
  </div>
  return <><PageHeader title={title} description={org ? "Search and manage organizations across the system." : "Find users, memberships, apps and active sessions."}
    actions={org && me.orgManage && !creating && !trulyEmpty ? <Button onClick={() => setCreating(true)}>Create organization</Button> :
      !org && me.userManage && !adding && !trulyEmpty ? addUserAction("end") : null} />
    {creating && org && me.orgManage && <OrgEdit onDone={() => setCreating(false)} />}
    {!org && adding && <AddUserDialog draft={adding.draft} error={adding.error} close={() => setAdding(false)} review={(draft) => {
      setAdding(false)
      setAction({ title: "Add user", url: path(kind), method: "POST", fields: draft,
        // R-pr66 N1: a refusal about the draft itself goes back to the editable form, draft intact.
        back: (e) => FIELD_ERRORS.includes(e.code ?? "") ? (setAdding({ draft, error: e.message }), true) : false,
        description: `Create a passwordless account for ${draft.email}. They can sign in with an email code as soon as it is created.`,
        onSuccess: ({ id }) => {
          if (!id) return
          toast.success(`${draft.email} can now sign in with an email code.`)
          if (me.userRead) void navigate({ to: "/system/users/$id", params: { id } }) // R-pr66 N2: manage alone cannot read detail
        } })
    }} />}
    {action && <ConfirmUserAction action={action} close={() => setAction(undefined)} refresh={() => cache.invalidateQueries({queryKey:["directory"]})} />}
    {!canRead ? <p role="alert">You don’t have access to this directory.</p> : <>
      <div className="flex flex-wrap items-center gap-3"><Input type="search" aria-label={`Search ${title.toLowerCase()}`} placeholder={org ? "Search name or slug" : "Search name or email"} value={q} maxLength={100} onChange={(e) => { setQ(e.target.value); setAfter("") }} className="sm:max-w-xs" />
        <Button type="button" variant="outline" aria-pressed={showDeleted} className="aria-pressed:bg-accent" onClick={() => { setShowDeleted(!showDeleted); setAfter("") }}>Show deleted</Button></div>
      <QueryState pending={query.isPending} pendingLabel={`Loading ${title.toLowerCase()}`} error={query.error} errorTitle={`Could not load ${title.toLowerCase()}`} onRetry={() => void query.refetch()} retrying={query.isFetching}>
      {query.data?.items.length ? <ul className="divide-y overflow-hidden rounded-lg border bg-card">
        {query.data.items.map((r) => <li key={r.id}><Link to={org ? "/system/organizations/$id" : "/system/users/$id"} params={{id:(org ? r.slug : r.username) ?? r.id}} className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 px-4 py-2 text-sm hover:bg-muted/50">
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{r.name} <span className="font-normal text-muted-foreground">{r.email ?? r.slug}</span></span>
          <span className="text-xs capitalize text-muted-foreground">{r.deleted_at ? "Deleted" : r.status ?? (r.suspended ? "Suspended" : "Active")}</span>
        </Link></li>)}
      </ul> : trimmed ? <EmptyState
        tone="no-results"
        icon={SearchX}
        title={org ? "No matching organizations" : "No matching users"}
        description={org
          ? `No organization matches “${trimmed}” — clear the search to see all organizations.`
          : `No user matches “${trimmed}” — clear the search to see all users.`}
        action={<Button variant="outline" onClick={() => { setQ(""); setAfter("") }}>Clear search</Button>}
      /> : after ? <EmptyState
        tone="no-results"
        icon={org ? Building2 : Users}
        title={org ? "No more organizations" : "No more users"}
        description="No entries remain on this page — return to the first page."
        action={<Button variant="outline" onClick={() => setAfter("")}>First page</Button>}
      /> : <EmptyState
        icon={org ? Building2 : Users}
        title={org ? "No organizations yet" : "No users yet"}
        description={org
          ? "Create an organization to group members, define custom roles, and scope app permissions."
          : "Add a passwordless user account so they can sign in with an emailed code and be assigned to organizations."}
        action={org
          ? (me.orgManage && !creating
              ? <Button onClick={() => setCreating(true)}><Plus aria-hidden />Create organization</Button>
              : <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>)
          : (me.userManage && !adding
              ? addUserAction("center")
              : <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "Refreshing…" : "Refresh"}</Button>)}
      />}
      </QueryState>
      <div className="flex gap-2 empty:hidden">{after && !(query.isSuccess && !query.data.items.length && !trimmed) && <Button variant="outline" onClick={() => setAfter("")}>First page</Button>}{query.data?.next && <Button variant="outline" onClick={() => setAfter(query.data!.next!)}>Next page</Button>}</div>
    </>}
  </>
}
function OrgEdit({ item, onDone }: { item?: Detail; onDone: () => void }) {
  const refresh = useRefreshAccess()
  const [busy,setBusy] = useState(false), [error,setError] = useState("")
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const fields = new FormData(event.currentTarget)
    const status = fields.get("status")
    const name = String(fields.get("name")), slug = String(fields.get("slug"))
    setBusy(true);setError("")
    try {
      await json(path("orgs",item?.id), { method: item ? "PATCH" : "POST", body: JSON.stringify(item ? {name, ...(slug !== item.slug && {slug}), ...(status && {status})} : {name,slug}) })
      await refresh()
      onDone()
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save organization.") }
    finally {setBusy(false)}
  }
  return <form onSubmit={save} className="rounded-lg border bg-card p-4">
    <fieldset disabled={busy} className="max-w-xl space-y-4">
      <Field><FieldLabel>Organization name</FieldLabel><Input name="name" required maxLength={100} defaultValue={item?.name} /></Field>
      <Field><FieldLabel>Slug</FieldLabel><Input name="slug" required minLength={2} maxLength={63} pattern={String.raw`[a-z0-9][a-z0-9\-]{1,62}`} defaultValue={item?.slug} />
        <p className="text-xs text-muted-foreground">{item ? "Used in links. Links with the old slug keep working." : "Used in links: lowercase letters, numbers and hyphens."}</p></Field>
      {item &&
        ["active","suspended"].includes(item.status ?? "") && <label className="grid gap-1.5 text-sm font-medium">Status<NativeSelect name="status" className="sm:max-w-48" defaultValue={item.status}><option value="active">Active</option><option value="suspended">Suspended</option></NativeSelect><span className="text-xs font-normal text-muted-foreground">Suspending also blocks access through descendants.</span></label>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2"><Button variant="outline" type="button" onClick={onDone}>Cancel</Button><Button>{busy ? "Saving…" : item ? "Save organization" : "Create organization"}</Button></div>
    </fieldset>
  </form>
}
function MemberActions({ org, member }: { org: string; member: NonNullable<Detail["members"]>[number] }) {
  const refresh = useRefreshAccess()
  const [error,setError] = useState("")
  return <div className="space-y-1">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground [overflow-wrap:anywhere]">{member.role.split(",").join(", ")}</span>
      <Button asChild size="sm" variant="outline"><Link to="/orgs/$orgId/members/$memberId" params={{ orgId: org, memberId: member.member_id }} aria-label={`Edit roles of ${member.name}`}>Edit roles</Link></Button>
      <ConfirmButton size="sm" variant="ghost" mode="hold" label="Remove member" description="This does not delete their account."
        onConfirm={async () => {
          setError("")
          try {
            await json(`${path("orgs",org)}/members/${encodeURIComponent(member.member_id)}`, {method:"DELETE"})
            await refresh()
          } catch (e) { setError(e instanceof Error ? e.message : "Could not remove the member.") }
        }} />
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}
export type UserAction = { title: string; url: string; method: "PATCH" | "POST"; fields?: Record<string, unknown>; description: React.ReactNode; session?: boolean
  onSuccess?: (result: { ok?: boolean; id?: string; [key: string]: unknown }) => void
  /** Takes over a refusal (returns true): the confirmation closes without showing it. */
  back?: (error: Error & { code?: string }) => boolean }
const FIELD_ERRORS = ["invalid_email", "invalid_name", "email_taken"]
/** The code that POST /v1/step-up/email-code mails to the signed-in user: to confirm one critical action, (`enroll`) to
 *  add an authenticator on an account with no password, (`passkey`) to add a passkey, or (`connect`, with the approval page's
 *  signed request) to connect an agent to the person's apps. Send, then a 30 s countdown before Resend. */
/** What a code or passkey may confirm: any critical action, or only this one connection or proposal. */
type Bound = { connect: string } | { proposal: string; digest: string; remember?: true } | { ask: { app: string; changes: AskChange[] } }
/** One setting of what needs approval, as the page showed it and as it should be (null = never chosen, an empty tool = every change). */
export type AskChange = { tool: string; from: boolean | null; to: boolean }
/** Being asked less is never confirmed with a mailed code: the server makes none for it. */
const byMail = (purpose: "confirm" | "passkey" | Bound) => typeof purpose === "string" || !("ask" in purpose || "remember" in purpose && purpose.remember)
export function useMailedCode(purpose: "confirm" | "enroll" | "passkey" | Bound) {
  const [sent, setSent] = useState(false), [wait, setWait] = useState(0), [pending, setPending] = useState(false)
  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])
  const send = async () => {
    setPending(true)
    try {
      await json("/v1/step-up/email-code", { method: "POST", ...(purpose !== "confirm" && { body: JSON.stringify(typeof purpose === "string" ? { purpose } : "connect" in purpose ? { purpose: "connect", oauth_query: purpose.connect } : { purpose: "proposal", ...purpose }) }) })
      setSent(true); setWait(30)
    } finally { setPending(false) }
  }
  return { sent, wait, pending, send }
}
/** Where the mailed code goes and how to ask for it; the same words in the step-up dialog and account settings. */
export function MailedCodePrompt({ email, mail, onSend }: { email: string; mail: ReturnType<typeof useMailedCode>; onSend: () => void }) {
  return <div className="space-y-2 text-sm">
    <p>{mail.sent ? <>We emailed a 6-digit code to <b className="font-medium text-foreground">{email}</b>.</>
      : <>We’ll email a 6-digit code to <b className="font-medium text-foreground">{email}</b>.</>} It expires in 5 minutes; three wrong tries and you’ll need a new one.</p>
    {mail.sent && mail.wait > 0 ? <span aria-live="polite" className="inline-block text-muted-foreground">Resend code in {Math.floor(mail.wait / 60)}:{String(mail.wait % 60).padStart(2, "0")}</span>
      : <Button type="button" variant="outline" size="sm" disabled={mail.pending} onClick={onSend}>{mail.sent ? "Resend code" : <><Mail aria-hidden /> Send code</>}</Button>}
  </div>
}
/** What the server takes as proof (`stepUp` in server/engine.ts): six digits, or the passkey's own answer. */
export type Proof = { method: "passkey" | "totp" | "email"; code: unknown }
const INSTEAD = { passkey: "Use passkey instead", totp: "Use authenticator OTP instead", email: "Use email OTP instead" } as const
/** "Confirm it’s you" (CONSOLE §3), the one form behind every critical action: a passkey first where the account has one,
 *  then an authenticator code, then a code mailed to the account's own address. There is no password. The proof goes to
 *  `onProof`, which sends it inside the action's own request. `attempt` empties the code boxes when it changes.
 *  `onSignedOut` takes over when asking for a passkey or a code finds no session. */
export function ConfirmIdentity({ busy, blocked = false, error, setError, attempt, onProof, onCancel, onSignedOut, submit = "Verify and confirm", destructive = false, purpose = "confirm", back, cancel = "Cancel" }: {
  busy: boolean; blocked?: boolean; error: string; setError: (error: string) => void; attempt: number; onProof: (proof: Proof) => void; onCancel: () => void; onSignedOut?: () => void
  submit?: string; destructive?: boolean; purpose?: "confirm" | "passkey" | Bound; back?: ReactNode; cancel?: string
}) {
  const me = useMe()
  const meta = useAtomValue(metaAtom)
  const on = { passkey: me.passkey === true && passkeySupported(), totp: me.mfaEnabled === true && me.authenticator !== false,
    email: byMail(purpose) && AsyncResult.isSuccess(meta) && !!meta.value.emailCode }
  const ways = (["passkey", "totp", "email"] as const).filter((w) => on[w])
  const [chosen, setChosen] = useState<Proof["method"]>()
  // The list can grow once /v1/meta answers; never keep a way that isn't available.
  const way = chosen && on[chosen] ? chosen : ways[0]
  const mail = useMailedCode(purpose)
  const [working, setWorking] = useState(false)
  // The browser's prompt outlives a render: a closed dialog or another choice cancels it, so its answer confirms nothing,
  // and what it confirms is judged by the page as it is when the answer arrives.
  const prompt = useRef<AbortController | undefined>(undefined), now = useRef({ onProof, blocked })
  now.current = { onProof, blocked }
  useEffect(() => () => prompt.current?.abort(), [])
  const failed = (e: unknown, otherwise: string) => onSignedOut && e instanceof ApiError && e.status === 401 ? onSignedOut() : setError(e instanceof Error ? e.message : otherwise)
  const askPasskey = async () => {
    const mine = prompt.current = new AbortController()
    setWorking(true); setError("")
    try {
      const options = await json<unknown>("/v1/step-up/passkey", { method: "POST", signal: mine.signal, ...(typeof purpose === "object" && !("connect" in purpose) && { body: JSON.stringify(purpose) }) })
      const code = await passkeyCredential("get", options, mine.signal).catch(() => {
        throw new Error(`No passkey was used. Try again${ways.length > 1 ? ", or use another way" : ""}.`)
      })
      if (mine.signal.aborted) return
      if (now.current.blocked) throw new Error("This page is still refreshing. Try again in a moment.")
      now.current.onProof({ method: "passkey", code })
    } catch (e) { if (!mine.signal.aborted) failed(e, "Could not use your passkey.") }
    finally { if (prompt.current === mine) setWorking(false) }
  }
  const send = async () => {
    const mine = prompt.current = new AbortController() // the send itself is not cancelled; its late answer changes nothing here
    setWorking(true); setError("")
    try { await mail.send() } catch (e) { if (!mine.signal.aborted) failed(e, "Could not send the code.") }
    finally { if (prompt.current === mine) setWorking(false) }
  }
  if (!way) return <div className="space-y-4">
    <p className="text-sm">{byMail(purpose) ? "This needs a passkey, an authenticator code or an emailed code, and none is available for your account."
      : "This needs a passkey or an authenticator app. Add one in Account › Security."}</p>
    <DialogFooter>{back}<Button variant="outline" type="button" onClick={onCancel}>{cancel}</Button></DialogFooter>
  </div>
  return <form onSubmit={(event) => {
    event.preventDefault()
    if (way !== "passkey") onProof({ method: way, code: String(new FormData(event.currentTarget).get("code") ?? "") })
  }}><fieldset disabled={busy} className="space-y-4">
    <h3 className="text-sm font-semibold">Confirm it’s you</h3>
    {blocked && <p role="status" className="text-sm text-muted-foreground">Checking the current state before you can confirm…</p>}
    {way === "passkey" ? <>
      <p className="text-sm text-muted-foreground">Use your fingerprint, face, screen lock or security key.</p>
      <Button type="button" autoFocus className="w-full" disabled={blocked || working} onClick={() => void askPasskey()}><Fingerprint aria-hidden />Use passkey</Button>
      {(working || busy) && <p role="status" className="text-sm text-muted-foreground">{busy ? "Verifying…" : "Follow the prompt from your browser or device."}</p>}
    </> : <>
      {way === "totp" ? <p className="text-sm text-muted-foreground">Enter the 6-digit code from your authenticator app.</p> : <MailedCodePrompt email={me.user.email} mail={mail} onSend={() => void send()} />}
      <Code key={`${way}-${attempt}`} label={way === "email" ? "Email code" : "Authenticator code"} busy={busy || blocked || working} onCommit={(code) => onProof({ method: way, code })} />
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <DialogFooter>{back}<Button variant="outline" type="button" onClick={onCancel}>{cancel}</Button>{way !== "passkey" && <Button variant={destructive ? "destructive" : "default"} disabled={blocked}>{busy ? "Verifying…" : submit}</Button>}</DialogFooter>
    {ways.length > 1 && <div className="flex flex-col items-center border-t pt-2">{ways.filter((w) => w !== way).map((w) =>
      <Button key={w} type="button" variant="link" size="sm" onClick={() => { prompt.current?.abort(); setWorking(false); setError(""); setChosen(w) }}>{INSTEAD[w]}</Button>)}</div>}
  </fieldset></form>
}
/** `blocked`: the caller's data is refreshing, so its authority is unknown; nothing can be confirmed until it settles. */
export function ConfirmUserAction({ action, close, refresh, refreshConflict, blocked = false }: { action: UserAction; close: () => void; refresh: () => Promise<unknown>; refreshConflict?: () => Promise<unknown>; blocked?: boolean }) {
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  const run = async (fallback: string, f: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError("")
    try { await f() } catch (e) {
      if (action.session && e instanceof ApiError) {
        const terminal = e.status === 404 ? "This session already ended"
          : e.code === "current" ? "You can’t end the session you’re using here."
          : e.code === "protected_user" ? "This session belongs to a protected user."
          : ""
        if (terminal) {
          toast.info(terminal)
          await refresh().catch(() => {})
          close()
          return
        }
        if (e.code === "session_changed") {
          await (refreshConflict?.() ?? refresh()).catch(() => {})
          setError("The affected apps changed. Review them, then try again.")
          setAttempt((n) => n + 1)
          return
        }
      }
      setError(e instanceof Error ? e.message : fallback); setAttempt((n) => n + 1)
    }
    finally { setBusy(false) }
  }
  const confirm = (proof: Proof) => blocked ? undefined : run("Could not complete the action.", async () => {
    const result = await json<{ok: boolean; failed?: number; id?: string}>(action.url,{method:action.method,body:JSON.stringify({ ...action.fields, ...proof })})
      .catch((e: Error & { code?: string }) => { if (action.back?.(e)) { close(); return null } throw e })
    if (!result) return
    await refresh()
    // The bulk session-end response reports partial failure; an action that returns its own body says nothing about `ok`.
    if (result.ok === false) setError("Some sessions could not be ended. Check the current state before retrying.")
    else { close(); action.onSuccess?.(result) }
  })
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}><DialogContent>
    <DialogHeader><DialogTitle>{action.title}</DialogTitle><DialogDescription>{action.description}</DialogDescription></DialogHeader>
    <ConfirmIdentity busy={busy} blocked={blocked} error={error} setError={setError} attempt={attempt} onProof={(proof) => void confirm(proof)} onCancel={close} />
    <Link to="/account/security" className="text-sm underline">Account settings</Link>
  </DialogContent></Dialog>
}
function ReparentOrg({ item, begin }: { item: Detail; begin: (parentId: string | null) => void }) {
  const [parent, setParent] = useState("")
  const options = useQuery({ queryKey: ["directory","orgs","reparent-options"], retry: false,
    queryFn: async ({ signal }) => {
      // Follow every page: a valid parent must be selectable however many organizations exist.
      const items: Row[] = []
      for (let after = ""; ; ) {
        const page = await json<{items: Row[]; next: string | null}>(`${path("orgs")}?${new URLSearchParams({q:"",after})}`, { signal })
        items.push(...page.items)
        if (!page.next) return { items }
        // ponytail: sequential page fetch; a searchable picker if the organization count makes it slow.
        if (page.next === after) throw new Error("cursor did not advance") // cursors are opaque: only a repeated one is a stall
        after = page.next
      }
    } })
  return <form className="space-y-3 rounded-lg border bg-card p-4" onSubmit={(event) => { event.preventDefault(); begin(parent || null) }}>
    <SectionHeader title="Re-parent organization" description="The whole descendant tree moves. Memberships do not change." />
    {options.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading organizations…</p>
      : options.isError ? <p role="alert" className="text-sm text-destructive">Could not load organizations. <Button type="button" size="sm" variant="outline" className="align-middle" onClick={() => void options.refetch()}>Retry</Button></p>
      : null}
    <label className="grid max-w-xl gap-1.5 text-sm font-medium">New parent<NativeSelect aria-label="New parent organization" value={parent} disabled={options.isPending || options.isError} onChange={(event) => setParent(event.target.value)}>
      <option value="">No parent (root)</option>
      {(options.data?.items ?? []).filter((org) => org.id !== item.id && !org.deleted_at).map((org) => <option key={org.id} value={org.id}>{org.name} · {org.slug}</option>)}
    </NativeSelect></label>
    <Button size="sm" variant="outline" disabled={options.isPending || options.isError}>Continue</Button>
  </form>
}

function StatusWord({ word }: { word?: string }) {
  const w = (word ?? "unknown").toLowerCase()
  const dot = w === "active" ? "bg-emerald-500" : w === "deleted" ? "bg-destructive" : w === "suspended" ? "bg-amber-500" : "bg-muted-foreground/60"
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />{word ?? "Unknown"}</span>
}

/** `record` is what the address says: a slug, a username or an id. */
export function DirectoryDetail({ kind,record }: {kind:"orgs"|"users"; record:string}) {
  const me = useMe(), org = kind==="orgs"
  const [editing,setEditing] = useState(false)
  const [action,setAction] = useState<UserAction>()
  const refresh = useRefreshAccess()
  const canRead = org ? me.orgRead : me.userRead
  const query = useQuery({...directoryDetailQuery(kind, me.user.id, record), enabled: !!canRead})
  const moved = useAddress(record, org ? query.data?.slug : query.data?.username)
  if (!canRead) return <p role="alert">You don’t have access to this directory.</p>
  if (moved) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>
  if (query.isPending || query.isError) return <QueryState pending={query.isPending} pendingLabel="Loading" error={query.error} errorTitle={`Could not load this ${org ? "organization" : "user"}`} onRetry={() => void query.refetch()} retrying={query.isFetching}>{null}</QueryState>
  const item=query.data, id=item.id
  const status = org ? (item.deleted_at ? "Deleted" : item.status) : (item.deleted_at ? "Deleted" : item.suspended ? "Suspended" : "Active")
  const members = org ? item.members : item.memberships
  const memberEmpty = !members?.length
  const admin = (item.memberships ?? []).flatMap((m) => instanceRoles(m.role))
  return <>
    <PageHeader title={item.name} description={<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">{org ? item.kind : item.email}{" · "}<StatusWord word={status} />{org && !item.eligible && item.status === "active" ? <span>· Access blocked by ancestry</span> : null}</span>}
      actions={org && me.orgManage && !item.pinned && !editing ? <Button variant="outline" disabled={query.fetchStatus !== "idle"} onClick={()=>setEditing(true)}>Edit organization</Button> : null} />
    {action && <ConfirmUserAction action={action} close={()=>setAction(undefined)} refresh={refresh} />}
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
      <div className="min-w-0 space-y-6">
        {editing && org && me.orgManage && <OrgEdit item={item} onDone={()=>setEditing(false)} />}
        {org && !item.deleted_at && <OrgAppsSection orgId={id} />}
        <section className="space-y-3">
          <SectionHeader title={org ? "Members" : "Memberships"} description={!memberEmpty && (item.more_members || item.more_memberships) ? "Showing the first 100." : undefined} />
          {memberEmpty
            ? <EmptyRow>{org ? "No members. People added to this organization appear here with their roles." : "No memberships. This account belongs to no organization yet."}</EmptyRow>
            : <ul className="divide-y rounded-lg border bg-card">{org ? item.members?.map((m) => <li key={m.member_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
        <span className="[overflow-wrap:anywhere]"><span className="font-medium">{m.name}</span> · <span className="text-muted-foreground">{m.email}</span></span>
        {me.orgManage && item.eligible && !item.pinned && m.id !== me.user.id && !m.role.split(",").some((r) => r === "owner" || r.toLowerCase().startsWith("platform_"))
          ? <MemberActions org={id} member={m} /> : <span className="text-muted-foreground">{orgRole(m.role) || "No organization role"}</span>}
      </li>) : item.memberships?.map((m) => <li key={m.id} className="flex flex-wrap justify-between gap-2 px-4 py-2.5 text-sm">
        {me.orgRead ? <Link to="/system/organizations/$id" params={{id:m.id}} className="underline underline-offset-4">{m.name}</Link> : <span>{m.name}</span>}
        <span className="text-muted-foreground">{orgRole(m.role) || "No organization role"}</span>
      </li>)}</ul>}
        </section>
        {org ? <section className="space-y-3"><SectionHeader title="Custom roles" />
          <div className="flex min-w-0 flex-wrap gap-1.5">{item.roles?.length ? item.roles.map((r) => <span key={r} className="min-w-0 rounded-md border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{r}</span>) : <EmptyRow className="w-full">No custom roles.</EmptyRow>}</div>
        </section> : <>
          <section className="space-y-3"><SectionHeader title="App access" /><AppAccessList apps={item.apps ?? []} /></section>
          {me.sessionRead && item.sessions && <section className="space-y-3"><SectionHeader title="Active sessions" />{item.sessions.length ? <ul className="divide-y rounded-lg border bg-card">{item.sessions.map((s)=><li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"><div><span>Started {new Date(s.created_at).toLocaleString()}</span><span className="block text-xs text-muted-foreground">Expires {new Date(s.expires_at).toLocaleString()}</span></div>
        {me.sessionRevoke && !item.protected_user && <Button size="sm" variant="outline" onClick={()=>setAction({title:`End session for ${item.name}`,url:`${path(kind,id)}/sessions/${encodeURIComponent(s.id)}`,method:"POST",description:"Ends this Auth session. Logout delivery to connected apps is not confirmed, and offline-verified tokens may work until they expire.",session:true})}>End session</Button>}</li>)}</ul> : <EmptyRow>No active sessions.</EmptyRow>}</section>}
        </>}
        {org && me.orgManage && !item.pinned && !item.deleted_at && <ReparentOrg item={item} begin={(parentId) => setAction({title:`Re-parent ${item.name}`,url:`${path(kind,id)}/reparent`,method:"POST",fields:{parent_id:parentId},description:"Moves this organization and its descendants under the chosen parent. Memberships do not change."})} />}
      </div>
      <aside className="space-y-4">
        <section className="rounded-lg border bg-card p-4">
          <SectionHeader title="Details" />
          <dl className="mt-3 space-y-2.5 text-sm">
            <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">{org ? "Type" : "Email"}</dt><dd className="min-w-0 text-right [overflow-wrap:anywhere]">{org ? item.kind : item.email}</dd></div>
            <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">Status</dt><dd><StatusWord word={status} /></dd></div>
            {org && item.parent_id && <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">Parent</dt><dd><Link to="/system/organizations/$id" params={{id:item.parent_id}} className="underline underline-offset-4">Parent organization</Link></dd></div>}
            {!org && admin.length > 0 && <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">Instance admin</dt><dd className="min-w-0 text-right [overflow-wrap:anywhere]">{admin.join(", ")}{item.instance_admin_allowed === false && " (no access: address not verified or not allowed)"}</dd></div>}
            {me.staffManage && item.protected_user && <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">Protection</dt><dd>Protected</dd></div>}
            {me.staffManage && item.developer && <div className="flex items-center justify-between gap-3"><dt className="text-muted-foreground">Developer access</dt><dd>{item.instance_admin_allowed === false ? "No access" : "Granted"}</dd></div>}
          </dl>
        </section>
        {org && me.orgManage && !item.pinned && <section className="rounded-lg border bg-card p-4">
          <SectionHeader title={item.deleted_at ? "Restore" : <span className="text-destructive">Danger zone</span>} />
          <p className="mt-1.5 text-xs text-muted-foreground">{item.deleted_at
            ? "The stored state is kept while deleted. Restore brings the organization back once its own state and ancestry allow it."
            : "Soft-deleting keeps the stored state. The organization and its descendants stop contributing access; members are not removed."}</p>
          <Button variant={item.deleted_at ? "outline" : "destructive"} className="mt-3 w-full" onClick={()=>setAction({title:`${item.deleted_at ? "Restore" : "Delete"} ${item.name}`,url:`${path(kind,id)}/${item.deleted_at ? "restore" : "delete"}`,method:"POST",description:item.deleted_at ? "Restores this organization. Its descendants become usable only when their own stored state and ancestry allow it." : "Soft-deletes this organization. Its stored status is kept, but the organization and its descendants no longer contribute access. This does not remove members."})}>{item.deleted_at ? "Restore organization" : "Delete organization"}</Button>
        </section>}
        {!org && ((me.userManage && !item.protected_user) || (me.staffManage && item.developer_editable)) && <section className="rounded-lg border bg-card p-4">
          <SectionHeader title="Actions" />
          <div className="mt-3 flex flex-col items-stretch gap-2">
            {me.userManage && !item.protected_user && <>
              {(item.suspended || me.sessionRevoke) && <Button variant="outline" onClick={()=>setAction({title:item.suspended ? `Reactivate ${item.name}` : `Suspend ${item.name}`,url:path(kind,id),method:"PATCH",fields:{suspended:!item.suspended},description:item.suspended ? "The user can sign in again. Previous sessions will not be restored." : "Blocks sign-in and ends Auth sessions. Logout delivery to connected apps is not confirmed, and offline-verified tokens may work until they expire."})}>{item.suspended ? "Reactivate user" : "Suspend user"}</Button>}
              {item.suspended && me.sessionRevoke && <Button variant="outline" onClick={()=>setAction({title:`End remaining sessions for ${item.name}`,url:path(kind,id),method:"PATCH",fields:{suspended:true},description:"Keep this user suspended and retry ending any remaining Auth sessions."})}>End remaining sessions</Button>}
              <Button variant={item.deleted_at ? "outline" : "destructive"} onClick={()=>setAction({title:`${item.deleted_at ? "Restore" : "Delete"} ${item.name}`,url:`${path(kind,id)}/${item.deleted_at ? "restore" : "delete"}`,method:"POST",description:item.deleted_at ? "Restores the account. Sessions ended by deletion are not restored." : "Soft-deletes the account and ends every Auth session in the same change. The user cannot sign in while deleted."})}>{item.deleted_at ? "Restore user" : "Delete user"}</Button>
            </>}
            {me.staffManage && item.developer_editable && <Button variant="outline" onClick={()=>setAction({title:`${item.developer ? "Remove" : "Grant"} Developer access for ${item.name}`,url:`${path(kind,id)}/developer`,method:"PATCH",fields:{enabled:!item.developer},description:"Only changes Developer access allowed for Noovoleum’s own organization. Does not grant System administration."})}>{item.developer ? "Remove Developer access" : "Grant Developer access"}</Button>}
          </div>
        </section>}
        {org && !me.orgs.some((o) => o.id === id) && <p className="text-xs text-muted-foreground">Viewing as an instance admin · not a member of this organization</p>}
        {org && me.orgs.some((o) => o.id === id) && <Link to="/orgs/$orgId/members" params={{orgId:item.slug ?? id}} className="text-sm underline underline-offset-4">Open member and role workspace</Link>}
      </aside>
    </div>
  </>
}
