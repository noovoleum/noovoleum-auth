import { test,expect } from "bun:test"
import { registryTarget } from "../server/registry.ts"

test("pinned egress refuses unregistered, literal, metadata, redirects-by-URL and alternate ports", () => {
  const before=process.env.REGISTRY_EGRESS_PINS
  try {
    process.env.REGISTRY_EGRESS_PINS=JSON.stringify({"registry.example.test":"203.0.113.4","private.example.test":"10.0.0.4"})
    expect(registryTarget("https://registry.example.test/.well-known/permissions.json").ip).toBe("203.0.113.4")
    expect(registryTarget("https://private.example.test/.well-known/permissions.json").ip).toBe("10.0.0.4")
    process.env.REGISTRY_EGRESS_PINS="{}"
    expect(()=>registryTarget("https://registry.example.test/.well-known/permissions.json")).toThrow()
    process.env.REGISTRY_EGRESS_PINS=JSON.stringify({"registry.example.test":"203.0.113.4","private.example.test":"10.0.0.4"})
    for (const u of ["http://registry.example.test/.well-known/permissions.json","https://registry.example.test:444/.well-known/permissions.json","https://other.example.test/.well-known/permissions.json","https://169.254.169.254/.well-known/permissions.json","https://127.0.0.1/.well-known/permissions.json","https://[::1]/.well-known/permissions.json","https://u:p@registry.example.test/.well-known/permissions.json","https://registry.example.test/.well-known/permissions.json?url=http://169.254.169.254","https://registry.example.test/redirect"]) expect(()=>registryTarget(u)).toThrow()
  } finally { if(before===undefined)delete process.env.REGISTRY_EGRESS_PINS;else process.env.REGISTRY_EGRESS_PINS=before }
})
