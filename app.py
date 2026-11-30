"""
Container Management System
============================
Web-App zur Dokumentation und Verwaltung von Abfall-Containern.
Pro Container: Standort, Material, AVV-Nr, Fotos, Entsorger, Status.
Rollen: Admin (volle Kontrolle), Worker (Anfragen), Readonly (nur lesen).
SQLite als einzige Datenquelle.
"""
import os, json, time, uuid, shutil, hashlib, secrets, sqlite3, bcrypt, html
from datetime import datetime, timedelta
from pathlib import Path
import re
from fastapi import FastAPI, UploadFile, File, Form, Request, Depends, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse, JSONResponse, FileResponse, RedirectResponse
from typing import Optional
from PIL import Image, ImageOps
import io

app = FastAPI(title="Container Management", docs_url=None, redoc_url=None)

# Auth — User werden aus SQLite geladen
SESSIONS = {}  # token -> {"user": str, "role": str, "last_seen": datetime}
SESSION_IDLE_DAYS = 14  # Session verfällt nach 14 Tagen Inaktivität (mitigiert geleakte Tokens)
WRITE_ROLES = ("superadmin", "admin", "worker", "driver")  # alle ausser readonly dürfen schreiben
SESSION_COOKIE = "cm_sess"  # HttpOnly-Cookie für Browser-GETs ohne Header-Möglichkeit (<img>, window.open-Download)


def _set_session_cookie(response, token: str):
    """Setzt das Session-Cookie. Nötig für <img src>/Datei-Downloads, die keinen X-Token-Header senden können."""
    response.set_cookie(SESSION_COOKIE, token, max_age=SESSION_IDLE_DAYS * 86400,
                        httponly=True, secure=True, samesite="lax", path="/")


def hash_password(pw: str) -> str:
    """bcrypt-Hash erzeugen (cost factor 12)."""
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(12)).decode()


def verify_password(pw: str, stored_hash: str) -> bool:
    """Prüft Passwort gegen bcrypt-Hash ODER SHA256-Hash (Legacy).
    Returns True wenn match.
    """
    if not stored_hash or not pw:
        return False
    # bcrypt-Hash beginnt mit $2a$ / $2b$ / $2y$
    if stored_hash.startswith("$2"):
        try:
            return bcrypt.checkpw(pw.encode(), stored_hash.encode())
        except Exception:
            return False
    # Legacy SHA256 (64 Hex-Zeichen)
    return hashlib.sha256(pw.encode()).hexdigest() == stored_hash


def _migrate_password_to_bcrypt(username: str, plain_pw: str):
    """Wenn User noch SHA256 hat, beim nächsten erfolgreichen Login auf bcrypt upgraden."""
    new_hash = hash_password(plain_pw)
    conn = get_db()
    conn.execute("UPDATE users SET pw_hash=? WHERE name=?", (new_hash, username))
    conn.commit(); conn.close()


def _extract_token(request: Request) -> str:
    """Token aus Header X-Token oder Query ?token= lesen (Query nur noch für Datei-Downloads via window.open)."""
    tk = request.headers.get("x-token", "") or request.query_params.get("token", "")
    return tk.strip() if tk else ""


def _validate_session(tk: str) -> dict | None:
    """Token gegen SESSIONS prüfen inkl. Idle-Expiry. Updated last_seen."""
    if not tk:
        return None
    sess = SESSIONS.get(tk)
    if not sess:
        return None
    # Idle-Expiry: zu lange inaktive Sessions verfallen (und werden aus DB entfernt)
    last = sess.get("last_seen")
    if isinstance(last, datetime) and datetime.now() - last > timedelta(days=SESSION_IDLE_DAYS):
        SESSIONS.pop(tk, None)
        _delete_session(tk)
        return None
    sess["last_seen"] = datetime.now()
    return sess


def get_session(request: Request) -> dict | None:
    """Aktuelle Session aus Header X-Token oder Query ?token=."""
    return _validate_session(_extract_token(request))


def get_session_any(request: Request) -> dict | None:
    """Wie get_session, akzeptiert ZUSÄTZLICH das Session-Cookie — für Browser-GETs ohne
    Header-Möglichkeit (<img src>, window.open-Downloads)."""
    return _validate_session(_extract_token(request) or request.cookies.get(SESSION_COOKIE, ""))


def require_auth(request: Request) -> dict:
    """FastAPI-Dependency: 401 wenn nicht eingeloggt."""
    sess = get_session(request)
    if not sess:
        raise HTTPException(status_code=401, detail="Nicht angemeldet")
    return sess


def require_role(*roles: str):
    """FastAPI-Dependency-Factory: 403 wenn falsche Rolle (globale Rolle aus Token)."""
    def _checker(request: Request) -> dict:
        sess = require_auth(request)
        if sess.get("role") not in roles:
            raise HTTPException(status_code=403, detail=f"Rolle {roles} erforderlich")
        return sess
    return _checker


# ── Multi-Tenant Helpers ──

