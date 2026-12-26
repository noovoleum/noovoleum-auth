import { useId, useState, type ReactNode } from "react"
import { Search } from "lucide-react"
import { cn } from "./cn.js"
import { Button } from "./button.js"
import { Input } from "./input.js"

type Search = { value: string; onChange: (value: string) => void; label: string; placeholder?: string }

type ListToolbarProps = {
  /** The views and filters, from the start of the line. */
  children?: ReactNode
  /** A search over what is loaded. At the end of the line; on a phone behind a button, and closing it clears the search. */
  search?: Search
  actions?: ReactNode
  className?: string
}

function Field({ search, autoFocus, id }: { search: Search; autoFocus?: boolean; id?: string }) {
  return (
    <div className="relative min-w-0">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        id={id}
        type="search"
        autoFocus={autoFocus}
        aria-label={search.label}
        placeholder={search.placeholder}
        value={search.value}
        onChange={(e) => search.onChange(e.target.value)}
        className="pl-9"
      />
    </div>
  )
}

/** One line over a list: views, actions and the search. The page owns the state. */
function ListToolbar({ children, actions, search, className }: ListToolbarProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div data-slot="list-toolbar" className={cn("flex flex-wrap items-center gap-x-2 gap-y-2", className)}>
      {children}
      {actions}
      {search && (
        <>
          <div className="ml-auto hidden max-w-sm flex-1 basis-64 lg:block"><Field search={search} /></div>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={search.label}
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            className="ml-auto lg:hidden"
            onClick={() => { setOpen(!open); if (open) search.onChange("") }}
          >
            <Search />
          </Button>
          {open && <div id={id} className="basis-full lg:hidden"><Field search={search} autoFocus id={id} /></div>}
        </>
      )}
    </div>
  )
}

export { ListToolbar, type ListToolbarProps }
