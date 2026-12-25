import { useState } from "react"
import { useAtomRefresh } from "@effect/atom-react"
import { Building2 } from "lucide-react"
import { Link } from "@tanstack/react-router"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { Picture } from "../components/picture"
import { CopyValue, SettingRow, SettingsCard } from "../components/setting-row"
import { meAtom } from "../data"
import { json, path } from "../directory-data"
import { isOrgAdmin, PageHeader, useMe } from "../shell"

/** How one organization appears in every Noovoleum app. Its owners and admins change the name and picture; the slug is in
 *  other people's links, so an instance admin changes that. */
export function OrgSettings({ orgId }: { orgId: string }) {
  const me = useMe(), refreshMe = useAtomRefresh(meAtom)
  const org = me.orgs.find((o) => o.id === orgId)
  const [name, setName] = useState(org?.name ?? ""), [slug, setSlug] = useState(org?.slug ?? "")
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  if (!org) return <EmptyState icon={Building2} title="You’re not in this organization" description="Its name and slug are in Instance settings."
    action={me.orgRead && <Button asChild variant="outline"><Link to="/system/organizations/$id" params={{ id: orgId }}>View organization</Link></Button>} />
  // Noovoleum's own organization is pinned: nobody renames it here, but an instance admin sets its picture.
  const canEdit = !org.pinned && isOrgAdmin(org.role), canSlug = !org.pinned && !!me.orgManage
  const renamed = name.trim() !== org.name, moved = slug !== org.slug
  const save = async () => {
    setBusy(true); setError("")
    try {
      if (canSlug) await json(path("orgs", orgId), { method: "PATCH", body: JSON.stringify({ ...(renamed && { name: name.trim() }), ...(moved && { slug }) }) })
      else await json("/api/auth/organization/update", { method: "POST", body: JSON.stringify({ organizationId: orgId, data: { name: name.trim() } }) })
      setName(name.trim())
      refreshMe()
      toast.success("Saved")
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save.") }
    finally { setBusy(false) }
  }
  return <>
    <PageHeader title="General" description="How this organization appears in every Noovoleum app." />
    <form onSubmit={(e) => { e.preventDefault(); void save() }}>
      <SettingsCard footer={(canEdit || canSlug) && <>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button className="ml-auto" disabled={busy || !name.trim() || !(renamed || moved)}>{busy ? "Saving…" : "Save changes"}</Button>
      </>}>
        <SettingRow label="Avatar" hint="Shown in Auth, cropped to a square">
          <Picture image={org.image} name={org.name} url={`${path("orgs", orgId)}/avatar`} canEdit={canEdit || !!me.orgManage} className="rounded-lg" onSaved={refreshMe} />
        </SettingRow>
        <SettingRow label="Name" htmlFor="org-name"><Input id="org-name" value={name} onChange={(e) => setName(e.target.value)} disabled={!(canEdit || canSlug)} maxLength={100} required className="max-w-sm" /></SettingRow>
        <SettingRow label="Slug" htmlFor={canSlug ? "org-slug" : undefined} hint={canSlug ? "Used in links. Links with the old slug keep working" : "Used in links. Ask Noovoleum to change it"}>
          {canSlug ? <Input id="org-slug" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} minLength={2} maxLength={63} pattern={String.raw`[a-z0-9][a-z0-9\-]{1,62}`} required autoCapitalize="none" spellCheck={false} className="max-w-sm font-mono text-sm" />
            : <CopyValue value={org.slug} label="slug" />}
        </SettingRow>
        <SettingRow label="Organization ID" hint="For support and integrations"><CopyValue value={org.id} label="organization ID" /></SettingRow>
      </SettingsCard>
    </form>
  </>
}
