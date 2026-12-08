"""PostgreSQL persistence layer (Supabase), soft-delete trash lifecycle, purge, and append-only audit log."""

from __future__ import annotations

from datetime import date as dt_date, datetime, timedelta, timezone
import json
import logging
import math
import os
from pathlib import Path
import queue
import re
import threading
import time
from typing import Any

import psycopg
from psycopg.rows import dict_row

from backend import config
from backend.currency import to_minor_units, validate_currency_code
from backend.decision_engine import evaluate_system_decision
from backend.storage import StorageUnavailableError, delete_receipt_bytes

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS_DIR = PROJECT_ROOT / "backend" / "migrations"
MIGRATION_PATH = MIGRATIONS_DIR / "001_init.sql"
_PURGE_ADVISORY_LOCK_KEY = 88421019


def _get_db_url() -> str:
    url = os.getenv("SUPABASE_DB_URL", "").strip() or config.SUPABASE_DB_URL
    if not url:
        raise RuntimeError("SUPABASE_DB_URL is not configured.")
    return url


def _get_pg_schema() -> str | None:
    raw = os.getenv("PG_SCHEMA", "").strip()
    if not raw:
        return None
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", raw):
        raise ValueError(f"Invalid PG_SCHEMA identifier: {raw!r}")
    return raw


_POOL_LOCK = threading.Lock()
_POOLS: dict[tuple[str, str], queue.LifoQueue[tuple[psycopg.Connection, float]]] = {}
_MAX_POOL_PER_KEY = 8
_STALE_PING_SECONDS = 45.0


class _PooledConnection:
    """Context manager returning healthy psycopg connections to a bounded LIFO pool."""

    def __init__(
        self,
        pool_key: tuple[str, str],
        conn: psycopg.Connection,
        pool: queue.LifoQueue[tuple[psycopg.Connection, float]],
    ) -> None:
        self._pool_key = pool_key
        self._conn = conn
        self._pool = pool
        self._returned = False

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)

    def __enter__(self) -> "_PooledConnection":
        return self

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:
        if self._returned:
            return
        self._returned = True
        try:
            idle_status = getattr(psycopg.pq.TransactionStatus, "IDLE", None)
            is_idle = (
                idle_status is None
                or self._conn.info.transaction_status == idle_status
            )
            if exc_type is not None or self._conn.closed or not is_idle:
                try:
                    self._conn.close()
                except Exception:
                    pass
                return
            self._pool.put_nowait((self._conn, time.monotonic()))
        except queue.Full:
            try:
                self._conn.close()
            except Exception:
                pass
        except Exception:
            try:
                self._conn.close()
            except Exception:
                pass


def _open_fresh_connection(db_url: str, schema: str | None) -> psycopg.Connection:
    conn = psycopg.connect(
        db_url,
        sslmode="require",
        row_factory=dict_row,
        autocommit=True,
        connect_timeout=15,
    )
    if schema:
        with conn.cursor() as cur:
            cur.execute(f'SET search_path TO "{schema}", public')
    return conn


def get_connection() -> _PooledConnection:
    """Borrow a pooled psycopg connection to Supabase Postgres with sslmode=require and autocommit."""
    db_url = _get_db_url()
    schema = _get_pg_schema()
    pool_key = (db_url, schema or "")

    with _POOL_LOCK:
        pool = _POOLS.get(pool_key)
        if pool is None:
            pool = queue.LifoQueue(maxsize=_MAX_POOL_PER_KEY)
            _POOLS[pool_key] = pool

    while True:
        try:
            conn, last_used = pool.get_nowait()
        except queue.Empty:
            conn = _open_fresh_connection(db_url, schema)
            return _PooledConnection(pool_key, conn, pool)

        if conn.closed:
            continue
        if (time.monotonic() - last_used) > _STALE_PING_SECONDS:
            try:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1")
            except Exception:
                try:
                    conn.close()
                except Exception:
                    pass
                continue
        return _PooledConnection(pool_key, conn, pool)


def check_database_health() -> tuple[bool, str]:
    """Verify PostgreSQL connectivity with SELECT 1."""
    if not _get_db_url_optional():
        return False, "Missing SUPABASE_DB_URL"
    try:
        with get_connection() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
        return (True, "ok") if row and row.get("ok") == 1 else (False, "SELECT 1 returned unexpected result")
    except Exception as exc:
        logger.exception("Database SELECT 1 health check failed")
        return False, f"{type(exc).__name__} (check SUPABASE_DB_URL)"


def _get_db_url_optional() -> str:
    return os.getenv("SUPABASE_DB_URL", "").strip() or config.SUPABASE_DB_URL


def check_required_schema() -> tuple[bool, str]:
    """Verify receipts, duplicate_dismissals, audit_log tables and required soft-delete columns exist."""
    required_tables = {"receipts", "duplicate_dismissals", "audit_log"}
    required_cols = {"owner_uid", "deleted_at", "deleted_by", "purge_after"}
    target_schema = _get_pg_schema() or "public"
    try:
        with get_connection() as conn:
            t_rows = conn.execute(
                "SELECT tablename FROM pg_tables WHERE schemaname = %s",
                (target_schema,),
            ).fetchall()
            existing_tables = {r["tablename"] for r in t_rows}
            missing_tables = sorted(required_tables - existing_tables)
            if missing_tables:
                return (
                    False,
                    f"Missing table(s) {', '.join(missing_tables)} in schema {target_schema} (run backend/migrations/001_init.sql)",
                )
            c_rows = conn.execute(
                """
                SELECT table_name, column_name
                FROM information_schema.columns
                WHERE table_schema = %s AND table_name IN ('receipts', 'audit_log')
                """,
                (target_schema,),
            ).fetchall()
            existing_cols = {r["column_name"] for r in c_rows if r["table_name"] == "receipts"}
            missing_cols = sorted(required_cols - existing_cols)
            if missing_cols:
                return (
                    False,
                    f"Missing receipts column(s) {', '.join(missing_cols)} (run backend/migrations/001_init.sql)",
                )
            audit_cols = {r["column_name"] for r in c_rows if r["table_name"] == "audit_log"}
            for ac in ("perceptual_hash", "perceptual_hash_algo"):
                if ac not in audit_cols:
                    return (
                        False,
                        f"Missing audit_log column '{ac}' (run backend/migrations/002_audit_phash_and_indexes.sql)",
                    )
        return True, "ok"
    except Exception as exc:
        logger.exception("Schema verification failed")
        return False, f"{type(exc).__name__} (check SUPABASE_DB_URL / backend/migrations/001_init.sql)"


def initialize_db():
    """Ensure tables, triggers, indexes, and RLS exist in the configured Postgres schema."""
    sql_files = sorted(MIGRATIONS_DIR.glob("*.sql")) if MIGRATIONS_DIR.is_dir() else [MIGRATION_PATH]
    with get_connection() as connection:
        with connection.cursor() as cur:
            for mf in sql_files:
                cur.execute(mf.read_text(encoding="utf-8"))


def _format_utc_z(raw_ts: datetime | str | None) -> str | None:
    """Normalize a datetime or ISO-8601 timestamp into UTC with 'Z' suffix."""
    if not raw_ts:
        return None
    if isinstance(raw_ts, datetime):
        dt = raw_ts if raw_ts.tzinfo else raw_ts.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    text = str(raw_ts).strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return text


def _parse_ts(raw_ts: datetime | str | None) -> datetime | None:
    if not raw_ts:
        return None
    if isinstance(raw_ts, datetime):
        dt = raw_ts if raw_ts.tzinfo else raw_ts.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    text = str(raw_ts).strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _compute_days_left(purge_after: datetime | str | None) -> int | None:
    dt = _parse_ts(purge_after)
    if dt is None:
        return None
    remaining_sec = (dt - datetime.now(timezone.utc)).total_seconds()
    if remaining_sec <= 0:
        return 0
    return int(math.ceil(remaining_sec / 86400.0))


def _parse_json_value(raw: Any, default: Any = None) -> Any:
    if raw is None:
        return default
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except (ValueError, TypeError):
            return default
    return default


def _to_audit_decision(raw: str | None) -> str | None:
    if not raw:
        return None
    val = str(raw).strip().lower()
    if val in {"passed", "approved"}:
        return "PASSED"
    if val == "rejected":
        return "REJECTED"
    if val == "needs_review":
        return "NEEDS_REVIEW"
    return None


def _to_audit_source(raw: str | None) -> str | None:
    if not raw:
        return None
    val = str(raw).strip().lower()
    if val in {"system", "auto"}:
        return "AUTO"
    if val in {"user", "manual"}:
        return "MANUAL"
    return None


def _extract_reason_codes(reasons: list | None, breakdown: list | None = None) -> list[str]:
    codes: list[str] = []
    seen: set[str] = set()
    for entry in list(reasons or []) + list(breakdown or []):
        if isinstance(entry, dict):
            code = str(entry.get("key") or entry.get("reason_key") or "").strip()
        elif isinstance(entry, str):
            code = entry.strip()
        else:
            code = ""
        if code and code not in seen:
            seen.add(code)
            codes.append(code)
    return codes


def write_audit_entry(
    connection,
    *,
    receipt_id: str,
    owner_uid: str,
    actor: str,
    action: str,
    decision: str | None = None,
    decision_source: str | None = None,
    risk_score: int | None = None,
    amount: float | None = None,
    currency: str | None = None,
    merchant_name: str | None = None,
    file_hash_sha256: str | None = None,
    perceptual_hash: str | None = None,
    perceptual_hash_algo: str | None = None,
    reason_codes: list[str] | None = None,
) -> None:
    """
    Append an immutable audit_log row.
    Never stores raw images, OCR text, addresses, GSTIN, card digits, or personal notes.
    """
    clean_codes = [str(c).strip() for c in (reason_codes or []) if str(c).strip()]
    clean_merchant = str(merchant_name).strip()[:200] if merchant_name else None
    clean_currency = str(currency).strip().upper()[:8] if currency else None
    clean_phash = str(perceptual_hash).strip().lower() if perceptual_hash else None
    clean_palgo = (
        str(perceptual_hash_algo or config.PHASH_ALGORITHM).strip()
        if clean_phash
        else None
    )
    with connection.cursor() as cur:
        cur.execute(
            """
            INSERT INTO audit_log (
                receipt_id, owner_uid, actor, action, decision, decision_source,
                risk_score, amount, currency, merchant_name, file_hash_sha256,
                perceptual_hash, perceptual_hash_algo, reason_codes
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
            """,
            (
                receipt_id,
                owner_uid,
                actor,
                action,
                _to_audit_decision(decision),
                _to_audit_source(decision_source),
                int(risk_score) if risk_score is not None else None,
                float(amount) if amount is not None else None,
                clean_currency,
                clean_merchant,
                file_hash_sha256,
                clean_phash,
                clean_palgo,
                json.dumps(clean_codes),
            ),
        )


def _build_audit_where(
    owner_uid: str,
    *,
    action: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    q: str | None = None,
    receipt_id: str | None = None,
) -> tuple[str, list[Any]]:
    clauses = ["owner_uid = %s"]
    params: list[Any] = [owner_uid]
    if action and action.strip() and action.strip().upper() != "ALL":
        clauses.append("action = %s")
        params.append(action.strip().upper())
    if receipt_id and receipt_id.strip():
        clauses.append("receipt_id = %s")
        params.append(receipt_id.strip())
    if date_from and date_from.strip():
        from_dt = _parse_filter_bound(date_from, is_end=False)
        if isinstance(from_dt, datetime):
            clauses.append("created_at >= %s")
            params.append(from_dt)
    if date_to and date_to.strip():
        to_dt = _parse_filter_bound(date_to, is_end=True)
        if isinstance(to_dt, datetime):
            clauses.append("created_at <= %s")
            params.append(to_dt)
    if q and q.strip():
        needle = f"%{q.strip()}%"
        clauses.append("(receipt_id ILIKE %s OR COALESCE(merchant_name, '') ILIKE %s)")
        params.extend([needle, needle])
    return " AND ".join(clauses), params


def _serialize_audit_row(r: dict) -> dict:
    codes = _parse_json_value(r.get("reason_codes"), [])
    return {
        "id": int(r["id"]),
        "receipt_id": r["receipt_id"],
        "owner_uid": r["owner_uid"],
        "actor": r["actor"],
        "action": r["action"],
        "decision": r.get("decision"),
        "decision_source": r.get("decision_source"),
        "risk_score": r.get("risk_score"),
        "amount": r.get("amount"),
        "currency": r.get("currency"),
        "merchant_name": r.get("merchant_name"),
        "file_hash_sha256": r.get("file_hash_sha256"),
        "perceptual_hash": r.get("perceptual_hash"),
        "perceptual_hash_algo": r.get("perceptual_hash_algo"),
        "reason_codes": codes if isinstance(codes, list) else [],
        "created_at": _format_utc_z(r.get("created_at")),
    }


