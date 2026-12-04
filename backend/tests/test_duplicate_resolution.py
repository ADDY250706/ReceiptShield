import os
import sys
import uuid

import cv2
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from backend import database
from backend.auth import get_current_user
from backend.duplicate_detector import detect_duplicates
from backend.main import app


def _make_test_image(path: str, seed: int = 1) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img = np.zeros((120, 120, 3), dtype=np.uint8)
    for y in range(120):
        for x in range(120):
            img[y, x] = ((x * (seed + 3) + y * 5) % 255, (x + y * (seed + 2)) % 255, (y * 7) % 255)
    cv2.imwrite(path, img)


def _insert_receipt(
    *,
    receipt_id: str,
    user_id: str,
    created_at: str,
    merchant: str,
    date: str,
    total: float,
    currency: str = "INR",
    currency_symbol: str = "₹",
    invoice_number: str = "INV-100",
    file_hash: str,
    stored_path: str,
    verification: dict,
    risk_score: int = 45,
    risk_level: str = "medium",
    risk_reasons: list[str] | None = None,
) -> None:
    stored_filename = os.path.basename(stored_path)
    upload_data = {
        "receipt_id": receipt_id,
        "original_filename": stored_filename,
        "stored_filename": stored_filename,
        "file_type": "image/png",
        "file_size": os.path.getsize(stored_path) if os.path.exists(stored_path) else 100,
        "sha256": file_hash,
    }
    analysis = {
        "receipt_id": receipt_id,
        "status": "COMPLETED",
        "created_at": created_at,
        "receipt": {
            "merchant": merchant,
            "date": date,
            "total": total,
            "subtotal": total,
            "tax": 0.0,
            "currency": currency,
            "currency_symbol": currency_symbol,
            "invoice_number": invoice_number,
            "items": [],
        },
        "verification": verification,
        "risk": {
            "score": risk_score,
            "level": risk_level,
            "reasons": risk_reasons or [],
        },
        "file": {
            "filename": stored_filename,
            "stored_filename": stored_filename,
            "sha256": file_hash,
            "stored_path": stored_path,
        },
    }
    database.create_receipt(upload_data, user_id)
    database.update_receipt_result(receipt_id, user_id, analysis, status="COMPLETED")
    conn = database.get_connection()
    try:
        conn.execute(
            "UPDATE receipts SET created_at = ? WHERE receipt_id = ?",
            (created_at, receipt_id),
        )
        conn.commit()
    finally:
        conn.close()


def _cleanup_test_data(receipt_ids: list[str], user_ids: list[str], file_paths: list[str]) -> None:
    conn = database.get_connection()
    try:
        cur = conn.cursor()
        if receipt_ids:
            placeholders = ",".join("?" for _ in receipt_ids)
            cur.execute(
                f"DELETE FROM duplicate_dismissals WHERE receipt_id IN ({placeholders}) OR matched_receipt_id IN ({placeholders})",
                receipt_ids + receipt_ids,
            )
            cur.execute(f"DELETE FROM receipts WHERE receipt_id IN ({placeholders})", receipt_ids)
        if user_ids:
            placeholders = ",".join("?" for _ in user_ids)
            cur.execute(f"DELETE FROM duplicate_dismissals WHERE user_id IN ({placeholders})", user_ids)
            cur.execute(f"DELETE FROM receipts WHERE user_id IN ({placeholders})", user_ids)
        conn.commit()
    finally:
        conn.close()

    for path in file_paths:
        if path and os.path.exists(path):
            try:
                os.remove(path)
            except OSError:
                pass


