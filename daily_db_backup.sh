#!/bin/bash
# Taegliches DB-Backup Container-Manager (nur SQLite, WAL-sicher), lokal auf dem Server.
# Ergaenzt das monatliche VOLL-Backup (Fotos+Code) um ein tagesaktuelles DB-Snapshot.
set -euo pipefail
ROOT=${CM_ROOT:-/opt/container-mgmt}
DEST=$ROOT/backups/daily-db
KEEP=14
TS=$(date +%Y%m%d-%H%M)
mkdir -p "$DEST"; chmod 700 "$DEST"
# Konsistenter WAL-sicherer Snapshot via SQLite Online-Backup-API
python3 -c "import sqlite3;s=sqlite3.connect('$ROOT/data/containers.db');d=sqlite3.connect('$DEST/_snap.db');s.backup(d);d.close();s.close()"
gzip -c "$DEST/_snap.db" > "$DEST/cm-db-$TS.db.gz"
rm -f "$DEST/_snap.db"; chmod 600 "$DEST/cm-db-$TS.db.gz"
# Integritaet: Gzip intakt?
if ! gzip -t "$DEST/cm-db-$TS.db.gz" 2>/dev/null; then echo "FEHLER: gzip defekt"; exit 1; fi
# Integritaet: gueltiges SQLite? (ohne Pipe -> kein SIGPIPE unter pipefail)
TMP=$(mktemp)
gzip -dc "$DEST/cm-db-$TS.db.gz" > "$TMP"
HDR=$(head -c 15 "$TMP")
rm -f "$TMP"
case "$HDR" in "SQLite format 3"*) : ;; *) echo "FEHLER: kein gueltiges SQLite-Snapshot"; exit 1;; esac
# Aufraeumen: nur die letzten KEEP behalten
ls -1t "$DEST"/cm-db-*.db.gz | tail -n +$((KEEP+1)) | xargs -r rm -f
# Optionale Off-Site-Kopie (z. B. per rrsync eingesperrter Schluessel); tolerant, blockt lokales Backup nicht.
# OFFSITE_TARGET="user@backup-host:./"  OFFSITE_KEY="/root/.ssh/id_offsite"
if [ -n "${OFFSITE_TARGET:-}" ]; then
  set +e
  rsync -a --delete -e "ssh -i ${OFFSITE_KEY:-/root/.ssh/id_offsite} -o BatchMode=yes -o ConnectTimeout=15" "$DEST/" "$OFFSITE_TARGET" \
    && echo "Off-Site-Push OK" || echo "WARN: Off-Site-Push fehlgeschlagen"
  set -e
fi
echo "DB-Backup OK: cm-db-$TS.db.gz ($(du -h "$DEST/cm-db-$TS.db.gz" | cut -f1)), behalte $KEEP"