def list_audit_logs(
    owner_uid: str,
    *,
    page: int = 1,
    page_size: int = 25,
    action: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    q: str | None = None,
    receipt_id: str | None = None,
) -> dict:
    """Return paginated, filtered append-only audit log entries for a single user."""
    eff_page = max(1, int(page or 1))
    eff_size = max(1, min(200, int(page_size or 25)))
    offset = (eff_page - 1) * eff_size
    where_sql, params = _build_audit_where(
        owner_uid,
        action=action,
        date_from=date_from,
        date_to=date_to,
        q=q,
        receipt_id=receipt_id,
    )

    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                f"SELECT COUNT(*) AS cnt FROM audit_log WHERE {where_sql}",
                tuple(params),
            )
            total = int(cur.fetchone()["cnt"])
            cur.execute(
                f"""
                SELECT id, receipt_id, owner_uid, actor, action, decision, decision_source,
                       risk_score, amount, currency, merchant_name, file_hash_sha256,
                       perceptual_hash, perceptual_hash_algo, reason_codes, created_at
                FROM audit_log
                WHERE {where_sql}
                ORDER BY created_at DESC, id DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params + [eff_size, offset]),
            )
            rows = cur.fetchall()

    return {
        "items": [_serialize_audit_row(r) for r in rows],
        "total": total,
        "page": eff_page,
        "page_size": eff_size,
    }


def export_audit_logs(
    owner_uid: str,
    *,
    action: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    q: str | None = None,
    receipt_id: str | None = None,
    limit: int = 5000,
) -> list[dict]:
    """Return filtered audit log entries for CSV export (read-only, owner-scoped)."""
    where_sql, params = _build_audit_where(
        owner_uid,
        action=action,
        date_from=date_from,
        date_to=date_to,
        q=q,
        receipt_id=receipt_id,
    )
    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                f"""
                SELECT id, receipt_id, owner_uid, actor, action, decision, decision_source,
                       risk_score, amount, currency, merchant_name, file_hash_sha256,
                       perceptual_hash, perceptual_hash_algo, reason_codes, created_at
                FROM audit_log
                WHERE {where_sql}
                ORDER BY created_at DESC, id DESC
                LIMIT %s
                """,
                tuple(params + [max(1, min(10000, int(limit)))]),
            )
            rows = cur.fetchall()
    return [_serialize_audit_row(r) for r in rows]


def find_purged_audit_history(
    owner_uid: str,
    *,
    sha256: str | None = None,
    visual_dhash: str | None = None,
    exclude_receipt_id: str | None = None,
) -> dict:
    """
    Inspect audit_log for permanently deleted / purged receipts matching sha256 or visual pHash
    where the receipt no longer exists in receipts (active or Recently deleted).
    """
    exact_match: dict | None = None
    phash_candidates: list[dict] = []
    if not owner_uid or (not sha256 and not visual_dhash):
        return {"exact": None, "visual_candidates": []}

    with get_connection() as connection:
        with connection.cursor() as cur:
            if sha256:
                cur.execute(
                    """
                    SELECT a.receipt_id, a.action, a.created_at, a.merchant_name, a.amount, a.currency
                    FROM audit_log a
                    LEFT JOIN receipts r ON r.receipt_id = a.receipt_id
                    WHERE a.owner_uid = %s
                      AND a.action IN ('PERMANENTLY_DELETED', 'PURGED')
                      AND a.file_hash_sha256 = %s
                      AND r.receipt_id IS NULL
                      AND (%s::text IS NULL OR a.receipt_id <> %s::text)
                    ORDER BY a.created_at DESC, a.id DESC
                    LIMIT 1
                    """,
                    (owner_uid, sha256, exclude_receipt_id, exclude_receipt_id),
                )
                row = cur.fetchone()
                if row:
                    exact_match = {
                        "receipt_id": row["receipt_id"],
                        "action": row["action"],
                        "deleted_at": _format_utc_z(row.get("created_at")),
                        "merchant_name": row.get("merchant_name"),
                        "amount": row.get("amount"),
                        "currency": row.get("currency"),
                    }

            if visual_dhash:
                cur.execute(
                    """
                    SELECT a.receipt_id, a.action, a.perceptual_hash, a.perceptual_hash_algo,
                           a.created_at, a.merchant_name
                    FROM audit_log a
                    LEFT JOIN receipts r ON r.receipt_id = a.receipt_id
                    WHERE a.owner_uid = %s
                      AND a.action IN ('PERMANENTLY_DELETED', 'PURGED')
                      AND a.perceptual_hash IS NOT NULL
                      AND r.receipt_id IS NULL
                      AND (%s::text IS NULL OR a.receipt_id <> %s::text)
                    ORDER BY a.created_at DESC, a.id DESC
                    LIMIT 200
                    """,
                    (owner_uid, exclude_receipt_id, exclude_receipt_id),
                )
                for crow in cur.fetchall():
                    phash_candidates.append({
                        "receipt_id": crow["receipt_id"],
                        "action": crow["action"],
                        "perceptual_hash": crow.get("perceptual_hash"),
                        "perceptual_hash_algo": crow.get("perceptual_hash_algo"),
                        "deleted_at": _format_utc_z(crow.get("created_at")),
                        "merchant_name": crow.get("merchant_name"),
                    })

    return {"exact": exact_match, "visual_candidates": phash_candidates}


def _normalize_receipt_date_info(
    raw_date: str | None,
    verification: dict | None,
) -> tuple[str | None, bool, str | None]:
    raw_text = str(raw_date).strip() if raw_date is not None and str(raw_date).strip() else None
    if not raw_text:
        return None, False, None
    try:
        dt_date.fromisoformat(raw_text)
    except ValueError:
        return None, False, raw_text
    ver_date_status = ((verification or {}).get("date") or {}).get("status")
    if ver_date_status in {"INCOMPLETE", "MISMATCH"}:
        return None, False, raw_text
    return raw_text, True, raw_text


def create_receipt(upload_data: dict, user_id: str) -> None:
    """Insert initial PROCESSING receipt record using DB UTC NOW() and append UPLOADED audit entry."""
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO receipts (
                        receipt_id, owner_uid, user_id, original_filename, stored_filename,
                        file_type, file_size, sha256, visual_dhash, status, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                    """,
                    (
                        upload_data["receipt_id"],
                        user_id,
                        user_id,
                        upload_data["original_filename"],
                        upload_data["stored_filename"],
                        upload_data["file_type"],
                        int(upload_data["file_size"]),
                        upload_data["sha256"],
                        upload_data.get("visual_dhash"),
                        "PROCESSING",
                    ),
                )
            write_audit_entry(
                connection,
                receipt_id=upload_data["receipt_id"],
                owner_uid=user_id,
                actor=user_id,
                action="UPLOADED",
                file_hash_sha256=upload_data.get("sha256"),
                perceptual_hash=upload_data.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=[],
            )


def _extract_result_persistence_fields(result: dict) -> dict:
    receipt = result.get("receipt", result)
    merchant = receipt.get("merchant")
    receipt_number = receipt.get("invoice_number") or receipt.get("receipt_number")
    receipt_date = receipt.get("date")
    currency, is_valid = validate_currency_code(receipt.get("currency"))
    if not is_valid:
        currency = None
    currency_symbol = receipt.get("currency_symbol")
    currency_confidence = receipt.get("currency_confidence")
    currency_needs_review = bool(
        receipt.get("currency_needs_review") or not is_valid or currency is None
    )
    detected_currency = (
        receipt.get("detected_currency")
        if "detected_currency" in receipt
        else currency
    )
    detected_currency_symbol = (
        receipt.get("detected_currency_symbol")
        if "detected_currency_symbol" in receipt
        else currency_symbol
    )
    total = receipt.get("total")
    total_minor_units = receipt.get("total_minor_units")
    if total_minor_units is None:
        total_minor_units = to_minor_units(total, currency=currency)

    dec_reasons = result.get("decision_reasons")
    return {
        "merchant": merchant,
        "receipt_number": receipt_number,
        "receipt_date": receipt_date,
        "currency": currency,
        "currency_symbol": currency_symbol,
        "currency_confidence": currency_confidence,
        "currency_needs_review": currency_needs_review,
        "detected_currency": detected_currency,
        "detected_currency_symbol": detected_currency_symbol,
        "total": total,
        "total_minor_units": total_minor_units,
        "has_decision": "system_decision" in result,
        "sys_dec": result.get("system_decision"),
        "fin_dec": result.get("final_decision"),
        "dec_src": result.get("decision_source"),
        "dec_reasons": dec_reasons,
        "dec_reasons_json": json.dumps(dec_reasons, default=str) if dec_reasons is not None else None,
        "dec_by": result.get("decided_by"),
        "rules_ver": result.get("rules_version"),
        "dup_of": result.get("duplicate_of"),
        "dup_dec": result.get("duplicate_decision"),
        "dup_stat": result.get("duplicate_status"),
        "spot_chk": bool(result.get("spot_check")),
    }


