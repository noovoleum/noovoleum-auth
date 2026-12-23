import { expect, request, test, type Locator, type Page } from "@playwright/test"
import { IDP, PEOPLE, type Person } from "./people.ts"

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true })
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true })

async function signIn(page: Page, person: Person) {
  await page.goto("/sign-in")
  await page.getByLabel("Email").fill(person.email)
  await button(page, "Continue with SSO").click()
  await expect(heading(page, "My apps")).toBeVisible()
}
async function openOrg(page: Page, name: string) {
  await page.getByRole("button", { name: /^Switch organization/ }).click()
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click()
}
/** The sidebar opens only the group you are in; from My apps, Operations is folded. */
async function openOperations(page: Page, name: string) {
  await page.locator("summary", { hasText: "Operations" }).click()
  await page.getByRole("link", { name, exact: true }).click()
}
/** Answer the step-up dialog with the person's next unused authenticator code. */
async function stepUp(page: Page, title: string, person: Person) {
  const dialog = page.getByRole("dialog", { name: title })
  await expect(dialog).toBeVisible()
  const code = await (await fetch(`${IDP}/totp?email=${encodeURIComponent(person.email)}`)).text()
  await dialog.getByLabel("Authenticator code", { exact: true }).pressSequentially(code)
  await expect(dialog).toBeHidden()
}
/** Removals need a deliberate press and hold (web/src/console/confirm.tsx). */
async function hold(page: Page, target: Locator) {
  await target.hover()
  await page.mouse.down()
  await expect(target).toBeHidden()
  await page.mouse.up()
}

test("sign in with SSO, and sign out", async ({ page }) => {
  await page.goto("/orgs/anything/members")
  await expect(page).toHaveURL(/\/sign-in/)
  await signIn(page, PEOPLE.sari)
  // The same session held elsewhere: signing out must end it on the server, not only forget the cookie here.
  const elsewhere = await request.newContext({ storageState: await page.context().storageState() })
  const whoami = async () => (await elsewhere.get(new URL("/v1/me", page.url()).href)).status()
  expect(await whoami()).toBe(200)
  await button(page, "Account menu").click()
  await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page).toHaveURL(/\/sign-in/)
  await page.goto("/")
  await expect(page).toHaveURL(/\/sign-in/)
  expect(await whoami()).toBe(401)
  await elsewhere.dispose()
})

test("switch organization", async ({ page }) => {
  await signIn(page, PEOPLE.devi)
  await openOrg(page, "Nusantara Energi")
  await expect(heading(page, "Nusantara Energi")).toBeVisible()
  await page.getByRole("link", { name: "Members", exact: true }).click()
  await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible()
  // The page stays; the organization, and so its people, change.
  await openOrg(page, "Bangchak Retail")
  await expect(page).toHaveURL(/\/members$/)
  await expect(page.getByText(PEOPLE.devi.email, { exact: true })).toBeVisible()
  await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeHidden()
})

test("Members opens for every kind of viewer", async ({ browser }) => {
  // The page once needed a role list that the server refuses to platform and custom roles.
  for (const [person, org, someone, canAdd] of [
    [PEOPLE.sari, "Nusantara Energi", PEOPLE.devi, false],
    [PEOPLE.budi, "Nusantara Energi", PEOPLE.devi, false],
    [PEOPLE.raisal, "Noovoleum", PEOPLE.dewi, false],
  ] as const) await test.step(`${person.name} in ${org}`, async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await signIn(page, person)
    await openOrg(page, org)
    await page.getByRole("link", { name: "Members", exact: true }).click()
    await expect(page.getByText(someone.email, { exact: true })).toBeVisible()
    await expect(button(page, "Add member")).toHaveCount(canAdd ? 1 : 0)
    await context.close()
  })
})

