import { orgAccess } from "./acl.ts"
import { activeUser, type Reader } from "./db.ts"

/** The apps `user` may open, with the organizations whose roles give the access. `own`: the person's own list, which alone
 *  also says when each app was last used (`last_used`); an administrator's view of somebody else (engine.ts, user
 *  detail) and the access check for an app's icon read this without it. */
export async function appOverview(user: string, c: Reader, own = false) {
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
  const list = rows.flatMap(({ id, title, href, icon }) => {
    const organizations = byApp.get(id)
    return organizations ? [{ id, title, href, icon: icon ? `/v1/engine/apps/${id}/icon` : null,
      organizations: [...organizations.values()].sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) }] : []
  })
  if (!own || !list.length) return list
  const used = await lastUsed(user, list.map((a) => a.id), c)
  return list.map((a) => ({ ...a, last_used: used.get(a.id) ?? null }))
}

/** When `user` last used each of these apps: the newest refresh token of this person through the app's OWN client
 *  (`acl_app.client_id`). Such a row is written when a refresh token is issued or rotated (a sign-in that is granted
 *  offline access, not every sign-in or renewal), and a row may be deleted when its grant is invalidated, so the time is
 *  the newest recorded issue, not every use. Revoked and spent rows still count, as they say when it was. Rows of agents
 *  and automations belong to other clients and never count. */
export async function lastUsed(user: string, apps: readonly string[], c: Reader) {
  const used = new Map<string, string | null>()
  if (!apps.length) return used
  const { rows } = await c.query<{ app: string; at: Date | null }>(`
    select a.app, (select max(t."createdAt") from "oauthRefreshToken" t where t."userId"=$1 and t."clientId"=a.client_id) at
    from acl_app a where a.app = any($2::text[])`, [user, [...apps]])
  for (const { app, at } of rows) used.set(app, at ? at.toISOString() : null)
  return used
}