def persist_completed_receipt(upload_data: dict, user_id: str, result: dict) -> dict:
    """
    Create and complete a receipt + write UPLOADED and DECISION_AUTO audit entries in ONE
    Postgres transaction using DB NOW() as the authoritative clock. Returns the hydrated record.
    """
    fields = _extract_result_persistence_fields(result)
    result_copy = {**result}
    result_json_str = json.dumps(result_copy, default=str)

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO receipts (
                        receipt_id, owner_uid, user_id, original_filename, stored_filename,
                        file_type, file_size, sha256, visual_dhash,
                        merchant, receipt_number, receipt_date,
                        currency, currency_symbol, currency_confidence,
                        currency_needs_review, detected_currency, detected_currency_symbol,
                        total, total_minor_units,
                        system_decision, final_decision, decision_source,
                        decision_reasons_json, decided_by, decided_at,
                        rules_version, spot_check, checked_at,
                        duplicate_of, duplicate_decision, duplicate_status,
                        status, result_json, created_at
                    )
                    VALUES (
                        %s, %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s, %s,
                        %s, %s, %s,
                        %s, %s, NOW(),
                        %s, %s, NOW(),
                        %s, %s, %s,
                        'COMPLETED', %s::jsonb, NOW()
                    )
                    RETURNING *
                    """,
                    (
                        upload_data["receipt_id"],
                        user_id,
                        user_id,
                        upload_data["original_filename"],
                        upload_data["stored_filename"],
                        upload_data["file_type"],
                        int(upload_data["file_size"]),
                        upload_data["sha256"],
                        upload_data.get("visual_dhash"),
                        fields["merchant"],
                        fields["receipt_number"],
                        fields["receipt_date"],
                        fields["currency"],
                        fields["currency_symbol"],
                        fields["currency_confidence"],
                        fields["currency_needs_review"],
                        fields["detected_currency"],
                        fields["detected_currency_symbol"],
                        fields["total"],
                        fields["total_minor_units"],
                        fields["sys_dec"],
                        fields["fin_dec"],
                        fields["dec_src"],
                        fields["dec_reasons_json"],
                        fields["dec_by"],
                        fields["rules_ver"],
                        fields["spot_chk"],
                        fields["dup_of"],
                        fields["dup_dec"],
                        fields["dup_stat"],
                        result_json_str,
                    ),
                )
                row = cur.fetchone()

            write_audit_entry(
                connection,
                receipt_id=upload_data["receipt_id"],
                owner_uid=user_id,
                actor=user_id,
                action="UPLOADED",
                file_hash_sha256=upload_data.get("sha256"),
                perceptual_hash=upload_data.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=[],
            )
            if fields["has_decision"]:
                risk_score = (result_copy.get("risk") or {}).get("score")
                reason_codes = _extract_reason_codes(
                    fields["dec_reasons"],
                    (result_copy.get("risk") or {}).get("breakdown"),
                )
                write_audit_entry(
                    connection,
                    receipt_id=upload_data["receipt_id"],
                    owner_uid=user_id,
                    actor="system",
                    action="DECISION_AUTO",
                    decision=fields["fin_dec"] or fields["sys_dec"],
                    decision_source="AUTO",
                    risk_score=risk_score,
                    amount=fields["total"],
                    currency=fields["currency"],
                    merchant_name=fields["merchant"],
                    file_hash_sha256=upload_data.get("sha256"),
                    perceptual_hash=upload_data.get("visual_dhash"),
                    perceptual_hash_algo=config.PHASH_ALGORITHM,
                    reason_codes=reason_codes,
                )

        return _row_to_record(row, connection)


def update_receipt_result(
    receipt_id: str,
    user_id: str,
    result: dict,
    status: str = "COMPLETED",
):
    """Save completed extraction/verification/decision state and write DECISION_AUTO audit entry."""
    fields = _extract_result_persistence_fields(result)
    result_json = json.dumps(result, default=str)
    explicit_chk = _parse_ts(result.get("checked_at"))
    explicit_dec = _parse_ts(result.get("decided_at"))

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                if fields["has_decision"]:
                    cur.execute(
                        """
                        UPDATE receipts
                        SET merchant = %s, receipt_number = %s, receipt_date = %s,
                            currency = %s, currency_symbol = %s, currency_confidence = %s,
                            currency_needs_review = %s, detected_currency = %s,
                            detected_currency_symbol = %s, total = %s, total_minor_units = %s,
                            system_decision = %s, final_decision = %s, decision_source = %s,
                            decision_reasons_json = %s, decided_by = %s,
                            decided_at = COALESCE(%s, NOW()),
                            rules_version = %s, spot_check = %s,
                            checked_at = COALESCE(checked_at, %s, NOW()),
                            duplicate_of = COALESCE(duplicate_of, %s),
                            duplicate_decision = COALESCE(duplicate_decision, %s),
                            duplicate_status = COALESCE(duplicate_status, %s),
                            status = %s, result_json = %s::jsonb
                        WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s
                        RETURNING sha256, visual_dhash
                        """,
                        (
                            fields["merchant"],
                            fields["receipt_number"],
                            fields["receipt_date"],
                            fields["currency"],
                            fields["currency_symbol"],
                            fields["currency_confidence"],
                            fields["currency_needs_review"],
                            fields["detected_currency"],
                            fields["detected_currency_symbol"],
                            fields["total"],
                            fields["total_minor_units"],
                            fields["sys_dec"],
                            fields["fin_dec"],
                            fields["dec_src"],
                            fields["dec_reasons_json"],
                            fields["dec_by"],
                            explicit_dec,
                            fields["rules_ver"],
                            fields["spot_chk"],
                            explicit_chk,
                            fields["dup_of"],
                            fields["dup_dec"],
                            fields["dup_stat"],
                            status,
                            result_json,
                            receipt_id,
                            user_id,
                        ),
                    )
                    updated_meta = cur.fetchone()
                    if status == "COMPLETED":
                        risk_score = (result.get("risk") or {}).get("score")
                        reason_codes = _extract_reason_codes(
                            fields["dec_reasons"],
                            (result.get("risk") or {}).get("breakdown"),
                        )
                        write_audit_entry(
                            connection,
                            receipt_id=receipt_id,
                            owner_uid=user_id,
                            actor="system",
                            action="DECISION_AUTO",
                            decision=fields["fin_dec"] or fields["sys_dec"],
                            decision_source="AUTO",
                            risk_score=risk_score,
                            amount=fields["total"],
                            currency=fields["currency"],
                            merchant_name=fields["merchant"],
                            file_hash_sha256=(updated_meta or {}).get("sha256"),
                            perceptual_hash=(updated_meta or {}).get("visual_dhash"),
                            perceptual_hash_algo=config.PHASH_ALGORITHM,
                            reason_codes=reason_codes,
                        )
                else:
                    cur.execute(
                        """
                        UPDATE receipts
                        SET merchant = %s, receipt_number = %s, receipt_date = %s,
                            currency = %s, currency_symbol = %s, currency_confidence = %s,
                            currency_needs_review = %s, detected_currency = %s,
                            detected_currency_symbol = %s, total = %s, total_minor_units = %s,
                            checked_at = COALESCE(checked_at, %s, NOW()),
                            status = %s, result_json = %s::jsonb
                        WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s
                        """,
                        (
                            fields["merchant"],
                            fields["receipt_number"],
                            fields["receipt_date"],
                            fields["currency"],
                            fields["currency_symbol"],
                            fields["currency_confidence"],
                            fields["currency_needs_review"],
                            fields["detected_currency"],
                            fields["detected_currency_symbol"],
                            fields["total"],
                            fields["total_minor_units"],
                            explicit_chk,
                            status,
                            result_json,
                            receipt_id,
                            user_id,
                        ),
                    )


def get_dismissed_match_ids(
    receipt_id: str,
    user_id: str,
    connection=None,
) -> set[str]:
    if not receipt_id or not user_id:
        return set()
    if connection is not None:
        with connection.cursor() as cur:
            cur.execute(
                """
                SELECT matched_receipt_id
                FROM duplicate_dismissals
                WHERE COALESCE(owner_uid, user_id) = %s AND receipt_id = %s
                """,
                (user_id, receipt_id),
            )
            return {row["matched_receipt_id"] for row in cur.fetchall()}

    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT matched_receipt_id
                FROM duplicate_dismissals
                WHERE COALESCE(owner_uid, user_id) = %s AND receipt_id = %s
                """,
                (user_id, receipt_id),
            )
            return {row["matched_receipt_id"] for row in cur.fetchall()}


def _format_match_summary_from_row(
    row: dict | None,
    matched_id: str,
    *,
    fallback_entry: dict | None = None,
    audit_row: dict | None = None,
) -> tuple[dict, str | None, bool, bool]:
    if row is None:
        fb = fallback_entry if isinstance(fallback_entry, dict) else {}
        aud = audit_row if isinstance(audit_row, dict) else {}
        perm_deleted_at = _format_utc_z(aud.get("created_at")) or fb.get("deleted_at")
        return (
            {
                "merchant": aud.get("merchant_name") or fb.get("merchant_name"),
                "date": None,
                "total": aud.get("amount") if aud.get("amount") is not None else fb.get("amount"),
                "currency": aud.get("currency") or fb.get("currency"),
                "currency_symbol": None,
                "invoice_number": None,
                "uploaded_at": None,
                "deleted": False,
                "permanently_deleted": True,
                "deleted_at": perm_deleted_at,
                "days_left": None,
                "image_url": None,
            },
            perm_deleted_at,
            False,
            True,
        )

    rec_dict = dict(row)
    parsed_res = _parse_json_value(rec_dict.get("result_json"), {})
    rec_block = parsed_res.get("receipt") or {}
    curr = rec_dict.get("currency") if rec_dict.get("currency") is not None else rec_block.get("currency")
    code, valid = validate_currency_code(curr)
    if not valid:
        code = None
    symbol = (
        rec_dict.get("currency_symbol")
        if rec_dict.get("currency_symbol") is not None
        else rec_block.get("currency_symbol")
    )
    is_deleted = bool(rec_dict.get("deleted_at") is not None)
    file_missing = bool(rec_dict.get("file_missing"))
    uploaded_str = _format_utc_z(rec_dict.get("created_at"))

    return (
        {
            "merchant": rec_dict.get("merchant") or rec_block.get("merchant"),
            "date": rec_dict.get("receipt_date") or rec_block.get("date"),
            "total": rec_dict.get("total") if rec_dict.get("total") is not None else rec_block.get("total"),
            "currency": code,
            "currency_symbol": symbol,
            "invoice_number": rec_dict.get("receipt_number") or rec_block.get("invoice_number"),
            "uploaded_at": uploaded_str,
            "deleted": is_deleted,
            "permanently_deleted": False,
            "deleted_at": _format_utc_z(rec_dict.get("deleted_at")) if is_deleted else None,
            "days_left": _compute_days_left(rec_dict.get("purge_after")) if is_deleted else None,
            "image_url": None if (is_deleted or file_missing) else f"/api/receipts/{matched_id}/file",
        },
        uploaded_str,
        is_deleted,
        False,
    )


def _fetch_match_summary(
    connection,
    matched_id: str,
    user_id: str,
    rows_by_id: dict[str, dict] | None = None,
    fallback_entry: dict | None = None,
) -> tuple[dict, str | None, bool, bool]:
    if rows_by_id is not None and matched_id in rows_by_id:
        return _format_match_summary_from_row(
            rows_by_id[matched_id], matched_id, fallback_entry=fallback_entry
        )

    with connection.cursor() as cur:
        cur.execute(
            """
            SELECT receipt_id, merchant, receipt_number, receipt_date, currency,
                   currency_symbol, total, created_at, deleted_at, purge_after,
                   file_missing, result_json
            FROM receipts
            WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s
            """,
            (matched_id, user_id),
        )
        row = cur.fetchone()
        audit_row = None
        if row is None and not (
            isinstance(fallback_entry, dict)
            and fallback_entry.get("deleted_at")
            and fallback_entry.get("merchant_name")
        ):
            cur.execute(
                """
                SELECT merchant_name, amount, currency, created_at
                FROM audit_log
                WHERE receipt_id = %s AND owner_uid = %s
                  AND action IN ('PERMANENTLY_DELETED', 'PURGED')
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                """,
                (matched_id, user_id),
            )
            audit_row = cur.fetchone()

    return _format_match_summary_from_row(
        row, matched_id, fallback_entry=fallback_entry, audit_row=audit_row
    )


def _normalize_similarity(raw_similarity, match_type: str) -> float:
    if raw_similarity is not None:
        try:
            val = float(raw_similarity)
            if val > 1.0:
                val = val / 100.0
            return round(max(0.0, min(1.0, val)), 4)
        except (TypeError, ValueError):
            pass
    if match_type in {"exact_file", "same_transaction"}:
        return 1.0
    return 0.0


def _build_duplicate_contract(
    result: dict,
    record: dict,
    connection,
    *,
    dismissed_by_receipt: dict[str, set[str]] | None = None,
    rows_by_id: dict[str, dict] | None = None,
) -> dict:
    user_id = record.get("owner_uid") or record.get("user_id")
    receipt_id = record.get("receipt_id")
    decision = record.get("duplicate_decision")
    original_id = record.get("duplicate_of")
    ver_dup = (result.get("verification") or {}).get("duplicate") or {}
    if dismissed_by_receipt is not None:
        dismissed_ids = dismissed_by_receipt.get(receipt_id, set())
    else:
        dismissed_ids = get_dismissed_match_ids(receipt_id, user_id, connection=connection)

    raw_candidates: list[dict] = []

    if decision != "not_duplicate":
        for match_type, key in (
            ("exact_file", "exact_file"),
            ("exact_file", "exact_file_history"),
            ("same_transaction", "transaction"),
            ("visual", "visual_similarity"),
        ):
            entry = ver_dup.get(key)
            if not isinstance(entry, dict):
                continue
            if entry.get("status") not in {"MATCH", "POTENTIAL_MATCH"}:
                continue
            matched_id = entry.get("matched_receipt_id")
            if not matched_id or matched_id in dismissed_ids:
                continue
            raw_candidates.append({
                "matched_receipt_id": matched_id,
                "match_type": match_type,
                "similarity": _normalize_similarity(entry.get("similarity"), match_type),
                "fallback_entry": entry,
            })

        if decision == "duplicate" and original_id:
            if not any(c["matched_receipt_id"] == original_id for c in raw_candidates):
                raw_candidates.append({
                    "matched_receipt_id": original_id,
                    "match_type": "exact_file",
                    "similarity": 1.0,
                    "fallback_entry": ver_dup.get("exact_file") or ver_dup.get("exact_file_history"),
                })

    matches = []
    seen_pairs: set[tuple[str, str]] = set()
    for cand in raw_candidates:
        m_id = cand["matched_receipt_id"]
        m_type = cand["match_type"]
        if (m_id, m_type) in seen_pairs:
            continue
        seen_pairs.add((m_id, m_type))
        fb_entry = cand.get("fallback_entry")
        summary, created_at, is_deleted, is_perm_deleted = _fetch_match_summary(
            connection,
            m_id,
            user_id,
            rows_by_id=rows_by_id,
            fallback_entry=fb_entry,
        )
        matches.append({
            "matched_receipt_id": m_id,
            "matched_receipt_deleted": is_deleted,
            "permanently_deleted": is_perm_deleted,
            "deleted_at": summary.get("deleted_at"),
            "match_type": m_type,
            "similarity": cand["similarity"],
            "matched_at": created_at,
            "summary": summary,
        })

    matches.sort(key=lambda m: (m.get("matched_at") or "9999"))

    if decision == "duplicate":
        dup_status = "duplicate"
    elif decision == "not_duplicate":
        dup_status = "not_duplicate"
    elif matches:
        dup_status = "unresolved"
    else:
        dup_status = "clear"

    return {
        "status": dup_status,
        "decision": decision,
        "original_id": original_id,
        "note": record.get("duplicate_note"),
        "decided_by": record.get("duplicate_decided_by"),
        "decided_at": _format_utc_z(record.get("duplicate_decided_at")),
        "matches": matches,
    }


