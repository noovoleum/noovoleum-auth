// Readable addresses and pictures: organization slugs that keep answering after a rename, usernames, avatars.
// Slugs and usernames are for display and URLs only, never an authorization or data key (CONTRACT §2).
import type { Reader } from "./db.ts"

export const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/
export const USERNAME = /^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])$/

export async function migrateIdentity(c: Reader) {
  await c.query(`
    -- An organization keeps every slug it has had, so an old link never opens somebody else's organization.
    create table if not exists org_slug_alias (slug text primary key, org_id text not null references organization(id) on delete cascade,
      created_at timestamptz not null default now());
    create index if not exists org_slug_alias_org on org_slug_alias(org_id);
    -- In the database because the CLI, the engine and Better Auth all write slugs. Every organization write already holds
    -- acl_revision (noov_invalidation_lock, a statement trigger, runs before this row trigger), so two renames cannot cross.
    create or replace function noov_org_slug() returns trigger language plpgsql as $$
    begin
      if TG_OP = 'UPDATE' and NEW.slug is not distinct from OLD.slug then return NEW; end if;
      if exists (select 1 from org_slug_alias where slug = NEW.slug and org_id <> NEW.id)
        -- An address may also be an id, which wins (recordId): a slug equal to another organization's id would open that one.
        or exists (select 1 from organization where id = NEW.slug and id <> NEW.id) then
        raise exception using errcode = 'unique_violation', message = 'slug belongs or belonged to another organization';
      end if;
      delete from org_slug_alias where slug = NEW.slug;
      if TG_OP = 'UPDATE' then insert into org_slug_alias(slug, org_id) values (OLD.slug, OLD.id) on conflict do nothing; end if;
      return NEW;
    end $$;
    drop trigger if exists noov_org_slug on organization;
    create trigger noov_org_slug before insert or update of slug on organization for each row execute function noov_org_slug();

    -- Outside "user": Better Auth reads that whole row on every session check, and a backfill there would stage one event per user.
    -- One row per username a person has had; the latest is the one in use. The others stay theirs, for the same reason as slugs.
    create table if not exists user_handle (username text primary key check (username ~ '^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])$'),
      user_id text not null references "user"(id) on delete cascade, since timestamptz not null default clock_timestamp());
    create index if not exists user_handle_user on user_handle(user_id, since desc);
    -- Everyone starts with their name and a few characters derived from their id: devi-lestari-4f2a.
    create or replace function noov_give_username(uid text, display text) returns void language plpgsql as $$
    declare base text := coalesce(nullif(trim(both '-' from left(trim(both '-' from regexp_replace(lower(coalesce(display, '')), '[^a-z0-9]+', '-', 'g')), 24)), ''), 'user');
    begin
      for n in 4..14 loop
        exit when exists (select 1 from user_handle where user_id = uid);
        insert into user_handle(user_id, username) values (uid, base || '-' || left(md5(uid), n)) on conflict do nothing;
      end loop;
    end $$;
    create or replace function noov_new_username() returns trigger language plpgsql as $$
    begin perform noov_give_username(NEW.id, NEW.name); return null; end $$;
    -- Before the trigger, whose lock stops every session check until commit; the second pass takes who signed up in between.
    select noov_give_username(u.id, u.name) from "user" u where not exists (select 1 from user_handle h where h.user_id = u.id);
    drop trigger if exists noov_new_username on "user";
    create trigger noov_new_username after insert on "user" for each row execute function noov_new_username();
    select noov_give_username(u.id, u.name) from "user" u where not exists (select 1 from user_handle h where h.user_id = u.id);

    create table if not exists user_avatar (id text primary key references "user"(id) on delete cascade, png bytea not null, updated_at timestamptz not null default now());
    create table if not exists org_avatar (id text primary key references organization(id) on delete cascade, png bytea not null, updated_at timestamptz not null default now());
  `)
}

/** SQL for the username in use of the user whose id is `id`. */
export const usernameOf = (id: string) => `(select username from user_handle where user_id = ${id} order by since desc limit 1)`

/** The id behind an address: an id, or a username or slug it has or had before. An id wins, and nobody can be named after
 *  somebody else's. */
export async function recordId(c: Reader, kind: "users" | "orgs", ref: string): Promise<string | undefined> {
  const { rows } = await c.query<{ id: string }>(kind === "users"
    ? `select id from (select id, 0 rank from "user" where id = $1 union all select user_id, 1 from user_handle where username = $1) r order by rank limit 1`
    : `select id from (select id, 0 rank from organization where id = $1 union all select id, 1 from organization where slug = $1
        union all select org_id, 2 from org_slug_alias where slug = $1) r order by rank limit 1`, [ref])
  return rows[0]?.id
}
