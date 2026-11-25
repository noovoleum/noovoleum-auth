import { useState } from "react"
import { toast } from "@/components/ui/toast"
import {
  createColumnHelper, createFilteredRowModel, createPaginatedRowModel, createSortedRowModel,
  columnFilteringFeature, filterFn_equalsString, filterFn_includesString, globalFilteringFeature,
  rowPaginationFeature, rowSortingFeature, sortFn_alphanumeric, sortFn_text, tableFeatures, useTable,
} from "@tanstack/react-table"
import {
  AlertCircle, ArrowDown, ArrowUp, ArrowUpDown, Bell, CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft,
  ChevronsRight, Copy, Download, Eye, Info, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Settings,
  Trash2, Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Separator } from "@/components/ui/separator"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command"
import {
  Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet,
} from "@/components/ui/field"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Page, Panel, StatusBadge, Sub } from "./shared"

// ---------- buttons ----------

export function ButtonsPage() {
  const [loading, setLoading] = useState(false)
  const simulate = () => {
    setLoading(true)
    setTimeout(() => setLoading(false), 1600)
  }
  return (
    <Page title="Buttons" description="Primary is brand — use it once per view. Every destructive action confirms.">
      <div className="space-y-5">
        <div>
          <Sub>Variants</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button>Default</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Destructive</Button>
            <Button variant="link">Link</Button>
          </div>
        </div>
        <div>
          <Sub>Sizes</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button size="xs">Extra small</Button>
            <Button size="sm">Small</Button>
            <Button size="default">Default</Button>
            <Button size="lg">Large</Button>
            <Button size="icon" aria-label="Add"><Plus className="size-4" /></Button>
            <Button size="icon" variant="outline" aria-label="Upload"><Upload className="size-4" /></Button>
          </div>
        </div>
        <div>
          <Sub>States</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button disabled>Disabled</Button>
            <Button onClick={simulate} disabled={loading}>
              {loading && <Loader2 className="mr-2 size-4 animate-spin" />}
              {loading ? "Working…" : "Simulate async"}
            </Button>
          </div>
        </div>
        <div>
          <Sub>With icons</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button><Plus className="mr-2 size-4" /> New org</Button>
            <Button variant="outline"><Download className="mr-2 size-4" /> Export</Button>
            <Button variant="ghost"><Settings className="mr-2 size-4" /> Settings</Button>
            <Button variant="destructive"><Trash2 className="mr-2 size-4" /> Delete</Button>
          </div>
        </div>
      </div>
    </Page>
  )
}

// ---------- badges ----------

export function BadgesPage() {
  return (
    <Page title="Badges" description="Map domain status → variant once (StatusBadge), never per-call-site.">
      <div className="space-y-5">
        <div>
          <Sub>Variants</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge>Default</Badge>
            <Badge variant="secondary">Secondary</Badge>
            <Badge variant="destructive">Destructive</Badge>
            <Badge variant="outline">Outline</Badge>
          </div>
        </div>
        <div>
          <Sub>StatusBadge — the domain mapping</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {["Active", "Running", "Connected", "Warning", "Pending", "Maintenance", "Error", "Critical", "Offline", "Deployed"].map((s) => (
              <StatusBadge key={s} status={s} />
            ))}
          </div>
        </div>
        <div>
          <Sub>Accent styles</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge className="border-transparent bg-positive text-white">Allowed</Badge>
            <Badge className="border-transparent bg-warning text-black">Pending</Badge>
            <Badge variant="outline" className="gap-1"><CheckCircle2 className="size-3 text-positive" /> Synced</Badge>
          </div>
        </div>
      </div>
    </Page>
  )
}

// ---------- forms ----------

