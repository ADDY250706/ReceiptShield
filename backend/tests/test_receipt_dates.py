import io
import os
import sys
import uuid
from datetime import datetime, timezone
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from ai_engine.receipt_parser import parse_receipt
from backend import database
from backend.auth import get_current_user
from backend.main import app


def _make_png_bytes(seed: int) -> bytes:
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    for y in range(100):
        for x in range(100):
            img[y, x] = (
                (x * (seed + 3) + y * 5) % 255,
                (x + y * (seed + 2)) % 255,
                (y * 7 + seed * 11) % 255,
            )
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _cleanup(user_ids: list[str]) -> None:
    conn = database.get_connection()
    try:
        cur = conn.cursor()
        for uid in user_ids:
            rows = cur.execute(
                "SELECT stored_filename FROM receipts WHERE user_id = ?",
                (uid,),
            ).fetchall()
            for r in rows:
                p = os.path.abspath(os.path.join("storage/originals", r["stored_filename"]))
                if os.path.exists(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass
            cur.execute("DELETE FROM duplicate_dismissals WHERE user_id = ?", (uid,))
            cur.execute("DELETE FROM receipts WHERE user_id = ?", (uid,))
        conn.commit()
    finally:
        conn.close()


def _build_parsed(
    *,
    merchant: str,
    raw_date: str | None,
    date_conf: float,
    total: float,
    currency: str = "INR",
    symbol: str = "₹",
) -> dict:
    raw = {
        "merchant_name": merchant,
        "receipt_number": f"INV-{uuid.uuid4().hex[:6]}",
        "date": raw_date,
        "currency": currency,
        "currency_symbol": symbol,
        "currency_confidence": 0.95,
        "raw_text": f"{merchant}\nDate: {raw_date or ''}\nTotal: {total}",
        "subtotal": total,
        "tax": 0.0,
        "total": total,
        "items": [{"name": "Item", "quantity": 1, "unit_price": total, "amount": total}],
        "confidence": {
            "merchant_name": 0.95,
            "date": date_conf,
            "currency": 0.95,
            "subtotal": 0.95,
            "tax": 0.95,
            "total": 0.95,
        },
        "tampering_analysis": {
            "status": "NO_VISUAL_ANOMALY_DETECTED",
            "composite_anomaly_score": 0.05,
            "indicators": {},
            "suspicious_regions": [],
        },
    }
    parsed = parse_receipt(raw)
    parsed["tampering_analysis"] = raw["tampering_analysis"]
    return parsed


def run_tests() -> None:
    database.initialize_db()
    tag = uuid.uuid4().hex[:8]
    uid = f"test-dates-{tag}"
    actor = {"uid": uid, "email": f"{uid}@example.com", "name": "Test Reviewer"}
    app.dependency_overrides[get_current_user] = lambda: actor
    client = TestClient(app)

    try:
        # 1. Analyze four receipts covering valid, unclear, older valid, and missing dates
        specs = [
            ("ramashraya", "RAMASHRAYA", "2026-09-28", 0.96, 470.0),
            ("garam", "GARAM DHARAM", "02/17", 0.32, 563.0),
            ("aja", "AJA'S EXPRESS", "2020-08-23", 0.92, 240.0),
            ("missing", "NO DATE CAFE", None, 0.0, 120.0),
        ]
        created_ids: dict[str, str] = {}
        for idx, (key, merchant, raw_date, conf, total) in enumerate(specs, start=1):
            parsed = _build_parsed(
                merchant=merchant,
                raw_date=raw_date,
                date_conf=conf,
                total=total,
            )
            png_bytes = _make_png_bytes(seed=100 + idx)
            with patch("backend.main.analyze_receipt_file", return_value=parsed):
                resp = client.post(
                    "/api/receipts/analyze",
                    files={"file": (f"{key}.png", io.BytesIO(png_bytes), "image/png")},
                )
            assert resp.status_code == 200, resp.text
            payload = resp.json()
            created_ids[key] = payload["receipt_id"]
            assert payload["checked_at"].endswith("Z"), payload
            assert isinstance(payload["receipt_date_valid"], bool)

        # Mark RAMASHRAYA as reviewed to verify reviewed_at & reviewed_by propagation
        dec_resp = client.post(
            f"/api/receipts/{created_ids['ramashraya']}/decision",
            json={"decision": "approved", "note": "Verified date test"},
        )
        assert dec_resp.status_code == 200, dec_resp.text

        # 2. Verify list endpoint fields for all 4 receipts
        list_resp = client.get("/api/receipts")
        assert list_resp.status_code == 200, list_resp.text
        items = list_resp.json()
        by_id = {item["receipt_id"]: item for item in items}
        assert len(by_id) == 4, by_id

        required_fields = {
            "receipt_date",
            "receipt_date_valid",
            "raw_receipt_date",
            "checked_at",
            "reviewed_at",
            "reviewed_by",
        }
        for rid, item in by_id.items():
            assert required_fields.issubset(item.keys()), (rid, item.keys())
            assert item["checked_at"].endswith("Z"), item

            # Detail endpoint must match date contract fields
            det_resp = client.get(f"/api/receipts/{rid}")
            assert det_resp.status_code == 200, det_resp.text
            det = det_resp.json()
            for field in required_fields:
                assert field in det, (rid, field, det.keys())
                assert det[field] == item[field], (rid, field, det[field], item[field])

        ram = by_id[created_ids["ramashraya"]]
        assert ram["receipt_date"] == "2026-09-28", ram
        assert ram["receipt_date_valid"] is True, ram
        assert ram["reviewed_at"] is not None, ram
        assert ram["reviewed_by"] == actor["email"], ram

        garam = by_id[created_ids["garam"]]
        assert garam["receipt_date"] is None, garam
        assert garam["receipt_date_valid"] is False, garam
        assert garam["raw_receipt_date"] == "02/17", garam

        aja = by_id[created_ids["aja"]]
        assert aja["receipt_date"] == "2020-08-23", aja
        assert aja["receipt_date_valid"] is True, aja

        missing = by_id[created_ids["missing"]]
        assert missing["receipt_date"] is None, missing
        assert missing["receipt_date_valid"] is False, missing
        assert missing["raw_receipt_date"] is None, missing

        # 3. Sorting: default/checked_at (newest first: missing was uploaded last)
        checked_sorted = client.get("/api/receipts?sort=checked_at").json()
        assert [r["receipt_id"] for r in checked_sorted] == [
            created_ids["missing"],
            created_ids["aja"],
            created_ids["garam"],
            created_ids["ramashraya"],
        ], checked_sorted

        # Sorting by receipt_date: valid newest first (2026-09-28, 2020-08-23), invalid/missing at bottom
        receipt_sorted = client.get("/api/receipts?sort=receipt_date").json()
        assert receipt_sorted[0]["receipt_id"] == created_ids["ramashraya"], receipt_sorted
        assert receipt_sorted[1]["receipt_id"] == created_ids["aja"], receipt_sorted
        bottom_ids = {receipt_sorted[2]["receipt_id"], receipt_sorted[3]["receipt_id"]}
        assert bottom_ids == {created_ids["garam"], created_ids["missing"]}, receipt_sorted

        # 4. Date-range filtering by receipt_date
        filtered_rec = client.get(
            "/api/receipts?date_field=receipt_date&from=2026-09-01&to=2026-09-30"
        ).json()
        assert [r["receipt_id"] for r in filtered_rec] == [created_ids["ramashraya"]], filtered_rec

        # Date-range filtering by checked_at (today UTC covers all 4)
        today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        filtered_chk = client.get(
            f"/api/receipts?date_field=checked_at&from={today_utc}&to={today_utc}"
        ).json()
        assert len(filtered_chk) == 4, filtered_chk

        filtered_past = client.get(
            "/api/receipts?date_field=checked_at&from=2000-01-01&to=2000-01-02"
        ).json()
        assert filtered_past == [], filtered_past

        # 5. Read-only check against real DB rows if present on this workspace
        live_actor = {"uid": "PZhgEg5Cd8O9NPNSgDFt8LQ9sDj1", "email": "live@local"}
        app.dependency_overrides[get_current_user] = lambda: live_actor
        live_rows = {r["receipt_id"]: r for r in client.get("/api/receipts").json()}
        if "b263426454274f0388e9f3c05e2ab4aa" in live_rows:
            r_live = live_rows["b263426454274f0388e9f3c05e2ab4aa"]
            assert r_live["receipt_date"] == "2026-09-28", r_live
            assert r_live["receipt_date_valid"] is True, r_live
            assert r_live["checked_at"].endswith("Z"), r_live
        if "2904c8157c984d9db83068ba660d27a5" in live_rows:
            g_live = live_rows["2904c8157c984d9db83068ba660d27a5"]
            assert g_live["receipt_date"] is None, g_live
            assert g_live["receipt_date_valid"] is False, g_live
            assert g_live["raw_receipt_date"] == "02/17", g_live
        if "989798e75a4f454cb9da1e657ea64e11" in live_rows:
            a_live = live_rows["989798e75a4f454cb9da1e657ea64e11"]
            assert a_live["receipt_date"] == "2020-08-23", a_live
            assert a_live["receipt_date_valid"] is True, a_live

    finally:
        app.dependency_overrides.clear()
        _cleanup([uid])


if __name__ == "__main__":
    run_tests()
    print("test_receipt_dates passed.")
