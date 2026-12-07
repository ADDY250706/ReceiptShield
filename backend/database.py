from datetime import date as dt_date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sqlite3

from backend import config
from backend.currency import to_minor_units, validate_currency_code
from backend.decision_engine import evaluate_system_decision

PROJECT_ROOT = Path(__file__).resolve().parent.parent
CUSTOM_DB_PATH = os.getenv("SQLITE_DB_PATH", "").strip()
DB_PATH = Path(CUSTOM_DB_PATH) if CUSTOM_DB_PATH else (PROJECT_ROOT / "storage" / "receiptshield.db")


def get_connection():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def _ensure_receipt_columns(connection: sqlite3.Connection):
    """Add currency, review, and duplicate-resolution columns without breaking legacy DBs."""
    existing_cols = {
        row["name"]
        for row in connection.execute("PRAGMA table_info(receipts)").fetchall()
    }
    migrations = [
        ("currency", "TEXT"),
        ("currency_symbol", "TEXT"),
        ("currency_confidence", "TEXT"),
        ("currency_needs_review", "INTEGER NOT NULL DEFAULT 0"),
        ("detected_currency", "TEXT"),
        ("detected_currency_symbol", "TEXT"),
        ("currency_confirmed_by", "TEXT"),
        ("currency_confirmed_at", "TEXT"),
        ("total_minor_units", "INTEGER"),
        ("review_status", "TEXT"),
        ("reviewed_by", "TEXT"),
        ("reviewed_at", "TEXT"),
        ("review_note", "TEXT"),
        ("duplicate_status", "TEXT"),
        ("duplicate_decision", "TEXT"),
        ("duplicate_of", "TEXT"),
        ("duplicate_note", "TEXT"),
        ("duplicate_decided_by", "TEXT"),
        ("duplicate_decided_at", "TEXT"),
        ("duplicate_snapshot_json", "TEXT"),
        ("system_decision", "TEXT"),
        ("final_decision", "TEXT"),
        ("decision_source", "TEXT"),
        ("decision_reasons_json", "TEXT"),
        ("decided_by", "TEXT"),
        ("decided_at", "TEXT"),
        ("rules_version", "TEXT"),
        ("spot_check", "INTEGER NOT NULL DEFAULT 0"),
        ("decision_note", "TEXT"),
        ("decision_snapshot_json", "TEXT"),
        ("payout_status", "TEXT"),
        ("paid_by", "TEXT"),
        ("paid_at", "TEXT"),
        ("checked_at", "TEXT"),
        ("visual_dhash", "TEXT"),
    ]
    for col_name, col_def in migrations:
        if col_name not in existing_cols:
            connection.execute(f"ALTER TABLE receipts ADD COLUMN {col_name} {col_def}")

    connection.execute("""
        CREATE TABLE IF NOT EXISTS duplicate_dismissals (
            user_id TEXT NOT NULL,
            receipt_id TEXT NOT NULL,
            matched_receipt_id TEXT NOT NULL,
            note TEXT,
            decided_by TEXT,
            decided_at TEXT NOT NULL,
            PRIMARY KEY (user_id, receipt_id, matched_receipt_id)
        )
    """)


def initialize_db():
    with get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS receipts (
                receipt_id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                original_filename TEXT NOT NULL,
                stored_filename TEXT NOT NULL,
                file_type TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                sha256 TEXT NOT NULL,
                merchant TEXT,
                receipt_number TEXT,
                receipt_date TEXT,
                currency TEXT,
                currency_symbol TEXT,
                currency_confidence TEXT,
                currency_needs_review INTEGER NOT NULL DEFAULT 0,
                detected_currency TEXT,
                detected_currency_symbol TEXT,
                currency_confirmed_by TEXT,
                currency_confirmed_at TEXT,
                total REAL,
                total_minor_units INTEGER,
                review_status TEXT,
                reviewed_by TEXT,
                reviewed_at TEXT,
                review_note TEXT,
                duplicate_status TEXT,
                duplicate_decision TEXT,
                duplicate_of TEXT,
                duplicate_note TEXT,
                duplicate_decided_by TEXT,
                duplicate_decided_at TEXT,
                duplicate_snapshot_json TEXT,
                system_decision TEXT,
                final_decision TEXT,
                decision_source TEXT,
                decision_reasons_json TEXT,
                decided_by TEXT,
                decided_at TEXT,
                rules_version TEXT,
                spot_check INTEGER NOT NULL DEFAULT 0,
                decision_note TEXT,
                decision_snapshot_json TEXT,
                payout_status TEXT,
                paid_by TEXT,
                paid_at TEXT,
                checked_at TEXT,
                visual_dhash TEXT,
                status TEXT NOT NULL DEFAULT 'PROCESSING',
                result_json TEXT,
                created_at TEXT NOT NULL
            )
        """)
        _ensure_receipt_columns(connection)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_receipts_user_created
            ON receipts(user_id, created_at)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_receipts_user_sha256
            ON receipts(user_id, sha256)
        """)


