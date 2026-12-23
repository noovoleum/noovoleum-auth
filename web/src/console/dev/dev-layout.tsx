import { useCallback, useState } from "react"
import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Link, Outlet, useLocation } from "@tanstack/react-router"
import { AppShell } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { meAtom } from "../data"
import { accountOf, AUTH_APP, developerEntries, developerNav, isAt, Jump, linkTo, MeContext, useShellApps, Version } from "../shell"

// Some Developer pages are public, so nobody waits for the session lookup to read them. The same shell stays when the
// session arrives: it only gains the account, search and the pages this person can read, and the page keeps its state.
export function DevLayout() {
  const session = useAtomValue(meAtom)
  const me = AsyncResult.isSuccess(session) ? session.value : undefined
  const apps = useShellApps(me)
  const pathname = useLocation({ select: (l) => l.pathname })
  const [finding, setFinding] = useState(false)
  const find = useCallback(() => setFinding((o) => !o), [])
  const here = developerEntries(me).find((e) => isAt(e, pathname))
  return (
    <MeContext.Provider value={me ?? null}>
      {/* Scalar's layout owns its sidebar and scrolling, so /dev/api must be the whole page below the app bar. */}
      <AppShell app={AUTH_APP} apps={apps} appsFooter={<Link to="/">{me ? "All my apps" : "Open the console"}</Link>}
        crumbs={[{ label: "Developer", link: linkTo({ to: "/dev" }) }, ...(here && !here.exact ? [{ label: here.title }] : [])]}
        nav={developerNav(me, pathname)} footer={<Version me={me} />} fullBleed={pathname.startsWith("/dev/api")}
        onSearch={me && find} account={me && accountOf(me)}
        actions={!me && !AsyncResult.isInitial(session) && <Button asChild variant="outline" size="sm"><Link to="/sign-in">Sign in</Link></Button>}>
        <Outlet />
      </AppShell>
      {me && <Jump open={finding} onOpenChange={setFinding} />}
    </MeContext.Provider>
  )
}
