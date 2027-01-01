// City-level location for a session's own address, from the offline DB-IP City Lite database (CC BY 4.0, see NOTICE).
// The file is opened once at start; lookups are local and synchronous, so a sign-in never waits on them. A missing or
// unreadable file leaves every lookup null and writes one log line. GEOIP_MAP is a test-only map from address to place,
// honoured only by a server that is itself on a loopback name.
import { isIP } from "node:net"
import { classifyHost } from "@better-auth/core/utils/host"
import { open, type Reader, type CityResponse } from "maxmind"
import { localServer } from "./addresses.ts"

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
  const map = process.env.GEOIP_MAP
  if (map && localServer()) {
    try {
      const parsed: unknown = JSON.parse(map)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { injected = parsed as Record<string, Partial<Place>>; return }
    } catch { /* a damaged map: use the file */ }
  } else if (map) console.warn("geoip: GEOIP_MAP is ignored outside a loopback server")
  const path = process.env.GEOIP_DB || DEFAULT_PATH
  try { reader = await open<CityResponse>(path) }
  catch (e) { console.warn(`geoip: city database not loaded from ${path}: ${e instanceof Error ? e.message : String(e)}`) }
}

/** Only a public address has a place: loopback, private, shared and reserved ranges never do, whatever their spelling
 *  (Better Auth stores IPv6 expanded). Test maps may place the documentation ranges, which no real visitor has. */
const locatable = (ip: string) => {
  const kind = classifyHost(ip).kind
  return kind === "public" || (kind === "documentation" && injected !== null)
}

/** City, region and country for an address, or nulls for a private, local, unknown or unloaded one. */
export function locate(ip?: string | null): Place {
  if (!ip || isIP(ip) === 0 || !locatable(ip)) return NONE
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