export function FormsPage() {
  const [switchOn, setSwitchOn] = useState(true)
  const [checked, setChecked] = useState<boolean | "indeterminate">("indeterminate")
  return (
    <Page title="Form controls" description="36px controls, 44px touch targets on phone. Field wraps label + control + description + error.">
      <div className="grid gap-6 lg:grid-cols-2">
        <FieldSet className="space-y-4">
          <Field>
            <FieldLabel htmlFor="ds-input">Text input</FieldLabel>
            <Input id="ds-input" placeholder="Enter org name…" />
            <FieldDescription>Visible to all platform admins.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="ds-search">Search</FieldLabel>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input id="ds-search" placeholder="Search members…" className="pl-8" />
            </div>
          </Field>
          <Field data-invalid>
            <FieldLabel htmlFor="ds-invalid">Invalid input</FieldLabel>
            <Input id="ds-invalid" defaultValue="not-an-email" aria-invalid />
            <FieldError>Must be a valid email address.</FieldError>
          </Field>
          <Field>
            <FieldLabel>Select</FieldLabel>
            <Select>
              <SelectTrigger><SelectValue placeholder="Pick a role…" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="owner">Owner</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="member">Member</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </FieldSet>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <Switch checked={switchOn} onCheckedChange={setSwitchOn} id="ds-switch" />
            <Label htmlFor="ds-switch">Require MFA for admins {switchOn ? "(on)" : "(off)"}</Label>
          </div>
          <div className="flex items-center gap-3">
            <Switch disabled /><Label className="text-muted-foreground">Disabled switch</Label>
          </div>
          <div className="flex items-center gap-3">
            <Checkbox checked={checked} onCheckedChange={setChecked} id="ds-check" />
            <Label htmlFor="ds-check">Tri-state checkbox</Label>
          </div>
          <div className="flex items-center gap-3">
            <Checkbox disabled /><Label className="text-muted-foreground">Disabled</Label>
            <Checkbox checked disabled /><Label className="text-muted-foreground">Checked disabled</Label>
          </div>
          <Separator className="my-2" />
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Avatar>
                <AvatarFallback>RW</AvatarFallback>
              </Avatar>
              <span className="text-sm">Avatar fallback</span>
            </div>
          </div>
        </div>
      </div>
    </Page>
  )
}

// ---------- cards ----------

export function CardsPage() {
  return (
    <Page title="Cards" description="Hairline border, no shadow. The overview page's stat-card pattern.">
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Organizations</CardTitle>
            <CardDescription>Under platform</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold">14</p>
            <p className="mt-1 text-xs text-muted-foreground">+2 this month</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-positive">Active members</CardTitle>
            <CardDescription>Across all orgs</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-positive">86</p>
            <p className="mt-1 text-xs text-muted-foreground">9 admins, 77 members</p>
          </CardContent>
        </Card>
        <Card className="border-destructive/30">
          <CardHeader>
            <CardTitle className="text-destructive">Audit alerts</CardTitle>
            <CardDescription>Needs review</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-3xl font-bold text-destructive">3</p>
            <p className="mt-1 text-xs text-muted-foreground">ceiling raised ×2, role change ×1</p>
          </CardContent>
        </Card>
      </div>
    </Page>
  )
}

// ---------- overlays ----------

export function OverlaysPage() {
  return (
    <Page title="Overlays" description="Dialog for forms, AlertDialog for confirmations, Sheet for detail panels, Popover for context, DropdownMenu for row actions.">
      <div className="flex flex-wrap gap-3">
        <Dialog>
          <DialogTrigger asChild><Button variant="outline">Form dialog</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Create organization</DialogTitle>
              <DialogDescription>Registers a new org under the platform.</DialogDescription>
            </DialogHeader>
            <FieldGroup className="py-2">
              <Field>
                <FieldLabel>Org name</FieldLabel>
                <Input placeholder="e.g. Nusantara" />
              </Field>
              <Field>
                <FieldLabel>Owner email</FieldLabel>
                <Input placeholder="owner@org.test" />
                <FieldDescription>An owner account is created if none exists.</FieldDescription>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
              <Button>Create</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <AlertDialog>
          <AlertDialogTrigger asChild><Button variant="destructive">Confirm dialog</Button></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove member?</AlertDialogTitle>
              <AlertDialogDescription>
                budi@nusantara.test loses all org access. This action is audited but not reversible here.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90">Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Sheet>
          <SheetTrigger asChild><Button variant="outline">Side sheet</Button></SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Member detail</SheetTitle>
              <SheetDescription>Side panel pattern for detail views.</SheetDescription>
            </SheetHeader>
            <div className="space-y-3 px-4">
              <p className="text-sm">Org: <span className="font-medium">Noovoleum</span></p>
              <p className="text-sm">Role: <Badge>admin</Badge></p>
              <Separator />
              <p className="text-xs text-muted-foreground">Sheet content scrolls independently.</p>
            </div>
          </SheetContent>
        </Sheet>

        <Popover>
          <PopoverTrigger asChild><Button variant="outline">Popover</Button></PopoverTrigger>
          <PopoverContent className="w-72">
            <p className="text-sm font-medium">Ceiling raise</p>
            <p className="mt-1 text-xs text-muted-foreground">Popovers carry contextual actions and short forms.</p>
          </PopoverContent>
        </Popover>

        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="Actions"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Row actions</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem><Eye className="mr-2 size-4" /> View <DropdownMenuShortcut>E</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem><Pencil className="mr-2 size-4" /> Edit <DropdownMenuShortcut>D</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive"><Trash2 className="mr-2 size-4" /> Remove</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Page>
  )
}

