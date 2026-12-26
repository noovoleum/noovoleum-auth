// Who hears that an account got a new way to confirm.
import { factorEmail, ownerFactorEmail } from "./code-email.ts"
import type { Reader } from "./db.ts"

/** Reads the recipients in the transaction that writes the factor; call the result after commit. The person always hears.
 *  For an account with an instance role the other instance owners do too, whatever proof was used. */
export async function factorAdded(c: Reader, userId: string, kind: "passkey" | "authenticator") {
  const { emailFrom, sendMail } = await import("./auth.ts") // auth.ts builds its plugins from the callers of this file
  const { rows: [person] } = await c.query<{ email: string; name: string }>(`select email,name from "user" where id=$1`, [userId])
  const { rows: owners } = await c.query<{ email: string }>(`select u.email from member m join noov_platform p on p.org_id=m."organizationId"
    join "user" u on u.id=m."userId" where m."userId"<>$1 and 'platform_owner'=any(string_to_array(m.role,',')) and noov_instance_admin(u.id)
      and exists(select 1 from member own, unnest(string_to_array(own.role,',')) r where own."organizationId"=p.org_id and own."userId"=$1 and starts_with(r,'platform_'))`, [userId])
  return () => {
    if (!emailFrom || !person) return
    void sendMail(person.email, () => factorEmail(`${kind}-added`))
    for (const o of owners) void sendMail(o.email, () => ownerFactorEmail(person.name, person.email, kind))
  }
}