def run_tests() -> None:
    database.initialize_db()

    tag = uuid.uuid4().hex[:8]
    owner_id = f"test-owner-{tag}"
    other_id = f"test-other-{tag}"

    orig_id = f"test-orig-{tag}"
    dup_exact_id = f"test-dup-exact-{tag}"
    dup_tx_id = f"test-dup-tx-{tag}"
    vis_orig_id = f"test-vis-orig-{tag}"
    dup_visual_id = f"test-dup-vis-{tag}"
    receipt_ids = [orig_id, dup_exact_id, dup_tx_id, vis_orig_id, dup_visual_id]

    img_orig = os.path.abspath(f"storage/originals/test_dup_orig_{tag}.png")
    img_tx = os.path.abspath(f"storage/originals/test_dup_tx_{tag}.png")
    img_vis_orig = os.path.abspath(f"storage/originals/test_dup_vis_orig_{tag}.png")
    img_vis = os.path.abspath(f"storage/originals/test_dup_vis_{tag}.png")
    created_files = [img_orig, img_tx, img_vis_orig, img_vis]

    _make_test_image(img_orig, seed=1)
    _make_test_image(img_tx, seed=7)
    _make_test_image(img_vis_orig, seed=13)
    _make_test_image(img_vis, seed=13)

    shared_hash = f"hash-shared-{tag}"
    tx_hash = f"hash-tx-{tag}"
    vis_orig_hash = f"hash-vis-orig-{tag}"
    vis_hash = f"hash-vis-{tag}"

    current_actor = {"uid": owner_id, "email": f"{owner_id}@example.com"}
    app.dependency_overrides[get_current_user] = lambda: current_actor
    client = TestClient(app)

    try:
        t1 = "2026-12-01T10:00:00+00:00"
        t2 = "2026-12-01T10:05:00+00:00"
        t3 = "2026-12-01T10:10:00+00:00"
        t4 = "2026-12-01T10:15:00+00:00"

        _insert_receipt(
            receipt_id=orig_id,
            user_id=owner_id,
            created_at=t1,
            merchant="Garam Dharam",
            date="2026-12-01",
            total=563.0,
            invoice_number="GD-001",
            file_hash=shared_hash,
            stored_path=img_orig,
            verification={
                "status": "VERIFIED",
                "duplicate": {
                    "status": "CLEAR",
                    "exact_file": {"status": "CLEAR"},
                    "transaction": {"status": "CLEAR"},
                    "visual_similarity": {"status": "CLEAR"},
                },
            },
            risk_score=10,
            risk_level="low",
            risk_reasons=[],
        )

        _insert_receipt(
            receipt_id=dup_exact_id,
            user_id=owner_id,
            created_at=t2,
            merchant="Garam Dharam",
            date="2026-12-01",
            total=563.0,
            invoice_number="GD-001",
            file_hash=shared_hash,
            stored_path=img_orig,
            verification={
                "status": "NEEDS_REVIEW",
                "duplicate": {
                    "status": "MATCH",
                    "exact_file": {"status": "MATCH", "matched_receipt_id": orig_id, "similarity": 1.0},
                    "transaction": {"status": "CLEAR"},
                    "visual_similarity": {"status": "CLEAR"},
                },
            },
            risk_score=80,
            risk_level="high",
            risk_reasons=["Duplicate receipt file detected"],
        )

        _insert_receipt(
            receipt_id=dup_tx_id,
            user_id=owner_id,
            created_at=t3,
            merchant="Garam Dharam",
            date="2026-12-01",
            total=563.0,
            invoice_number="GD-002",
            file_hash=tx_hash,
            stored_path=img_tx,
            verification={
                "status": "NEEDS_REVIEW",
                "duplicate": {
                    "status": "MATCH",
                    "exact_file": {"status": "CLEAR"},
                    "transaction": {"status": "MATCH", "matched_receipt_id": dup_exact_id},
                    "visual_similarity": {"status": "MATCH", "matched_receipt_id": orig_id, "similarity": 0.92},
                },
            },
            risk_score=65,
            risk_level="high",
            risk_reasons=["Same transaction detected", "Visually similar receipt detected"],
        )

        _insert_receipt(
            receipt_id=vis_orig_id,
            user_id=owner_id,
            created_at=t3,
            merchant="Northwind Tea",
            date="2026-12-02",
            total=85.0,
            invoice_number="NW-1",
            file_hash=vis_orig_hash,
            stored_path=img_vis_orig,
            verification={
                "status": "VERIFIED",
                "duplicate": {
                    "status": "CLEAR",
                    "exact_file": {"status": "CLEAR"},
                    "transaction": {"status": "CLEAR"},
                    "visual_similarity": {"status": "CLEAR"},
                },
            },
            risk_score=10,
            risk_level="low",
            risk_reasons=[],
        )

        _insert_receipt(
            receipt_id=dup_visual_id,
            user_id=owner_id,
            created_at=t4,
            merchant="Other Cafe",
            date="2026-12-02",
            total=120.0,
            invoice_number="OC-9",
            file_hash=vis_hash,
            stored_path=img_vis,
            verification={
                "status": "NEEDS_REVIEW",
                "duplicate": {
                    "status": "MATCH",
                    "exact_file": {"status": "CLEAR"},
                    "transaction": {"status": "CLEAR"},
                    "visual_similarity": {"status": "MATCH", "matched_receipt_id": vis_orig_id, "similarity": 0.96},
                },
            },
            risk_score=55,
            risk_level="medium",
            risk_reasons=["Visually similar receipt detected"],
        )

        # 1. Validation & Auth checks
        r_404 = client.post(
            "/api/receipts/nonexistent-id-xyz/duplicate-decision",
            json={"decision": "duplicate", "original_id": orig_id},
        )
        assert r_404.status_code == 404, f"Expected 404, got {r_404.status_code}: {r_404.text}"

        current_actor["uid"] = other_id
        r_403 = client.post(
            f"/api/receipts/{dup_exact_id}/duplicate-decision",
            json={"decision": "duplicate", "original_id": orig_id},
        )
        assert r_403.status_code == 403, f"Expected 403, got {r_403.status_code}: {r_403.text}"
        current_actor["uid"] = owner_id

        r_422_orig = client.post(
            f"/api/receipts/{dup_exact_id}/duplicate-decision",
            json={"decision": "duplicate"},
        )
        assert r_422_orig.status_code == 422, f"Expected 422 missing original_id, got {r_422_orig.status_code}"

        r_422_self = client.post(
            f"/api/receipts/{dup_exact_id}/duplicate-decision",
            json={"decision": "duplicate", "original_id": dup_exact_id},
        )
        assert r_422_self.status_code == 422, f"Expected 422 self-duplicate, got {r_422_self.status_code}"

        r_422_note = client.post(
            f"/api/receipts/{dup_exact_id}/duplicate-decision",
            json={"decision": "not_duplicate", "note": "   "},
        )
        assert r_422_note.status_code == 422, f"Expected 422 blank note, got {r_422_note.status_code}"

        # 2. Hydrated match details, types, similarity 0-1, summary, earliest-first ordering
        r_tx = client.get(f"/api/receipts/{dup_tx_id}")
        assert r_tx.status_code == 200, r_tx.text
        tx_body = r_tx.json()
        dup_block = tx_body["receipt"]["duplicate"]
        assert dup_block["status"] == "unresolved", dup_block
        matches = dup_block["matches"]
        assert len(matches) == 2, matches
        # Earliest upload (orig_id at t1) should come before dup_exact_id (t2)
        assert matches[0]["matched_receipt_id"] == orig_id, matches
        assert matches[0]["match_type"] == "visual", matches[0]
        assert 0.0 <= matches[0]["similarity"] <= 1.0, matches[0]
        assert matches[0]["summary"]["merchant"] == "Garam Dharam", matches[0]["summary"]
        assert matches[0]["summary"]["currency"] == "INR", matches[0]["summary"]
        assert matches[0]["summary"]["invoice_number"] == "GD-001", matches[0]["summary"]
        assert matches[0]["summary"]["uploaded_at"] == t1, matches[0]["summary"]
        assert matches[0]["summary"]["image_url"], matches[0]["summary"]
        assert matches[1]["matched_receipt_id"] == dup_exact_id, matches
        assert matches[1]["match_type"] == "same_transaction", matches[1]

        # 3. Block approving while unresolved (409 "Resolve the duplicate first")
        r_block = client.patch(
            f"/api/receipts/{dup_exact_id}/review",
            json={"decision": "approved", "note": "Trying early approve"},
        )
        assert r_block.status_code == 409, f"Expected 409, got {r_block.status_code}: {r_block.text}"
        assert r_block.json()["detail"] == "Resolve the duplicate first", r_block.json()

        # 4. Initial stats
        r_stats0 = client.get("/api/dashboard/stats")
        assert r_stats0.status_code == 200, r_stats0.text
        stats0 = r_stats0.json()
        assert stats0["checked"] == 5, stats0
        assert stats0["pending_duplicates"] == 3, stats0
        assert stats0["confirmed_duplicates"] == 0, stats0

        # 5. Mark dup_visual_id as "not_duplicate"
        r_not_dup = client.post(
            f"/api/receipts/{dup_visual_id}/duplicate-decision",
            json={"decision": "not_duplicate", "note": "Different cafe using same background"},
        )
        assert r_not_dup.status_code == 200, r_not_dup.text
        nd_body = r_not_dup.json()
        assert nd_body["receipt"]["duplicate"]["status"] == "not_duplicate", nd_body["receipt"]["duplicate"]
        assert nd_body["receipt"]["duplicate"]["decided_by"] == f"{owner_id}@example.com"
        assert nd_body["receipt"]["duplicate"]["decided_at"]
        assert nd_body["risk"]["score"] < 55, nd_body["risk"]
        assert not any("similar" in r.lower() or "duplicate" in r.lower() for r in nd_body["risk"]["reasons"]), nd_body["risk"]

        # Pair dismissal remembered in detect_duplicates
        redetect = detect_duplicates(
            {"sha256": vis_hash, "stored_path": img_vis},
            {"merchant": "Other Cafe", "date": "2026-12-02", "total": 120.0},
            owner_id,
            exclude_receipt_id=dup_visual_id,
        )
        assert redetect["visual_similarity"]["status"] == "CLEAR", redetect

        # Approving dup_visual_id is now unblocked
        r_approve_nd = client.patch(
            f"/api/receipts/{dup_visual_id}/review",
            json={"decision": "approved", "note": "Verified unique"},
        )
        assert r_approve_nd.status_code == 200, r_approve_nd.text

        # 6. Mark dup_exact_id as "duplicate" of orig_id
        r_confirm = client.post(
            f"/api/receipts/{dup_exact_id}/duplicate-decision",
            json={"decision": "duplicate", "original_id": orig_id},
        )
        assert r_confirm.status_code == 200, r_confirm.text
        cf_body = r_confirm.json()
        assert cf_body["duplicate_of"] == orig_id
        assert cf_body["receipt"]["duplicate"]["status"] == "duplicate"
        assert cf_body["receipt"]["duplicate"]["original_id"] == orig_id
        assert cf_body["receipt"]["duplicate"]["decided_by"] == f"{owner_id}@example.com"
        assert cf_body["receipt"]["duplicate"]["decided_at"]

        # Row kept in DB for audit
        assert database.get_receipt_by_id(dup_exact_id) is not None

        # Stats & non-duplicate totals exclude confirmed duplicate
        r_stats1 = client.get("/api/dashboard/stats")
        assert r_stats1.status_code == 200
        stats1 = r_stats1.json()
        assert stats1["checked"] == 4, stats1
        assert stats1["pending_duplicates"] == 1, stats1
        assert stats1["confirmed_duplicates"] == 1, stats1

        r_list = client.get("/api/receipts")
        assert r_list.status_code == 200
        items = r_list.json()
        non_dup_total = sum(float(item["receipt"]["total"]) for item in items if not item.get("duplicate_of"))
        expected_after_confirm = 563.0 + 563.0 + 85.0 + 120.0
        assert abs(non_dup_total - expected_after_confirm) < 0.01, f"{non_dup_total} != {expected_after_confirm}"

        # 7. Undo duplicate decision -> restores unresolved state, matches, risk, and stats
        r_undo = client.post(f"/api/receipts/{dup_exact_id}/duplicate-decision/undo")
        assert r_undo.status_code == 200, r_undo.text
        undo_body = r_undo.json()
        assert undo_body.get("duplicate_of") is None
        assert undo_body["receipt"]["duplicate"]["status"] == "unresolved"
        assert undo_body["risk"]["score"] == 80
        assert len(undo_body["receipt"]["duplicate"]["matches"]) == 1

        r_stats2 = client.get("/api/dashboard/stats")
        assert r_stats2.status_code == 200
        stats2 = r_stats2.json()
        assert stats2["checked"] == 5, stats2
        assert stats2["pending_duplicates"] == 2, stats2
        assert stats2["confirmed_duplicates"] == 0, stats2

        # Review approval blocked again once undone
        r_reblock = client.patch(
            f"/api/receipts/{dup_exact_id}/review",
            json={"decision": "approved"},
        )
        assert r_reblock.status_code == 409, r_reblock.text

        print("ALL test_duplicate_resolution ASSERTIONS PASSED!")
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        _cleanup_test_data(receipt_ids, [owner_id, other_id], created_files)


if __name__ == "__main__":
    run_tests()
