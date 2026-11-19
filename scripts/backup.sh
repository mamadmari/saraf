#!/bin/bash
# Daily database + uploads backup for Saraf
set -e
BACKUP_DIR=/var/backups/saraf
mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y%m%d-%H%M%S)
DATABASE_URL=$(grep -E '^DATABASE_URL=' /opt/saraf/.env | cut -d= -f2-)
pg_dump "$DATABASE_URL" | gzip > "$BACKUP_DIR/saraf-db-$STAMP.sql.gz"
tar -czf "$BACKUP_DIR/saraf-uploads-$STAMP.tar.gz" -C /opt/saraf/src/public uploads
find "$BACKUP_DIR" -type f -mtime +14 -delete
