import copy
import hashlib
import json
import logging
import os
import re
import threading
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
from queue import Empty, Queue
from typing import Any, Iterator
from urllib.parse import quote_plus

import psycopg
from psycopg import sql

from app import schemas
from app.content import PREVIOUS_DEFAULT_THEME, seed_about, seed_projects, seed_theme

SITE_ROW_ID = 1
CONTENT_RESOURCES = {"about": "me", "projects": "projects", "theme": "theme"}
RESOURCE_KEYS = ("theme", "me", "projects", "users")
ADMIN_ROLE = "admin"
_POOL_MAX = 8

_memory: dict[str, Any] | None = None


def _mem() -> dict[str, Any]:
    # Явная проверка вместо assert: assert пропадает при запуске python -O.
    if _memory is None:
        raise RuntimeError("memory store not initialized")
    return _memory
_ready = False
_postgres = False
_content_lock = threading.Lock()
_pool: Queue[psycopg.Connection] | None = None
_pool_size = 0
_pool_lock = threading.Lock()
_pool_url: str | None = None
_log = logging.getLogger(__name__)
_SEEDS = {"theme": seed_theme, "about": seed_about, "projects": seed_projects}
_PARSERS = {
    "theme": schemas.parse_theme,
    "about": schemas.parse_about,
    "projects": schemas.parse_projects,
}


class DuplicateUser(Exception):
    pass


class UnknownRole(Exception):
    pass


class ContentConflict(Exception):
    pass


class ContentForbidden(Exception):
    pass


def _database_url() -> str | None:
    if url := os.getenv("DATABASE_URL"):
        return url

    password = os.getenv("POSTGRES_PASSWORD")
    if not password:
        return None

    user = os.environ["POSTGRES_USER"]
    dbname = os.environ["POSTGRES_DB"]
    host = os.getenv("POSTGRES_HOST", "postgres")
    port = os.getenv("POSTGRES_PORT", "5432")
    return (
        f"postgresql://{quote_plus(user)}:{quote_plus(password)}"
        f"@{host}:{port}/{quote_plus(dbname)}"
    )


def _open_pool(url: str) -> None:
    global _pool, _pool_url
    if _pool is not None:
        return
    _pool_url = url
    _pool = Queue(maxsize=_POOL_MAX)


def close_pool() -> None:
    global _pool, _pool_size, _pool_url
    queue = _pool
    _pool = None
    _pool_url = None
    if queue is None:
        _pool_size = 0
        return
    while True:
        try:
            conn = queue.get_nowait()
        except Empty:
            break
        conn.close()
    with _pool_lock:
        _pool_size = 0


def _discard(conn: psycopg.Connection) -> None:
    global _pool_size
    # Соединение и так выбрасываем: ошибка при закрытии ничего не меняет.
    with suppress(Exception):
        conn.close()
    with _pool_lock:
        _pool_size = max(0, _pool_size - 1)


def _checkout() -> psycopg.Connection:
    global _pool_size
    if _pool is None or _pool_url is None:
        raise RuntimeError("database pool missing")
    try:
        return _pool.get_nowait()
    except Empty:
        pass
    with _pool_lock:
        if _pool_size < _POOL_MAX:
            _pool_size += 1
            try:
                conn = psycopg.connect(_pool_url, connect_timeout=3)
            except Exception:
                _pool_size -= 1
                raise
            conn.autocommit = True
            return conn
    try:
        return _pool.get(timeout=5)
    except Empty as exc:
        raise RuntimeError("database pool exhausted") from exc


def _checkin(conn: psycopg.Connection) -> None:
    if _pool is None:
        conn.close()
        return
    try:
        _pool.put_nowait(conn)
    except Exception:
        _discard(conn)


@contextmanager
def _pg() -> Iterator[psycopg.Connection]:
    conn = _checkout()
    try:
        yield conn
    except (psycopg.OperationalError, psycopg.InterfaceError):
        _discard(conn)
        raise
    except Exception:
        _checkin(conn)
        raise
    else:
        _checkin(conn)


