# Weekly backup

`.github/workflows/db-backup.yml` copies the whole hosted database every Monday at 03:17 Istanbul
time, or whenever it is started by hand. Each run opens its own encrypted file, restores it into an
empty database and compares structure, row counts, contents and Arabic text with the original. The
file is an artifact of the run, kept for 90 days.

- **Opening one** needs the private key, which only the owner holds:
  `age -d -i <key file> -o backup.tar.gz <file>.age`, then unpack it. It is customer data in plain
  text from there on.
- **Restoring one**: `DB_URL=<new, empty Supabase project> bash restore.sh <folder>`,
  then set the vault secrets named in `vault-secret-names.txt`, and run `cron.sql` last.
- **Not in it**: uploaded files, vault secret values, edge functions and their secrets.

