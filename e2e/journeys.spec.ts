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
    [PEOPLE.raisal, "Noovoleum", PEOPLE.dewi, true],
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

    // Two roles for one person, found by searching.
    const roles = page.getByRole("list", { name: `Roles of ${PEOPLE.putri.name}`, exact: true })
    await page.getByRole("link", { name: `Edit roles of ${PEOPLE.putri.name}`, exact: true }).click()
    await expect(heading(page, PEOPLE.putri.name)).toBeVisible()
    await page.getByRole("combobox", { name: "Search roles", exact: true }).fill("dispatch")
    await page.getByRole("option", { name: /^dispatcher/ }).click()
    await page.getByRole("combobox", { name: "Search roles", exact: true }).fill("")
    await page.getByRole("option", { name: /^admin/ }).click()
    await expect(page.getByText("2 added, not saved yet", { exact: true })).toBeVisible()
    await button(page, "Save roles").click()
    await expect(page.getByText("No changes", { exact: true })).toBeVisible()
    await page.reload() // what the server stored, not what the page remembers
    await page.getByRole("link", { name: "All members", exact: true }).click()
    await expect(roles.getByRole("listitem")).toHaveText(["admin", "dispatcher"])

    await hold(page, button(page, `Remove ${PEOPLE.putri.name}`))
    await page.reload()
    await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible()
    await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden()
  })
}

test("give staff access to an app in the Noovoleum organization", async ({ page, browser }) => {
  await signIn(page, PEOPLE.raisal)
  await openOrg(page, "Noovoleum")
  await page.getByRole("link", { name: "Members", exact: true }).click()
  await button(page, "Add member").click()
  const add = page.getByRole("dialog", { name: "Add member" })
  await add.getByLabel("Email", { exact: true }).fill(PEOPLE.putri.email)
  await expect(add.getByRole("combobox")).toHaveCount(0) // no role to choose: people join as plain members
  await button(add, "Add member").click()
  await expect(add).toBeHidden()

  // As the person themselves, on a real sign-in: what they hold in Nexus.
  const context = await browser.newContext()
  const staff = await context.newPage()
  await signIn(staff, PEOPLE.putri)
  await openOrg(staff, "Noovoleum")
  const card = staff.locator("[data-slot=card]").filter({ has: staff.getByText("nexus", { exact: true }) })
  const nexus = async (held: string) => { await staff.reload(); await expect(card.getByText(held, { exact: true })).toBeVisible() }
  await nexus("0 of 2 granted")
  // Who else is here, and so who administers Auth, is not theirs to see.
  await staff.getByRole("link", { name: "Members", exact: true }).click()
  await expect(staff.getByRole("heading", { name: "You can’t see this organization’s members", exact: true })).toBeVisible()
  await staff.getByRole("link", { name: "Overview", exact: true }).click()

  // A fresh installation allows this organization only what administers Auth: Nexus is allowed first, and nothing is lost.
  await page.getByRole("link", { name: "Roles", exact: true }).first().click()
  await expect(button(page, "New app role")).toBeDisabled()
  await page.getByRole("status").getByRole("link", { name: "Allowed permissions", exact: true }).click()
  for (const action of ["read", "command"]) await page.getByRole("checkbox", { name: `nexus:box:${action}`, exact: true }).click()
  await button(page, "Save ceiling").click()
  await expect(page.getByText("Ceiling saved.", { exact: false })).toBeVisible()
  await page.getByRole("link", { name: "Roles", exact: true }).first().click()
  await button(page, "New app role").click()
  const create = page.getByRole("dialog", { name: "New app role" })
  await create.getByLabel("Name", { exact: true }).fill("Nexus reader")
  await expect(create.getByRole("checkbox", { name: /^(auth|sso):/ })).toHaveCount(0)
  await create.getByRole("checkbox", { name: "nexus:box:read", exact: true }).click()
  await button(create, "Save role").click()
  await expect(create).toBeHidden()

  const role = page.getByRole("group", { name: "Nexus reader", exact: true })
  await expect(role.getByText("0 people", { exact: true })).toBeVisible()
  await button(role, "People with Nexus reader").click()
  const people = page.getByRole("dialog", { name: "People with Nexus reader" })
  await people.getByRole("combobox", { name: "Search people", exact: true }).fill("putri")
  await people.getByRole("option", { name: new RegExp(`^${PEOPLE.putri.name}`) }).click()
  await button(people, "Save people").click()
  await expect(people.getByText("No changes", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(role.getByText("1 person", { exact: true })).toBeVisible()
  await nexus("1 of 2 granted")

  // Editing what the role allows reaches the people who hold it.
  await button(role, "Edit Nexus reader").click()
  const edit = page.getByRole("dialog", { name: "Edit Nexus reader" })
  await edit.getByRole("checkbox", { name: "nexus:box:command", exact: true }).click()
  await button(edit, "Save role").click()
  await expect(edit).toBeHidden()
  await nexus("2 of 2 granted")

  // The same role, taken away from the person's side.
  await page.getByRole("link", { name: "Members", exact: true }).click()
  await page.getByRole("link", { name: `Edit roles of ${PEOPLE.putri.name}`, exact: true }).click()
  const option = page.getByRole("option", { name: /^Nexus reader/ })
  await expect(option).toHaveAttribute("aria-checked", "true")
  await option.click()
  await button(page, "Save roles").click()
  await expect(option).toHaveAttribute("aria-checked", "false")
  await nexus("0 of 2 granted")
  await page.getByRole("link", { name: "Roles", exact: true }).first().click()
  await hold(page, button(role, "Delete Nexus reader"))
  await expect(page.getByRole("heading", { name: "No app roles yet", exact: true })).toBeVisible()

  await page.getByRole("link", { name: "Members", exact: true }).click()
  await expect(button(page, `Remove ${PEOPLE.dewi.name}`)).toHaveCount(0) // platform staff are managed on their own page
  await hold(page, button(page, `Remove ${PEOPLE.putri.name}`))
  await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden()
  await context.close()
})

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
