#!/bin/sh
# One PostgreSQL backup: a compressed custom-format dump (pg_restore can restore
# all or part of it), then backups older than RETAIN_DAYS are deleted.
# Connection: the usual libpq variables (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD).
# Optional: BACKUP_DIR (default ./backups), RETAIN_DAYS (default 14), PG_BIN (folder with pg_dump).
set -eu

dir="${BACKUP_DIR:-./backups}"
keep="${RETAIN_DAYS:-14}"
bin="${PG_BIN:+$PG_BIN/}"
db="${PGDATABASE:?PGDATABASE is not set}"
stamp="$(date -u +%Y%m%d-%H%M%S)"
file="$dir/$db-$stamp.dump"

mkdir -p "$dir"
# Write to a temporary name first: a half-written file must never look like a backup.
"${bin}pg_dump" --format=custom --compress=6 --no-owner --file="$file.partial"
mv "$file.partial" "$file"
# A dump that pg_restore can't read is not a backup.
"${bin}pg_restore" --list "$file" > /dev/null
echo "backup: wrote $file ($(du -h "$file" | cut -f1))"

find "$dir" -name "$db-*.dump" -type f -mtime +"$keep" -print -delete | sed 's/^/backup: removed /'
