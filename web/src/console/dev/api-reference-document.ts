export const apiDocuments = {
  auth: "/v1/openapi.json",
  betterAuth: "/api/auth/open-api/generate-schema",
  approvals: "/openapi/approvals-draft.json",
}

type Tag = { name: string; description?: string }
type Operation = { tags?: string[]; security?: Record<string, string[]>[]; servers?: { url: string }[]; description?: string }
type OpenApi = {
  openapi: string
  info: { title: string; version: string; description?: string }
  tags?: Tag[]
  security?: Operation["security"]
  servers?: Operation["servers"]
  components?: Record<string, Record<string, unknown>>
  paths: Record<string, Record<string, unknown>>
}

const methods = /^(get|put|post|delete|options|head|patch|trace)$/
const betterAuthTags = new Map([
  ["Default", "Sign-in & sessions"],
  ["Oauth-provider", "OAuth"],
  ["Organization", "Organizations & roles"],
  ["Admin", "User administration"],
  ["Jwt", "Signing keys"],
])
const approvalsTag = "Approvals (draft)"
const notLive = "**Draft — not live.**"

// Scalar needs one display document for a shared sidebar and search. This is
// not a published OpenAPI contract; the original documents remain downloadable.
export function buildApiReference(auth: OpenApi, betterAuth: OpenApi, approvals: OpenApi): OpenApi {
  const paths: OpenApi["paths"] = {}
  const components: NonNullable<OpenApi["components"]> = {}
  const tags = new Map<string, Tag>()

  for (const [doc, prefix] of [[auth, ""], [betterAuth, "/api/auth"], [approvals, ""]] as const) {
    const draft = doc === approvals
    const tagName = (name: string) => draft ? approvalsTag : doc === betterAuth ? (betterAuthTags.get(name) ?? name) : name
    for (const tag of doc.tags ?? []) {
      const name = tagName(tag.name)
      tags.set(name, { ...tag, name, ...(draft ? { description: approvals.info.description } : {}) })
    }
    for (const [path, item] of Object.entries(doc.paths)) {
      const route = prefix + path
      if (Object.hasOwn(paths, route)) throw new Error(`Duplicate API path: ${route}`)
      paths[route] = Object.fromEntries(Object.entries(item).map(([method, value]) => {
        if (!methods.test(method)) return [method, value]
        const operation = value as Operation
        const names = (operation.tags?.length ? operation.tags : ["Default"]).map(tagName)
        for (const name of names) if (!tags.has(name)) tags.set(name, { name })
        return [method, {
          ...operation,
          tags: names,
          security: operation.security ?? doc.security ?? [],
          ...(prefix && { servers: (operation.servers ?? doc.servers)?.map((server) => ({
            ...server, url: server.url.endsWith(prefix) ? server.url.slice(0, -prefix.length) || "/" : server.url,
          })) }),
          ...(draft && {
            servers: approvals.servers,
            description: `${notLive}\n\n${operation.description ?? ""}`,
          }),
        }]
      }))
    }
    for (const [kind, values] of Object.entries(doc.components ?? {})) {
      const bucket = components[kind] ??= Object.create(null) as Record<string, unknown>
      for (const [name, value] of Object.entries(values)) {
        if (Object.hasOwn(bucket, name)) throw new Error(`Duplicate API component: ${kind}/${name}`)
        bucket[name] = value
      }
    }
  }

  return {
    ...auth,
    info: {
      ...auth.info,
      title: "Noovoleum Auth API",
      description: `Browse or search all endpoints in the sidebar. **Approvals (draft)** is not live.\n\n**OpenAPI files:** [Noovoleum Auth](${apiDocuments.auth}) · [Better Auth](${apiDocuments.betterAuth}) · [Approvals draft](${apiDocuments.approvals})\n\n${auth.info.description ?? ""}`,
    },
    paths,
    components,
    tags: [...tags.values()],
  }
}
