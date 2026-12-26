// Admin CLI. Secrets via env only, never argv.
//   PASSWORD=... cli user <email> <name> [admin]
//   ADMIN_EMAIL=... PASSWORD=... RESOURCE=<audience> cli client <name> <redirect_uri>...   -> {"client_id","client_secret"}
//   ADMIN_EMAIL=... PASSWORD=... cli app create <app> --audience <url> [--redirect <uri>]...  -> {"app","client_id","client_secret"}
//   ADMIN_EMAIL=... PASSWORD=... cli app rotate-secret <app>   -> {"client_secret"}; old secret stays valid until `app revoke-old <app>`
//   cli org <slug> <name> <owner-email> [--platform | --parent <slug>] [--kind <kind>] | cli member <org-slug> <email> <role>
//   cli pin reset <email> [--passkeys]   (a locked PIN, or a lost device, where no code can be mailed)
//   cli ceiling <org-slug> <json> | cli role-scope <org-slug> <role> org|subtree
//   cli audit erase --user <id> | --email <addr>   (owner DB role; legal holds block erasure)
//   cli audit sink-reconciled <sink> <epoch> <first-seq> <last-seq>
//   cli key rotate [--alg ES256|RS256] [delaySeconds>=86400 | --force <n>] | cli key rotate --requests
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2"
import { getMigrations } from "better-auth/db/migration"
import { generateRandomString } from "better-auth/crypto"
import { auth, emailFrom, seedResources, sendMail } from "./auth.ts"
import { factorEmail } from "./code-email.ts"
import { asActor, pool } from "./db.ts"
import { migrate, loadCatalog, setCeiling, setPlatformOrg, requireRestrictedRole, ORG_KINDS, assertPlatformOwners, platformOrgId, roleTokens } from "./acl.ts"
import { eraseAuditPii, eraseAuditPiiByEmail, writeAudit } from "./audit-write.ts"
import { addKey, migrateKeys, origin } from "./keys.ts"
import { serveOldestKeyRotationRequest } from "./key-rotation-requests.ts"
import { hashSecret } from "./guards.ts"
import { disableMcpClientFromCLI, provisionAppFromCLI, provisionMcpClientFromCLI, setAppDirectoryFromCLI, setAppMcpUrlFromCLI } from "./engine.ts"
import { prepareInstallation, sendOwnerInvite, SetupError } from "./bootstrap-owner.ts"

const [cmd, ...a] = process.argv.slice(2)
const env = process.env
const flag = (name: string) => a.flatMap((v, i) => (v === name && a[i + 1] ? [a[i + 1]!] : []))

