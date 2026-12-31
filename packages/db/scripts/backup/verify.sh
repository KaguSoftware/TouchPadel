#!/usr/bin/env bash
# Compares a restored database with the folder it came from: every table is there
# and holds as many rows as were saved. Prints totals only, never contents.
#
#   DB_URL=<the restored database> bash verify.sh <folder>
set -euo pipefail
export LC_ALL=C
here="$(cd "$(dirname "$0")" && pwd)"

dir="${1:?usage: verify.sh <folder>}"
: "${DB_URL:?}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
q() { psql "$DB_URL" -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate "$@"; }

# Rows per table as saved: the lines between "COPY x (...) FROM stdin;" and "\."
awk '/^COPY .* FROM stdin;$/ && !on { t = $2; gsub(/"/, "", t); n = 0; on = 1; next }
     on && $0 == "\\." { print t "|" n; on = 0; next } on { n++ }' "$dir/data.sql" | sort > "$work/saved.txt"
cut -d'|' -f1 "$work/saved.txt" | sort > "$work/names.txt"
sed 's/"//g' "$dir/tables.txt" | sort > "$work/expected.txt"
missing="$(comm -13 "$work/names.txt" "$work/expected.txt")"
[ -z "$missing" ] || { echo "::error::Tables missing from the backup: $(echo $missing)"; exit 1; }

# The money records by name: renaming one must not drop it from the backup unseen.
for t in payments refunds audit_log stock_movements sync_replays; do
  grep -qx "public.$t" "$work/names.txt" || { echo "::error::public.$t is not in the backup"; exit 1; }
done
echo "Payments, refunds, audit log, stock movements and sync replays are in the backup"

while read -r t; do echo "select '$t|' || count(*) from \"${t%%.*}\".\"${t#*.}\";"; done < "$work/names.txt" > "$work/count.sql"
q -f "$work/count.sql" | sort > "$work/restored.txt"
if ! diff "$work/saved.txt" "$work/restored.txt" > "$work/diff.txt"; then
  echo "::error::Row counts differ in: $(grep '^<' "$work/diff.txt" | cut -c3- | cut -d'|' -f1 | xargs)"; exit 1
fi
q -f "$here/shape.sql" > "$work/shape.txt"
if ! diff "$dir/shape.txt" "$work/shape.txt" > "$work/diff.txt"; then
  echo "::error::Structure differs in: $(grep '^[<>]' "$work/diff.txt" | cut -c3- | cut -d'|' -f1,2 | sort -u | tr '\n' ';')"; exit 1
fi
# The values themselves. A table people wrote to while the copy was being made
# differs honestly, so those are named, not failed; read the list.
bash "$here/contents.sh" "$dir/tables.txt" > "$work/contents.txt"
total() { awk -F'|' -v c="$2" '{ n += $c } END { print n + 0 }' "$1"; }
changed="$(diff "$dir/contents.txt" "$work/contents.txt" | grep '^<' | cut -c3- | cut -d'|' -f1 | xargs || true)"
echo "Contents identical to the live database in $(($(wc -l < "$dir/contents.txt") - $(echo "$changed" | wc -w))) of $(wc -l < "$dir/contents.txt") tables. Different: ${changed:-none}"
echo "Rows with Arabic text: live $(total "$dir/contents.txt" 3), restored $(total "$work/contents.txt" 3). Rows with broken characters: live $(total "$dir/contents.txt" 4), restored $(total "$work/contents.txt" 4)"
# The scheduled jobs load too; rolled back so that none of them ever runs here.
want="$(grep -c '^select cron.schedule' "$dir/cron.sql" || true)"
got="$({ echo 'begin;'; sed 's/^select cron.schedule/select '"''"' from cron.schedule/' "$dir/cron.sql"; echo "select 'jobs=' || count(*) from cron.job; rollback;"; } | q | sed -n 's/^jobs=//p')"
[ "$want" = "$got" ] || { echo "::error::$want scheduled jobs saved, $got restored"; exit 1; }
cut -d"|" -f1,2 "$work/shape.txt" | sed "s/|/: /;s/^/same as the original, /"
users="$(q -c 'select count(*) > 0 from auth.users')"
hashes="$(q -c "select count(*) > 0 from auth.users where encrypted_password <> ''")"
echo "Restored and compared: $(wc -l < "$work/names.txt") tables, every row count matches; $got scheduled jobs; logins present: $users; password hashes present: $hashes"
