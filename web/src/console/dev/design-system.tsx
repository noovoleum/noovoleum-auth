import { useState } from "react"
import type { ReactNode } from "react"
import {
  AlertCircle, ArrowRight, Bell, Calendar, CheckCircle2, ChevronRight, Copy, Download,
  Eye, Loader2, Pencil, Plus, RefreshCw, Search, Settings, Terminal, Trash2, Upload, Wifi, WifiOff,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

// Nexus-parity /dev/design-system: one live page per Section, rendering the
// console's own components in both themes. DEV builds only (router-gated).

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function Swatch({ name, className }: { name: string; className: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className={`h-12 w-12 rounded-lg border border-border ${className}`} />
      <span className="font-mono text-[10px] text-muted-foreground">{name}</span>
    </div>
  )
}

export function DesignSystemPage() {
  const [switchOn, setSwitchOn] = useState(false)
  const [checked, setChecked] = useState(true)
  const [input, setInput] = useState("SW-UB-00518")

  return (
    <div className="space-y-10">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Design system</h1>
        <p className="text-sm text-muted-foreground">
          The console's own components, live, in both themes. Tokens: <code className="font-mono text-xs">web/src/styles.css</code> — zinc neutral base, one brand green (primary actions and "allowed" only).
        </p>
      </header>

      <Section title="Colors" description="Theme palette with light/dark support. Toggle the theme from the header.">
        <div className="flex flex-wrap gap-4">
          <Swatch name="background" className="bg-background" />
          <Swatch name="card" className="bg-card" />
          <Swatch name="muted" className="bg-muted" />
          <Swatch name="secondary" className="bg-secondary" />
          <Swatch name="accent" className="bg-accent" />
          <Swatch name="primary" className="bg-primary" />
          <Swatch name="primary-fg" className="bg-primary-foreground" />
          <Swatch name="destructive" className="bg-destructive" />
          <Swatch name="positive" className="bg-positive" />
          <Swatch name="warning" className="bg-warning" />
          <Swatch name="oil" className="bg-oil" />
          <Swatch name="border" className="bg-border" />
          <Swatch name="input" className="bg-input" />
        </div>
      </Section>

      <Section title="Typography" description="Inter Variable (body), system mono for code. Compact dashboard scale — 12px floor.">
        <div className="space-y-2 rounded-lg border p-4">
          <p className="text-2xl font-semibold tracking-tight">Overview</p>
          <p className="text-lg font-semibold">Registered apps</p>
          <p className="text-sm font-medium">Points of origin</p>
          <p className="text-sm">Each app registers its permission list at deploy.</p>
          <p className="text-xs text-muted-foreground">Last sync: 2 minutes ago</p>
          <p className="font-mono text-xs">PUT /v1/apps/&#123;app&#125; → 204</p>
        </div>
      </Section>

      <Section title="Button" description="Variants, sizes, states. Primary is brand — use it once per view.">
        <div className="space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button>Deploy</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive"><Trash2 className="size-4" /> Delete</Button>
            <Button variant="link">Link</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm">Small</Button>
            <Button size="lg">Large</Button>
            <Button size="icon" aria-label="Search"><Search className="size-4" /></Button>
            <Button disabled><Loader2 className="size-4 animate-spin" /> Loading</Button>
          </div>
        </div>
      </Section>

      <Section title="Badge" description="Status indicators. Tone classes map to the shared status vocabulary.">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-4">
          <Badge>Default</Badge>
          <Badge variant="secondary">Secondary</Badge>
          <Badge variant="outline">Outline</Badge>
          <Badge variant="destructive">Destructive</Badge>
          <Badge className="border-transparent bg-positive text-white">Allowed</Badge>
          <Badge className="border-transparent bg-warning text-black">Pending</Badge>
          <Badge variant="outline" className="gap-1"><CheckCircle2 className="size-3 text-positive" /> Synced</Badge>
        </div>
      </Section>

      <Section title="Form controls" description="Inputs, select, checkbox, switch, labels. 36px controls, 44px touch targets on phone.">
        <div className="grid gap-4 rounded-lg border p-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="ds-input">Station ID</Label>
            <Input id="ds-input" value={input} onChange={(e) => setInput(e.target.value)} />
            <Input placeholder="Disabled" disabled />
          </div>
          <div className="space-y-2">
            <Label>Region</Label>
            <Select>
              <SelectTrigger className="w-full"><SelectValue placeholder="Pick a region" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="idn-bali">Indonesia · Bali</SelectItem>
                <SelectItem value="idn-jawa">Indonesia · Jawa</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="ds-check" checked={checked} onCheckedChange={(v) => setChecked(v === true)} />
            <Label htmlFor="ds-check">Auto-sync origins</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch id="ds-switch" checked={switchOn} onCheckedChange={setSwitchOn} />
            <Label htmlFor="ds-switch">Night collection {switchOn ? "on" : "off"}</Label>
          </div>
        </div>
      </Section>

      <Section title="Card" description="Container for grouped content. Hairline border, no shadow.">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Bell className="size-4 text-primary" /> Alarms</CardTitle>
            <CardDescription>Stations reporting above threshold.</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">3 stations crossed the 95% quality floor in the last hour.</CardContent>
          <CardFooter className="justify-end gap-2">
            <Button variant="ghost" size="sm">Dismiss</Button>
            <Button size="sm">Review <ArrowRight className="size-4" /></Button>
          </CardFooter>
        </Card>
      </Section>

      <Section title="Tabs" description="Sectioned navigation inside a view.">
        <Tabs defaultValue="live" className="max-w-md">
          <TabsList>
            <TabsTrigger value="live">Live</TabsTrigger>
            <TabsTrigger value="week">This week</TabsTrigger>
            <TabsTrigger value="logs">Logs</TabsTrigger>
          </TabsList>
          <TabsContent value="live" className="text-sm text-muted-foreground">Realtime feed content.</TabsContent>
          <TabsContent value="week" className="text-sm text-muted-foreground">Weekly aggregate content.</TabsContent>
          <TabsContent value="logs" className="text-sm text-muted-foreground">Log explorer content.</TabsContent>
        </Tabs>
      </Section>

      <Section title="Table" description="Data table with status badges — the console's primary data presentation.">
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Station</TableHead>
                <TableHead>Region</TableHead>
                <TableHead>Quality</TableHead>
                <TableHead className="text-right">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="font-medium">SW-UB-00518</TableCell>
                <TableCell>Bali</TableCell>
                <TableCell>97.2%</TableCell>
                <TableCell className="text-right"><Badge className="border-transparent bg-positive text-white">Allowed</Badge></TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-medium">SW-JA-01142</TableCell>
                <TableCell>Jawa</TableCell>
                <TableCell>91.8%</TableCell>
                <TableCell className="text-right"><Badge className="border-transparent bg-warning text-black">Pending</Badge></TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-medium">SW-KL-00007</TableCell>
                <TableCell>Kalimantan</TableCell>
                <TableCell>—</TableCell>
                <TableCell className="text-right"><Badge variant="outline" className="gap-1"><WifiOff className="size-3" /> Offline</Badge></TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </Section>

      <Section title="Alert" description="Contextual feedback.">
        <div className="max-w-xl space-y-3">
          <Alert>
            <CheckCircle2 className="size-4" />
            <AlertTitle>Deployment registered</AlertTitle>
            <AlertDescription>Permission list accepted; no redeploy needed.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <AlertCircle className="size-4" />
            <AlertTitle>Session conflict</AlertTitle>
            <AlertDescription>Another client ended this session. Sign in again.</AlertDescription>
          </Alert>
        </div>
      </Section>

      <Section title="Dialog & menu" description="Overlays: modal dialogs, dropdown menus.">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border p-4">
          <Dialog>
            <DialogTrigger asChild><Button variant="outline">Open dialog</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Rotate client secret</DialogTitle>
                <DialogDescription>The old secret stays valid for 24 hours.</DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor="ds-secret">New secret</Label>
                <Input id="ds-secret" readOnly value="nv·······7Qk" className="font-mono" />
              </div>
              <DialogFooter>
                <Button variant="ghost">Cancel</Button>
                <Button><Copy className="size-4" /> Copy & close</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline">Row actions <ChevronRight className="size-4 rotate-90" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>Station SW-UB-00518</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem><Eye className="size-4" /> View</DropdownMenuItem>
              <DropdownMenuItem><Pencil className="size-4" /> Edit</DropdownMenuItem>
              <DropdownMenuItem><Download className="size-4" /> Export</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive"><Trash2 className="size-4" /> Decommission</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="Refresh"><RefreshCw className="size-4" /></Button></TooltipTrigger>
              <TooltipContent>Re-sync now</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      </Section>

      <Section title="Skeleton" description="Loading placeholders — match the shape they stand in for.">
        <div className="flex items-center gap-4 rounded-lg border p-4">
          <Skeleton className="size-10 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
        </div>
      </Section>

      <Section title="Status indicators" description="Avatar fallbacks and separators — identity and structure primitives.">
        <div className="flex items-center gap-4 rounded-lg border p-4">
          <Avatar><AvatarFallback>RW</AvatarFallback></Avatar>
          <Avatar><AvatarFallback className="bg-primary text-primary-foreground">NA</AvatarFallback></Avatar>
          <Separator orientation="vertical" className="h-6" />
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Wifi className="size-4 text-positive" /> connected
            <Separator orientation="vertical" className="h-4" />
            <WifiOff className="size-4" /> disconnected
          </div>
        </div>
      </Section>

      <Section title="Icons" description="Lucide — the only icon set. Consistent 16px inline, 4px controls.">
        <div className="flex flex-wrap gap-3 rounded-lg border p-4">
          {[Plus, Search, Settings, Bell, Calendar, Terminal, Eye, Pencil, Trash2, Upload, Download, Copy, RefreshCw, ArrowRight, CheckCircle2, AlertCircle].map((Icon, i) => (
            <span key={i} className="flex size-9 items-center justify-center rounded-md border text-muted-foreground">
              <Icon className="size-4" />
            </span>
          ))}
        </div>
      </Section>

      <Section title="Spacing & radius" description="Tailwind scale on the --radius token (0.625rem).">
        <div className="flex flex-wrap items-end gap-3 rounded-lg border p-4">
          {["rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full"].map((r) => (
            <div key={r} className={`h-16 w-16 border border-border bg-muted ${r}`} />
          ))}
        </div>
      </Section>
    </div>
  )
}
