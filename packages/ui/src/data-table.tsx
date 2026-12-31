import { useId, type KeyboardEvent, type ReactNode } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Ellipsis } from "lucide-react"
import type { Column, RowData, ReactTable, StockFeatures, TableFeatures } from "@tanstack/react-table"

import { cn } from "./cn.js"
import { Button } from "./button.js"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "./dropdown-menu.js"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table.js"

/** What a column asks of the table, in its definition's `meta`: `className` goes to its heading and its cells; `phone` is
 *  where the cell sits in a phone row (the first line is `primary` and `time`, the second `secondary` and `status`, the
 *  menu spans both; `badge` sits at the end of the first line, for a list whose second line belongs to the name). A column
 *  with no `phone` is not shown on phones: the opened row repeats what it says. */
type ColumnMeta = { className?: string; phone?: "primary" | "secondary" | "status" | "badge" | "time" | "menu" }

// ponycast: v9 mixes sorting methods into Column through its feature map, which only resolves for concrete feature sets —
// a generic view component must cast once. Guarded at run time: a caller without rowSortingFeature gets plain headings.
type SortableColumn<TData extends RowData> = Column<TableFeatures & Pick<StockFeatures, "rowSortingFeature">, TData>

type Detail<TData> = {
  content: (row: TData) => ReactNode
  openId: string | null
  onOpenChange: (id: string | null) => void
}

type Count = {
  /** Rows on the page. */
  shown: number
  /** Only when the whole list is known. */
  total?: number
  /** More rows exist than are loaded (the total is unknown). */
  hasMore?: boolean
  filtered?: boolean
  /** "event", "connection": with it the count names what it counts. */
  noun?: string
  onLoadMore?: () => void
  loading?: boolean
}

/** The one line under a list: what is shown, and the way to more of it. */
function ResultCount({ shown, total, hasMore, filtered, noun }: Count) {
  const text = noun
    ? `${shown} ${noun}${shown === 1 ? "" : "s"}${filtered ? " matching the filters" : ""}`
    : hasMore ? `${shown} loaded, more exist`
    : total !== undefined && shown < total ? `${shown} of ${total} shown`
    : `${shown}${filtered ? " matching the filters" : ""}`
  return <span className="tabular-nums">{text}</span>
}

const PHONE = {
  primary: "max-lg:col-start-1 max-lg:row-start-1",
  time: "max-lg:col-start-2 max-lg:row-start-1 max-lg:text-right",
  secondary: "max-lg:col-start-1 max-lg:row-start-2 max-lg:text-muted-foreground",
  status: "max-lg:col-start-2 max-lg:row-start-2 max-lg:text-right",
  // At most a third of the screen: a long badge wraps instead of squeezing the name.
  badge: "max-lg:col-start-2 max-lg:row-start-1 max-lg:max-w-[33vw] max-lg:text-right",
  menu: "max-lg:col-start-3 max-lg:row-span-2 max-lg:row-start-1 max-lg:w-11",
} as const
// One DOM, two lines: below lg a row is a grid, with the heading row gone. The name keeps a 44px target for a finger while
// its line stays 20px tall, so the two lines sit as close as on the drawing; the target reaches into the row's own padding
// and the top of its second line, never into another row.
const PHONE_ROW = "max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto_2.75rem] max-lg:items-center max-lg:gap-x-1.5 max-lg:gap-y-0.5 max-lg:py-2.5 max-lg:pl-6"
// Below lg a cell's own width, minimum and maximum give way to the grid's columns: sizes set for desktop must not collapse or stretch it.
const PHONE_CELL = "max-lg:block max-lg:p-0 max-lg:first:pl-0 max-lg:last:pr-0 max-lg:w-auto max-lg:min-w-0 max-lg:max-w-none"

type DataTableProps<TFeatures extends TableFeatures, TData extends RowData> = {
  table: ReactTable<TFeatures, TData>
  /** Names the table for screen readers; the headings name its columns. */
  label: string
  className?: string
  tableClassName?: string
  /** Draws only the first rows, in the table's own order; the count says so. */
  limit?: number
  /** Shown instead of the table while there are no rows. */
  empty?: ReactNode
  /** A node of your own, or the count with its way to more. */
  footer?: ReactNode | Count
  rowAttrs?: (row: TData) => Record<string, unknown> | undefined
  /** Opens one row in place, under the row. Rows need stable ids (`getRowId`). The primary column's text becomes the
   *  button that opens it, so that cell must hold plain text; Escape on that button or inside the open row closes it. */
  detail?: Detail<TData>
}