def database_status() -> str | None:
    url = _database_url()
    if not url:
        return None
    if _pool is not None:
        with _pg() as conn:
            conn.execute("SELECT 1")
        return "ok"
    with psycopg.connect(url, connect_timeout=3) as conn:
        conn.execute("SELECT 1")
    return "ok"


def _seed(column: str) -> Any:
    return _PARSERS[column](_SEEDS[column]())


def _blank_site() -> dict[str, Any]:
    return {column: _seed(column) for column in ("theme", "about", "projects")}


def _normalize(column: str, value: Any) -> Any:
    """Bring a stored value to the current API shape; old rows predate it."""
    if column == "theme" and not schemas.is_current_theme(value):
        return _seed(column)
    try:
        return _PARSERS[column](value)
    except schemas.PayloadError:
        _log.warning("stored %s does not match the current format, serving the seed", column)
        return _seed(column)


def _empty_rbac() -> dict[str, Any]:
    roles = {1: {"id": 1, "name": ADMIN_ROLE}}
    resources = {
        index + 1: {"id": index + 1, "key": key}
        for index, key in enumerate(RESOURCE_KEYS)
    }
    return {
        "roles": roles,
        "resources": resources,
        "role_resources": {(1, resource_id) for resource_id in resources},
        "users": {},
        "sessions": {},
        "ids": {"roles": 2, "resources": len(RESOURCE_KEYS) + 1, "users": 1},
    }


def _bootstrap_hash() -> str | None:
    from app import auth

    encoded = os.getenv("ADMIN_PASSWORD_HASH") or ""
    if auth.hash_format_ok(encoded):
        return encoded
    return None


def _bootstrap_login() -> str | None:
    login = (os.getenv("ADMIN_LOGIN") or "").strip()
    if not re.fullmatch(r"^[a-zA-Z0-9_-]{1,32}$", login):
        return None
    return login


def _seed_first_admin_memory() -> None:
    _mem()
    if _memory["users"]:
        return
    login = _bootstrap_login()
    encoded = _bootstrap_hash()
    if login is None or encoded is None:
        return
    _memory["users"][login] = {
        "id": 1,
        "login": login,
        "password_hash": encoded,
        "status": True,
        "role_id": 1,
    }
    _memory["ids"]["users"] = 2


def _init_memory() -> None:
    global _memory
    _memory = {**_blank_site(), **_empty_rbac()}
    _seed_first_admin_memory()


def _seed_catalogs_postgres(conn) -> None:
    conn.execute("INSERT INTO roles (name) VALUES (%s) ON CONFLICT (name) DO NOTHING", (ADMIN_ROLE,))
    for key in RESOURCE_KEYS:
        conn.execute(
            "INSERT INTO resources (key) VALUES (%s) ON CONFLICT (key) DO NOTHING",
            (key,),
        )
    conn.execute(
        """
        INSERT INTO role_resources (role_id, resource_id)
        SELECT r.id, res.id
        FROM roles r
        CROSS JOIN resources res
        WHERE r.name = %s
        ON CONFLICT DO NOTHING
        """,
        (ADMIN_ROLE,),
    )


def _seed_first_admin_postgres(conn) -> None:
    count = conn.execute("SELECT COUNT(*) FROM users").fetchone()
    if count is not None and int(count[0]) > 0:
        return
    login = _bootstrap_login()
    encoded = _bootstrap_hash()
    if login is None or encoded is None:
        return
    role_id = conn.execute(
        "SELECT id FROM roles WHERE name = %s",
        (ADMIN_ROLE,),
    ).fetchone()
    if role_id is None:
        return
    conn.execute(
        """
        INSERT INTO users (login, password_hash, status, role_id)
        VALUES (%s, %s, TRUE, %s)
        ON CONFLICT (login) DO NOTHING
        """,
        (login, encoded, role_id[0]),
    )


