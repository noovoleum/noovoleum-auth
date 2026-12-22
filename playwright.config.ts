// End-to-end journeys against a real, seeded Auth server (e2e/stack.ts). The per-page suites with synthetic HTTP
// fixtures are separate: test/*.browser.py.   bun run build && bun run e2e
import { defineConfig, devices } from "@playwright/test"
import { IDP, ORIGIN } from "./e2e/people.ts"

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/results",
  // One server and one database for the run: journeys run in order. No retries: each one changes that database.
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  // A step-up code is used once, so a journey may wait for the next 30-second authenticator window.
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: ORIGIN, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: "bun e2e/stack.ts",
    url: `${IDP}/ready`,
    timeout: 180_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 20_000 },
    stdout: "pipe",
  },
})
