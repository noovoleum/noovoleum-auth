"use client"
// @noovoleum/ui — Noovoleum design standards, owned by noovoleum-auth.
// Shared shell pieces every Noovoleum frontend renders: brand mark, theme, top bar, app switcher.
// Styling = Tailwind v4 utilities over the tokens in ./styles.css (consumers @import it and @source this package).
import { useId, useSyncExternalStore } from "react"
import type { ReactNode } from "react"
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { LayoutGrid, Moon, Sun } from "lucide-react"
import { Popover as PopoverPrimitive } from "radix-ui"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// ---------- brand ----------

export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground", className)}>
      <svg viewBox="0 0 24 24" className="size-[70%]" fill="currentColor" aria-hidden>
        <path d="M12 2c3.5 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.8 6-11Zm0 6.2c-1.8 2.3-3 4.2-3 5.8a3 3 0 0 0 6 0c0-1.6-1.2-3.5-3-5.8Z" />
      </svg>
    </span>
  )
}

// ---------- theme ----------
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

const iconButton =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md border bg-background shadow-xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:border-input dark:bg-input/30 dark:hover:bg-input/50 [&_svg]:size-4"

export function ThemeToggle({ className }: { className?: string }) {
  const dark = useHtmlDark()
  return (
    <button type="button" className={cn(iconButton, className)} onClick={() => setTheme(!isDark())} aria-label={dark ? "Light theme" : "Dark theme"}>
      {dark ? <Sun /> : <Moon />}
    </button>
  )
}

// ---------- top bar ----------

// contentClassName adjusts the inner row; apps with a side nav pass e.g. "max-w-none h-14 px-4 py-0".
export function TopBar({ children, className, contentClassName }: { children: ReactNode; className?: string; contentClassName?: string }) {
  return (
    <header className={cn("sticky top-0 z-10 border-b bg-background/80 backdrop-blur", className)}>
      <div className={cn("mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-6 py-3", contentClassName)}>{children}</div>
    </header>
  )
}

export function TopBarBrand({ icon, title, subtitle, className }: { icon?: ReactNode; title: ReactNode; subtitle?: ReactNode; className?: string }) {
  return (
    <div className={cn("mr-auto flex items-center gap-3", className)}>
      {icon ?? <Logo className="size-8" />}
      <div>
        <div className="font-heading font-semibold leading-tight">{title}</div>
        {subtitle && <div className="text-xs text-muted-foreground">{subtitle}</div>}
      </div>
    </div>
  )
}

// ---------- app switcher ----------
// The cross-app launcher. Apps come from noovoleum-auth's registry (what the signed-in user may open).

export type SwitcherApp = { id: string; title: string; href: string; description?: string; icon?: ReactNode }

export function AppSwitcher({ apps, current, onSelect, footer, className }: {
  apps: SwitcherApp[]
  current?: string
  // SPA hosts pass onSelect for client-side navigation; without it, non-current entries are plain links.
  onSelect?: (id: string) => void
  footer?: ReactNode
  className?: string
}) {
  const headingId = useId()
  const entry = "flex w-full items-start gap-2 rounded-md p-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger className={cn(iconButton, "data-[state=open]:bg-accent", className)} aria-label="Switch app">
        <LayoutGrid />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content align="end" sideOffset={6} aria-labelledby={headingId}
          className="z-50 max-h-(--radix-popover-content-available-height) w-[26rem] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border bg-popover p-2 text-popover-foreground shadow-md outline-none motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0">
          <p id={headingId} className="px-2 pb-1.5 pt-1 text-xs font-medium text-muted-foreground">Noovoleum apps</p>
          <nav className="grid grid-cols-2 gap-1">
            {apps.map((a) => {
              const active = a.id === current
              const body = (
                <>
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-md border bg-muted/50 [&_svg]:size-4", active && "border-primary/40 text-primary")}>
                    {a.icon ?? <LayoutGrid />}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-medium leading-tight [overflow-wrap:anywhere] [text-wrap:balance]">{a.title}</span>
                    {a.description && <span className="mt-0.5 block text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere] [text-wrap:pretty]">{a.description}</span>}
                  </span>
                </>
              )
              // The current app never navigates (a reload would drop the host's in-page state); it just closes the menu.
              if (active || onSelect) {
                return (
                  <PopoverPrimitive.Close key={a.id} aria-current={active ? "page" : undefined} className={cn(entry, active && "bg-accent")}
                    onClick={active ? undefined : () => onSelect?.(a.id)}>
                    {body}
                  </PopoverPrimitive.Close>
                )
              }
              return <a key={a.id} href={a.href} className={entry}>{body}</a>
            })}
          </nav>
          {footer && <div className="mt-1 border-t px-2 pt-2 text-xs text-muted-foreground">{footer}</div>}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