def _hydrate_receipt_record(
    result: dict,
    record: dict,
    connection,
    *,
    dismissed_by_receipt: dict[str, set[str]] | None = None,
    rows_by_id: dict[str, dict] | None = None,
) -> dict:
    hydrated = {**result}
    rec = dict(hydrated.get("receipt") or {})
    curr = record.get("currency") if record.get("currency") is not None else rec.get("currency")
    code, is_valid = validate_currency_code(curr)
    if not is_valid:
        code = None

    needs_review = bool(
        record.get("currency_needs_review")
        or rec.get("currency_needs_review")
        or not is_valid
        or code is None
    )

    rec["currency"] = code
    rec["currency_symbol"] = (
        record.get("currency_symbol")
        if record.get("currency_symbol") is not None
        else rec.get("currency_symbol")
    )
    rec["currency_needs_review"] = needs_review
    if rec.get("currency_confidence") is None:
        rec["currency_confidence"] = record.get("currency_confidence") or (
            "none" if code is None else None
        )
    if record.get("currency_confirmed_by") is not None:
        rec.setdefault("detected_currency", record.get("detected_currency"))
        rec.setdefault("detected_currency_symbol", record.get("detected_currency_symbol"))
        rec["currency_confirmed_by"] = record.get("currency_confirmed_by")
        rec["currency_confirmed_at"] = _format_utc_z(record.get("currency_confirmed_at"))

    rec["duplicate"] = _build_duplicate_contract(
        hydrated,
        record,
        connection,
        dismissed_by_receipt=dismissed_by_receipt,
        rows_by_id=rows_by_id,
    )
    hydrated["receipt"] = rec

    parsed_reasons = _parse_json_value(record.get("decision_reasons_json"), None)
    if not isinstance(parsed_reasons, list):
        parsed_reasons = None

    system_decision = record.get("system_decision")
    final_decision = record.get("final_decision")
    decision_source = record.get("decision_source")
    decided_by = record.get("decided_by")
    decided_at = record.get("decided_at")
    rules_version = record.get("rules_version") or config.RULES_VERSION
    spot_check = bool(record.get("spot_check"))
    duplicate_of = record.get("duplicate_of")

    if system_decision is None or final_decision is None or parsed_reasons is None:
        ver_block = hydrated.get("verification") or {}
        dup_for_eval = ver_block.get("duplicate") or hydrated.get("duplicate") or {}
        eval_out = evaluate_system_decision(
            verification=ver_block,
            duplicates=dup_for_eval,
            tampering_analysis=hydrated.get("tampering_analysis"),
            receipt=rec,
            risk=hydrated.get("risk"),
            shadow_mode=config.SHADOW_MODE,
            spot_check_percent=0.0,
        )
        if system_decision is None:
            system_decision = eval_out["system_decision"]
        if parsed_reasons is None:
            parsed_reasons = eval_out["decision_reasons"]
        if final_decision is None:
            if record.get("duplicate_decision") == "duplicate" or duplicate_of:
                final_decision = "rejected"
                decision_source = "user"
                decided_by = decided_by or record.get("duplicate_decided_by") or "user"
                decided_at = decided_at or record.get("duplicate_decided_at")
            elif record.get("review_status") == "approved":
                final_decision = "passed"
                decision_source = "user"
                decided_by = decided_by or record.get("reviewed_by") or "user"
                decided_at = decided_at or record.get("reviewed_at")
            elif record.get("review_status") == "rejected":
                final_decision = "rejected"
                decision_source = "user"
                decided_by = decided_by or record.get("reviewed_by") or "user"
                decided_at = decided_at or record.get("reviewed_at")
            else:
                final_decision = eval_out["final_decision"]
                decision_source = decision_source or "system"
                decided_by = decided_by or "system"
                decided_at = decided_at or record.get("created_at")

    if not decision_source:
        decision_source = "system"
    if not decided_by:
        decided_by = "system" if decision_source == "system" else "user"

    decision_fields = {
        "system_decision": system_decision,
        "final_decision": final_decision,
        "decision_source": decision_source,
        "decision_reasons": parsed_reasons or [],
        "decided_by": decided_by,
        "decided_at": _format_utc_z(decided_at),
        "decision_note": record.get("decision_note") or record.get("review_note"),
        "rules_version": rules_version,
        "duplicate_of": duplicate_of,
        "spot_check": spot_check,
        "shadow_mode": config.SHADOW_MODE,
        "payout_status": record.get("payout_status"),
        "paid_by": record.get("paid_by"),
        "paid_at": _format_utc_z(record.get("paid_at")),
    }
    raw_rec_date = record.get("receipt_date") if record.get("receipt_date") is not None else rec.get("date")
    norm_rec_date, rec_date_valid, raw_rec_date_text = _normalize_receipt_date_info(
        raw_rec_date,
        hydrated.get("verification"),
    )
    checked_at_utc = _format_utc_z(
        record.get("checked_at") or hydrated.get("checked_at") or record.get("created_at")
    )
    reviewed_at_utc = _format_utc_z(record.get("reviewed_at"))
    reviewed_by_val = record.get("reviewed_by")
    if record.get("review_status") in {"approved", "rejected"} and reviewed_at_utc is None:
        reviewed_at_utc = _format_utc_z(decided_at)
        reviewed_by_val = reviewed_by_val or decided_by

    date_contract = {
        "receipt_date": norm_rec_date,
        "receipt_date_valid": rec_date_valid,
        "raw_receipt_date": raw_rec_date_text,
        "checked_at": checked_at_utc,
        "reviewed_at": reviewed_at_utc,
        "reviewed_by": reviewed_by_val,
    }

    deleted_at_utc = _format_utc_z(record.get("deleted_at"))
    purge_after_utc = _format_utc_z(record.get("purge_after"))
    trash_fields = {
        "deleted_at": deleted_at_utc,
        "deleted_by": record.get("deleted_by"),
        "purge_after": purge_after_utc,
        "days_left": _compute_days_left(record.get("purge_after")) if deleted_at_utc else None,
        "file_missing": bool(record.get("file_missing")),
    }

    rec.update({
        k: decision_fields[k]
        for k in (
            "system_decision",
            "final_decision",
            "decision_source",
            "decision_reasons",
            "decided_by",
            "decided_at",
            "rules_version",
            "duplicate_of",
            "spot_check",
            "shadow_mode",
        )
    })
    rec.update(date_contract)
    hydrated.update(decision_fields)
    hydrated.update(date_contract)
    hydrated.update(trash_fields)
    hydrated["receipt"] = rec
    return hydrated


def _row_to_record(row: dict, connection) -> dict:
    receipt = dict(row)
    raw_res = receipt.pop("result_json", None)
    parsed_res = _parse_json_value(raw_res, None)
    receipt["owner_uid"] = receipt.get("owner_uid") or receipt.get("user_id")
    receipt["created_at"] = _format_utc_z(receipt.get("created_at"))
    receipt["checked_at"] = _format_utc_z(receipt.get("checked_at"))
    receipt["reviewed_at"] = _format_utc_z(receipt.get("reviewed_at"))
    receipt["decided_at"] = _format_utc_z(receipt.get("decided_at"))
    receipt["duplicate_decided_at"] = _format_utc_z(receipt.get("duplicate_decided_at"))
    receipt["currency_confirmed_at"] = _format_utc_z(receipt.get("currency_confirmed_at"))
    receipt["paid_at"] = _format_utc_z(receipt.get("paid_at"))
    receipt["deleted_at"] = _format_utc_z(receipt.get("deleted_at"))
    receipt["purge_after"] = _format_utc_z(receipt.get("purge_after"))
    receipt["result"] = (
        _hydrate_receipt_record(parsed_res, receipt, connection)
        if parsed_res is not None
        else None
    )
    return receipt


def get_receipt_by_id(receipt_id: str) -> dict | None:
    """Fetch receipt record by ID regardless of owner or deleted state (for explicit 403/404 checks)."""
    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute("SELECT * FROM receipts WHERE receipt_id = %s", (receipt_id,))
            row = cur.fetchone()
        if row is None:
            return None
        return _row_to_record(row, connection)


def get_receipt(receipt_id: str, user_id: str, *, include_deleted: bool = False) -> dict | None:
    """Fetch receipt owned by user_id (excludes soft-deleted receipts unless include_deleted=True)."""
    deleted_clause = "" if include_deleted else "AND deleted_at IS NULL"
    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                f"""
                SELECT *
                FROM receipts
                WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s {deleted_clause}
                """,
                (receipt_id, user_id),
            )
            row = cur.fetchone()
        if row is None:
            return None
        return _row_to_record(row, connection)


def update_receipt_review(
    receipt_id: str,
    user_id: str,
    review_status: str | None,
    reviewed_by: str | None,
    reviewed_at: str | None,
    review_note: str | None,
):
    """Persist human review decision on an active receipt without altering risk score."""
    rev_dt = _parse_ts(reviewed_at)
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    UPDATE receipts
                    SET review_status = %s, reviewed_by = %s, reviewed_at = %s, review_note = %s
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    """,
                    (review_status, reviewed_by, rev_dt, review_note, receipt_id, user_id),
                )
    return get_receipt(receipt_id, user_id)


def update_receipt_duplicate_decision(
    receipt_id: str,
    user_id: str,
    *,
    duplicate_status: str,
    duplicate_decision: str,
    duplicate_of: str | None,
    duplicate_note: str | None,
    duplicate_decided_by: str,
    duplicate_decided_at: str,
    snapshot: dict | None,
    dismissed_ids: list[str] | None,
    updated_result: dict,
    final_decision: str | None = None,
    decision_source: str | None = None,
    decision_reasons: list[dict] | None = None,
):
    """Persist duplicate resolution decision, dismissals, snapshot, risk, and audit entry."""
    result_json = json.dumps(updated_result, default=str)
    snapshot_json = json.dumps(snapshot, default=str) if snapshot is not None else None
    reasons_json = json.dumps(decision_reasons, default=str) if decision_reasons is not None else None
    decided_dt = _parse_ts(duplicate_decided_at) or datetime.now(timezone.utc)

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                if duplicate_decision == "not_duplicate" and dismissed_ids:
                    for matched_id in dismissed_ids:
                        if not matched_id:
                            continue
                        for src, tgt in ((receipt_id, matched_id), (matched_id, receipt_id)):
                            cur.execute(
                                """
                                INSERT INTO duplicate_dismissals (
                                    owner_uid, user_id, receipt_id, matched_receipt_id, note, decided_by, decided_at
                                )
                                VALUES (%s, %s, %s, %s, %s, %s, %s)
                                ON CONFLICT (owner_uid, receipt_id, matched_receipt_id)
                                DO UPDATE SET note = EXCLUDED.note,
                                              decided_by = EXCLUDED.decided_by,
                                              decided_at = EXCLUDED.decided_at
                                """,
                                (user_id, user_id, src, tgt, duplicate_note, duplicate_decided_by, decided_dt),
                            )
                else:
                    cur.execute(
                        """
                        DELETE FROM duplicate_dismissals
                        WHERE COALESCE(owner_uid, user_id) = %s AND (receipt_id = %s OR matched_receipt_id = %s)
                        """,
                        (user_id, receipt_id, receipt_id),
                    )

                cur.execute(
                    """
                    UPDATE receipts
                    SET duplicate_status = %s,
                        duplicate_decision = %s,
                        duplicate_of = %s,
                        duplicate_note = %s,
                        duplicate_decided_by = %s,
                        duplicate_decided_at = %s,
                        duplicate_snapshot_json = COALESCE(duplicate_snapshot_json, %s),
                        final_decision = COALESCE(%s, final_decision),
                        decision_source = COALESCE(%s, decision_source),
                        decided_by = CASE WHEN %s::text IS NOT NULL THEN %s::text ELSE decided_by END,
                        decided_at = CASE WHEN %s::text IS NOT NULL THEN %s::timestamptz ELSE decided_at END,
                        decision_reasons_json = COALESCE(%s, decision_reasons_json),
                        result_json = %s::jsonb
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    RETURNING total, currency, merchant, sha256, visual_dhash, final_decision
                    """,
                    (
                        duplicate_status,
                        duplicate_decision,
                        duplicate_of,
                        duplicate_note,
                        duplicate_decided_by,
                        decided_dt,
                        snapshot_json,
                        final_decision,
                        decision_source,
                        final_decision,
                        duplicate_decided_by,
                        final_decision,
                        decided_dt,
                        reasons_json,
                        result_json,
                        receipt_id,
                        user_id,
                    ),
                )
                row_meta = cur.fetchone() or {}
            risk_score = (updated_result.get("risk") or {}).get("score")
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="DECISION_MANUAL",
                decision=final_decision or row_meta.get("final_decision"),
                decision_source="MANUAL",
                risk_score=risk_score,
                amount=row_meta.get("total"),
                currency=row_meta.get("currency"),
                merchant_name=row_meta.get("merchant"),
                file_hash_sha256=row_meta.get("sha256"),
                perceptual_hash=row_meta.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(decision_reasons),
            )
    return get_receipt(receipt_id, user_id)


def clear_receipt_duplicate_decision(
    receipt_id: str,
    user_id: str,
    *,
    restored_result: dict,
    restored_status: str,
    restored_final_decision: str | None = None,
    restored_decision_source: str | None = None,
    restored_decided_by: str | None = None,
    restored_decided_at: str | None = None,
    restored_duplicate_of: str | None = None,
    restored_decision_reasons: list[dict] | None = None,
):
    """Undo duplicate resolution decision, remove dismissals, restore prior checks & audit entry."""
    result_json = json.dumps(restored_result, default=str)
    reasons_json = (
        json.dumps(restored_decision_reasons, default=str)
        if restored_decision_reasons is not None
        else None
    )
    restored_dt = _parse_ts(restored_decided_at)

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    DELETE FROM duplicate_dismissals
                    WHERE COALESCE(owner_uid, user_id) = %s AND (receipt_id = %s OR matched_receipt_id = %s)
                    """,
                    (user_id, receipt_id, receipt_id),
                )
                cur.execute(
                    """
                    UPDATE receipts
                    SET duplicate_status = %s,
                        duplicate_decision = NULL,
                        duplicate_of = %s,
                        duplicate_note = NULL,
                        duplicate_decided_by = NULL,
                        duplicate_decided_at = NULL,
                        duplicate_snapshot_json = NULL,
                        final_decision = COALESCE(%s, final_decision),
                        decision_source = COALESCE(%s, decision_source),
                        decided_by = CASE WHEN %s::text IS NOT NULL THEN %s::text ELSE decided_by END,
                        decided_at = CASE WHEN %s::text IS NOT NULL THEN %s::timestamptz ELSE decided_at END,
                        decision_reasons_json = COALESCE(%s, decision_reasons_json),
                        result_json = %s::jsonb
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    RETURNING total, currency, merchant, sha256, visual_dhash, final_decision, decision_source
                    """,
                    (
                        restored_status,
                        restored_duplicate_of,
                        restored_final_decision,
                        restored_decision_source,
                        restored_final_decision,
                        restored_decided_by,
                        restored_final_decision,
                        restored_dt,
                        reasons_json,
                        result_json,
                        receipt_id,
                        user_id,
                    ),
                )
                row_meta = cur.fetchone() or {}
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="REOPENED",
                decision=restored_final_decision or row_meta.get("final_decision"),
                decision_source=restored_decision_source or row_meta.get("decision_source"),
                risk_score=(restored_result.get("risk") or {}).get("score"),
                amount=row_meta.get("total"),
                currency=row_meta.get("currency"),
                merchant_name=row_meta.get("merchant"),
                file_hash_sha256=row_meta.get("sha256"),
                perceptual_hash=row_meta.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(restored_decision_reasons),
            )
    return get_receipt(receipt_id, user_id)