def create_receipt(upload_data: dict, user_id: str):
    created_at = datetime.now(timezone.utc).isoformat()

    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        connection.execute("""
            INSERT INTO receipts (
                receipt_id, user_id, original_filename, stored_filename,
                file_type, file_size, sha256, visual_dhash, status, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            upload_data["receipt_id"],
            user_id,
            upload_data["original_filename"],
            upload_data["stored_filename"],
            upload_data["file_type"],
            upload_data["file_size"],
            upload_data["sha256"],
            upload_data.get("visual_dhash"),
            "PROCESSING",
            created_at,
        ))


def _format_utc_z(raw_ts: str | None) -> str | None:
    """Normalize an ISO-8601 timestamp into UTC with 'Z' suffix."""
    if not raw_ts:
        return None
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


def _normalize_receipt_date_info(raw_date: str | None, verification: dict | None) -> tuple[str | None, bool, str | None]:
    """Return (iso_calendar_date_or_none, is_valid_calendar_date, raw_date_text)."""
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


def update_receipt_result(
    receipt_id: str,
    user_id: str,
    result: dict,
    status: str = "COMPLETED",
):
    receipt = result.get("receipt", result)

    merchant = receipt.get("merchant")
    receipt_number = (
        receipt.get("invoice_number")
        or receipt.get("receipt_number")
    )
    receipt_date = receipt.get("date")
    currency, is_valid = validate_currency_code(receipt.get("currency"))
    if not is_valid:
        currency = None
    currency_symbol = receipt.get("currency_symbol")
    currency_confidence = receipt.get("currency_confidence")
    currency_needs_review = 1 if (
        receipt.get("currency_needs_review") or not is_valid or currency is None
    ) else 0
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

    result_json = json.dumps(result, default=str)
    has_decision = "system_decision" in result
    sys_dec = result.get("system_decision")
    fin_dec = result.get("final_decision")
    dec_src = result.get("decision_source")
    dec_reasons = result.get("decision_reasons")
    dec_reasons_json = json.dumps(dec_reasons, default=str) if dec_reasons is not None else None
    dec_by = result.get("decided_by")
    dec_at = result.get("decided_at")
    rules_ver = result.get("rules_version")
    dup_of = result.get("duplicate_of")
    dup_dec = result.get("duplicate_decision")
    dup_stat = result.get("duplicate_status")
    spot_chk = 1 if result.get("spot_check") else 0
    chk_at = _format_utc_z(result.get("checked_at")) or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        if has_decision:
            connection.execute("""
                UPDATE receipts
                SET merchant = ?, receipt_number = ?, receipt_date = ?,
                    currency = ?, currency_symbol = ?, currency_confidence = ?,
                    currency_needs_review = ?, detected_currency = ?,
                    detected_currency_symbol = ?, total = ?, total_minor_units = ?,
                    system_decision = ?, final_decision = ?, decision_source = ?,
                    decision_reasons_json = ?, decided_by = ?, decided_at = ?,
                    rules_version = ?, spot_check = ?, checked_at = ?,
                    duplicate_of = COALESCE(duplicate_of, ?),
                    duplicate_decision = COALESCE(duplicate_decision, ?),
                    duplicate_status = COALESCE(duplicate_status, ?),
                    status = ?, result_json = ?
                WHERE receipt_id = ? AND user_id = ?
            """, (
                merchant,
                receipt_number,
                receipt_date,
                currency,
                currency_symbol,
                currency_confidence,
                currency_needs_review,
                detected_currency,
                detected_currency_symbol,
                total,
                total_minor_units,
                sys_dec,
                fin_dec,
                dec_src,
                dec_reasons_json,
                dec_by,
                dec_at,
                rules_ver,
                spot_chk,
                chk_at,
                dup_of,
                dup_dec,
                dup_stat,
                status,
                result_json,
                receipt_id,
                user_id,
            ))
        else:
            connection.execute("""
                UPDATE receipts
                SET merchant = ?, receipt_number = ?, receipt_date = ?,
                    currency = ?, currency_symbol = ?, currency_confidence = ?,
                    currency_needs_review = ?, detected_currency = ?,
                    detected_currency_symbol = ?, total = ?, total_minor_units = ?,
                    checked_at = ?, status = ?, result_json = ?
                WHERE receipt_id = ? AND user_id = ?
            """, (
                merchant,
                receipt_number,
                receipt_date,
                currency,
                currency_symbol,
                currency_confidence,
                currency_needs_review,
                detected_currency,
                detected_currency_symbol,
                total,
                total_minor_units,
                chk_at,
                status,
                result_json,
                receipt_id,
                user_id,
            ))


def get_dismissed_match_ids(
    receipt_id: str,
    user_id: str,
    connection: sqlite3.Connection | None = None,
) -> set[str]:
    if not receipt_id or not user_id:
        return set()
    if connection is not None:
        rows = connection.execute(
            """
            SELECT matched_receipt_id
            FROM duplicate_dismissals
            WHERE user_id = ? AND receipt_id = ?
            """,
            (user_id, receipt_id),
        ).fetchall()
        return {row["matched_receipt_id"] for row in rows}

    with get_connection() as conn:
        _ensure_receipt_columns(conn)
        rows = conn.execute(
            """
            SELECT matched_receipt_id
            FROM duplicate_dismissals
            WHERE user_id = ? AND receipt_id = ?
            """,
            (user_id, receipt_id),
        ).fetchall()
        return {row["matched_receipt_id"] for row in rows}


def _fetch_match_summary(
    connection: sqlite3.Connection,
    matched_id: str,
    user_id: str,
) -> tuple[dict, str | None]:
    row = connection.execute(
        """
        SELECT receipt_id, merchant, receipt_number, receipt_date, currency,
               currency_symbol, total, created_at, result_json
        FROM receipts
        WHERE receipt_id = ? AND user_id = ?
        """,
        (matched_id, user_id),
    ).fetchone()

    if row is None:
        return (
            {
                "merchant": None,
                "date": None,
                "total": None,
                "currency": None,
                "currency_symbol": None,
                "invoice_number": None,
                "uploaded_at": None,
                "image_url": f"/api/receipts/{matched_id}/file",
            },
            None,
        )

    rec_dict = dict(row)
    parsed_res = json.loads(rec_dict["result_json"]) if rec_dict.get("result_json") else {}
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

    return (
        {
            "merchant": rec_dict.get("merchant") or rec_block.get("merchant"),
            "date": rec_dict.get("receipt_date") or rec_block.get("date"),
            "total": rec_dict.get("total") if rec_dict.get("total") is not None else rec_block.get("total"),
            "currency": code,
            "currency_symbol": symbol,
            "invoice_number": rec_dict.get("receipt_number") or rec_block.get("invoice_number"),
            "uploaded_at": rec_dict.get("created_at"),
            "image_url": f"/api/receipts/{matched_id}/file",
        },
        rec_dict.get("created_at"),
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
    connection: sqlite3.Connection,
) -> dict:
    """Build normalized `receipt.duplicate` contract with match summaries and resolution state."""
    user_id = record.get("user_id")
    receipt_id = record.get("receipt_id")
    decision = record.get("duplicate_decision")
    original_id = record.get("duplicate_of")
    ver_dup = (result.get("verification") or {}).get("duplicate") or {}
    dismissed_ids = get_dismissed_match_ids(receipt_id, user_id, connection=connection)

    raw_candidates: list[dict] = []

    if decision != "not_duplicate":
        for match_type, key in (
            ("exact_file", "exact_file"),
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
            })

        # Ensure confirmed duplicate's original_id always has a comparison entry
        if decision == "duplicate" and original_id:
            if not any(c["matched_receipt_id"] == original_id for c in raw_candidates):
                raw_candidates.append({
                    "matched_receipt_id": original_id,
                    "match_type": "exact_file",
                    "similarity": 1.0,
                })

    matches = []
    seen_pairs: set[tuple[str, str]] = set()
    for cand in raw_candidates:
        m_id = cand["matched_receipt_id"]
        m_type = cand["match_type"]
        if (m_id, m_type) in seen_pairs:
            continue
        seen_pairs.add((m_id, m_type))
        summary, created_at = _fetch_match_summary(connection, m_id, user_id)
        matches.append({
            "matched_receipt_id": m_id,
            "match_type": m_type,
            "similarity": cand["similarity"],
            "matched_at": created_at,
            "summary": summary,
        })

    # Earliest uploaded match first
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
        "decided_at": record.get("duplicate_decided_at"),
        "matches": matches,
    }


def _hydrate_receipt_record(
    result: dict,
    record: dict,
    connection: sqlite3.Connection,
) -> dict:
    """Hydrate currency, confirmation audit fields, and duplicate match details cleanly."""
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
        rec["currency_confirmed_at"] = record.get("currency_confirmed_at")

    rec["duplicate"] = _build_duplicate_contract(hydrated, record, connection)
    hydrated["receipt"] = rec

    # Hydrate server-side decision workflow fields (with deterministic fallback for legacy rows)
    raw_reasons_json = record.get("decision_reasons_json")
    parsed_reasons: list[dict] | None = None
    if raw_reasons_json:
        try:
            loaded = json.loads(raw_reasons_json)
            if isinstance(loaded, list):
                parsed_reasons = loaded
        except (ValueError, TypeError):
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
        "decided_at": _format_utc_z(decided_at) or decided_at,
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
    checked_at_utc = _format_utc_z(record.get("checked_at") or hydrated.get("checked_at") or record.get("created_at"))
    reviewed_at_utc = _format_utc_z(record.get("reviewed_at"))
    reviewed_by_val = record.get("reviewed_by")
    if decision_source == "user" and reviewed_at_utc is None:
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
    hydrated["receipt"] = rec
    return hydrated


def get_receipt_by_id(receipt_id: str):
    """Fetch receipt record by ID regardless of owner (used for explicit 403 vs 404 checks)."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        row = connection.execute(
            """
            SELECT *
            FROM receipts
            WHERE receipt_id = ?
            """,
            (receipt_id,),
        ).fetchone()

        if row is None:
            return None

        receipt = dict(row)
        raw_result = (
            json.loads(receipt["result_json"])
            if receipt["result_json"] else None
        )
        receipt["result"] = (
            _hydrate_receipt_record(raw_result, receipt, connection)
            if raw_result is not None
            else None
        )
        del receipt["result_json"]
        return receipt


