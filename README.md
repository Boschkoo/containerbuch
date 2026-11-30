# Containerbuch

**Deutsch** · [English](#english)

Das digitale Containerbuch für Baustellen: Jeder Abfallcontainer wird mit Fotos, Material,
AVV-Abfallschlüssel, Entsorger und Abfuhr dokumentiert, damit die Nachweis- und Registerpflichten
nach §§ 49/50 KrWG ohne Zettelwirtschaft erfüllt sind. Läuft im Browser auf Handy, Tablet und PC
(als Web-App installierbar), ohne App-Store.

## Funktionen

- **Container erfassen:** Nummer, Typ, Größe, Material mit AVV-Schlüssel, Standort, Fotos (mit Drehen/Ersetzen)
- **Abfuhr & Anfragen:** Tauschen, Abbestellen, Abfahren als Anfrage; Admins geben frei; Textvorlage für die Disposition
- **KrWG-Register:** Entsorgerregister mit Entsorger- und Anlagennummern, Verwiegung mit Wiegeschein, Verwertungsverfahren (R/D-Codes)
- **Mehrere Baustellen:** Rollen je Baustelle (Superadmin, Admin, Mitarbeiter, Fahrer, Lesezugang u. a.)
- **Nachvollziehbarkeit:** Änderungsprotokoll je Container, Audit-Log, Anmeldeprotokoll mit automatischer Löschfrist
- **Export:** CSV und druckfertige Liste
- **Sicherheit:** bcrypt-Passwörter, serverseitige Rechteprüfung, interne Seiten nur mit passender Rolle

## Technik

Python 3.10+ mit FastAPI und uvicorn, SQLite als Datenbank, ein einziges `index.html` mit
Vanilla-JavaScript (`static/app.js`). Keine Build-Schritte, keine externen Dienste.

## Schnellstart

```bash
git clone https://github.com/Boschkoo/containerbuch.git
cd containerbuch
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # CM_ADMIN_USER / CM_ADMIN_PASSWORD eintragen
set -a && . ./.env && set +a
mkdir -p data uploads
uvicorn app:app --host 127.0.0.1 --port 8004
```

Dann `http://127.0.0.1:8004` öffnen und mit dem Admin aus der `.env` anmelden. Beim ersten Start
werden die Datenbank (`data/containers.db`) und eine **Demo-Baustelle** angelegt. Ist kein
`CM_ADMIN_PASSWORD` gesetzt, steht ein Zufallspasswort einmalig im Log.

## Betrieb auf einem Server

- `deploy/containerbuch.service`: systemd-Dienst (eigener Benutzer, `ProtectSystem=strict`)
- `deploy/nginx.conf.example`: nginx mit TLS, Sicherheits-Headern und Login-Ratenbegrenzung
- `daily_db_backup.sh`: tägliches, WAL-sicheres SQLite-Backup mit Rotation und optionaler Off-Site-Kopie
- `auto_backup.sh`: monatliches Voll-Backup (Datenbank, Fotos, Code)

## Anpassen

- **Impressum und Datenschutz** (`static/impressum.html`, `static/datenschutz.html`) sind Vorlagen:
  alle Angaben in `[eckigen Klammern]` durch die eigenen ersetzen. Das ist keine Rechtsberatung.
- **Listen** (Entsorger, Transporteure, Standorte): `data/lists.json` oder direkt in der App.
- **Disposition-Vorlage:** Partner in `TAUSCH_MENTIONS` in `static/app.js`.
- **Design:** `static/theme-*.css`.

## Lizenz

MIT, siehe [LICENSE](LICENSE). Beiträge sind willkommen: Issues und Pull Requests gern.

---

<a name="english"></a>
## English

**Containerbuch** ("container log") is a web app for documenting waste containers on construction
sites: photos, material with European Waste Catalogue (AVV) code, disposal company, pickups,
weighing and recovery codes. It covers the German record-keeping duties under §§ 49/50 KrWG
(Circular Economy Act). The interface is German.

**Stack:** Python 3.10+, FastAPI, uvicorn, SQLite, a single-page frontend in plain JavaScript.
No build step, no external services.

**Quick start:** see the commands above. Copy `.env.example` to `.env`, set `CM_ADMIN_USER` and
`CM_ADMIN_PASSWORD`, then run `uvicorn app:app`. On first start the database and a demo site are
created. Without a password, a random one is printed once to the log.

**Deployment:** systemd unit and nginx example in `deploy/`, backup scripts in the repository root.
Imprint and privacy pages are templates — replace everything in `[brackets]`.

**License:** MIT.