// CLI writes are attributed (CONSOLE §4.2) and count as platform-admin actions.
await asActor({ actor: "cli:operator", op: `cli ${cmd ?? ""}${["app", "audit", "key"].includes(cmd ?? "") ? ` ${a[0] ?? ""}` : ""}`.trim(), system: true }, async () => {
  if (cmd !== "setup-email" && cmd !== "audit" && env.RUN_MIGRATIONS !== "0") { // `cli migrate` = only this block (run as the owner/migration role, M6)
    await (await getMigrations(auth.options)).runMigrations()
    await migrate(cmd === "migrate")
    if (cmd === "migrate") await prepareInstallation()
    await migrateKeys()
    await seedResources()
  }
  await loadCatalog()
  const one = async (sql: string, v: string) => (await pool.query<{ id: string }>(sql, [v])).rows[0]?.id ?? (() => { throw new Error(`not found: ${v}`) })()
  const orgId = (slug: string) => one(`select id from organization where slug = $1`, slug)
  const userId = (email: string) => one(`select id from "user" where email = $1`, email)
  // Clients are owned by a user: act as an admin session.
  const adminHeaders = async () => {
    const res = await auth.api.signInEmail({ body: { email: env.ADMIN_EMAIL!, password: env.PASSWORD! }, asResponse: true })
    if (!res.ok) throw new Error(`admin sign-in failed: ${res.status}`)
    if ((await res.json() as { twoFactorRedirect?: boolean }).twoFactorRedirect)
      throw new Error("This account requires MFA. " + (cmd === "app"
        ? "Register app-bound clients in Applications instead."
        : "Generic CLI client registration does not support MFA; Applications is not an equivalent replacement."))
    return new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") })
  }

  if (cmd === "setup-email") {
    if (a.length) throw new Error("setup-email takes no arguments; configure BOOTSTRAP_EMAIL and AWS_REGION in the environment.")
    let ses: SESv2Client | undefined
    try {
      await requireRestrictedRole(false).catch(() => { throw new SetupError(400, "Use the restricted Auth runtime DB role to send setup email.") })
      // Give the one-shot client resolved values so credential refresh cannot hold the ACL lock.
      const resolver = new SESv2Client({ maxAttempts: 1 })
      const [credentials, region] = await Promise.all([resolver.config.credentials(), resolver.config.region()])
        .catch(() => { throw new SetupError(503, "Check the AWS role and SES region for setup email.") })
        .finally(() => resolver.destroy())
      const sender = ses = new SESv2Client({ credentials, region, maxAttempts: 1 })
      await sendOwnerInvite(async (email, link) => {
        const signal = AbortSignal.timeout(4000)
        try {
          const command = new SendEmailCommand({
            FromEmailAddress: "noreply@auth.noovoleum.dev",
            Destination: { ToAddresses: [email] },
            Content: { Simple: {
              Subject: { Data: "Set up your Noovoleum Auth owner account" },
              Body: { Text: { Data: `Open this link to create the first Noovoleum Auth instance owner. It expires in 30 minutes. Do not forward it.\n\n${link}` } },
            } },
          })
          await Promise.race([
            sender.send(command, { abortSignal: signal }),
            once(signal, "abort").then(() => { throw signal.reason }),
          ])
        } catch {
          throw new SetupError(503, "Could not send setup email. Check SES identity, region, and permissions.")
        }
      })
      console.log("Setup email sent.")
    } catch (error) {
      // Don't log raw DB/SDK errors that might contain connection details or the invite.
      console.error(error instanceof SetupError ? error.message : "Could not issue setup email.")
      process.exitCode = 1
    } finally { ses?.destroy() }
  } else if (cmd === "user") {
    if (!env.PASSWORD) throw new Error("set PASSWORD env")
    const { user } = await auth.api.createUser({ body: { email: a[0]!, name: a[1]!, password: env.PASSWORD, role: (a[2] ?? "user") as "user" } })
    console.log(user.id)
  } else if (cmd === "client") {
    // Generic machine resources intentionally include issuer-origin /v1/apps and /v1/decisions.
    if (env.RESOURCE) { const u=new URL(env.RESOURCE); if(u.protocol!=="https:"||u.username||u.password||u.hash)throw new Error("invalid resource URL") }
    // First-party clients skip consent; the secret is shown once.
    const c = await auth.api.adminCreateOAuthClient({ headers: await adminHeaders(), body: {
      client_name: a[0]!, redirect_uris: a.slice(1), post_logout_redirect_uris: a.slice(1).map((u) => new URL("/apps/", u).toString()),
      skip_consent: env.SKIP_CONSENT !== "0", enable_end_session: true, token_endpoint_auth_method: "client_secret_basic",
      grant_types: ["authorization_code", "refresh_token"], ...(env.RESOURCE && { resources: [env.RESOURCE] }),
      scope: "openid profile email offline_access", // m9: machine scopes never requestable in user flows
    } as never }) as { client_id: string; client_secret: string }
    console.log(JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret }))
  } else if (cmd === "mcp-client" && a[0] === "create") {
    // The kind is fixed at registration (contract/designs/auth-mcp.md rule 4).
    console.log(JSON.stringify(await provisionMcpClientFromCLI(a[1], flag("--redirect"), a.includes("--admin") ? "admin" : "app")))
  } else if (cmd === "mcp-client" && a[0] === "disable") {
    console.log(JSON.stringify(await disableMcpClientFromCLI(a[1])))
  } else if (cmd === "app" && a[0] === "directory") {
    if (a.length !== 3 || (a[2] !== "on" && a[2] !== "off")) throw new Error("usage: cli app directory <app> on|off")
    console.log(JSON.stringify(await setAppDirectoryFromCLI(a[1]!, a[2] === "on")))
  } else if (cmd === "app" && a[0] === "mcp-url") {
    if (a.length !== 3) throw new Error("usage: cli app mcp-url <app> <https url> | --off")
    console.log(JSON.stringify(await setAppMcpUrlFromCLI(a[1], a[2] === "--off" ? null : a[2]!)))
  } else if (cmd === "app" && a[0] === "create") {
    const audience=flag("--audience")[0]
    if (!audience) throw new Error("--audience <url> is required")
    // Real authenticated owner; explicit host-CLI actor supplies bootstrap authority, never a fabricated session.
    const session=await auth.api.getSession({headers:await adminHeaders()})
    if (!session) throw new Error("admin session required")
    console.log(JSON.stringify(await provisionAppFromCLI(session.user.id,a[1]!,{
      audience,redirects:flag("--redirect"),registry_url:flag("--registry-url")[0],
    })))
  } else if (cmd === "app" && (a[0] === "rotate-secret" || a[0] === "revoke-old")) {
    // §8.0.3: two concurrently valid secrets. The column stores "<new hash> <old hash>" (guards.ts verifySecret).
    const c = await pool.connect()
    try {
      await c.query("begin")
      await c.query(`select revision from acl_revision where one for update`)
      const { rows: [row] } = await c.query<{ client_id: string; secret: string }>(
        `select c."clientId" client_id, c."clientSecret" secret from acl_app a join "oauthClient" c on c."clientId" = a.client_id where a.app = $1 for update of c`, [a[1]])
      if (!row) throw new Error(`unknown app ${a[1]}`)
      const current = row.secret.split(" ")[0]!
      if (a[0] !== "revoke-old" && row.secret.includes(" ")) throw new Error("rotation pending: revoke-old before rotating again")
      const secret = a[0] === "revoke-old" ? null : generateRandomString(32, "a-z", "A-Z")
      await c.query(`update "oauthClient" set "clientSecret" = $1, "updatedAt" = now() where "clientId" = $2`, [secret ? `${hashSecret(secret)} ${current}` : current,row.client_id])
      await c.query("commit")
      console.log(secret ? JSON.stringify({client_secret:secret}) : "ok")
    } catch(e) { await c.query("rollback"); throw e } finally { c.release() }
  } else if (cmd === "key" && a[0] === "rotate") {
    if (a.includes("--requests")) {
      if (a.length !== 2 || a[1] !== "--requests") throw new Error("usage: cli key rotate --requests")
      const served = await serveOldestKeyRotationRequest()
      console.log(!served.served ? "no pending requests" : served.state === "done" ? served.kid : served.error)
    } else {
      // §4.2: publish now, sign from not_before (default 24 h). OIDC-PARITY §2.1: --alg ES256 (default) | RS256.
      const force = a.includes("--force"), alg = a.includes("--alg") ? flag("--alg")[0] : "ES256"
      if (alg !== "ES256" && alg !== "RS256") throw new Error("key rotate: --alg must be ES256 or RS256")
      const n = Number(a.filter((x, i) => x !== "--force" && x !== "--alg" && a[i - 1] !== "--alg")[1] ?? 86400)
      if (n < 86400 && !force) throw new Error("key rotate: delay < 86400 s breaks 'published >= 24 h before first use'; pass --force")
      console.log(await addKey(n, alg))
    }
  } else if (cmd === "org") {
    // §3.1/§3.4: kind + parent are platform-path writes (input: false). Default kind: platform org = platform, else partner.
    const platform = a.includes("--platform"), parentSlug = flag("--parent")[0], kind = flag("--kind")[0] ?? (platform ? "platform" : "partner")
    if (!ORG_KINDS.includes(kind) || (kind === "platform") !== platform) throw new Error(`bad kind ${kind}`)
    if (platform && parentSlug) throw new Error("the platform organization must not have a parent")
    const parentId = parentSlug ? await orgId(parentSlug) : null
    if (parentId) {
      const { rows: [d] } = await pool.query<{ n: number }>(`with recursive up as (select id, "parentId" p, 0 d from organization where id = $1
        union all select o.id, o."parentId", up.d + 1 from up join organization o on o.id = up.p where up.d < 9) select max(d)::int n from up`, [parentId])
      if (d!.n + 1 > 8) throw new Error("org depth cap is 8")
    }
    const org = await auth.api.createOrganization({ body: { slug: a[0]!, name: a[1]!, userId: await userId(a[2]!) } })
    if (!org?.id) throw new Error("org create failed")
    await pool.query(`update organization set kind = $2, status = 'active', "parentId" = $3 where id = $1`, [org.id, kind, parentId])
    // M7: the platform org is pinned by id at bootstrap; its slug is irrelevant afterwards.
    if (platform) { const pid = await setPlatformOrg(org.id); if (pid !== org.id) throw new Error(`platform org already pinned: ${pid}`) }
    console.log(org.id)
  } else if (cmd === "role-scope") {
    // §4.4: applies_to_descendants is a platform-admin write, only on roles in platform or partner orgs.
    const id = await orgId(a[0]!), scope = a[2]
    if (scope !== "org" && scope !== "subtree") throw new Error("scope must be org or subtree")
    const { rows: [o] } = await pool.query<{ kind: string }>(`select kind from organization where id = $1`, [id])
    if (scope === "subtree" && !["platform", "partner"].includes(o!.kind)) throw new Error("subtree roles exist only in platform or partner orgs")
    const { rowCount } = await pool.query(`update "organizationRole" set "appliesToDescendants" = $3 where "organizationId" = $1 and role = $2`, [id, a[1], scope === "subtree"])
    if (!rowCount) throw new Error(`not found: role ${a[1]}`)
    console.log("ok")
  } else if (cmd === "member") {
    const org = await orgId(a[0]!), user = await userId(a[1]!), role = a[2]!
    const ownerRole = roleTokens(role).some((r) => r === "platform_owner")
    if (!ownerRole || org !== await platformOrgId()) {
      console.log((await auth.api.addMember({ body: { organizationId: org, userId: user, role: role as "member" } }))?.id)
    } else {
      // Platform-owner additions are one serialized transaction with the invariant and their audit row; the native
      // endpoint would validate first and write afterwards, outside this transaction boundary.
      const c = await pool.connect(), id = randomUUID()
      try {
        await c.query("begin")
        await c.query(`select revision from acl_revision where one for update`)
        if ((await c.query(`select 1 from member where "organizationId"=$1 and "userId"=$2`, [org, user])).rowCount) throw new Error("user is already a member of this organization")
        await c.query(`insert into member(id,"organizationId","userId",role,"createdAt") values($1,$2,$3,$4,now())`, [id, org, user, role])
        await assertPlatformOwners(c)
        await writeAudit(c, "system:cli", "member.add", { orgId: org, userId: user, role, email: a[1] })
        await c.query("commit")
        console.log(id)
      } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
    }
  } else if (cmd === "pin") {
    const passkeys = a[2] === "--passkeys"
    if (a[0] !== "reset" || !a[1] || a.length !== (passkeys ? 3 : 2)) throw new Error("usage: cli pin reset <email> [--passkeys]")
    const user = await userId(a[1]), c = await pool.connect()
    try {
      await c.query("begin")
      await c.query(`select revision from acl_revision where one for update`)
      await c.query(`delete from user_pin where user_id=$1`, [user])
      // The database refuses this for the last usable owner, at commit; the PIN then stays as well.
      if (passkeys) await c.query(`delete from passkey where "userId"=$1`, [user])
      await writeAudit(c, "system:cli", "pin.reset", { userId: user, passkeys })
      await c.query("commit")
    } catch (e) { await c.query("rollback"); throw e } finally { c.release() }
    if (emailFrom) await sendMail(a[1], () => factorEmail(passkeys ? "passkeys-reset" : "pin-reset"))
    console.log("ok")
  } else if (cmd === "ceiling") {
    await setCeiling(await orgId(a[0]!), JSON.parse(a[1]!), "cli")
    console.log("ok")
  } else if (cmd === "audit") {
    if (a[0] === "erase") {
      if (a.length !== 3 || (a[1] !== "--user" && a[1] !== "--email") || !a[2])
        throw new Error("usage: cli audit erase --user <id> | --email <addr>")
      const c = await pool.connect()
      try {
        await c.query("begin")
        const erased = a[1] === "--user" ? await eraseAuditPii(c, a[2]) : await eraseAuditPiiByEmail(c, a[2])
        await c.query("commit")
        console.log(`Erased ${erased} audit PII slots.`)
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    } else if (a[0] === "sink-reconciled") {
      if (a.length !== 5) throw new Error("usage: cli audit sink-reconciled <sink> <epoch> <first-seq> <last-seq>")
      const [, sink, epoch, firstRaw, lastRaw] = a
      const first = Number(firstRaw), last = Number(lastRaw)
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first)
        throw new Error("usage: cli audit sink-reconciled <sink> <epoch> <first-seq> <last-seq>")
      const c = await pool.connect()
      try {
        await c.query("begin")
        const { rows: [hold] } = await c.query(
          `select first_seq::text,last_seq::text from outbox_sink_hold
           where sink=$1 and epoch=$2 and first_seq=$3 and last_seq=$4 and reconciled_at is null`,
          [sink, epoch, first, last])
        if (!hold) throw new Error("no unreconciled outbox hold matches that sink and range")
        await writeAudit(c, "system:cli", "sink.reconciled", { sink, epoch, firstSeq: first, lastSeq: last })
        const { rows: [reconciled] } = await c.query<{ n: number }>(`select noov_outbox_reconcile_hold($1,$2,$3,$4) n`, [sink, epoch, first, last])
        if (reconciled?.n !== 1) throw new Error("outbox hold reconciliation did not match exactly one row")
        await c.query("commit")
        console.log(`Reconciled 1 outbox hold.`)
      } catch (e) { await c.query("rollback").catch(() => {}); throw e } finally { c.release() }
    } else {
      throw new Error("usage: cli audit erase --user <id> | --email <addr>; cli audit sink-reconciled <sink> <epoch> <first-seq> <last-seq>")
    }
  } else if (cmd === "migrate") {
    // m9 backfill: user-flow clients with no explicit scope inherit the global list (machine scopes included).
    await pool.query(`update "oauthClient" set scopes = '["openid","profile","email","offline_access"]' where scopes is null`)
    console.log("ok")
  } else if (cmd === "platform") {
    // N1 upgrade path: pin an EXISTING org as the platform org (write-once; run as the migration role).
    const id = await orgId(a[0]!)
    const pid = await setPlatformOrg(id)
    if (pid !== id) throw new Error(`platform org already pinned: ${pid}`)
    console.log(pid) // idempotent for the same org
  } else {
    console.log("commands: migrate | setup-email | user | client | app create | app rotate-secret | app revoke-old | app directory <app> on|off | app mcp-url <app> <https url> | app mcp-url <app> --off | mcp-client create <name> --redirect <uri> [--admin] | mcp-client disable <client-id> | key rotate | key rotate --requests | org | member | ceiling | audit erase --user <id> | audit erase --email <addr> | audit sink-reconciled")
  }
}).finally(() => pool.end())
