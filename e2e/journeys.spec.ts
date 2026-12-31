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
/** Instance settings is a separate area, opened from the foot of the sidebar. */
async function openPlatform(page: Page, name: string) {
  await page.getByRole("link", { name: "Instance settings", exact: true }).click()
  await page.getByRole("link", { name, exact: true }).click()
}
/** Answer the step-up dialog with the person's next unused authenticator code. A dialog that sends its action with no proof shows
 *  only its own button until the server asks (CONSOLE §3): press that first, and the code comes after it. */
async function stepUp(page: Page, title: string, person: Person) {
  const dialog = page.getByRole("dialog", { name: title })
  await expect(dialog).toBeVisible()
  const own = dialog.getByRole("button", { name: title.split(" ")![0]!, exact: true })
  if ((await own.count()) === 1 && (await dialog.getByLabel("Authenticator code", { exact: true }).count()) === 0) await own.click()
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
  await openOrg(page, "Brantika Retail")
  await expect(page).toHaveURL(/\/members$/)
  await expect(page.getByText(PEOPLE.devi.email, { exact: true })).toBeVisible()
  await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeHidden()
})

test("Members opens for every kind of viewer", async ({ browser }) => {
  // The page once needed a role list that the server refuses to platform and custom roles.
  for (const [person, org, someone, canAdd] of [
    [PEOPLE.sari, "Nusantara Energi", PEOPLE.devi, false],
    [PEOPLE.budi, "Nusantara Energi", PEOPLE.devi, false],
    [PEOPLE.ratna, "Noovoleum", PEOPLE.dewi, true],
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

for (const person of [PEOPLE.devi, PEOPLE.ratna]) {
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
    await page.getByRole("button", { name: `Actions for ${PEOPLE.putri.email}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Edit roles", exact: true }).click()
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

    await page.getByRole("button", { name: `Actions for ${PEOPLE.putri.email}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click()
    await hold(page, page.getByRole("alertdialog", { name: `Remove ${PEOPLE.putri.name}?` }).getByRole("button", { name: `Remove ${PEOPLE.putri.name}`, exact: true }))
    await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible() // a surviving row: the list is there
    await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden() // the list itself has let her go
    await page.reload()
    await expect(page.getByText(PEOPLE.sari.email, { exact: true })).toBeVisible()
    await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden()
  })
}

test("give staff access to an app in the Noovoleum organization", async ({ page, browser }) => {
  await signIn(page, PEOPLE.ratna)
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
  const openRoles = () => page.getByRole("link", { name: "Roles", exact: true }).first().click()
  const role = page.getByRole("row", { name: /Nexus reader/ })
  await openRoles()
  await expect(button(page, "New role")).toBeDisabled()
  await page.getByRole("link", { name: "Apps and features", exact: true }).click()
  for (const action of ["read", "command"]) await page.getByRole("checkbox", { name: `nexus:box:${action}`, exact: true }).click()
  await button(page, "Save").click()
  await expect(page.getByText("Apps and features saved.", { exact: false }).first()).toBeVisible() // the toast, and its announcement to screen readers
  await page.getByRole("link", { name: "Back to app", exact: true }).click()
  await openRoles()
  await page.getByRole("link", { name: "New role", exact: true }).click()
  await page.getByLabel("Name", { exact: true }).fill("Nexus reader")
  await expect(page.getByRole("checkbox", { name: "nexus:box:read", exact: true })).toBeEnabled()
  await expect(page.getByRole("region", { name: /^(Auth|Single sign-on)/ })).toHaveCount(0) // also not as a folded app
  await expect(page.getByRole("checkbox", { name: /^(auth|sso):/ })).toHaveCount(0)
  await page.getByRole("checkbox", { name: "nexus:box:read", exact: true }).click()
  await button(page, "Save role").click()
  await page.getByRole("tab", { name: /^People/ }).click() // a role has this tab once it is stored
  await openRoles()
  await expect(role.getByText("Nobody", { exact: true })).toBeVisible()
  await role.getByRole("link", { name: "Nexus reader", exact: true }).click()
  await page.getByRole("tab", { name: /^People/ }).click()
  await page.getByRole("combobox", { name: "Search people", exact: true }).fill("putri")
  await page.getByRole("option", { name: new RegExp(`^${PEOPLE.putri.name}`) }).click()
  await button(page, "Save people").click()
  await expect(page.getByText("No changes", { exact: true })).toBeVisible()
  await openRoles()
  await expect(role.getByText("1 person", { exact: true })).toBeVisible()
  await nexus("1 of 2 granted")

  // Editing what the role allows reaches the people who hold it.
  await role.getByRole("link", { name: "Nexus reader", exact: true }).click()
  await page.getByRole("checkbox", { name: "nexus:box:command", exact: true }).click()
  const unsaved = page.getByRole("region", { name: "Unsaved changes", exact: true })
  await button(unsaved, "Save role").click()
  await expect(unsaved).toBeHidden()
  await nexus("2 of 2 granted")

  // The same role, taken away from the person's side.
  await page.getByRole("link", { name: "Members", exact: true }).click()
  await page.getByRole("button", { name: `Actions for ${PEOPLE.putri.email}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Edit roles", exact: true }).click()
  const option = page.getByRole("option", { name: /^Nexus reader/ })
  await expect(option).toHaveAttribute("aria-checked", "true")
  await option.click()
  await button(page, "Save roles").click()
  await expect(option).toHaveAttribute("aria-checked", "false")
  await nexus("0 of 2 granted")
  await openRoles()
  await role.getByRole("link", { name: "Nexus reader", exact: true }).click()
  await hold(page, button(page, "Delete Nexus reader"))
  await expect(page.getByText("No app roles yet", { exact: true })).toBeVisible() // the built-in roles stay
  await expect(role).toHaveCount(0)

  await page.getByRole("link", { name: "Members", exact: true }).click()
  await page.getByRole("button", { name: `Actions for ${PEOPLE.putri.email}`, exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Remove", exact: true })).toBeVisible() // the list is in
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click()
  await hold(page, page.getByRole("alertdialog", { name: `Remove ${PEOPLE.putri.name}?` }).getByRole("button", { name: `Remove ${PEOPLE.putri.name}`, exact: true }))
  await expect(page.getByText(PEOPLE.putri.email, { exact: true })).toBeHidden()
  await page.getByRole("button", { name: `Actions for ${PEOPLE.dewi.email}`, exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Edit roles", exact: true })).toBeVisible() // the menu is open, then what it holds
  await expect(page.getByRole("menuitem", { name: "Remove", exact: true })).toHaveCount(0) // instance admins are managed on their own page
  await page.keyboard.press("Escape")
  await context.close()
})

test("register an application", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await signIn(page, PEOPLE.ratna)
  await openPlatform(page, "Applications")
  await page.getByRole("link", { name: "Register application", exact: true }).click()
  await page.getByLabel("App ID", { exact: true }).fill("fieldops")
  await page.getByLabel("API audience", { exact: true }).fill("https://fieldops.example")
  await page.getByLabel("Redirect URIs (optional)", { exact: true }).fill("https://fieldops.example/callback")
  await button(page, "Register application").click()
  const registered = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/v1/engine/apps/fieldops") && r.ok())
  await stepUp(page, "Register fieldops", PEOPLE.ratna)
  const { client_secret: secret } = await (await registered).json() as { client_secret: string }
  await expect(heading(page, "Application registered")).toBeVisible()
  await button(page, "Copy client secret").click()
  // Against what the server issued; only true or false reaches the report.
  await expect.poll(async () => !!secret && await page.evaluate(() => navigator.clipboard.readText()) === secret).toBe(true)
  expect((await page.content()).includes(secret)).toBe(true)
  await page.getByRole("link", { name: "Open client", exact: true }).click()
  await expect(page.getByText("https://fieldops.example", { exact: true })).toBeVisible()
  expect((await page.content()).includes(secret)).toBe(false)
  await expect(page.getByText("https://fieldops.example/callback", { exact: true })).toBeVisible()
})

test("make a user an instance admin, and approve a role asked for through the API", async ({ page, browser }) => {
  await signIn(page, PEOPLE.ratna)
  await openPlatform(page, "Instance admins")
  const staff = page.getByRole("list", { name: "Instance admins" }).getByRole("listitem")
  const sari = staff.filter({ hasText: PEOPLE.sari.email })
  // Any user, from the list, directly.
  await button(page, "Add instance admin").click()
  await button(page, `Add ${PEOPLE.sari.name}`).click()
  await page.getByRole("checkbox", { name: "Support", exact: true }).click()
  await button(page, "Save roles").click()
  await stepUp(page, `Change instance roles for ${PEOPLE.sari.name}`, PEOPLE.ratna)
  await expect(sari).toHaveText(`${PEOPLE.sari.name}${PEOPLE.sari.email}SupportChange roles`)

  // A request grants nothing by itself.
  const users = await (await page.request.get(`/v1/engine/users?q=${encodeURIComponent(PEOPLE.sari.email)}`)).json()
  const code = await (await fetch(`${IDP}/totp?email=${encodeURIComponent(PEOPLE.ratna.email)}`)).text()
  const asked = await page.request.post("/v1/engine/elevation-requests", { headers: { origin: new URL(page.url()).origin },
    data: { user_id: users.items[0].id, roles: ["platform_auditor"], method: "totp", code } })
  expect(asked.ok(), await asked.text()).toBe(true)
  await page.reload()
  await expect(sari).toHaveText(`${PEOPLE.sari.name}${PEOPLE.sari.email}SupportChange roles`)

  const context = await browser.newContext()
  const approver = await context.newPage()
  await signIn(approver, PEOPLE.dewi)
  await openPlatform(approver, "Instance admins")
  await button(approver, `Approve access for ${PEOPLE.sari.name}`).click()
  await stepUp(approver, `Approve access for ${PEOPLE.sari.name}`, PEOPLE.dewi)
  // Status, subject, roles, requester, decider: who asked and who decided are both on record.
  const cells = approver.getByRole("region", { name: "Recent access requests" }).getByRole("row", { name: new RegExp(PEOPLE.sari.name) }).getByRole("cell")
  await expect(cells.nth(0)).toHaveText("Approved")
  await expect(cells.nth(2)).toHaveText("Auditor")
  await expect(cells.nth(3)).toHaveText(PEOPLE.ratna.name)
  await expect(cells.nth(4)).toHaveText(PEOPLE.dewi.name)
  await context.close()

  await page.reload()
  // Exactly the role that was asked for.
  await expect(sari).toHaveText(`${PEOPLE.sari.name}${PEOPLE.sari.email}AuditorSupportChange roles`)
})

test("filter the audit log", async ({ page }) => {
  await signIn(page, PEOPLE.devi)
  await openOrg(page, "Nusantara Energi")
  await page.getByRole("link", { name: "Audit log", exact: true }).click()
  const rows = page.locator("button[data-audit-row]")
  const kinds = () => rows.evaluateAll((all) => [...new Set(all.map((r) => r.getAttribute("data-audit-row")!.split(".")[0]))].sort())
  await expect.poll(async () => (await kinds()).length).toBeGreaterThan(1)
  const all = await rows.count()
  await button(page, "More filters").click()
  await page.getByLabel("Action prefix", { exact: true }).fill("role.")
  await button(page, "Apply").click()
  await expect.poll(kinds).toEqual(["role"])
  await page.getByLabel("Search event names", { exact: true }).fill("no such event")
  await button(page, "Apply").click()
  await expect(page.getByText("No matching audit events", { exact: true })).toBeVisible()
  await button(page, "Clear filters").click()
  await expect(rows).toHaveCount(all)
})

test("add a passkey, then add a third owner with it: no approval, no code", async ({ page }) => {
  // A real WebAuthn ceremony on both sides: Chromium's virtual authenticator answers the prompts.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("WebAuthn.enable")
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
  await signIn(page, PEOPLE.ratna)
  await page.goto("/account/security")
  await button(page, "Add passkey").click()
  const adding = page.getByRole("dialog", { name: "Add a passkey" })
  const code = await (await fetch(`${IDP}/totp?email=${encodeURIComponent(PEOPLE.ratna.email)}`)).text()
  await adding.getByLabel("Authenticator code", { exact: true }).pressSequentially(code)
  await button(adding, "Create passkey").click()
  await expect(adding).toBeHidden()
  await expect(page.getByText("Passkeys · 1 added")).toBeVisible()

  await page.goto("/system/staff")
  await button(page, "Add instance admin").click()
  await button(page, `Add ${PEOPLE.budi.name}`).click()
  await page.getByRole("checkbox", { name: "Instance owner", exact: true }).click()
  await button(page, "Save roles").click()
  const confirm = page.getByRole("dialog", { name: `Change instance roles for ${PEOPLE.budi.name}` })
  await button(confirm, "Confirm with passkey").click()
  await expect(confirm).toBeHidden()
  await page.reload()
  await expect(page.getByRole("list", { name: "Instance admins" }).getByRole("listitem").filter({ hasText: PEOPLE.budi.email })).toContainText("Instance owner")
  await expect(page.getByText("3 of at most 3", { exact: true })).toBeVisible()
})
