import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "bun:test"
import { apiDocuments, buildApiReference } from "../web/src/console/dev/api-reference-document"

test("Scalar renders one reference without a source picker", () => {
  const page = readFileSync("web/src/console/dev/api-reference.tsx", "utf8")
  assert.doesNotMatch(page, /\bsources:/)
})

const draft = JSON.parse(readFileSync("web/public/openapi/approvals-draft.json", "utf8"))

test("the standalone approvals contract remains an internal draft", () => {
  const doc = draft
  assert.match(doc.info.title, /draft/i)
  assert.deepEqual(Object.keys(doc.paths), [
    "/v1/approvals", "/v1/approvals/{id}", "/v1/approvals/{id}/cancel",
    "/v1/approvals/{id}/consume", "/v1/approvals/{id}/outcome",
  ])
  assert.deepEqual(Object.keys(doc.paths["/v1/approvals"]).sort(), ["get", "post"])
  assert.deepEqual(doc.security, [{ approvalsMachine: [] }])
  assert.ok(doc.servers.every(({ url }: { url: string }) => new URL(url).hostname.endsWith(".invalid")))
  assert.ok(doc.paths["/v1/approvals/{id}/consume"].post.responses["409"])
})

test("the unified reference preserves route and auth boundaries", () => {
  const info = { title: "Auth", version: "1" }
  const auth = { openapi: "3.1.0", info, paths: { "/v1/meta": { get: { security: [], tags: ["Meta"] } } } }
  const betterAuth = {
    openapi: "3.1.1", info, security: [{ bearerAuth: [] }],
    servers: [{ url: "https://auth.example.invalid/api/auth" }],
    paths: { "/oauth2/token": { post: { tags: ["Oauth-provider"] } } },
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
  }
  const before = structuredClone([auth, betterAuth, draft])
  const doc = buildApiReference(auth, betterAuth, draft)
  assert.deepEqual(doc.paths["/v1/meta"], auth.paths["/v1/meta"])
  assert.deepEqual(doc.paths["/api/auth/oauth2/token"], {
    post: { tags: ["OAuth"], security: betterAuth.security, servers: [{ url: "https://auth.example.invalid" }] },
  })
  assert.equal(doc.paths["/oauth2/token"], undefined)
  assert.ok(doc.tags?.some((tag) => tag.name === "Approvals (draft)" && tag.description?.includes("Integrate an app")))
  assert.equal(doc.servers, undefined)
  for (const [path, item] of Object.entries(draft.paths)) {
    for (const [method, operation] of Object.entries(item as Record<string, { description: string }>)) {
      if (method === "parameters") {
        assert.deepEqual(doc.paths[path]?.parameters, operation)
        continue
      }
      assert.deepEqual(doc.paths[path]?.[method], {
        ...operation, tags: ["Approvals (draft)"], security: draft.security,
        servers: draft.servers, description: `**Draft — not live.**\n\n${operation.description}`,
      })
    }
  }
  assert.deepEqual(doc.components?.parameters?.ApprovalId, draft.components.parameters.ApprovalId)
  assert.deepEqual([auth, betterAuth, draft], before)
  for (const url of Object.values(apiDocuments)) assert.ok(doc.info.description?.includes(`](${url})`))
  assert.throws(() => buildApiReference({ ...auth, paths: draft.paths }, betterAuth, draft), /Duplicate API path/)
  assert.throws(() => buildApiReference({ ...auth, components: draft.components }, betterAuth, draft), /Duplicate API component/)
})
