// A random label for this browser, kept in a first-party cookie so a sign-in carries it. The server stores it on the
// session to mark "This device"; it is a label only, never a trust, step-up or permission input. On HTTPS the name is
// `__Host-` (Secure, path /, no Domain), which no sibling subdomain can set for this host.
const COOKIE = `${location.protocol === "https:" ? "__Host-" : ""}noov_device_id`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
let saved: string | undefined

/** The browser's device id; sets the cookie (400 days, same-site) when it is missing or malformed. */
export const deviceId = (): string | undefined => {
  if (saved) return saved
  const found = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  if (found && UUID.test(found)) return (saved = found)
  try {
    const made = crypto.randomUUID()
    document.cookie = `${COOKIE}=${made}; path=/; max-age=34560000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`
    return (saved = made)
  } catch { return undefined }
}
