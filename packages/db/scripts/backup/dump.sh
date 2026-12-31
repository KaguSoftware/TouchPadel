#!/usr/bin/env bash
# Writes a full copy of a Supabase database to a folder. Reads only.
#
#   DB_URL=... bash dump.sh <new folder>
#
# The folder holds customer data in plain text: encrypt it before it leaves the
# machine. Uploaded files (Storage) are not in it, only the rows that list them.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

dir="${1:?usage: dump.sh <new folder>}"
: "${DB_URL:?}"
read -ra supabase <<< "${SUPABASE:-supabase}"
mkdir "$dir"
q() { PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -X -qAt -v ON_ERROR_STOP=1 "$@"; }

"${supabase[@]}" db dump --db-url "$DB_URL" --role-only -f "$dir/roles.sql"
"${supabase[@]}" db dump --db-url "$DB_URL" -f "$dir/schema.sql"
# Two storage tables only Supabase may write to; leaving them in stops a restore.
"${supabase[@]}" db dump --db-url "$DB_URL" --data-only --use-copy \
  -x storage.buckets_vectors -x storage.vector_indexes -f "$dir/data.sql"

# `supabase db dump` leaves out what is attached to Supabase's own tables: the
# file access rules, and the triggers that run our code when somebody signs up.
q > "$dir/extras.sql" <<'SQL'
select set_config('search_path', '', false) \g /dev/null
select format('drop policy if exists %I on %I.%I;', polname, n.nspname, c.relname) || E'\n' ||
       format('create policy %I on %I.%I as %s for %s to %s%s%s;', polname, n.nspname, c.relname,
         case when polpermissive then 'permissive' else 'restrictive' end,
         case polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'all' end,
         case when polroles = '{0}' then 'public'
              else (select string_agg(quote_ident(rolname), ', ') from pg_roles where oid = any (polroles)) end,
         coalesce(' using (' || pg_get_expr(polqual, polrelid) || ')', ''),
         coalesce(' with check (' || pg_get_expr(polwithcheck, polrelid) || ')', ''))
  from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('auth', 'storage', 'realtime') order by n.nspname, c.relname, polname;

select format('drop trigger if exists %I on %I.%I;', tgname, n.nspname, c.relname) || E'\n' || pg_get_triggerdef(t.oid) || ';'
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  join pg_proc f on f.oid = t.tgfoid join pg_namespace fn on fn.oid = f.pronamespace
 where not t.tgisinternal and n.nspname in ('auth', 'storage') and fn.nspname not in ('auth', 'storage')
 order by n.nspname, c.relname, tgname;

-- The dump also loses the permissions of a function whose arguments use a type
-- from another schema (app.assistant_search takes a vector), which would leave
-- it open to everybody. So every function's permissions are set again here.
select format('revoke all on routine %1$s from public, anon, authenticated, service_role;', p.oid::regprocedure) ||
       coalesce((select string_agg(E'\n' || format('grant execute on routine %s to %s;', p.oid::regprocedure,
         case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end), '' order by a.grantee)
         from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a), '')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname in ('public', 'app') and p.prokind in ('f', 'p')
   and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
 order by p.oid::regprocedure::text;
SQL

# Which migrations this database has had, so `supabase db push` carries on from here.
q > "$dir/migrations.sql" <<'SQL'
select to_regclass('supabase_migrations.schema_migrations') is not null as has_ledger \gset
\if :has_ledger
select 'create schema if not exists supabase_migrations;';
select 'create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);';
select format('insert into supabase_migrations.schema_migrations (version, statements, name) values (%L, %L, %L) on conflict do nothing;', version, statements, name)
  from supabase_migrations.schema_migrations order by version;
\endif
SQL

# Scheduled jobs are kept apart: some call the outside world, so switch them on
# last, once the restored copy is meant to be the live one.
q > "$dir/cron.sql" <<'SQL'
select to_regclass('cron.job') is not null as has_cron \gset
\if :has_cron
select 'create extension if not exists pg_cron;';
select format('select cron.schedule(%L, %L, %L);', coalesce(jobname, 'job-' || jobid), schedule, command)
  from cron.job where active order by jobid;
\endif
SQL

# Vault secrets are locked to the project they were made in, so only their names.
q > "$dir/vault-secret-names.txt" <<'SQL'
select to_regclass('vault.secrets') is not null as has_vault \gset
\if :has_vault
select name from vault.secrets order by name;
\endif
SQL

# Every table with rows that a restore should bring back, to check against.
q > "$dir/tables.txt" -c "select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    and n.nspname !~ '^pg_' and n.nspname not in ('information_schema', 'realtime', 'vault', 'cron', 'net', 'supabase_migrations', 'supabase_functions', '_realtime', '_analytics', '_supavisor', 'extensions', 'graphql', 'pgbouncer')
    and format('%I.%I', n.nspname, c.relname) not in ('storage.buckets_vectors', 'storage.vector_indexes', 'storage.migrations', 'auth.schema_migrations')
  order by 1"

q -f "$here/shape.sql" > "$dir/shape.txt"

# What each table holds, taken from the database itself right after the copy.
DB_URL="$DB_URL" bash "$here/contents.sh" "$dir/tables.txt" > "$dir/contents.txt"

for want in roles.sql:100 schema.sql:10000 data.sql:10000 tables.txt:20; do
  [ "$(wc -c < "$dir/${want%:*}")" -ge "${want#*:}" ] || { echo "::error::${want%:*} is too small to be a real copy"; exit 1; }
done
