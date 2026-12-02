export class ManifestError extends Error {
  constructor(readonly status: number, readonly code: string, detail = code, readonly extra: Record<string, unknown> = {}) { super(detail) }
}
