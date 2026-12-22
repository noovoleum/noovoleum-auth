import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { Link, Outlet, useLocation } from "@tanstack/react-router"
import { AppShell } from "@noovoleum/ui"
import { Button } from "@/components/ui/button"
import { meAtom } from "../data"
import { AUTH_APP, ConsoleShell, developerCrumb, developerEntries, developerNav, toNav } from "../shell"

// Developer pages use the console's own shell. Some are public, so a visitor without a session gets the same
// frame with only the Developer pages in it, and nobody waits for the session lookup to read them.
export function DevLayout() {
  const me = useAtomValue(meAtom)
  const pathname = useLocation({ select: (l) => l.pathname })
  // Scalar's layout owns its sidebar and scrolling, so it must be the whole page below the app bar.
  const fullBleed = pathname.startsWith("/dev/api")
  if (AsyncResult.isSuccess(me)) return <ConsoleShell me={me.value} fullBleed={fullBleed}><Outlet /></ConsoleShell>
  const pages = toNav(developerEntries(undefined), pathname)
  const here = pages.find((p) => p.active)
  return (
    <AppShell app={AUTH_APP} fullBleed={fullBleed} nav={developerNav(undefined, pathname)}
      crumbs={[developerCrumb, ...(here && here !== pages[0] ? [{ label: here.title }] : [])]}
      appsFooter={<Link to="/">Open the console</Link>}
      actions={!AsyncResult.isInitial(me) && <Button asChild variant="outline" size="sm"><Link to="/sign-in">Sign in</Link></Button>}>
      <Outlet />
    </AppShell>
  )
}
