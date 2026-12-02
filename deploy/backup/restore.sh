#!/bin/sh
# Restore a backup made by backup.sh into the database named by PGDATABASE,
# replacing what's there. Stop the app first, so nothing writes meanwhile.
#   ./restore.sh backups/karthik_docs-20261129-020000.dump
# Connection: PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD. Optional: PG_BIN.
set -eu

file="${1:?usage: restore.sh <backup.dump>}"
bin="${PG_BIN:+$PG_BIN/}"
: "${PGDATABASE:?PGDATABASE is not set}"

[ -f "$file" ] || { echo "restore: no such file: $file" >&2; exit 1; }
"${bin}pg_restore" --list "$file" > /dev/null    # readable before touching anything

echo "restore: replacing database $PGDATABASE on ${PGHOST:-localhost} with $file"
"${bin}pg_restore" --clean --if-exists --no-owner --single-transaction --dbname="$PGDATABASE" "$file"
echo "restore: done. Start the app; Flyway checks the schema version on start."
