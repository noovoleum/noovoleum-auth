"use client"
import { useSyncExternalStore } from "react"
import { Moon, Sun } from "lucide-react"
import { cn } from "./cn.js"

// Theme = `dark` class on <html>; localStorage.theme overrides the OS setting. Boot script for <head>
// (set before paint, no flash): THEME_BOOT_SCRIPT.

export const THEME_BOOT_SCRIPT =
  `(()=>{let t;try{t=localStorage.theme}catch{}document.documentElement.classList.toggle("dark",(t??(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"))==="dark")})()`

const isDark = () => document.documentElement.classList.contains("dark")
const observeHtmlClass = (f: () => void) => {
  const mo = new MutationObserver(f)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => mo.disconnect()
}

// Follows html.dark from ANY writer (toggle, boot script, dev shells).
export const useHtmlDark = () => useSyncExternalStore(observeHtmlClass, isDark, () => false)

export function setTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark)
  try { localStorage.theme = dark ? "dark" : "light" } catch { /* storage blocked: theme still applies for this page */ }
}

// Every icon-only control in the app bar.
export const iconButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11 [&_svg]:size-4"

export function ThemeToggle({ className }: { className?: string }) {
  const dark = useHtmlDark()
  return (
    <button type="button" className={cn(iconButton, className)} onClick={() => setTheme(!isDark())} aria-label={dark ? "Light theme" : "Dark theme"}>
      {dark ? <Sun /> : <Moon />}
    </button>
  )
}
