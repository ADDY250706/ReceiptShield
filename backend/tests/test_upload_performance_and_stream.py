import io
import json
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
                (x * (seed + 7) + y * 3) % 255,
                (x * 3 + y * (seed + 2)) % 255,
                (y * 11 + seed * 5) % 255,
            )
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in text.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_name = "message"
        data_lines = []
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            events.append((ev_name, json.loads("\n".join(data_lines))))
    return events


def _fixture(
    *,
    merchant: str,
    inv: str,
    subtotal: float,
    tax: float,
    total: float,
    tampered: bool = False,
) -> dict:
    raw = {
        "merchant_name": merchant,
        "receipt_number": inv,
        "date": "2026-12-04",
        "currency": "INR",
        "currency_symbol": "₹",
        "currency_confidence": 0.96,
        "raw_text": f"{merchant}\nInv: {inv}\nTotal: {total}",
        "subtotal": subtotal,
        "tax": tax,
        "total": total,
        "items": [{"name": "Item", "quantity": 1, "unit_price": subtotal, "amount": subtotal}],
        "confidence": {
            "merchant_name": 0.96,
            "receipt_number": 0.95,
            "date": 0.96,
            "currency": 0.96,
            "subtotal": 0.96,
            "tax": 0.96,
            "total": 0.96,
        },
        "tampering_analysis": {
            "status": "REVIEW_RECOMMENDED" if tampered else "NO_VISUAL_ANOMALY_DETECTED",
            "composite_anomaly_score": 0.65 if tampered else 0.04,
            "indicators": {},
            "suspicious_regions": [{"bbox": [10, 10, 40, 40]}] if tampered else [],
            "analyzed_width": 100,
            "analyzed_height": 100,
        },
    }
    parsed = parse_receipt(raw)
    parsed["tampering_analysis"] = raw["tampering_analysis"]
    return parsed


def _cleanup(uid: str) -> None:
    with database.get_connection() as conn:
        for r in conn.execute(
            "SELECT stored_filename FROM receipts WHERE COALESCE(owner_uid, user_id) = %s", (uid,)
        ).fetchall():
            try:
                storage.delete_receipt_bytes(r["stored_filename"])
            except Exception:
                pass
        conn.execute("DELETE FROM duplicate_dismissals WHERE COALESCE(owner_uid, user_id) = %s", (uid,))
        conn.execute("DELETE FROM receipts WHERE COALESCE(owner_uid, user_id) = %s", (uid,))


def run_tests() -> None:
    database.initialize_db()
    uid = f"test-stream-{uuid.uuid4().hex[:8]}"
    app.dependency_overrides[get_current_user] = lambda: {"uid": uid, "email": f"{uid}@example.com"}
    client = TestClient(app)

    try:
        clean_bytes = _make_png_bytes(seed=1)

        # 1. Clean receipt via SSE stream -> emits all 6 stages and passes
        clean_parsed = _fixture(merchant="Clean Cafe", inv="INV-1", subtotal=100.0, tax=10.0, total=110.0)
        with patch("backend.main.analyze_receipt_file", return_value=clean_parsed):
            resp1 = client.post(
                "/api/receipts/analyze/stream",
                files={"file": ("clean.png", io.BytesIO(clean_bytes), "image/png")},
            )
        assert resp1.status_code == 200, resp1.text
        assert "text/event-stream" in resp1.headers.get("content-type", "")
        events1 = _parse_sse(resp1.text)
        done_stages = {
            payload["stage"]
            for ev, payload in events1
            if ev == "stage" and payload.get("status") == "done"
        }
        assert {
            "uploading",
            "preprocessing",
            "extracting",
            "tampering",
            "verifying",
            "finalizing",
        }.issubset(done_stages), events1
        res1 = next(p for ev, p in events1 if ev == "result")
        assert res1["final_decision"] == "passed", res1
        clean_id = res1["receipt_id"]

        # Verify visual_dhash was persisted in Postgres for O(1) subsequent visual duplicate checks
        with database.get_connection() as conn:
            dhash_row = conn.execute(
                "SELECT visual_dhash FROM receipts WHERE receipt_id = %s", (clean_id,)
            ).fetchone()
            assert dhash_row and dhash_row["visual_dhash"], dhash_row

        # 2. Exact duplicate via SSE stream -> auto rejected
        with patch("backend.main.analyze_receipt_file", return_value=clean_parsed):
            resp2 = client.post(
                "/api/receipts/analyze/stream",
                files={"file": ("dup.png", io.BytesIO(clean_bytes), "image/png")},
            )
        res2 = next(p for ev, p in _parse_sse(resp2.text) if ev == "result")
        assert res2["final_decision"] == "rejected", res2
        assert res2["duplicate_of"] == clean_id, res2

        # 3. Arithmetic mismatch via SSE stream -> needs review
        bad_math = _fixture(merchant="Math Error", inv="INV-2", subtotal=100.0, tax=10.0, total=150.0)
        with patch("backend.main.analyze_receipt_file", return_value=bad_math):
            resp3 = client.post(
                "/api/receipts/analyze/stream",
                files={"file": ("math.png", io.BytesIO(_make_png_bytes(seed=2)), "image/png")},
            )
        res3 = next(p for ev, p in _parse_sse(resp3.text) if ev == "result")
        assert res3["verification"]["arithmetic"]["status"] == "MISMATCH", res3
        assert res3["final_decision"] == "needs_review", res3

        # 4. Tampered receipt via SSE stream -> needs review / visual anomaly flagged
        tamp = _fixture(
            merchant="Tampered Place",
            inv="INV-3",
            subtotal=100.0,
            tax=10.0,
            total=110.0,
            tampered=True,
        )
        with patch("backend.main.analyze_receipt_file", return_value=tamp):
            resp4 = client.post(
                "/api/receipts/analyze/stream",
                files={"file": ("tamp.png", io.BytesIO(_make_png_bytes(seed=3)), "image/png")},
            )
        res4 = next(p for ev, p in _parse_sse(resp4.text) if ev == "result")
        assert res4["tampering_analysis"]["status"] == "REVIEW_REQUIRED", res4
        assert res4["final_decision"] == "needs_review", res4

    finally:
        app.dependency_overrides.clear()
        _cleanup(uid)


if __name__ == "__main__":
    run_tests()
    print("test_upload_performance_and_stream passed.")
