
from decimal import Decimal, InvalidOperation

from backend.database import get_connection, find_exact_duplicate


def normalize_text(value):
    """Normalize text before comparing receipt fields."""

    if value is None:
        return None

    cleaned = " ".join(str(value).strip().lower().split())
    return cleaned or None


def normalize_amount(value):
    """Normalize monetary values for transaction comparison."""

    if value is None:
        return None

    try:
        return Decimal(str(value)).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError, TypeError):
        return None


def check_exact_duplicate(sha256: str, user_id: str):
    """Check whether this exact file was previously uploaded."""

    if not sha256 or not user_id:
        return {
            "status": "NOT_CHECKED",
            "matched_receipt_id": None
        }

    matched_id = find_exact_duplicate(sha256, user_id)

    return {
        "status": "MATCH" if matched_id else "CLEAR",
        "matched_receipt_id": matched_id
    }


def check_transaction_duplicate(receipt: dict, user_id: str):
    """
    Find a previously uploaded receipt with matching transaction details.

    All four fields must be present before comparison.
    """

    merchant = normalize_text(receipt.get("merchant"))
    receipt_number = normalize_text(
        receipt.get("receipt_number")
    )
    receipt_date = normalize_text(receipt.get("date"))
    total = normalize_amount(receipt.get("total"))

    if not all([merchant, receipt_number, receipt_date]) or total is None:
        return {
            "status": "NOT_CHECKED",
            "matched_receipt_id": None,
            "message": "Insufficient transaction details for comparison."
        }

    with get_connection() as connection:
        row = connection.execute("""
            SELECT receipt_id
            FROM receipts
            WHERE user_id = ?
              AND LOWER(TRIM(merchant)) = ?
              AND LOWER(TRIM(receipt_number)) = ?
              AND receipt_date = ?
              AND total = ?
            ORDER BY created_at DESC
            LIMIT 1
        """, (
            user_id,
            merchant,
            receipt_number,
            receipt_date,
            float(total)
        )).fetchone()

    matched_id = row["receipt_id"] if row else None

    return {
        "status": "MATCH" if matched_id else "CLEAR",
        "matched_receipt_id": matched_id,
        "message": (
            "A receipt with matching transaction details was found."
            if matched_id
            else "No matching transaction was found."
        )
    }


def detect_duplicates(
    upload_data: dict,
    receipt: dict,
    user_id: str
):
    """Run exact-file and transaction duplicate checks."""

    exact = check_exact_duplicate(
        upload_data.get("sha256"),
        user_id
    )

    transaction = check_transaction_duplicate(
        receipt,
        user_id
    )

    return {
        "exact_file": exact,
        "transaction": transaction,
        "visual_similarity": {
            "status": "NOT_CHECKED",
            "similarity": None,
            "matched_receipt_id": None
        }
    }