def get_receipt(receipt_id: str, user_id: str):
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        row = connection.execute("""
            SELECT *
            FROM receipts
            WHERE receipt_id = ? AND user_id = ?
        """, (receipt_id, user_id)).fetchone()

        if row is None:
            return None

        receipt = dict(row)
        raw_result = (
            json.loads(receipt["result_json"])
            if receipt["result_json"] else None
        )
        receipt["result"] = (
            _hydrate_receipt_record(raw_result, receipt, connection)
            if raw_result is not None
            else None
        )
        del receipt["result_json"]
        return receipt


def update_receipt_review(
    receipt_id: str,
    user_id: str,
    review_status: str | None,
    reviewed_by: str | None,
    reviewed_at: str | None,
    review_note: str | None,
):
    """Persist human review decision without altering automated risk_score or flags."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        connection.execute(
            """
            UPDATE receipts
            SET review_status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ?
            WHERE receipt_id = ? AND user_id = ?
            """,
            (review_status, reviewed_by, reviewed_at, review_note, receipt_id, user_id),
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
    """Persist duplicate resolution decision, dismissals, snapshot, risk, and decision workflow state."""
    result_json = json.dumps(updated_result, default=str)
    snapshot_json = json.dumps(snapshot, default=str) if snapshot is not None else None
    reasons_json = json.dumps(decision_reasons, default=str) if decision_reasons is not None else None

    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        if duplicate_decision == "not_duplicate" and dismissed_ids:
            for matched_id in dismissed_ids:
                if not matched_id:
                    continue
                for src, tgt in ((receipt_id, matched_id), (matched_id, receipt_id)):
                    connection.execute(
                        """
                        INSERT INTO duplicate_dismissals (
                            user_id, receipt_id, matched_receipt_id, note, decided_by, decided_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT(user_id, receipt_id, matched_receipt_id)
                        DO UPDATE SET note = excluded.note,
                                      decided_by = excluded.decided_by,
                                      decided_at = excluded.decided_at
                        """,
                        (user_id, src, tgt, duplicate_note, duplicate_decided_by, duplicate_decided_at),
                    )
        else:
            connection.execute(
                "DELETE FROM duplicate_dismissals WHERE user_id = ? AND (receipt_id = ? OR matched_receipt_id = ?)",
                (user_id, receipt_id, receipt_id),
            )

        connection.execute(
            """
            UPDATE receipts
            SET duplicate_status = ?,
                duplicate_decision = ?,
                duplicate_of = ?,
                duplicate_note = ?,
                duplicate_decided_by = ?,
                duplicate_decided_at = ?,
                duplicate_snapshot_json = COALESCE(duplicate_snapshot_json, ?),
                final_decision = COALESCE(?, final_decision),
                decision_source = COALESCE(?, decision_source),
                decided_by = CASE WHEN ? IS NOT NULL THEN ? ELSE decided_by END,
                decided_at = CASE WHEN ? IS NOT NULL THEN ? ELSE decided_at END,
                decision_reasons_json = COALESCE(?, decision_reasons_json),
                result_json = ?
            WHERE receipt_id = ? AND user_id = ?
            """,
            (
                duplicate_status,
                duplicate_decision,
                duplicate_of,
                duplicate_note,
                duplicate_decided_by,
                duplicate_decided_at,
                snapshot_json,
                final_decision,
                decision_source,
                final_decision,
                duplicate_decided_by,
                final_decision,
                duplicate_decided_at,
                reasons_json,
                result_json,
                receipt_id,
                user_id,
            ),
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
    """Undo duplicate resolution decision, remove dismissals, and restore prior checks & risk."""
    result_json = json.dumps(restored_result, default=str)
    reasons_json = (
        json.dumps(restored_decision_reasons, default=str)
        if restored_decision_reasons is not None
        else None
    )
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        connection.execute(
            "DELETE FROM duplicate_dismissals WHERE user_id = ? AND (receipt_id = ? OR matched_receipt_id = ?)",
            (user_id, receipt_id, receipt_id),
        )
        connection.execute(
            """
            UPDATE receipts
            SET duplicate_status = ?,
                duplicate_decision = NULL,
                duplicate_of = ?,
                duplicate_note = NULL,
                duplicate_decided_by = NULL,
                duplicate_decided_at = NULL,
                duplicate_snapshot_json = NULL,
                final_decision = COALESCE(?, final_decision),
                decision_source = COALESCE(?, decision_source),
                decided_by = CASE WHEN ? IS NOT NULL THEN ? ELSE decided_by END,
                decided_at = CASE WHEN ? IS NOT NULL THEN ? ELSE decided_at END,
                decision_reasons_json = COALESCE(?, decision_reasons_json),
                result_json = ?
            WHERE receipt_id = ? AND user_id = ?
            """,
            (
                restored_status,
                restored_duplicate_of,
                restored_final_decision,
                restored_decision_source,
                restored_final_decision,
                restored_decided_by,
                restored_final_decision,
                restored_decided_at,
                reasons_json,
                result_json,
                receipt_id,
                user_id,
            ),
        )
    return get_receipt(receipt_id, user_id)


def update_receipt_manual_decision(
    receipt_id: str,
    user_id: str,
    *,
    final_decision: str,
    decided_by: str,
    decided_at: str,
    note: str | None,
    snapshot: dict,
    spot_check: bool | None = None,
    clear_duplicate_link: bool = False,
):
    """Persist a human override/decision while preserving system_decision and audit snapshot."""
    snapshot_json = json.dumps(snapshot, default=str)
    review_status = (
        "approved"
        if final_decision == "passed"
        else "rejected"
        if final_decision == "rejected"
        else None
    )
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        spot_sql = ", spot_check = ?" if spot_check is not None else ""
        dup_sql = (
            ", duplicate_of = NULL, duplicate_decision = NULL, duplicate_status = 'clear'"
            if clear_duplicate_link
            else ""
        )
        params: list = [
            final_decision,
            "user",
            decided_by,
            decided_at,
            note,
            review_status,
            decided_by if review_status else None,
            decided_at if review_status else None,
            note,
            snapshot_json,
        ]
        if spot_check is not None:
            params.append(1 if spot_check else 0)
        params.extend([receipt_id, user_id])
        connection.execute(
            f"""
            UPDATE receipts
            SET final_decision = ?,
                decision_source = ?,
                decided_by = ?,
                decided_at = ?,
                decision_note = ?,
                review_status = ?,
                reviewed_by = ?,
                reviewed_at = ?,
                review_note = ?,
                decision_snapshot_json = COALESCE(decision_snapshot_json, ?)
                {spot_sql}
                {dup_sql}
            WHERE receipt_id = ? AND user_id = ?
            """,
            tuple(params),
        )
    return get_receipt(receipt_id, user_id)


def undo_receipt_manual_decision(receipt_id: str, user_id: str):
    """Restore decision workflow fields back to pre-override system state."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        row = connection.execute(
            """
            SELECT system_decision, decided_at, created_at, decision_snapshot_json
            FROM receipts
            WHERE receipt_id = ? AND user_id = ?
            """,
            (receipt_id, user_id),
        ).fetchone()
        if row is None:
            return None

        snap = None
        if row["decision_snapshot_json"]:
            try:
                snap = json.loads(row["decision_snapshot_json"])
            except (ValueError, TypeError):
                snap = None

        if isinstance(snap, dict):
            restored_final = snap.get("final_decision")
            restored_source = snap.get("decision_source") or "system"
            restored_by = snap.get("decided_by") or "system"
            restored_at = snap.get("decided_at") or row["created_at"]
            restored_note = snap.get("decision_note")
            restored_spot = 1 if snap.get("spot_check") else 0
            restored_rev = snap.get("review_status")
            restored_rev_by = snap.get("reviewed_by")
            restored_rev_at = snap.get("reviewed_at")
            restored_rev_note = snap.get("review_note")
            restored_dup_of = snap.get("duplicate_of")
            restored_dup_dec = snap.get("duplicate_decision")
            restored_dup_stat = snap.get("duplicate_status")
            connection.execute(
                """
                UPDATE receipts
                SET final_decision = ?,
                    decision_source = ?,
                    decided_by = ?,
                    decided_at = ?,
                    decision_note = ?,
                    spot_check = ?,
                    review_status = ?,
                    reviewed_by = ?,
                    reviewed_at = ?,
                    review_note = ?,
                    duplicate_of = ?,
                    duplicate_decision = ?,
                    duplicate_status = ?,
                    decision_snapshot_json = NULL
                WHERE receipt_id = ? AND user_id = ?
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
            sys_dec = row["system_decision"] or "needs_review"
            fallback_final = "needs_review" if config.SHADOW_MODE else sys_dec
            connection.execute(
                """
                UPDATE receipts
                SET final_decision = ?,
                    decision_source = 'system',
                    decided_by = 'system',
                    decided_at = ?,
                    decision_note = NULL,
                    review_status = NULL,
                    reviewed_by = NULL,
                    reviewed_at = NULL,
                    review_note = NULL,
                    decision_snapshot_json = NULL
                WHERE receipt_id = ? AND user_id = ?
                """,
                (fallback_final, row["created_at"], receipt_id, user_id),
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
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        connection.execute(
            """
            UPDATE receipts
            SET currency = ?,
                currency_symbol = COALESCE(?, currency_symbol),
                currency_confidence = 'confirmed',
                currency_needs_review = 0,
                currency_confirmed_by = ?,
                currency_confirmed_at = ?,
                final_decision = ?,
                decision_source = ?,
                decided_by = ?,
                decided_at = ?,
                decision_reasons_json = ?,
                result_json = ?
            WHERE receipt_id = ? AND user_id = ?
            """,
            (
                currency,
                currency_symbol,
                confirmed_by,
                confirmed_at,
                final_decision,
                decision_source,
                confirmed_by,
                confirmed_at,
                reasons_json,
                result_json,
                receipt_id,
                user_id,
            ),
        )
    return get_receipt(receipt_id, user_id)


def mark_receipt_paid_out(
    receipt_id: str,
    user_id: str,
    *,
    paid_by: str,
    paid_at: str,
):
    """Record server-verified payout status on an eligible receipt."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        connection.execute(
            """
            UPDATE receipts
            SET payout_status = 'paid',
                paid_by = ?,
                paid_at = ?
            WHERE receipt_id = ? AND user_id = ?
            """,
            (paid_by, paid_at, receipt_id, user_id),
        )
    return get_receipt(receipt_id, user_id)


