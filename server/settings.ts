// Security settings contract (CONSOLE §6): one code table, with the configured value, the value this
// running stack honors, and the point at which a change applies. Database overrides are additive and
// validated again on every read: unresolved or corrupt configuration fails closed instead of falling back.
import { accessTokenTtl, emailFrom, normalizeSsoDomains, refreshTokenTtl, socialSignIn, ssoDomains, ssoEnabled, ssoProvider } from "./auth.ts"
import { issuer } from "./keys.ts"
import { staffSignInOn } from "./staff-connection.ts"
import type { Reader } from "./db.ts"

export const SSO_DOMAINS_KEY = "signin.sso_email_domains"

export type SettingValue = string | number | boolean | string[]
export type AppliesWhen = "live" | "next-sign-in" | "restart"
export type SettingType = "text" | "boolean" | "duration" | "domains" | "list"
export type SettingSource = "database" | "environment" | "default" | "code"
export type SecuritySetting = {
  key: string
  label: string
  type: SettingType
  configured: SettingValue
  effective: SettingValue
  applies: AppliesWhen
  editable: boolean
  pending: boolean
  source: SettingSource
  note?: string
}

type Definition = Omit<SecuritySetting, "pending" | "source"> & { source: Exclude<SettingSource, "database"> }

const env = process.env
/** Matches the `??` semantics of the TTL parsers in auth.ts: a set variable is environment configuration, even an empty one. */
const envOrDefault = (name: string) => env[name] !== undefined ? "environment" as const : "default" as const
const ssoSource = () => (env.ZITADEL_ISSUER !== undefined || env.AUTHENTIK_ISSUER !== undefined) ? "environment" as const : "default" as const

const ssoDomainsNote = "Only controls which email domains see the SSO button. Empty means every address; it does not create or disable the SSO connection."
const SECURITY_SETTINGS: Definition[] = [
  {
    key: "issuer", label: "Issuer", type: "text", configured: issuer, effective: issuer,
    applies: "restart", editable: false, source: "environment",
    note: "The issuer is part of every issued token and is read when the authorization server starts.",
  },
  {
    key: "signin.password", label: "Password sign-in", type: "boolean", configured: true, effective: true,
    applies: "restart", editable: false, source: "code",
    note: "Password sign-in is compiled into this authentication stack; changing it requires a different server build.",
  },
  {
    key: "signin.passkeys", label: "Passkey sign-in", type: "boolean", configured: true, effective: true,
    applies: "restart", editable: false, source: "code",
    note: "Passkeys are compiled into this authentication stack; changing them requires a different server build.",
  },
  {
    key: "signin.email_code", label: "Email code sign-in", type: "boolean", configured: !!emailFrom, effective: !!emailFrom,
    applies: "restart", editable: false, source: envOrDefault("AUTH_EMAIL_FROM"),
    note: "Email codes require a configured sender and are mounted when the server starts.",
  },
  {
    key: "signin.email_magic_link", label: "Email magic-link sign-in", type: "boolean", configured: !!emailFrom, effective: !!emailFrom,
    applies: "restart", editable: false, source: envOrDefault("AUTH_EMAIL_FROM"),
    note: "Magic links require a configured sender and are mounted when the server starts.",
  },
  {
    key: "signin.sso", label: "Noovoleum SSO", type: "boolean", configured: ssoEnabled, effective: ssoEnabled,
    applies: "restart", editable: false, source: ssoSource(),
    note: "The federated connection is mounted when the server starts.",
  },
  {
    key: "signin.sso_provider", label: "SSO provider", type: "text", configured: ssoEnabled ? ssoProvider : "none", effective: ssoEnabled ? ssoProvider : "none",
    applies: "restart", editable: false, source: ssoSource(),
    note: "The provider issuer and credentials are deployment configuration.",
  },
  {
    key: SSO_DOMAINS_KEY, label: "SSO email domains", type: "domains",
    configured: ssoDomains, effective: ssoEnabled ? ssoDomains : [],
    applies: "live", editable: ssoEnabled, source: envOrDefault("SSO_EMAIL_DOMAINS"),
    note: ssoEnabled ? ssoDomainsNote : "Inactive until SSO is enabled",
  },
  {
    key: "signin.social_providers", label: "Social sign-in providers", type: "list", configured: socialSignIn, effective: socialSignIn,
    applies: "restart", editable: false, source: "environment",
    note: "Social providers are mounted when the server starts and can link existing accounts only.",
  },
  {
    key: "tokens.access_ttl_seconds", label: "Access token lifetime", type: "duration", configured: accessTokenTtl, effective: accessTokenTtl,
    applies: "restart", editable: false, source: envOrDefault("ACCESS_TOKEN_TTL"),
    note: "The OAuth provider reads this lifetime when the server starts; it applies to tokens issued after that.",
  },
  {
    key: "tokens.refresh_ttl_seconds", label: "Refresh token lifetime", type: "duration", configured: refreshTokenTtl, effective: refreshTokenTtl,
    applies: "restart", editable: false, source: envOrDefault("REFRESH_TOKEN_TTL"),
    note: "The OAuth provider reads this lifetime when the server starts; it applies to tokens issued after that.",
  },
]

