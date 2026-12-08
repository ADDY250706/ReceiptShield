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
    "currency": "USD",
    "total": 105.00,
}

upload_data = {"sha256": test_hash}

try:
    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                """
                INSERT INTO receipts (
                    receipt_id, owner_uid, user_id, original_filename,
                    stored_filename, file_type, file_size,
                    sha256, merchant, receipt_number,
                    receipt_date, currency, total, status, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                """,
                (
                    test_receipt_id,
                    test_user,
                    test_user,
                    "receipt.jpg",
                    f"originals/{test_user}/{test_receipt_id}.jpg",
                    "image/jpeg",
                    1000,
                    test_hash,
                    "test store",
                    "inv-1001",
                    "2026-12-03",
                    "USD",
                    105.00,
                    "COMPLETED",
                ),
            )

    result = detect_duplicates(upload_data, receipt, test_user)
    assert result["exact_file"]["status"] == "MATCH"
    assert result["exact_file"]["matched_receipt_deleted"] is False
    assert result["transaction"]["status"] == "MATCH"
    assert result["visual_similarity"]["status"] == "NOT_CHECKED"

    # Soft-deleting the original still matches, with matched_receipt_deleted=True
    with get_connection() as connection:
        connection.execute(
            "UPDATE receipts SET deleted_at = NOW(), deleted_by = %s, purge_after = NOW() + INTERVAL '30 days' WHERE receipt_id = %s",
            (test_user, test_receipt_id),
        )
    trashed_res = detect_duplicates(upload_data, receipt, test_user)
    assert trashed_res["exact_file"]["status"] == "MATCH"
    assert trashed_res["exact_file"]["matched_receipt_deleted"] is True
    assert trashed_res["transaction"]["status"] == "MATCH"
    assert trashed_res["transaction"]["matched_receipt_deleted"] is True

    # Another user must not see the first user's duplicate.
    other_user_result = detect_duplicates(upload_data, receipt, "another-user")
    assert other_user_result["exact_file"]["status"] == "CLEAR"
    assert other_user_result["transaction"]["status"] == "CLEAR"

    print("ALL DUPLICATE DETECTION TESTS PASSED")
finally:
    with get_connection() as connection:
        connection.execute("DELETE FROM receipts WHERE receipt_id = %s", (test_receipt_id,))