def _parse_filter_bound(raw_val: str | None, *, is_end: bool = False) -> datetime | str | None:
    if not raw_val:
        return None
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
    """Return normalized flag reason objects ([{reason_key, label, reason, points}]) for a receipt."""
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
        e["reason_key"] in {"exact_duplicate", "transaction_duplicate", "visual_duplicate"}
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
    # Legacy date_field / from / to translation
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
    """Load, filter, compute tab counts/facets, sort, and optionally paginate user receipts."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        rows = connection.execute(
            """
            SELECT *
            FROM receipts
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (user_id,),
        ).fetchall()

        all_items = []
        for row in rows:
            record = dict(row)
            result_json = record.pop("result_json", None)
            parsed = json.loads(result_json) if result_json else {}
            hydrated = _hydrate_receipt_record(parsed, record, connection)
            rec_block = hydrated.get("receipt") or {}
            dup_block = rec_block.get("duplicate") or {}

            item = {
                **hydrated,
                "receipt_id": record["receipt_id"],
                "merchant": record["merchant"],
                "invoice_number": record["receipt_number"],
                "currency": rec_block.get("currency"),
                "currency_symbol": rec_block.get("currency_symbol"),
                "currency_needs_review": bool(rec_block.get("currency_needs_review")),
                "date": record["receipt_date"],
                "receipt_date": hydrated.get("receipt_date"),
                "receipt_date_valid": bool(hydrated.get("receipt_date_valid")),
                "raw_receipt_date": hydrated.get("raw_receipt_date"),
                "checked_at": hydrated.get("checked_at"),
                "total": record["total"],
                "total_minor_units": record.get("total_minor_units"),
                "review_status": record.get("review_status"),
                "reviewed_by": hydrated.get("reviewed_by"),
                "reviewed_at": hydrated.get("reviewed_at"),
                "review_note": record.get("review_note"),
                "duplicate_of": record.get("duplicate_of"),
                "duplicate_decision": record.get("duplicate_decision"),
                "duplicate_status": dup_block.get("status"),
                "status": record["status"],
                "created_at": record["created_at"],
            }
            all_items.append(item)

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

    base_matched = [it for it in all_items if _matches_filters(it, **filter_kwargs, apply_status=False)]
    tab_counts = {
        "all": len(base_matched),
        "passed": sum(1 for it in base_matched if (it.get("final_decision") or "needs_review") == "passed"),
        "needs_review": sum(1 for it in base_matched if (it.get("final_decision") or "needs_review") == "needs_review"),
        "rejected": sum(1 for it in base_matched if (it.get("final_decision") or "needs_review") == "rejected"),
        "duplicates": sum(1 for it in base_matched if _is_duplicate_tab_member(it)),
    }

    currencies_seen: set[str] = set()
    reviewers_seen: set[str] = set()
    flag_facets: dict[str, dict] = {}
    has_unconfirmed_currency = False
    for it in all_items:
        cur = it.get("currency")
        if cur:
            currencies_seen.add(cur)
        if it.get("currency_needs_review") or not cur:
            has_unconfirmed_currency = True
        rev = it.get("reviewed_by")
        if rev:
            reviewers_seen.add(str(rev))
        for fl in _extract_item_flag_reasons(it):
            k = fl["reason_key"]
            if k not in flag_facets:
                flag_facets[k] = {"reason_key": k, "label": fl["label"], "count": 0}
            flag_facets[k]["count"] += 1

    matched = [it for it in base_matched if _matches_filters(it, status=status, **filter_kwargs, apply_status=True)]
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
    """Return frontend-ready analysis results for this user with optional sorting and date filtering."""
    return query_receipts(
        user_id,
        sort=sort,
        date_field=date_field,
        date_from=date_from,
        date_to=date_to,
    )["items"]


