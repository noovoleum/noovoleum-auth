// Who the stack seeds. Shared by the stack (bun) and the specs (node), so keep it free of runtime APIs.
export const ORIGIN = process.env.E2E_ORIGIN ?? "http://localhost:4998"
export const IDP = process.env.E2E_IDP ?? "http://localhost:4999"

export type Person = { name: string; email: string; /** Role in the Noovoleum platform organization. */ platform?: string }
export const PEOPLE = {
  /** Platform owners, each with an authenticator; neither belongs to a customer organization. */
  raisal: { name: "Raisal Wardana", email: "raisal@noovoleum.example", platform: "platform_owner" },
  dewi: { name: "Dewi Anggraini", email: "dewi@noovoleum.example", platform: "platform_owner" },
  /** Owns Nusantara Energi and Bangchak Retail. */
  devi: { name: "Devi Lestari", email: "devi@nusantara.example" },
  /** Holds Nusantara's custom role `dispatcher`. */
  budi: { name: "Budi Santoso", email: "budi@nusantara.example" },
  /** A plain Nusantara member. */
  sari: { name: "Sari Wulandari", email: "sari@nusantara.example" },
  /** Has an account and no organization. */
  putri: { name: "Putri Ayu", email: "putri@nusantara.example" },
} satisfies Record<string, Person>
