import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AppIcon, TopBarBrand } from "../packages/ui/src/index"

test("shared app marks resolve by ID and preserve explicit top-bar icons", () => {
  const icon = (appId: string) => renderToStaticMarkup(<AppIcon appId={appId} />)
  const warden = icon("warden")
  const nexus = icon("nexus")
  expect(warden).toContain('transform="rotate(120 64 55.95)"')
  expect(nexus).toContain('transform="rotate(120 64 69)"')
  expect(icon("nexus-link")).toBe(nexus)
  expect(icon("auth")).toContain('viewBox="0 0 150.49 192.47"')
  expect(icon("ucoapp")).toContain('viewBox="0 0 127.500 126.750"')
  expect(icon("wellspring")).toContain("lucide-layout-grid")
  expect(icon("constructor")).toBe(icon("wellspring"))
  expect(warden).toContain('aria-hidden="true"')
  expect(renderToStaticMarkup(<TopBarBrand appId="warden" title="Warden" />)).toContain("rotate(120 64 55.95)")
  const override = renderToStaticMarkup(<TopBarBrand appId="warden" title="Warden" icon={<span>Custom icon</span>} />)
  expect(override).toContain("Custom icon")
  expect(override).not.toContain("rotate(120 64 55.95)")
})
