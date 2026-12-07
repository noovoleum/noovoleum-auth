import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react"
import {
  AlertDialog, AlertDialogCancel, AlertDialogClose, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

// "Confirm"-level actions need a deliberate gesture: typed text (irreversible), press-and-hold
// (removals that can be redone) or double-click (small reversible rows). Hold and double leave errors
// to the caller; type mode can show the caller's error inside its still-open dialog.
const HOLD_MS = 1200
const ARM_MS = 3000
const NUDGE_MS = 2500
// Phone and coarse-pointer controls are at least 44 px tall.
const TOUCH = "max-md:h-11 pointer-coarse:h-11"

type ConfirmButtonProps = Omit<ComponentProps<typeof Button>, "type" | "onClick" | "children" | "asChild"> & {
  label: string
  mode: "type" | "hold" | "double"
  /** Type mode: the dialog heading (defaults to the label). */
  title?: string
  /** Type mode: the exact text the user must retype (defaults to the label). */
  confirmText?: string
  /** Shown in the type dialog; announced with hold/double. */
  description?: string
  /** Type mode: an action failure rendered inside the still-open dialog. */
  error?: string
  onConfirm: () => Promise<void> | void
  destructive?: boolean
}

export function ConfirmButton({ label, mode, title, confirmText, description, error, onConfirm, destructive, disabled, variant, size, className, ...props }: ConfirmButtonProps) {
  const [busy, setBusy] = useState(false)
  const [holding, setHolding] = useState(false)
  const [armed, setArmed] = useState(false)
  const [nudged, setNudged] = useState(false) // a too-short press shows "Hold to confirm" on the button itself
  const [typed, setTyped] = useState("")
  const busyRef = useRef(false)
  // What a maturing timer may act on: refreshed before paint, cleared on unmount, so a timeout that lands after a
  // disable or unmount commits sees it (useEffect cleanup alone runs too late for that).
  const live = useRef<{ disabled?: boolean, onConfirm: typeof onConfirm } | null>(null)
  const armedUntil = useRef(0) // double: the real 3 s deadline, checked at activation (not just the reset timer)
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hold = useRef<((early?: boolean) => void) | undefined>(undefined) // the single cleanup for an in-progress hold
  const hintId = useId()
  const run = async () => {
    const now = live.current
    if (!now || now.disabled || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await now.onConfirm() } catch { /* the caller reports its own errors */ } finally {
      busyRef.current = false
      if (live.current) setBusy(false)
    }
  }
  const disarm = () => { clearTimeout(armTimer.current); armedUntil.current = 0; setArmed(false) }
  const cancelHold = (early = false) => { hold.current?.(early); hold.current = undefined }
  const nudge = () => {
    setNudged(true)
    clearTimeout(nudgeTimer.current)
    nudgeTimer.current = setTimeout(() => setNudged(false), NUDGE_MS)
  }
  // A hold belongs to the input that started it: one pointer (by id) or one key. Other input never ends it.
  const startHold = (button: HTMLButtonElement, by: { pointerId: number } | { key: string }) => {
    if (disabled || busyRef.current || hold.current) return
    const pointer = "pointerId" in by ? by.pointerId : undefined
    const mine = (e: globalThis.PointerEvent) => e.pointerId === pointer
    const listeners: [string, EventListener][] = []
    const on = <E extends Event>(name: string, f: (e: E) => void) => { listeners.push([name, f as unknown as EventListener]); window.addEventListener(name, f as unknown as EventListener, true) }
    if (pointer !== undefined) {
      on<globalThis.PointerEvent>("pointermove", (e) => {
        if (!mine(e)) return
        const r = button.getBoundingClientRect()
        // Drifting off ends it; so does releasing the primary button while another stays down (chorded release
        // sends pointermove, not pointerup).
        if (!(e.buttons & 1) || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancelHold()
      })
      on<globalThis.PointerEvent>("pointerup", (e) => { if (mine(e)) cancelHold(true) })
      on<globalThis.PointerEvent>("pointercancel", (e) => { if (mine(e)) cancelHold() })
      on<globalThis.PointerEvent>("lostpointercapture", (e) => { if (mine(e)) cancelHold() })
    } else {
      on<globalThis.KeyboardEvent>("keyup", (e) => { if (e.key === (by as { key: string }).key) cancelHold(true) })
    }
    // Capture-phase blur also sees element blurs (e.g. the previously focused control as this press takes focus);
    // only the window losing focus ends the hold here. The button's own blur is handled by onBlur.
    on("blur", (e) => { if (e.target === window) cancelHold() })
    const timer = setTimeout(() => { cancelHold(); void run() }, HOLD_MS)
    hold.current = (early) => {
      clearTimeout(timer)
      for (const [name, f] of listeners) window.removeEventListener(name, f, true)
      setHolding(false)
      if (early) nudge()
    }
    setNudged(false)
    setHolding(true)
  }
  const clickDouble = () => {
    if (disabled || busyRef.current) return
    if (armedUntil.current > performance.now()) { disarm(); void run(); return }
    armedUntil.current = performance.now() + ARM_MS
    setArmed(true)
    clearTimeout(armTimer.current)
    armTimer.current = setTimeout(disarm, ARM_MS)
  }
  // Layout effects run in the commit itself, before any queued timer can observe the new props.
  useLayoutEffect(() => {
    live.current = { disabled, onConfirm }
    if (disabled) { cancelHold(); disarm() }
  })
  useLayoutEffect(() => () => {
    live.current = null
    cancelHold()
    clearTimeout(armTimer.current)
    clearTimeout(nudgeTimer.current)
  }, [])
  const holdProps = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => { if (!e.button) startHold(e.currentTarget, { pointerId: e.pointerId }) },
    onBlur: () => cancelHold(), // Tab away mid-hold: the keyup lands elsewhere
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== " " && e.key !== "Enter") return
      e.preventDefault() // no native click in hold mode
      if (!e.repeat) startHold(e.currentTarget, { key: e.key })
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
          <AlertDialogTitle>{title ?? label}</AlertDialogTitle>
          <AlertDialogDescription>{description ?? "This action cannot be undone."}</AlertDialogDescription>
        </AlertDialogHeader>
        <label className="block text-sm font-medium">Type <span className="font-mono">{target}</span> to confirm
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} className={cn("mt-1.5 font-mono", TOUCH)} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel className={TOUCH}>Cancel</AlertDialogCancel>
          <AlertDialogClose disabled={disabled || typed !== target} action={() => (disabled || typed !== target ? undefined : onConfirm())}
            className={cn(TOUCH, resolvedVariant === "destructive"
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
  // The wrapper is the button's own box (inline-flex, no extra size), so the hint below can float without moving anything.
  return <span className={mode === "hold" ? "relative inline-flex" : "contents"}>
    <Button type="button" variant={resolvedVariant} size={size}
      className={cn(mode === "hold" && "relative select-none overflow-hidden", mode === "double" && "data-armed:border-destructive data-armed:text-destructive dark:data-armed:border-destructive", className)}
      disabled={disabled || busy} aria-describedby={hintId} data-armed={armed || undefined}
      title={hint} aria-label={props["aria-label"] ?? label} {...(mode === "hold" ? holdProps : doubleProps)} {...props}>
      {mode === "hold" && <span aria-hidden className={cn("pointer-events-none absolute inset-y-0 left-0 bg-current opacity-25",
        holding ? "w-full transition-[width] duration-[1200ms] ease-linear motion-reduce:transition-none" : "w-0")} />}
      <span className={mode === "hold" ? "relative" : undefined}>{armed ? "Click again to confirm" : label}</span>
    </Button>
    {/* Floats under the button and takes no layout space: a retry must land on exactly the same target, and the
        surrounding row (e.g. a justify-between member row) must not reflow when the hint comes and goes. */}
    {mode === "hold" && <span role="status" className={cn("pointer-events-none absolute top-full left-0 z-10 mt-1 whitespace-nowrap rounded bg-popover px-1.5 py-0.5 text-xs text-popover-foreground shadow-sm", !nudged && "sr-only")}>
      {nudged ? "Hold to confirm" : ""}</span>}
    <span id={hintId} className="sr-only">{description ? `${hint}. ${description}` : hint}</span>
  </span>
}
