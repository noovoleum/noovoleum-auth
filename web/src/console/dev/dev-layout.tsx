import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { meAtom } from "../data"
import { Link, Outlet, useLocation } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { ArrowLeft, BookOpen, Boxes, FileCode2, Palette, Sun, Moon } from "lucide-react"

// Dev shell: theme toggle drives the same `html.dark` class the console uses,
// so every component previews both themes.

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"))
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
  }, [dark])
  return { dark, toggle: () => setDark((d) => !d) }
}

const NAV = [
  { to: "/dev", label: "Overview", icon: Boxes },
  { to: "/dev/design-system", label: "Design system", icon: Palette },
  { to: "/dev/docs", label: "Internal docs", icon: BookOpen },
  { to: "/dev/integration", label: "Integration", icon: BookOpen },
  { to: "/dev/api", label: "API reference", icon: FileCode2 },
] as const

export function DevLayout() {
  const { dark, toggle } = useTheme()
  const me = useAtomValue(meAtom)
  const profile = AsyncResult.isSuccess(me) ? me.value : undefined
  // /dev/api is full-bleed at an exact height: Scalar's modern layout owns its
  // internal sidebar and scrolling, so it must be the whole page below the header.
  const fullBleed = useLocation({ select: (s) => s.pathname.startsWith("/dev/api") })
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 flex h-24 flex-wrap content-center items-center gap-x-4 border-b bg-background/95 px-4 lg:h-14 lg:flex-nowrap">
        <Link to="/" className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Console
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          <Boxes className="size-4 text-primary" /> Dev
        </span>
        <nav aria-label="Developer pages" className="order-last flex min-w-0 basis-full items-center gap-1 overflow-x-auto lg:order-none lg:ml-6 lg:basis-auto">
          {NAV.filter((n) => n.to === "/dev/docs" ? profile?.devDocsRead : n.to === "/dev/design-system" ? profile?.devDesignRead : true).map((n) => (
            <Link key={n.to} to={n.to} activeOptions={{ exact: n.to === "/dev" }}
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground lg:px-3 lg:py-1.5 lg:text-sm [&.active]:bg-accent [&.active]:font-medium [&.active]:text-foreground">
              <n.icon className="hidden size-4 lg:block" /> {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
            Developer
          </span>
          <button type="button" onClick={toggle} aria-label="Toggle theme"
            className="flex size-8 items-center justify-center rounded-md hover:bg-accent">
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
        </div>
      </header>
      <main className={fullBleed ? "h-[calc(100dvh-6rem)] overflow-hidden lg:h-[calc(100dvh-3.5rem)]" : "mx-auto w-full max-w-7xl px-4 py-8"}>
        <Outlet />
      </main>
    </div>
  )
}
