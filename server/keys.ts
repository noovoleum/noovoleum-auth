// Signing keys (contract §4.2): our own key table, our own JWKS route, Better Auth's custom signer hook.
// Publication != use: JWKS lists every retained key (including future ones); signing uses the newest key whose
// not_before has passed, and fails closed when none has.
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK, type JWTPayload } from "jose"
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto"
import { randomUUID } from "node:crypto"
import { pool } from "./db.ts"

export const issuer = process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`
export const origin = new URL(issuer).origin
// m5: a dedicated secret, so rotating BETTER_AUTH_SECRET (cookies/HMAC) never makes signing keys undecryptable.
const secret = () => process.env.KEY_ENCRYPTION_SECRET ?? process.env.BETTER_AUTH_SECRET!
/** M2 belt: only token types we issue get signed (access, ID, logout). */
const ISSUED_TYP = new Set(["at+jwt", "JWT", "logout+jwt", "noov-invalidation+jwt", undefined])
const imported = new Map<string, CryptoKey | Uint8Array>()

export async function migrateKeys() {
  await pool.query(`create table if not exists signing_key (kid text primary key, public_jwk jsonb not null, private_jwk text not null,
    not_before timestamptz not null, created_at timestamptz not null default now())`)
  const { rowCount } = await pool.query(`select 1 from signing_key limit 1`)
  if (!rowCount) await addKey(0) // bootstrap: one eligible key
}

/** Publish a new ES256 key, eligible for signing `delaySeconds` from now ("rotate key" = 24 h). Returns its kid. */
export async function addKey(delaySeconds: number) {
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) throw new Error("delay must be >= 0 seconds")
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true })
  const kid = randomUUID()
  const pub = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" }
  const priv = await symmetricEncrypt({ key: secret(), data: JSON.stringify(await exportJWK(privateKey)) })
  await pool.query(`insert into signing_key (kid, public_jwk, private_jwk, not_before) values ($1, $2, $3, now() + make_interval(secs => $4))`,
    [kid, pub, priv, delaySeconds])
  return kid
}

/** `{issuer}/jwks`: every retained public key. ponytail: keys are never pruned; add retirement when rotation is automated. */
export async function jwks() {
  const { rows } = await pool.query<{ public_jwk: JWK }>(`select public_jwk from signing_key order by created_at desc`)
  return { keys: rows.map((r) => r.public_jwk) }
}

/** §4.5: a compact access token is at most 6144 bytes. Over budget, `orgs` becomes [] + `orgs_overflow: true`; still over
 *  budget -> issuance fails (other claims are never truncated). */
export const MAX_TOKEN_BYTES = 6144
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

/** jwt.jwt.sign: payload and typ unchanged; newest key with not_before <= now; none eligible -> throw. */
export const signNotification = (payload: JWTPayload) => signRaw(payload, { typ: "noov-invalidation+jwt" })

async function signRaw(payload: JWTPayload, header?: { typ?: string; cty?: string }) {
  const { rows: [k] } = await pool.query<{ kid: string; private_jwk: string }>(
    `select kid, private_jwk from signing_key where not_before <= now() order by not_before desc, created_at desc limit 1`)
  if (!k) throw new Error("no eligible signing key")
  if (!ISSUED_TYP.has(header?.typ)) throw new Error(`refusing to sign typ ${header?.typ}`)
  let key = imported.get(k.kid)
  if (!key) imported.set(k.kid, (key = await importJWK(JSON.parse(await symmetricDecrypt({ key: secret(), data: k.private_jwk })), "ES256")))
  return new SignJWT(payload).setProtectedHeader({ ...header, alg: "ES256", kid: k.kid }).sign(key)
}
