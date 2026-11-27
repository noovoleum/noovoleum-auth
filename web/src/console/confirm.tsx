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
  const busyRef = useRef(false)
  const armedUntil = useRef(0) // double: the real 3 s deadline, checked at activation (not just the reset timer)
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hold = useRef<(() => void) | undefined>(undefined) // the single cleanup for an in-progress hold
  const hintId = useId()
  const run = async () => {
    if (disabled || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await onConfirm() } catch { /* the caller reports its own errors */ } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const disarm = () => { clearTimeout(armTimer.current); armedUntil.current = 0; setArmed(false) }
  const cancelHold = () => { hold.current?.(); hold.current = undefined }
  const startHold = (button: HTMLButtonElement, pointerId?: number) => {
    if (disabled || busyRef.current || hold.current) return
    // Touch/pen capture the pointer to the button, which suppresses pointerleave; release it so drift cancels.
    if (pointerId !== undefined && button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId)
    const outside = (e: globalThis.PointerEvent) => {
      if (pointerId !== undefined && e.pointerId !== pointerId) return
      const r = button.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancelHold()
    }
    const end = (e: Event) => {
      // Capture-phase blur also sees element blurs (e.g. the previously focused control as this press takes focus);
      // only the window losing focus ends the hold here. The button's own blur is handled by onBlur.
      if (e.type === "blur" && e.target !== window) return
      if (!(e instanceof globalThis.PointerEvent) || pointerId === undefined || e.pointerId === pointerId) cancelHold()
    }
    const timer = setTimeout(() => { cancelHold(); void run() }, HOLD_MS)
    const events = ["pointerup", "pointercancel", "keyup", "blur"] as const
    for (const name of events) window.addEventListener(name, end, true)
    window.addEventListener("pointermove", outside, true)
    hold.current = () => {
      clearTimeout(timer)
      for (const name of events) window.removeEventListener(name, end, true)
      window.removeEventListener("pointermove", outside, true)
      setHolding(false)
    }
    setHolding(true)
  }
  const clickDouble = () => {
    if (disabled || busyRef.current) return
    if (armedUntil.current > Date.now()) { disarm(); void run(); return }
    armedUntil.current = Date.now() + ARM_MS
    setArmed(true)
    clearTimeout(armTimer.current)
    armTimer.current = setTimeout(disarm, ARM_MS)
  }
  // A later disable (or unmount) abandons any gesture in progress.
  useEffect(() => { if (disabled) { cancelHold(); disarm() } }, [disabled])
  useEffect(() => () => { cancelHold(); clearTimeout(armTimer.current) }, [])
  const holdProps = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => { if (!e.button) startHold(e.currentTarget, e.pointerId) },
    onPointerLeave: cancelHold,
    onBlur: cancelHold, // Tab away mid-hold: the keyup lands elsewhere
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== " " && e.key !== "Enter") return
      e.preventDefault() // no native click in hold mode
      if (!e.repeat) startHold(e.currentTarget)
    },
    onContextMenu: (e: MouseEvent<HTMLButtonElement>) => e.preventDefault(),
  }
  const doubleProps = {
    onClick: clickDouble,
    // A held Enter auto-repeats clicks; only separate activations count.
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault() },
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
          <AlertDialogClose disabled={disabled || typed !== target} action={() => (disabled || typed !== target ? undefined : onConfirm())}
            className={cn(resolvedVariant === "destructive"
              ? "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20"
              : "bg-primary text-primary-foreground hover:bg-primary/90")}>
            Confirm
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  }
  const hint = mode === "hold" ? "Press and hold to confirm" : armed ? "Click again to confirm" : "Click twice to confirm"
  // The hint sits outside the button (aria-describedby) so it never pollutes the accessible name.
  return <span className="contents">
    <Button type="button" variant={resolvedVariant} size={size}
      className={cn(mode === "hold" && "relative select-none overflow-hidden", mode === "double" && "data-armed:border-destructive data-armed:text-destructive dark:data-armed:border-destructive", className)}
      disabled={disabled || busy} aria-describedby={hintId} data-armed={armed || undefined}
      title={hint} aria-label={props["aria-label"] ?? label} {...(mode === "hold" ? holdProps : doubleProps)} {...props}>
      {mode === "hold" && <span aria-hidden className={cn("pointer-events-none absolute inset-y-0 left-0 bg-current opacity-25",
        holding ? "w-full transition-[width] duration-[1200ms] ease-linear motion-reduce:transition-none" : "w-0")} />}
      <span className={mode === "hold" ? "relative" : undefined}>{armed ? "Click again to confirm" : label}</span>
    </Button>
    <span id={hintId} className="sr-only">{description ? `${hint}. ${description}` : hint}</span>
  </span>
}
