"""Application settings read from OPENROUTER_*/DEFAULT_MODEL/ENHANCE_MODEL env vars."""

import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

log = logging.getLogger(__name__)

# Repo-root .env (backend/app/config.py -> two parents up).
DEFAULT_ENV_FILE = Path(__file__).resolve().parents[2] / ".env"

DEFAULT_MODEL_ID = "openai/gpt-4o-mini"
ENHANCE_MODEL_ID = "openai/gpt-4o-mini"
DEFAULT_DATABASE_PATH = "./app.sqlite3"
# Fallback data directory when neither APP_DATA_DIR nor a directory-bearing
# DATABASE_PATH says otherwise. Relative to the process cwd, like the default
# database path above.
DEFAULT_DATA_DIR = Path("./data")
# Built UI served by the backend in production. In a source checkout this is
# ``frontend/dist``; the installer points FRONTEND_DIST at the packaged copy.
DEFAULT_FRONTEND_DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"
# Per-user files written by ``personal-chatbot setup`` and the key wizard.
DEFAULT_APP_ENV_FILE = Path.home() / ".config" / "personal-chatbot" / "env"
DEFAULT_OPENCODE_ENV_FILE = Path.home() / ".config" / "personal-chatbot" / "opencode.env"
DEFAULT_SETUP_TOKEN_FILE = Path.home() / ".config" / "personal-chatbot" / "setup-token"
# OpenAI-compatible chat-completions base URL. Point PROVIDER_BASE_URL at another
# provider (e.g. https://api.deepseek.com) to reuse the same key/header contract.
DEFAULT_PROVIDER_BASE_URL = "https://openrouter.ai/api/v1"

# OpenCode integration: local HTTP server + workspace for tool-using agents.
DEFAULT_OPENCODE_WORKSPACE = "./.opencode-workspace"
DEFAULT_OPENCODE_RUN_TIMEOUT = 300.0
# Filesystem roots the folder picker may browse. ``os.pathsep``-separated in
# OPENCODE_ALLOWED_ROOTS; the user's home directory is the safe default.
DEFAULT_OPENCODE_ALLOWED_ROOTS: tuple[str, ...] = (str(Path.home()),)

# OpenRouter IDs are "provider/model". The model part may contain slashes,
# dots, colons and dashes; it just must not be empty or contain whitespace.
_MODEL_ID_RE = re.compile(r"[^\s/]+/\S+")


def is_valid_model_id(value: str) -> bool:
    """Return True when *value* is an OpenRouter-style ``provider/model`` ID."""
    return bool(_MODEL_ID_RE.fullmatch(value.strip()))


def validate_model_id(value: str, *, field: str) -> str:
    """Return *value* if it is a valid model ID, otherwise raise ValueError."""
    normalized = value.strip()
    if not is_valid_model_id(normalized):
        raise ValueError(f"{field} must be a 'provider/model' model ID, got {value!r}")
    return normalized


def _env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name)
    return value if value not in (None, "") else default


def _parse_roots(raw: str | None) -> tuple[str, ...]:
    """Split an ``os.pathsep``-separated root list, falling back to defaults."""
    if not raw:
        return DEFAULT_OPENCODE_ALLOWED_ROOTS
    parts = tuple(part.strip() for part in raw.split(os.pathsep) if part.strip())
    return parts or DEFAULT_OPENCODE_ALLOWED_ROOTS


def _bool(name: str, default: bool) -> bool:
    raw = _env(name)
    if raw is None:
        return default
    return raw.strip().lower() not in {"0", "false", "no", "off"}


def _path(name: str, default: Path) -> Path:
    return Path(_env(name) or default).expanduser()


def resolve_app_data_dir(explicit: str | None, database_path: Path) -> Path:
    """Resolve the app's ``data/`` directory from env value and database path.

    An explicit ``APP_DATA_DIR`` always wins (with a warning when it disagrees
    with the database's directory); otherwise the data directory is the
    database's parent, falling back to ``./data`` for a bare relative path such
    as the default ``./app.sqlite3``.
    """
    database_path = Path(database_path)
    if explicit:
        explicit_path = Path(explicit)
        if explicit_path.resolve() != database_path.parent.resolve():
            log.warning(
                "APP_DATA_DIR (%s) disagrees with DATABASE_PATH (%s);"
                " using APP_DATA_DIR",
                explicit_path,
                database_path,
            )
        return explicit_path
    if database_path.is_absolute() or database_path.parent != Path("."):
        return database_path.parent
    return DEFAULT_DATA_DIR


