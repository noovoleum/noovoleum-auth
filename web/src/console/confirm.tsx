import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react"
import {
  AlertDialog, AlertDialogCancel, AlertDialogClose, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

// "Confirm"-level actions need a deliberate gesture: typed text (irreversible), press-and-hold
// (removals that can be redone) or double-click (small reversible rows). Errors are shown by the
// caller, as today; this component only gates the gesture.
const HOLD_MS = 1200
const ARM_MS = 3000

type ConfirmButtonProps = Omit<ComponentProps<typeof Button>, "type" | "onClick" | "children" | "asChild"> & {
  label: string
  mode: "type" | "hold" | "double"
  /** Type mode: the exact text the user must retype (defaults to the label). */
  confirmText?: string
  /** Shown in the type dialog; announced with hold/double. */
  description?: string
  onConfirm: () => Promise<void> | void
  destructive?: boolean
}

export function ConfirmButton({ label, mode, confirmText, description, onConfirm, destructive, disabled, variant, size, className, ...props }: ConfirmButtonProps) {
  const [busy, setBusy] = useState(false)
  const [holding, setHolding] = useState(false)
  const [armed, setArmed] = useState(false)
  const [typed, setTyped] = useState("")
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const holdingRef = useRef(false)
  const hintId = useId()
  const run = () => {
    if (disabled || busy) return
    setBusy(true)
    Promise.resolve(onConfirm()).catch(() => {}).finally(() => { setBusy(false); setArmed(false); setHolding(false) })
  }
  const stopHold = () => {
    if (!holdingRef.current) return
    holdingRef.current = false
    clearTimeout(holdTimer.current)
    setHolding(false)
    window.removeEventListener("blur", stopHold)
  }
  const startHold = () => {
    if (disabled || busy || holdingRef.current) return
    holdingRef.current = true
    setHolding(true)
    window.addEventListener("blur", stopHold)
    holdTimer.current = setTimeout(() => { holdingRef.current = false; stopHold(); run() }, HOLD_MS)
  }
  const clickDouble = () => {
    clearTimeout(armTimer.current)
    if (!armed) {
      setArmed(true)
      armTimer.current = setTimeout(() => setArmed(false), ARM_MS)
      return
    }
    run()
  }
  useEffect(() => () => {
    clearTimeout(holdTimer.current)
    clearTimeout(armTimer.current)
    window.removeEventListener("blur", stopHold)
  }, [])
  const holdProps = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => { if (!e.button) startHold() },
    onPointerUp: stopHold,
    onPointerLeave: stopHold,
    onPointerCancel: stopHold,
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) { if (e.key === " ") e.preventDefault(); startHold() }
    },
    onKeyUp: stopHold,
    onContextMenu: (e: MouseEvent<HTMLButtonElement>) => e.preventDefault(),
  }
  const resolvedVariant = variant ?? (destructive ? "destructive" : undefined)
  if (mode === "type") {
    const target = confirmText ?? label
    return <AlertDialog onOpenChange={(o) => { if (!o) setTyped("") }}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant={resolvedVariant} size={size} className={className} disabled={disabled} {...props}>{label}</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{label}</AlertDialogTitle>
          <AlertDialogDescription>{description ?? "This action cannot be undone."}</AlertDialogDescription>
        </AlertDialogHeader>
        <label className="block text-sm font-medium">Type <span className="font-mono">{target}</span> to confirm
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} className="mt-1.5 font-mono" />
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogClose disabled={typed !== target} action={() => onConfirm()}
            className={cn(resolvedVariant === "destructive"
              ? "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20"
              : "bg-primary text-primary-foreground hover:bg-primary/90")}>
            Confirm
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  }
  const hint = mode === "hold" ? "Press and hold to confirm" : "Click again to confirm"
  // The hint sits outside the button (aria-describedby) so it never pollutes the accessible name.
  return <span className="contents">
    <Button type="button" variant={resolvedVariant} size={size}
      className={cn(mode === "hold" && "relative select-none overflow-hidden", mode === "double" && "data-armed:border-destructive data-armed:text-destructive dark:data-armed:border-destructive", className)}
      disabled={disabled || busy} aria-describedby={hintId} data-armed={armed || undefined}
      {...(mode === "hold" ? holdProps : { onClick: clickDouble })} {...props}>
      {mode === "hold" && <span aria-hidden className={cn("pointer-events-none absolute inset-y-0 left-0 bg-current opacity-25",
        holding ? "w-full transition-[width] duration-[1200ms] ease-linear motion-reduce:transition-none" : "w-0")} />}
      <span className={mode === "hold" ? "relative" : undefined}>{armed ? hint : label}</span>
    </Button>
    <span id={hintId} className="sr-only">{description ? `${hint}. ${description}` : hint}</span>
  </span>
}
