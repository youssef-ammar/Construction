#!/bin/sh
# Dumps the database and archives uploaded files, keeping RETENTION_DAYS of history.
# Needs PGHOST, PGUSER, PGPASSWORD, PGDATABASE.
set -eu
dir="${BACKUP_DIR:-/backups}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$dir"
umask 077
pg_dump --format=custom --file="$dir/db-$stamp.dump.partial"
mv "$dir/db-$stamp.dump.partial" "$dir/db-$stamp.dump"
if [ -d "${STORAGE_DIR:-/data/storage}" ]; then
  tar -czf "$dir/files-$stamp.tar.gz" -C "${STORAGE_DIR:-/data/storage}" .
fi
find "$dir" -type f \( -name 'db-*' -o -name 'files-*' \) -mtime +"${RETENTION_DAYS:-14}" -delete
echo "Backup written: $dir/db-$stamp.dump"
