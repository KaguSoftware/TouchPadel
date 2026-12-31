#!/usr/bin/env bash
# Puts a folder written by dump.sh into a NEW, EMPTY Supabase database.
#
#   DB_URL=<the new database> bash restore.sh <folder>
#
# Not done here, on purpose: cron.sql (run it last, by hand), the vault secrets
# named in vault-secret-names.txt, and uploaded files.
# Errors show a code and a line number only, because their text can quote a row.
set -euo pipefail

dir="${1:?usage: restore.sh <folder>}"
: "${DB_URL:?}"
export PGOPTIONS='-c client_min_messages=error'
tables="$(psql "$DB_URL" -X -qAt -c "select count(*) from pg_tables where schemaname = 'public'")"
[ "$tables" = 0 ] || { echo "This database already has $tables tables. Restore into a new, empty project."; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# A new project gives signed-out visitors every new table and function by default.
# Take that back first; schema.sql then sets each permission as it was.
for kind in tables sequences functions; do
  echo "alter default privileges for role postgres in schema public revoke all on $kind from anon, authenticated, service_role;"
done > "$work/closed.sql"

# Roles may complain about ones Supabase manages itself.
psql "$DB_URL" -X -q -v VERBOSITY=sqlstate -f "$dir/roles.sql" > /dev/null 2>&1 || true
# One transaction: a restore that fails leaves the database empty. Triggers stay
# off, so the rows land exactly as they were saved.
psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -v SHOW_CONTEXT=never --single-transaction -o /dev/null \
  -f "$work/closed.sql" -f "$dir/schema.sql" \
  -c 'set session_replication_role = replica' -f "$dir/data.sql" \
  -c 'set session_replication_role = origin' -f "$dir/extras.sql" -f "$dir/migrations.sql"
