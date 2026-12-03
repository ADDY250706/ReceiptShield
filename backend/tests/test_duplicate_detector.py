
from uuid import uuid4

from backend.database import get_connection
from backend.duplicate_detector import detect_duplicates


test_user = "duplicate-test-" + uuid4().hex
test_receipt_id = uuid4().hex
test_hash = uuid4().hex

receipt = {
    "merchant": "Test Store",
    "receipt_number": "INV-1001",
    "date": "2026-12-03",
    "total": 105.00
}

upload_data = {"sha256": test_hash}

try:
    # Insert a previously uploaded receipt.
    with get_connection() as connection:
        connection.execute("""
            INSERT INTO receipts (
                receipt_id, user_id, original_filename,
                stored_filename, file_type, file_size,
                sha256, merchant, receipt_number,
                receipt_date, total, status, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            test_receipt_id,
            test_user,
            "receipt.jpg",
            "stored.jpg",
            "image/jpeg",
            1000,
            test_hash,
            "test store",
            "inv-1001",
            "2026-12-03",
            105.00,
            "COMPLETED",
            "2026-12-03T12:00:00+00:00"
        ))

    result = detect_duplicates(upload_data, receipt, test_user)

    assert result["exact_file"]["status"] == "MATCH"
    assert result["transaction"]["status"] == "MATCH"
    assert result["visual_similarity"]["status"] == "NOT_CHECKED"

    # Another user must not see the first user's duplicate.
    other_user_result = detect_duplicates(
        upload_data, receipt, "another-user"
    )

    assert other_user_result["exact_file"]["status"] == "CLEAR"
    assert other_user_result["transaction"]["status"] == "CLEAR"

    print("ALL DUPLICATE DETECTION TESTS PASSED")

finally:
    with get_connection() as connection:
        connection.execute(
            "DELETE FROM receipts WHERE receipt_id = ?",
            (test_receipt_id,)
        )