// The domain policy and normalizer live in auth.ts (the boot list is normalized there at load); re-exported here
// so the settings engine and its proofs share one canonical form.
export { normalizeSsoDomains }
/** Database state must already be normalized; unknown state is never repaired silently. */
function storedSsoDomains(value: unknown): string[] | null {
  const normalized = normalizeSsoDomains(value)
  return normalized && JSON.stringify(normalized) === JSON.stringify(value) ? normalized : null
}

export async function effectiveSsoDomains(c: Reader): Promise<string[]> {
  const row = (await c.query<{ value: unknown }>(`select value from auth_settings where key=$1`, [SSO_DOMAINS_KEY])).rows[0]
  if (!row) return ssoDomains
  const value = storedSsoDomains(row.value)
  if (!value) throw new Error("invalid stored SSO email domains")
  return value
}

export async function securitySettings(c: Reader): Promise<SecuritySetting[]> {
  const rows = (await c.query<{ key: string; value: unknown }>(`select key,value from auth_settings`)).rows
  // Fail closed on unknown state: any persisted key this build does not define, including a read-only one,
  // means the table cannot be projected honestly.
  for (const row of rows) if (row.key !== SSO_DOMAINS_KEY) throw new Error(`unsupported stored setting ${row.key}`)
  const stored = new Map(rows.map((row) => [row.key, row.value]))
  // A connection saved from the console decides whether staff sign-in is on; without one the environment does, as before.
  const saved = !!(await c.query(`select 1 from staff_sso where slot='active'`)).rowCount, on = saved ? await staffSignInOn(c) : ssoEnabled
  const fromConsole = { applies: "live" as const, source: "database" as const,
    note: on ? "Saved on the platform organization’s Single sign-on page." : "The saved connection can’t be read, so staff sign-in is off." }
  const staff: Record<string, Partial<SecuritySetting>> = saved ? {
    "signin.sso": { ...fromConsole, configured: on, effective: on },
    "signin.sso_provider": { ...fromConsole, configured: on ? ssoProvider : "none" },
    [SSO_DOMAINS_KEY]: { editable: on, note: on ? ssoDomainsNote : "Inactive until SSO is enabled" },
  } : {}
  return SECURITY_SETTINGS.map((coded) => {
    const definition = { ...coded, ...staff[coded.key] }
    let configured = definition.configured
    let source: SettingSource = definition.source
    if (stored.has(definition.key)) {
      const value = storedSsoDomains(stored.get(definition.key))
      if (!value) throw new Error(`invalid stored setting ${definition.key}`)
      configured = value
      source = "database"
    }
    // The only live setting in this table is SSO domain display, and only while the federation it describes is
    // mounted. Values the provider mounts at boot remain effective at their boot-time value even if a future
    // migration stores a newer configured value.
    const effective = definition.key === SSO_DOMAINS_KEY
      ? (on ? configured : [])
      : definition.applies === "live" ? configured : definition.effective
    // With SSO off the row is inactive: the empty effective list is not a staged change, so nothing is pending.
    const inactive = definition.key === SSO_DOMAINS_KEY && !on
    return { ...definition, configured, effective, source, pending: !inactive && JSON.stringify(configured) !== JSON.stringify(effective) }
  })
}

export async function writeSsoDomains(c: Reader, actor: string, value: string[]) {
  await c.query(`insert into auth_settings(key,value,updated_at,updated_by) values($1,$2,clock_timestamp(),$3)
    on conflict(key) do update set value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
    [SSO_DOMAINS_KEY, JSON.stringify(value), actor])
}
