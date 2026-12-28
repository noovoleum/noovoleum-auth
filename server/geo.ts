// City-level location for a session's own address, from the offline DB-IP City Lite database (CC BY 4.0, see NOTICE).
// The file is opened once at start; lookups are local and synchronous, so a sign-in never waits on them. A missing or
// unreadable file leaves every lookup null and writes one log line. GEOIP_MAP is a test-only map from address to place.
import { isIP } from "node:net"
import { open, type Reader, type CityResponse } from "maxmind"

export type Place = { city: string | null; region: string | null; country: string | null }
const NONE: Place = { city: null, region: null, country: null }
const DEFAULT_PATH = "/app/geoip/dbip-city-lite.mmdb"

let reader: Reader<CityResponse> | null = null
let injected: Record<string, Partial<Place>> | null = null
let opened = false

/** Open the database once, at start. Never throws: a server without a database still signs in. */
export async function openGeo() {
  if (opened) return
  opened = true
  if (process.env.GEOIP_MAP) {
    try { injected = JSON.parse(process.env.GEOIP_MAP) as Record<string, Partial<Place>>; return } catch { /* use the file */ }
  }
  const path = process.env.GEOIP_DB || DEFAULT_PATH
  try { reader = await open<CityResponse>(path) }
  catch (e) { console.warn(`geoip: city database not loaded from ${path}: ${e instanceof Error ? e.message : String(e)}`) }
}

/** Private, loopback and link-local addresses never leave the host, so they have no place. */
const local = (ip: string) => {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
  }
  const v = ip.toLowerCase()
  if (v.startsWith("::ffff:")) return local(v.slice(7))
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || /^fe[89ab]/.test(v)
}

/** City, region and country for an address, or nulls for a private, local, unknown or unloaded one. */
export function locate(ip?: string | null): Place {
  if (!ip || !isIP(ip) || local(ip)) return NONE
  if (injected) {
    const p = injected[ip]
    return p ? { city: p.city ?? null, region: p.region ?? null, country: p.country ?? null } : NONE
  }
  if (!reader) return NONE
  try {
    const r = reader.get(ip)
    if (!r) return NONE
    return { city: r.city?.names?.en ?? null, region: r.subdivisions?.[0]?.names?.en ?? null,
      country: r.country?.names?.en ?? r.country?.iso_code ?? null }
  } catch { return NONE }
}
