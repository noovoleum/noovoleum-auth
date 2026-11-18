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
// Owner 2026-11-17: keep the toast surface neutral (popover bg, normal border);
// status colour appears ONLY on the icon via --tone-* tokens (≥4.5:1 on
// --popover in both themes). Description is popover-foreground at 85% — never
// muted. Literal class strings (Tailwind scans source text).
const TONE = {
  success:
    "[&_[data-icon]]:text-tone-success",
  error:
    "[&_[data-icon]]:text-tone-error",
  warning:
    "[&_[data-icon]]:text-tone-warning",
  info:
    "[&_[data-icon]]:text-tone-info",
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
