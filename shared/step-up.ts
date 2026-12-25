// What a PIN may not confirm, and which PINs are refused. Shared, so the console never offers what the server refuses.

/** These take a passkey or an authenticator, never a PIN. */
const STRONG = new Set(["auth:platform.staff:manage", "auth:remote.elevation:request", "auth:remote.elevation:decide", "auth:settings:manage", "sso:connection:manage", "auth:app:manage", "auth:system:manage"])
/** An action that names no permission counts as strong, so a caller that forgets to say refuses the PIN. */
export const needsStrong = (permissions: readonly string[]) => !permissions.length || permissions.some((p) => STRONG.has(p))

/** A repeated block of one to three digits, or a run up or down. */
export const easyPin = (pin: string) => /^(\d{1,3})\1+$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)
