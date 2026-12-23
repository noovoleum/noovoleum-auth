"use client"
// @noovoleum/ui — Noovoleum design standards, owned by noovoleum-auth.
// What every Noovoleum frontend renders: brand marks, theme, and the app shell (./app-shell.tsx).
// Styling = Tailwind v4 utilities over the tokens in ./styles.css (consumers @import it and @source this package).
import { AppIcon } from "./app-icon.js"
import { cn } from "./cn.js"

export { AppIcon, cn }
export { AppShell, ScopeSelector } from "./app-shell.js"
export type { Crumb, NavGroup, NavItem, ScopeItem, ShellAccount, ShellApp } from "./app-shell.js"
export { setTheme, THEME_BOOT_SCRIPT, ThemeToggle, useHtmlDark } from "./theme.js"

// ---------- brand ----------

export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground", className)}>
      <AppIcon appId="auth" className="size-[70%] text-primary-foreground" />
    </span>
  )
}
