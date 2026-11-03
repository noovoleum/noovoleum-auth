export function Logo({ className = "size-6" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center justify-center rounded-md bg-primary text-primary-foreground ${className}`}>
      <svg viewBox="0 0 24 24" className="size-[70%]" fill="currentColor" aria-hidden>
        <path d="M12 2c3.5 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.5-6.8 6-11Zm0 6.2c-1.8 2.3-3 4.2-3 5.8a3 3 0 0 0 6 0c0-1.6-1.2-3.5-3-5.8Z" />
      </svg>
    </span>
  )
}
