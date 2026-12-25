// Signing keys (contract §4.2): our own key tables, our own JWKS route, Better Auth's custom signer hook.
// Publication != use: JWKS lists every retained key (including future ones); signing uses the newest key of the
// token profile's alg whose not_before has passed, and fails closed when none has.
// OIDC-PARITY §2.1: ES256 keys live in signing_key, RSA keys in signing_key_rsa (a pre-split image reads only
// signing_key and imports every row as ES256, so it must never see an RSA row).
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK, type JWTPayload } from "jose"
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto"
import { createHmac, randomUUID } from "node:crypto"
import { actorCtx, asActor, pool, type Reader } from "./db.ts"

export const issuer = process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`
export const origin = new URL(issuer).origin
// m5: a dedicated secret, so rotating BETTER_AUTH_SECRET (cookies/HMAC) never makes signing keys undecryptable.
const secret = () => process.env.KEY_ENCRYPTION_SECRET ?? process.env.BETTER_AUTH_SECRET!
/** A key for one use only, so what is stored for it can be read by nothing else that shares the secret. */
export const derivedKey = (use: string) => createHmac("sha256", secret()).update(`noov:${use}`).digest("hex")
export type Alg = "ES256" | "RS256"
const TABLE = { ES256: "signing_key", RS256: "signing_key_rsa" } as const
export const keyTable = (alg: Alg) => {
  if (!(alg in TABLE)) throw new Error(`unsupported alg ${alg}`)
  return TABLE[alg]
}
export type PreparedKey = {
  alg: Alg
  kid: string
  pub: JWK
  priv: string
}
/** One mode for ID and logout tokens (§2.1). Anything but ES256/RS256 refuses to load. */
export const ID_TOKEN_ALG: Alg = (() => {
  const v = process.env.ID_TOKEN_ALG ?? "ES256"
  if (v !== "ES256" && v !== "RS256") throw new Error(`ID_TOKEN_ALG must be ES256 or RS256 (got ${JSON.stringify(v)})`)
  return v
})()
/** M2 belt + C6: only token types we issue get signed, and the profile (never a caller hint) picks the alg.
 *  Access and invalidation tokens stay ES256 (the SDKs pin it); ID (no typ / JWT) and logout tokens follow the mode. */
const PROFILE_ALG = new Map<string | undefined, Alg>([["at+jwt", "ES256"], ["noov-invalidation+jwt", "ES256"],
  [undefined, ID_TOKEN_ALG], ["JWT", ID_TOKEN_ALG], ["logout+jwt", ID_TOKEN_ALG]])
const imported = new Map<string, CryptoKey | Uint8Array>()

export async function migrateKeys() {
  for (const t of Object.values(TABLE)) await pool.query(`create table if not exists ${t} (kid text primary key, public_jwk jsonb not null,
    private_jwk text not null, not_before timestamptz not null, created_at timestamptz not null default now())`)
  if (!(await pool.query(`select 1 from signing_key limit 1`)).rowCount) await addKey(0) // bootstrap: one eligible key
  // Release A: publish an RSA key 24 h before any mode could use it (ES256 mode never signs with it).
  if (!(await pool.query(`select 1 from signing_key_rsa limit 1`)).rowCount) await addKey(86400, "RS256")
}

/** Generate and encrypt key material without touching the database, so callers never hold a DB lock while generating keys. */
export async function prepareKey(alg: Alg = "ES256"): Promise<PreparedKey> {
  if (!(alg in TABLE)) throw new Error(`unsupported alg ${alg}`)
  const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true, ...(alg === "RS256" && { modulusLength: 2048 }) })
  const kid = randomUUID()
  const pub = { ...(await exportJWK(publicKey)), kid, alg, use: "sig" }
  const priv = await symmetricEncrypt({ key: secret(), data: JSON.stringify(await exportJWK(privateKey)) })
  return { alg, kid, pub, priv }
}

/** Publish a new key of `alg`, eligible for signing `delaySeconds` from publication ("rotate key" = 24 h). Returns its kid. */
export async function addKey(delaySeconds: number, alg: Alg = "ES256", client?: Reader, prepared?: PreparedKey) {
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) throw new Error("delay must be >= 0 seconds")
  if (!(alg in TABLE)) throw new Error(`unsupported alg ${alg}`)
  if (prepared && prepared.alg !== alg) throw new Error(`prepared key alg ${prepared.alg} does not match ${alg}`)
  const { kid, pub, priv } = prepared ?? await prepareKey(alg)
  const insert = () => (client ?? pool).query(`insert into ${TABLE[alg]} (kid, public_jwk, private_jwk, not_before) values ($1, $2, $3, clock_timestamp() + make_interval(secs => $4))`,
    [kid, pub, priv, delaySeconds])
  // C10 event map: the RSA insert carries its own event name; the caller's actor stays (none -> trigger refuses).
  await (alg === "RS256" ? asActor({ actor: "", ...actorCtx.getStore(), op: "keys.rsa.created" }, insert) : insert())
  return kid
}

/** Release B guard: RS256 mode needs an eligible RSA key at boot (database clock, same rule as the signer). */
export async function requireIdTokenKey() {
  if (ID_TOKEN_ALG === "ES256") return // Release A behaviour: an ES256 gap still fails closed per token, as before
  if ((await pool.query(`select 1 from ${TABLE[ID_TOKEN_ALG]} where not_before <= now() limit 1`)).rowCount) return
  throw new Error(`ID_TOKEN_ALG=${ID_TOKEN_ALG} but no eligible ${ID_TOKEN_ALG} signing key: publish one with \`cli key rotate --alg ${ID_TOKEN_ALG}\` >= 24 h before switching`)
}