def update_receipt_manual_decision(
    receipt_id: str,
    user_id: str,
    *,
    final_decision: str,
    decided_by: str,
    decided_at: str | None = None,
    note: str | None,
    snapshot: dict,
    spot_check: bool | None = None,
    clear_duplicate_link: bool = False,
):
    """Persist a human decision/reopen using DB NOW() while preserving system_decision and writing audit_log."""
    snapshot_json = json.dumps(snapshot, default=str)
    review_status = (
        "approved"
        if final_decision == "passed"
        else "rejected"
        if final_decision == "rejected"
        else None
    )
    audit_action = "REOPENED" if final_decision == "needs_review" else "DECISION_MANUAL"

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                spot_sql = ", spot_check = %s" if spot_check is not None else ""
                dup_sql = (
                    ", duplicate_of = NULL, duplicate_decision = NULL, duplicate_status = 'clear'"
                    if clear_duplicate_link
                    else ""
                )
                params: list[Any] = [
                    final_decision,
                    "user",
                    decided_by,
                    note,
                    review_status,
                    decided_by if review_status else None,
                    review_status,
                    note,
                    snapshot_json,
                ]
                if spot_check is not None:
                    params.append(bool(spot_check))
                params.extend([receipt_id, user_id])
                cur.execute(
                    f"""
                    UPDATE receipts
                    SET final_decision = %s,
                        decision_source = %s,
                        decided_by = %s,
                        decided_at = NOW(),
                        decision_note = %s,
                        review_status = %s,
                        reviewed_by = %s,
                        reviewed_at = CASE WHEN %s::text IS NOT NULL THEN NOW() ELSE NULL END,
                        review_note = %s,
                        decision_snapshot_json = COALESCE(decision_snapshot_json, %s)
                        {spot_sql}
                        {dup_sql}
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    RETURNING total, currency, merchant, sha256, visual_dhash, decision_reasons_json, result_json
                    """,
                    tuple(params),
                )
                row_meta = cur.fetchone() or {}
            res_obj = _parse_json_value(row_meta.get("result_json"), {})
            reasons_obj = _parse_json_value(row_meta.get("decision_reasons_json"), [])
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action=audit_action,
                decision=final_decision,
                decision_source="MANUAL",
                risk_score=(res_obj.get("risk") or {}).get("score"),
                amount=row_meta.get("total"),
                currency=row_meta.get("currency"),
                merchant_name=row_meta.get("merchant"),
                file_hash_sha256=row_meta.get("sha256"),
                perceptual_hash=row_meta.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(reasons_obj),
            )
    return get_receipt(receipt_id, user_id)


def undo_receipt_manual_decision(receipt_id: str, user_id: str):
    """Restore decision workflow fields back to pre-override state and write REOPENED audit entry."""
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    SELECT system_decision, decided_at, created_at, decision_snapshot_json,
                           total, currency, merchant, sha256, visual_dhash, decision_reasons_json, result_json
                    FROM receipts
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    """,
                    (receipt_id, user_id),
                )
                row = cur.fetchone()
                if row is None:
                    return None

                snap = _parse_json_value(row.get("decision_snapshot_json"), None)
                if isinstance(snap, dict):
                    restored_final = snap.get("final_decision")
                    restored_source = snap.get("decision_source") or "system"
                    restored_by = snap.get("decided_by") or "system"
                    restored_at = _parse_ts(snap.get("decided_at")) or _parse_ts(row["created_at"])
                    restored_note = snap.get("decision_note")
                    restored_spot = bool(snap.get("spot_check"))
                    restored_rev = snap.get("review_status")
                    restored_rev_by = snap.get("reviewed_by")
                    restored_rev_at = _parse_ts(snap.get("reviewed_at"))
                    restored_rev_note = snap.get("review_note")
                    restored_dup_of = snap.get("duplicate_of")
                    restored_dup_dec = snap.get("duplicate_decision")
                    restored_dup_stat = snap.get("duplicate_status")
                    cur.execute(
                        """
                        UPDATE receipts
                        SET final_decision = %s,
                            decision_source = %s,
                            decided_by = %s,
                            decided_at = %s,
                            decision_note = %s,
                            spot_check = %s,
                            review_status = %s,
                            reviewed_by = %s,
                            reviewed_at = %s,
                            review_note = %s,
                            duplicate_of = %s,
                            duplicate_decision = %s,
                            duplicate_status = %s,
                            decision_snapshot_json = NULL
                        WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                        """,
                        (
                            restored_final,
                            restored_source,
                            restored_by,
                            restored_at,
                            restored_note,
                            restored_spot,
                            restored_rev,
                            restored_rev_by,
                            restored_rev_at,
                            restored_rev_note,
                            restored_dup_of,
                            restored_dup_dec,
                            restored_dup_stat,
                            receipt_id,
                            user_id,
                        ),
                    )
                else:
                    sys_dec = row.get("system_decision") or "needs_review"
                    restored_final = "needs_review" if config.SHADOW_MODE else sys_dec
                    restored_source = "system"
                    cur.execute(
                        """
                        UPDATE receipts
                        SET final_decision = %s,
                            decision_source = 'system',
                            decided_by = 'system',
                            decided_at = %s,
                            decision_note = NULL,
                            review_status = NULL,
                            reviewed_by = NULL,
                            reviewed_at = NULL,
                            review_note = NULL,
                            decision_snapshot_json = NULL
                        WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                        """,
                        (restored_final, _parse_ts(row["created_at"]), receipt_id, user_id),
                    )

            res_obj = _parse_json_value(row.get("result_json"), {})
            reasons_obj = _parse_json_value(row.get("decision_reasons_json"), [])
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="REOPENED",
                decision=restored_final,
                decision_source=restored_source,
                risk_score=(res_obj.get("risk") or {}).get("score"),
                amount=row.get("total"),
                currency=row.get("currency"),
                merchant_name=row.get("merchant"),
                file_hash_sha256=row.get("sha256"),
                perceptual_hash=row.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(reasons_obj),
            )
    return get_receipt(receipt_id, user_id)


def update_receipt_currency_and_result(
    receipt_id: str,
    user_id: str,
    *,
    currency: str,
    currency_symbol: str | None,
    confirmed_by: str,
    confirmed_at: str,
    updated_result: dict,
    final_decision: str,
    decision_source: str,
    decision_reasons: list[dict],
):
    """Persist human currency confirmation and updated verification/decision state."""
    result_json = json.dumps(updated_result, default=str)
    reasons_json = json.dumps(decision_reasons, default=str)
    confirmed_dt = _parse_ts(confirmed_at) or datetime.now(timezone.utc)
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    UPDATE receipts
                    SET currency = %s,
                        currency_symbol = COALESCE(%s, currency_symbol),
                        currency_confidence = 'confirmed',
                        currency_needs_review = FALSE,
                        currency_confirmed_by = %s,
                        currency_confirmed_at = %s,
                        final_decision = %s,
                        decision_source = %s,
                        decided_by = %s,
                        decided_at = %s,
                        decision_reasons_json = %s,
                        result_json = %s::jsonb
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    RETURNING total, merchant, sha256, visual_dhash
                    """,
                    (
                        currency,
                        currency_symbol,
                        confirmed_by,
                        confirmed_dt,
                        final_decision,
                        decision_source,
                        confirmed_by,
                        confirmed_dt,
                        reasons_json,
                        result_json,
                        receipt_id,
                        user_id,
                    ),
                )
                row_meta = cur.fetchone() or {}
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="DECISION_MANUAL",
                decision=final_decision,
                decision_source="MANUAL",
                risk_score=(updated_result.get("risk") or {}).get("score"),
                amount=row_meta.get("total"),
                currency=currency,
                merchant_name=row_meta.get("merchant"),
                file_hash_sha256=row_meta.get("sha256"),
                perceptual_hash=row_meta.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(decision_reasons),
            )
    return get_receipt(receipt_id, user_id)


