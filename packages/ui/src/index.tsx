"use client"
// @noovoleum/ui — Noovoleum design standards, owned by noovoleum-auth.
// What every Noovoleum frontend renders: brand marks, theme, controls and the app shell.
// Styling = Tailwind v4 utilities over the tokens in ./styles.css (consumers @import it and @source this package).
import { AppIcon } from "./app-icon.js"
import { cn } from "./cn.js"

export { AppIcon, cn }
export { AppShell, ScopeSelector } from "./app-shell.js"
export type { Crumb, NavGroup, NavItem, ScopeItem, ShellAccount, ShellApp } from "./app-shell.js"
export { setTheme, THEME_BOOT_SCRIPT, ThemeToggle, useHtmlDark } from "./theme.js"

export * from "./alert.js"
export * from "./alert-dialog.js"
export * from "./avatar.js"
export * from "./badge.js"
export * from "./button.js"
export * from "./card.js"
export * from "./checkbox.js"
export * from "./collapsible.js"
export * from "./command.js"
export * from "./dialog.js"
export * from "./dropdown-menu.js"
export * from "./empty-state.js"
export * from "./field.js"
export * from "./hover-card.js"
export * from "./input.js"
export * from "./label.js"
export * from "./list-toolbar.js"
export * from "./native-select.js"
export * from "./otp-input.js"
export * from "./pagination.js"
export * from "./person.js"
export * from "./popover.js"
export * from "./query-state.js"
export * from "./radio-group.js"
export * from "./scroll-area.js"
export * from "./select.js"
export * from "./separator.js"
export * from "./sheet.js"
export * from "./skeleton.js"
export * from "./switch.js"
export * from "./table.js"
export * from "./tabs.js"
export * from "./textarea.js"
export * from "./toast.js"
export * from "./toggle.js"
export * from "./toggle-group.js"
export * from "./tooltip.js"

// ---------- brand ----------

export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground", className)}>
      <AppIcon appId="auth" className="size-[70%] text-primary-foreground" />
    </span>
  )
}
