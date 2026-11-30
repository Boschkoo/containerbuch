#!/bin/bash
# Monatliches VOLL-Backup Container-Manager (DB + Fotos + Code), lokal auf dem Server.
set -euo pipefail
ROOT=${CM_ROOT:-/opt/container-mgmt}
DEST=$ROOT/backups
KEEP=2
TS=$(date +%Y%m%d)
mkdir -p "$DEST"; chmod 700 "$DEST"
# 1) Konsistenter DB-Snapshot (WAL-sicher)
python3 -c "import sqlite3;s=sqlite3.connect('$ROOT/data/containers.db');d=sqlite3.connect('$ROOT/data/_snapshot.db');s.backup(d);d.close();s.close()"
# 2) Voll-tar: Snapshot-DB + uploads + Code, ohne Cache/alte Backups
cd /opt && tar czf "$DEST/cm-VOLL-$TS.tar.gz" \
  --exclude='container-mgmt/__pycache__' --exclude='container-mgmt/backups' \
  --exclude='container-mgmt/data/*.bak*' --exclude='*.pyc' container-mgmt
rm -f "$ROOT/data/_snapshot.db"; chmod 600 "$DEST/cm-VOLL-$TS.tar.gz"
# 3) Verifizieren: Fotos + DB drin?
F=$(tar tzf "$DEST/cm-VOLL-$TS.tar.gz" | grep -c 'uploads/' || true)
D=$(tar tzf "$DEST/cm-VOLL-$TS.tar.gz" | grep -c '_snapshot.db' || true)
if [ "$F" -lt 1 ] || [ "$D" -lt 1 ]; then echo "FEHLER: unvollstaendig (Fotos=$F DB=$D)"; exit 1; fi
# 4) Alte DB-only Monatsordner + alte Voll-tars aufraeumen (letzte KEEP behalten)
find "$DEST" -maxdepth 1 -type d -regextype posix-extended -regex ".*/[0-9]{4}-[0-9]{2}" -exec rm -rf {} + 2>/dev/null || true
ls -1t "$DEST"/cm-VOLL-*.tar.gz | tail -n +$((KEEP+1)) | xargs -r rm -f
echo "Backup OK: cm-VOLL-$TS.tar.gz (Fotos=$F, $(du -h "$DEST/cm-VOLL-$TS.tar.gz" | cut -f1))"