@dataclass(frozen=True)
class Settings:
    """Runtime configuration for the backend."""

    openrouter_api_key: str = ""
    provider_base_url: str = DEFAULT_PROVIDER_BASE_URL
    default_model: str = DEFAULT_MODEL_ID
    enhance_model: str = ENHANCE_MODEL_ID
    database_path: Path = Path(DEFAULT_DATABASE_PATH)
    # Directory holding the database, memory files and snapshots. ``None`` means
    # "derive from ``database_path``"; ``__post_init__`` fills it in so every
    # constructed Settings instance carries a concrete Path.
    app_data_dir: Path | None = None
    # OpenCode adapter. Empty URL/password means "read the running service's
    # registration file"; the workspace is where tool-using agents may act.
    opencode_service_url: str = ""
    opencode_password: str = ""
    opencode_workspace: str = DEFAULT_OPENCODE_WORKSPACE
    opencode_allowed_roots: tuple[str, ...] = DEFAULT_OPENCODE_ALLOWED_ROOTS
    opencode_run_timeout_seconds: float = DEFAULT_OPENCODE_RUN_TIMEOUT
    # Production UI and first-run wizard files. The wizard writes the key to
    # both env files and restarts OpenCode; the DB copy is the runtime value.
    frontend_dist: Path = DEFAULT_FRONTEND_DIST
    app_env_file: Path = DEFAULT_APP_ENV_FILE
    opencode_env_file: Path = DEFAULT_OPENCODE_ENV_FILE
    setup_token_file: Path = DEFAULT_SETUP_TOKEN_FILE
    setup_restart_opencode: bool = True

    def __post_init__(self) -> None:
        """Fill in ``app_data_dir`` (frozen dataclass, so set via object)."""
        if self.app_data_dir is None:
            object.__setattr__(
                self,
                "app_data_dir",
                resolve_app_data_dir(None, self.database_path),
            )
        else:
            # Resolve an explicit value too, so a disagreement with the
            # database directory is logged.
            object.__setattr__(
                self,
                "app_data_dir",
                resolve_app_data_dir(str(self.app_data_dir), self.database_path),
            )

    @classmethod
    def from_env(cls, env_file: Path | None = DEFAULT_ENV_FILE) -> "Settings":
        """Load settings, with real environment variables taking precedence."""
        if env_file is not None:
            load_dotenv(env_file)
        # Resolve the data directory first: it is needed both for the default
        # database path and (via __post_init__) for the final app_data_dir.
        explicit_data_dir = _env("APP_DATA_DIR")
        raw_database_path = _env("DATABASE_PATH")
        database_path = (
            Path(raw_database_path)
            if raw_database_path
            else Path(explicit_data_dir or DEFAULT_DATA_DIR) / "app.sqlite3"
        )
        return cls(
            openrouter_api_key=_env("OPENROUTER_API_KEY") or "",
            provider_base_url=(_env("PROVIDER_BASE_URL") or DEFAULT_PROVIDER_BASE_URL).rstrip("/"),
            default_model=validate_model_id(
                _env("DEFAULT_MODEL") or DEFAULT_MODEL_ID, field="DEFAULT_MODEL"
            ),
            enhance_model=validate_model_id(
                _env("ENHANCE_MODEL") or ENHANCE_MODEL_ID, field="ENHANCE_MODEL"
            ),
            database_path=database_path,
            app_data_dir=explicit_data_dir,
            opencode_service_url=_env("OPENCODE_SERVICE_URL") or "",
            opencode_password=_env("OPENCODE_PASSWORD") or "",
            opencode_workspace=_env("OPENCODE_WORKSPACE") or DEFAULT_OPENCODE_WORKSPACE,
            opencode_allowed_roots=_parse_roots(_env("OPENCODE_ALLOWED_ROOTS")),
            opencode_run_timeout_seconds=float(
                _env("OPENCODE_RUN_TIMEOUT_SECONDS") or DEFAULT_OPENCODE_RUN_TIMEOUT
            ),
            frontend_dist=_path("FRONTEND_DIST", DEFAULT_FRONTEND_DIST),
            app_env_file=_path("APP_ENV_FILE", DEFAULT_APP_ENV_FILE),
            opencode_env_file=_path("OPENCODE_ENV_FILE", DEFAULT_OPENCODE_ENV_FILE),
            setup_token_file=_path("SETUP_TOKEN_FILE", DEFAULT_SETUP_TOKEN_FILE),
            setup_restart_opencode=_bool("SETUP_RESTART_OPENCODE", True),
        )


# Shared settings object for the app. Tests can construct isolated Settings
# instances via Settings.from_env() / Settings(...) when they need overrides.
settings = Settings.from_env()
