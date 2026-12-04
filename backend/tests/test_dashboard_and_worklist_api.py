import csv
from datetime import datetime, timedelta, timezone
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
from backend import database
from backend.auth import get_current_user
from backend.main import app


def _make_png_bytes(seed: int) -> bytes:
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    for y in range(100):
        for x in range(100):
            img[y, x] = (
                (x * (seed + 5) + y * 3) % 255,
                (x * 2 + y * (seed + 4)) % 255,
                (y * 9 + seed * 13) % 255,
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


def _parsed_fixture(
    *,
    merchant: str,
    inv: str,
    date_val: str | None,
    date_conf: float,
    currency: str | None,
    symbol: str | None,
    curr_conf: float,
    total: float,
    tamp_score: float = 0.05,
    suspicious: list | None = None,
) -> dict:
    raw = {
        "merchant_name": merchant,
        "receipt_number": inv,
        "date": date_val,
        "currency": currency,
        "currency_symbol": symbol,
        "currency_confidence": curr_conf,
        "raw_text": f"{merchant}\nInv: {inv}\nDate: {date_val or ''}\nTotal: {total}",
        "subtotal": total,
        "tax": 0.0,
        "total": total,
        "items": [{"name": "Item", "quantity": 1, "unit_price": total, "amount": total}],
        "confidence": {
            "merchant_name": 0.96,
            "receipt_number": 0.96,
            "date": date_conf,
            "currency": curr_conf,
            "subtotal": 0.96,
            "tax": 0.96,
            "total": 0.96,
        },
        "tampering_analysis": {
            "status": "REVIEW_RECOMMENDED" if suspicious else "NO_VISUAL_ANOMALY_DETECTED",
            "composite_anomaly_score": tamp_score,
            "indicators": {},
            "suspicious_regions": suspicious or [],
        },
    }
    parsed = parse_receipt(raw)
    parsed["tampering_analysis"] = raw["tampering_analysis"]
    return parsed


def run_tests() -> None:
    database.initialize_db()
    tag = uuid.uuid4().hex[:8]
    uid = f"test-worklist-{tag}"
    other_uid = f"test-other-{tag}"
    actor = {"uid": uid, "email": f"{uid}@example.com"}
    app.dependency_overrides[get_current_user] = lambda: actor
    client = TestClient(app)

    try:
        # Receipt 1: Clean INR receipt -> auto passed (today)
        r1_parsed = _parsed_fixture(
            merchant="Clean Bistro",
            inv=f"INV-1-{tag}",
            date_val="2026-12-02",
            date_conf=0.98,
            currency="INR",
            symbol="₹",
            curr_conf=0.98,
            total=500.0,
        )
        # Receipt 2: Needs review USD receipt with visual region (today, later reviewed by person)
        r2_parsed = _parsed_fixture(
            merchant="Flagged Hotel",
            inv=f"INV-2-{tag}",
            date_val="2026-12-03",
            date_conf=0.96,
            currency="USD",
            symbol="$",
            curr_conf=0.95,
            total=200.0,
            tamp_score=0.45,
            suspicious=[{"bbox": [10, 10, 40, 40]}],
        )
        # Receipt 3: Unconfirmed currency receipt -> needs review
        r3_parsed = _parsed_fixture(
            merchant="Dollar Diner",
            inv=f"INV-3-{tag}",
            date_val="2026-11-15",
            date_conf=0.95,
            currency=None,
            symbol="$",
            curr_conf=0.40,
            total=75.0,
        )
        # Receipt 4: Duplicate of Receipt 1 -> auto rejected INR 500
        dup_png = _make_png_bytes(seed=1)

        with patch("backend.main.analyze_receipt_file", return_value=r1_parsed):
            res1 = client.post(
                "/api/receipts/analyze",
                files={"file": ("r1.png", io.BytesIO(dup_png), "image/png")},
            )
            assert res1.status_code == 200, res1.text
            id1 = res1.json()["receipt_id"]

        with patch("backend.main.analyze_receipt_file", return_value=r2_parsed):
            res2 = client.post(
                "/api/receipts/analyze",
                files={"file": ("r2.png", io.BytesIO(_make_png_bytes(seed=2)), "image/png")},
            )
            assert res2.status_code == 200, res2.text
            id2 = res2.json()["receipt_id"]

        with patch("backend.main.analyze_receipt_file", return_value=r3_parsed):
            res3 = client.post(
                "/api/receipts/analyze",
                files={"file": ("r3.png", io.BytesIO(_make_png_bytes(seed=3)), "image/png")},
            )
            assert res3.status_code == 200, res3.text
            id3 = res3.json()["receipt_id"]

        with patch("backend.main.analyze_receipt_file", return_value=r1_parsed):
            res4 = client.post(
                "/api/receipts/analyze",
                files={"file": ("r4.png", io.BytesIO(dup_png), "image/png")},
            )
            assert res4.status_code == 200, res4.text
            id4 = res4.json()["receipt_id"]
            assert res4.json()["final_decision"] == "rejected"

        # Have a user approve id2 so avg_time_to_review_seconds & reviewer filter have real values
        dec2 = client.post(
            f"/api/receipts/{id2}/decision",
            json={"decision": "approved", "note": "Verified hotel receipt"},
        )
        assert dec2.status_code == 200, dec2.text

        # Move id2 reviewed_at +65 seconds after checked_at to test exact duration math
        with database.get_connection() as conn:
            row2 = conn.execute(
                "SELECT checked_at FROM receipts WHERE receipt_id = ?", (id2,)
            ).fetchone()
            chk2_dt = datetime.fromisoformat(row2["checked_at"].replace("Z", "+00:00"))
            rev2_iso = (chk2_dt + timedelta(seconds=65)).strftime("%Y-%m-%dT%H:%M:%SZ")
            conn.execute(
                "UPDATE receipts SET reviewed_at = ?, decided_at = ? WHERE receipt_id = ?",
                (rev2_iso, rev2_iso, id2),
            )
            conn.commit()

        today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        week_ago = (datetime.now(timezone.utc) - timedelta(days=6)).strftime("%Y-%m-%d")

        # 1. GET /api/stats?from=&to=&compare=true
        st_resp = client.get(f"/api/stats?from={week_ago}&to={today_utc}&compare=true")
        assert st_resp.status_code == 200, st_resp.text
        st = st_resp.json()
        assert st["receipts_checked"] == 4, st
        assert st["passed"] == 2, st  # id1 (auto) + id2 (user)
        assert st["auto_passed"] == 1, st
        assert st["auto_pass_rate"] == 25.0, st
        assert st["needs_review"] == 1, st  # id3
        assert st["rejected"] == 1, st  # id4
        assert st["duplicates"] == 1, st
        assert st["avg_time_to_review_seconds"] == 65.0, st
        assert st["previous_period"] is not None, st
        # Per-currency never mixed across INR and USD
        assert st["totals_by_currency"]["INR"]["total"] == 500.0, st["totals_by_currency"]
        assert st["totals_by_currency"]["USD"]["total"] == 200.0, st["totals_by_currency"]
        assert st["amount_protected"]["INR"]["total"] == 500.0, st["amount_protected"]
        assert st["attention"]["unconfirmed_currency"] >= 1, st["attention"]

        # 2. GET /api/stats/timeseries
        ts_resp = client.get(
            f"/api/stats/timeseries?from={week_ago}&to={today_utc}&bucket=day&group_by=decision"
        )
        assert ts_resp.status_code == 200, ts_resp.text
        ts = ts_resp.json()
        assert ts["bucket"] == "day"
        today_slot = [s for s in ts["series"] if s["date"] == today_utc]
        assert len(today_slot) == 1 and today_slot[0]["total"] == 4, ts["series"]

        ts_week = client.get(
            f"/api/stats/timeseries?from={week_ago}&to={today_utc}&bucket=week&group_by=decision"
        )
        assert ts_week.status_code == 200 and ts_week.json()["bucket"] == "week"

        # 3. GET /api/stats/flag-reasons
        fr_resp = client.get(f"/api/stats/flag-reasons?from={week_ago}&to={today_utc}")
        assert fr_resp.status_code == 200, fr_resp.text
        fr_list = fr_resp.json()
        assert isinstance(fr_list, list) and any(
            item["reason_key"] == "unconfirmed_currency" for item in fr_list
        ), fr_list

        # 4. GET /api/receipts with server-side filters & paging
        pg_resp = client.get("/api/receipts?page=1&page_size=2&sort=amount_desc")
        assert pg_resp.status_code == 200, pg_resp.text
        pg = pg_resp.json()
        assert pg["total"] == 4 and pg["page"] == 1 and pg["page_size"] == 2, pg
        assert len(pg["items"]) == 2
        assert pg["counts"]["passed"] == 2
        assert pg["counts"]["needs_review"] == 1
        assert pg["counts"]["rejected"] == 1
        assert pg["counts"]["duplicates"] == 1

        # Filter by currency, q, amount_min, decision_source, reviewer, flag_reason
        f_cur = client.get("/api/receipts?currency=USD&page=1&page_size=10").json()
        assert [it["receipt_id"] for it in f_cur["items"]] == [id2], f_cur

        f_unconf = client.get("/api/receipts?currency=UNCONFIRMED&page=1&page_size=10").json()
        assert [it["receipt_id"] for it in f_unconf["items"]] == [id3], f_unconf

        f_rev = client.get(
            f"/api/receipts?decision_source=user&reviewer={uid}@example.com&page=1&page_size=10"
        ).json()
        assert [it["receipt_id"] for it in f_rev["items"]] == [id2], f_rev

        f_q = client.get(f"/api/receipts?q=Bistro&amount_min=400&status=passed&page=1&page_size=10").json()
        assert [it["receipt_id"] for it in f_q["items"]] == [id1], f_q

        # 5. GET /api/receipts/export -> CSV
        exp_resp = client.get("/api/receipts/export?currency=USD")
        assert exp_resp.status_code == 200, exp_resp.text
        assert "text/csv" in exp_resp.headers.get("content-type", "")
        csv_rows = list(csv.reader(io.StringIO(exp_resp.text)))
        assert len(csv_rows) == 2  # header + id2
        assert csv_rows[1][0] == id2

        # 6. POST /api/receipts/bulk-decision -> partial failures + validation
        bad_rej = client.post(
            "/api/receipts/bulk-decision",
            json={"ids": [id1], "decision": "rejected", "note": ""},
        )
        assert bad_rej.status_code == 422, bad_rej.text

        # Seed a receipt owned by another user to verify 403 partial failure
        app.dependency_overrides[get_current_user] = lambda: {"uid": other_uid, "email": f"{other_uid}@example.com"}
        with patch("backend.main.analyze_receipt_file", return_value=r1_parsed):
            other_res = client.post(
                "/api/receipts/analyze",
                files={"file": ("other.png", io.BytesIO(_make_png_bytes(seed=99)), "image/png")},
            )
            other_id = other_res.json()["receipt_id"]

        app.dependency_overrides[get_current_user] = lambda: actor
        bulk_resp = client.post(
            "/api/receipts/bulk-decision",
            json={
                "ids": [id3, "nonexistent-id-xyz", other_id],
                "decision": "rejected",
                "note": "Bulk audit reject test",
            },
        )
        assert bulk_resp.status_code == 200, bulk_resp.text
        bulk = bulk_resp.json()
        assert bulk["total"] == 3 and bulk["succeeded"] == 1 and bulk["failed"] == 2, bulk
        by_rid = {r["receipt_id"]: r for r in bulk["results"]}
        assert by_rid[id3]["status"] == "updated" and by_rid[id3]["final_decision"] == "rejected"
        assert by_rid["nonexistent-id-xyz"]["status"] == "failed"
        assert by_rid[other_id]["status"] == "failed"

    finally:
        app.dependency_overrides.clear()
        _cleanup([uid, other_uid])


if __name__ == "__main__":
    run_tests()
    print("test_dashboard_and_worklist_api passed.")
