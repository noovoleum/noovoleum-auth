import { Link, Outlet } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { ArrowLeft, BookOpen, Boxes, FileCode2, Palette, Sun, Moon } from "lucide-react"
import { cn } from "@/lib/utils"

// Nexus-parity dev shell: DEV-build only (see router.tsx). Theme toggle drives the
// same `html.dark` class the console uses, so every component previews both themes.

function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"))
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
  }, [dark])
  return { dark, toggle: () => setDark((d) => !d) }
}

const NAV = [
  { to: "/dev", label: "Overview", icon: Boxes, end: true },
  { to: "/dev/design-system", label: "Design system", icon: Palette },
  { to: "/dev/docs", label: "Docs", icon: BookOpen },
  { to: "/docs", label: "API reference", icon: FileCode2, external: true },
] as const

export function DevLayout() {
  const { dark, toggle } = useTheme()
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 flex h-14 items-center gap-4 border-b bg-background/95 px-4">
        <Link to="/" className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Console
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          <Boxes className="size-4 text-primary" /> Dev
        </span>
        <nav className="ml-6 flex items-center gap-1">
          {NAV.map((n) =>
            n.external ? (
              <a key={n.to} href={n.to} target="_blank" rel="noreferrer"
                className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">
                <n.icon className="size-4" /> {n.label}
              </a>
            ) : (
              <Link key={n.to} to={n.to} activeOptions={{ exact: "end" in n ? n.end : false }}
                className={({ isActive }) => cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm",
                  isActive ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}>
                <n.icon className="size-4" /> {n.label}
              </Link>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
            dev build
          </span>
          <button type="button" onClick={toggle} aria-label="Toggle theme"
            className="flex size-8 items-center justify-center rounded-md hover:bg-accent">
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}