def get_user_sites(user: str) -> list[dict]:
    """Liste aller Baustellen auf die der User Zugriff hat (inkl. Rolle pro Site)."""
    conn = get_db()
    rows = conn.execute("""
        SELECT s.id, s.name, s.customer, s.address, usa.role_in_site
        FROM user_site_access usa
        JOIN sites s ON s.id = usa.site_id
        WHERE usa.user = ? AND s.active = 1
        ORDER BY s.name
    """, (user,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def get_role_in_site(user: str, site_id: str) -> str | None:
    """Rolle des Users in dieser Baustelle, oder None wenn kein Zugriff."""
    conn = get_db()
    row = conn.execute("""
        SELECT role_in_site FROM user_site_access WHERE user = ? AND site_id = ?
    """, (user, site_id)).fetchone()
    conn.close()
    return row["role_in_site"] if row else None


def _site_access_for(sess: dict, container_id: str = None) -> dict:
    """Gemeinsame Site-Validierung für eine bereits ermittelte Session.
    Setzt sess['effective_role']. Optionaler Container-Site-Match.
    """
    site_id = sess.get("active_site_id")
    if not site_id:
        raise HTTPException(400, "Keine Baustelle gewählt")

    # Site existiert und aktiv?
    conn = get_db()
    site_row = conn.execute("SELECT id, name, active FROM sites WHERE id = ?", (site_id,)).fetchone()
    conn.close()
    if not site_row or not site_row["active"]:
        raise HTTPException(404, "Baustelle nicht gefunden oder archiviert")

    # User hat Zugriff?
    if sess.get("role") != "superadmin":
        role = get_role_in_site(sess["user"], site_id)
        if not role:
            raise HTTPException(403, f"Kein Zugriff auf Baustelle {site_row['name']}")
        sess["effective_role"] = role
    else:
        sess["effective_role"] = "superadmin"
    sess["active_site_name"] = site_row["name"]

    # Container-Check
    if container_id:
        c = get_container_by_id(container_id)
        if not c:
            raise HTTPException(404, "Container nicht gefunden")
        if c.get("site_id") != site_id and sess.get("role") != "superadmin":
            raise HTTPException(403, "Container gehört zu anderer Baustelle")

    return sess


def require_site_access(request: Request, container_id: str = None) -> dict:
    """Prüft Auth (Header/Query) + Site-Zugriff. Setzt sess['effective_role']."""
    return _site_access_for(require_auth(request), container_id)


def require_site_access_dl(request: Request) -> dict:
    """Download-Variante: akzeptiert AUCH Cookie-Auth (für window.open-Downloads, die keinen Header setzen können)."""
    sess = get_session_any(request)
    if not sess:
        raise HTTPException(status_code=401, detail="Nicht angemeldet")
    return _site_access_for(sess)


def require_site_role(*allowed_roles: str):
    """Wie require_role aber gegen role_in_site (Rolle in der aktuellen Baustelle)."""
    def _checker(request: Request) -> dict:
        sess = require_site_access(request)
        if sess.get("effective_role") not in allowed_roles:
            raise HTTPException(status_code=403, detail=f"Rolle {allowed_roles} in dieser Baustelle erforderlich")
        return sess
    return _checker

# Erst-Einrichtung: Ist die Benutzer-Tabelle leer, wird genau EIN Superadmin angelegt.
# Name/Passwort kommen aus der Umgebung (CM_ADMIN_USER / CM_ADMIN_PASSWORD, siehe .env.example).
# Ohne CM_ADMIN_PASSWORD wird ein Zufallspasswort erzeugt und einmalig ins Log geschrieben.
def _bootstrap_admin():
    name = (os.environ.get("CM_ADMIN_USER") or "admin").strip() or "admin"
    pw = os.environ.get("CM_ADMIN_PASSWORD") or ""
    if not pw:
        pw = secrets.token_urlsafe(12)
        print(f"[Containerbuch] Erster Superadmin '{name}' angelegt. Passwort: {pw} "
              "(bitte nach dem ersten Login aendern)", flush=True)
    return name, hash_password(pw), "superadmin"


def _init_users_table():
    conn = get_db()
    conn.execute("""CREATE TABLE IF NOT EXISTS users (
        name TEXT PRIMARY KEY,
        pw_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'worker'
    )""")
    # primary_site_id wird beim Login gelesen -> auf frischer DB idempotent nachziehen
    cols = [r[1] for r in conn.execute("PRAGMA table_info(users)")]
    if "primary_site_id" not in cols:
        conn.execute("ALTER TABLE users ADD COLUMN primary_site_id TEXT")
    # Nur Default-User einfügen wenn Tabelle leer
    count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if count == 0:
        name, pw, role = _bootstrap_admin()
        conn.execute("INSERT OR IGNORE INTO users (name, pw_hash, role) VALUES (?,?,?)", (name, pw, role))
    conn.commit()
    conn.close()


def get_user(username: str) -> dict | None:
    conn = get_db()
    row = conn.execute("SELECT name, pw_hash, role FROM users WHERE LOWER(name)=LOWER(?)", (username,)).fetchone()
    conn.close()
    if row:
        return {"name": row["name"], "pw": row["pw_hash"], "role": row["role"]}
    return None



@app.post("/api/login")
async def login(request: Request):
    data = await request.json()
    user = data.get("user", "")
    pw = data.get("pw", "")
    requested_site = (data.get("site_id", "") or "").strip()
    u = get_user(user)
    if not (u and verify_password(pw, u["pw"])):
        return JSONResponse({"status": "error", "message": "Falsche Zugangsdaten"}, status_code=401)

    # Legacy SHA256 → auto-Upgrade zu bcrypt
    if not u["pw"].startswith("$2"):
        try: _migrate_password_to_bcrypt(u["name"], pw)
        except Exception: pass

    # Site-Auswahl: requested_site oder primary_site_id des Users
    conn = get_db()
    user_row = conn.execute("SELECT primary_site_id FROM users WHERE name = ?", (u["name"],)).fetchone()
    primary_site = user_row["primary_site_id"] if user_row else "demo"
    active_site = requested_site or primary_site

    # Hat User Zugriff auf gewählte Site?
    if u["role"] != "superadmin":
        access = conn.execute("""
            SELECT role_in_site FROM user_site_access WHERE user = ? AND site_id = ?
        """, (u["name"], active_site)).fetchone()
        if not access:
            conn.close()
            return JSONResponse(
                {"status": "error", "message": f"Kein Zugriff auf diese Baustelle"},
                status_code=403
            )

    # Site aktiv?
    site_row = conn.execute("SELECT id, name, active FROM sites WHERE id = ?", (active_site,)).fetchone()
    if (not site_row or not site_row["active"]) and not requested_site:
        # primary_site ungueltig/archiviert -> erste zugaengliche aktive Baustelle nehmen
        if u["role"] == "superadmin":
            site_row = conn.execute(
                "SELECT id, name, active FROM sites WHERE active = 1 ORDER BY name LIMIT 1").fetchone()
        else:
            site_row = conn.execute("""
                SELECT s.id, s.name, s.active FROM sites s
                JOIN user_site_access a ON a.site_id = s.id
                WHERE a.user = ? AND s.active = 1 ORDER BY s.name LIMIT 1
            """, (u["name"],)).fetchone()
        if site_row:
            active_site = site_row["id"]
    conn.close()
    if not site_row or not site_row["active"]:
        return JSONResponse(
            {"status": "error", "message": "Baustelle nicht gefunden oder archiviert"},
            status_code=404
        )

    token = secrets.token_hex(16)
    sess = {
        "user": u["name"],
        "role": u["role"],
        "active_site_id": active_site,
        "active_site_name": site_row["name"],
        "last_seen": datetime.now(),
        "login_at": datetime.now(),
    }
    SESSIONS[token] = sess
    _persist_session(token, sess)  # überlebt Service-Restart
    _update_user_seen(u["name"], u["role"])
    try:
        _client_ip = request.client.host if request and request.client else ""
        _ua = request.headers.get("user-agent", "") if request else ""
        _log_login(u["name"], u["role"], _client_ip, _ua)
    except Exception:
        pass
    resp = JSONResponse({
        "status": "ok",
        "token": token,
        "role": u["role"],
        "active_site_id": active_site,
        "active_site_name": site_row["name"],
    })
    _set_session_cookie(resp, token)  # für <img>/Download-GETs ohne Header
    return resp


def _init_user_status():
    """Erstellt user_status Tabelle falls nötig."""
    conn = get_db()
    conn.execute("""CREATE TABLE IF NOT EXISTS user_status (
        user TEXT PRIMARY KEY,
        role TEXT,
        last_seen TEXT,
        login_at TEXT
    )""")
    conn.commit()
    conn.close()

def _update_user_seen(user: str, role: str):
    """Aktualisiert last_seen in DB."""
    conn = get_db()
    conn.execute("""INSERT OR REPLACE INTO user_status (user, role, last_seen, login_at)
        VALUES (?, ?, ?, COALESCE((SELECT login_at FROM user_status WHERE user=?), ?))""",
        (user, role, datetime.now().isoformat(), user, datetime.now().isoformat()))
    conn.commit()
    conn.close()



def _init_login_events():
    """Historischer Login-Verlauf."""
    conn = get_db()
    conn.execute("""CREATE TABLE IF NOT EXISTS login_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user TEXT,
        role TEXT,
        logged_in_at TEXT,
        ip TEXT,
        user_agent TEXT
    )""")
    conn.commit(); conn.close()


def _init_sessions_table():
    """Persistente Sessions — überlebt Service-Restart."""
    conn = get_db()
    conn.execute("""CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user TEXT NOT NULL,
        role TEXT NOT NULL,
        login_at TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        active_site_id TEXT
    )""")
    # Idempotente Migration für Alt-DBs ohne active_site_id (verhindert versteckte Schema-Abhängigkeit)
    cols = [r[1] for r in conn.execute("PRAGMA table_info(sessions)")]
    if "active_site_id" not in cols:
        conn.execute("ALTER TABLE sessions ADD COLUMN active_site_id TEXT")
    conn.commit(); conn.close()


def _load_sessions_into_memory():
    """Beim Service-Start: persistierte Sessions in SESSIONS-Dict laden."""
    conn = get_db()
    # active_site_id might be NULL für alte sessions, default zu primary
    rows = conn.execute("""
        SELECT s.token, s.user, s.role, s.login_at, s.last_seen, s.active_site_id,
               u.primary_site_id
        FROM sessions s
        LEFT JOIN users u ON u.name = s.user
    """).fetchall()
    conn.close()
    cutoff = datetime.now() - timedelta(days=30)  # Sessions älter als 30 Tage verwerfen
    for r in rows:
        try:
            last_seen_dt = datetime.fromisoformat(r["last_seen"])
        except Exception:
            continue
        if last_seen_dt < cutoff:
            continue
        SESSIONS[r["token"]] = {
            "user": r["user"], "role": r["role"],
            "active_site_id": r["active_site_id"] or r["primary_site_id"] or "demo",
            "last_seen": last_seen_dt,
            "login_at": datetime.fromisoformat(r["login_at"]) if r["login_at"] else last_seen_dt,
        }


def _persist_session(token: str, sess: dict):
    """Session in DB schreiben (Insert oder Update)."""
    conn = get_db()
    conn.execute("""INSERT OR REPLACE INTO sessions (token, user, role, login_at, last_seen, active_site_id)
        VALUES (?, ?, ?, ?, ?, ?)""",
        (token, sess["user"], sess["role"],
         sess.get("login_at", datetime.now()).isoformat() if isinstance(sess.get("login_at"), datetime) else sess.get("login_at", datetime.now().isoformat()),
         sess["last_seen"].isoformat() if isinstance(sess["last_seen"], datetime) else sess["last_seen"],
         sess.get("active_site_id", "demo")))
    conn.commit(); conn.close()


def _delete_session(token: str):
    conn = get_db()
    conn.execute("DELETE FROM sessions WHERE token=?", (token,))
    conn.commit(); conn.close()

def _init_audit_log():
    """Audit-Log für Site-Wechsel + Access-Änderungen."""
    conn = get_db()
    conn.execute("""CREATE TABLE IF NOT EXISTS audit_log (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        at              TEXT NOT NULL,
        actor           TEXT NOT NULL,
        action          TEXT NOT NULL,
        target_user     TEXT,
        site_id         TEXT,
        old_value       TEXT,
        new_value       TEXT,
        notes           TEXT
    )""")
    conn.commit(); conn.close()


def _audit(actor: str, action: str, target_user: str = None, site_id: str = None,
           old_value: str = None, new_value: str = None, notes: str = None):
    """Schreibt Audit-Eintrag."""
    conn = get_db()
    conn.execute("""INSERT INTO audit_log (at, actor, action, target_user, site_id, old_value, new_value, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (datetime.now().isoformat(), actor, action, target_user, site_id, old_value, new_value, notes))
    conn.commit(); conn.close()


def _log_login(user: str, role: str, ip: str = "", ua: str = ""):
    conn = get_db()
    conn.execute("""INSERT INTO login_events (user, role, logged_in_at, ip, user_agent)
        VALUES (?, ?, ?, ?, ?)""", (user, role, datetime.now().isoformat(), ip or "", (ua or "")[:200]))
    # Loeschfrist (Datenschutzerklaerung): Anmeldeprotokolle mit IP nach 12 Monaten entfernen.
    # logged_in_at ist ISO-Text -> lexikalischer Vergleich ist zeitlich korrekt.
    conn.execute("DELETE FROM login_events WHERE logged_in_at < ?", ((datetime.now() - timedelta(days=365)).isoformat(),))
    conn.commit(); conn.close()

@app.post("/api/heartbeat")
async def heartbeat(request: Request):
    """Wird vom Client alle 30s aufgerufen."""
    data = await request.json()
    token = data.get("token", "")
    user = data.get("user", "")
    if token in SESSIONS:
        # Idle-Expiry auch hier durchsetzen (sonst hält der 30s-Heartbeat eine Session ewig am Leben)
        last = SESSIONS[token].get("last_seen")
        if isinstance(last, datetime) and datetime.now() - last > timedelta(days=SESSION_IDLE_DAYS):
            SESSIONS.pop(token, None)
            _delete_session(token)
            r = JSONResponse({"status": "expired"}, status_code=401)
            r.delete_cookie(SESSION_COOKIE, path="/")
            return r
        SESSIONS[token]["last_seen"] = datetime.now()
        _update_user_seen(SESSIONS[token]["user"], SESSIONS[token]["role"])
        _persist_session(token, SESSIONS[token])
        # Session-Cookie (neu)setzen: bootstrappt bestehende Sessions nach Deploy + verlängert die Laufzeit
        resp = JSONResponse({"status": "ok"})
        _set_session_cookie(resp, token)
        return resp
    # SECURITY 2026-06-16: elif-user-Zweig entfernt — war ein Auth-Bypass (erzeugte eine
    # gueltige Session OHNE Passwortpruefung). heartbeat frischt jetzt NUR eine bereits per
    # Login etablierte Session auf; Reconnect nach Restart laeuft ueber die DB-Persistenz.
    return {"status": "ok"}


@app.post("/api/logout")
async def logout(request: Request):
    """Session serverseitig invalidieren (RAM + DB) + Cookie löschen."""
    tk = _extract_token(request) or request.cookies.get(SESSION_COOKIE, "")
    if tk:
        SESSIONS.pop(tk, None)
        _delete_session(tk)
    resp = JSONResponse({"status": "ok"})
    resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@app.get("/api/online")
async def get_online():
    """Zeigt alle User — online oder zuletzt gesehen. Persistent in DB."""
    from datetime import timedelta
    cutoff = datetime.now() - timedelta(minutes=2)
    conn = get_db()
    rows = conn.execute("SELECT user, role, last_seen, login_at FROM user_status ORDER BY last_seen DESC").fetchall()
    conn.close()
    result = []
    for r in rows:
        try:
            ls = datetime.fromisoformat(r["last_seen"])
        except:
            continue
        is_online = ls > cutoff
        ago = int((datetime.now() - ls).total_seconds())
        if ago < 120:
            ago_text = "jetzt online"
        elif ago < 3600:
            ago_text = f"vor {ago//60} Min"
        elif ago < 86400:
            ago_text = f"vor {ago//3600} Std"
        else:
            days = ago // 86400
            ago_text = f"vor {days}d" if days < 7 else ls.strftime("%d.%m. %H:%M")
        result.append({
            "user": r["user"],
            "role": r["role"],
            "online": is_online,
            "ago": ago_text,
        })
    result.sort(key=lambda x: (not x["online"], x["user"]))
    return result


UPLOAD_DIR = Path(__file__).parent / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)
DB_PATH = Path(__file__).parent / "data" / "containers.db"


# ── SQLite Helpers ──

def get_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    # busy_timeout: bei Parallelzugriff (Handy+Tablet+Surface) kurz warten statt sofort
    # "database is locked" zu werfen. WAL wird EINMALIG beim Start gesetzt (persistent),
    # nicht bei jedem der ~47 Aufrufe.
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def row_to_dict(row) -> dict:
    """Konvertiert eine SQLite Row zu einem dict mit JSON-Feldern."""
    d = dict(row)
    for key in ("fotos", "log"):
        if key in d and isinstance(d[key], str):
            try:
                d[key] = json.loads(d[key])
            except:
                d[key] = []
    return d


def load_containers(site_id: str = None, include_all_sites: bool = False) -> list:
    """Liste der Container. Wenn site_id angegeben: nur diese Baustelle.
    include_all_sites=True ignoriert site_id (nur für Superadmin-Spezial-Views)."""
    conn = get_db()
    if site_id and not include_all_sites:
        rows = conn.execute(
            "SELECT * FROM containers WHERE site_id = ? ORDER BY CAST(container_nr AS INTEGER)",
            (site_id,)
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM containers ORDER BY CAST(container_nr AS INTEGER)"
        ).fetchall()
    conn.close()
    return [row_to_dict(r) for r in rows]


def save_container(c: dict):
    conn = get_db()
    conn.execute("""INSERT OR REPLACE INTO containers
        (id, site_id, container_nr, container_name, standort, bauteil, material, avv_nummer,
         container_groesse, entsorger, transporteur, abfuhrdatum, notiz, status,
         wunschdatum, fotos, log, erstellt, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (c.get("id"), c.get("site_id", "demo"),
         c.get("container_nr"), c.get("container_name"),
         c.get("standort"), c.get("bauteil"), c.get("material"), c.get("avv_nummer"),
         c.get("container_groesse"), c.get("entsorger"), c.get("transporteur"),
         c.get("abfuhrdatum"), c.get("notiz"), c.get("status","aktiv"),
         c.get("wunschdatum"), json.dumps(c.get("fotos",[])), json.dumps(c.get("log",[])),
         c.get("erstellt"), c.get("created_by")))
    conn.commit()
    conn.close()


def get_container_by_id(container_id: str) -> dict | None:
    conn = get_db()
    row = conn.execute("SELECT * FROM containers WHERE id=?", (container_id,)).fetchone()
    conn.close()
    return row_to_dict(row) if row else None


def load_requests(site_id: str = None) -> list:
    conn = get_db()
    if site_id:
        rows = conn.execute("SELECT * FROM requests WHERE site_id = ? ORDER BY created", (site_id,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM requests ORDER BY created").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def save_request_db(r: dict):
    conn = get_db()
    conn.execute("""INSERT OR REPLACE INTO requests
        (id, container_id, anfrage_typ, neue_groesse, wunschdatum, user, notiz, status, created, approved_at, site_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (r.get("id"), r.get("container_id"), r.get("anfrage_typ"), r.get("neue_groesse"),
         r.get("wunschdatum"), r.get("user"), r.get("notiz"), r.get("status"),
         r.get("created"), r.get("approved_at"), r.get("site_id", "demo")))
    conn.commit()
    conn.close()


# Site-scoped Lists: nur diese werden pro Baustelle geführt (verschiedene Container-Nummern + Standorte je Site)
SITE_SCOPED_LISTS = {"container_namen", "standorte"}
# Andere Lists (entsorger, transporteure, ...) bleiben global — werden über alle Baustellen geteilt.


def load_lists(site_id: str = None) -> dict:
    """Lädt Lists. Für site-scoped Lists werden site-spezifische + globale Einträge gemerged.
    Globale Lists (NULL site_id) gelten für alle Baustellen."""
    conn = get_db()
    rows = conn.execute("SELECT list_name, value, site_id FROM lists ORDER BY list_name, value").fetchall()
    conn.close()
    result = {}
    for r in rows:
        # Site-scoped: nur drin wenn site_id passt (oder global)
        if r["list_name"] in SITE_SCOPED_LISTS and site_id:
            if r["site_id"] is not None and r["site_id"] != site_id:
                continue
        # dedupe
        bucket = result.setdefault(r["list_name"], [])
        if r["value"] not in bucket:
            bucket.append(r["value"])
    return result


def compress_image(file_obj, max_size=1200, quality=80):
    """Komprimiert Bilder auf max_size px und quality%."""
    try:
        img = Image.open(file_obj)
        try:
            img = ImageOps.exif_transpose(img)
        except: pass
        w, h = img.size
        if w > max_size or h > max_size:
            ratio = min(max_size/w, max_size/h)
            img = img.resize((int(w*ratio), int(h*ratio)), Image.LANCZOS)
        buf = io.BytesIO()
        img.convert("RGB").save(buf, "JPEG", quality=quality, optimize=True)
        buf.seek(0)
        return buf
    except:
        file_obj.seek(0)
        return file_obj


# Serve uploads — AUTHENTIFIZIERT (vorher öffentlicher StaticFiles-Mount). Browser-<img> kann keinen
# Header senden → Auth läuft über das Session-Cookie. Zusätzlich Site-Check anhand der Container-ID
# (= Dateinamen-Präfix). Path(...).name verhindert Path-Traversal.
@app.get("/uploads/{fname}")
async def serve_upload(fname: str, request: Request):
    sess = get_session_any(request)
    if not sess:
        raise HTTPException(status_code=401, detail="Nicht angemeldet")
    safe = Path(fname).name
    fpath = UPLOAD_DIR / safe
    if not fpath.is_file():
        raise HTTPException(status_code=404, detail="Nicht gefunden")
    # Site-Check: Foto-Dateiname beginnt mit der Container-ID (cid_foto…/cid_n_ts…)
    cid = safe.split("_")[0]
    c = get_container_by_id(cid)
    if c and c.get("site_id") != sess.get("active_site_id") and sess.get("role") != "superadmin":
        raise HTTPException(status_code=403, detail="Kein Zugriff")
    return FileResponse(fpath, headers={"Cache-Control": "private, max-age=86400"})


app.mount("/static", StaticFiles(directory=str(Path(__file__).parent / "static")), name="static")


@app.get("/impressum", include_in_schema=False)
async def impressum_page():
    return FileResponse(Path(__file__).parent / "static" / "impressum.html")


@app.get("/datenschutz", include_in_schema=False)
async def datenschutz_page():
    return FileResponse(Path(__file__).parent / "static" / "datenschutz.html")


@app.get("/funktionalitaet", include_in_schema=False)
async def funktionalitaet_page(request: Request):
    # Server-Riegel: nur mit gueltigem Superadmin-Session-Cookie wird die Seite ueberhaupt ausgeliefert.
    sess = get_session_any(request)
    if not sess or sess.get("role") != "superadmin":
        return RedirectResponse(url="/", status_code=302)
    return FileResponse(Path(__file__).parent / "private" / "funktionalitaet.html")  # private/: nicht ueber den /static-Mount erreichbar


@app.get("/favicon.ico", include_in_schema=False)
async def favicon_ico():
    return FileResponse(Path(__file__).parent / "static" / "favicon.ico")


@app.get("/entsorger", include_in_schema=False)
async def entsorger_page(request: Request):
    # Server-Riegel: Entsorgerregister fuer Admin + Superadmin
    sess = get_session_any(request)
    if not sess or sess.get("role") not in ("admin", "superadmin"):
        return RedirectResponse(url="/", status_code=302)
    return FileResponse(Path(__file__).parent / "private" / "entsorger.html")  # private/: nicht ueber den /static-Mount erreichbar


@app.get("/disposition", include_in_schema=False)
async def disposition_page(request: Request):
    # Server-Riegel wie /funktionalitaet: nur Superadmin-Session bekommt die Seite.
    sess = get_session_any(request)
    if not sess or sess.get("role") != "superadmin":
        return RedirectResponse(url="/", status_code=302)
    return FileResponse(Path(__file__).parent / "private" / "disposition.html")  # private/: nicht ueber den /static-Mount erreichbar
def _init_core_schema():
    """Legt die Fach-Tabellen + Indizes an (IF NOT EXISTS = No-Op auf der Bestand-DB).
    Ohne das crasht eine FRISCHE DB (neue Baustelle/Instanz) — Schema war bisher nur
    manuell migriert. Definition exakt aus dem Live-Schema uebernommen."""
    conn = get_db()
    # WAL einmalig (persistent) beim Start statt bei jedem get_db()
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("""CREATE TABLE IF NOT EXISTS containers (
        id TEXT PRIMARY KEY, container_nr TEXT, container_name TEXT, standort TEXT,
        bauteil TEXT, material TEXT, avv_nummer TEXT, container_groesse TEXT,
        entsorger TEXT, transporteur TEXT, abfuhrdatum TEXT, notiz TEXT,
        status TEXT DEFAULT 'aktiv', wunschdatum TEXT, fotos TEXT DEFAULT '[]',
        log TEXT DEFAULT '[]', erstellt TEXT, created_by TEXT,
        site_id TEXT NOT NULL DEFAULT 'demo')""")
    conn.execute("""CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, container_id TEXT, anfrage_typ TEXT, neue_groesse TEXT,
        wunschdatum TEXT, user TEXT, notiz TEXT, status TEXT DEFAULT 'pending',
        created TEXT, approved_at TEXT, site_id TEXT NOT NULL DEFAULT 'demo')""")
    conn.execute("""CREATE TABLE IF NOT EXISTS sites (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, customer TEXT, address TEXT,
        active INTEGER DEFAULT 1, created_at TEXT, notes TEXT)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS user_site_access (
        user TEXT NOT NULL, site_id TEXT NOT NULL, role_in_site TEXT NOT NULL,
        granted_by TEXT, granted_at TEXT, PRIMARY KEY (user, site_id))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS lists (
        list_name TEXT, value TEXT, site_id TEXT, UNIQUE(list_name, value))""")
    # Indizes (waren nur manuell in der Live-DB, fehlten im Code -> frische Instanz haette 0)
    for ddl in (
        "CREATE INDEX IF NOT EXISTS idx_containers_site ON containers(site_id)",
        "CREATE INDEX IF NOT EXISTS idx_containers_status ON containers(status)",
        "CREATE INDEX IF NOT EXISTS idx_containers_site_status ON containers(site_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_requests_site ON requests(site_id)",
        "CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status)",
        "CREATE INDEX IF NOT EXISTS idx_lists_name ON lists(list_name)",
        "CREATE INDEX IF NOT EXISTS idx_usa_user ON user_site_access(user)",
        "CREATE INDEX IF NOT EXISTS idx_login_events_ts ON login_events(logged_in_at)",
    ):
        try: conn.execute(ddl)
        except Exception: pass
    # KrWG-Register (§ 49): Entsorger-Stammdaten mit amtlichen Nummern
    conn.execute("""CREATE TABLE IF NOT EXISTS entsorger (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, entsorgernummer TEXT, anlagennummer TEXT,
        strasse TEXT, plz_ort TEXT, ansprechpartner TEXT, telefon TEXT, email TEXT,
        notiz TEXT, aktiv INTEGER DEFAULT 1, erstellt TEXT, created_by TEXT)""")
    # KrWG-Register: Verwiegung + Verwertungsverfahren am Container
    for _col, _typ in (("gewicht_kg", "REAL"), ("wiegeschein_nr", "TEXT"), ("wiegeschein_datei", "TEXT"),
                       ("verwogen_am", "TEXT"), ("verwogen_von", "TEXT"),
                       ("verwertung_code", "TEXT"), ("verwertung_am", "TEXT"), ("verwertung_von", "TEXT")):
        try:
            conn.execute(f"ALTER TABLE containers ADD COLUMN {_col} {_typ}")
        except Exception:
            pass
    # Standard-Baustelle sicherstellen (frische DB braucht mind. eine Site fuer den Login-Picker)
    conn.execute("""INSERT OR IGNORE INTO sites (id, name, customer, active, created_at)
        VALUES ('demo', 'Demo-Baustelle', 'Musterkunde', 1, ?)""",
        (datetime.now().isoformat(),))
    conn.commit(); conn.close()


_init_core_schema()
_init_users_table()
_init_user_status()
_init_login_events()
_init_sessions_table()
_init_audit_log()
_load_sessions_into_memory()


# ── Container Endpoints ──

@app.get("/api/containers")
async def get_containers(auth: dict = Depends(require_site_access)):
    """Container-Liste, gescoped auf aktive Baustelle (Superadmin sieht alle wenn ?all=1)."""
    site_id = auth.get("active_site_id")
    items = load_containers(site_id=site_id)
    # log-Array (waechst unbegrenzt mit jeder Aktion) NICHT in der Liste mitschicken —
    # wird nur im Detail-Modal gebraucht (/api/containers/{id} liefert es voll). Spart Payload + Parse.
    for c in items:
        c.pop("log", None)
    return JSONResponse(
        content=items,
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"}
    )


@app.get("/api/containers/{container_id}")
async def get_container(container_id: str, request: Request, auth: dict = Depends(require_site_access)):
    """Container abrufen — Site-Check über require_site_access(request, container_id) im decorator."""
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    # Site-Match prüfen (Superadmin darf alles)
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    return c


@app.post("/api/containers")
async def create_container(
    standort: str = Form(""),
    bauteil: str = Form(""),
    abfuhrdatum: str = Form(""),
    material: str = Form(""),
    avv_nummer: str = Form(""),
    container_nr: str = Form(""),
    container_name: str = Form(""),
    container_groesse: str = Form(""),
    entsorger: str = Form(""),
    transporteur: str = Form(""),
    status: str = Form("aktiv"),
    notiz: str = Form(""),
    created_by: str = Form("?"),
    foto1: Optional[UploadFile] = File(None),
    foto2: Optional[UploadFile] = File(None),
    auth: dict = Depends(require_site_role(*WRITE_ROLES)),
):
    cid = str(uuid.uuid4())[:8]
    fotos = []

    # Container-Nr serverseitig absichern: verhindert doppelte laufende Nummern, wenn
    # mehrere Worker gleichzeitig auf derselben Baustelle erfassen (Client-Vorschlag kann
    # veraltet sein). Leere ODER bereits vergebene Nr -> naechste freie (max+1) der Site.
    site_for_nr = auth.get("active_site_id")
    _conn = get_db()
    try:
        nr_clean = (container_nr or "").strip()
        taken = _conn.execute(
            "SELECT 1 FROM containers WHERE site_id=? AND container_nr=?",
            (site_for_nr, nr_clean)).fetchone() if nr_clean else None
        if not nr_clean or taken:
            row = _conn.execute(
                "SELECT MAX(CAST(container_nr AS INTEGER)) FROM containers WHERE site_id=?",
                (site_for_nr,)).fetchone()
            container_nr = str((row[0] or 0) + 1)
    finally:
        _conn.close()

    for i, foto in enumerate([foto1, foto2], 1):
        if foto and foto.filename:
            fname = f"{cid}_foto{i}.jpg"
            fpath = UPLOAD_DIR / fname
            compressed = compress_image(foto.file)
            with open(fpath, "wb") as f:
                shutil.copyfileobj(compressed, f)
            fotos.append(f"/uploads/{fname}")

    # Direkt als abgeholt erfasst -> Abfuhrdatum sinnvoll vorbelegen (wie bei der 'abgeholt'-Aktion)
    if status == "abgeholt" and not abfuhrdatum:
        abfuhrdatum = datetime.now().strftime("%Y-%m-%d")

    container = normalize_container_data({
        "id": cid,
        "site_id": auth.get("active_site_id"),
        "standort": standort,
        "bauteil": bauteil,
        "abfuhrdatum": abfuhrdatum,
        "material": material,
        "avv_nummer": avv_nummer,
        "container_nr": container_nr,
        "container_name": container_name,
        "container_groesse": container_groesse,
        "entsorger": entsorger,
        "transporteur": transporteur,
        "notiz": notiz,
        "fotos": fotos,
        "status": status,
        "log": [f"Erstellt von {created_by} am {datetime.now().strftime('%d.%m.%Y %H:%M')}" + (" · direkt als abgeholt erfasst" if status == "abgeholt" else "")],
        "erstellt": datetime.now().isoformat(),
        "created_by": created_by,
    })

    save_container(container)
    return {"status": "ok", "id": cid}


# Felder die per PUT geändert werden dürfen (Whitelist).
# id, erstellt, created_by, log werden vom System verwaltet — nicht vom Client überschreibbar.
EDITABLE_FIELDS = {
    "container_nr", "container_name", "standort", "bauteil",
    "material", "avv_nummer", "container_groesse",
    "entsorger", "transporteur", "abfuhrdatum",
    "notiz", "status", "wunschdatum",
    # "fotos" bewusst NICHT editierbar — Fotos laufen ausschliesslich über die Foto-Endpoints
}

# Erlaubte Status-Werte
VALID_STATUSES = {"aktiv", "angefragt", "abbestellt", "abgeholt"}

# Material-Master-Katalog (Single Source of Truth)
# Format pro optgroup: (label, [(material, avv_nummer, anzeigetext_optional), ...])
MATERIAL_CATALOG = [
    {
        "label": "── Asbest (17 06 05*) ──",
        "items": [
            ("Asbestkontaminierte Gipskartonplatten", "17 06 05*", None),
            ("Asbestkontaminiertes Schleifgut", "17 06 05*", None),
            ("Asbestkontaminierte Bodenbeläge", "17 06 05*", None),
            ("Asbestkontaminierter Estrich", "17 06 05*", None),
            ("Asbestkontaminierter Stahl und Metallschrott", "17 06 05*", None),
            ("Asbestkontaminierter Schrott HK", "17 06 05*", "Asbestkontaminierter Schrott HK (Heizkörper)"),
            ("Asbestkontaminierte Bau- und Abbruchabfälle", "17 06 05*", None),
            ("Asbest-Doppelboden", "17 06 05*", None),
            ("Asbest-Oberboden", "17 06 05*", None),
        ]
    },
    {
        "label": "── Asbest KMF (17 06 01*) ──",
        "items": [
            ("Asbestkontaminierte künstliche Mineralfasern", "17 06 01*", None),
        ]
    },
    {
        "label": "── KMF / Hartschaum ──",
        "items": [
            ("Künstliche Mineralfasern (Asbestfrei)", "17 06 03*", None),
            ("Styrodur Platten (HBCD-frei)", "17 06 04", None),
            ("Styrodur Platten (HBCD < 30.000 mg/kg, nachweispflichtig)", "17 06 04", None),
            ("Styrodur Platten (HBCD ≥ 30.000 mg/kg, gefährlich)", "17 06 03*", None),
        ]
    },
    {
        "label": "── Andere gefährliche ──",
        "items": [
            ("PCB-haltige Bauteile", "17 09 02*", None),
            ("A3 / A4 Holz (gefährlich, lackiert/imprägniert)", "17 02 04*", None),
            ("PAK-haltige Baustoffe / Teerbitumen", "17 03 01*", "PAK-haltige Baustoffe / Teerbitumen (Kohlenteer)"),
            ("PAK-haltige Klebstoffe (Parkettkleber)", "17 03 01*", None),
            ("Leuchtstoffröhren", "20 01 21*", None),
        ]
    },
    {
        "label": "── Standard Bauabfälle ──",
        "items": [
            ("Bauschutt (Beton/Ziegel/Keramik)", "17 01 07", None),
            ("Bauschutt (Beton mit Übergröße T42)", "17 01 07", None),
            ("Estrich", "17 01 01", None),
            ("Beton/Estrich RC-1 (gebrochen)", "17 01 01", "Reiner gebrochener Beton/Estrich, RC-1 nach EBV – verwertbar, nicht gefährlich"),
            ("Boden / Erdaushub", "17 05 04", None),
            ("Baumischmüll", "17 09 04", None),
            ("Gemischte Bau- und Abbruchabfälle", "17 09 04", None),
            ("Gipskartonplatten", "17 08 02", "Gipskartonplatten (rein, kein Asbest)"),
            ("Fassadenplatten / Brüstungselemente", "17 01 07", None),
            ("Foamglas", "17 01 07", None),
            ("Dachpappe (Unbelastet)", "17 03 02", None),
        ]
    },
    {
        "label": "── Metalle / Holz ──",
        "items": [
            ("Stahl und Metallschrott", "17 04 07", None),
            ("Stahl und Metallschrott / Träger", "17 04 07", None),
            ("Aluminium", "17 04 02", None),
            ("Kupfer", "17 04 01", None),
            ("Kabel", "17 04 11", None),
            ("Schwermetallbelastete Metalle", "17 04 09*", None),
            ("A1 / A2 Holz (unbedenklich)", "17 02 01", None),
            ("Holz (unbehandelt)", "17 02 01", None),
            ("Glas", "17 02 02", None),
            ("Grünschnitt", "20 02 01", None),
        ]
    },
    {
        "label": "── Deponieklassen (DepV) ──",
        "items": [
            ("DK 0 — Inertabfalldeponie", "", "DK 0 — Inertabfalldeponie (§2 Nr. 6 DepV)"),
            ("DK I — Gering belastete Abfälle", "", "DK I — Gering belastet (§2 Nr. 7 DepV)"),
            ("DK II — Siedlungsabfalldeponie", "", "DK II — Siedlungsabfall (§2 Nr. 8 DepV)"),
            ("DK III — Sonderabfalldeponie", "", "DK III — Sonderabfall, oberirdisch (§2 Nr. 9 DepV)"),
            ("DK IV — Untertagedeponie", "", "DK IV — Untertagedeponie (§2 Nr. 10 DepV)"),
        ]
    },
]


def normalize_container_data(data: dict) -> dict:
    """Trim Whitespace bei Strings, validiere Status."""
    cleaned = {}
    for k, v in data.items():
        if isinstance(v, str):
            cleaned[k] = v.strip()
        else:
            cleaned[k] = v

    # Status-Enum check
    if "status" in cleaned and cleaned["status"]:
        if cleaned["status"] not in VALID_STATUSES:
            cleaned.pop("status")  # Invalider Status → droppen statt überschreiben

    return cleaned


@app.put("/api/containers/{container_id}")
async def update_container(container_id: str, request: Request, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    raw = await request.json()
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    # Site-Match prüfen
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    edit_user = raw.get("created_by", "?")

    # Whitelist: nur erlaubte Felder übernehmen
    data = {k: v for k, v in raw.items() if k in EDITABLE_FIELDS}

    # Normalisieren + validieren
    data = normalize_container_data(data)

    # Safety-Net: leeren Status nicht akzeptieren (sonst kann er
    # versehentlich existierende Status-Werte wie "angefragt" killen
    # wenn Frontend-Dropdown den Wert nicht kennt)
    if "status" in data and not data["status"]:
        data.pop("status")

    c.update(data)
    c.setdefault("log", []).append(f"Bearbeitet von {edit_user} am {datetime.now().strftime('%d.%m.%Y %H:%M')}")
    save_container(c)
    return {"status": "ok"}


@app.post("/api/containers/{container_id}/foto")
async def add_foto(container_id: str, foto: UploadFile = File(...), auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    fotos = c.get("fotos", [])
    fname = f"{container_id}_{len(fotos)+1}_{int(time.time())}.jpg"
    fpath = UPLOAD_DIR / fname
    compressed = compress_image(foto.file)
    with open(fpath, "wb") as f:
        shutil.copyfileobj(compressed, f)
    fotos.append(f"/uploads/{fname}")
    c["fotos"] = fotos
    save_container(c)
    return {"status": "ok", "url": f"/uploads/{fname}"}


@app.post("/api/containers/{container_id}/replace-fotos")
async def replace_fotos(
    container_id: str,
    foto1: Optional[UploadFile] = File(None),
    foto2: Optional[UploadFile] = File(None),
    auth: dict = Depends(require_site_role(*WRITE_ROLES)),
):
    """Ersetzt nur die Fotos die neu hochgeladen werden, behält den Rest."""
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    existing = list(c.get("fotos", []))

    for i, foto in enumerate([foto1, foto2]):
        if foto and foto.filename:
            fname = f"{container_id}_foto{i+1}_{int(time.time())}.jpg"
            fpath = UPLOAD_DIR / fname
            if i < len(existing):
                old_path = UPLOAD_DIR / Path(existing[i]).name
                if old_path.exists():
                    old_path.unlink()
            compressed = compress_image(foto.file)
            with open(fpath, "wb") as f:
                shutil.copyfileobj(compressed, f)
            new_url = f"/uploads/{fname}"
            if i < len(existing):
                existing[i] = new_url
            else:
                existing.append(new_url)

    c["fotos"] = existing
    save_container(c)
    return {"status": "ok", "fotos": c["fotos"]}


@app.post("/api/containers/{container_id}/rotate/{foto_index}")
async def rotate_foto(container_id: str, foto_index: int, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Container nicht gefunden"}, status_code=404)
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    fotos = c.get("fotos", [])
    if foto_index < 0 or foto_index >= len(fotos):
        return JSONResponse({"error": "Foto nicht gefunden"}, status_code=404)
    foto_path = UPLOAD_DIR / Path(fotos[foto_index]).name
    if not foto_path.exists():
        return JSONResponse({"error": "Datei nicht gefunden"}, status_code=404)
    try:
        img = Image.open(foto_path)
        img = img.rotate(-90, expand=True)
        img.convert("RGB").save(foto_path, "JPEG", quality=85, optimize=True)
    except Exception:
        return JSONResponse({"error": "Bild konnte nicht verarbeitet werden"}, status_code=422)
    return {"status": "ok"}


# ADDED: delete single foto
@app.delete("/api/containers/{container_id}/foto/{foto_index}")
async def delete_foto(container_id: str, foto_index: int, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    c = get_container_by_id(container_id)
    if not c:
        return JSONResponse({"error": "Container nicht gefunden"}, status_code=404)
    if c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    fotos = list(c.get("fotos", []))
    if foto_index < 0 or foto_index >= len(fotos):
        return JSONResponse({"error": "Foto nicht gefunden"}, status_code=404)
    removed = fotos.pop(foto_index)
    foto_path = UPLOAD_DIR / Path(removed).name
    if foto_path.exists():
        try:
            foto_path.unlink()
        except Exception:
            pass
    c["fotos"] = fotos
    save_container(c)
    return {"status": "ok", "fotos": fotos}


@app.delete("/api/containers/{container_id}")
async def delete_container(container_id: str, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    c = get_container_by_id(container_id)
    if c and c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    # Zugehörige Foto-Dateien mitlöschen (sonst Storage-Leak / verwaiste Dateien)
    if c:
        for fu in c.get("fotos", []):
            try:
                fp = UPLOAD_DIR / Path(fu).name
                if fp.exists():
                    fp.unlink()
            except Exception:
                pass
    conn = get_db()
    conn.execute("DELETE FROM containers WHERE id=?", (container_id,))
    conn.commit()
    conn.close()
    return {"status": "ok"}


# ── Export Endpoints ──

@app.get("/api/export/csv")
async def export_csv(auth: dict = Depends(require_site_access_dl)):
    """Export als CSV für Excel — gescoped auf aktive Baustelle."""
    from starlette.responses import Response
    containers = load_containers(site_id=auth.get("active_site_id"))

    def cell(v):
        # NULL-sicher (kein Crash bei None) + Trenner/Zeilenumbrüche neutralisieren
        return str(v if v is not None else "").replace(";", ",").replace("\n", " ").replace("\r", " ")

    lines = ["Nr;Container-Name;Standort;Bauteil;Material;AVV-Nr;Größe;Entsorger;Transporteur;Abfuhrdatum;Status;Gewicht (t);Wiegeschein-Nr;Verwogen am/von;Verwertung (R/D);Festgelegt am/von;Notiz;Erstellt"]
    for c in containers:
        gewicht_t = ""
        if c.get("gewicht_kg"):
            gewicht_t = f"{float(c['gewicht_kg'])/1000:.3f}".replace(".", ",")
        verwogen = ""
        if c.get("verwogen_am"):
            verwogen = f"{str(c['verwogen_am'])[:10]} / {c.get('verwogen_von') or '?'}"
        verwertung_meta = ""
        if c.get("verwertung_am"):
            verwertung_meta = f"{str(c['verwertung_am'])[:10]} / {c.get('verwertung_von') or '?'}"
        lines.append(";".join([
            cell(c.get("container_nr")), cell(c.get("container_name")),
            cell(c.get("standort")), cell(c.get("bauteil")),
            cell(c.get("material")), cell(c.get("avv_nummer")), cell(c.get("container_groesse")),
            cell(c.get("entsorger")), cell(c.get("transporteur")), cell(c.get("abfuhrdatum")),
            cell(c.get("status")), cell(gewicht_t), cell(c.get("wiegeschein_nr")),
            cell(verwogen), cell(c.get("verwertung_code")), cell(verwertung_meta),
            cell(c.get("notiz")), cell(c.get("erstellt")),
        ]))
    # Kein gemeinsamer /tmp-Pfad mehr (Race/Datenvermischung) — direkt als Response
    csv_bytes = ("\n".join(lines)).encode("utf-8-sig")
    fname = f"container_export_{datetime.now().strftime('%Y-%m-%d')}.csv"
    return Response(content=csv_bytes, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"'})


# ── Material-Catalog (Single Source of Truth für Dropdowns) ──

@app.get("/api/materials")
async def get_materials():
    """Material-Master als JSON. Frontend rendert daraus alle Material-Dropdowns."""
    return MATERIAL_CATALOG


# ── Sites (Baustellen) ──

@app.get("/api/sites")
async def list_sites_public(auth: dict = Depends(require_auth)):
    """Aktive Baustellen — seit dem 2-Schritt-Login NUR noch fuer eingeloggte Nutzer
    (die oeffentliche Liste hat Kundennamen/Adressen an jeden Besucher verraten)."""
    conn = get_db()
    rows = conn.execute("""
        SELECT id, name, customer, address FROM sites WHERE active = 1 ORDER BY name
    """).fetchall()
    conn.close()
    return [dict(r) for r in rows]


@app.get("/api/sites/all")
async def list_sites_all(auth: dict = Depends(require_role("superadmin"))):
    """Superadmin: alle Baustellen inkl. archivierte."""
    conn = get_db()
    rows = conn.execute("""
        SELECT id, name, customer, address, active, created_at, notes FROM sites ORDER BY active DESC, name
    """).fetchall()
    conn.close()
    return [dict(r) for r in rows]


@app.post("/api/sites")
async def create_site(request: Request, auth: dict = Depends(require_role("superadmin"))):
    """Neue Baustelle anlegen."""
    data = await request.json()
    site_id = (data.get("id", "") or "").strip().lower()
    name = (data.get("name", "") or "").strip()
    if not site_id or not name:
        raise HTTPException(400, "id und name erforderlich")
    if not all(c.isalnum() or c == "-" for c in site_id):
        raise HTTPException(400, "id darf nur a-z, 0-9 und Bindestrich enthalten")

    conn = get_db()
    try:
        conn.execute("""
            INSERT INTO sites (id, name, customer, address, active, created_at, notes)
            VALUES (?, ?, ?, ?, 1, ?, ?)
        """, (site_id, name, data.get("customer", ""), data.get("address", ""),
              datetime.now().isoformat(), data.get("notes", "")))
        conn.commit()
    except sqlite3.IntegrityError:
        conn.close()
        raise HTTPException(409, "Baustelle mit dieser id existiert bereits")
    conn.close()
    _audit(actor=auth["user"], action="site_created", site_id=site_id, new_value=name)
    return {"status": "ok", "id": site_id}


@app.put("/api/sites/{site_id}")
async def update_site(site_id: str, request: Request, auth: dict = Depends(require_role("superadmin"))):
    data = await request.json()
    fields = []
    values = []
    for k in ("name", "customer", "address", "notes", "active"):
        if k in data:
            fields.append(f"{k} = ?")
            values.append(data[k])
    if not fields:
        raise HTTPException(400, "Keine Felder zum Update")
    values.append(site_id)
    conn = get_db()
    conn.execute(f"UPDATE sites SET {', '.join(fields)} WHERE id = ?", values)
    conn.commit(); conn.close()
    _audit(actor=auth["user"], action="site_updated", site_id=site_id,
           new_value=json.dumps({k: data[k] for k in data if k in ("name","customer","address","notes","active")}))
    return {"status": "ok"}


# ── Multi-Site: Eigene Sites, Site-Switch ──

@app.get("/api/me/sites")
async def my_sites(auth: dict = Depends(require_auth)):
    """Welche Baustellen darf der eingeloggte User?"""
    sites = get_user_sites(auth["user"])
    return {
        "active_site_id": auth.get("active_site_id"),
        "sites": sites,
    }


@app.post("/api/auth/switch-site")
async def switch_site(request: Request, auth: dict = Depends(require_auth)):
    """Aktive Site wechseln (ohne Re-Login). Token wird in DB upgedatet, im RAM ebenfalls."""
    data = await request.json()
    new_site_id = (data.get("site_id", "") or "").strip()
    if not new_site_id:
        raise HTTPException(400, "site_id erforderlich")
    old_site = auth.get("active_site_id")  # VOR der Mutation festhalten (sonst old==new im Audit-Log)

    # Superadmin darf zu jeder Site, andere nur zu erlaubten
    if auth.get("role") != "superadmin":
        role = get_role_in_site(auth["user"], new_site_id)
        if not role:
            raise HTTPException(403, "Kein Zugriff auf diese Baustelle")

    # Site muss aktiv sein
    conn = get_db()
    row = conn.execute("SELECT id, name, active FROM sites WHERE id = ?", (new_site_id,)).fetchone()
    if not row or not row["active"]:
        conn.close()
        raise HTTPException(404, "Baustelle nicht gefunden oder archiviert")

    # Token im RAM updaten
    tk = _extract_token(request)
    if tk in SESSIONS:
        SESSIONS[tk]["active_site_id"] = new_site_id
        _persist_session(tk, SESSIONS[tk])

    # In sessions-Tabelle auch
    conn.execute("UPDATE sessions SET active_site_id = ? WHERE token = ?", (new_site_id, tk))
    conn.commit(); conn.close()

    _audit(actor=auth["user"], action="switch_site",
           old_value=old_site, new_value=new_site_id,
           site_id=new_site_id)

    return {"status": "ok", "active_site_id": new_site_id, "active_site_name": row["name"]}


# ── Access-Management (Cross-Site-Zugriff) ──

@app.get("/api/access")
async def list_access(site_id: str = None, request: Request = None, auth: dict = Depends(require_auth)):
    """Liste der User mit Zugriff auf eine Site. Default: aktive Site des Anfragenden.
    Nur Admin (in dieser Site) oder Superadmin."""
    target_site = site_id or auth.get("active_site_id")
    if not target_site:
        raise HTTPException(400, "site_id erforderlich")

    # Check Berechtigung
    if auth.get("role") != "superadmin":
        role = get_role_in_site(auth["user"], target_site)
        if role not in ("admin",):
            raise HTTPException(403, "Nur Admins dieser Baustelle dürfen Zugriffe sehen")

    conn = get_db()
    rows = conn.execute("""
        SELECT usa.user, usa.role_in_site, usa.granted_by, usa.granted_at, u.primary_site_id
        FROM user_site_access usa
        LEFT JOIN users u ON u.name = usa.user
        WHERE usa.site_id = ?
        ORDER BY usa.user
    """, (target_site,)).fetchall()
    conn.close()
    result = []
    for r in rows:
        d = dict(r)
        d["is_primary"] = (d.get("primary_site_id") == target_site)
        result.append(d)
    return {"site_id": target_site, "users": result}


@app.post("/api/access")
async def grant_access(request: Request, auth: dict = Depends(require_auth)):
    """User Zugriff auf Site geben."""
    data = await request.json()
    user = (data.get("user", "") or "").strip()
    site_id = (data.get("site_id", "") or "").strip()
    role = (data.get("role", "") or "").strip()

    if not user or not site_id or role not in ("superadmin", "admin", "worker", "driver", "readonly", "waage", "stoffstrom"):
        raise HTTPException(400, "user, site_id, role erforderlich")

    # Check Berechtigung
    if auth.get("role") != "superadmin":
        my_role_in_site = get_role_in_site(auth["user"], site_id)
        if my_role_in_site != "admin":
            raise HTTPException(403, "Nur Admins dieser Baustelle dürfen Zugriffe vergeben")
        if role == "superadmin":
            raise HTTPException(403, "Nur Superadmin darf Superadmin-Rolle vergeben")

    # User existiert?
    conn = get_db()
    if not conn.execute("SELECT 1 FROM users WHERE name = ?", (user,)).fetchone():
        conn.close()
        raise HTTPException(404, "User nicht gefunden")
    # Site existiert?
    if not conn.execute("SELECT 1 FROM sites WHERE id = ?", (site_id,)).fetchone():
        conn.close()
        raise HTTPException(404, "Baustelle nicht gefunden")

    # alte Rolle für Audit
    old_role_row = conn.execute(
        "SELECT role_in_site FROM user_site_access WHERE user = ? AND site_id = ?", (user, site_id)
    ).fetchone()
    old_role = old_role_row["role_in_site"] if old_role_row else None

    conn.execute("""
        INSERT OR REPLACE INTO user_site_access (user, site_id, role_in_site, granted_by, granted_at)
        VALUES (?, ?, ?, ?, ?)
    """, (user, site_id, role, auth["user"], datetime.now().isoformat()))
    conn.commit(); conn.close()

    _audit(actor=auth["user"],
           action=("role_changed" if old_role else "granted"),
           target_user=user, site_id=site_id,
           old_value=old_role, new_value=role)
    return {"status": "ok"}


@app.get("/api/audit-log")
async def get_audit_log(limit: int = 100, auth: dict = Depends(require_role("superadmin"))):
    """Audit-Log abrufen. Superadmin-only."""
    conn = get_db()
    rows = conn.execute(
        "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


@app.delete("/api/access/{user}/{site_id}")
async def revoke_access(user: str, site_id: str, request: Request, auth: dict = Depends(require_auth)):
    # Berechtigung
    if auth.get("role") != "superadmin":
        my_role_in_site = get_role_in_site(auth["user"], site_id)
        if my_role_in_site != "admin":
            raise HTTPException(403, "Nur Admins dieser Baustelle dürfen Zugriffe entziehen")

    # Schutz: Primary-Site darf nicht entzogen werden (sonst hat User keinen Login mehr)
    conn = get_db()
    user_row = conn.execute("SELECT primary_site_id FROM users WHERE name = ?", (user,)).fetchone()
    if user_row and user_row["primary_site_id"] == site_id:
        conn.close()
        raise HTTPException(400, "Primary-Site kann nicht entzogen werden. Erst andere Site als Primary setzen.")

    # alte Rolle für Audit
    old = conn.execute(
        "SELECT role_in_site FROM user_site_access WHERE user = ? AND site_id = ?", (user, site_id)
    ).fetchone()
    conn.execute("DELETE FROM user_site_access WHERE user = ? AND site_id = ?", (user, site_id))
    conn.commit(); conn.close()

    _audit(actor=auth["user"], action="revoked", target_user=user, site_id=site_id,
           old_value=old["role_in_site"] if old else None)
    return {"status": "ok"}


# ── Kostenspiegel (Admin/Superadmin only) ──

# ── KrWG-Register (§ 49): Entsorger, Verwiegung, Verwertung ──

_VERWERTUNG_RE = re.compile(r"^(R(1[0-3]|[1-9])|D(1[0-5]|[1-9]))$")


@app.get("/api/entsorger")
async def list_entsorger(all: int = 0, auth: dict = Depends(require_auth)):
    """Entsorger-Stammdaten. ?all=1 (superadmin) zeigt auch deaktivierte."""
    conn = get_db()
    if all and auth.get("role") == "superadmin":
        rows = conn.execute("SELECT * FROM entsorger ORDER BY aktiv DESC, name").fetchall()
    else:
        rows = conn.execute("SELECT * FROM entsorger WHERE aktiv = 1 ORDER BY name").fetchall()
    conn.close()
    return [dict(r) for r in rows]


@app.post("/api/entsorger")
async def create_entsorger(request: Request, auth: dict = Depends(require_role("superadmin", "admin"))):
    data = await request.json()
    name = (data.get("name", "") or "").strip()
    if not name:
        return JSONResponse({"error": "Name erforderlich"}, status_code=400)
    eid = "e" + secrets.token_hex(5)
    conn = get_db()
    conn.execute("""INSERT INTO entsorger (id, name, entsorgernummer, anlagennummer, strasse, plz_ort,
        ansprechpartner, telefon, email, notiz, aktiv, erstellt, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)""",
        (eid, name, (data.get("entsorgernummer") or "").strip(), (data.get("anlagennummer") or "").strip(),
         (data.get("strasse") or "").strip(), (data.get("plz_ort") or "").strip(),
         (data.get("ansprechpartner") or "").strip(), (data.get("telefon") or "").strip(),
         (data.get("email") or "").strip(), (data.get("notiz") or "").strip(),
         datetime.now().isoformat(), auth.get("user", "?")))
    conn.commit(); conn.close()
    _audit(actor=auth["user"], action="entsorger_create", old_value="", new_value=name, site_id=auth.get("active_site_id"))
    return {"status": "ok", "id": eid}


@app.put("/api/entsorger/{eid}")
async def update_entsorger(eid: str, request: Request, auth: dict = Depends(require_role("superadmin", "admin"))):
    data = await request.json()
    conn = get_db()
    row = conn.execute("SELECT id FROM entsorger WHERE id = ?", (eid,)).fetchone()
    if not row:
        conn.close()
        return JSONResponse({"error": "Entsorger nicht gefunden"}, status_code=404)
    fields, vals = [], []
    for col in ("name", "entsorgernummer", "anlagennummer", "strasse", "plz_ort",
                "ansprechpartner", "telefon", "email", "notiz", "aktiv"):
        if col in data:
            fields.append(f"{col} = ?")
            vals.append(data[col])
    if fields:
        vals.append(eid)
        conn.execute(f"UPDATE entsorger SET {', '.join(fields)} WHERE id = ?", vals)
        conn.commit()
    conn.close()
    _audit(actor=auth["user"], action="entsorger_update", old_value=eid, new_value=str(list(data.keys())), site_id=auth.get("active_site_id"))
    return {"status": "ok"}


def _krwg_container_check(container_id: str, auth: dict):
    """Container laden + Site-Zugriff pruefen. Gibt (row, error_response) zurueck."""
    conn = get_db()
    row = conn.execute("SELECT id, site_id, log, container_nr FROM containers WHERE id = ?", (container_id,)).fetchone()
    conn.close()
    if not row:
        return None, JSONResponse({"error": "Container nicht gefunden"}, status_code=404)
    if row["site_id"] != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return None, JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    return row, None


@app.post("/api/containers/{container_id}/verwiegung")
async def set_verwiegung(container_id: str, request: Request,
                         auth: dict = Depends(require_role("superadmin", "admin", "waage"))):
    """Waage/Admin: verwogene Menge + Wiegeschein-Nr. erfassen. Auch fuer Fremdsysteme (Token-API)."""
    data = await request.json()
    try:
        gewicht = float(data.get("gewicht_kg"))
    except (TypeError, ValueError):
        return JSONResponse({"error": "gewicht_kg (Zahl in kg) erforderlich"}, status_code=400)
    if gewicht <= 0 or gewicht > 50000:
        return JSONResponse({"error": "Gewicht unplausibel (1–50.000 kg)"}, status_code=400)
    schein = (data.get("wiegeschein_nr") or "").strip()
    row, err = _krwg_container_check(container_id, auth)
    if err:
        return err
    now = datetime.now()
    log = json.loads(row["log"] or "[]")
    log.append(f"Verwiegung: {gewicht:.0f} kg" + (f" (Wiegeschein {schein})" if schein else "") +
               f" von {auth.get('user','?')} am {now.strftime('%d.%m.%Y %H:%M')}")
    conn = get_db()
    conn.execute("""UPDATE containers SET gewicht_kg = ?, wiegeschein_nr = ?, verwogen_am = ?, verwogen_von = ?, log = ?
                    WHERE id = ?""",
                 (gewicht, schein, now.isoformat(), auth.get("user", "?"), json.dumps(log, ensure_ascii=False), container_id))
    conn.commit(); conn.close()
    _audit(actor=auth["user"], action="verwiegung", old_value=row["container_nr"] or container_id,
           new_value=f"{gewicht:.0f} kg / {schein or '-'}", site_id=row["site_id"])
    return {"status": "ok", "gewicht_kg": gewicht, "wiegeschein_nr": schein}


@app.post("/api/containers/{container_id}/wiegeschein-upload")
async def upload_wiegeschein(container_id: str, file: UploadFile = File(...),
                             auth: dict = Depends(require_role("superadmin", "admin", "waage"))):
    """Wiegeschein-Beleg (Foto oder PDF) an den Container haengen."""
    row, err = _krwg_container_check(container_id, auth)
    if err:
        return err
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in ("jpg", "jpeg", "png", "webp", "heic", "pdf"):
        return JSONResponse({"error": "Nur Bilder (JPG/PNG/WebP/HEIC) oder PDF"}, status_code=400)
    blob = await file.read()
    if len(blob) > 15 * 1024 * 1024:
        return JSONResponse({"error": "Datei zu groß (max. 15 MB)"}, status_code=400)
    fname = f"ws_{container_id}_{int(datetime.now().timestamp())}.{ext}"
    (UPLOAD_DIR / fname).write_bytes(blob)
    now = datetime.now()
    log = json.loads(row["log"] or "[]")
    log.append(f"Wiegeschein-Beleg hochgeladen von {auth.get('user','?')} am {now.strftime('%d.%m.%Y %H:%M')}")
    conn = get_db()
    conn.execute("UPDATE containers SET wiegeschein_datei = ?, log = ? WHERE id = ?",
                 (fname, json.dumps(log, ensure_ascii=False), container_id))
    conn.commit(); conn.close()
    _audit(actor=auth["user"], action="wiegeschein_upload", old_value=row["container_nr"] or container_id,
           new_value=fname, site_id=row["site_id"])
    return {"status": "ok", "datei": fname}


@app.post("/api/containers/{container_id}/verwertung")
async def set_verwertung(container_id: str, request: Request,
                         auth: dict = Depends(require_role("superadmin", "admin", "stoffstrom"))):
    """Stoffstrommanager/Admin: Art der Verwertung/Beseitigung (R/D-Verfahren, Anlage 1/2 KrWG)."""
    data = await request.json()
    code = (data.get("code", "") or "").strip().upper()
    if not _VERWERTUNG_RE.match(code):
        return JSONResponse({"error": "Ungültiger Code — erlaubt: R1–R13 oder D1–D15"}, status_code=400)
    row, err = _krwg_container_check(container_id, auth)
    if err:
        return err
    now = datetime.now()
    log = json.loads(row["log"] or "[]")
    log.append(f"Verwertungsverfahren {code} festgelegt von {auth.get('user','?')} am {now.strftime('%d.%m.%Y %H:%M')}")
    conn = get_db()
    conn.execute("""UPDATE containers SET verwertung_code = ?, verwertung_am = ?, verwertung_von = ?, log = ?
                    WHERE id = ?""",
                 (code, now.isoformat(), auth.get("user", "?"), json.dumps(log, ensure_ascii=False), container_id))
    conn.commit(); conn.close()
    _audit(actor=auth["user"], action="verwertung", old_value=row["container_nr"] or container_id,
           new_value=code, site_id=row["site_id"])
    return {"status": "ok", "code": code}


# ── Lists Endpoints ──

@app.get("/api/lists")
async def get_lists(auth: dict = Depends(require_site_access)):
    return load_lists(site_id=auth.get("active_site_id"))


@app.post("/api/lists/{list_name}")
async def add_to_list(list_name: str, request: Request, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    data = await request.json()
    value = data.get("value", "").strip()
    if not value:
        return JSONResponse({"error": "Leerer Wert"}, status_code=400)
    # site-scoped: nur in eigene Baustelle, sonst global
    target_site = auth.get("active_site_id") if list_name in SITE_SCOPED_LISTS else None
    conn = get_db()
    try:
        conn.execute(
            "INSERT OR IGNORE INTO lists (list_name, value, site_id) VALUES (?,?,?)",
            (list_name, value, target_site)
        )
        conn.commit()
    finally:
        conn.close()
    lists = load_lists(site_id=auth.get("active_site_id"))
    return {"status": "ok", "list": lists.get(list_name, [])}


@app.delete("/api/lists/{list_name}/{value}")
async def remove_from_list(list_name: str, value: str, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    from urllib.parse import unquote
    value = unquote(value)
    target_site = auth.get("active_site_id") if list_name in SITE_SCOPED_LISTS else None
    conn = get_db()
    # Wenn site-scoped: lösche nur den eigenen Eintrag (oder globalen wenn Superadmin)
    if target_site is not None and auth.get("role") != "superadmin":
        conn.execute(
            "DELETE FROM lists WHERE list_name=? AND value=? AND (site_id=? OR site_id IS NULL)",
            (list_name, value, target_site)
        )
    else:
        conn.execute("DELETE FROM lists WHERE list_name=? AND value=?", (list_name, value))
    conn.commit()
    conn.close()
    lists = load_lists(site_id=auth.get("active_site_id"))
    return {"status": "ok", "list": lists.get(list_name, [])}


# ── Requests Endpoints ──

@app.get("/api/requests")
async def get_requests(auth: dict = Depends(require_site_access)):
    """Requests-Liste, gescoped auf aktive Baustelle."""
    return load_requests(site_id=auth.get("active_site_id"))


@app.post("/api/requests/{request_id}/approve")
async def approve_request(request_id: str, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    site_id = auth.get("active_site_id")
    is_sa = auth.get("role") == "superadmin"
    conn = get_db()
    row = conn.execute("SELECT * FROM requests WHERE id=? AND status='pending'", (request_id,)).fetchone()
    if not row:
        conn.close()
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    r = dict(row)
    # Site-Isolation: nur Anfragen der eigenen Baustelle (Superadmin darf alles)
    if not is_sa and r.get("site_id") != site_id:
        conn.close()
        return JSONResponse({"error": "Anfrage gehört zu anderer Baustelle"}, status_code=403)
    conn.execute("UPDATE requests SET status='approved', approved_at=? WHERE id=?",
                 (datetime.now().isoformat(), request_id))
    conn.commit()
    conn.close()
    # Container auf abbestellt setzen
    if r.get("container_id"):
        c = get_container_by_id(r["container_id"])
        if c:
            c["status"] = "abbestellt"
            if r.get("wunschdatum"): c["wunschdatum"] = r["wunschdatum"]
            now = datetime.now().strftime("%d.%m.%Y %H:%M")
            datum_info = f" zum {r.get('wunschdatum','')}" if r.get("wunschdatum") else ""
            c.setdefault("log", []).append(f"Abbestellt (genehmigt) am {now}{datum_info}")
            save_container(c)
    return {"status": "ok"}


@app.post("/api/requests/{request_id}/delete")
async def delete_request(request_id: str, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    site_id = auth.get("active_site_id")
    is_sa = auth.get("role") == "superadmin"
    conn = get_db()
    row = conn.execute("SELECT * FROM requests WHERE id=?", (request_id,)).fetchone()
    if not row:
        conn.close()
        return JSONResponse({"error": "Nicht gefunden"}, status_code=404)
    r = dict(row)
    if not is_sa and r["site_id"] != site_id:
        conn.close()
        return JSONResponse({"error": "Anfrage gehört zu anderer Baustelle"}, status_code=403)
    conn.execute("DELETE FROM requests WHERE id=?", (request_id,))
    conn.commit()
    conn.close()
    # Abgelehnte pending-Anfrage: Container nicht auf "angefragt" haengen lassen (sonst Karteileiche)
    if r.get("status") == "pending" and r.get("container_id"):
        c = get_container_by_id(r["container_id"])
        if c and c.get("status") == "angefragt":
            c["status"] = "aktiv"
            c.pop("wunschdatum", None)
            now = datetime.now().strftime("%d.%m.%Y %H:%M")
            c.setdefault("log", []).append(f"Anfrage abgelehnt am {now} — Status zurück auf aktiv")
            save_container(c)
    return {"status": "ok"}


# ── Container Actions ──

@app.post("/api/action")
async def container_action(request: Request, auth: dict = Depends(require_site_role(*WRITE_ROLES))):
    data = await request.json()
    action = data.get("action", "")
    container_id = data.get("container_id", "")

    c = get_container_by_id(container_id) if container_id else None
    # Site-Check für bestehende Container
    if c and c.get("site_id") != auth.get("active_site_id") and auth.get("role") != "superadmin":
        return JSONResponse({"error": "Container gehört zu anderer Baustelle"}, status_code=403)
    now = datetime.now().strftime("%d.%m.%Y %H:%M")
    user = data.get("user", "?")

    if action == "aktiv":
        if c:
            c["status"] = "aktiv"
            c.pop("wunschdatum", None)
            c["abfuhrdatum"] = ""
            c.setdefault("log", []).append(f"Reaktiviert von {user} am {now}")
            save_container(c)

    elif action == "abbestellen":
        if c:
            c["status"] = "abbestellt"
            c.pop("wunschdatum", None)
            c.setdefault("log", []).append(f"Abbestellt von {user} am {now}")
            save_container(c)

    elif action == "abgeholt":
        if c:
            c["status"] = "abgeholt"
            c.pop("wunschdatum", None)
            c["abfuhrdatum"] = datetime.now().strftime("%Y-%m-%d")
            c.setdefault("log", []).append(f"Abgeholt markiert von {user} am {now}")
            save_container(c)

    elif action == "abfahren":
        if c:
            c["status"] = "abgeholt"
            c.pop("wunschdatum", None)
            c["abfuhrdatum"] = datetime.now().strftime("%Y-%m-%d")
            c.setdefault("log", []).append(f"Leer abgefahren von {user} am {now}")
            save_container(c)

    elif action == "anfrage":
        notiz = data.get("notiz", "")
        req_id = str(uuid.uuid4())[:8]
        anfrage_typ = data.get("anfrage_typ", "abbestellen")
        neue_groesse = data.get("neue_groesse", "")
        wunschdatum = data.get("wunschdatum", "")
        # Sicherheitsnetz: lange offene Tabs schicken sonst veraltete Daten mit (Bug: Anfragen "zum Sa 25.07.")
        if wunschdatum and wunschdatum < datetime.now().strftime("%Y-%m-%d"):
            return JSONResponse({"status": "error", "error": f"Wunschdatum {wunschdatum} liegt in der Vergangenheit — bitte neu wählen."}, status_code=400)
        save_request_db({
            "id": req_id,
            "container_id": container_id,
            "anfrage_typ": anfrage_typ,
            "neue_groesse": neue_groesse,
            "wunschdatum": wunschdatum,
            "user": user,
            "notiz": notiz,
            "status": "pending",
            "created": datetime.now().isoformat(),
            "site_id": auth.get("active_site_id"),
        })
        if c:
            c["status"] = "angefragt"
            if data.get("wunschdatum"): c["wunschdatum"] = data["wunschdatum"]
            c.setdefault("log", []).append(f"Transport angefragt von {user} am {now}" + (f" zum {data.get('wunschdatum','')}" if data.get("wunschdatum") else ""))
            save_container(c)
    else:
        return JSONResponse({"status": "error", "error": "Unbekannte Aktion"}, status_code=400)

    return {"status": "ok", "action": action}


# ── Print Export ──

@app.get("/api/export/print")
async def export_print(status: str = None, auth: dict = Depends(require_site_access_dl)):
    """Druckbare HTML-Ansicht (Registerauszug, A4 quer). Gescoped auf aktive Baustelle."""
    import base64

    def esc(v, default="—"):
        s = v if (v is not None and v != "") else default
        return html.escape(str(s))

    def datum_de(v):
        # ISO "YYYY-MM-DD…" -> "DD.MM.YYYY" (wie formatDateDE im Frontend), sonst unverändert
        s = str(v or "")
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
        return f"{m.group(3)}.{m.group(2)}.{m.group(1)}" if m else s

    def tonnen(kg):
        # 7345 -> "7,345 t" (3 Stellen wie in der App, Abgleich mit dem Wiegeschein)
        s = f"{kg / 1000:,.3f}".replace(",", "#").replace(".", ",").replace("#", ".")
        return s + "\u00a0t"

    def gewicht_kg(c):
        try:
            v = c.get("gewicht_kg")
            return float(v) if v else None
        except (TypeError, ValueError):
            return None

    site_id = auth.get("active_site_id")
    all_containers = load_containers(site_id=site_id)
    if status:
        containers = [c for c in all_containers if c.get("status") == status]
    else:
        containers = all_containers

    # Baustelle + Kunde (fehlt die Zeile oder klemmt die DB, bleibt der Kopf einfach ohne Namen)
    site = {}
    try:
        conn = get_db()
        try:
            row = conn.execute("SELECT name, customer, address FROM sites WHERE id = ?", (site_id,)).fetchone()
        finally:
            conn.close()
        if row:
            site = dict(row)
    except Exception:
        site = {}

    STATUS_LABEL = {"aktiv": "Aktiv", "angefragt": "Angefragt", "abbestellt": "Abbestellt", "abgeholt": "Abgeholt"}
    titel = "Container-Dokumentation" if status else "Registerauszug"
    auswahl = f"Status {STATUS_LABEL.get(status, status)}" if status else "Alle Container"
    jetzt = datetime.now()
    stand = jetzt.strftime("%d.%m.%Y, %H:%M")

    gewichte = [g for g in (gewicht_kg(c) for c in containers) if g]
    summe_html = ""
    if gewichte:
        summe_html = (f'<div><dt>Gewicht gesamt</dt><dd class="num">{tonnen(sum(gewichte))}'
                      f'<small>{len(gewichte)} von {len(containers)} verwogen</small></dd></div>')

    meta_html = ""
    if site.get("name"):
        adr = f'<small>{esc(site.get("address"), "")}</small>' if site.get("address") else ""
        meta_html += f'<div class="breit"><dt>Baustelle</dt><dd>{esc(site.get("name"))}{adr}</dd></div>'
    if site.get("customer"):
        meta_html += f'<div class="breit"><dt>Kunde</dt><dd>{esc(site.get("customer"))}</dd></div>'
    meta_html += f'<div><dt>Container</dt><dd class="num">{len(containers)}</dd></div>'
    meta_html += summe_html
    meta_html += f'<div><dt>Stand</dt><dd class="num">{stand}</dd></div>'

    rows = ""
    for c in containers:
        # Belegbilder: serverseitige Vorschau wie bisher, nur etwas sauberer komprimiert
        bilder = ""
        for foto_url in c.get("fotos") or []:
            foto_path = UPLOAD_DIR / Path(str(foto_url)).name
            if not foto_path.exists():
                continue
            try:
                with Image.open(foto_path) as img:
                    img.draft("RGB", (400, 300))  # JPEG gleich verkleinert dekodieren (schneller)
                    img.thumbnail((200, 150), Image.LANCZOS)
                    buf = io.BytesIO()
                    img.convert("RGB").save(buf, "JPEG", quality=70)
                b64 = base64.b64encode(buf.getvalue()).decode()
            except Exception:
                b64 = base64.b64encode(foto_path.read_bytes()).decode()
            bilder += f'<img src="data:image/jpeg;base64,{b64}" alt="">'

        nr = c.get("container_nr")
        name_html = f'<small>{esc(c.get("container_name"))}</small>' if c.get("container_name") else ""
        st = c.get("status") or "aktiv"
        st_klasse = st if st in STATUS_LABEL else "sonst"
        wunsch = f'<small class="num">zum {esc(datum_de(c.get("wunschdatum")))}</small>' if c.get("wunschdatum") else ""
        kg = gewicht_kg(c)
        gew = f'<b class="num">{tonnen(kg)}</b>' if kg else '<span class="leer">—</span>'
        beleg = " · ".join(esc(v) for v in (c.get("wiegeschein_nr"), c.get("verwertung_code")) if v)
        beleg_html = f"<small>{beleg}</small>" if beleg else ""
        anzahl = bilder.count("<img")
        zeile_klasse = "zeile mit-fotos" if bilder else "zeile"
        nr_html = f"#{esc(nr)}" if nr not in (None, "") else "—"

        rows += f'''<tbody class="dsatz">
<tr class="{zeile_klasse}">
<td><b class="num">{nr_html}</b>{name_html}</td>
<td>{esc(c.get("standort"))}<small>{esc(c.get("bauteil"), "")}</small></td>
<td><b>{esc(c.get("material"))}</b><small class="num">AVV {esc(c.get("avv_nummer"))}</small></td>
<td>{esc(c.get("container_groesse"))}</td>
<td>{esc(c.get("entsorger"))}</td>
<td>{esc(c.get("transporteur"))}</td>
<td class="num">{esc(datum_de(c.get("abfuhrdatum")))}</td>
<td class="re">{gew}{beleg_html}</td>
<td><span class="st st-{st_klasse}"><i></i>{esc(STATUS_LABEL.get(st, st))}</span>{wunsch}</td>
<td class="re num">{anzahl if anzahl else "—"}</td>
</tr>'''
        if bilder:
            rows += f'''
<tr class="fotos"><td><small>Fotos</small></td><td colspan="9"><div class="belege">{bilder}</div></td></tr>'''
        rows += "\n</tbody>\n"

    if not containers:
        rows = '<tbody><tr><td colspan="10" class="keine">Keine Container in dieser Auswahl.</td></tr></tbody>'

    css = """
:root{--tinte:#0f0e0c;--grau:#69655d;--grau2:#938e84;--linie:#dcd6ca;--papier:#fff;--papier2:#fbfaf6;
  --sage:#4a7536;--amber:#93600f;--rose:#a3402c;--slate:#5c5852;
  --schrift:'Public Sans',system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;
  --fs:13px;--fs-klein:11.5px;--fs-tab:12.5px}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
body{margin:0;padding:0 16px 32px;background:var(--papier2);color:var(--tinte);font-family:var(--schrift);
  font-size:var(--fs);line-height:1.4;font-style:normal;-webkit-font-smoothing:antialiased}
b,strong,h1,th{font-weight:600}
small{display:block;font-size:var(--fs-klein);color:var(--grau);font-weight:400}
.num{font-variant-numeric:tabular-nums lining-nums}
.leiste{position:sticky;top:env(safe-area-inset-top,0px);z-index:2;display:flex;flex-wrap:wrap;gap:8px 16px;
  align-items:center;justify-content:space-between;max-width:1180px;margin:0 auto;padding:12px 0;
  background:var(--papier2);border-bottom:1px solid var(--linie)}
.leiste-hinweis{color:var(--grau);font-size:12.5px}
.leiste-knoepfe{display:flex;flex-wrap:wrap;gap:8px}
.k{font:600 13px/1 var(--schrift);padding:10px 16px;border-radius:2px;cursor:pointer;
  border:1px solid var(--linie);background:var(--papier);color:var(--tinte)}
.k:hover{border-color:var(--grau2)}
.k-tinte{background:var(--tinte);border-color:var(--tinte);color:var(--papier2)}
.k-tinte:hover{background:#2b2925;border-color:#2b2925}
.k:focus-visible{outline:2px solid var(--tinte);outline-offset:2px}
.blatt{max-width:1180px;margin:20px auto 0;background:var(--papier);border:1px solid var(--linie);padding:28px 32px 32px}
.kopf{display:flex;flex-wrap:wrap;gap:6px 24px;justify-content:space-between;align-items:center;
  padding-bottom:10px;border-bottom:1px solid var(--linie)}
.marke{display:flex;align-items:center;gap:8px;font-size:13px}
.marke svg{width:18px;height:18px;flex:none;color:var(--tinte)}
.marke span{color:var(--grau)}
.marke b{color:var(--tinte)}
.recht{color:var(--grau);font-size:12px;font-kerning:none}
.titel{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;margin:18px 0 14px}
h1{margin:0;font-size:26px;line-height:1.15;letter-spacing:-.01em}
.auswahl{color:var(--grau);font-size:14px}
.meta{display:flex;flex-wrap:wrap;margin:0 0 20px;border-top:1.5px solid var(--tinte)}
.meta>div{padding:8px 20px 0 0;margin-right:20px;min-width:0}
.meta dt{font-size:11px;color:var(--grau);margin-bottom:2px}
.meta dd{margin:0;font-weight:600;font-size:14px}
.meta dd small{font-weight:400;font-size:11.5px}
.tabelle{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;min-width:1040px;border-collapse:collapse;table-layout:fixed;font-size:var(--fs-tab)}
thead th{text-align:left;vertical-align:bottom;font-size:11px;color:var(--grau);padding:0 8px 6px 0;
  border-bottom:1px solid var(--tinte);line-height:1.25}
td{padding:7px 8px 7px 0;vertical-align:top;overflow-wrap:break-word;-webkit-hyphens:auto;hyphens:auto}
td.num,td .num{overflow-wrap:anywhere}
b.num,dd.num{white-space:nowrap}
tbody{font-kerning:none} /* Public Sans kernt „- “ und „– “ zusammen (LEHRGELD L-018) */
th.re,td.re{text-align:right}
th:last-child,td:last-child{padding-right:0}
tbody.dsatz{border-bottom:1px solid var(--linie)}
tr.mit-fotos td{padding-bottom:3px}
tr.fotos td{padding-top:0;padding-bottom:8px}
.belege{display:flex;flex-wrap:wrap;gap:4px}
.belege img{display:block;height:72px;width:auto;max-width:130px;object-fit:contain;border:1px solid var(--linie);border-radius:0}
.st{display:inline-flex;align-items:center;gap:6px;font-weight:600;white-space:nowrap}
.st i{display:inline-block;width:0;height:0;border:4px solid currentColor;border-radius:1px}
.st-aktiv{color:var(--sage)}.st-angefragt{color:var(--amber)}.st-abbestellt{color:var(--rose)}
.st-abgeholt,.st-sonst{color:var(--slate)}
.leer{color:var(--grau2)}
.keine{padding:24px 0;color:var(--grau)}
.fuss{display:none}
@media (max-width:640px){
  .blatt{margin-top:12px;padding:18px 16px 20px}
  h1{font-size:22px}
  .meta{display:grid;grid-template-columns:1fr 1fr;column-gap:16px}
  .meta>div{margin:0;padding-right:0}
  .meta>div.breit{grid-column:1/-1}
}
@page{size:A4 landscape;margin:12mm 12mm 14mm;
  @bottom-left{content:"__FUSS__";
    font-family:'Public Sans',system-ui,sans-serif;font-size:7pt;color:#938e84}
  @bottom-right{content:"Seite " counter(page) " von " counter(pages);
    font-family:'Public Sans',system-ui,sans-serif;font-size:7pt;color:#69655d;font-variant-numeric:tabular-nums}
}
@media print{
  :root{--fs:8.5pt;--fs-klein:7pt;--fs-tab:8pt}
  body{padding:0;background:#fff}
  .no-print{display:none!important}
  .blatt{max-width:none;margin:0;border:0;padding:0}
  .kopf{padding-bottom:2.5mm}
  .marke{font-size:9pt}.marke svg{width:4.2mm;height:4.2mm}
  .recht{font-size:8pt}
  .titel{margin:4mm 0 3mm}
  h1{font-size:17pt}
  .auswahl{font-size:10pt}
  .meta{margin-bottom:5mm}
  .meta>div{padding:2mm 6mm 0 0;margin-right:6mm}
  .meta dt{font-size:7pt}
  .meta dd{font-size:9.5pt}
  .meta dd small{font-size:7.5pt}
  .tabelle{overflow:visible}
  table{min-width:0}
  thead{display:table-header-group}
  thead th{font-size:7.5pt;padding:0 2.2mm 1.6mm 0}
  td{padding:1.8mm 2.2mm 1.8mm 0}
  tr,tbody.dsatz{break-inside:avoid;page-break-inside:avoid}
  tr.mit-fotos td{padding-bottom:1mm}
  tr.fotos td{padding-bottom:2.2mm}
  .belege{gap:1.5mm}
  .belege img{height:16mm;max-width:30mm}
  .st i{border-width:1.2mm}
}
"""

    def css_str(t):
        # Sicher fuer einen CSS-String im <style>: nur Buchstaben/Ziffern roh, alles andere als 6-stelliges Hex-Escape
        # Auch Leerzeichen escapen: CSS verschluckt ein Leerzeichen direkt nach einem Hex-Escape
        return "".join(ch if ch.isalnum() else "\\%06X" % ord(ch) for ch in str(t))
    fuss = "Containerbuch \u00b7 von Contena" + (f" \u00b7 {site.get('name')}" if site.get("name") else "")
    css = css.replace("__FUSS__", css_str(fuss))

    page_html = f'''<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>{esc(titel)} · {esc(site.get("name"), "Containerbuch")} · {jetzt.strftime("%d.%m.%Y")}</title>
<link rel="stylesheet" href="/static/fonts.css?v=1">
<style>{css}</style>
</head><body>
<div class="leiste no-print">
<span class="leiste-hinweis">Druckansicht · A4 quer</span>
<div class="leiste-knoepfe">
<button type="button" class="k k-tinte" onclick="window.print()">Drucken / als PDF speichern</button>
<button type="button" class="k" onclick="window.close()">Schließen</button>
</div>
</div>
<main class="blatt">
<header class="kopf">
<div class="marke"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="4.4" aria-hidden="true"><path d="M29 6.5H5.6L10.2 25.5H25"/></svg><span><b>Containerbuch</b> · von Contena</span></div>

</header>
<div class="titel"><h1>{esc(titel)}</h1><span class="auswahl">{esc(auswahl)}</span></div>
<dl class="meta">{meta_html}</dl>
<div class="tabelle">
<table>
<colgroup><col style="width:7%"><col style="width:13%"><col style="width:16%"><col style="width:8%"><col style="width:13%"><col style="width:11%"><col style="width:8%"><col style="width:10.5%"><col style="width:9.5%"><col style="width:4%"></colgroup>
<thead><tr><th>Container</th><th>Standort / Bauteil</th><th>Material / AVV</th><th>Größe</th><th>Entsorger</th><th>Transporteur</th><th>Abfuhr</th><th class="re">Gewicht / Wiegeschein</th><th>Status</th><th class="re">Fotos</th></tr></thead>
{rows}
</table>
</div>
</main>
</body></html>'''

    return HTMLResponse(content=page_html)


# ── User Management (superadmin only) ──


@app.get("/api/users")
async def get_users(auth: dict = Depends(require_role("superadmin"))):
    conn = get_db()
    rows = conn.execute("SELECT name, role FROM users ORDER BY role, name").fetchall()
    conn.close()
    # Merge mit Online-Status
    conn2 = get_db()
    status_rows = conn2.execute("SELECT user, last_seen FROM user_status").fetchall()
    conn2.close()
    status_map = {r["user"]: r["last_seen"] for r in status_rows}
    result = []
    for r in rows:
        ls = status_map.get(r["name"])
        result.append({"name": r["name"], "role": r["role"], "last_seen": ls or ""})
    return result


@app.post("/api/users")
async def create_user(request: Request, auth: dict = Depends(require_role("superadmin"))):
    data = await request.json()
    name = (data.get("name", "") or "").strip()
    pw = data.get("password", "")
    role = data.get("role", "worker")
    if not name or not pw:
        return JSONResponse({"error": "Name und Passwort erforderlich"}, status_code=400)
    if role not in ("superadmin", "admin", "worker", "driver", "readonly", "waage", "stoffstrom"):
        return JSONResponse({"error": "Ungültige Rolle"}, status_code=400)
    pw_hash = hash_password(pw)
    conn = get_db()
    try:
        conn.execute("INSERT INTO users (name, pw_hash, role) VALUES (?,?,?)", (name, pw_hash, role))
        conn.commit()
    except Exception:
        conn.close()
        return JSONResponse({"error": "User existiert bereits"}, status_code=409)
    conn.close()
    return {"status": "ok"}


@app.put("/api/users/{username}")
async def update_user(username: str, request: Request, auth: dict = Depends(require_role("superadmin"))):
    data = await request.json()
    conn = get_db()
    row = conn.execute("SELECT name FROM users WHERE name=?", (username,)).fetchone()
    if not row:
        conn.close()
        return JSONResponse({"error": "User nicht gefunden"}, status_code=404)
    if data.get("role"):
        if data["role"] not in ("superadmin", "admin", "worker", "driver", "readonly"):
            conn.close()
            return JSONResponse({"error": "Ungültige Rolle"}, status_code=400)
        conn.execute("UPDATE users SET role=? WHERE name=?", (data["role"], username))
    if data.get("password"):
        pw_hash = hash_password(data["password"])
        conn.execute("UPDATE users SET pw_hash=? WHERE name=?", (pw_hash, username))
    conn.commit()
    conn.close()
    return {"status": "ok"}


@app.delete("/api/users/{username}")
async def delete_user(username: str, auth: dict = Depends(require_role("superadmin"))):
    conn = get_db()
    ziel = conn.execute("SELECT role FROM users WHERE name=?", (username,)).fetchone()
    if ziel and ziel["role"] == "superadmin" and \
            conn.execute("SELECT COUNT(*) FROM users WHERE role='superadmin'").fetchone()[0] <= 1:
        conn.close()
        return JSONResponse({"error": "Der letzte Superadmin kann nicht gelöscht werden"}, status_code=400)
    conn.execute("DELETE FROM users WHERE name=?", (username,))
    # verwaiste Daten mitloeschen (kein FK-Cascade in SQLite-Default)
    conn.execute("DELETE FROM user_site_access WHERE user=?", (username,))
    conn.execute("DELETE FROM sessions WHERE user=?", (username,))
    try: conn.execute("DELETE FROM user_status WHERE user=?", (username,))
    except Exception: pass
    conn.commit()
    conn.close()
    # aktive In-Memory-Sessions des Users beenden (sonst arbeitet er per Cookie weiter)
    for tk in [t for t, s in SESSIONS.items() if s.get("user") == username]:
        SESSIONS.pop(tk, None)
    return {"status": "ok"}


# Serve frontend
@app.get("/")
async def index():
    return FileResponse(Path(__file__).parent / "index.html")




@app.get("/api/login-history")
async def login_history(limit: int = 100, auth: dict = Depends(require_role("superadmin"))):
    conn = get_db()
    rows = conn.execute(
        "SELECT user, role, logged_in_at, ip, user_agent FROM login_events ORDER BY logged_in_at DESC LIMIT ?",
        (limit,)
    ).fetchall()
    conn.close()
    return {"events": [dict(r) for r in rows]}


def _parse_device(ua: str) -> str:
    """User-Agent -> lesbare Geraete-Kurzform (fuer Geraete-Optimierung der App)."""
    u = (ua or "").lower()
    if "curl" in u or "python" in u:
        return "API/Script"
    if "headlesschrome" in u:
        return "Test-Browser"
    if "iphone" in u:
        dev = "iPhone"
    elif "ipad" in u:
        dev = "iPad"
    elif "android" in u:
        dev = "Android"
    elif "windows" in u:
        dev = "Windows-PC"
    elif "macintosh" in u:
        dev = "Mac"
    elif "linux" in u:
        dev = "Linux"
    else:
        dev = "Unbekannt"
    if "edg/" in u:
        br = "Edge"
    elif "firefox" in u or "fxios" in u:
        br = "Firefox"
    elif "chrome" in u or "crios" in u:
        br = "Chrome"
    elif "safari" in u:
        br = "Safari"
    else:
        br = "?"
    return dev + " · " + br


@app.get("/api/activity")
async def activity(auth: dict = Depends(require_role("superadmin"))):
    """Benutzer-Aktivitaet fuer die Benutzerverwaltung: Online-Status, Sitzungsdauer, Geraete."""
    from datetime import timedelta
    now = datetime.now()
    cutoff = now - timedelta(minutes=2)
    conn = get_db()
    status_rows = conn.execute("SELECT user, role, last_seen, login_at FROM user_status").fetchall()
    ev_rows = conn.execute(
        "SELECT user, user_agent, logged_in_at FROM login_events ORDER BY logged_in_at DESC LIMIT 500"
    ).fetchall()
    conn.close()

    # Geraete pro User + gesamt aggregieren
    per_user, total = {}, {}
    for r in ev_rows:
        dev = _parse_device(r["user_agent"])
        if dev in ("API/Script", "Test-Browser"):
            continue  # verzerrt die Geraete-Statistik
        per_user.setdefault(r["user"], {})
        per_user[r["user"]][dev] = per_user[r["user"]].get(dev, 0) + 1
        total[dev] = total.get(dev, 0) + 1

    users = []
    for r in status_rows:
        try:
            ls = datetime.fromisoformat(r["last_seen"])
        except Exception:
            continue
        ago = int((now - ls).total_seconds())
        if ago < 120:
            ago_text = "jetzt online"
        elif ago < 3600:
            ago_text = f"vor {ago//60} Min"
        elif ago < 86400:
            ago_text = f"vor {ago//3600} Std"
        else:
            d = ago // 86400
            ago_text = f"vor {d}d" if d < 7 else ls.strftime("%d.%m. %H:%M")
        # Sitzungsdauer: login_at -> last_seen der aktuellen/letzten Sitzung
        session_min = None
        try:
            la = datetime.fromisoformat(r["login_at"])
            session_min = max(0, int((ls - la).total_seconds() // 60))
            # Dauer-Cookie-Sessions (login_at Wochen alt) sind keine echte Sitzungsdauer
            if session_min > 1440:
                session_min = None
        except Exception:
            pass
        devs = sorted(per_user.get(r["user"], {}).items(), key=lambda x: -x[1])
        users.append({
            "user": r["user"],
            "role": r["role"],
            "online": ls > cutoff,
            "ago": ago_text,
            "session_minutes": session_min,
            "geraete": [{"device": d, "count": c} for d, c in devs[:3]],
        })
    users.sort(key=lambda x: (not x["online"], x["user"].lower()))

    total_n = sum(total.values()) or 1
    geraete_gesamt = [
        {"device": d, "count": c, "anteil": round(c / total_n, 3)}
        for d, c in sorted(total.items(), key=lambda x: -x[1])
    ]
    return {"users": users, "geraete_gesamt": geraete_gesamt}

# ---------------- Redesign routes (2026-04-20) ----------------
@app.get("/api/ops-status")
async def ops_status():
    """Server-Uptime (Maschine) fuer die Betrieb-&-Sicherheit-Kacheln der Landing."""
    try:
        with open("/proc/uptime") as f:
            uptime_days = int(float(f.read().split()[0]) // 86400)
    except Exception:
        uptime_days = None
    return {"uptime_days": uptime_days}


@app.get("/api/public-stats")
async def public_stats():
    conn = get_db()
    cur = conn.cursor()
    # Status-Counts in EINER Query statt drei Table-Scans
    by_status = dict(cur.execute("SELECT status, COUNT(*) FROM containers GROUP BY status").fetchall())
    total = sum(by_status.values())
    aktiv = by_status.get("aktiv", 0)
    abgeholt = by_status.get("abgeholt", 0)
    # Foto-Zahl in SQL (JSON1) statt json.loads pro Zeile in Python
    try:
        foto_count = cur.execute(
            "SELECT COALESCE(SUM(json_array_length(COALESCE(NULLIF(fotos,''),'[]'))),0) FROM containers"
        ).fetchone()[0]
    except Exception:
        foto_count = sum(len(json.loads(r[0] or '[]')) for r in cur.execute("SELECT fotos FROM containers"))
    cur.execute("SELECT COUNT(*) FROM users WHERE pw_hash NOT LIKE 'LOCKED_%'")
    users = cur.fetchone()[0]
    try:
        cur.execute("SELECT COUNT(*) FROM sites WHERE active=1")
        sites = cur.fetchone()[0]
    except Exception:
        sites = 1
    conn.close()
    return JSONResponse({
        "sites": sites,
        "total": total,
        "aktiv": aktiv,
        "abgeholt": abgeholt,
        "fotos": foto_count,
        "users": users,
    })


# --------------------------------------------------------------