// ---------- navigation ----------

export function NavigationPage() {
  return (
    <Page title="Navigation" description="Tabs inside a view, breadcrumb for depth, collapsible for scope details, command palette for jump-to.">
      <div className="space-y-6">
        <Tabs defaultValue="tokens">
          <TabsList>
            <TabsTrigger value="tokens">Tokens</TabsTrigger>
            <TabsTrigger value="clients">Clients</TabsTrigger>
            <TabsTrigger value="audit">Audit</TabsTrigger>
          </TabsList>
          <TabsContent value="tokens" className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">API tokens for this org.</p>
          </TabsContent>
          <TabsContent value="clients" className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">OAuth clients and their audiences.</p>
          </TabsContent>
          <TabsContent value="audit" className="rounded-lg border p-4">
            <p className="text-sm text-muted-foreground">Attributed audit trail.</p>
          </TabsContent>
        </Tabs>
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem><BreadcrumbPage>Dev</BreadcrumbPage></BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem><BreadcrumbPage>Console</BreadcrumbPage></BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem><BreadcrumbPage>Members</BreadcrumbPage></BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <div className="grid gap-4 lg:grid-cols-2">
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="outline" className="w-full justify-between">Org scopes <ChevronRight className="size-4" /></Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 rounded-lg border p-3">
              <p className="text-sm text-muted-foreground">Scoped permission sets inherited by child orgs.</p>
            </CollapsibleContent>
          </Collapsible>
          <Command className="rounded-lg border">
            <CommandInput placeholder="Search members, orgs, roles…" />
            <CommandList>
              <CommandEmpty>No results.</CommandEmpty>
              <CommandGroup heading="Members">
                <CommandItem>ari@staff.example</CommandItem>
                <CommandItem>dina@staff.example</CommandItem>
              </CommandGroup>
              <CommandGroup heading="Orgs">
                <CommandItem>Noovoleum</CommandItem>
                <CommandItem>Nusantara</CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </div>
        <ScrollArea className="h-28 rounded-lg border p-3">
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>ScrollArea — audit lines, log tails, long manifests.</p>
            <p>2026-11-17 02:31 cli migrate ok (migration owner)</p>
            <p>2026-11-17 02:33 org create noovoleum --platform (cli)</p>
            <p>2026-11-17 02:41 app create nexus (admin@noovoleum.test)</p>
            <p>2026-11-17 02:41 app create warden (admin@noovoleum.test)</p>
          </div>
        </ScrollArea>
      </div>
    </Page>
  )
}

// ---------- feedback ----------

export function FeedbackPage() {
  return (
    <Page title="Alerts & toasts" description="Alert for persistent inline state; toasts for transient results (ui-sdk Toast). Promise toast for awaits.">
      <div className="space-y-5">
        <div className="space-y-3">
          <Alert>
            <Info className="size-4" />
            <AlertTitle>Token rotation scheduled</AlertTitle>
            <AlertDescription>All org API tokens rotate at 02:00 UTC. Consumers read the new JWKS automatically.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertTitle>Key ceremony required</AlertTitle>
            <AlertDescription>Signing key expires in 7 days. Run the owner rotation before expiry.</AlertDescription>
          </Alert>
        </div>
        <div>
          <Sub>Toast playground</Sub>
          <div className="mt-2 flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => toast.success("Member invited", { description: "dina@staff.example joined Noovoleum as admin." })}>
              <CheckCircle2 className="mr-2 size-4" /> Success
            </Button>
            <Button variant="outline" onClick={() => toast.error("Invite failed", { description: "SMTP relay timeout — retry queued." })}>
              <AlertCircle className="mr-2 size-4" /> Error
            </Button>
            <Button variant="outline" onClick={() => toast.info("Sync started", { description: "Refreshing org membership from the directory." })}>
              <Info className="mr-2 size-4" /> Info
            </Button>
            <Button variant="outline" onClick={() => toast.warning("Ceiling near limit", { description: "Nusantara nexus:box read grants at 90% of ceiling." })}>
              <Bell className="mr-2 size-4" /> Warning
            </Button>
            <Button variant="outline" onClick={() => toast.promise(new Promise((r) => setTimeout(r, 1500)), { loading: "Rotating token…", success: "Token rotated", error: "Rotation failed" })}>
              <RefreshCw className="mr-2 size-4" /> Promise
            </Button>
          </div>
        </div>
      </div>
    </Page>
  )
}