function DataTable<TFeatures extends TableFeatures, TData extends RowData>({
  table, label, className, tableClassName, limit, empty, footer, rowAttrs, detail,
}: DataTableProps<TFeatures, TData>) {
  const id = useId()
  const all = table.getRowModel().rows
  const rows = limit != null ? all.slice(0, limit) : all
  const metaOf = (column: { columnDef: { meta?: unknown } }) => column.columnDef.meta as ColumnMeta | undefined
  const phone = table.getAllColumns().some((column) => metaOf(column)?.phone)
  const hasStatus = table.getAllColumns().some((column) => metaOf(column)?.phone === "status")
  const colSpan = table.getHeaderGroups()[0]?.headers.reduce((n, header) => n + header.colSpan, 0) ?? table.getAllColumns().length
  const opensFirst = detail != null && metaOf(table.getAllColumns()[0]!)?.phone === "primary"
  // A popup takes its own Escape; the row closes on the next one.
  const escape = (row: TData, rowId: string) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || !detail) return
    if ((event.target as HTMLElement).closest('[popover], [role="menu"], [role="dialog"], [role="alertdialog"]')) return
    if (document.querySelector('[data-slot="hover-card-content"], [data-slot="popover-content"]')) return
    event.stopPropagation()
    detail.onOpenChange(null)
    document.getElementById(`${id}-toggle-${rowId}`)?.focus()
  }
  const count: Count | undefined = footer != null && typeof footer === "object" && "shown" in footer ? footer as Count : undefined
  return (
    <div data-slot="data-table" className={cn("min-w-0", className)}>
      {all.length === 0 && empty != null ? empty : (
        <>
          <Table aria-label={label} className={cn(phone && "max-lg:block", tableClassName)}>
            {/* Only a table with a phone layout drops its headings there; the others scroll sideways and need them. */}
            <TableHeader className={cn(phone && "max-lg:hidden")}>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="bg-muted hover:bg-muted">
                  {headerGroup.headers.map((header, i) => {
                    const column = header.column as unknown as SortableColumn<TData>
                    const sorted = typeof column.getIsSorted === "function" ? column.getIsSorted() : false
                    const sortable = typeof column.getCanSort === "function" && column.getCanSort()
                    return (
                      <TableHead
                        key={header.id}
                        // The same side paddings as the cells, so a heading starts where its column's text starts; the one that
                        // opens rows starts under the name, past the arrow: 42px = the cell's padding, the arrow and its gap.
                        className={cn("h-[37px] bg-muted", i === 0 && opensFirst && "first:pl-[42px]", metaOf(header.column)?.className)}
                        colSpan={header.colSpan}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      >
                        {header.isPlaceholder ? null : sortable ? (
                          <button
                            type="button"
                            onClick={column.getToggleSortingHandler()}
                            className="group -mx-2 inline-flex h-9 max-w-full items-center gap-1 rounded-sm px-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span className="truncate"><table.FlexRender header={header} /></span>
                            {sorted === "asc" ? <ArrowUp className="size-3.5" />
                              : sorted === "desc" ? <ArrowDown className="size-3.5" />
                              : <ArrowUpDown className="size-3.5 opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60" />}
                          </button>
                        ) : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    )
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody className={cn(phone && "max-lg:block")}>
              {rows.map((row) => {
                const open = detail != null && row.id === detail.openId
                return [
                  <TableRow
                    key={row.id}
                    data-state={open ? "open" : undefined}
                    aria-current={open ? "true" : undefined}
                    {...rowAttrs?.(row.original)}
                    className={cn(
                      "has-aria-expanded:bg-transparent has-aria-expanded:hover:bg-muted/50",
                      phone && PHONE_ROW,
                      // The left padding is room for the arrow that opens a row; a list whose rows don't open starts at the edge.
                      phone && !opensFirst && "max-lg:pl-0",
                      open ? "bg-accent hover:bg-accent has-aria-expanded:bg-accent has-aria-expanded:hover:bg-accent" : "hover:bg-muted/50",
                    )}
                  >
                    {row.getAllCells().map((cell) => {
                      const meta = metaOf(cell.column)
                      const opens = detail != null && meta?.phone === "primary"
                      return (
                        <TableCell
                          key={cell.id}
                          className={cn(
                            meta?.className,
                            phone && PHONE_CELL,
                            phone && (meta?.phone ? PHONE[meta.phone] : "max-lg:hidden"),
                            // The second line starts under the name, past the expand arrow (16px) and its gap (10px), only when rows open.
                            phone && meta?.phone === "secondary" && opensFirst && "max-lg:pl-[26px]",
                            phone && meta?.phone === "secondary" && !hasStatus && "max-lg:col-span-2",
                          )}
                        >
                          {opens ? (
                            <button
                              type="button"
                              id={`${id}-toggle-${row.id}`}
                              data-slot="row-toggle"
                              aria-expanded={open}
                              aria-controls={open ? `${id}-detail-${row.id}` : undefined}
                              onClick={() => detail.onOpenChange(open ? null : row.id)}
                              onKeyDown={open ? escape(row.original, row.id) : undefined}
                              className="-mx-2 flex h-9 min-w-0 max-w-full items-center gap-2.5 rounded-sm px-2 text-left font-medium touch:-mt-3 touch:-mb-3 touch:h-11"
                            >
                              <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
                              <span className="min-w-0 truncate"><table.FlexRender cell={cell} /></span>
                            </button>
                          ) : (
                            <table.FlexRender cell={cell} />
                          )}
                        </TableCell>
                      )
                    })}
                  </TableRow>,
                  // The opened row starts under the name, like its heading; on a phone 50px = the row's padding, the arrow and its gap.
                  open && detail && (
                    <TableRow key={`${row.id}-detail`} id={`${id}-detail-${row.id}`} data-slot="table-detail" className="bg-accent hover:bg-accent">
                      <TableCell colSpan={colSpan} className="whitespace-normal first:pl-[42px] max-lg:first:pl-[50px]">
                        <div onKeyDown={escape(row.original, row.id)}>{detail.content(row.original)}</div>
                      </TableCell>
                    </TableRow>
                  ),
                ]
              })}
            </TableBody>
          </Table>
          {count && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-3 pt-2.5 text-sm text-muted-foreground">
              <span aria-live="polite"><ResultCount {...count} /></span>
              {count.onLoadMore && (
                <Button type="button" variant="outline" disabled={count.loading} onClick={count.onLoadMore}>
                  {count.loading ? "Loading…" : "Load more"}
                </Button>
              )}
            </div>
          )}
          {footer != null && !count && footer}
        </>
      )}
    </div>
  )
}

/** A row's actions behind one button, opened to the end of the row. */
function RowMenu({ id, label, children, disabled }: { id?: string; label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button id={id} type="button" variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} className="text-muted-foreground">
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

export { DataTable, ResultCount, RowMenu, type ColumnMeta, type DataTableProps }
