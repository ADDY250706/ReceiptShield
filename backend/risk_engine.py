
def calculate_risk(
    verification: dict,
    duplicates: dict,
    tampering_analysis: dict | None = None,
    receipt: dict | None = None
) -> dict:
    """
    Calculate an explainable review-priority score.

    This score is not a probability of fraud.
    """

    score = 0
    reasons = []

    tampering_analysis = tampering_analysis or {}
    receipt = receipt or {}

    # 1. Financial verification
    arithmetic = verification.get("arithmetic", {})
    if arithmetic.get("status") == "MISMATCH":
        score += 35
        reasons.append("Receipt arithmetic does not reconcile.")

    line_items = verification.get("line_items", {})
    if line_items.get("status") == "MISMATCH":
        score += 20
        reasons.append("Line-item totals do not match the subtotal.")

    # 2. Duplicate detection
    exact = duplicates.get("exact_file", {})
    if exact.get("status") == "MATCH":
        score += 40
        reasons.append("An identical receipt file was previously uploaded.")

    transaction = duplicates.get("transaction", {})
    if transaction.get("status") == "MATCH":
        score += 35
        reasons.append("Matching transaction details were found in an earlier receipt.")

        # 3. Tampering indicators
    tampering_status = tampering_analysis.get("status")

    suspicious_regions = tampering_analysis.get("suspicious_regions", [])
    composite_score = tampering_analysis.get("composite_anomaly_score", 0)

    try:
        composite_score = float(composite_score)
    except (TypeError, ValueError):
        composite_score = 0

    if (
        tampering_status in {"REVIEW_REQUIRED", "REVIEW_RECOMMENDED"}
        or bool(suspicious_regions)
        or composite_score > 0
    ):
        score += 20
        reasons.append("Visual anomaly indicators require manual review.")

    # 4. Required fields
    required_fields = verification.get("required_fields", {})
    if required_fields.get("status") == "INCOMPLETE":
        score += 10
        missing = required_fields.get("missing_fields", [])
        reasons.append(
            "Required receipt fields are missing: "
            + ", ".join(missing)
        )

    # 5. Date validation
    date_result = verification.get("date", {})
    if date_result.get("status") == "MISMATCH":
        score += 10
        reasons.append("The extracted receipt date is invalid.")

    # 6. OCR confidence
    confidence = receipt.get("confidence", {})
    uncertain_fields = receipt.get("uncertain_fields", [])

    low_confidence_fields = []

    if isinstance(confidence, dict):
        for field, value in confidence.items():
            try:
                if float(value) < 0.75:
                    low_confidence_fields.append(field)
            except (TypeError, ValueError):
                continue

    if low_confidence_fields or uncertain_fields:
        score += 5
        reasons.append("One or more extracted fields have low OCR confidence.")

    score = min(score, 100)

    # Determine review priority.
    if score >= 60:
        level = "HIGH_RISK"
        recommendation = (
            "Prioritize this receipt for manual review. "
            "Multiple verification signals require attention."
        )
    elif score >= 25:
        level = "REVIEW_REQUIRED"
        recommendation = (
            "Review the flagged receipt details before approving."
        )
    else:
        level = "LOW_RISK"
        recommendation = (
            "No significant issues were detected by the available checks."
        )

    if not reasons:
        reasons.append("No significant issues were detected.")

    return {
        "score": score,
        "level": level,
        "reasons": reasons,
        "recommendation": recommendation
    }
