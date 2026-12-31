#!/usr/bin/env bash
# A fingerprint of what every table in a list holds: table|rows|rows with Arabic|
# rows with broken characters|hash of all values. No contents are printed.
#
#   DB_URL=... bash contents.sh <tables.txt>
set -euo pipefail
: "${DB_URL:?}"
{
  echo "set timezone = 'UTC'; set extra_float_digits = 3; begin isolation level repeatable read read only;"
  while read -r t; do
    # Broken: the replacement character, or Arabic that was read as Latin-1.
    echo "select '${t//\"/}', count(*), count(*) filter (where j ~ '[\\u0621-\\u064A]'), count(*) filter (where j ~ '\\uFFFD|[\\u00D8\\u00D9][\\u0080-\\u00BF\\u2018-\\u203A].?[\\u00D8\\u00D9]'), md5(string_agg(md5(j), '' order by md5(j))) from (select to_jsonb(x)::text as j from $t x) s;"
  done < "${1:?usage: contents.sh <tables.txt>}"
  echo "commit;"
} | PGCLIENTENCODING=UTF8 psql "$DB_URL" -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate
