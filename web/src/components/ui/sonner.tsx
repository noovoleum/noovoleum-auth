"use client"

import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { useHtmlDark } from "@/lib/theme"

// Theme follows the app's html.dark class (no next-themes provider in this app).
// Each status gets a tinted surface, a 4px accent edge and a tinted icon from the
// --tone-* tokens (≥4.5:1 on --popover in both themes). Description text is
// popover-foreground at 85% — never muted — so it stays readable in light mode.
// Literal class strings (Tailwind scans source text — no interpolated class names).
const TONE = {
  success:
    "[--normal-bg:color-mix(in_oklab,var(--tone-success)_6%,var(--popover))] [--normal-border:color-mix(in_oklab,var(--tone-success)_45%,var(--border))] border-l-4! border-l-tone-success! [&_[data-icon]]:text-tone-success",
  error:
    "[--normal-bg:color-mix(in_oklab,var(--tone-error)_6%,var(--popover))] [--normal-border:color-mix(in_oklab,var(--tone-error)_45%,var(--border))] border-l-4! border-l-tone-error! [&_[data-icon]]:text-tone-error",
  warning:
    "[--normal-bg:color-mix(in_oklab,var(--tone-warning)_6%,var(--popover))] [--normal-border:color-mix(in_oklab,var(--tone-warning)_45%,var(--border))] border-l-4! border-l-tone-warning! [&_[data-icon]]:text-tone-warning",
  info:
    "[--normal-bg:color-mix(in_oklab,var(--tone-info)_6%,var(--popover))] [--normal-border:color-mix(in_oklab,var(--tone-info)_45%,var(--border))] border-l-4! border-l-tone-info! [&_[data-icon]]:text-tone-info",
}

const Toaster = ({ ...props }: ToasterProps) => {
  const dark = useHtmlDark()

  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      className="toaster group"
      visibleToasts={4}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      toastOptions={{
        classNames: {
          icon: "self-start mt-0.5",
          title: "font-medium! text-popover-foreground!",
          description: "text-popover-foreground/85!",
          ...TONE,
          actionButton: "bg-primary! text-primary-foreground!",
          cancelButton: "bg-muted! text-foreground!",
        },
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