def _compute_period_stats(items: list[dict]) -> dict:
    """Compute Dashboard period KPIs and attention metrics without cross-currency summing."""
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

    completed = [it for it in items if it.get("status") == "COMPLETED"]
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
        if isinstance(chk_dt, datetime) and isinstance(rev_dt, datetime):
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

        # Protected value: rejected + duplicate receipts (counted once per receipt per currency)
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
            # Spend by currency: non-rejected, non-duplicate receipts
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


def get_period_stats(
    user_id: str,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    compare: bool = False,
) -> dict:
    current_items = query_receipts(
        user_id,
        checked_from=date_from,
        checked_to=date_to,
    )["items"]
    stats = _compute_period_stats(current_items)

    previous_period = None
    period_meta = {"from": date_from, "to": date_to, "prev_from": None, "prev_to": None}

    if compare and date_from and date_to:
        from_dt = _parse_filter_bound(date_from, is_end=False)
        to_dt = _parse_filter_bound(date_to, is_end=True)
        if isinstance(from_dt, datetime) and isinstance(to_dt, datetime) and to_dt >= from_dt:
            span = to_dt - from_dt
            prev_to_dt = from_dt - timedelta(microseconds=1)
            prev_from_dt = prev_to_dt - span
            prev_from_iso = prev_from_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            prev_to_iso = prev_to_dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            period_meta["prev_from"] = prev_from_iso[:10]
            period_meta["prev_to"] = prev_to_iso[:10]
            prev_items = query_receipts(
                user_id,
                checked_from=prev_from_iso,
                checked_to=prev_to_iso,
            )["items"]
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
        if it.get("status") == "COMPLETED"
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
            buckets_map[key] = {
                "date": key,
                "passed": 0,
                "needs_review": 0,
                "rejected": 0,
                "total": 0,
            }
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
    return {
        "bucket": bucket,
        "group_by": group_by,
        "series": series,
    }


