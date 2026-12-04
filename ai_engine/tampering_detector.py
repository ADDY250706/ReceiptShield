"""
ReceiptShield - Experimental Visual Tampering Indicator Module

Uses OpenCV on the ORIGINAL receipt image to surface visual irregularities:
    1. ELA-style JPEG recompression residuals (candidate regions only)
    2. Local background-texture inconsistencies (printed text edges are masked)
    3. ORB copy-move candidates supported by geometrically consistent matches

Important limitations:
    - These are heuristic visual indicators, not proof of manipulation.
    - composite_anomaly_score is NOT a probability of fraud.
    - Ordinary printing, scanning, resizing, lighting and JPEG recompression
      can produce false positives.
    - Financial verification must remain a separate backend responsibility.

Install:
    pip install opencv-python numpy

Public entry point (kept compatible):
    analyze_tampering(image_or_path) -> dict

Bounding boxes are always [x1, y1, x2, y2] in ORIGINAL image pixels.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageOps


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

GRID_ROWS = 8
GRID_COLS = 8
MAX_SUSPICIOUS_REGIONS = 8
ELA_JPEG_QUALITY = 90

# Conservative thresholds: reduce false positives on genuine smartphone photos
ELA_Z_THRESHOLD = 3.5
ELA_MIN_ABSOLUTE_DELTA = 1.9
NOISE_MIN_BACKGROUND_PIXELS = 120
NOISE_MIN_MEDIAN = 1.2
NOISE_SMOOTH_RATIO = 0.22
NOISE_Z_THRESHOLD = 4.8
COPY_MOVE_MIN_MATCHES = 8
COPY_MOVE_MIN_REGION_SIDE = 24
COPY_MOVE_MIN_DISTANCE_FRACTION = 0.06
COPY_MOVE_RATIO_TEST = 0.72
COPY_MOVE_DISPLACEMENT_TOLERANCE = 8.0
ROI_MIN_CELL_OVERLAP = 0.70


def _load_image_and_orientation(image_or_path: Any) -> tuple[np.ndarray, int]:
    """Load an image, apply EXIF rotation so pixels match UI display, and return (BGR, orientation)."""
    exif_orientation = 1

    if isinstance(image_or_path, (str, Path)):
        path = Path(image_or_path)
        if not path.is_file():
            raise FileNotFoundError(f"Image not found: {path}")
        try:
            with Image.open(path) as pil_img:
                exif = pil_img.getexif()
                if exif:
                    exif_orientation = int(exif.get(274, 1) or 1)
                transposed = ImageOps.exif_transpose(pil_img)
                if transposed.mode == "RGBA":
                    rgb = transposed.convert("RGB")
                    image = cv2.cvtColor(np.asarray(rgb, dtype=np.uint8), cv2.COLOR_RGB2BGR)
                elif transposed.mode == "L":
                    image = cv2.cvtColor(np.asarray(transposed, dtype=np.uint8), cv2.COLOR_GRAY2BGR)
                else:
                    rgb = transposed.convert("RGB")
                    image = cv2.cvtColor(np.asarray(rgb, dtype=np.uint8), cv2.COLOR_RGB2BGR)
        except Exception:
            raw = np.fromfile(str(path), dtype=np.uint8)
            image = cv2.imdecode(raw, cv2.IMREAD_COLOR)
    else:
        image = np.asarray(image_or_path) if image_or_path is not None else None

    if image is None or image.size == 0:
        raise ValueError("Invalid image supplied to tampering detector.")

    if image.dtype != np.uint8:
        image = np.clip(image, 0, 255).astype(np.uint8)

    if image.ndim == 2:
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
    elif image.ndim == 3 and image.shape[2] == 4:
        image = cv2.cvtColor(image, cv2.COLOR_BGRA2BGR)
    elif image.ndim != 3 or image.shape[2] != 3:
        raise ValueError("Expected a grayscale, BGR or BGRA image.")

    h, w = image.shape[:2]
    if h < 32 or w < 32:
        raise ValueError("Image is too small for reliable visual analysis (minimum 32x32).")

    return np.ascontiguousarray(image), exif_orientation


def _as_bgr_image(image_or_path: Any) -> np.ndarray:
    """Load a path or normalize an ndarray to an EXIF-oriented 8-bit BGR image."""
    image, _ = _load_image_and_orientation(image_or_path)
    return image


def _detect_receipt_roi(image: np.ndarray) -> tuple[tuple[int, int, int, int], np.ndarray]:
    """
    Detect the bright receipt paper area and return (bbox_xyxy, uint8 binary mask).
    Falls back to the full frame when the receipt already fills most of the cropped image.
    """
    h, w = image.shape[:2]
    full_mask = np.full((h, w), 255, dtype=np.uint8)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (9, 9), 0)

    border_px = max(4, min(h, w) // 25)
    top = blur[:border_px, :].ravel()
    bottom = blur[h - border_px :, :].ravel()
    left = blur[:, :border_px].ravel()
    right = blur[:, w - border_px :].ravel()
    border_median = float(np.median(np.concatenate([top, bottom, left, right])))

    q20, q80 = np.percentile(blur, [20, 80])
    # Already tight-cropped on bright receipt paper
    if border_median >= 175.0 and (q80 - q20) < 60.0:
        return (0, 0, w, h), full_mask

    if (q80 - q20) < 28.0:
        return (0, 0, w, h), full_mask

    _, otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    kx = max(13, (w // 28) | 1)
    ky = max(13, (h // 28) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kx, ky))
    cleaned = cv2.morphologyEx(otsu, cv2.MORPH_CLOSE, kernel)
    cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_OPEN, kernel)

    contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return (0, 0, w, h), full_mask

    largest = max(contours, key=cv2.contourArea)
    area = float(cv2.contourArea(largest))
    total_area = float(w * h)
    if not (0.15 * total_area <= area <= 0.94 * total_area):
        return (0, 0, w, h), full_mask

    roi_mask = np.zeros((h, w), dtype=np.uint8)
    cv2.drawContours(roi_mask, [largest], -1, 255, thickness=-1)
    inside_vals = blur[roi_mask > 0]
    outside_vals = blur[roi_mask == 0]
    if inside_vals.size == 0 or outside_vals.size == 0:
        return (0, 0, w, h), full_mask
    if float(np.median(inside_vals)) - float(np.median(outside_vals)) < 16.0:
        return (0, 0, w, h), full_mask

    rx, ry, rw, rh = cv2.boundingRect(largest)
    return (int(rx), int(ry), int(rx + rw), int(ry + rh)), roi_mask


def _cell_in_roi(box: tuple[int, int, int, int], roi_mask: np.ndarray | None) -> bool:
    if roi_mask is None:
        return True
    x1, y1, x2, y2 = box
    patch = roi_mask[y1:y2, x1:x2]
    if patch.size == 0:
        return False
    return (float(np.count_nonzero(patch)) / float(patch.size)) >= ROI_MIN_CELL_OVERLAP


def _grid_boxes(height: int, width: int, rows: int = GRID_ROWS, cols: int = GRID_COLS):
    """Yield non-empty grid cells as x1,y1,x2,y2."""
    for r in range(rows):
        y1 = round(r * height / rows)
        y2 = round((r + 1) * height / rows)
        for c in range(cols):
            x1 = round(c * width / cols)
            x2 = round((c + 1) * width / cols)
            if x2 > x1 and y2 > y1:
                yield x1, y1, x2, y2


def _robust_z(value: float, median: float, mad: float) -> float:
    """Robust z-score using MAD, with a floor to avoid division by zero."""
    scale = max(1.4826 * mad, 0.25)
    return (value - median) / scale


def _region(indicator: str, box, severity: float, explanation: str) -> dict:
    x1, y1, x2, y2 = [int(v) for v in box]
    sc = round(float(np.clip(severity, 0.0, 1.0)), 2)
    return {
        "indicator": indicator,
        "bbox": [x1, y1, x2, y2],
        "bbox_format": "xyxy",
        "severity": sc,
        "score": sc,
        "explanation": explanation,
    }


# ---------------------------------------------------------------------------
# 1. ELA-style JPEG recompression analysis
# ---------------------------------------------------------------------------

def analyze_ela(
    image: np.ndarray,
    quality: int = ELA_JPEG_QUALITY,
    roi_mask: np.ndarray | None = None,
) -> dict:
    """Compare the image with an in-memory JPEG recompression inside the receipt ROI."""
    ok, encoded = cv2.imencode(
        ".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)]
    )
    if not ok:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Unable to perform JPEG recompression analysis.",
        }

    recompressed = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    if recompressed is None or recompressed.shape != image.shape:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Unable to decode recompressed image for comparison.",
        }

    diff = cv2.absdiff(image, recompressed).astype(np.float32)
    residual = np.mean(diff, axis=2)
    h, w = residual.shape

    cell_values = []
    cells = []
    for x1, y1, x2, y2 in _grid_boxes(h, w):
        if not _cell_in_roi((x1, y1, x2, y2), roi_mask):
            continue
        patch = residual[y1:y2, x1:x2]
        if roi_mask is not None:
            mask_patch = roi_mask[y1:y2, x1:x2] > 0
            value = float(np.mean(patch[mask_patch])) if np.any(mask_patch) else float(np.mean(patch))
        else:
            value = float(np.mean(patch))
        cell_values.append(value)
        cells.append((x1, y1, x2, y2, value))

    if len(cell_values) < 6:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Insufficient receipt area for JPEG recompression analysis.",
        }

    median_value = float(np.median(cell_values))
    mad = float(np.median(np.abs(np.asarray(cell_values) - median_value)))
    max_z = 0.0
    regions = []

    for x1, y1, x2, y2, value in cells:
        z = _robust_z(value, median_value, mad)
        max_z = max(max_z, z)
        if z >= ELA_Z_THRESHOLD and (value - median_value) >= ELA_MIN_ABSOLUTE_DELTA:
            regions.append(
                _region(
                    "ELA_COMPRESSION_ANOMALY",
                    (x1, y1, x2, y2),
                    min(1.0, z / 8.0),
                    (
                        f"Candidate region has a higher JPEG recompression residual "
                        f"({value:.2f}; receipt-cell median {median_value:.2f}). "
                        "This can also result from ordinary compression or resizing."
                    ),
                )
            )

    score = round(float(np.clip((max_z - 2.0) / 7.0, 0.0, 1.0)), 2)
    if regions:
        explanation = f"Found {len(regions)} grid cell(s) within receipt bounds with elevated recompression residuals; review visually."
    elif score >= 0.5:
        explanation = (
            "Elevated global JPEG recompression variation was observed, but no localized "
            "ELA region passed the conservative threshold. This is not proof of editing."
        )
    else:
        explanation = "No strong localized JPEG recompression outlier was detected."

    return {"score": score, "regions": regions, "explanation": explanation}


# ---------------------------------------------------------------------------
# 2. Local background texture consistency
# ---------------------------------------------------------------------------

def analyze_noise_consistency(
    image: np.ndarray,
    roi_mask: np.ndarray | None = None,
) -> dict:
    """Look for unusually smooth background patches inside the receipt ROI, masking printed text."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    gray_blur = cv2.GaussianBlur(gray, (3, 3), 0)

    _, dark_text = cv2.threshold(
        gray_blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU
    )
    text_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    text_mask = cv2.dilate(dark_text, text_kernel, iterations=1)

    gx = cv2.Sobel(gray_blur, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray_blur, cv2.CV_32F, 0, 1, ksize=3)
    gradient = cv2.magnitude(gx, gy)
    edge_threshold = max(18.0, float(np.percentile(gradient, 75)))
    edge_mask = (gradient >= edge_threshold).astype(np.uint8) * 255
    edge_mask = cv2.dilate(edge_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))

    excluded = cv2.bitwise_or(text_mask, edge_mask)
    background_mask = cv2.bitwise_not(excluded)
    if roi_mask is not None:
        background_mask = cv2.bitwise_and(background_mask, roi_mask)

    lap = np.abs(cv2.Laplacian(gray_blur, cv2.CV_32F, ksize=3))
    h, w = gray.shape
    values = []
    cells = []

    for x1, y1, x2, y2 in _grid_boxes(h, w):
        if not _cell_in_roi((x1, y1, x2, y2), roi_mask):
            continue
        patch_mask = background_mask[y1:y2, x1:x2] > 0
        if int(np.count_nonzero(patch_mask)) < NOISE_MIN_BACKGROUND_PIXELS:
            continue
        patch_values = lap[y1:y2, x1:x2][patch_mask]
        value = float(np.median(patch_values))
        values.append(value)
        cells.append((x1, y1, x2, y2, value))

    if len(values) < 6:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Insufficient clean background area for texture consistency analysis.",
        }

    median_value = float(np.median(values))
    mad = float(np.median(np.abs(np.asarray(values) - median_value)))
    max_dev = 0.0
    regions = []

    # Only flag unusually smooth background patches. High text-edge response is
    # deliberately not considered suspicious by itself.
    if median_value >= NOISE_MIN_MEDIAN:
        for x1, y1, x2, y2, value in cells:
            z = _robust_z(median_value - value, 0.0, mad)
            max_dev = max(max_dev, z)
            ratio = value / max(median_value, 1e-6)
            if ratio <= NOISE_SMOOTH_RATIO and z >= NOISE_Z_THRESHOLD:
                regions.append(
                    _region(
                        "UNUSUALLY_SMOOTH_BACKGROUND",
                        (x1, y1, x2, y2),
                        min(1.0, z / 8.0),
                        (
                            "Background texture in this candidate region is smoother than "
                            "other sampled background areas. Blank paper, lighting, scanning "
                            "or image processing can produce the same pattern."
                        ),
                    )
                )

    score = round(float(np.clip((max_dev - 2.0) / 7.0, 0.0, 1.0)), 2)
    if regions:
        explanation = (
            f"Found {len(regions)} unusually smooth background candidate region(s) after "
            "masking likely printed text and strong edges."
        )
    else:
        explanation = (
            "No strong unusually-smooth background patch was detected after masking likely "
            "printed text and strong edges."
        )

    return {"score": score, "regions": regions, "explanation": explanation}


