import os
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from ai_engine.tampering_detector import analyze_tampering
from backend.normalizer import normalize_ai_result
from backend.risk_engine import calculate_risk
from backend.verification import verify_receipt


def test_exif_orientation_and_table_roi():
    # Create a 300x500 portrait image containing dark table surround and bright printed receipt paper,
    # saved sideways (500x300) with EXIF Orientation=6 (rotate 90 CW for display).
    canvas = np.full((500, 300, 3), 55, dtype=np.uint8)
    # Bright receipt paper rectangle inside (40, 80, 260, 440) with dark crisp printed lines
    canvas[80:440, 40:260] = 242
    items_txt = [
        (112, 48, 0.44, "BISTRO KITCHEN"),
        (154, 53, 0.36, "ORDER #90412"),
        (195, 49, 0.40, "SOUP 121.37"),
        (238, 56, 0.37, "DOSA  85.54"),
        (281, 51, 0.41, "COFFEE 43.19"),
        (329, 54, 0.35, "TIKKA 219.85"),
        (372, 47, 0.43, "TAX 23.50"),
        (415, 50, 0.45, "PAID 493.45"),
    ]
    for row_y, row_x, fscale, label in items_txt:
        cv2.putText(
            canvas,
            label,
            (row_x, row_y),
            cv2.FONT_HERSHEY_SIMPLEX,
            fscale,
            (25, 25, 25),
            1,
            cv2.LINE_AA,
        )

    # Rotate 90 CCW (270 CW) before saving with EXIF Orientation=6 (meaning viewer rotates 90 CW)
    landscape_raw = cv2.rotate(canvas, cv2.ROTATE_90_COUNTERCLOCKWISE)
    assert landscape_raw.shape[:2] == (300, 500)

    rgb = cv2.cvtColor(landscape_raw, cv2.COLOR_BGR2RGB)
    pil_img = Image.fromarray(rgb)
    exif = pil_img.getexif()
    exif[274] = 6  # Orientation = Rotate 90 CW

    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        tmp_path = tmp.name
    try:
        pil_img.save(tmp_path, format="JPEG", exif=exif, quality=92)
        report = analyze_tampering(tmp_path)
        dims = report["image_dimensions"]
        assert dims["orientation"] == 6, dims
        assert dims["analyzed_width"] == 300, dims
        assert dims["analyzed_height"] == 500, dims
        assert report["status"] == "NO_VISUAL_ANOMALY_DETECTED", report
        assert report["suspicious_regions"] == [], report
        rx1, ry1, rx2, ry2 = report["receipt_roi"]
        assert rx1 >= 25 and ry1 >= 60 and rx2 <= 280 and ry2 <= 460, report["receipt_roi"]
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


def test_real_receipts_ramashraya_garam_dharam_ajas_and_tampered():
    # 1. RAMASHRAYA: should come out clear with zero table-background boxes and risk=0
    rama_path = Path("storage/originals/b263426454274f0388e9f3c05e2ab4aa.jpeg")
    if rama_path.is_file():
        rama_tamp = analyze_tampering(rama_path)
        assert rama_tamp["status"] == "NO_VISUAL_ANOMALY_DETECTED", rama_tamp
        assert rama_tamp["suspicious_regions"] == [], rama_tamp
        assert rama_tamp["image_dimensions"]["analyzed_width"] == 415
        assert rama_tamp["image_dimensions"]["analyzed_height"] == 739
        norm = normalize_ai_result({
            "merchant": "RAMASHRAYA",
            "date": "2026-09-28",
            "currency": "INR",
            "currency_confidence": "high",
            "subtotal": 447.50,
            "tax": 22.38,
            "total": 470.0,
            "tampering_analysis": rama_tamp,
        })
        risk = calculate_risk(
            verify_receipt(norm["receipt"]),
            {"exact_file": {"status": "CLEAR"}, "transaction": {"status": "CLEAR"}},
            norm["tampering_analysis"],
            norm["receipt"],
        )
        assert risk["score"] == 0, risk

    # 2. AJA'S EXPRESS: clear + zero risk
    ajas_path = Path("storage/originals/989798e75a4f454cb9da1e657ea64e11.jpg")
    if ajas_path.is_file():
        ajas_tamp = analyze_tampering(ajas_path)
        assert ajas_tamp["status"] == "NO_VISUAL_ANOMALY_DETECTED", ajas_tamp
        assert ajas_tamp["suspicious_regions"] == []

    # 3. GARAM DHARAM: background table corner ignored, clear
    gd_path = Path("storage/originals/2904c8157c984d9db83068ba660d27a5.jpg")
    if gd_path.is_file():
        gd_tamp = analyze_tampering(gd_path)
        assert gd_tamp["status"] == "NO_VISUAL_ANOMALY_DETECTED", gd_tamp
        assert gd_tamp["suspicious_regions"] == []

    # 4. Tampered demo sample: flagged with receipt-bounded region + reference dimensions
    tampered_path = Path("ai_engine/demo_images/case3_tampered_amount.jpg")
    if tampered_path.is_file():
        t_rep = analyze_tampering(tampered_path)
        assert t_rep["status"] == "REVIEW_RECOMMENDED", t_rep
        assert len(t_rep["suspicious_regions"]) >= 1
        for reg in t_rep["suspicious_regions"]:
            assert reg["analyzed_width"] == t_rep["analyzed_width"]
            assert reg["analyzed_height"] == t_rep["analyzed_height"]
            assert reg["indicator"]
            assert reg["score"] is not None


if __name__ == "__main__":
    test_exif_orientation_and_table_roi()
    test_real_receipts_ramashraya_garam_dharam_ajas_and_tampered()
    print("ALL test_tampering_roi ASSERTIONS PASSED!")
