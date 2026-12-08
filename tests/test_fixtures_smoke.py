import io
import json
import os
from pathlib import Path
import sys
import uuid
from unittest.mock import patch

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from fastapi.testclient import TestClient
import cv2
import numpy as np

from ai_engine.receipt_parser import parse_receipt
from backend import database, storage
from backend.auth import get_current_user
from backend.main import app


FIXTURES_DIR = PROJECT_ROOT / "tests" / "fixtures"


def _load_fixture(name: str) -> dict:
    return json.loads((FIXTURES_DIR / name).read_text(encoding="utf-8"))


def _make_distinct_png(seed: int) -> bytes:
    img = np.zeros((120, 120, 3), dtype=np.uint8)
    for y in range(120):
        for x in range(120):
            img[y, x] = (
                (x * (seed + 5) + y * 3) % 255,
                (x * 7 + y * (seed + 2)) % 255,
                (y * 11 + seed * 13) % 255,
            )
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _to_parsed(raw_fixture: dict) -> dict:
    parsed = parse_receipt(raw_fixture)
    parsed["tampering_analysis"] = raw_fixture.get("tampering_analysis") or {
        "status": "NO_VISUAL_ANOMALY_DETECTED",
        "composite_anomaly_score": 0.04,
        "indicators": {},
        "suspicious_regions": [],
        "analyzed_width": 800,
        "analyzed_height": 1100,
    }
    return parsed


def _cleanup_user(uid: str) -> None:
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
    tag = uuid.uuid4().hex[:8]
    uid = f"fixture-user-{tag}"
    app.dependency_overrides[get_current_user] = lambda: {"uid": uid, "email": f"{uid}@example.com"}
    client = TestClient(app)

    png_bytes = (FIXTURES_DIR / "sample_receipt.png").read_bytes()
    pdf_bytes = (FIXTURES_DIR / "sample_receipt.pdf").read_bytes()

    try:
        # 1. Clean INR fixture -> auto-passed + currency INR preserved
        inr_parsed = _to_parsed(_load_fixture("clean_inr.json"))
        with patch("backend.main.analyze_receipt_file", return_value=inr_parsed):
            r_inr = client.post(
                "/api/receipts/analyze",
                files={"file": ("clean_inr.png", io.BytesIO(png_bytes), "image/png")},
            )
        assert r_inr.status_code == 200, r_inr.text
        d_inr = r_inr.json()
        assert d_inr["final_decision"] == "passed", d_inr
        assert d_inr["receipt"]["currency"] == "INR", d_inr
        assert d_inr["receipt"]["currency_symbol"] == "₹", d_inr

        # 2. Clean USD fixture via PDF upload -> auto-passed + signed preview URL generated
        usd_parsed = _to_parsed(_load_fixture("clean_usd.json"))
        with patch("backend.main.analyze_receipt_file", return_value=usd_parsed):
            r_usd = client.post(
                "/api/receipts/analyze",
                files={"file": ("clean_usd.pdf", io.BytesIO(pdf_bytes), "application/pdf")},
            )
        assert r_usd.status_code == 200, r_usd.text
        d_usd = r_usd.json()
        assert d_usd["final_decision"] == "passed", d_usd
        assert d_usd["receipt"]["currency"] == "USD", d_usd
        f_usd_meta = client.get(f"/api/receipts/{d_usd['receipt_id']}/file?format=json")
        assert f_usd_meta.status_code == 200, f_usd_meta.text
        assert f_usd_meta.json()["content_type"] == "application/pdf"
        assert f_usd_meta.json()["signed_url"].startswith("https://")
        f_usd_redir = client.get(f"/api/receipts/{d_usd['receipt_id']}/file", follow_redirects=False)
        assert f_usd_redir.status_code == 307

        # 3. GARAM DHARAM discount + two taxes (CGST + SGST) -> arithmetic PASS & auto-passed
        gd_parsed = _to_parsed(_load_fixture("garam_dharam_discount_two_taxes.json"))
        gd_bytes = _make_distinct_png(17)
        with patch("backend.main.analyze_receipt_file", return_value=gd_parsed):
            r_gd = client.post(
                "/api/receipts/analyze",
                files={"file": ("garam_dharam.png", io.BytesIO(gd_bytes), "image/png")},
            )
        assert r_gd.status_code == 200, r_gd.text
        d_gd = r_gd.json()
        assert d_gd["verification"]["arithmetic"]["status"] == "PASS", d_gd["verification"]["arithmetic"]
        assert d_gd["verification"]["line_items"]["status"] == "PASS", d_gd["verification"]["line_items"]
        assert d_gd["final_decision"] == "passed", d_gd

        # 4. Duplicate pair -> identical upload rejected as duplicate_of original
        dup_pair = _load_fixture("duplicate_pair.json")
        orig_parsed = _to_parsed(dup_pair["original"])
        dup_parsed = _to_parsed(dup_pair["duplicate"])
        dup_bytes = _make_distinct_png(29)
        with patch("backend.main.analyze_receipt_file", return_value=orig_parsed):
            r_orig = client.post(
                "/api/receipts/analyze",
                files={"file": ("orig.png", io.BytesIO(dup_bytes), "image/png")},
            )
        assert r_orig.status_code == 200, r_orig.text
        orig_id = r_orig.json()["receipt_id"]

        with patch("backend.main.analyze_receipt_file", return_value=dup_parsed):
            r_dup = client.post(
                "/api/receipts/analyze",
                files={"file": ("dup.png", io.BytesIO(dup_bytes), "image/png")},
            )
        assert r_dup.status_code == 200, r_dup.text
        d_dup = r_dup.json()
        assert d_dup["final_decision"] == "rejected", d_dup
        assert d_dup["duplicate_of"] == orig_id, d_dup

        # 5. Partial date failure path -> date INCOMPLETE & routed to needs_review
        pdate_parsed = _to_parsed(_load_fixture("partial_date.json"))
        pdate_bytes = _make_distinct_png(43)
        with patch("backend.main.analyze_receipt_file", return_value=pdate_parsed):
            r_pdate = client.post(
                "/api/receipts/analyze",
                files={"file": ("partial_date.png", io.BytesIO(pdate_bytes), "image/png")},
            )
        assert r_pdate.status_code == 200, r_pdate.text
        d_pdate = r_pdate.json()
        assert d_pdate["verification"]["date"]["status"] != "PASS", d_pdate["verification"]["date"]
        assert d_pdate["final_decision"] == "needs_review", d_pdate

        # 6. Soft delete hides receipts and drops stats to 0; permanent delete removes objects
        for rid in (d_inr["receipt_id"], d_usd["receipt_id"], d_gd["receipt_id"], d_dup["receipt_id"], orig_id, d_pdate["receipt_id"]):
            del_res = client.delete(f"/api/receipts/{rid}")
            assert del_res.status_code == 200, del_res.text
            assert client.delete(f"/api/receipts/{rid}/permanent").status_code == 200

        stats = client.get("/api/stats").json()
        assert stats["receipts_checked"] == 0, stats

        print("PASS: test_fixtures_smoke")
    finally:
        app.dependency_overrides.clear()
        _cleanup_user(uid)


if __name__ == "__main__":
    run_tests()