// ---------- data table (organism) ----------

const MEMBERS = [
  { id: "usr_01", name: "Ari Pratama", email: "ari@staff.example", role: "owner", org: "Noovoleum", status: "Active" },
  { id: "usr_02", name: "Dina Kurnia", email: "dina@staff.example", role: "admin", org: "Noovoleum", status: "Active" },
  { id: "usr_03", name: "Budi Santoso", email: "budi@nusantara.test", role: "member", org: "Nusantara", status: "Pending" },
  { id: "usr_04", name: "Sari Wulandari", email: "sari@nusantara.test", role: "member", org: "Nusantara", status: "Warning" },
]

type Member = (typeof MEMBERS)[number]

// MFA enrolment % derived from status — a real numeric column so it sorts numerically.
const mfaPct = (m: Member) => (m.status === "Pending" ? 10 : m.status === "Warning" ? 55 : 100)

// Features + columns live at module scope: TanStack Table v9 needs stable inputs.
const memberFeatures = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: { text: sortFn_text, alphanumeric: sortFn_alphanumeric },
  filterFns: { includesString: filterFn_includesString, equalsString: filterFn_equalsString },
  columnMeta: {} as { className?: string },
})

const col = createColumnHelper<typeof memberFeatures, Member>()

const memberColumns = col.columns([
  // Accessor carries name + email so the search box matches either; sort order is still by name.
  col.accessor((m) => `${m.name} ${m.email}`, {
    id: "member",
    header: "Member",
    cell: ({ row: { original: m } }) => (
      <div className="flex items-center gap-2">
        <Avatar className="size-7">
          <AvatarFallback>{m.name.split(" ").map((p) => p[0]).join("")}</AvatarFallback>
        </Avatar>
        <div>
          <p className="text-sm font-medium">{m.name}</p>
          <p className="text-xs text-muted-foreground">{m.email}</p>
        </div>
      </div>
    ),
  }),
  col.accessor("org", { header: "Org" }),
  col.accessor("role", {
    header: "Role",
    filterFn: "equalsString",
    cell: ({ getValue }) => <Badge variant={getValue() === "member" ? "outline" : "secondary"}>{getValue()}</Badge>,
  }),
  col.accessor("status", { header: "Status", cell: ({ getValue }) => <StatusBadge status={getValue()} /> }),
  col.accessor(mfaPct, {
    id: "mfa",
    header: "MFA enrolment",
    enableGlobalFilter: false,
    cell: ({ getValue }) => {
      const pct = getValue()
      return (
        <div className="flex w-32 items-center gap-2">
          <div className="h-2 w-full rounded-full bg-muted">
            <div className={`h-2 rounded-full ${pct === 10 ? "bg-warning" : pct === 55 ? "bg-oil" : "bg-positive"}`}
              style={{ width: `${pct}%` }} />
          </div>
          <span className="w-10 text-right text-xs text-muted-foreground">{pct}%</span>
        </div>
      )
    },
  }),
  col.display({
    id: "actions",
    header: "Actions",
    meta: { className: "text-right" },
    cell: () => (
      <div className="flex items-center justify-end gap-1">
        <Button variant="ghost" size="icon" className="size-7" aria-label="View"><Eye className="size-3.5" /></Button>
        <Button variant="ghost" size="icon" className="size-7" aria-label="Edit"><Pencil className="size-3.5" /></Button>
      </div>
    ),
  }),
])

