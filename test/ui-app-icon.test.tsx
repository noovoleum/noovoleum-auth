import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { AppIcon, AppShell, Person } from "@noovoleum/ui"

test("shared app marks resolve by ID and the app selector keeps an explicit icon", () => {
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
  const bar = (icon?: React.ReactNode) => renderToStaticMarkup(<AppShell app={{ id: "warden", title: "Warden", icon }} crumbs={[]} nav={[]}>page</AppShell>)
  expect(bar()).toContain("rotate(120 64 55.95)")
  const override = bar(<span>Custom icon</span>)
  expect(override).toContain("Custom icon")
  expect(override).not.toContain("rotate(120 64 55.95)")
})

test("a person shows a picture or initials, the email under a missing name, and (you)", () => {
  const named = renderToStaticMarkup(<Person name="Budi Halim" email="budi.halim@example.com" />)
  expect(named).toContain(">BH<")
  expect(named).toContain(">Budi Halim<")
  expect(named).toContain(">budi.halim@example.com<")
  expect(named).not.toContain("No name set")
  // A letter outside the basic plane is not cut in half.
  expect(renderToStaticMarkup(<Person name="𠮷田 太郎" email="taro@example.com" />)).toContain(">𠮷太<")
  // Without a name the email stands in, with "No name set" below.
  const unnamed = renderToStaticMarkup(<Person email="indah.kusuma@example.com" />)
  expect(unnamed).toContain(">IK<")
  expect(unnamed).toContain(">indah.kusuma@example.com<")
  expect(unnamed).toContain(">No name set<")
  // A blank name is no name.
  expect(renderToStaticMarkup(<Person name="   " email="sari@nusantara.example" />)).toContain(">No name set<")
  // "(you)" follows the name it belongs to.
  expect(renderToStaticMarkup(<Person name="Ratna Wibowo" email="ratna@noovoleum.example" you />))
    .toMatch(/Ratna Wibowo<span[^>]*> \(you\)<\/span>/)
  // A picture address replaces the initials; the initials stay in the markup for when it fails to load.
  const pictured = renderToStaticMarkup(<Person name="Sari Wulandari" email="sari@nusantara.example" picture="https://photos.example/sari.png" />)
  expect(pictured).toContain('src="https://photos.example/sari.png"')
  expect(pictured).toContain(">SW<")
  expect(renderToStaticMarkup(<Person name="Sari Wulandari" email="sari@nusantara.example" />)).not.toContain("<img")
})

test("console pages use shared UI and no left stripes", () => {
  const rules = {
    table: /<table(?=[\s/>])/g,
    sdk: /["'`]@ui-sdk\/react(?=[/"'`])/g,
    private: /["'`](?:[^"'`\s]*\/)?components\/ui(?=[/"'`])/g,
    border: /\bborder-[ls]-(?![01](?![\w.])|transparent\b)|\bborderLeft|\bborder-left\b/g,
    shadow: /\binset[ _]+[1-9]\d*(?:\.\d+)?(?:px|rem|em)?[ _]+0(?![\d.])|\binset-shadow-\[[1-9]/g,
  }
  const hits: string[] = []
  const cwd = "web/src/console"
  for (const file of new Bun.Glob("**/*.{ts,tsx,css}").scanSync({ cwd })) {
    const source = readFileSync(`${cwd}/${file}`, "utf8")
    for (const [name, pattern] of Object.entries(rules)) {
      for (const _ of source.matchAll(pattern)) hits.push(`${file}: ${name}`)
    }
  }
  // Existing exceptions only. Remove an entry when its last use goes away.
  expect(hits.sort()).toEqual(["dev/design-system/primitives.tsx: table"])
})