for (const person of [PEOPLE.devi, PEOPLE.raisal]) {
  test(`add, change and remove a member as ${person === PEOPLE.devi ? "the organization's owner" : "a platform operator"}`, async ({ page }) => {
    await signIn(page, person)
    if (person === PEOPLE.devi) await openOrg(page, "Nusantara Energi")
    else {
      // Not a member of the customer organization. The directory links only members to these pages, so this is a deep link.
      await page.goto("/system/organizations")
      await page.getByRole("link", { name: /^Nusantara Energi/ }).click()
      await expect(heading(page, "Nusantara Energi")).toBeVisible()
      await page.goto(`/orgs/${new URL(page.url()).pathname.split("/").at(-1)}/overview`)
    }
    await page.getByRole("link", { name: "Members", exact: true }).click()
    await button(page, "Add member").click()
    const dialog = page.getByRole("dialog", { name: "Add member" })
    await dialog.getByLabel("Email", { exact: true }).fill(PEOPLE.putri.email)
    await button(dialog, "Add member").click()
    await expect(dialog).toBeHidden()

    const role = page.getByRole("combobox", { name: `Role of ${PEOPLE.putri.email}`, exact: true })
    await expect(role).toHaveText("member")
    await role.click()
    await page.getByRole("option", { name: "dispatcher", exact: true }).click()
    await expect(role).toHaveText("dispatcher")
    await page.reload() // what the server stored, not what the page remembers
    await expect(role).toHaveText("dispatcher")

    await hold(page, button(page, `Remove ${PEOPLE.putri.name}`))
    await page.reload()
    await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible()
    await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden()
  })
}

test("register an application", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await signIn(page, PEOPLE.raisal)
  await openOperations(page, "Applications")
  await page.getByRole("link", { name: "Register application", exact: true }).click()
  await page.getByLabel("App ID", { exact: true }).fill("fieldops")
  await page.getByLabel("API audience", { exact: true }).fill("https://fieldops.example")
  await page.getByLabel("Redirect URIs (optional)", { exact: true }).fill("https://fieldops.example/callback")
  await button(page, "Register application").click()
  const registered = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/v1/engine/apps/fieldops") && r.ok())
  await stepUp(page, "Register fieldops", PEOPLE.raisal)
  const { client_secret: secret } = await (await registered).json() as { client_secret: string }
  await expect(heading(page, "Application registered")).toBeVisible()
  await button(page, "Copy client secret").click()
  // Against what the server issued; only true or false reaches the report.
  await expect.poll(async () => !!secret && await page.evaluate(() => navigator.clipboard.readText()) === secret).toBe(true)
  expect((await page.content()).includes(secret)).toBe(true)
  await page.getByRole("link", { name: "Open client", exact: true }).click()
  await expect(page.getByText("https://fieldops.example", { exact: true })).toBeVisible()
  expect((await page.content()).includes(secret)).toBe(false)
  await page.getByRole("link", { name: "Redirect URIs", exact: true }).click()
  await expect(page.getByText("https://fieldops.example/callback", { exact: true })).toBeVisible()
})

