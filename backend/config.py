"""Central configuration for storage, verification, risk scoring, retention, and decisions."""

import os
from pathlib import Path
from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return float(raw.strip())
    except ValueError:
        return default


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


# Supabase / Storage / Retention configuration (never expose service-role key or DB URL to clients)
SUPABASE_URL: str = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_SERVICE_ROLE_KEY: str = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
SUPABASE_DB_URL: str = os.getenv("SUPABASE_DB_URL", "").strip()
SUPABASE_BUCKET: str = os.getenv("SUPABASE_BUCKET", "receipts").strip() or "receipts"
TRASH_RETENTION_DAYS: int = max(1, _env_int("TRASH_RETENTION_DAYS", 30))
SIGNED_URL_TTL_SECONDS: int = max(60, _env_int("SIGNED_URL_TTL_SECONDS", 300))

RULES_VERSION: str = os.getenv("DECISION_RULES_VERSION", "2026.12.1")
SHADOW_MODE: bool = _env_bool("SHADOW_MODE", False)
SPOT_CHECK_PERCENT: float = max(0.0, min(100.0, _env_float("SPOT_CHECK_PERCENT", 5.0)))

RISK_HIGH_THRESHOLD: int = _env_int("RISK_HIGH_THRESHOLD", 60)
RISK_REVIEW_THRESHOLD: int = _env_int("RISK_REVIEW_THRESHOLD", 25)
TAMPERING_COMPOSITE_THRESHOLD: float = _env_float("TAMPERING_COMPOSITE_THRESHOLD", 0.25)
REQUIRED_FIELD_CONFIDENCE_THRESHOLD: float = _env_float(
    "REQUIRED_FIELD_CONFIDENCE_THRESHOLD", 0.75
)

RISK_POINTS: dict[str, int] = {
    "arithmetic_mismatch": _env_int("RISK_PTS_ARITHMETIC_MISMATCH", 35),
    "line_items_mismatch": _env_int("RISK_PTS_LINE_ITEMS_MISMATCH", 20),
    "exact_duplicate": _env_int("RISK_PTS_EXACT_DUPLICATE", 40),
    "transaction_duplicate": _env_int("RISK_PTS_TRANSACTION_DUPLICATE", 35),
    "previously_uploaded_deleted": _env_int("RISK_PTS_PREVIOUSLY_UPLOADED_DELETED", 15),
    "visual_anomaly": _env_int("RISK_PTS_VISUAL_ANOMALY", 20),
    "missing_required_fields": _env_int("RISK_PTS_MISSING_REQUIRED_FIELDS", 10),
    "invalid_date": _env_int("RISK_PTS_INVALID_DATE", 10),
    "partial_date": _env_int("RISK_PTS_PARTIAL_DATE", 0),
    "low_confidence": _env_int("RISK_PTS_LOW_CONFIDENCE", 5),
}

PHASH_ALGORITHM: str = "dhash64_v1"

REQUIRED_DECISION_FIELDS: tuple[str, ...] = ("merchant", "date", "total", "currency")