def get_stats_flag_reasons(
    user_id: str,
    *,
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[dict]:
    items = [
        it
        for it in query_receipts(user_id, checked_from=date_from, checked_to=date_to)["items"]
        if it.get("status") == "COMPLETED"
    ]
    counts: dict[str, dict] = {}
    for it in items:
        for entry in _extract_item_flag_reasons(it):
            key = entry["reason_key"]
            if key not in counts:
                counts[key] = {
                    "reason_key": key,
                    "label": entry["label"],
                    "count": 0,
                }
            counts[key]["count"] += 1

    return sorted(counts.values(), key=lambda x: (-x["count"], x["label"]))


def find_exact_duplicate(
    sha256: str,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    exclude_ids: set[str] | None = None,
):
    excluded = set(exclude_ids or set())
    if exclude_receipt_id:
        excluded.add(exclude_receipt_id)

    exclude_clause = ""
    params: list[str] = [sha256, user_id]
    if excluded:
        placeholders = ", ".join("?" for _ in excluded)
        exclude_clause = f"AND receipt_id NOT IN ({placeholders})"
        params.extend(excluded)

    with get_connection() as connection:
        row = connection.execute(
            f"""
            SELECT receipt_id
            FROM receipts
            WHERE sha256 = ? AND user_id = ? {exclude_clause}
            ORDER BY created_at ASC
            LIMIT 1
            """,
            tuple(params),
        ).fetchone()

    return row["receipt_id"] if row else None


def get_dashboard_stats(user_id: str):
    """
    Count completed receipts by decision state, risk level, overrides, and duplicates.
    Confirmed duplicates are counted under confirmed_duplicates and rejected_as_duplicate,
    and excluded from checked/passed/payout totals.
    """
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
        if item.get("status") != "COMPLETED":
            continue

        dup_block = (item.get("receipt") or {}).get("duplicate") or {}
        dup_status = dup_block.get("status") or item.get("duplicate_status")
        is_confirmed_duplicate = (
            item.get("duplicate_decision") == "duplicate"
            or bool(item.get("duplicate_of"))
            or dup_status == "duplicate"
        )
        final_dec = item.get("final_decision") or "needs_review"
        sys_dec = item.get("system_decision")
        dec_source = item.get("decision_source") or "system"

        if dec_source == "user" and sys_dec and final_dec != sys_dec:
            counts["overridden"] += 1

        if is_confirmed_duplicate:
            counts["confirmed_duplicates"] += 1
            if final_dec == "rejected":
                counts["rejected"] += 1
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

def delete_receipt(receipt_id: str, user_id: str) -> dict | None:
    """Delete a receipt owned by user_id, clean up dismissal/reference rows, and return deleted metadata."""
    with get_connection() as connection:
        _ensure_receipt_columns(connection)
        row = connection.execute(
            """
            SELECT receipt_id, user_id, stored_filename, original_filename
            FROM receipts
            WHERE receipt_id = ? AND user_id = ?
            """,
            (receipt_id, user_id),
        ).fetchone()

        if row is None:
            return None

        connection.execute(
            """
            DELETE FROM duplicate_dismissals
            WHERE user_id = ? AND (receipt_id = ? OR matched_receipt_id = ?)
            """,
            (user_id, receipt_id, receipt_id),
        )
        connection.execute(
            """
            UPDATE receipts
            SET duplicate_of = NULL,
                duplicate_decision = CASE WHEN duplicate_of = ? THEN NULL ELSE duplicate_decision END,
                duplicate_status = CASE WHEN duplicate_of = ? THEN 'clear' ELSE duplicate_status END
            WHERE user_id = ? AND duplicate_of = ?
            """,
            (receipt_id, receipt_id, user_id, receipt_id),
        )
        connection.execute(
            """
            DELETE FROM receipts
            WHERE receipt_id = ? AND user_id = ?
            """,
            (receipt_id, user_id),
        )
        connection.commit()

    return dict(row)
