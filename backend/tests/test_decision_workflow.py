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
from backend import config, database
from backend.auth import get_current_user
from backend.decision_engine import evaluate_system_decision
from backend.main import app
from backend.normalizer import normalize_ai_result
from backend.risk_engine import calculate_risk
from backend.verification import verify_receipt


def _make_png_bytes(seed: int = 1) -> bytes:
    img = np.zeros((120, 120, 3), dtype=np.uint8)
    for y in range(120):
        for x in range(120):
            img[y, x] = ((x * (seed + 3) + y * 5) % 255, (x + y * (seed + 2)) % 255, (y * 7) % 255)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _cleanup(user_ids: list[str], stored_paths: list[str]) -> None:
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
    for p in stored_paths:
        if p and os.path.exists(p):
            try:
                os.remove(p)
            except OSError:
                pass


def run_tests() -> None:
    database.initialize_db()
    tag = uuid.uuid4().hex[:8]
    owner_id = f"test-dec-owner-{tag}"
    other_id = f"test-dec-other-{tag}"
    current_actor = {"uid": owner_id, "email": f"{owner_id}@example.com"}
    app.dependency_overrides[get_current_user] = lambda: current_actor
    client = TestClient(app)
    extra_paths: list[str] = []

    try:
        # ------------------------------------------------------------------
        # 1. Visual-anomaly +20 bug fix + Clean receipt -> passed + spot check
        # ------------------------------------------------------------------
        clean_raw = {
            "merchant_name": "Clean Coffee Roasters",
            "receipt_number": f"CLN-{tag}",
            "date": "2026-12-01",
            "currency": "USD",
            "currency_symbol": "$",
            "currency_confidence": 0.96,
            "raw_text": "Clean Coffee Roasters\n123 Market St\nSan Francisco CA 94105\nCoffee $10.00\nSales Tax $1.00\nTotal $11.00",
            "subtotal": 10.0,
            "tax": 1.0,
            "total": 11.0,
            "items": [{"name": "Coffee", "quantity": 1, "unit_price": 10.0, "amount": 10.0}],
            "confidence": {
                "merchant_name": 0.98,
                "receipt_number": 0.95,
                "date": 0.99,
                "currency": 0.96,
                "subtotal": 0.98,
                "tax": 0.97,
                "total": 0.99,
            },
            "tampering_analysis": {
                "status": "NO_VISUAL_ANOMALY_DETECTED",
                "composite_anomaly_score": 0.04,
                "indicators": {"ela_compression": {"score": 0.04, "explanation": "Low compression delta."}},
                "suspicious_regions": [],
            },
        }
        clean_parsed = parse_receipt(clean_raw)
        clean_parsed["tampering_analysis"] = clean_raw["tampering_analysis"]
        clean_norm = normalize_ai_result(clean_parsed)
        clean_ver = verify_receipt(clean_norm["receipt"])
        clean_dup = {"exact_file": {"status": "CLEAR"}, "transaction": {"status": "CLEAR"}, "visual_similarity": {"status": "CLEAR"}}
        clean_risk = calculate_risk(clean_ver, clean_dup, clean_norm["tampering_analysis"], clean_norm["receipt"])
        assert clean_risk["score"] == 0, clean_risk
        assert clean_risk["level"] == "LOW_RISK", clean_risk

        eval_spot_on = evaluate_system_decision(
            verification=clean_ver,
            duplicates=clean_dup,
            tampering_analysis=clean_norm["tampering_analysis"],
            receipt=clean_norm["receipt"],
            risk=clean_risk,
            shadow_mode=False,
            spot_check_percent=100.0,
            spot_check_rng=lambda: 0.01,
        )
        assert eval_spot_on["system_decision"] == "passed"
        assert eval_spot_on["final_decision"] == "passed"
        assert eval_spot_on["spot_check"] is True
        assert any(r["key"] == "spot_check" for r in eval_spot_on["decision_reasons"])

        # ------------------------------------------------------------------
        # 2. GARAM DHARAM genuine -> MUST NOT be auto-rejected
        # ------------------------------------------------------------------
        garam_raw = {
            "merchant_name": "GARAM DHARAM",
            "receipt_number": f"GD-{tag}",
            "date": "02/17",
            "currency": "INR",
            "currency_symbol": "Rs.",
            "currency_confidence": 0.92,
            "raw_text": (
                "GARAM DHARAM\n"
                "Subtotal 950.00\n"
                "Discount 50% 475.00\n"
                "VAT@12.5% 59.37\n"
                "SERVICE TAX@6% 28.50\n"
                "Gross Amount 563.00\n"
            ),
            "subtotal": 950.0,
            "discount": 475.0,
            "tax": 87.87,
            "tax_breakdown": [
                {"name": "VAT", "rate": "12.5%", "amount": 59.37},
                {"name": "SERVICE TAX", "rate": "6%", "amount": 28.50},
            ],
            "total": 563.0,
            "items": [{"name": "Thali", "quantity": 1, "unit_price": 950.0, "amount": 950.0}],
            "confidence": {"merchant_name": 0.95, "date": 0.35, "subtotal": 0.95, "tax": 0.95, "total": 0.95},
            "tampering_analysis": {
                "status": "REVIEW_RECOMMENDED",
                "composite_anomaly_score": 0.34,
                "suspicious_regions": [{"bbox": [10, 10, 40, 40]}],
            },
        }
        garam_parsed = parse_receipt(garam_raw)
        garam_parsed["tampering_analysis"] = garam_raw["tampering_analysis"]
        garam_norm = normalize_ai_result(garam_parsed)
        garam_ver = verify_receipt(garam_norm["receipt"])
        assert garam_ver["arithmetic"]["status"] == "PASS", garam_ver["arithmetic"]
        assert garam_ver["date"]["status"] == "INCOMPLETE", garam_ver["date"]
        garam_dup = {"exact_file": {"status": "CLEAR"}, "transaction": {"status": "CLEAR"}, "visual_similarity": {"status": "CLEAR"}}
        garam_risk = calculate_risk(garam_ver, garam_dup, garam_norm["tampering_analysis"], garam_norm["receipt"])
        assert garam_risk["level"] == "REVIEW_REQUIRED", garam_risk
        garam_dec = evaluate_system_decision(
            verification=garam_ver,
            duplicates=garam_dup,
            tampering_analysis=garam_norm["tampering_analysis"],
            receipt=garam_norm["receipt"],
            risk=garam_risk,
            shadow_mode=False,
        )
        assert garam_dec["system_decision"] == "needs_review", garam_dec
        assert garam_dec["final_decision"] == "needs_review", garam_dec

        # ------------------------------------------------------------------
        # 3. Upload same clean receipt twice via API: #1 passed, #2 auto-rejected duplicate
        # ------------------------------------------------------------------
        png_bytes = _make_png_bytes(seed=42)
        with patch("backend.main.analyze_receipt_file", return_value=clean_parsed):
            r1 = client.post(
                "/api/receipts/analyze",
                files={"file": ("clean1.png", io.BytesIO(png_bytes), "image/png")},
            )
            assert r1.status_code == 200, r1.text
            d1 = r1.json()
            assert d1["system_decision"] == "passed", d1
            assert d1["final_decision"] == "passed", d1
            assert d1["decision_source"] == "system", d1
            assert d1["receipt"]["system_decision"] == "passed"
            assert d1["rules_version"] == config.RULES_VERSION

            # Second upload of identical bytes
            r2 = client.post(
                "/api/receipts/analyze",
                files={"file": ("clean2.png", io.BytesIO(png_bytes), "image/png")},
            )
            assert r2.status_code == 200, r2.text
            d2 = r2.json()
            id1 = d1["receipt_id"]
            id2 = d2["receipt_id"]
            assert d2["system_decision"] == "rejected", d2
            assert d2["final_decision"] == "rejected", d2
            assert d2["decision_source"] == "system", d2
            assert d2["duplicate_of"] == id1, d2

        # File & row preserved for audit
        assert database.get_receipt_by_id(id2) is not None
        r_file = client.get(f"/api/receipts/{id2}/file")
        assert r_file.status_code == 200

        # Server payout guard: passed (#1) allowed, rejected (#2) blocked with 409
        r_pay_rej = client.post(f"/api/receipts/{id2}/payout")
        assert r_pay_rej.status_code == 409, r_pay_rej.text
        r_pay_ok = client.post(f"/api/receipts/{id1}/payout")
        assert r_pay_ok.status_code == 200, r_pay_ok.text
        assert r_pay_ok.json()["payout_status"] == "paid"

        # Stats check
        s0 = client.get("/api/dashboard/stats").json()
        assert s0["passed"] == 1, s0
        assert s0["rejected"] == 1, s0
        assert s0["rejected_as_duplicate"] == 1, s0
        assert s0["overridden"] == 0, s0

        # Non-owner check
        current_actor["uid"] = other_id
        r_403 = client.post(
            f"/api/receipts/{id2}/decision",
            json={"decision": "approved", "note": "Not mine"},
        )
        assert r_403.status_code == 403
        current_actor["uid"] = owner_id

        # ------------------------------------------------------------------
        # 4. Manual override requires note, preserves system_decision, allows undo
        # ------------------------------------------------------------------
        r_no_note = client.post(
            f"/api/receipts/{id2}/decision",
            json={"decision": "approved"},
        )
        assert r_no_note.status_code == 422, r_no_note.text

        r_ovr = client.post(
            f"/api/receipts/{id2}/decision",
            json={"decision": "approved", "note": "Valid re-submission after lost check"},
        )
        assert r_ovr.status_code == 200, r_ovr.text
        d_ovr = r_ovr.json()
        assert d_ovr["system_decision"] == "rejected"  # NEVER changed!
        assert d_ovr["final_decision"] == "passed"
        assert d_ovr["decision_source"] == "user"
        assert d_ovr["decided_by"] == f"{owner_id}@example.com"
        assert d_ovr.get("duplicate_of") is None

        s1 = client.get("/api/dashboard/stats").json()
        assert s1["overridden"] == 1, s1
        assert s1["passed"] == 2, s1
        assert s1["rejected"] == 0, s1

        # Undo restores system rejected & duplicate_of
        r_undo = client.post(f"/api/receipts/{id2}/decision/undo")
        assert r_undo.status_code == 200, r_undo.text
        d_undo = r_undo.json()
        assert d_undo["system_decision"] == "rejected"
        assert d_undo["final_decision"] == "rejected"
        assert d_undo["decision_source"] == "system"
        assert d_undo["duplicate_of"] == id1

        s2 = client.get("/api/dashboard/stats").json()
        assert s2["overridden"] == 0, s2
        assert s2["rejected_as_duplicate"] == 1, s2

        # ------------------------------------------------------------------
        # 5. SHADOW_MODE keeps final_decision == needs_review & blocks payout
        # ------------------------------------------------------------------
        png_bytes_2 = _make_png_bytes(seed=99)
        shadow_parsed = parse_receipt({**clean_raw, "receipt_number": f"SHW-{tag}"})
        shadow_parsed["tampering_analysis"] = clean_raw["tampering_analysis"]
        with patch.object(config, "SHADOW_MODE", True), patch(
            "backend.main.analyze_receipt_file", return_value=shadow_parsed
        ):
            r_shw = client.post(
                "/api/receipts/analyze",
                files={"file": ("shadow.png", io.BytesIO(png_bytes_2), "image/png")},
            )
            assert r_shw.status_code == 200, r_shw.text
            d_shw = r_shw.json()
            assert d_shw["system_decision"] == "passed", d_shw
            assert d_shw["final_decision"] == "needs_review", d_shw
            assert d_shw["shadow_mode"] is True, d_shw

            r_shw_pay = client.post(f"/api/receipts/{d_shw['receipt_id']}/payout")
            assert r_shw_pay.status_code == 409

        print("ALL test_decision_workflow ASSERTIONS PASSED!")
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        _cleanup([owner_id, other_id], extra_paths)


if __name__ == "__main__":
    run_tests()
