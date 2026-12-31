#!/usr/bin/env bash
# For the throwaway test database only. The hosted project's own auth and storage
# tables can be newer than the ones the CLI starts, so a column or table they
# have gained is added here first, as plain text, and named in the output.
# A new hosted project is up to date already and does not need this.
#
#   DB_URL=<throwaway database, as supabase_admin> bash fit-platform.sh <folder>
set -euo pipefail

dir="${1:?usage: fit-platform.sh <folder>}"
: "${DB_URL:?}"
q() { psql "$DB_URL" -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate "$@"; }
# Column names as saved, from the "COPY auth.users (id, ...) FROM stdin;" lines.
saved="$(sed -nE 's/^COPY "?(auth|storage)"?\."?([a-z0-9_]+)"? \((.*)\) FROM stdin;$/\1 \2 \3/p' "$dir/data.sql" | tr -d '",' |
  awk '{ for (i = 3; i <= NF; i++) print $1 "." $2 "." $i }' | LC_ALL=C sort)"
here="$(q -c "select table_schema || '.' || table_name || '.' || column_name from information_schema.columns where table_schema in ('auth', 'storage')" | LC_ALL=C sort)"
LC_ALL=C comm -23 <(echo "$saved") <(echo "$here") | while IFS=. read -r s t c; do
  echo "Newer in the hosted project, added to the test database: $s.$t.$c"
  q -c "set client_min_messages = error; create table if not exists \"$s\".\"$t\" (); grant all on \"$s\".\"$t\" to postgres; alter table \"$s\".\"$t\" add column \"$c\" text" < /dev/null
done
