
from datetime import datetime, timezone

from backend import config


def format_deleted_timestamp_label(raw_ts: str | None) -> str:
    """Format an ISO timestamp cleanly as 'YYYY-MM-DD HH:MM UTC' for soft-flag messages."""
    if not raw_ts:
        return "an earlier date"
    try:
        dt = datetime.fromisoformat(str(raw_ts).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except ValueError:
        return str(raw_ts).strip()


def calculate_risk(
    verification: dict,
    duplicates: dict,
    tampering_analysis: dict | None = None,
    receipt: dict | None = None,
) -> dict:
    """
    Calculate an explainable review-priority score and structured point breakdown.

    This score is not a probability of fraud.
    """

    score = 0
    reasons: list[str] = []
    breakdown: list[dict] = []

    tampering_analysis = tampering_analysis or {}
    receipt = receipt or {}
    pts = config.RISK_POINTS

    def _add(key: str, points: int, reason_text: str) -> None:
        nonlocal score
        score += points
        reasons.append(reason_text)
        breakdown.append({"key": key, "reason": reason_text, "points": int(points)})

    # 1. Financial verification
    arithmetic = verification.get("arithmetic", {})
    if arithmetic.get("status") == "MISMATCH":
        _add("arithmetic_mismatch", pts["arithmetic_mismatch"], "Receipt arithmetic does not reconcile.")

    line_items = verification.get("line_items", {})
    if line_items.get("status") == "MISMATCH":
        _add("line_items_mismatch", pts["line_items_mismatch"], "Line-item totals do not match the subtotal.")

    # 2. Duplicate detection
    exact = duplicates.get("exact_file", {})
    exact_history = duplicates.get("exact_file_history") or {}
    if exact.get("status") == "MATCH":
        if exact.get("permanently_deleted"):
            when_label = format_deleted_timestamp_label(exact.get("deleted_at"))
            reason_txt = (
                f"Rejected: this exact file was uploaded before and permanently deleted on {when_label}."
            )
            score += pts["exact_duplicate"]
            reasons.append(reason_txt)
            breakdown.append({
                "key": "PREVIOUSLY_DELETED_DUPLICATE",
                "reason": reason_txt,
                "points": int(pts["exact_duplicate"]),
                "deleted_at": exact.get("deleted_at"),
                "matched_receipt_id": exact.get("matched_receipt_id"),
            })
        else:
            _add("exact_duplicate", pts["exact_duplicate"], "An identical receipt file was previously uploaded.")
    elif exact_history.get("status") == "MATCH":
        when_label = format_deleted_timestamp_label(exact_history.get("deleted_at"))
        reason_txt = (
            f"Rejected: this exact file was uploaded before and permanently deleted on {when_label}."
        )
        score += pts["exact_duplicate"]
        reasons.append(reason_txt)
        breakdown.append({
            "key": "PREVIOUSLY_DELETED_DUPLICATE",
            "reason": reason_txt,
            "points": int(pts["exact_duplicate"]),
            "deleted_at": exact_history.get("deleted_at"),
            "matched_receipt_id": exact_history.get("matched_receipt_id"),
        })

    transaction = duplicates.get("transaction", {})
    if transaction.get("status") == "MATCH":
        _add("transaction_duplicate", pts["transaction_duplicate"], "Matching transaction details were found in an earlier receipt.")

    # 3. Tampering indicators (avoid +20 false positive when status is CLEAR and score < threshold)
    tampering_status = tampering_analysis.get("status")
    suspicious_regions = tampering_analysis.get("suspicious_regions", [])
    composite_score = tampering_analysis.get("composite_anomaly_score", 0)

    try:
        composite_score = float(composite_score)
    except (TypeError, ValueError):
        composite_score = 0.0

    is_clear_or_na = tampering_status in {"CLEAR", "NO_VISUAL_ANOMALY_DETECTED", "NOT_AVAILABLE", "ERROR", "INCONCLUSIVE", None}
    has_tampering_flag = (
        (
            tampering_status in {"REVIEW_REQUIRED", "REVIEW_RECOMMENDED"}
            and (bool(suspicious_regions) or composite_score >= config.TAMPERING_COMPOSITE_THRESHOLD or composite_score == 0.0)
        )
        or (not is_clear_or_na and bool(suspicious_regions))
    )
    # Wait: if explicit REVIEW_REQUIRED/REVIEW_RECOMMENDED was supplied without regions & low non-zero score (< threshold), avoid false positive;
    # if regions exist or status explicitly flagged with no low-score suppression, add +20.
    if has_tampering_flag and not (
        not suspicious_regions and 0.0 < composite_score < config.TAMPERING_COMPOSITE_THRESHOLD
    ):
        _add("visual_anomaly", pts["visual_anomaly"], "Visual anomaly indicators require manual review.")

    # 4. Required fields
    required_fields = verification.get("required_fields", {})
    if required_fields.get("status") == "INCOMPLETE":
        missing = required_fields.get("missing_fields", [])
        _add(
            "missing_required_fields",
            pts["missing_required_fields"],
            "Required receipt fields are missing: " + ", ".join(missing),
        )

    # 5. Date validation (partial/hidden dates do not get penalized as invalid dates)
    date_result = verification.get("date", {})
    date_status = date_result.get("status")
    if date_status == "MISMATCH":
        _add("invalid_date", pts["invalid_date"], "The extracted receipt date is invalid.")
    elif date_status == "INCOMPLETE" and pts["partial_date"] > 0:
        _add("partial_date", pts["partial_date"], "Only part of the receipt date is visible; confirm date.")

    # 6. OCR confidence
    confidence = receipt.get("confidence", {})
    uncertain_fields = receipt.get("uncertain_fields", [])
    low_confidence_fields = []

    if isinstance(confidence, dict):
        for field, value in confidence.items():
            try:
                if float(value) < config.REQUIRED_FIELD_CONFIDENCE_THRESHOLD:
                    low_confidence_fields.append(field)
            except (TypeError, ValueError):
                continue

    if low_confidence_fields or uncertain_fields:
        _add("low_confidence", pts["low_confidence"], "One or more extracted fields have low OCR confidence.")

    score = min(score, 100)

    # Determine review priority from config thresholds.
    if score >= config.RISK_HIGH_THRESHOLD:
        level = "HIGH_RISK"
        recommendation = (
            "Prioritize this receipt for manual review. "
            "Multiple verification signals require attention."
        )
    elif score >= config.RISK_REVIEW_THRESHOLD:
        level = "REVIEW_REQUIRED"
        recommendation = (
            "Review the flagged receipt details before approving."
        )
    else:
        level = "LOW_RISK"
        recommendation = (
            "Review the noted verification signal(s) below."
            if reasons
            else "No significant issues were detected by the available checks."
        )

    if not reasons:
        reasons.append("No significant issues were detected.")

    return {
        "score": score,
        "level": level,
        "reasons": reasons,
        "breakdown": breakdown,
        "recommendation": recommendation,
    }