export type ListedSigningKey = {
  alg: Alg
  kid: string
  public_jwk: JWK
  not_before: Date
  created_at: Date
  age_seconds: number
  eligible: boolean
}

/** Public inventory of both signing-key tables, newest first. Private key material is never selected. */
export async function listKeys(c: Reader = pool): Promise<ListedSigningKey[]> {
  const { rows } = await c.query<ListedSigningKey>(`
    select public_jwk->>'alg' alg, kid, public_jwk, not_before, created_at,
           floor(greatest(0, extract(epoch from now() - created_at)))::int age_seconds,
           (not_before <= now()) eligible
    from (
      select kid, public_jwk, not_before, created_at from signing_key
      union all
      select kid, public_jwk, not_before, created_at from signing_key_rsa
    ) keys
    order by created_at desc, kid`)
  return rows
}

/** `{issuer}/jwks`: every retained public key of both tables. ponytail: keys are never pruned; add retirement when rotation is automated. */
export async function jwks(c: Reader = pool) {
  return { keys: (await listKeys(c)).map((r) => r.public_jwk) }
}

/** §4.5: a compact access token is at most 6144 bytes. Over budget, `orgs` becomes [] + `orgs_overflow: true`; still over
 *  budget -> issuance fails (other claims are never truncated). */
export const MAX_TOKEN_BYTES = 6144
// The third argument (signingKeyId / signingAlgorithm) is deliberately not accepted: the profile decides (C6).
export async function sign(payload: JWTPayload, header?: { typ?: string; cty?: string }) {
  // Better Auth's dynamic-host baseURL adds the serving alias's implicit userinfo audience.
  // Canonicalize only our own userinfo endpoint; application resource audiences remain byte-for-byte unchanged.
  if (header?.typ === "at+jwt" && Array.isArray(payload.orgs)) {
    const aliases = new Set((process.env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean))
    const aud = typeof payload.aud === "string" ? [payload.aud] : payload.aud ?? []
    payload = { ...payload, aud: [...new Set(aud.map((a) => {
      try {
        const u = new URL(a)
        return aliases.has(u.host) && ["http:", "https:"].includes(u.protocol) && u.pathname === "/api/auth/oauth2/userinfo" && !u.search && !u.hash && !u.username && !u.password ? `${issuer}/oauth2/userinfo` : a
      } catch { return a }
    }))] }
  }
  const jwt = await signRaw(payload, header)
  if (jwt.length <= MAX_TOKEN_BYTES) return jwt
  if (header?.typ === "at+jwt" && Array.isArray(payload.orgs) && payload.orgs.length) {
    const small = await signRaw({ ...payload, orgs: [], orgs_overflow: true }, header)
    if (small.length <= MAX_TOKEN_BYTES) return small
  }
  console.error(`ALERT token over ${MAX_TOKEN_BYTES} bytes even with orgs: [] (sub ${payload.sub})`)
  throw new Error("server_error: token exceeds the size budget")
}

/** A token for one app's MCP address (contract/designs/mcp-gateway.md rule 3). Null when it is too large: it is never
 *  shortened, because the app could not look up what is missing. */
export async function signForApp(payload: JWTPayload) {
  const jwt = await signRaw(payload, { typ: "at+jwt" })
  return jwt.length <= MAX_TOKEN_BYTES ? jwt : null
}

/** jwt.jwt.sign: payload and typ unchanged; newest key with not_before <= now; none eligible -> throw. */
export const signNotification = (payload: JWTPayload) => signRaw(payload, { typ: "noov-invalidation+jwt" })

async function signRaw(payload: JWTPayload, header?: { typ?: string; cty?: string }) {
  const alg = PROFILE_ALG.get(header?.typ)
  if (!alg) throw new Error(`refusing to sign typ ${header?.typ}`)
  const { rows: [k] } = await pool.query<{ kid: string; private_jwk: string }>(
    `select kid, private_jwk from ${TABLE[alg]} where not_before <= now() order by not_before desc, created_at desc limit 1`)
  if (!k) throw new Error(`no eligible ${alg} signing key`) // never substitute another alg
  let key = imported.get(`${alg}:${k.kid}`)
  if (!key) imported.set(`${alg}:${k.kid}`, (key = await importJWK(JSON.parse(await symmetricDecrypt({ key: secret(), data: k.private_jwk })), alg)))
  return new SignJWT(payload).setProtectedHeader({ ...header, alg, kid: k.kid }).sign(key)
}
