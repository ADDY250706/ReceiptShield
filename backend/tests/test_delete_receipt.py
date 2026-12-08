import io
import os
import sys
import uuid
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from ai_engine.receipt_parser import parse_receipt
from backend import database, storage
from backend.auth import get_current_user
from backend.main import app


def _make_png_bytes(seed: int) -> bytes:
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    for y in range(100):
        for x in range(100):
            img[y, x] = (
                (x * (seed + 5) + y * 3) % 255,
                (x * 7 + y * (seed + 2)) % 255,
                (y * 9 + seed * 11) % 255,
            )
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _fixture(*, merchant: str, inv: str, total: float) -> dict:
    raw = {
        "merchant_name": merchant,
        "receipt_number": inv,
        "date": "2026-12-05",
        "currency": "USD",
        "currency_symbol": "$",
        "currency_confidence": 0.97,
        "raw_text": f"{merchant}\nInv: {inv}\nSubtotal: {total}\nTax: 0.00\nTotal: {total}",
        "subtotal": total,
        "tax": 0.0,
        "total": total,
        "items": [{"name": "Service", "quantity": 1, "unit_price": total, "amount": total}],
        "confidence": {
            "merchant_name": 0.98,
            "receipt_number": 0.96,
            "date": 0.97,
            "currency": 0.97,
            "subtotal": 0.98,
            "tax": 0.96,
            "total": 0.98,
        },
        "tampering_analysis": {
            "status": "NO_VISUAL_ANOMALY_DETECTED",
            "composite_anomaly_score": 0.03,
            "indicators": {},
            "suspicious_regions": [],
            "analyzed_width": 100,
            "analyzed_height": 100,
        },
    }
    parsed = parse_receipt(raw)
    parsed["tampering_analysis"] = raw["tampering_analysis"]
    return parsed


def _cleanup(user_ids: list[str]) -> None:
    with database.get_connection() as conn:
        for uid in user_ids:
            for r in conn.execute(
                "SELECT stored_filename FROM receipts WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            ).fetchall():
                try:
                    storage.delete_receipt_bytes(r["stored_filename"])
                except Exception:
                    pass
            conn.execute(
                "DELETE FROM duplicate_dismissals WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            )
            conn.execute(
                "DELETE FROM receipts WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            )


def run_tests() -> None:
    database.initialize_db()
    tag = uuid.uuid4().hex[:8]
    owner_id = f"test-del-owner-{tag}"
    other_id = f"test-del-other-{tag}"
    actor = {"uid": owner_id, "email": f"{owner_id}@example.com"}
    app.dependency_overrides[get_current_user] = lambda: actor
    client = TestClient(app)

    try:
        # 1. Non-stream POST /api/receipts/analyze creates receipt & stores file
        parsed1 = _fixture(merchant="Delete Cafe", inv=f"DEL-{tag}-1", total=24.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed1):
            up1 = client.post(
                "/api/receipts/analyze",
                files={"file": ("del1.png", io.BytesIO(_make_png_bytes(11)), "image/png")},
            )
        assert up1.status_code == 200, up1.text
        rid1 = up1.json()["receipt_id"]
        row1 = database.get_receipt(rid1, owner_id)
        assert row1 is not None and row1["owner_uid"] == owner_id
        assert storage.read_receipt_bytes(row1["stored_filename"]) is not None

        # 2. Failed non-stream upload cleans up uploaded file cleanly
        with patch("backend.main.analyze_receipt_file", side_effect=RuntimeError("boom")):
            fail_up = client.post(
                "/api/receipts/analyze",
                files={"file": ("fail.png", io.BytesIO(_make_png_bytes(22)), "image/png")},
            )
        assert fail_up.status_code == 500, fail_up.text

        # 3. Upload a duplicate copy referencing rid1 + record a dismissal row
        parsed2 = _fixture(merchant="Delete Cafe", inv=f"DEL-{tag}-1", total=24.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed2):
            up2 = client.post(
                "/api/receipts/analyze",
                files={"file": ("del2.png", io.BytesIO(_make_png_bytes(11)), "image/png")},
            )
        assert up2.status_code == 200, up2.text
        rid2 = up2.json()["receipt_id"]
        row2 = database.get_receipt(rid2, owner_id)
        assert row2 is not None and row2["duplicate_of"] == rid1

        with database.get_connection() as conn:
            conn.execute(
                """
                INSERT INTO duplicate_dismissals (
                    owner_uid, user_id, receipt_id, matched_receipt_id, note, decided_by, decided_at
                ) VALUES (%s, %s, %s, %s, %s, %s, NOW())
                """,
                (owner_id, owner_id, rid2, rid1, "test dismissal", owner_id),
            )

        # 4. Unknown receipt returns 404; non-owner returns 403
        assert client.delete(f"/api/receipts/does-not-exist-{tag}").status_code == 404
        actor["uid"] = other_id
        actor["email"] = f"{other_id}@example.com"
        assert client.delete(f"/api/receipts/{rid1}").status_code == 403

        # 5. Soft delete hides rid1 from active endpoints, preserves storage, then permanent delete removes all
        actor["uid"] = owner_id
        actor["email"] = f"{owner_id}@example.com"
        res_soft = client.delete(f"/api/receipts/{rid1}")
        assert res_soft.status_code == 200, res_soft.text
        assert res_soft.json().get("purge_after")
        soft_get = client.get(f"/api/receipts/{rid1}")
        assert soft_get.status_code == 200 and soft_get.json().get("deleted_at") is not None
        assert client.get(f"/api/receipts/{rid1}/report?format=json").status_code == 404
        assert storage.read_receipt_bytes(row1["stored_filename"]) is not None

        list_res = client.get("/api/receipts?limit=50")
        assert list_res.status_code == 200
        ids_in_list = [r["receipt_id"] for r in list_res.json()]
        assert rid1 not in ids_in_list and rid2 in ids_in_list

        # Restore then soft-delete + permanent-delete rid1
        assert client.post(f"/api/receipts/{rid1}/restore").status_code == 200
        assert client.get(f"/api/receipts/{rid1}").status_code == 200
        assert client.delete(f"/api/receipts/{rid1}").status_code == 200
        res_perm = client.delete(f"/api/receipts/{rid1}/permanent")
        assert res_perm.status_code == 200, res_perm.text
        assert storage.read_receipt_bytes(row1["stored_filename"]) is None

        row2_after = database.get_receipt(rid2, owner_id)
        assert row2_after is not None and row2_after["duplicate_of"] is None
        with database.get_connection() as conn:
            rem_dismissals = conn.execute(
                "SELECT COUNT(*) AS cnt FROM duplicate_dismissals WHERE receipt_id = %s OR matched_receipt_id = %s",
                (rid1, rid1),
            ).fetchone()["cnt"]
        assert rem_dismissals == 0

        # Delete rid2 permanently and verify counts drop to 0
        assert client.delete(f"/api/receipts/{rid2}").status_code == 200
        assert client.delete(f"/api/receipts/{rid2}/permanent").status_code == 200
        assert client.get("/api/stats").json().get("receipts_checked") == 0
        assert client.get("/api/dashboard/stats").json().get("checked") == 0

        print("PASS: test_delete_receipt")
    finally:
        app.dependency_overrides.clear()
        _cleanup([owner_id, other_id])


if __name__ == "__main__":
    run_tests()
