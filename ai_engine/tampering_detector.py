"""
ReceiptShield - Visual Tampering & Alteration Indicator Module

Uses OpenCV on the ORIGINAL (unpreprocessed) receipt image to detect
experimental visual signs of manipulation:
    1. Error Level Analysis (ELA) recompression anomalies
    2. Local noise variance inconsistencies (e.g., smooth pasted/whiteout boxes)
    3. Copy-move / cloned region matching (ORB keypoints)

Key Design Principles:
    - Never classify an image as suspicious based solely on global ELA score.
    - Never treat composite_anomaly_score as a fraud probability.
    - Return status="INCONCLUSIVE" with indicator_level="LOW_CONFIDENCE"
      whenever scores are elevated without localized suspicious regions.
    - Keep financial verification completely separate.

Install:
    pip install opencv-python numpy
"""

import json
import cv2
import numpy as np
from pathlib import Path


# --------------------------------------------------
# CONFIGURATION & THRESHOLDS
# --------------------------------------------------

GRID_ROWS = 12
GRID_COLS = 12
MAX_SUSPICIOUS_REGIONS = 6


# --------------------------------------------------
# 1. ERROR LEVEL ANALYSIS (ELA)
# --------------------------------------------------

def analyze_ela(image: np.ndarray, quality: int = 90) -> dict:
    """
    Recompresses the original BGR image in memory as JPEG and measures
    grid-level compression residual anomalies.

    Note: High global ELA scores can occur naturally due to prior JPEG
    resaving, resizing, or camera compression, so localized region
    corroboration is required before flagging a region.
    """
    success, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not success:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Unable to perform JPEG recompression analysis.",
        }

    recompressed = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    diff = cv2.absdiff(image, recompressed).astype(np.float32)
    gray_diff = np.mean(diff, axis=2)

    h, w = gray_diff.shape
    cell_h = max(1, h // GRID_ROWS)
    cell_w = max(1, w // GRID_COLS)

    cell_means = []
    cells = []

    for r in range(GRID_ROWS):
        for c in range(GRID_COLS):
            y1 = r * cell_h
            x1 = c * cell_w
            y2 = h if r == GRID_ROWS - 1 else (r + 1) * cell_h
            x2 = w if c == GRID_COLS - 1 else (c + 1) * cell_w

            patch = gray_diff[y1:y2, x1:x2]
            mean_val = float(np.mean(patch))
            cell_means.append(mean_val)
            cells.append((x1, y1, x2 - x1, y2 - y1, mean_val))

    median_err = float(np.median(cell_means))
    mad = float(np.median(np.abs(np.array(cell_means) - median_err))) + 1e-5

    suspicious_regions = []
    max_z = 0.0

    for x, y, cw, ch, val in cells:
        z_score = (val - median_err) / (1.4826 * mad)
        if z_score > max_z:
            max_z = z_score

        # Require both high statistical deviation AND elevated absolute residual
        if z_score > 2.6 and (val - median_err) > 1.5:
            suspicious_regions.append({
                "indicator": "ELA_COMPRESSION_ANOMALY",
                "bbox": [int(x), int(y), int(cw), int(ch)],
                "severity": round(min(1.0, z_score / 8.0), 2),
                "explanation": (
                    f"Localized JPEG recompression spike ({val:.1f} vs receipt median {median_err:.1f}); "
                    "region may have been pasted or saved at a different compression level."
                ),
            })

    normalized_score = round(min(1.0, max(0.0, (max_z - 2.0) / 6.0)), 2)

    if suspicious_regions:
        explanation = (
            f"Detected {len(suspicious_regions)} localized region(s) with compression residuals "
            "significantly higher than the rest of the receipt."
        )
    elif normalized_score >= 0.5:
        explanation = (
            "Elevated global JPEG compression differences detected, likely caused by prior "
            "resaving or resizing rather than a localized edit."
        )
    else:
        explanation = "JPEG compression error levels appear uniform across the receipt."

    return {
        "score": normalized_score,
        "regions": suspicious_regions,
        "explanation": explanation,
    }


# --------------------------------------------------
# 2. LOCAL NOISE VARIANCE CONSISTENCY
# --------------------------------------------------

def analyze_noise_consistency(image: np.ndarray) -> dict:
    """
    Uses a Laplacian high-pass filter to measure sensor/paper grain across grid blocks.
    Flags unusually smooth blocks (e.g., digital whiteout/paintbrush cover-ups) or
    unusually noisy pasted patches.
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    noise_map = np.abs(cv2.Laplacian(gray, cv2.CV_32F))

    h, w = noise_map.shape
    cell_h = max(1, h // GRID_ROWS)
    cell_w = max(1, w // GRID_COLS)

    cell_stds = []
    cells = []

    for r in range(GRID_ROWS):
        for c in range(GRID_COLS):
            y1 = r * cell_h
            x1 = c * cell_w
            y2 = h if r == GRID_ROWS - 1 else (r + 1) * cell_h
            x2 = w if c == GRID_COLS - 1 else (c + 1) * cell_w

            patch = noise_map[y1:y2, x1:x2]
            std_val = float(np.std(patch))
            cell_stds.append(std_val)
            cells.append((x1, y1, x2 - x1, y2 - y1, std_val))

    median_std = float(np.median(cell_stds))
    mad = float(np.median(np.abs(np.array(cell_stds) - median_std))) + 1e-5

    suspicious_regions = []
    max_dev = 0.0

    for x, y, cw, ch, val in cells:
        z_score = abs(val - median_std) / (1.4826 * mad)
        if z_score > max_dev:
            max_dev = z_score
        # Flag unusually smooth patches (e.g., digital whiteout box over text)
        if val < (median_std * 0.25) and median_std > 6.0:
            suspicious_regions.append({
                "indicator": "UNIFORM_SMOOTH_PATCH",
                "bbox": [int(x), int(y), int(cw), int(ch)],
                "severity": round(min(1.0, z_score / 8.0), 2),
                "explanation": (
                    "Region lacks natural paper/camera grain compared to surrounding receipt; "
                    "possible digital whiteout or solid-color overlay."
                ),
            })
        elif z_score > 6.5 and val > (median_std * 2.5):
            suspicious_regions.append({
                "indicator": "LOCAL_NOISE_SPIKE",
                "bbox": [int(x), int(y), int(cw), int(ch)],
                "severity": round(min(1.0, z_score / 8.0), 2),
                "explanation": (
                    "Sharp local edge/noise spike relative to neighboring receipt regions; "
                    "possible pasted text or sharp font splice."
                ),
            })

    normalized_score = round(min(1.0, max(0.0, (max_dev - 2.0) / 6.0)), 2)

    if suspicious_regions:
        explanation = (
            f"Detected {len(suspicious_regions)} region(s) where local surface grain or edge sharpness "
            "differs significantly from surrounding receipt paper."
        )
    else:
        explanation = "Surface grain and edge noise remain consistent across receipt regions."

    return {
        "score": normalized_score,
        "regions": suspicious_regions,
        "explanation": explanation,
    }


# --------------------------------------------------
# 3. COPY-MOVE / CLONED PATCH DETECTION
# --------------------------------------------------

def analyze_copy_move(image: np.ndarray) -> dict:
    """
    Uses ORB keypoints to detect duplicate feature clusters in distinct parts
    of the receipt (e.g., cloned digits, prices, or merchant stamps).
    """
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    min_distance = max(25.0, min(h, w) * 0.06)

    orb = cv2.ORB_create(nfeatures=800)
    keypoints, descriptors = orb.detectAndCompute(gray, None)

    if descriptors is None or len(keypoints) < 10:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Insufficient visual keypoints for copy-move comparison.",
        }

    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
    matches = bf.knnMatch(descriptors, descriptors, k=3)

    clone_pairs = []
    for match_group in matches:
        for m in match_group:
            if m.queryIdx == m.trainIdx:
                continue
            if m.distance < 22:
                pt1 = np.array(keypoints[m.queryIdx].pt)
                pt2 = np.array(keypoints[m.trainIdx].pt)
                dist = float(np.linalg.norm(pt1 - pt2))
                if dist > min_distance:
                    clone_pairs.append((pt1, pt2, m.distance))

    suspicious_regions = []
    if len(clone_pairs) >= 6:
        pts = np.array([p[1] for p in clone_pairs], dtype=np.int32)
        x, y, bw, bh = cv2.boundingRect(pts)
        suspicious_regions.append({
            "indicator": "COPY_MOVE_SIMILARITY",
            "bbox": [int(x), int(y), int(max(bw, 20)), int(max(bh, 20))],
            "severity": round(min(1.0, len(clone_pairs) / 20.0), 2),
            "explanation": (
                f"Detected {len(clone_pairs)} closely matching keypoint pairs across separated "
                "areas; may indicate duplicated digits or repeated template blocks."
            ),
        })

    score = round(min(1.0, len(clone_pairs) / 20.0), 2) if len(clone_pairs) >= 6 else 0.0

    if suspicious_regions:
        explanation = (
            f"Found {len(clone_pairs)} matching feature pairs across separate receipt areas; "
            "review highlighted region for duplicated digits or stamps."
        )
    else:
        explanation = "No duplicated or cloned visual patches detected across separated areas."

    return {
        "score": score,
        "regions": suspicious_regions,
        "explanation": explanation,
    }


# --------------------------------------------------
# MAIN TAMPERING ANALYSIS ENTRYPOINT
# --------------------------------------------------

def analyze_tampering(image_or_path) -> dict:
    """
    Run visual tampering indicator checks on an OpenCV BGR image or file path.
    Always pass the ORIGINAL (unpreprocessed) image for accurate forensic signals.

    Classification Rules:
        - Never flag an image as suspicious based solely on global ELA score.
        - If scores are elevated without any localized suspicious region,
          return status='INCONCLUSIVE' and indicator_level='LOW_CONFIDENCE'.
    """
    if isinstance(image_or_path, (str, Path)):
        path = Path(image_or_path)
        if not path.exists():
            raise FileNotFoundError(f"Image not found: {path}")
        image_bytes = np.fromfile(str(path), dtype=np.uint8)
        image = cv2.imdecode(image_bytes, cv2.IMREAD_COLOR)
    else:
        image = image_or_path

    if image is None or image.size == 0:
        raise ValueError("Invalid image supplied to tampering detector.")

    ela_res = analyze_ela(image)
    noise_res = analyze_noise_consistency(image)
    clone_res = analyze_copy_move(image)

    all_regions = (
        ela_res["regions"]
        + noise_res["regions"]
        + clone_res["regions"]
    )
    all_regions.sort(key=lambda r: r["severity"], reverse=True)
    all_regions = all_regions[:MAX_SUSPICIOUS_REGIONS]

    # Weight noise consistency and copy-move higher than global ELA to prevent
    # false positives from routine JPEG recompression
    composite_score = round(
        0.25 * ela_res["score"]
        + 0.45 * noise_res["score"]
        + 0.30 * clone_res["score"],
        2,
    )

    warnings = []
    if ela_res["score"] >= 0.5 and not ela_res["regions"]:
        warnings.append("Elevated global JPEG compression differences detected.")
    if not all_regions and (composite_score >= 0.25 or ela_res["score"] >= 0.5):
        warnings.append("No localized alteration region could be identified.")

    # Determine status & confidence strictly based on localized corroboration
    if len(all_regions) >= 2 and composite_score >= 0.55:
        status = "REVIEW_RECOMMENDED"
        indicator_level = "HIGH_CONFIDENCE_INDICATOR"
    elif len(all_regions) >= 1:
        status = "REVIEW_RECOMMENDED"
        indicator_level = "MODERATE_CONFIDENCE_INDICATOR"
    elif composite_score >= 0.25 or ela_res["score"] >= 0.5:
        # Global compression/noise variance without any localized bounding box
        status = "INCONCLUSIVE"
        indicator_level = "LOW_CONFIDENCE"
    else:
        status = "NO_VISUAL_ANOMALY_DETECTED"
        indicator_level = "LOW_CONFIDENCE"

    return {
        "status": status,
        "indicator_level": indicator_level,
        "composite_anomaly_score": composite_score,
        "indicators": {
            "ela_compression": {
                "score": ela_res["score"],
                "explanation": ela_res["explanation"],
            },
            "noise_consistency": {
                "score": noise_res["score"],
                "explanation": noise_res["explanation"],
            },
            "copy_move": {
                "score": clone_res["score"],
                "explanation": clone_res["explanation"],
            },
        },
        "suspicious_regions": all_regions,
        "warnings": warnings,
        "disclaimer": (
            "Experimental visual forensic indicators only; composite score is not a "
            "probability of fraud. Combine with independent backend financial verification."
        ),
    }


# --------------------------------------------------
# QUICK TEST RUNNER (3-CASE VALIDATION HELPER)
# --------------------------------------------------

if __name__ == "__main__":
    BASE_DIR = Path(__file__).resolve().parent
    test_img = BASE_DIR / "3.jpg"

    if test_img.exists():
        print("=== CASE 1: ORIGINAL BASELINE RECEIPT ===")
        report = analyze_tampering(test_img)
        print(json.dumps(report, indent=2))
    else:
        print(f"Place a test image at {test_img} to run standalone tampering analysis.")