test("request an elevation, and approve it as someone else", async ({ page, browser }) => {
  await signIn(page, PEOPLE.raisal)
  await openOperations(page, "Platform staff")
  await page.getByRole("searchbox", { name: "Find a user to add as staff" }).fill("sari")
  await button(page, `Add ${PEOPLE.sari.name}`).click()
  await page.getByRole("checkbox", { name: "Support", exact: true }).click()
  await button(page, "Request approval").click()
  await stepUp(page, `Request elevation for ${PEOPLE.sari.name}`, PEOPLE.raisal)

  // A request grants nothing by itself.
  const staff = page.getByRole("list", { name: "Platform staff" }).getByRole("listitem")
  await page.reload()
  await expect(staff.filter({ hasText: PEOPLE.dewi.email })).toBeVisible()
  await expect(staff.filter({ hasText: PEOPLE.sari.email })).toHaveCount(0)

  const context = await browser.newContext()
  const approver = await context.newPage()
  await signIn(approver, PEOPLE.dewi)
  await openOperations(approver, "Approvals")
  await button(approver, `Approve elevation for ${PEOPLE.sari.name}`).click()
  await stepUp(approver, `Approve elevation for ${PEOPLE.sari.name}`, PEOPLE.dewi)
  // Status, subject, roles, requester, decider: who asked and who decided are both on record.
  const cells = approver.getByRole("region", { name: "Recent elevation history" }).getByRole("row", { name: new RegExp(PEOPLE.sari.name) }).getByRole("cell")
  await expect(cells.nth(0)).toHaveText("Approved")
  await expect(cells.nth(2)).toHaveText("Support")
  await expect(cells.nth(3)).toHaveText(PEOPLE.raisal.name)
  await expect(cells.nth(4)).toHaveText(PEOPLE.dewi.name)
  await context.close()

  await page.reload()
  // Exactly the role that was asked for.
  await expect(staff.filter({ hasText: PEOPLE.sari.email })).toHaveText(`${PEOPLE.sari.name}${PEOPLE.sari.email}SupportChange roles`)
})

test("filter the audit log", async ({ page }) => {
  await signIn(page, PEOPLE.devi)
  await openOrg(page, "Nusantara Energi")
  await page.getByRole("link", { name: "Audit log", exact: true }).click()
  const rows = page.locator("tr[data-audit-row]")
  const kinds = () => rows.evaluateAll((all) => [...new Set(all.map((r) => r.getAttribute("data-audit-row")!.split(".")[0]))].sort())
  await expect.poll(async () => (await kinds()).length).toBeGreaterThan(1)
  const all = await rows.count()
  await page.getByLabel("Action prefix", { exact: true }).fill("role.")
  await button(page, "Apply").click()
  await expect.poll(kinds).toEqual(["role"])
  await page.getByLabel("Search", { exact: true }).fill("no such event")
  await button(page, "Apply").click()
  await expect(page.getByText("No matching audit events", { exact: true })).toBeVisible()
  await button(page, "Clear filters").click()
  await expect(rows).toHaveCount(all)
})

// Last: from here on staff sign-in uses the connection saved in this journey, and only for its email domain.
test("change the staff sign-in connection, and sign in with it", async ({ page, browser }) => {
  await signIn(page, PEOPLE.raisal)
  await openOrg(page, "Noovoleum")
  await page.getByRole("link", { name: "Single sign-on", exact: true }).click()
  await expect(page.getByText(IDP, { exact: true })).toBeVisible()
  await button(page, "Edit connection").click()
  const form = page.getByRole("region", { name: "Edit connection" })
  await form.getByLabel("Client ID", { exact: true }).fill("e2e-second")
  await form.getByLabel("New client secret", { exact: true }).fill("a-second-synthetic-secret")
  await form.getByLabel("Email domains", { exact: true }).fill("noovoleum.example")
  await button(form, "Test, then save").hover()
  await page.mouse.down() // a press and hold; the form stays, so `hold` has nothing to wait for
  await expect(page.getByRole("dialog", { name: "Test, then save" })).toBeVisible()
  await page.mouse.up()
  // The code sends the browser to the identity provider and back: the new settings are in use only because that worked.
  await stepUp(page, "Test, then save", PEOPLE.raisal)
  await expect(page.getByText("The test sign-in worked. The new settings are in use.", { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/sso$/)
  await page.reload()
  await expect(page.getByText("e2e-second", { exact: true })).toBeVisible()
  expect((await page.content()).includes("a-second-synthetic-secret")).toBe(false)

  const context = await browser.newContext()
  const fresh = await context.newPage()
  const sent = fresh.waitForRequest((r) => r.url().startsWith(`${IDP}/authorize`))
  await signIn(fresh, PEOPLE.dewi)
  expect(new URL((await sent).url()).searchParams.get("client_id")).toBe("e2e-second")
  await context.close()
})
