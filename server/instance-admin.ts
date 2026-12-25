// Who can be an instance admin: only an account whose verified address is on a listed mail domain (CONSOLE §0.4).
// The list is deployment configuration. The migration role stores it and the runtime role can only read it, so nothing done
// in the console widens it. Every check asks the database's own noov_instance_admin, which the owner rule uses too.
import { pool, type Reader } from "./db.ts"

const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** INSTANCE_ADMIN_DOMAINS: a comma list of lower-case domains. Missing, empty or malformed throws, so nothing starts on a guess. */
export function instanceAdminDomains(raw = process.env.INSTANCE_ADMIN_DOMAINS): string[] {
  const domains = (raw ?? "").split(",").map((d) => d.trim())
  if (!domains.every((d) => DOMAIN.test(d)))
    throw new Error("INSTANCE_ADMIN_DOMAINS must list the mail domains of instance admins, comma separated and in lower case (for example noovoleum.com)")
  return [...new Set(domains)].sort()
}
export const storedInstanceAdminDomains = async (c: Reader) =>
  (await c.query<{ domain: string }>(`select domain from instance_admin_domain`)).rows.map((r) => r.domain).sort()

/** Runs before the functions and triggers that read the list (migrateEngine). */
export async function migrateInstanceAdminDomains(c: Reader) {
  const domains = instanceAdminDomains()
  await c.query(`
    create table if not exists instance_admin_domain (domain text primary key);
    -- The part after the only @, in ASCII lower case, equal to a listed domain: no subdomains, no look-alike letters.
    create or replace function noov_instance_admin_email(address text) returns boolean language sql stable
      set search_path = pg_catalog, public, pg_temp as $$
      select exists(select 1 from public.instance_admin_domain d where d.domain = lower(substring(address from '^[^@]+@([^@]+)$') collate "C"))
    $$;
    create or replace function noov_instance_admin(uid text) returns boolean language sql stable
      set search_path = pg_catalog, public, pg_temp as $$
      select exists(select 1 from public."user" u where u.id=uid and u."emailVerified" is true and public.noov_instance_admin_email(u.email))
    $$;
    -- Every way to give an instance role ends in this table: the console, an approved request, the CLI, first-owner setup.
    -- Only a role being added is checked, so someone who no longer qualifies can still have roles removed.
    create or replace function noov_member_instance_admin() returns trigger language plpgsql
      set search_path = pg_catalog, public, pg_temp as $$
    declare had text[] := '{}';
    begin
      if TG_OP = 'UPDATE' and NEW."userId" = OLD."userId" and NEW."organizationId" = OLD."organizationId" then
        had := string_to_array(OLD.role, ',');
      end if;
      if exists(select 1 from unnest(string_to_array(NEW.role, ',')) r where starts_with(r, 'platform_') and r <> all(had))
        and exists(select 1 from public.noov_platform p where p.org_id = NEW."organizationId")
        and not public.noov_instance_admin(NEW."userId") then
        raise exception 'instance_admin_domain: instance roles need a verified address on an allowed domain (INSTANCE_ADMIN_DOMAINS)' using errcode='NO004';
      end if;
      return NEW;
    end $$;
    drop trigger if exists noov_member_instance_admin on member;
    create trigger noov_member_instance_admin before insert or update of role,"userId","organizationId" on member
      for each row execute function noov_member_instance_admin()`)
  await c.query(`delete from instance_admin_domain where domain <> all($1)`, [domains])
  await c.query(`insert into instance_admin_domain(domain) select unnest($1::text[]) on conflict do nothing`, [domains])
}
/** Runs after noov_count_platform_owners exists, on every migration, whatever led to the state: a new list, an unverified first owner,
 *  a time on an older version. It never stops a healthy installation: the owner rule already keeps one usable owner there. */
export async function requireListedOwner(c: Reader) {
  const claimed = (await c.query<{ id: string; org: string | null; domain: string }>(`select s."providerId" id, o.name org, d.domain from "ssoProvider" s
    join instance_admin_domain d on d.domain=lower(s.domain) left join organization o on o.id=s."organizationId" order by 1`)).rows
  if (claimed.length)
    throw new Error(`INSTANCE_ADMIN_DOMAINS lists a domain that an SSO connection uses: ${claimed.map((r) => `${r.domain} (${r.id}, organization ${r.org ?? "none"})`).join(", ")}. Delete the connection, after restoring its organization if that is deleted or suspended, or leave the domain off the list`)
  // "is not true": a suspension without an end date compares to null.
  if ((await c.query(`select 1 from member m join noov_platform p on p.org_id=m."organizationId" join "user" u on u.id=m."userId"
      where 'platform_owner'=any(string_to_array(m.role,',')) group by p.org_id
      having bool_or(noov_instance_admin(u.id) and u.deleted_at is null and (not coalesce(u.banned,false) or u."banExpires"<=clock_timestamp())) is not true`)).rowCount)
    throw new Error("No instance owner would keep access: an active owner needs a verified address on a domain in INSTANCE_ADMIN_DOMAINS. If the domain is listed, that owner signs in on the version that is running now and either links staff SSO in the account settings, or adds a passkey and then signs in with an email code, which removes the account's password and linked providers")
  // An owner who has not set up a second factor yet, right after setup, still can: owner_enrolled is false until then.
  if ((await c.query(`select 1 from noov_platform p where p.owner_enrolled and (select usable from noov_count_platform_owners(p.org_id)) < 1`)).rowCount)
    throw new Error("No instance owner on INSTANCE_ADMIN_DOMAINS has a second factor: one of them adds a passkey or an authenticator on the version that is running now. If there is no owner at all, make someone who has a second factor one, with `cli member` and RUN_MIGRATIONS=0")
}
/** Boot: the runtime's own list must be the stored one, so a changed list is never half in force. */
export async function requireInstanceAdminDomains() {
  if (instanceAdminDomains().join() !== (await storedInstanceAdminDomains(pool)).join())
    throw new Error("INSTANCE_ADMIN_DOMAINS differs from the list the migration stored: run `cli migrate` with the same value")
}
/** May this account hold and use an instance role now? */
export const instanceAdmin = async (userId: string, c: Reader) =>
  (await c.query<{ ok: boolean }>(`select noov_instance_admin($1) ok`, [userId])).rows[0]?.ok === true
export const instanceAdminEmail = async (email: string, c: Reader) =>
  (await c.query<{ ok: boolean }>(`select noov_instance_admin_email($1) ok`, [email])).rows[0]?.ok === true
