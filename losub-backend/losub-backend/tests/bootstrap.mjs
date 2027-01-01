// Builds a throwaway Postgres (PGlite) that looks enough like Supabase to run the migrations:
// the auth schema, the three API roles, auth.uid(), and service_role's default table access.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const migration = (name) => readFileSync(join(here, "..", "supabase", "migrations", name), "utf8");

export async function createDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb,
                             raw_app_meta_data jsonb default '{}'::jsonb, email_confirmed_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
  `);
  for (const file of ["0001_schema.sql", "0002_core_functions.sql", "0003_groups.sql", "0004_admin_owner.sql", "0005_renewals.sql", "0006_security.sql", "0009_frontend_support.sql", "0012_flutterwave.sql", "0013_plan_kind.sql", "0014_unmanaged_plan_details.sql", "0015_repeat_unmanaged_groups.sql", "0016_admin_group_details.sql", "0017_unmanaged_join_flow.sql", "0018_admin_overdue_tracking.sql", "0019_wallet_funded_label_and_clear_notifications.sql", "0020_managed_plan_invites.sql", "0021_web_push_notifications.sql", "0022_payment_providers.sql", "0023_restore_join_group_guards.sql"]) {
    const sql = migration(file);
    if (file === "0017_unmanaged_join_flow.sql") {
      for (const statement of sql.split(/(?=create or replace function)/)) {
        await db.exec(statement);
      }
    } else {
      await db.exec(sql);
    }
  }
  // Supabase gives service_role full table access by default.
  await db.exec(`grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;`);
  return db;
}