def _upgrade_legacy_theme(conn) -> None:
    row = conn.execute(
        "SELECT theme FROM site_state WHERE id = %s FOR UPDATE",
        (SITE_ROW_ID,),
    ).fetchone()
    # Меняем только прежнюю стандартную палитру. Авторские цвета сохраняем.
    if row is None or (schemas.is_current_theme(row[0]) and row[0] != PREVIOUS_DEFAULT_THEME):
        return
    conn.execute(
        """
        UPDATE site_state
        SET theme = %s::jsonb, updated_at = NOW()
        WHERE id = %s
        """,
        (json.dumps(_seed("theme")), SITE_ROW_ID),
    )


def _init_postgres(url: str) -> None:
    seed = _blank_site()
    with psycopg.connect(url) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS site_state (
                id INTEGER PRIMARY KEY,
                theme JSONB NOT NULL,
                about JSONB NOT NULL,
                projects JSONB NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS roles (
                id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                name TEXT NOT NULL UNIQUE
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS resources (
                id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                key TEXT NOT NULL UNIQUE
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS role_resources (
                role_id INTEGER NOT NULL REFERENCES roles (id),
                resource_id INTEGER NOT NULL REFERENCES resources (id),
                PRIMARY KEY (role_id, resource_id)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                login TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                status BOOLEAN NOT NULL DEFAULT TRUE,
                role_id INTEGER NOT NULL REFERENCES roles (id)
            )
            """
        )
        # Храним только sha256 от токена: утечка таблицы не даёт войти.
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
                password_tag TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions (expires_at)"
        )
        exists = conn.execute(
            "SELECT 1 FROM site_state WHERE id = %s",
            (SITE_ROW_ID,),
        ).fetchone()
        if exists is None:
            conn.execute(
                """
                INSERT INTO site_state (id, theme, about, projects)
                VALUES (%s, %s::jsonb, %s::jsonb, %s::jsonb)
                """,
                (
                    SITE_ROW_ID,
                    json.dumps(seed["theme"]),
                    json.dumps(seed["about"]),
                    json.dumps(seed["projects"]),
                ),
            )
        else:
            _upgrade_legacy_theme(conn)
        _seed_catalogs_postgres(conn)
        _seed_first_admin_postgres(conn)


def init_site_state() -> None:
    global _ready, _postgres
    url = _database_url()
    if url:
        _init_postgres(url)
        _open_pool(url)
        _postgres = True
    else:
        _init_memory()
        _postgres = False
    _ready = True


def ensure_site_state() -> None:
    if not _ready:
        init_site_state()


def reload_seed() -> None:
    """Replace live state with JSON/theme seed and reset users. Used by tests."""
    global _ready, _memory, _postgres
    seed = _blank_site()
    url = _database_url()
    if url:
        _init_postgres(url)
        with psycopg.connect(url) as conn:
            conn.execute(
                """
                INSERT INTO site_state (id, theme, about, projects)
                VALUES (%s, %s::jsonb, %s::jsonb, %s::jsonb)
                ON CONFLICT (id) DO UPDATE SET
                    theme = EXCLUDED.theme,
                    about = EXCLUDED.about,
                    projects = EXCLUDED.projects,
                    updated_at = NOW()
                """,
                (
                    SITE_ROW_ID,
                    json.dumps(seed["theme"]),
                    json.dumps(seed["about"]),
                    json.dumps(seed["projects"]),
                ),
            )
            conn.execute(
                "TRUNCATE sessions, users, role_resources, resources, roles RESTART IDENTITY CASCADE"
            )
            _seed_catalogs_postgres(conn)
            _seed_first_admin_postgres(conn)
        _open_pool(url)
        _postgres = True
        _ready = True
        return
    _memory = {**seed, **_empty_rbac()}
    _postgres = False
    _ready = True
    _seed_first_admin_memory()


def _require_column(column: str) -> str:
    if column not in CONTENT_RESOURCES:
        raise ValueError("invalid column")
    return column


def _fetch_column(column: str) -> Any:
    column = _require_column(column)
    ensure_site_state()
    # Другие процессы тоже могут публиковать изменения. Читаем актуальную строку.
    if _postgres:
        with _pg() as conn:
            row = conn.execute(
                sql.SQL("SELECT {} FROM site_state WHERE id = %s").format(sql.Identifier(column)),
                (SITE_ROW_ID,),
            ).fetchone()
        if row is None:
            url = _database_url()
            if not url:
                raise RuntimeError("database url missing")
            _init_postgres(url)
            with _pg() as conn:
                row = conn.execute(
                    sql.SQL("SELECT {} FROM site_state WHERE id = %s").format(sql.Identifier(column)),
                    (SITE_ROW_ID,),
                ).fetchone()
        if row is None:
            raise RuntimeError("site_state missing")
        return _normalize(column, row[0])
    with _content_lock:
        return _normalize(column, _mem()[column])


def _store_column(column: str, value: Any) -> Any:
    column = _require_column(column)
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute(
                sql.SQL(
                    """
                    UPDATE site_state
                    SET {} = %s::jsonb, updated_at = NOW()
                    WHERE id = %s
                    """
                ).format(sql.Identifier(column)),
                (json.dumps(value), SITE_ROW_ID),
            )
    else:
        with _content_lock:
            _mem()[column] = copy.deepcopy(value)
    return copy.deepcopy(value)


def get_theme() -> Any:
    return _fetch_column("theme")


def get_about() -> Any:
    return _fetch_column("about")


def get_projects() -> Any:
    return _fetch_column("projects")


def put_theme(value: Any) -> Any:
    return _store_column("theme", value)


def put_about(value: Any) -> Any:
    return _store_column("about", value)


def put_projects(value: Any) -> Any:
    return _store_column("projects", value)


def _snapshot(content: dict[str, Any]) -> dict[str, Any]:
    # Одинаковая версия во всех процессах, в том числе после записи через старый API.
    encoded = json.dumps(content, sort_keys=True, separators=(",", ":")).encode()
    return {**content, "revision": hashlib.sha256(encoded).hexdigest()}


def _read_content(conn: psycopg.Connection | None, *, lock: bool = False) -> dict[str, Any]:
    if conn is None:
        raw = _mem()
    else:
        query = sql.SQL("SELECT about, projects, theme FROM site_state WHERE id = %s")
        if lock:
            query += sql.SQL(" FOR UPDATE")
        row = conn.execute(query, (SITE_ROW_ID,)).fetchone()
        if row is None:
            raise RuntimeError("site_state missing")
        raw = {"about": row[0], "projects": row[1], "theme": row[2]}
    return _snapshot({key: _normalize(key, raw[key]) for key in CONTENT_RESOURCES})


def get_content() -> dict[str, Any]:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            return _read_content(conn)
    with _content_lock:
        return _read_content(None)


def _changes(current: dict[str, Any], draft: dict[str, Any], resources: list[str]) -> dict[str, Any]:
    if draft["revision"] != current["revision"]:
        raise ContentConflict
    changes = {key: draft[key] for key in CONTENT_RESOURCES if draft[key] != current[key]}
    if any(CONTENT_RESOURCES[key] not in resources for key in changes):
        raise ContentForbidden
    return changes


def put_content(draft: dict[str, Any], resources: list[str]) -> dict[str, Any]:
    """Проверка версии и прав и запись всех изменённых разделов под одной блокировкой."""
    ensure_site_state()
    if _postgres:
        with _pg() as conn, conn.transaction():
            changes = _changes(_read_content(conn, lock=True), draft, resources)
            if changes:
                # Нетронутые поля сохраняют исходный формат, в том числе старые записи.
                assignments = sql.SQL(", ").join(
                    sql.SQL("{} = %s::jsonb").format(sql.Identifier(key)) for key in changes
                )
                conn.execute(
                    sql.SQL("UPDATE site_state SET {}, updated_at = NOW() WHERE id = %s").format(
                        assignments
                    ),
                    [json.dumps(value) for value in changes.values()] + [SITE_ROW_ID],
                )
    else:
        with _content_lock:
            changes = _changes(_read_content(None), draft, resources)
            _mem().update(copy.deepcopy(changes))
    return _snapshot({key: draft[key] for key in CONTENT_RESOURCES})


def _user_from_row(row: Any) -> dict[str, Any]:
    return {
        "id": int(row[0]),
        "login": row[1],
        "password_hash": row[2],
        "status": bool(row[3]),
        "role_id": int(row[4]),
    }


def get_user_by_login(login: str) -> dict[str, Any] | None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            row = conn.execute(
                """
                SELECT id, login, password_hash, status, role_id
                FROM users
                WHERE login = %s
                """,
                (login,),
            ).fetchone()
        if row is None:
            return None
        return _user_from_row(row)
    _mem()
    user = _memory["users"].get(login)
    if user is None:
        return None
    return copy.deepcopy(user)


def role_has_resource(role_id: int, key: str) -> bool:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            row = conn.execute(
                """
                SELECT 1
                FROM role_resources rr
                JOIN resources res ON res.id = rr.resource_id
                WHERE rr.role_id = %s AND res.key = %s
                """,
                (role_id, key),
            ).fetchone()
        return row is not None
    _mem()
    resource_id = next(
        (item["id"] for item in _memory["resources"].values() if item["key"] == key),
        None,
    )
    if resource_id is None:
        return False
    return (role_id, resource_id) in _memory["role_resources"]


def role_resources(role_id: int) -> list[str]:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            rows = conn.execute(
                """
                SELECT res.key
                FROM role_resources rr
                JOIN resources res ON res.id = rr.resource_id
                WHERE rr.role_id = %s
                """,
                (role_id,),
            ).fetchall()
        granted = {row[0] for row in rows}
    else:
        _mem()
        keys = {item["id"]: item["key"] for item in _memory["resources"].values()}
        granted = {
            keys[resource_id]
            for owner, resource_id in _memory["role_resources"]
            if owner == role_id and resource_id in keys
        }
    return [key for key in RESOURCE_KEYS if key in granted]


def role_id_by_name(name: str) -> int | None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            row = conn.execute("SELECT id FROM roles WHERE name = %s", (name,)).fetchone()
        return None if row is None else int(row[0])
    _mem()
    for role in _memory["roles"].values():
        if role["name"] == name:
            return int(role["id"])
    return None


def create_role(name: str) -> int:
    ensure_site_state()
    existing = role_id_by_name(name)
    if existing is not None:
        return existing
    if _postgres:
        with _pg() as conn:
            row = conn.execute(
                "INSERT INTO roles (name) VALUES (%s) RETURNING id",
                (name,),
            ).fetchone()
        if row is None:
            raise RuntimeError("insert returned no row")
        return int(row[0])
    _mem()
    role_id = int(_memory["ids"]["roles"])
    _memory["ids"]["roles"] = role_id + 1
    _memory["roles"][role_id] = {"id": role_id, "name": name}
    return role_id


def set_role_resources(role_name: str, keys: list[str]) -> None:
    role_id = role_id_by_name(role_name)
    if role_id is None:
        raise UnknownRole(role_name)
    unknown = [key for key in keys if key not in RESOURCE_KEYS]
    if unknown:
        raise ValueError("unknown resource")
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.autocommit = False
            try:
                conn.execute("DELETE FROM role_resources WHERE role_id = %s", (role_id,))
                for key in keys:
                    conn.execute(
                        """
                        INSERT INTO role_resources (role_id, resource_id)
                        SELECT %s, id FROM resources WHERE key = %s
                        """,
                        (role_id, key),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.autocommit = True
        return
    _mem()
    _memory["role_resources"] = {
        pair for pair in _memory["role_resources"] if pair[0] != role_id
    }
    key_ids = {item["key"]: item["id"] for item in _memory["resources"].values()}
    for key in keys:
        _memory["role_resources"].add((role_id, key_ids[key]))


def create_user(login: str, password_hash: str, role_name: str, status: bool = True) -> dict[str, Any]:
    ensure_site_state()
    if get_user_by_login(login) is not None:
        raise DuplicateUser(login)
    role_id = role_id_by_name(role_name)
    if role_id is None:
        raise UnknownRole(role_name)
    if _postgres:
        with _pg() as conn:
            try:
                row = conn.execute(
                    """
                    INSERT INTO users (login, password_hash, status, role_id)
                    VALUES (%s, %s, %s, %s)
                    RETURNING id, login, password_hash, status, role_id
                    """,
                    (login, password_hash, status, role_id),
                ).fetchone()
            except psycopg.errors.UniqueViolation as exc:
                raise DuplicateUser(login) from exc
        if row is None:
            raise RuntimeError("insert returned no row")
        return _user_from_row(row)
    _mem()
    user_id = int(_memory["ids"]["users"])
    _memory["ids"]["users"] = user_id + 1
    user = {
        "id": user_id,
        "login": login,
        "password_hash": password_hash,
        "status": status,
        "role_id": role_id,
    }
    _memory["users"][login] = user
    return copy.deepcopy(user)


def set_user_status(login: str, status: bool) -> None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute("UPDATE users SET status = %s WHERE login = %s", (status, login))
        return
    _mem()
    user = _memory["users"].get(login)
    if user is not None:
        user["status"] = status


def set_password_hash(user_id: int, password_hash: str) -> None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute(
                "UPDATE users SET password_hash = %s WHERE id = %s",
                (password_hash, user_id),
            )
        return
    _mem()
    for user in _memory["users"].values():
        if user["id"] == user_id:
            user["password_hash"] = password_hash


def _utc(epoch: float) -> datetime:
    return datetime.fromtimestamp(epoch, tz=timezone.utc)


def create_session(id_hash: str, user_id: int, password_tag: str, created: float, expires: float) -> None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute(
                """
                INSERT INTO sessions (id_hash, user_id, password_tag, created_at, expires_at)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (id_hash, user_id, password_tag, _utc(created), _utc(expires)),
            )
        return
    _mem()
    _memory["sessions"][id_hash] = {
        "user_id": user_id,
        "password_tag": password_tag,
        "created_at": created,
        "expires_at": expires,
    }


def get_session(id_hash: str) -> dict[str, Any] | None:
    """Session row joined with its user, or None. expires_at is a Unix time."""
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            row = conn.execute(
                """
                SELECT s.password_tag, s.expires_at,
                       u.id, u.login, u.password_hash, u.status, u.role_id
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.id_hash = %s
                """,
                (id_hash,),
            ).fetchone()
        if row is None:
            return None
        return {
            "password_tag": row[0],
            "expires_at": row[1].timestamp(),
            "user": _user_from_row(row[2:]),
        }
    _mem()
    stored = _memory["sessions"].get(id_hash)
    if stored is None:
        return None
    user = next(
        (item for item in _memory["users"].values() if item["id"] == stored["user_id"]),
        None,
    )
    if user is None:
        return None
    return {
        "password_tag": stored["password_tag"],
        "expires_at": stored["expires_at"],
        "user": copy.deepcopy(user),
    }


def delete_session(id_hash: str) -> None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute("DELETE FROM sessions WHERE id_hash = %s", (id_hash,))
        return
    _mem()
    _memory["sessions"].pop(id_hash, None)


def purge_sessions(now: float) -> None:
    ensure_site_state()
    if _postgres:
        with _pg() as conn:
            conn.execute("DELETE FROM sessions WHERE expires_at <= %s", (_utc(now),))
        return
    _mem()
    expired = [key for key, row in _memory["sessions"].items() if row["expires_at"] <= now]
    for key in expired:
        _memory["sessions"].pop(key, None)
