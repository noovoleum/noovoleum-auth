import { useEffect, useState } from "react"
import type { ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { toast } from "sonner"
import {
  AlertCircle, ArrowLeft, ArrowRight, Bell, Calendar, CheckCircle2, ChevronRight, Copy,
  Download, Eye, Info, Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Search,
  Settings, Terminal, Trash2, Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Skeleton } from "@/components/ui/skeleton"
import { Separator } from "@/components/ui/separator"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card"
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table"
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger,
} from "@/components/ui/sheet"
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command"
import {
  Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldSet,
} from "@/components/ui/field"
import { cn } from "@/lib/utils"
import { PlaygroundErrorBoundary } from "./playground-error-boundary"

// ---------- section helpers ----------

function Section({ title, description, children }: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{title}</h3>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function Sub({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{children}</p>
}

function Swatch({ name, className }: { name: string; className: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className={`size-12 rounded-lg border border-border ${className}`} />
      <span className="font-mono text-[10px] text-muted-foreground">{name}</span>
    </div>
  )
}

function Meter({ value, className }: { value: number; className?: string }) {
  return (
    <div className="h-2 w-full rounded-full bg-muted">
      <div className={cn("h-2 rounded-full", className ?? "bg-positive")} style={{ width: `${value}%` }} />
    </div>
  )
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
    Active: "default", Connected: "default", Running: "default",
    Warning: "secondary", Pending: "secondary", Maintenance: "secondary",
    Error: "destructive", Critical: "destructive", Offline: "outline",
    Deployed: "outline",
  }
  return <Badge variant={map[status] ?? "outline"}>{status}</Badge>
}

// ---------- fake query harness (query-state demo without the runtime dep) ----------

type QueryMode = "success" | "empty" | "error" | "pending"

const MEMBERS = [
  { id: "usr_01", name: "Raisal Wardana", email: "raisal@noovoleum.com", role: "owner", org: "Noovoleum", status: "Active" },
  { id: "usr_02", name: "Devi Anggraini", email: "devi@noovoleum.com", role: "admin", org: "Noovoleum", status: "Active" },
  { id: "usr_03", name: "Budi Santoso", email: "budi@agrinas.test", role: "member", org: "Agrinas", status: "Pending" },
  { id: "usr_04", name: "Sari Wulandari", email: "sari@agrinas.test", role: "member", org: "Agrinas", status: "Warning" },
]

function useFakeQuery(mode: QueryMode) {
  const [nonce, setNonce] = useState(0)
  const [pending, setPending] = useState(true)
  useEffect(() => {
    setPending(true)
    const t = setTimeout(() => setPending(false), 900)
    return () => clearTimeout(t)
  }, [mode, nonce])
  const error = !pending && mode === "error"
    ? new Error("GET /v1/orgs/noovoleum/members → 503 Service Unavailable")
    : null
  return {
    pending,
    error,
    rows: !pending && !error && mode !== "empty" ? MEMBERS : [],
    refetch: () => setNonce((n) => n + 1),
  }
}

function Bomb({ armed }: { armed: boolean }) {
  if (armed) throw new Error("Renderer exploded on purpose — boundary contained it")
  return <p className="text-sm text-muted-foreground">Rendering normally. Arm me and I throw.</p>
}

// ---------- page ----------

export function DesignSystemPage() {
  const [switchOn, setSwitchOn] = useState(true)
  const [checked, setChecked] = useState<boolean | "indeterminate">("indeterminate")
  const [loading, setLoading] = useState(false)
  const [armed, setArmed] = useState(false)
  const [mode, setMode] = useState<QueryMode>("success")
  const q = useFakeQuery(mode)

  const simulate = () => {
    setLoading(true)
    setTimeout(() => setLoading(false), 1600)
  }

  return (
    <div className="space-y-12 px-8 py-8 pb-20">
      <div className="flex items-center gap-3">
        <Link to="/dev">
          <Button variant="ghost" size="icon"><ArrowLeft className="size-4" /></Button>
        </Link>
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Design System</h2>
          <p className="text-sm text-muted-foreground">
            Live component reference — noovoleum-auth console. Every element renders the real code.
          </p>
        </div>
      </div>

      {/* COLORS */}
      <Section title="Colors" description="Semantic tokens — light/dark aware (toggle in the header).">
        <div className="space-y-4">
          <div>
            <Sub>Brand</Sub>
            <div className="mt-2 flex flex-wrap gap-3">
              <Swatch name="primary" className="bg-primary" />
              <Swatch name="secondary" className="bg-secondary" />
              <Swatch name="accent" className="bg-accent" />
              <Swatch name="destructive" className="bg-destructive" />
              <Swatch name="muted" className="bg-muted" />
            </div>
          </div>
          <div>
            <Sub>Surfaces</Sub>
            <div className="mt-2 flex flex-wrap gap-3">
              <Swatch name="background" className="bg-background" />
              <Swatch name="card" className="bg-card" />
              <Swatch name="popover" className="bg-popover" />
              <Swatch name="border" className="bg-border" />
              <Swatch name="input" className="bg-input" />
              <Swatch name="ring" className="bg-ring" />
            </div>
          </div>
          <div>
            <Sub>Status</Sub>
            <div className="mt-2 flex flex-wrap gap-3">
              <Swatch name="positive" className="bg-positive" />
              <Swatch name="warning" className="bg-warning" />
              <Swatch name="oil" className="bg-oil" />
              <Swatch name="flame" className="bg-flame" />
            </div>
          </div>
          <div>
            <Sub>Sidebar</Sub>
            <div className="mt-2 flex flex-wrap gap-3">
              <Swatch name="sidebar" className="bg-sidebar" />
              <Swatch name="sidebar-accent" className="bg-sidebar-accent" />
              <Swatch name="sidebar-border" className="bg-sidebar-border" />
            </div>
          </div>
        </div>
      </Section>

      {/* TYPOGRAPHY */}
      <Section title="Typography" description="Compact dashboard scale.">
        <div className="space-y-2.5 rounded-lg border p-6">
          <p className="text-2xl font-bold tracking-tight">Heading 1 — Bold 24px</p>
          <p className="text-xl font-semibold tracking-tight">Heading 2 — Semibold 20px</p>
          <p className="text-lg font-semibold">Heading 3 — Semibold 18px</p>
          <p className="text-base font-medium">Heading 4 — Medium 16px</p>
          <p className="text-sm">Body — Regular 14px</p>
          <p className="text-xs text-muted-foreground">Caption — 12px muted</p>
          <p className="font-mono text-sm">Monospace — ids, tokens, code</p>
        </div>
      </Section>

      {/* ATOMS: BUTTON */}
      <Section title="Button · atom" description="Variants, sizes, states.">
        <div className="space-y-4">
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
              <Button size="icon"><Plus className="size-4" /></Button>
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
      </Section>

      {/* ATOMS: BADGE */}
      <Section title="Badge · atom" description="Status labels. Map domain status → variant (StatusBadge helper below).">
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge>Default</Badge>
          <Badge variant="secondary">Secondary</Badge>
          <Badge variant="destructive">Destructive</Badge>
          <Badge variant="outline">Outline</Badge>
        </div>
        <div className="mt-4">
          <Sub>StatusBadge (domain mapping)</Sub>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {["Active", "Running", "Warning", "Pending", "Maintenance", "Error", "Critical", "Offline", "Deployed"].map((s) => (
              <StatusBadge key={s} status={s} />
            ))}
          </div>
        </div>
      </Section>

      {/* ATOMS: FORM CONTROLS */}
      <Section title="Form controls · atoms" description="Inputs, selects, switches, checkboxes, field wrapper.">
        <div className="grid gap-6 md:grid-cols-2">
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
              <Checkbox disabled /><Label className="text-muted-foreground">Disabled checkbox</Label>
            </div>
            <div className="flex items-center gap-3">
              <Checkbox checked disabled /><Label className="text-muted-foreground">Checked disabled</Label>
            </div>
            <div className="flex items-center gap-4 pt-2">
              <div className="flex items-center gap-2">
                <Avatar>
                  <AvatarFallback>RW</AvatarFallback>
                </Avatar>
                <span className="text-sm">Avatar fallback</span>
              </div>
              <Separator orientation="vertical" className="h-6" />
              <div className="flex items-center gap-2">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-4 w-24" />
              </div>
            </div>
          </div>
        </div>
      </Section>

      {/* MOLECULES: CARD */}
      <Section title="Card · molecule" description="Stat cards — the console's overview pattern.">
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">Organizations</CardTitle>
              <CardDescription>Under platform</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-bold">14</p>
              <p className="mt-1 text-xs text-muted-foreground">+2 this month</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-positive">Active members</CardTitle>
              <CardDescription>Across all orgs</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-bold text-positive">86</p>
              <p className="mt-1 text-xs text-muted-foreground">9 admins, 77 members</p>
            </CardContent>
          </Card>
          <Card className="border-destructive/30">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-destructive">Audit alerts</CardTitle>
              <CardDescription>Needs review</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-bold text-destructive">3</p>
              <p className="mt-1 text-xs text-muted-foreground">ceiling raised ×2, role change ×1</p>
            </CardContent>
          </Card>
        </div>
      </Section>

      {/* MOLECULES: DIALOGS */}
      <Section title="Dialog · molecule" description="Modal + confirmation + side sheet + popover + dropdown.">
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
                  <Input placeholder="e.g. Agrinas" />
                </Field>
                <Field>
                  <FieldLabel>Owner email</FieldLabel>
                  <Input placeholder="owner@org.test" />
                  <FieldDescription>An owner account is created if none exists.</FieldDescription>
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button variant="outline">Cancel</Button>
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
                  budi@agrinas.test loses all org access. This action is audited but not reversible here.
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
              <p className="mt-1 text-xs text-muted-foreground">
                Popovers carry contextual actions and short forms.
              </p>
            </PopoverContent>
          </Popover>

          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" size="icon"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Row actions</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem><Eye className="mr-2 size-4" /> View <DropdownMenuShortcut>E</DropdownMenuShortcut></DropdownMenuItem>
              <DropdownMenuItem><Pencil className="mr-2 size-4" /> Edit <DropdownMenuShortcut>D</DropdownMenuShortcut></DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive"><Trash2 className="mr-2 size-4" /> Remove</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Section>

      {/* MOLECULES: NAVIGATION */}
      <Section title="Navigation · molecules" description="Tabs, breadcrumb, collapsible, command palette, scroll area.">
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
              <BreadcrumbItem><BreadcrumbLink asChild><Link to="/dev">Dev</Link></BreadcrumbLink></BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem><BreadcrumbLink asChild><Link to="/dev">Console</Link></BreadcrumbLink></BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem><BreadcrumbPage>Members</BreadcrumbPage></BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <div className="grid gap-4 md:grid-cols-2">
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
                  <CommandItem>raisal@noovoleum.com</CommandItem>
                  <CommandItem>devi@noovoleum.com</CommandItem>
                </CommandGroup>
                <CommandGroup heading="Orgs">
                  <CommandItem>Noovoleum</CommandItem>
                  <CommandItem>Agrinas</CommandItem>
                </CommandGroup>
              </CommandList>
            </Command>
          </div>
          <ScrollArea className="h-24 rounded-lg border p-3">
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>ScrollArea — audit lines, log tails, long manifests.</p>
              <p>2026-11-17 02:31 cli migrate ok (migration owner)</p>
              <p>2026-11-17 02:33 org create noovoleum --platform (cli)</p>
              <p>2026-11-17 02:41 app create nexus (admin@noovoleum.test)</p>
              <p>2026-11-17 02:41 app create warden (admin@noovoleum.test)</p>
            </div>
          </ScrollArea>
        </div>
      </Section>

      {/* ORGANISMS: DATA TABLE */}
      <Section title="Data table · organism" description="Toolbar + search + status badges + inline meter + row actions.">
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="relative max-w-sm flex-1">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input placeholder="Filter members…" className="pl-8" />
            </div>
            <Select>
              <SelectTrigger className="w-40"><SelectValue placeholder="Role" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles</SelectItem>
                <SelectItem value="owner">Owner</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="member">Member</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="icon"><Upload className="size-4" /></Button>
            <Button><Plus className="mr-2 size-4" /> Invite</Button>
          </div>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Org</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>MFA enrolment</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {MEMBERS.map((m) => (
                  <TableRow key={m.id} className="hover:bg-muted/50">
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Avatar className="size-7">
                          <AvatarFallback>{m.name.split(" ").map((p) => p[0]).join("")}</AvatarFallback>
                        </Avatar>
                        <div>
                          <p className="text-sm font-medium">{m.name}</p>
                          <p className="text-xs text-muted-foreground">{m.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>{m.org}</TableCell>
                    <TableCell><Badge variant={m.role === "member" ? "outline" : "secondary"}>{m.role}</Badge></TableCell>
                    <TableCell><StatusBadge status={m.status} /></TableCell>
                    <TableCell>
                      <div className="flex w-32 items-center gap-2">
                        <Meter value={m.status === "Pending" ? 10 : m.status === "Warning" ? 55 : 100}
                          className={m.status === "Pending" ? "bg-warning" : m.status === "Warning" ? "bg-oil" : "bg-positive"} />
                        <span className="w-10 text-right text-xs text-muted-foreground">
                          {m.status === "Pending" ? "10%" : m.status === "Warning" ? "55%" : "100%"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="icon" className="size-7"><Eye className="size-3.5" /></Button>
                        <Button variant="ghost" size="icon" className="size-7"><Pencil className="size-3.5" /></Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      </Section>

      {/* FEEDBACK: ALERTS + TOASTS */}
      <Section title="Alerts & toasts · molecules" description="Inline feedback vs transient notifications (Sonner).">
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
          <div className="flex flex-wrap gap-3 pt-1">
            <Button variant="outline" onClick={() => toast.success("Member invited", { description: "devi@noovoleum.com joined Noovoleum as admin." })}>
              <CheckCircle2 className="mr-2 size-4" /> Success
            </Button>
            <Button variant="outline" onClick={() => toast.error("Invite failed", { description: "SMTP relay timeout — retry queued." })}>
              <AlertCircle className="mr-2 size-4" /> Error
            </Button>
            <Button variant="outline" onClick={() => toast.info("Sync started", { description: "Refreshing org membership from the directory." })}>
              <Info className="mr-2 size-4" /> Info
            </Button>
            <Button variant="outline" onClick={() => toast.warning("Ceiling near limit", { description: "Agrinas nexus:box read grants at 90% of ceiling." })}>
              <Bell className="mr-2 size-4" /> Warning
            </Button>
            <Button variant="outline" onClick={() => toast.promise(new Promise((r) => setTimeout(r, 1500)), { loading: "Rotating token…", success: "Token rotated", error: "Rotation failed" })}>
              <RefreshCw className="mr-2 size-4" /> Promise
            </Button>
          </div>
        </div>
      </Section>

      {/* QUERY + ERROR BOUNDARY PLAYGROUND */}
      <Section title="Query & error boundary · organisms" description="The console's data-fetching states — pending / empty / success / error — plus a boundary that contains crashes.">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Sub>Scenario</Sub>
            <div className="flex flex-wrap gap-2">
              {(["success", "empty", "pending", "error"] as QueryMode[]).map((m) => (
                <Button key={m} size="sm" variant={mode === m ? "default" : "outline"} onClick={() => setMode(m)}>{m}</Button>
              ))}
              <Button size="sm" variant="ghost" onClick={q.refetch}><RefreshCw className="mr-2 size-3.5" /> refetch</Button>
            </div>
          </div>
          <div className="rounded-lg border">
            {q.pending ? (
              <div className="space-y-3 p-4">
                {MEMBERS.slice(0, 4).map((m) => (
                  <div key={m.id} className="flex items-center gap-3">
                    <Skeleton className="size-8 rounded-full" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-4 w-48" />
                      <Skeleton className="h-3 w-64" />
                    </div>
                  </div>
                ))}
              </div>
            ) : q.error ? (
              <div className="p-4">
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="mt-0.5 size-4 text-destructive" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-destructive">Could not load members</p>
                      <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{q.error.message}</p>
                      <div className="mt-3 flex gap-2">
                        <Button size="sm" variant="outline" onClick={q.refetch}><RefreshCw className="mr-2 size-3.5" /> Retry</Button>
                        <Button size="sm" variant="ghost" onClick={() => toast.error("Copied for support", { description: q.error!.message })}>
                          <Copy className="mr-2 size-3.5" /> Copy error
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : q.rows.length === 0 ? (
              <div className="flex flex-col items-center gap-2 p-10 text-center">
                <Calendar className="size-8 text-muted-foreground" />
                <p className="text-sm font-medium">No members yet</p>
                <p className="text-xs text-muted-foreground">Invite your first member to get started.</p>
                <Button size="sm" variant="outline" className="mt-1"><Plus className="mr-2 size-3.5" /> Invite member</Button>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Member</TableHead>
                    <TableHead>Org</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {q.rows.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Avatar className="size-7">
                            <AvatarFallback>{m.name.split(" ").map((p) => p[0]).join("")}</AvatarFallback>
                          </Avatar>
                          <div>
                            <p className="text-sm font-medium">{m.name}</p>
                            <p className="text-xs text-muted-foreground">{m.email}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{m.org}</TableCell>
                      <TableCell><Badge variant={m.role === "member" ? "outline" : "secondary"}>{m.role}</Badge></TableCell>
                      <TableCell><StatusBadge status={m.status} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Sub>Crash boundary (PlaygroundErrorBoundary)</Sub>
              <div className="mt-2 rounded-lg border p-4">
                <PlaygroundErrorBoundary name="Crash demo">
                  <Bomb armed={armed} />
                </PlaygroundErrorBoundary>
                <Button size="sm" variant="destructive" className="mt-3" onClick={() => setArmed(true)} disabled={armed}>
                  Arm crash
                </Button>
              </div>
            </div>
            <div>
              <Sub>Route error surface</Sub>
              <div className="mt-2 rounded-lg border p-4 text-sm text-muted-foreground">
                Route-level crashes render the router's <code className="font-mono text-xs">errorComponent</code>
                {" "}with the same destructive card language. The boundary above is for <em>per-widget</em> isolation —
                one broken card must not take down the page.
              </div>
            </div>
          </div>
        </div>
      </Section>

      {/* SKELETON + ICONS + SPACING */}
      <Section title="Skeleton, icons, radius" description="Loading placeholders, the icon set, and radius tokens.">
        <div className="space-y-8">
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-[120px] rounded-xl" />
            <Skeleton className="h-[120px] rounded-xl" />
            <Skeleton className="h-[120px] rounded-xl" />
          </div>
          <div>
            <Sub>Icons (lucide)</Sub>
            <div className="mt-2 flex flex-wrap gap-3">
              <TooltipProvider>
                {[
                { Icon: Settings, name: "Settings" }, { Icon: Terminal, name: "Terminal" },
                { Icon: Search, name: "Search" }, { Icon: Bell, name: "Bell" },
                { Icon: Calendar, name: "Calendar" }, { Icon: Eye, name: "Eye" },
                { Icon: Pencil, name: "Pencil" }, { Icon: Trash2, name: "Trash2" },
                { Icon: Download, name: "Download" }, { Icon: Upload, name: "Upload" },
                { Icon: Copy, name: "Copy" }, { Icon: RefreshCw, name: "RefreshCw" },
                { Icon: ArrowRight, name: "ArrowRight" }, { Icon: MoreHorizontal, name: "MoreH" },
                { Icon: Loader2, name: "Loader" },
              ].map(({ Icon, name }) => (
                <Tooltip key={name}>
                  <TooltipTrigger asChild>
                    <div className="flex size-10 cursor-default items-center justify-center rounded-lg border bg-card transition-colors hover:bg-muted">
                      <Icon className="size-4" />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>{name}</TooltipContent>
                </Tooltip>
              ))}
              </TooltipProvider>
            </div>
          </div>
          <div>
            <Sub>Radius</Sub>
            <div className="mt-2 flex flex-wrap gap-4">
              {["rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full"].map((c) => (
                <div key={c} className="flex flex-col items-center gap-1.5">
                  <div className={cn("h-12 w-20 border-2 border-primary bg-primary/10", c)} />
                  <span className="font-mono text-[10px] text-muted-foreground">{c.replace("rounded-", "")}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Section>
    </div>
  )
}
