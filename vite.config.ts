import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import mdx from "@mdx-js/rollup"
import remarkGfm from "remark-gfm"
import rehypeSlug from "rehype-slug"
import rehypeShiki from "@shikijs/rehype"
import { fileURLToPath } from "node:url"

// A private build (`--mode private-<section>`, package.json build:web) goes to dist/developer/<section> and is served
// file by file behind one developer permission (server/developer.ts); it is never part of dist/web.
const privateSection = (mode: string) => (mode.startsWith("private-") ? mode.slice("private-".length) : undefined)

export default defineConfig(({ mode }) => {
  const section = privateSection(mode)
  return {
  ...(section && { base: "./", publicDir: false }),
  root: "web",
  plugins: [
    react(), tailwindcss(),
    // Markdown and MDX compile here, at build time, into React components: a .md file is plain Markdown, a .mdx file
    // may also use the parts in web/src/console/dev/docs. The browser only renders; it never parses or evaluates text.
    mdx({
      format: "detect",
      remarkPlugins: [remarkGfm],
      rehypePlugins: [rehypeSlug, [rehypeShiki, {
        // Colours come out as CSS variables for both themes (docs.css picks one); the highlighting itself stays here.
        themes: { light: "github-light", dark: "github-dark" }, defaultColor: false, fallbackLanguage: "plaintext",
        langs: ["ts", "tsx", "js", "jsx", "json", "bash", "go", "yaml", "http", "sql", "python", "rust", "css", "html", "diff", "plaintext"],
      }]],
    }),
  ],
  resolve: { alias: {
    "@": fileURLToPath(new URL("./web/src", import.meta.url)),
    // In-repo consumers use @noovoleum/ui from source (dogfooding the published package's exact API). The table
    // entry point is matched before the root one: it is the only part that needs React Table.
    "@noovoleum/ui/table": fileURLToPath(new URL("./packages/ui/src/data-table.tsx", import.meta.url)),
    "@noovoleum/ui": fileURLToPath(new URL("./packages/ui/src/index.tsx", import.meta.url)),
  } },
  build: {
    outDir: section ? `../dist/developer/${section}` : "../dist/web",
    ...(section && { rolldownOptions: { input: `web/${section}.html` } }),
    emptyOutDir: true,
  },
  server: { proxy: { "/api": "http://127.0.0.1:3998", "/v1": "http://127.0.0.1:3998", "/docs": "http://127.0.0.1:3998" } },
}
})