def mark_receipt_paid_out(
    receipt_id: str,
    user_id: str,
    *,
    paid_by: str,
    paid_at: str,
):
    paid_dt = _parse_ts(paid_at) or datetime.now(timezone.utc)
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    UPDATE receipts
                    SET payout_status = 'paid',
                        paid_by = %s,
                        paid_at = %s
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    """,
                    (paid_by, paid_dt, receipt_id, user_id),
                )
    return get_receipt(receipt_id, user_id)


def _parse_filter_bound(raw_val: datetime | str | None, *, is_end: bool = False) -> datetime | None:
    if not raw_val:
        return None
    if isinstance(raw_val, datetime):
        dt = raw_val if raw_val.tzinfo else raw_val.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    text = str(raw_val).strip()
    if not text:
        return None
    if len(text) == 10:
        try:
            d = dt_date.fromisoformat(text)
            if is_end:
                return datetime(d.year, d.month, d.day, 23, 59, 59, 999999, tzinfo=timezone.utc)
            return datetime(d.year, d.month, d.day, 0, 0, 0, 0, tzinfo=timezone.utc)
        except ValueError:
            return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


_NON_FLAG_REASON_KEYS = {"clean_pass", "shadow_mode"}

_FLAG_REASON_LABELS = {
    "exact_duplicate": "Exact duplicate file",
    "PREVIOUSLY_DELETED_DUPLICATE": "Previously deleted duplicate",
    "duplicate_of": "Confirmed duplicate",
    "transaction_duplicate": "Duplicate transaction",
    "same_transaction_duplicate": "Duplicate transaction",
    "visual_duplicate": "Visually similar receipt",
    "arithmetic_mismatch": "Totals mismatch",
    "totals_unverified": "Totals could not be verified",
    "line_items_mismatch": "Line items mismatch",
    "missing_required_fields": "Missing required fields",
    "invalid_date": "Invalid or missing date",
    "partial_date": "Receipt date unclear",
    "unconfirmed_currency": "Unconfirmed currency",
    "low_confidence": "Low OCR confidence",
    "low_confidence_required": "Low-confidence required fields",
    "visual_anomaly": "Visual tampering indicators",
    "suspicious_regions": "Suspicious image regions",
    "spot_check": "Quality spot-check",
}


def _extract_item_flag_reasons(item: dict) -> list[dict]:
    entries: list[dict] = []
    seen: set[str] = set()
    dup_block = (item.get("receipt") or {}).get("duplicate") or {}
    dup_status = dup_block.get("status") or item.get("duplicate_status")

    for r in item.get("decision_reasons") or []:
        if not isinstance(r, dict):
            continue
        key = str(r.get("key") or "").strip()
        if not key or key in _NON_FLAG_REASON_KEYS or key in seen:
            continue
        seen.add(key)
        entries.append({
            "reason_key": key,
            "label": _FLAG_REASON_LABELS.get(key) or key.replace("_", " ").capitalize(),
            "reason": str(r.get("reason") or ""),
            "points": int(r.get("points") or 0),
        })

    if not entries:
        for b in (item.get("risk") or {}).get("breakdown") or []:
            if not isinstance(b, dict):
                continue
            key = str(b.get("key") or "").strip()
            if not key or key in _NON_FLAG_REASON_KEYS or key in seen:
                continue
            seen.add(key)
            entries.append({
                "reason_key": key,
                "label": _FLAG_REASON_LABELS.get(key) or key.replace("_", " ").capitalize(),
                "reason": str(b.get("reason") or ""),
                "points": int(b.get("points") or 0),
            })

    if item.get("currency_needs_review") and "unconfirmed_currency" not in seen:
        seen.add("unconfirmed_currency")
        entries.append({
            "reason_key": "unconfirmed_currency",
            "label": _FLAG_REASON_LABELS["unconfirmed_currency"],
            "reason": "Currency needs confirmation.",
            "points": 0,
        })

    if item.get("spot_check") and "spot_check" not in seen:
        seen.add("spot_check")
        entries.append({
            "reason_key": "spot_check",
            "label": _FLAG_REASON_LABELS["spot_check"],
            "reason": "Selected for quality spot check.",
            "points": 0,
        })

    if dup_status == "unresolved" and not any(
        e["reason_key"] in {"exact_duplicate", "PREVIOUSLY_DELETED_DUPLICATE", "transaction_duplicate", "visual_duplicate"}
        for e in entries
    ):
        entries.append({
            "reason_key": "unresolved_duplicate",
            "label": "Unresolved duplicate",
            "reason": "Duplicate match requires resolution.",
            "points": 0,
        })

    return entries


def _is_confirmed_duplicate(item: dict) -> bool:
    dup_block = (item.get("receipt") or {}).get("duplicate") or {}
    dup_status = dup_block.get("status") or item.get("duplicate_status")
    return (
        item.get("duplicate_decision") == "duplicate"
        or bool(item.get("duplicate_of"))
        or dup_status == "duplicate"
    )


def _is_duplicate_tab_member(item: dict) -> bool:
    dup_block = (item.get("receipt") or {}).get("duplicate") or {}
    dup_status = dup_block.get("status") or item.get("duplicate_status")
    return _is_confirmed_duplicate(item) or dup_status == "unresolved"


def _matches_filters(
    item: dict,
    *,
    status: str | None = None,
    q: str | None = None,
    receipt_date_from: str | None = None,
    receipt_date_to: str | None = None,
    checked_from: str | None = None,
    checked_to: str | None = None,
    date_field: str = "checked_at",
    date_from: str | None = None,
    date_to: str | None = None,
    currency: str | None = None,
    amount_min: float | None = None,
    amount_max: float | None = None,
    decision_source: str | None = None,
    reviewer: str | None = None,
    flag_reason: str | None = None,
    apply_status: bool = True,
) -> bool:
    eff_rec_from = receipt_date_from
    eff_rec_to = receipt_date_to
    eff_chk_from = checked_from
    eff_chk_to = checked_to
    if date_from or date_to:
        if date_field == "receipt_date":
            eff_rec_from = eff_rec_from or date_from
            eff_rec_to = eff_rec_to or date_to
        else:
            eff_chk_from = eff_chk_from or date_from
            eff_chk_to = eff_chk_to or date_to

    if eff_rec_from or eff_rec_to:
        from_str = eff_rec_from.strip()[:10] if eff_rec_from and len(eff_rec_from.strip()) >= 10 else None
        to_str = eff_rec_to.strip()[:10] if eff_rec_to and len(eff_rec_to.strip()) >= 10 else None
        r_date = item.get("receipt_date") if item.get("receipt_date_valid") else None
        if not r_date:
            return False
        if from_str and r_date < from_str:
            return False
        if to_str and r_date > to_str:
            return False

    if eff_chk_from or eff_chk_to:
        from_dt = _parse_filter_bound(eff_chk_from, is_end=False)
        to_dt = _parse_filter_bound(eff_chk_to, is_end=True)
        chk = item.get("checked_at") or item.get("created_at")
        chk_dt = _parse_filter_bound(chk, is_end=False)
        if not isinstance(chk_dt, datetime):
            return False
        if isinstance(from_dt, datetime) and chk_dt < from_dt:
            return False
        if isinstance(to_dt, datetime) and chk_dt > to_dt:
            return False

    if q and q.strip():
        needle = q.strip().lower()
        haystack = " ".join(
            str(part or "")
            for part in (
                item.get("merchant"),
                item.get("invoice_number"),
                item.get("receipt_id"),
                (item.get("receipt") or {}).get("merchant"),
                (item.get("receipt") or {}).get("invoice_number"),
            )
        ).lower()
        if needle not in haystack:
            return False

    if currency and currency.strip():
        cur_filter = currency.strip().upper()
        item_cur = (item.get("currency") or "").upper()
        needs_rev = bool(item.get("currency_needs_review"))
        if cur_filter in {"UNCONFIRMED", "NONE"}:
            if not needs_rev and item_cur:
                return False
        elif item_cur != cur_filter:
            return False

    if amount_min is not None or amount_max is not None:
        raw_total = item.get("total")
        if raw_total is None:
            raw_total = (item.get("receipt") or {}).get("total")
        if raw_total is None:
            return False
        try:
            amt = float(raw_total)
        except (TypeError, ValueError):
            return False
        if amount_min is not None and amt < amount_min:
            return False
        if amount_max is not None and amt > amount_max:
            return False

    if decision_source and decision_source.strip():
        ds = decision_source.strip().lower()
        normalized_ds = "system" if ds in {"auto", "system"} else "user" if ds in {"person", "user"} else ds
        if (item.get("decision_source") or "system").lower() != normalized_ds:
            return False

    if reviewer and reviewer.strip():
        rev_needle = reviewer.strip().lower()
        item_rev = str(item.get("reviewed_by") or "").strip().lower()
        if not item_rev and item.get("decision_source") == "user":
            item_rev = str(item.get("decided_by") or "").strip().lower()
        if rev_needle not in item_rev:
            return False

    if flag_reason and flag_reason.strip():
        fr = flag_reason.strip().lower()
        dup_block = (item.get("receipt") or {}).get("duplicate") or {}
        dup_status = dup_block.get("status") or item.get("duplicate_status")
        if fr in {"unresolved_duplicate", "unresolved_duplicates"}:
            if dup_status != "unresolved":
                return False
        elif fr in {"spot_check", "spot_checks"}:
            if not item.get("spot_check"):
                return False
        elif fr == "unconfirmed_currency":
            if not item.get("currency_needs_review") and item.get("currency"):
                return False
        else:
            keys = {e["reason_key"].lower() for e in _extract_item_flag_reasons(item)}
            if fr not in keys:
                return False

    if apply_status and status and status.strip() and status.strip().lower() != "all":
        st = status.strip().lower()
        final_dec = (item.get("final_decision") or "needs_review").lower()
        if st == "duplicates":
            if not _is_duplicate_tab_member(item):
                return False
        elif st in {"passed", "needs_review", "rejected"}:
            if final_dec != st:
                return False

    return True


def _sort_receipt_items(items: list[dict], sort: str = "checked_at") -> list[dict]:
    s = (sort or "checked_at").strip().lower()
    if s in {"receipt_date", "receipt_date_desc"}:
        valid_items = sorted(
            [it for it in items if it.get("receipt_date_valid") and it.get("receipt_date")],
            key=lambda it: (it["receipt_date"], it.get("checked_at") or ""),
            reverse=True,
        )
        invalid_items = sorted(
            [it for it in items if not (it.get("receipt_date_valid") and it.get("receipt_date"))],
            key=lambda it: it.get("checked_at") or "",
            reverse=True,
        )
        return valid_items + invalid_items
    if s == "receipt_date_asc":
        valid_items = sorted(
            [it for it in items if it.get("receipt_date_valid") and it.get("receipt_date")],
            key=lambda it: (it["receipt_date"], it.get("checked_at") or ""),
        )
        invalid_items = sorted(
            [it for it in items if not (it.get("receipt_date_valid") and it.get("receipt_date"))],
            key=lambda it: it.get("checked_at") or "",
        )
        return valid_items + invalid_items
    if s == "checked_at_asc":
        return sorted(items, key=lambda it: it.get("checked_at") or it.get("created_at") or "")
    if s in {"amount_desc", "total_desc"}:
        return sorted(
            items,
            key=lambda it: float(it.get("total") if it.get("total") is not None else -1.0),
            reverse=True,
        )
    if s in {"amount_asc", "total_asc"}:
        return sorted(
            items,
            key=lambda it: float(it.get("total") if it.get("total") is not None else 1e18),
        )
    if s == "risk_desc":
        return sorted(
            items,
            key=lambda it: int(((it.get("risk") or {}).get("score")) or 0),
            reverse=True,
        )
    if s == "risk_asc":
        return sorted(
            items,
            key=lambda it: int(((it.get("risk") or {}).get("score")) or 0),
        )
    if s == "merchant_asc":
        return sorted(items, key=lambda it: str(it.get("merchant") or "~~~").lower())
    if s == "merchant_desc":
        return sorted(items, key=lambda it: str(it.get("merchant") or "").lower(), reverse=True)
    if s == "flags_desc":
        return sorted(items, key=lambda it: len(_extract_item_flag_reasons(it)), reverse=True)
    if s == "flags_asc":
        return sorted(items, key=lambda it: len(_extract_item_flag_reasons(it)))
    return sorted(items, key=lambda it: it.get("checked_at") or it.get("created_at") or "", reverse=True)


def _row_to_worklist_item(
    record_row: dict,
    connection,
    *,
    dismissed_by_receipt: dict[str, set[str]] | None = None,
    rows_by_id: dict[str, dict] | None = None,
) -> dict:
    record = dict(record_row)
    result_json = record.pop("result_json", None)
    parsed = _parse_json_value(result_json, {})
    record["owner_uid"] = record.get("owner_uid") or record.get("user_id")
    hydrated = _hydrate_receipt_record(
        parsed,
        record,
        connection,
        dismissed_by_receipt=dismissed_by_receipt,
        rows_by_id=rows_by_id,
    )
    rec_block = hydrated.get("receipt") or {}
    dup_block = rec_block.get("duplicate") or {}

    return {
        **hydrated,
        "receipt_id": record["receipt_id"],
        "merchant": record.get("merchant"),
        "invoice_number": record.get("receipt_number"),
        "currency": rec_block.get("currency"),
        "currency_symbol": rec_block.get("currency_symbol"),
        "currency_needs_review": bool(rec_block.get("currency_needs_review")),
        "date": record.get("receipt_date"),
        "receipt_date": hydrated.get("receipt_date"),
        "receipt_date_valid": bool(hydrated.get("receipt_date_valid")),
        "raw_receipt_date": hydrated.get("raw_receipt_date"),
        "checked_at": hydrated.get("checked_at"),
        "total": record.get("total"),
        "total_minor_units": record.get("total_minor_units"),
        "review_status": record.get("review_status"),
        "reviewed_by": hydrated.get("reviewed_by"),
        "reviewed_at": hydrated.get("reviewed_at"),
        "review_note": record.get("review_note"),
        "duplicate_of": record.get("duplicate_of"),
        "duplicate_decision": record.get("duplicate_decision"),
        "duplicate_status": dup_block.get("status"),
        "status": record["status"],
        "created_at": _format_utc_z(record.get("created_at")),
        "deleted_at": hydrated.get("deleted_at"),
        "deleted_by": hydrated.get("deleted_by"),
        "purge_after": hydrated.get("purge_after"),
        "days_left": hydrated.get("days_left"),
        "file_missing": bool(record.get("file_missing")),
    }


def query_receipts(
    user_id: str,
    *,
    status: str | None = None,
    q: str | None = None,
    receipt_date_from: str | None = None,
    receipt_date_to: str | None = None,
    checked_from: str | None = None,
    checked_to: str | None = None,
    date_field: str = "checked_at",
    date_from: str | None = None,
    date_to: str | None = None,
    currency: str | None = None,
    amount_min: float | None = None,
    amount_max: float | None = None,
    decision_source: str | None = None,
    reviewer: str | None = None,
    flag_reason: str | None = None,
    sort: str = "checked_at",
    page: int | None = None,
    page_size: int | None = None,
) -> dict:
    """Load, filter, compute tab counts/facets, sort, and optionally paginate active or trashed receipts."""
    is_deleted_tab = (status or "").strip().lower() == "deleted"

    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                """
                SELECT *
                FROM receipts
                WHERE COALESCE(owner_uid, user_id) = %s
                ORDER BY created_at DESC
                """,
                (user_id,),
            )
            all_rows = cur.fetchall()

            cur.execute(
                """
                SELECT receipt_id, matched_receipt_id
                FROM duplicate_dismissals
                WHERE COALESCE(owner_uid, user_id) = %s
                """,
                (user_id,),
            )
            dismissed_by_receipt: dict[str, set[str]] = {}
            for drow in cur.fetchall():
                dismissed_by_receipt.setdefault(drow["receipt_id"], set()).add(
                    drow["matched_receipt_id"]
                )

        rows_by_id = {r["receipt_id"]: r for r in all_rows}
        active_rows = [r for r in all_rows if r.get("deleted_at") is None]
        deleted_rows = sorted(
            (r for r in all_rows if r.get("deleted_at") is not None),
            key=lambda r: r.get("deleted_at") or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )

        active_items = [
            _row_to_worklist_item(
                r,
                connection,
                dismissed_by_receipt=dismissed_by_receipt,
                rows_by_id=rows_by_id,
            )
            for r in active_rows
        ]
        deleted_items = (
            [
                _row_to_worklist_item(
                    r,
                    connection,
                    dismissed_by_receipt=dismissed_by_receipt,
                    rows_by_id=rows_by_id,
                )
                for r in deleted_rows
            ]
            if is_deleted_tab
            else []
        )

    filter_kwargs = dict(
        q=q,
        receipt_date_from=receipt_date_from,
        receipt_date_to=receipt_date_to,
        checked_from=checked_from,
        checked_to=checked_to,
        date_field=date_field,
        date_from=date_from,
        date_to=date_to,
        currency=currency,
        amount_min=amount_min,
        amount_max=amount_max,
        decision_source=decision_source,
        reviewer=reviewer,
        flag_reason=flag_reason,
    )

    # Counts for normal tabs MUST exclude deleted receipts; deleted count tracks trash separately.
    base_active = [it for it in active_items if _matches_filters(it, **filter_kwargs, apply_status=False)]
    tab_counts = {
        "all": len(base_active),
        "passed": sum(1 for it in base_active if (it.get("final_decision") or "needs_review") == "passed"),
        "needs_review": sum(1 for it in base_active if (it.get("final_decision") or "needs_review") == "needs_review"),
        "rejected": sum(1 for it in base_active if (it.get("final_decision") or "needs_review") == "rejected"),
        "duplicates": sum(1 for it in base_active if _is_duplicate_tab_member(it)),
        "deleted": len(deleted_rows),
    }

    currencies_seen: set[str] = set()
    reviewers_seen: set[str] = set()
    flag_facets: dict[str, dict] = {}
    has_unconfirmed_currency = False
    for it in active_items:
        cur_code = it.get("currency")
        if cur_code:
            currencies_seen.add(cur_code)
        if it.get("currency_needs_review") or not cur_code:
            has_unconfirmed_currency = True
        rev = it.get("reviewed_by")
        if rev:
            reviewers_seen.add(str(rev))
        for fl in _extract_item_flag_reasons(it):
            k = fl["reason_key"]
            if k not in flag_facets:
                flag_facets[k] = {"reason_key": k, "label": fl["label"], "count": 0}
            flag_facets[k]["count"] += 1

    if is_deleted_tab:
        matched_deleted = [it for it in deleted_items if _matches_filters(it, **filter_kwargs, apply_status=False)]
        sorted_items = sorted(matched_deleted, key=lambda it: it.get("deleted_at") or "", reverse=True)
    else:
        matched = [it for it in base_active if _matches_filters(it, status=status, **filter_kwargs, apply_status=True)]
        sorted_items = _sort_receipt_items(matched, sort=sort)

    total = len(sorted_items)
    if page is not None or page_size is not None:
        eff_page = max(1, int(page or 1))
        eff_size = max(1, min(200, int(page_size or 25)))
        start = (eff_page - 1) * eff_size
        paged_items = sorted_items[start : start + eff_size]
    else:
        eff_page = 1
        eff_size = total
        paged_items = sorted_items

    return {
        "items": paged_items,
        "total": total,
        "page": eff_page,
        "page_size": eff_size,
        "counts": tab_counts,
        "facets": {
            "currencies": sorted(currencies_seen),
            "has_unconfirmed_currency": has_unconfirmed_currency,
            "reviewers": sorted(reviewers_seen),
            "flag_reasons": sorted(flag_facets.values(), key=lambda x: (-x["count"], x["label"])),
        },
    }


def list_receipts(
    user_id: str,
    *,
    sort: str = "checked_at",
    date_field: str = "checked_at",
    date_from: str | None = None,
    date_to: str | None = None,
):
    return query_receipts(
        user_id,
        sort=sort,
        date_field=date_field,
        date_from=date_from,
        date_to=date_to,
    )["items"]


def _compute_period_stats(items: list[dict]) -> dict:
    passed = 0
    needs_review = 0
    rejected = 0
    auto_passed = 0
    confirmed_duplicates = 0
    pending_duplicates = 0
    rejected_as_duplicate = 0
    unconfirmed_currency_attention = 0
    spot_checks = 0

    review_durations: list[float] = []
    amount_protected: dict[str, dict] = {}
    totals_by_currency: dict[str, dict] = {}
    unconfirmed_spend_count = 0
    unconfirmed_protected_count = 0

    completed = [it for it in items if it.get("status") == "COMPLETED" and not it.get("deleted_at")]
    receipts_checked = len(completed)

    for it in completed:
        dup_block = (it.get("receipt") or {}).get("duplicate") or {}
        dup_status = dup_block.get("status") or it.get("duplicate_status")
        is_confirmed_dup = _is_confirmed_duplicate(it)
        is_unresolved_dup = dup_status == "unresolved"
        final_dec = it.get("final_decision") or "needs_review"
        sys_dec = it.get("system_decision") or "needs_review"
        dec_source = it.get("decision_source") or "system"

        if final_dec in {"passed", "approved"}:
            passed += 1
            if dec_source == "system" and sys_dec == "passed":
                auto_passed += 1
        elif final_dec == "rejected":
            rejected += 1
        else:
            needs_review += 1

        if is_confirmed_dup:
            confirmed_duplicates += 1
            if final_dec == "rejected":
                rejected_as_duplicate += 1
        elif is_unresolved_dup:
            pending_duplicates += 1

        if bool(it.get("currency_needs_review")) and final_dec != "rejected":
            unconfirmed_currency_attention += 1

        if bool(it.get("spot_check")) and not is_confirmed_dup:
            spot_checks += 1

        chk_dt = _parse_filter_bound(it.get("checked_at") or it.get("created_at"))
        rev_dt = _parse_filter_bound(it.get("reviewed_at"))
        is_human_reviewed = (
            it.get("review_status") in {"approved", "rejected"}
            or dec_source == "user"
        )
        if (
            is_human_reviewed
            and isinstance(chk_dt, datetime)
            and isinstance(rev_dt, datetime)
        ):
            diff_sec = (rev_dt - chk_dt).total_seconds()
            if diff_sec >= 0:
                review_durations.append(diff_sec)

        raw_total = it.get("total")
        if raw_total is None:
            raw_total = (it.get("receipt") or {}).get("total")
        try:
            amt = float(raw_total) if raw_total is not None else None
        except (TypeError, ValueError):
            amt = None

        cur = it.get("currency")
        needs_cur_review = bool(it.get("currency_needs_review")) or not cur

        if final_dec == "rejected" or is_confirmed_dup or is_unresolved_dup:
            if not needs_cur_review and amt is not None:
                entry = amount_protected.setdefault(
                    cur,
                    {"currency": cur, "total": 0.0, "rejected_total": 0.0, "duplicate_total": 0.0, "count": 0},
                )
                entry["total"] = round(entry["total"] + amt, 2)
                if final_dec == "rejected":
                    entry["rejected_total"] = round(entry["rejected_total"] + amt, 2)
                if is_confirmed_dup or is_unresolved_dup:
                    entry["duplicate_total"] = round(entry["duplicate_total"] + amt, 2)
                entry["count"] += 1
            elif amt is not None:
                unconfirmed_protected_count += 1
        else:
            if not needs_cur_review and amt is not None:
                spend = totals_by_currency.setdefault(
                    cur,
                    {"currency": cur, "total": 0.0, "count": 0},
                )
                spend["total"] = round(spend["total"] + amt, 2)
                spend["count"] += 1
            elif amt is not None:
                unconfirmed_spend_count += 1

    duplicates_total = pending_duplicates + confirmed_duplicates
    auto_pass_rate = round((auto_passed / receipts_checked) * 100.0, 1) if receipts_checked > 0 else None
    avg_time_to_review = (
        round(sum(review_durations) / len(review_durations), 1)
        if review_durations
        else None
    )

    return {
        "receipts_checked": receipts_checked,
        "passed": passed,
        "needs_review": needs_review,
        "rejected": rejected,
        "duplicates": duplicates_total,
        "pending_duplicates": pending_duplicates,
        "unresolved_duplicates": pending_duplicates,
        "confirmed_duplicates": confirmed_duplicates,
        "rejected_as_duplicate": rejected_as_duplicate,
        "auto_passed": auto_passed,
        "auto_pass_rate": auto_pass_rate,
        "avg_time_to_review_seconds": avg_time_to_review,
        "reviewed_count": len(review_durations),
        "amount_protected": dict(sorted(amount_protected.items())),
        "totals_by_currency": dict(sorted(totals_by_currency.items())),
        "unconfirmed_currency_count": unconfirmed_spend_count,
        "unconfirmed_currency_protected_count": unconfirmed_protected_count,
        "attention": {
            "needs_review": needs_review,
            "unresolved_duplicates": pending_duplicates,
            "unconfirmed_currency": unconfirmed_currency_attention,
            "spot_checks": spot_checks,
        },
    }


def _in_checked_range(
    item: dict,
    from_dt: datetime | None,
    to_dt: datetime | None,
) -> bool:
    if from_dt is None and to_dt is None:
        return True
    chk_dt = _parse_filter_bound(item.get("checked_at") or item.get("created_at"))
    if not isinstance(chk_dt, datetime):
        return False
    if from_dt is not None and chk_dt < from_dt:
        return False
    if to_dt is not None and chk_dt > to_dt:
        return False
    return True


def get_period_stats(
    user_id: str,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    compare: bool = False,
) -> dict:
    from_dt = _parse_filter_bound(date_from, is_end=False)
    to_dt = _parse_filter_bound(date_to, is_end=True)

    # Fetch all active receipts once so compare=True avoids a second full Postgres round-trip.
    all_active = query_receipts(user_id)["items"]
    current_items = [it for it in all_active if _in_checked_range(it, from_dt, to_dt)]
    stats = _compute_period_stats(current_items)

    previous_period = None
    period_meta = {"from": date_from, "to": date_to, "prev_from": None, "prev_to": None}

    if compare and date_from and date_to:
        if isinstance(from_dt, datetime) and isinstance(to_dt, datetime) and to_dt >= from_dt:
            span = to_dt - from_dt
            prev_to_dt = from_dt - timedelta(microseconds=1)
            prev_from_dt = prev_to_dt - span
            prev_from_iso = prev_from_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            prev_to_iso = prev_to_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            period_meta["prev_from"] = prev_from_iso[:10]
            period_meta["prev_to"] = prev_to_iso[:10]
            prev_items = [
                it for it in all_active if _in_checked_range(it, prev_from_dt, prev_to_dt)
            ]
            previous_period = _compute_period_stats(prev_items)

    return {
        **stats,
        "previous_period": previous_period,
        "period": period_meta,
    }


def get_stats_timeseries(
    user_id: str,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    bucket: str = "day",
    group_by: str = "decision",
) -> dict:
    items = [
        it
        for it in query_receipts(user_id, checked_from=date_from, checked_to=date_to)["items"]
        if it.get("status") == "COMPLETED" and not it.get("deleted_at")
    ]

    def _bucket_date(dt_obj: datetime) -> dt_date:
        d = dt_obj.astimezone(timezone.utc).date()
        if bucket == "week":
            return d - timedelta(days=d.weekday())
        return d

    buckets_map: dict[str, dict] = {}
    from_dt = _parse_filter_bound(date_from, is_end=False)
    to_dt = _parse_filter_bound(date_to, is_end=True)
    if isinstance(from_dt, datetime) and isinstance(to_dt, datetime) and to_dt >= from_dt:
        cur = _bucket_date(from_dt)
        end = _bucket_date(to_dt)
        step = timedelta(days=7 if bucket == "week" else 1)
        while cur <= end:
            key = cur.isoformat()
            buckets_map[key] = {"date": key, "passed": 0, "needs_review": 0, "rejected": 0, "total": 0}
            cur += step

    for it in items:
        chk_dt = _parse_filter_bound(it.get("checked_at") or it.get("created_at"))
        if not isinstance(chk_dt, datetime):
            continue
        key = _bucket_date(chk_dt).isoformat()
        slot = buckets_map.setdefault(
            key,
            {"date": key, "passed": 0, "needs_review": 0, "rejected": 0, "total": 0},
        )
        final_dec = it.get("final_decision") or "needs_review"
        if final_dec in {"passed", "approved"}:
            slot["passed"] += 1
        elif final_dec == "rejected":
            slot["rejected"] += 1
        else:
            slot["needs_review"] += 1
        slot["total"] += 1

    series = [buckets_map[k] for k in sorted(buckets_map.keys())]
    return {"bucket": bucket, "group_by": group_by, "series": series}


def get_stats_flag_reasons(
    user_id: str,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[dict]:
    items = [
        it
        for it in query_receipts(user_id, checked_from=date_from, checked_to=date_to)["items"]
        if it.get("status") == "COMPLETED" and not it.get("deleted_at")
    ]
    counts: dict[str, dict] = {}
    for it in items:
        for entry in _extract_item_flag_reasons(it):
            key = entry["reason_key"]
            if key not in counts:
                counts[key] = {"reason_key": key, "label": entry["label"], "count": 0}
            counts[key]["count"] += 1
    return sorted(counts.values(), key=lambda x: (-x["count"], x["label"]))


def find_exact_duplicate(
    sha256: str,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    exclude_ids: set[str] | None = None,
) -> dict | None:
    """Return matching receipt_id and deleted_at across both active and trashed receipts."""
    excluded = set(exclude_ids or set())
    if exclude_receipt_id:
        excluded.add(exclude_receipt_id)

    exclude_clause = ""
    params: list = [sha256, user_id]
    if excluded:
        placeholders = ", ".join("%s" for _ in excluded)
        exclude_clause = f"AND receipt_id NOT IN ({placeholders})"
        params.extend(excluded)

    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                f"""
                SELECT receipt_id, deleted_at
                FROM receipts
                WHERE sha256 = %s AND COALESCE(owner_uid, user_id) = %s {exclude_clause}
                ORDER BY created_at ASC
                LIMIT 1
                """,
                tuple(params),
            )
            row = cur.fetchone()
    return dict(row) if row else None


def get_dashboard_stats(user_id: str) -> dict:
    """Count active completed receipts by decision state, risk level, overrides, and duplicates."""
    receipts = list_receipts(user_id)
    counts = {
        "checked": 0,
        "low_risk": 0,
        "needs_review": 0,
        "high_risk": 0,
        "reviewed": 0,
        "pending_duplicates": 0,
        "confirmed_duplicates": 0,
        "passed": 0,
        "rejected": 0,
        "rejected_as_duplicate": 0,
        "overridden": 0,
        "shadow_mode": config.SHADOW_MODE,
        "rules_version": config.RULES_VERSION,
    }

    for item in receipts:
        if item.get("status") != "COMPLETED" or item.get("deleted_at"):
            continue

        sys_dec = item.get("system_decision")
        final_dec = item.get("final_decision") or "needs_review"
        dec_source = item.get("decision_source") or "system"
        is_confirmed_dup = _is_confirmed_duplicate(item)
        dup_status = ((item.get("receipt") or {}).get("duplicate") or {}).get("status")

        if dec_source == "user" and sys_dec and final_dec != sys_dec:
            counts["overridden"] += 1

        if is_confirmed_dup:
            counts["confirmed_duplicates"] += 1
            if final_dec == "rejected":
                counts["rejected"] += 1
                counts["high_risk"] += 1
                counts["rejected_as_duplicate"] += 1
            continue

        if dup_status == "unresolved":
            counts["pending_duplicates"] += 1

        counts["checked"] += 1
        if dec_source == "user" or item.get("review_status") in {"approved", "rejected"}:
            counts["reviewed"] += 1

        if final_dec in {"passed", "approved"}:
            counts["passed"] += 1
            counts["low_risk"] += 1
        elif final_dec == "rejected":
            counts["rejected"] += 1
            counts["high_risk"] += 1
        else:
            counts["needs_review"] += 1

    return counts


def soft_delete_receipt(
    receipt_id: str,
    user_id: str,
    *,
    retention_days: int | None = None,
) -> dict | None:
    """Move an active owned receipt into trash (30-day recoverable delete) and append DELETED audit entry."""
    days = max(1, int(retention_days if retention_days is not None else config.TRASH_RETENTION_DAYS))

    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    UPDATE receipts
                    SET deleted_at = NOW(),
                        deleted_by = %s,
                        purge_after = NOW() + (%s || ' days')::interval
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NULL
                    RETURNING receipt_id, owner_uid, total, currency, merchant, sha256, visual_dhash,
                              final_decision, decision_source, decision_reasons_json, result_json,
                              deleted_at, purge_after
                    """,
                    (user_id, str(days), receipt_id, user_id),
                )
                row = cur.fetchone()
                if row is None:
                    return None

            res_obj = _parse_json_value(row.get("result_json"), {})
            reasons_obj = _parse_json_value(row.get("decision_reasons_json"), [])
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="DELETED",
                decision=row.get("final_decision"),
                decision_source=row.get("decision_source"),
                risk_score=(res_obj.get("risk") or {}).get("score"),
                amount=row.get("total"),
                currency=row.get("currency"),
                merchant_name=row.get("merchant"),
                file_hash_sha256=row.get("sha256"),
                perceptual_hash=row.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(reasons_obj),
            )

    return {
        "deleted": True,
        "receipt_id": receipt_id,
        "deleted_at": _format_utc_z(row.get("deleted_at")),
        "purge_after": _format_utc_z(row.get("purge_after")),
    }


