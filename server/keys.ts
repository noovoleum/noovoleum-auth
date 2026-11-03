// Signing keys (contract §4.2): our own key table, our own JWKS route, Better Auth's custom signer hook.
// Publication != use: JWKS lists every retained key (including future ones); signing uses the newest key whose
// not_before has passed, and fails closed when none has.
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK, type JWTPayload } from "jose"
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto"
import { randomUUID } from "node:crypto"
import { pool } from "./db.ts"

export const issuer = process.env.ISSUER ?? `${process.env.BETTER_AUTH_URL}/api/auth`
export const origin = new URL(issuer).origin
const secret = () => process.env.BETTER_AUTH_SECRET!

export async function migrateKeys() {
  await pool.query(`create table if not exists signing_key (kid text primary key, public_jwk jsonb not null, private_jwk text not null,
    not_before timestamptz not null, created_at timestamptz not null default now())`)
  const { rowCount } = await pool.query(`select 1 from signing_key limit 1`)
  if (!rowCount) await addKey(0) // bootstrap: one eligible key
}

/** Publish a new ES256 key, eligible for signing `delaySeconds` from now ("rotate key" = 24 h). Returns its kid. */
export async function addKey(delaySeconds: number) {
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

/** jwt.jwt.sign: payload and typ unchanged; newest key with not_before <= now; none eligible -> throw. */
export async function sign(payload: JWTPayload, header?: { typ?: string; cty?: string }) {
  const { rows: [k] } = await pool.query<{ kid: string; private_jwk: string }>(
    `select kid, private_jwk from signing_key where not_before <= now() order by not_before desc, created_at desc limit 1`)
  if (!k) throw new Error("no eligible signing key")
  const key = await importJWK(JSON.parse(await symmetricDecrypt({ key: secret(), data: k.private_jwk })), "ES256")
  return new SignJWT(payload).setProtectedHeader({ ...header, alg: "ES256", kid: k.kid }).sign(key)
}
