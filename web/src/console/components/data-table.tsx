import type { ReactNode } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import type { Column, ReactTable, RowData, StockFeatures, TableFeatures } from "@tanstack/react-table"

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

import { cn } from "@/lib/utils"

// ponycast: v9 mixes sorting methods into Column through its feature map, which only
// resolves for concrete feature sets — a generic view component must cast once. This
// REQUIRES the caller to register rowSortingFeature (both current callers do): without
// it getIsSorted() is undefined at first render and this file crashes. getCanSort()
// still gates the sort button; display columns never show one.
type SortableColumn<TData extends RowData> = Column<TableFeatures & Pick<StockFeatures, "rowSortingFeature">, TData>

// Shared table presentation: bordered, sortable header buttons with
// aria-sort, column-class metadata, optional in-box footer and empty node.
// The caller owns the table instance (useTable), toolbar and pagination.
export function DataTable<TFeatures extends TableFeatures, TData extends RowData>({
  table,
  columnCount,
  className,
  tableClassName,
  footer,
  empty,
  rowAttrs,
}: {
  table: ReactTable<TFeatures, TData>
  columnCount: number
  className?: string
  tableClassName?: string
  footer?: ReactNode
  empty?: ReactNode
  rowAttrs?: (row: TData) => Record<string, unknown> | undefined
}) {
  const rows = table.getRowModel().rows
  return (
    <div className={cn("overflow-hidden rounded-md border bg-card", className)}>
      {rows.length === 0 && empty != null ? (
        <>{empty}</>
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table className={tableClassName}>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id} className="hover:bg-transparent">
                  {headerGroup.headers.map((header) => {
                    const column = header.column as unknown as SortableColumn<TData>
                    const sorted = column.getIsSorted()
                    const sortable = column.getCanSort()
                    const meta = header.column.columnDef.meta as { className?: string } | undefined
                    return (
                      <TableHead
                        key={header.id}
                        className={meta?.className}
                        colSpan={header.colSpan}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      >
                        {header.isPlaceholder ? null : sortable ? (
                          <button
                            type="button"
                            onClick={column.getToggleSortingHandler()}
                            className="-ml-2 inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-muted hover:text-foreground"
                          >
                            <table.FlexRender header={header} />
                            {sorted === "asc" ? <ArrowUp className="size-3.5 text-primary" />
                              : sorted === "desc" ? <ArrowDown className="size-3.5 text-primary" />
                              : <ArrowUpDown className="size-3.5 opacity-40" />}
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
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id} className="hover:bg-muted/50" {...(rowAttrs ? rowAttrs(row.original) : undefined)}>
                  {row.getAllCells().map((cell) => {
                    return (
                      <TableCell key={cell.id} className={(cell.column.columnDef.meta as { className?: string } | undefined)?.className}>
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={columnCount} className="h-20 text-center text-sm text-muted-foreground">
                    No rows.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            </Table>
          </div>
        </>
      )}
      {footer}
    </div>
  )
}
