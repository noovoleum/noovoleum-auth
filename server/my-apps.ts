import { orgAccess } from "./acl.ts"
import { activeUser, type Reader } from "./db.ts"

export async function appOverview(user: string, c: Reader) {
  if (!await activeUser(user, c)) return []
  const { rows } = await c.query<{ id: string; title: string; href: string | null; icon: boolean; audience: string }>(`
    select a.app id, coalesce(a.display_name_override,a.manifest->>'display_name',a.app) title,
           a.launch_url href, a.icon_png is not null icon, a.audience
    from acl_app a join "oauthClient" cl on cl."clientId"=a.client_id and not coalesce(cl.disabled,false)
    join "oauthClientResource" l on l."clientId"=a.client_id and l."resourceId"=a.audience
    join "oauthResource" r on r.identifier=l."resourceId" and not coalesce(r.disabled,false)
    where cl."grantTypes"::jsonb ? 'authorization_code' and jsonb_array_length(coalesce(cl."redirectUris"::jsonb,'[]'))>0
    order by title,a.app`)
  if (!rows.length) return []
  const grants = await orgAccess(user, rows.map((a) => a.audience), c)
  const byApp = new Map<string, Map<string, { id: string; name: string }>>()
  for (const { id, name, permissions } of grants) for (const permission of permissions) {
    const app = permission.split(":", 1)[0]!
    if (!byApp.has(app)) byApp.set(app, new Map())
    byApp.get(app)!.set(id, { id, name })
  }
  return rows.flatMap(({ id, title, href, icon }) => {
    const organizations = byApp.get(id)
    return organizations ? [{ id, title, href, icon: icon ? `/v1/engine/apps/${id}/icon` : null,
      organizations: [...organizations.values()].sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) }] : []
  })
}