def restore_receipt(receipt_id: str, user_id: str) -> dict | None:
    """Restore a trashed owned receipt back to active state without altering reviewed_at, and append RESTORED audit entry."""
    with get_connection() as connection:
        with connection.transaction():
            with connection.cursor() as cur:
                cur.execute(
                    """
                    UPDATE receipts
                    SET deleted_at = NULL,
                        deleted_by = NULL,
                        purge_after = NULL
                    WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NOT NULL
                    RETURNING receipt_id, owner_uid, total, currency, merchant, sha256, visual_dhash,
                              final_decision, decision_source, decision_reasons_json, result_json
                    """,
                    (receipt_id, user_id),
                )
                row = cur.fetchone()
                if row is None:
                    return None

            res_obj = _parse_json_value(row.get("result_json"), {})
            reasons_obj = _parse_json_value(row.get("decision_reasons_json"), [])
            write_audit_entry(
                connection,
                receipt_id=receipt_id,
                owner_uid=user_id,
                actor=user_id,
                action="RESTORED",
                decision=row.get("final_decision"),
                decision_source=row.get("decision_source"),
                risk_score=(res_obj.get("risk") or {}).get("score"),
                amount=row.get("total"),
                currency=row.get("currency"),
                merchant_name=row.get("merchant"),
                file_hash_sha256=row.get("sha256"),
                perceptual_hash=row.get("visual_dhash"),
                perceptual_hash_algo=config.PHASH_ALGORITHM,
                reason_codes=_extract_reason_codes(reasons_obj),
            )
    return get_receipt(receipt_id, user_id)


