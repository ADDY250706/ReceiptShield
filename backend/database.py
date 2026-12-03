
import sqlite3
import json
from pathlib import Path
from datetime import datetime, timezone

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / "storage" / "receiptshield.db"


def get_connection():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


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
                total REAL,
                status TEXT NOT NULL DEFAULT 'PROCESSING',
                result_json TEXT,
                created_at TEXT NOT NULL
            )
        """)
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
        connection.execute("""
            INSERT INTO receipts (
                receipt_id, user_id, original_filename, stored_filename,
                file_type, file_size, sha256, status, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            upload_data["receipt_id"],
            user_id,
            upload_data["original_filename"],
            upload_data["stored_filename"],
            upload_data["file_type"],
            upload_data["file_size"],
            upload_data["sha256"],
            "PROCESSING",
            created_at
        ))


def update_receipt_result(
    receipt_id: str,
    user_id: str,
    result: dict,
    status: str = "COMPLETED"
):
    receipt = result.get("receipt", result)

    merchant = receipt.get("merchant")
    receipt_number = (
        receipt.get("invoice_number")
        or receipt.get("receipt_number")
    )
    receipt_date = receipt.get("date")
    total = receipt.get("total")

    result_json = json.dumps(result, default=str)

    with get_connection() as connection:
        connection.execute("""
            UPDATE receipts
            SET merchant = ?, receipt_number = ?, receipt_date = ?,
                total = ?, status = ?, result_json = ?
            WHERE receipt_id = ? AND user_id = ?
        """, (
            merchant, receipt_number, receipt_date, total,
            status, result_json, receipt_id, user_id
        ))


def get_receipt(receipt_id: str, user_id: str):
    with get_connection() as connection:
        row = connection.execute("""
            SELECT *
            FROM receipts
            WHERE receipt_id = ? AND user_id = ?
        """, (receipt_id, user_id)).fetchone()

    if row is None:
        return None

    receipt = dict(row)
    receipt["result"] = (
        json.loads(receipt["result_json"])
        if receipt["result_json"] else None
    )
    del receipt["result_json"]
    return receipt


def list_receipts(user_id: str):
    """Return frontend-ready analysis results for this user, newest first."""
    with get_connection() as connection:
        rows = connection.execute("""
            SELECT *
            FROM receipts
            WHERE user_id = ?
            ORDER BY created_at DESC
        """, (user_id,)).fetchall()

    history = []

    for row in rows:
        record = dict(row)
        result_json = record.pop("result_json", None)
        result = json.loads(result_json) if result_json else {}

        # Keep analysis fields at the top level, as the frontend expects.
        history.append({
            **result,
            "receipt_id": record["receipt_id"],
            "merchant": record["merchant"],
            "invoice_number": record["receipt_number"],
            "currency": (result.get("receipt") or {}).get("currency"),
            "date": record["receipt_date"],
            "total": record["total"],
            "status": record["status"],
            "created_at": record["created_at"],
        })

    return history


def find_exact_duplicate(sha256: str, user_id: str):
    with get_connection() as connection:
        row = connection.execute("""
            SELECT receipt_id
            FROM receipts
            WHERE sha256 = ? AND user_id = ?
            LIMIT 1
        """, (sha256, user_id)).fetchone()

    return row["receipt_id"] if row else None


def get_dashboard_stats(user_id: str):
    """Count completed receipts by their actual risk level."""
    receipts = list_receipts(user_id)

    counts = {
        "checked": 0,
        "low_risk": 0,
        "needs_review": 0,
        "high_risk": 0,
    }

    for item in receipts:
        if item.get("status") != "COMPLETED":
            continue

        counts["checked"] += 1
        level = (item.get("risk") or {}).get("level")

        if level == "LOW_RISK":
            counts["low_risk"] += 1
        elif level == "REVIEW_REQUIRED":
            counts["needs_review"] += 1
        elif level == "HIGH_RISK":
            counts["high_risk"] += 1

    return counts
