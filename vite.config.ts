import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "node:url"

export default defineConfig(({ mode }) => {
  const design = mode === "private-design"
  return {
  ...(design && { base: "./", publicDir: false }),
  root: "web",
  plugins: [react(), tailwindcss()],
  resolve: { alias: {
    "@": fileURLToPath(new URL("./web/src", import.meta.url)),
    // In-repo consumers use @noovoleum/ui from source (dogfooding the published package's exact API).
    "@noovoleum/ui": fileURLToPath(new URL("./packages/ui/src/index.tsx", import.meta.url)),
  } },
  build: {
    outDir: design ? "../dist/developer/design" : "../dist/web",
    ...(design && { rolldownOptions: { input: "web/design.html" } }),
    emptyOutDir: true,
  },
  server: { proxy: { "/api": "http://127.0.0.1:3998", "/v1": "http://127.0.0.1:3998", "/docs": "http://127.0.0.1:3998" } },
}
})