# ---------------------------------------------------------------------------
# 3. ORB copy-move candidate detection
# ---------------------------------------------------------------------------

def analyze_copy_move(
    image: np.ndarray,
    roi_mask: np.ndarray | None = None,
) -> dict:
    """Find ORB matches with a consistent spatial displacement inside the receipt ROI."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    min_distance = max(25.0, min(h, w) * COPY_MOVE_MIN_DISTANCE_FRACTION)

    orb = cv2.ORB_create(nfeatures=1200, scaleFactor=1.2, nlevels=8)
    keypoints, descriptors = orb.detectAndCompute(gray, roi_mask)
    if descriptors is None or len(keypoints) < 12:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Insufficient ORB features for copy-move comparison.",
        }

    matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
    knn_matches = matcher.knnMatch(descriptors, descriptors, k=3)
    candidates = []

    for group in knn_matches:
        if len(group) < 2:
            continue
        # Evaluate each query's best non-self match; k=3 allows self-match to
        # be skipped without accidentally comparing the descriptor to itself.
        group = sorted(group, key=lambda m: m.distance)
        non_self = [m for m in group if m.queryIdx != m.trainIdx]
        if len(non_self) < 2:
            continue
        best, second = non_self[0], non_self[1]
        if best.distance >= COPY_MOVE_RATIO_TEST * second.distance:
            continue

        p1 = np.asarray(keypoints[best.queryIdx].pt, dtype=np.float32)
        p2 = np.asarray(keypoints[best.trainIdx].pt, dtype=np.float32)
        displacement = p2 - p1
        if float(np.linalg.norm(displacement)) < min_distance:
            continue
        candidates.append((p1, p2, float(best.distance), displacement))

    if len(candidates) < COPY_MOVE_MIN_MATCHES:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "No sufficiently supported geometrically consistent copy-move match cluster was detected.",
        }

    # Find the displacement cluster with the most supporting descriptor pairs.
    displacements = np.asarray([item[3] for item in candidates], dtype=np.float32)
    best_indices = []
    for displacement in displacements:
        distances = np.linalg.norm(displacements - displacement, axis=1)
        indices = np.where(distances <= COPY_MOVE_DISPLACEMENT_TOLERANCE)[0].tolist()
        if len(indices) > len(best_indices):
            best_indices = indices

    if len(best_indices) < COPY_MOVE_MIN_MATCHES:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "ORB matches did not form a consistent spatial-displacement cluster.",
        }

    selected = [candidates[i] for i in best_indices]
    source_points = np.asarray([item[0] for item in selected], dtype=np.float32)
    target_points = np.asarray([item[1] for item in selected], dtype=np.float32)

    # Keep only matches agreeing with a robust translation model.
    median_displacement = np.median(target_points - source_points, axis=0)
    residuals = np.linalg.norm((target_points - source_points) - median_displacement, axis=1)
    inliers = residuals <= COPY_MOVE_DISPLACEMENT_TOLERANCE
    source_inliers = source_points[inliers]
    target_inliers = target_points[inliers]

    if len(source_inliers) < COPY_MOVE_MIN_MATCHES:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": "Copy-move candidates failed spatial consistency filtering.",
        }

    # Report the target cluster and include its matched source cluster in metadata
    # so the UI can optionally visualize both locations.
    tx, ty, tw, th = cv2.boundingRect(np.round(target_inliers).astype(np.int32))
    sx, sy, sw, sh = cv2.boundingRect(np.round(source_inliers).astype(np.int32))
    target_box = (tx, ty, min(w, tx + tw), min(h, ty + th))
    source_box = (sx, sy, min(w, sx + sw), min(h, sy + sh))

    # Receipt text contains many repeated glyphs and digit shapes. Tiny or very
    # thin matched clusters are therefore especially prone to false positives.
    # Keep copy-move as a candidate only when both matched clusters have a
    # meaningful two-dimensional footprint.
    target_width = target_box[2] - target_box[0]
    target_height = target_box[3] - target_box[1]
    source_width = source_box[2] - source_box[0]
    source_height = source_box[3] - source_box[1]
    if min(target_width, target_height, source_width, source_height) < COPY_MOVE_MIN_REGION_SIDE:
        return {
            "score": 0.0,
            "regions": [],
            "explanation": (
                "ORB matches formed a narrow or small text-like cluster; repeated receipt "
                "characters can cause this, so it was not reported as a copy-move candidate."
            ),
        }

    count = int(len(source_inliers))
    score = round(float(np.clip(count / 15.0, 0.0, 1.0)), 2)
    region = _region(
        "COPY_MOVE_MATCH_CLUSTER",
        target_box,
        score,
        (
            f"Found {count} ORB feature matches with a similar spatial displacement. "
            "Repeated receipt layout elements can also create matches; inspect both matched areas."
        ),
    )
    region["matched_source_bbox"] = [int(v) for v in source_box]

    return {
        "score": score,
        "regions": [region],
        "explanation": (
            f"Found {count} geometrically consistent ORB feature matches; this is a copy-move "
            "candidate, not confirmation of cloning."
        ),
    }


# ---------------------------------------------------------------------------
# Region consolidation and final classification
# ---------------------------------------------------------------------------

def _iou(a, b) -> float:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0, ix2 - ix1), max(0, iy2 - iy1)
    intersection = iw * ih
    area_a = max(0, ax2 - ax1) * max(0, ay2 - ay1)
    area_b = max(0, bx2 - bx1) * max(0, by2 - by1)
    union = area_a + area_b - intersection
    return intersection / union if union else 0.0


def _deduplicate_regions(regions: list[dict], limit: int) -> list[dict]:
    """Remove highly overlapping boxes so repeated grid cells do not dominate."""
    ordered = sorted(regions, key=lambda r: r.get("severity", 0.0), reverse=True)
    kept = []
    for candidate in ordered:
        if any(
            candidate.get("indicator") == existing.get("indicator")
            and _iou(candidate["bbox"], existing["bbox"]) >= 0.45
            for existing in kept
        ):
            continue
        kept.append(candidate)
        if len(kept) >= limit:
            break
    return kept


def _merge_adjacent_regions(regions: list[dict], pad: int = 4) -> list[dict]:
    """Merge touching or overlapping regions of the same indicator into unified boxes."""
    if not regions:
        return []
    merged: list[dict] = []
    by_indicator: dict[str, list[dict]] = {}
    for reg in regions:
        by_indicator.setdefault(reg.get("indicator", "UNKNOWN"), []).append(reg)

    for ind, group in by_indicator.items():
        pending = [dict(r, bbox=list(r["bbox"])) for r in group]
        changed = True
        while changed:
            changed = False
            next_list: list[dict] = []
            while pending:
                curr = pending.pop(0)
                cx1, cy1, cx2, cy2 = curr["bbox"]
                merged_idx = None
                for i, other in enumerate(pending):
                    ox1, oy1, ox2, oy2 = other["bbox"]
                    # Adjacent/touching or overlapping within small tile tolerance
                    if not (cx2 + pad < ox1 or ox2 + pad < cx1 or cy2 + pad < oy1 or oy2 + pad < cy1):
                        merged_idx = i
                        break
                if merged_idx is not None:
                    other = pending.pop(merged_idx)
                    ox1, oy1, ox2, oy2 = other["bbox"]
                    curr["bbox"] = [min(cx1, ox1), min(cy1, oy1), max(cx2, ox2), max(cy2, oy2)]
                    curr["severity"] = max(float(curr.get("severity", 0.0)), float(other.get("severity", 0.0)))
                    curr["score"] = curr["severity"]
                    changed = True
                next_list.append(curr)
            pending = next_list
        merged.extend(pending)
    return sorted(merged, key=lambda r: float(r.get("severity", 0.0)), reverse=True)


def analyze_tampering(image_or_path) -> dict:
    """Run EXIF-normalized, receipt-ROI visual checks on an original image or image path."""
    image, orientation = _load_image_and_orientation(image_or_path)
    height, width = image.shape[:2]
    receipt_roi, roi_mask = _detect_receipt_roi(image)

    ela_res = analyze_ela(image, roi_mask=roi_mask)
    noise_res = analyze_noise_consistency(image, roi_mask=roi_mask)
    clone_res = analyze_copy_move(image, roi_mask=roi_mask)

    raw_regions = _deduplicate_regions(
        ela_res["regions"] + noise_res["regions"] + clone_res["regions"],
        MAX_SUSPICIOUS_REGIONS,
    )
    merged_regions = _merge_adjacent_regions(raw_regions)

    composite_score = round(
        0.25 * ela_res["score"]
        + 0.40 * noise_res["score"]
        + 0.35 * clone_res["score"],
        2,
    )

    raw_types = {region["indicator"] for region in merged_regions}
    raw_families = set()
    if any(name.startswith("ELA_") for name in raw_types):
        raw_families.add("ela")
    if "UNUSUALLY_SMOOTH_BACKGROUND" in raw_types:
        raw_families.add("texture")
    if any(name.startswith("COPY_MOVE_") for name in raw_types):
        raw_families.add("copy_move")

    has_copy_move = bool(clone_res["regions"])
    has_strong_ela = any(float(r.get("severity", 0.0)) >= 0.65 for r in ela_res["regions"])
    has_agreement = len(raw_families) >= 2 or (
        bool(noise_res["regions"]) and float(ela_res.get("score", 0.0)) >= 0.25
    )

    # Suppress isolated single weak texture tiles (common on natural phone photos)
    if has_agreement or has_copy_move or has_strong_ela:
        all_regions = [
            {
                **r,
                "analyzed_width": int(width),
                "analyzed_height": int(height),
                "orientation": int(orientation),
            }
            for r in merged_regions
        ]
    else:
        all_regions = []

    warnings = []
    if ela_res["score"] >= 0.5 and not ela_res["regions"]:
        warnings.append(
            "Elevated global JPEG recompression variation detected; this may result from ordinary resaving or resizing."
        )
    if all_regions:
        warnings.append(
            "Highlighted areas are candidate visual irregularities within the receipt bounds, not confirmed edits."
        )
    elif merged_regions and not all_regions:
        warnings.append(
            "Isolated single-indicator texture variation was below the multi-signal confirmation threshold."
        )
    if not all_regions and (composite_score >= 0.45 or ela_res["score"] >= 0.5):
        warnings.append("Elevated heuristic scores were not supported by corroborated localized regions.")
    if clone_res["score"] == 0.0:
        warnings.append("No reliable copy-move match cluster was established; this does not rule out image manipulation.")

    if (len(raw_families) >= 2 and composite_score >= 0.45) or has_copy_move:
        status = "REVIEW_RECOMMENDED"
        indicator_level = (
            "HIGH_VISUAL_ANOMALY" if composite_score >= 0.55 else "MODERATE_VISUAL_ANOMALY"
        )
    elif all_regions:
        status = "REVIEW_RECOMMENDED"
        indicator_level = "MODERATE_VISUAL_ANOMALY"
    elif composite_score >= 0.5 or ela_res["score"] >= 0.55:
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
        "image_dimensions": {
            "width": int(width),
            "height": int(height),
            "analyzed_width": int(width),
            "analyzed_height": int(height),
            "orientation": int(orientation),
        },
        "analyzed_width": int(width),
        "analyzed_height": int(height),
        "orientation": int(orientation),
        "receipt_roi": list(receipt_roi),
        "bbox_format": "xyxy",
        "disclaimer": (
            "Experimental visual forensic indicators only. Scores are heuristic and are not a "
            "probability of fraud; highlighted regions are candidates for human review. "
            "Combine with independent backend financial verification."
        ),
    }


# ---------------------------------------------------------------------------
# Standalone smoke test
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    base_dir = Path(__file__).resolve().parent
    test_image = base_dir / "demo_images" / "case3_tampered_amount.jpg"

    if test_image.exists():
        report = analyze_tampering(test_image)
        print(json.dumps(report, indent=2))
    else:
        print(f"Place a test image at {test_image} to run standalone analysis.")
