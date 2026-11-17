// The mock services: their permission lists (registered at boot) and fake data per org slug.
export type MockApp = {
  title: string
  tag: string
  color: string
  permissions: Record<string, string[]>
  resource: string
  columns: string[]
  actions: Array<{ permission: string; label: string }>
  rows: Record<string, string[][]>
}

export const APPS: Record<string, MockApp> = {
  nexus: {
    title: "Nexus", tag: "Box fleet", color: "#0a5914",
    permissions: { box: ["read", "command"], telemetry: ["read"], firmware: ["deploy"] },
    resource: "box", columns: ["Box", "Site", "Fill", "Status"],
    actions: [{ permission: "box:command", label: "Open door" }, { permission: "telemetry:read", label: "Telemetry" }, { permission: "firmware:deploy", label: "Push firmware" }],
    rows: {
      noovoleum: [["UCB-0001", "Jakarta HQ", "42%", "online"]],
      nusantara: [["NS-0101", "Karawang depot", "71%", "online"], ["NS-0102", "Subang mill", "18%", "offline"], ["NS-0103", "Cikampek", "55%", "online"]],
      bangchak: [["BCP-0007", "Bangkok Sukhumvit", "33%", "online"], ["BCP-0008", "Chonburi", "90%", "full"]],
    },
  },
  warden: {
    title: "Warden", tag: "Offtake", color: "#ff990a",
    permissions: { run: ["read", "dispatch"], invoice: ["read", "approve"] },
    resource: "run", columns: ["Run", "Route", "kg", "State"],
    actions: [{ permission: "run:dispatch", label: "Dispatch" }, { permission: "invoice:read", label: "Invoice" }, { permission: "invoice:approve", label: "Approve invoice" }],
    rows: {
      noovoleum: [["R-9001", "JKT loop", "1,240", "planned"]],
      nusantara: [["R-2101", "Karawang → Cikampek", "3,880", "planned"], ["R-2102", "Subang → refinery", "5,120", "done"]],
      bangchak: [["R-3301", "Sukhumvit → Chonburi", "2,050", "planned"]],
    },
  },
  wellspring: {
    title: "Wellspring", tag: "Analytics", color: "#916eee",
    permissions: { report: ["read", "export"] },
    resource: "report", columns: ["Report", "Period", "Value", "Trend"],
    actions: [{ permission: "report:export", label: "Export CSV" }],
    rows: {
      noovoleum: [["Network kg", "Oct 2026", "182,400", "+6%"]],
      nusantara: [["Collected kg", "Oct 2026", "41,900", "+12%"], ["Active boxes", "Oct 2026", "2,311", "+3%"]],
      bangchak: [["Collected kg", "Oct 2026", "6,120", "+40%"]],
    },
  },
  ucoapp: {
    title: "ucoapp admin", tag: "Consumers", color: "#00a372",
    permissions: { station: ["read", "restrict"], user: ["read"], payout: ["approve"] },
    resource: "station", columns: ["Station", "Restricted to", "Linked users", "Deposits"],
    actions: [{ permission: "station:restrict", label: "Set restriction" }, { permission: "user:read", label: "Users" }, { permission: "payout:approve", label: "Approve payouts" }],
    rows: {
      noovoleum: [["ST-JKT-01", "—", "—", "1,204"]],
      nusantara: [["ST-NS-0101", "Nusantara", "312", "4,410"], ["ST-NS-0102", "Nusantara", "120", "980"]],
      bangchak: [["ST-BCP-0007", "—", "—", "2,330"]],
    },
  },
}