def _hard_delete_row_and_audit(
    connection,
    row: dict,
    *,
    actor: str,
    action: str,
) -> bool:
    """Delete dismissal/duplicate links and the receipt row, then append a permanent/purge audit entry."""
    receipt_id = row["receipt_id"]
    owner_uid = row.get("owner_uid") or row.get("user_id")
    res_obj = _parse_json_value(row.get("result_json"), {})
    reasons_obj = _parse_json_value(row.get("decision_reasons_json"), [])

    with connection.transaction():
        with connection.cursor() as cur:
            cur.execute(
                """
                DELETE FROM receipts
                WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s AND deleted_at IS NOT NULL
                """,
                (receipt_id, owner_uid),
            )
            if cur.rowcount == 0:
                return False

            cur.execute(
                """
                DELETE FROM duplicate_dismissals
                WHERE COALESCE(owner_uid, user_id) = %s AND (receipt_id = %s OR matched_receipt_id = %s)
                """,
                (owner_uid, receipt_id, receipt_id),
            )
            cur.execute(
                """
                UPDATE receipts
                SET duplicate_of = NULL,
                    duplicate_decision = CASE WHEN duplicate_of = %s THEN NULL ELSE duplicate_decision END,
                    duplicate_status = CASE WHEN duplicate_of = %s THEN 'clear' ELSE duplicate_status END
                WHERE COALESCE(owner_uid, user_id) = %s AND duplicate_of = %s
                """,
                (receipt_id, receipt_id, owner_uid, receipt_id),
            )

        write_audit_entry(
            connection,
            receipt_id=receipt_id,
            owner_uid=owner_uid,
            actor=actor,
            action=action,
            decision=row.get("final_decision"),
            decision_source=row.get("decision_source"),
            risk_score=(res_obj.get("risk") or {}).get("score"),
            amount=row.get("total"),
            currency=row.get("currency"),
            merchant_name=row.get("merchant"),
            file_hash_sha256=row.get("sha256"),
            perceptual_hash=row.get("visual_dhash"),
            perceptual_hash_algo=config.PHASH_ALGORITHM,
            reason_codes=_extract_reason_codes(reasons_obj),
        )
    return True


def permanent_delete_receipt(receipt_id: str, user_id: str) -> dict | None:
    """
    Permanently delete a receipt that is already in trash.
    Removes the Supabase Storage object FIRST; only then deletes the Postgres row + writes PERMANENTLY_DELETED.
    """
    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                """
                SELECT *
                FROM receipts
                WHERE receipt_id = %s AND COALESCE(owner_uid, user_id) = %s
                """,
                (receipt_id, user_id),
            )
            row = cur.fetchone()
        if row is None:
            return None
        if row.get("deleted_at") is None:
            return {"not_in_trash": True}

        stored_key = row.get("stored_filename") or ""
        if stored_key and not bool(row.get("file_missing")):
            delete_receipt_bytes(stored_key)

        deleted_ok = _hard_delete_row_and_audit(
            connection,
            dict(row),
            actor=user_id,
            action="PERMANENTLY_DELETED",
        )
        if not deleted_ok:
            return None

    return {"deleted": True, "permanent": True, "receipt_id": receipt_id}


def purge_expired(batch_size: int = 50) -> dict:
    """
    Purge expired trashed receipts (purge_after < now) in batches of up to 50.
    Uses a Postgres session advisory lock to stay idempotent across reloads/workers.
    Deletes the storage object first; if storage fails, preserves the DB row for retry.
    """
    purged = 0
    failed = 0
    skipped_lock = False

    try:
        with get_connection() as connection:
            with connection.cursor() as cur:
                cur.execute("SELECT pg_try_advisory_lock(%s) AS locked", (_PURGE_ADVISORY_LOCK_KEY,))
                locked = bool((cur.fetchone() or {}).get("locked"))
                if not locked:
                    return {"purged": 0, "failed": 0, "skipped": True}

            try:
                with connection.cursor() as cur:
                    cur.execute(
                        """
                        SELECT *
                        FROM receipts
                        WHERE deleted_at IS NOT NULL
                          AND purge_after IS NOT NULL
                          AND purge_after < NOW()
                        ORDER BY purge_after ASC
                        LIMIT %s
                        """,
                        (int(batch_size),),
                    )
                    rows = cur.fetchall()

                for row in rows:
                    row_dict = dict(row)
                    rid = row_dict["receipt_id"]
                    stored_key = row_dict.get("stored_filename") or ""
                    try:
                        if stored_key and not bool(row_dict.get("file_missing")):
                            delete_receipt_bytes(stored_key)
                    except StorageUnavailableError as exc:
                        failed += 1
                        logger.warning(
                            "purge_expired: storage deletion failed for receipt_id=%s (%s); keeping DB row for retry",
                            rid,
                            exc,
                        )
                        continue
                    except Exception as exc:
                        failed += 1
                        logger.warning(
                            "purge_expired: unexpected storage error for receipt_id=%s (%s); keeping DB row for retry",
                            rid,
                            type(exc).__name__,
                        )
                        continue

                    try:
                        if _hard_delete_row_and_audit(
                            connection,
                            row_dict,
                            actor="system",
                            action="PURGED",
                        ):
                            purged += 1
                    except Exception as exc:
                        failed += 1
                        logger.warning(
                            "purge_expired: failed deleting Postgres row receipt_id=%s (%s)",
                            rid,
                            type(exc).__name__,
                        )
            finally:
                try:
                    with connection.cursor() as cur:
                        cur.execute("SELECT pg_advisory_unlock(%s)", (_PURGE_ADVISORY_LOCK_KEY,))
                except Exception:
                    pass
    except Exception as exc:
        logger.warning("purge_expired run aborted: %s", type(exc).__name__)
        return {"purged": purged, "failed": failed + 1, "skipped": skipped_lock}

    return {"purged": purged, "failed": failed, "skipped": skipped_lock}
