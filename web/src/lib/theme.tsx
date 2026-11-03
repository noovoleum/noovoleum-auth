import { useSyncExternalStore } from "react"
import { Moon, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"

// Theme = class on <html>; index.html sets it before paint. localStorage.theme overrides the OS setting.
const isDark = () => document.documentElement.classList.contains("dark")
const subs = new Set<() => void>()
const subscribe = (f: () => void) => (subs.add(f), () => subs.delete(f))
const toggle = () => {
  const dark = !isDark()
  document.documentElement.classList.toggle("dark", dark)
  localStorage.theme = dark ? "dark" : "light"
  subs.forEach((f) => f())
}

export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark)
  return (
    <Button variant="outline" size="icon" className="size-8" onClick={toggle} aria-label={dark ? "Light theme" : "Dark theme"}>
      {dark ? <Sun /> : <Moon />}
    </Button>
  )
}
