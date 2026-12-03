
import sqlite3
import json
from pathlib import Path
from datetime import datetime, timezone

# Project root: D:\ReceiptShield
PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = PROJECT_ROOT / "storage" / "receiptshield.db"


def get_connection():
    """Create and return a database connection."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")

    return connection


def initialize_db():
    """Create the receipts table and indexes if they don't exist."""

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

        # Speeds up user-specific receipt history.
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_receipts_user_created
            ON receipts(user_id, created_at)
        """)

        # Speeds up duplicate-file checks.
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_receipts_user_sha256
            ON receipts(user_id, sha256)
        """)


def create_receipt(upload_data: dict, user_id: str):
    """Save the uploaded receipt's initial metadata."""

    created_at = datetime.now(timezone.utc).isoformat()

    with get_connection() as connection:
        connection.execute("""
            INSERT INTO receipts (
                receipt_id,
                user_id,
                original_filename,
                stored_filename,
                file_type,
                file_size,
                sha256,
                status,
                created_at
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
    """Save the AI and verification results for a receipt."""

    receipt = result.get("receipt", result)

    merchant = receipt.get("merchant")
    receipt_number = receipt.get("receipt_number")
    receipt_date = receipt.get("date")
    total = receipt.get("total")

    result_json = json.dumps(result, default=str)

    with get_connection() as connection:
        connection.execute("""
            UPDATE receipts
            SET merchant = ?,
                receipt_number = ?,
                receipt_date = ?,
                total = ?,
                status = ?,
                result_json = ?
            WHERE receipt_id = ? AND user_id = ?
        """, (
            merchant,
            receipt_number,
            receipt_date,
            total,
            status,
            result_json,
            receipt_id,
            user_id
        ))


def get_receipt(receipt_id: str, user_id: str):
    """Retrieve one receipt, but only if it belongs to this user."""

    with get_connection() as connection:
        row = connection.execute("""
            SELECT *
            FROM receipts
            WHERE receipt_id = ? AND user_id = ?
        """, (receipt_id, user_id)).fetchone()

    if row is None:
        return None

    receipt = dict(row)

    if receipt["result_json"]:
        receipt["result"] = json.loads(receipt["result_json"])
    else:
        receipt["result"] = None

    del receipt["result_json"]
    return receipt


def list_receipts(user_id: str):
    """Return the authenticated user's receipts, newest first."""

    with get_connection() as connection:
        rows = connection.execute("""
            SELECT *
            FROM receipts
            WHERE user_id = ?
            ORDER BY created_at DESC
        """, (user_id,)).fetchall()

    return [dict(row) for row in rows]


def find_exact_duplicate(sha256: str, user_id: str):
    """Find an earlier receipt with the same file hash for this user."""

    with get_connection() as connection:
        row = connection.execute("""
            SELECT receipt_id
            FROM receipts
            WHERE sha256 = ?
              AND user_id = ?
            LIMIT 1
        """, (sha256, user_id)).fetchone()

    return row["receipt_id"] if row else None


def get_dashboard_stats(user_id: str):
    """Calculate dashboard counts for one user."""

    with get_connection() as connection:
        rows = connection.execute("""
            SELECT status, COUNT(*) AS count
            FROM receipts
            WHERE user_id = ?
            GROUP BY status
        """, (user_id,)).fetchall()

    counts = {row["status"]: row["count"] for row in rows}

    return {
        "checked": counts.get("COMPLETED", 0),
        "low_risk": counts.get("LOW_RISK", 0),
        "needs_review": counts.get("REVIEW_REQUIRED", 0),
        "high_risk": counts.get("HIGH_RISK", 0)
    }