export function DataTablePage() {
  const table = useTable({
    features: memberFeatures,
    columns: memberColumns,
    data: MEMBERS,
    getRowId: (m) => m.id,
    initialState: { pagination: { pageIndex: 0, pageSize: 2 } },
  })
  const { globalFilter, sorting, pagination } = table.state
  const roleFilter = table.getColumn("role")?.getFilterValue()
  const matched = table.getFilteredRowModel().rows.length
  const pageRows = table.getRowModel().rows
  const first = matched === 0 ? 0 : pagination.pageIndex * pagination.pageSize + 1
  const last = Math.min(matched, (pagination.pageIndex + 1) * pagination.pageSize)

  return (
    <Page title="Data table" description="TanStack Table v9 — column defs, click-to-sort headers, search + role filter, client pagination. Status badges, inline meters, row actions — the console's primary data presentation. · organism"
      composes={["useTable", "Table", "Input", "Select", "Badge", "Avatar", "Button"]}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative max-w-sm flex-1">
            <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input placeholder="Filter members…" className="pl-8" aria-label="Filter members"
              value={typeof globalFilter === "string" ? globalFilter : ""}
              onChange={(e) => table.setGlobalFilter(e.target.value)} />
          </div>
          <Select value={typeof roleFilter === "string" ? roleFilter : "all"}
            onValueChange={(v) => table.getColumn("role")?.setFilterValue(v === "all" ? undefined : v)}>
            <SelectTrigger className="w-40"><SelectValue placeholder="Role" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All roles</SelectItem>
              <SelectItem value="owner">Owner</SelectItem>
              <SelectItem value="admin">Admin</SelectItem>
              <SelectItem value="member">Member</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" aria-label="Import"><Upload className="size-4" /></Button>
          <Button className="ml-auto"><Plus className="mr-2 size-4" /> Invite</Button>
        </div>
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((hg) => (
                <TableRow key={hg.id}>
                  {hg.headers.map((h) => {
                    const sorted = h.column.getIsSorted()
                    return (
                      <TableHead key={h.id} className={h.column.columnDef.meta?.className}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}>
                        {h.isPlaceholder ? null : h.column.getCanSort() ? (
                          <button type="button" onClick={h.column.getToggleSortingHandler()}
                            className="-ml-2 inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-muted hover:text-foreground">
                            <table.FlexRender header={h} />
                            {sorted === "asc" ? <ArrowUp className="size-3.5 text-primary" />
                              : sorted === "desc" ? <ArrowDown className="size-3.5 text-primary" />
                              : <ArrowUpDown className="size-3.5 opacity-40" />}
                          </button>
                        ) : (
                          <table.FlexRender header={h} />
                        )}
                      </TableHead>
                    )
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {pageRows.map((row) => (
                <TableRow key={row.id} className="hover:bg-muted/50">
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
              {pageRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={memberColumns.length} className="h-20 text-center text-sm text-muted-foreground">
                    No members match the current search and role filter.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
            <span className="tabular-nums">{first}–{last} of {matched}{matched !== MEMBERS.length && ` (filtered from ${MEMBERS.length})`}</span>
            <span className="font-mono text-[10px]">
              sort: {sorting.length ? sorting.map((s) => `${s.id} ${s.desc ? "desc" : "asc"}`).join(", ") : "none"}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button variant="outline" size="icon" className="size-7" aria-label="First page"
                onClick={() => table.firstPage()} disabled={!table.getCanPreviousPage()}><ChevronsLeft className="size-3.5" /></Button>
              <Button variant="outline" size="icon" className="size-7" aria-label="Previous page"
                onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}><ChevronLeft className="size-3.5" /></Button>
              <span className="px-2 tabular-nums">Page {matched === 0 ? 0 : pagination.pageIndex + 1} / {table.getPageCount()}</span>
              <Button variant="outline" size="icon" className="size-7" aria-label="Next page"
                onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}><ChevronRight className="size-3.5" /></Button>
              <Button variant="outline" size="icon" className="size-7" aria-label="Last page"
                onClick={() => table.lastPage()} disabled={!table.getCanNextPage()}><ChevronsRight className="size-3.5" /></Button>
            </div>
          </div>
        </div>
        <Panel className="bg-muted/50">
          <Sub>Rules</Sub>
          <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
            <li>Search filters client-side for &lt;100 rows; server-side beyond (<code className="font-mono text-xs">manualFiltering</code> + query key).</li>
            <li>Headers sort on click — text A→Z first, numbers high→low first, third click clears. MFA % sorts numerically, not as text.</li>
            <li>Filtering or sorting resets to page 1 — the reader never lands on an empty page.</li>
            <li>Row actions are icon buttons at 28px — never text links.</li>
            <li>Destructive row actions route through the confirm dialog.</li>
          </ul>
        </Panel>
      </div>
    </Page>
  )
}
