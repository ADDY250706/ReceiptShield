"""Automatic server-side decision workflow evaluation using configurable thresholds."""

from datetime import datetime, timezone
import random
from typing import Callable

from backend import config


def _has_low_confidence_required_fields(receipt: dict) -> list[str]:
    """Identify required fields that are missing, uncertain, or below the confidence threshold."""
    confidence = receipt.get("confidence") or {}
    uncertain = {str(x) for x in (receipt.get("uncertain_fields") or [])}
    flagged: list[str] = []

    for field in config.REQUIRED_DECISION_FIELDS:
        if field == "currency":
            if not receipt.get("currency") or receipt.get("currency_needs_review"):
                flagged.append("currency")
                continue
        else:
            val = receipt.get(field)
            if val is None or val == "":
                flagged.append(field)
                continue

        if field in uncertain:
            flagged.append(field)
            continue

        if isinstance(confidence, dict) and confidence.get(field) is not None:
            try:
                if float(confidence[field]) < config.REQUIRED_FIELD_CONFIDENCE_THRESHOLD:
                    flagged.append(field)
            except (TypeError, ValueError):
                continue

    return flagged


def evaluate_system_decision(
    *,
    verification: dict,
    duplicates: dict,
    tampering_analysis: dict | None = None,
    receipt: dict | None = None,
    risk: dict | None = None,
    shadow_mode: bool | None = None,
    spot_check_percent: float | None = None,
    spot_check_rng: Callable[[], float] = random.random,
) -> dict:
    """
    Evaluate automated receipt decision after verification & duplicate checks:
    - rejected: exact-file duplicate OR risk level HIGH_RISK (>= RISK_HIGH_THRESHOLD)
    - passed: LOW_RISK AND totals PASS AND currency confirmed AND no duplicate matches
              AND no low-confidence required fields AND no suspicious image regions
    - needs_review: everything else
    """
    ver = verification or {}
    dup = duplicates or {}
    tamp = tampering_analysis or {}
    rec = receipt or {}
    risk_data = risk or {}

    risk_score = int(risk_data.get("score") or 0)
    risk_level = risk_data.get("level") or "REVIEW_REQUIRED"

    exact_file = dup.get("exact_file") or {}
    exact_history = dup.get("exact_file_history") or {}
    tx_dup = dup.get("transaction") or {}
    vis_dup = dup.get("visual_similarity") or {}

    exact_match_id = (
        exact_file.get("matched_receipt_id")
        if exact_file.get("status") == "MATCH" and exact_file.get("matched_receipt_id")
        else (
            exact_history.get("matched_receipt_id")
            if exact_history.get("status") == "MATCH" and exact_history.get("matched_receipt_id")
            else None
        )
    )
    is_perm_deleted_exact = bool(
        exact_match_id
        and (
            (exact_file.get("status") == "MATCH" and exact_file.get("permanently_deleted"))
            or (exact_history.get("status") == "MATCH" and exact_history.get("permanently_deleted"))
        )
    )
    perm_deleted_at = exact_file.get("deleted_at") or exact_history.get("deleted_at")
    any_dup_match = any(
        isinstance(entry, dict) and entry.get("status") in {"MATCH", "POTENTIAL_MATCH"}
        for entry in (exact_file, exact_history, tx_dup, vis_dup)
    )

    arithmetic_status = (ver.get("arithmetic") or {}).get("status")
    line_items_status = (ver.get("line_items") or {}).get("status")
    req_status = (ver.get("required_fields") or {}).get("status")
    date_status = (ver.get("date") or {}).get("status")
    currency_confirmed = bool(rec.get("currency")) and not bool(rec.get("currency_needs_review"))

    low_conf_required = _has_low_confidence_required_fields(rec)
    suspicious_regions = tamp.get("suspicious_regions") or []
    tamp_status = tamp.get("status")
    has_suspicious_image = bool(suspicious_regions) or tamp_status in {
        "REVIEW_REQUIRED",
        "REVIEW_RECOMMENDED",
    }

    if exact_match_id or risk_score >= config.RISK_HIGH_THRESHOLD or risk_level == "HIGH_RISK":
        system_decision = "rejected"
        detected_duplicate_of = exact_match_id
    elif (
        risk_level == "LOW_RISK"
        and risk_score < config.RISK_REVIEW_THRESHOLD
        and arithmetic_status == "PASS"
        and line_items_status != "MISMATCH"
        and req_status == "PASS"
        and date_status == "PASS"
        and currency_confirmed
        and not any_dup_match
        and not low_conf_required
        and not has_suspicious_image
    ):
        system_decision = "passed"
        detected_duplicate_of = None
    else:
        system_decision = "needs_review"
        detected_duplicate_of = None

    # Build structured decision_reasons ([{ key, reason, points, ... }])
    decision_reasons: list[dict] = []
    seen_keys: set[str] = set()

    def _add_reason(
        key: str,
        reason: str,
        points: int = 0,
        *,
        deleted_at: str | None = None,
        matched_receipt_id: str | None = None,
    ) -> None:
        if key in seen_keys or not reason:
            return
        seen_keys.add(key)
        entry: dict = {"key": key, "reason": reason, "points": int(points)}
        if deleted_at:
            entry["deleted_at"] = deleted_at
        if matched_receipt_id:
            entry["matched_receipt_id"] = matched_receipt_id
        decision_reasons.append(entry)

    for item in risk_data.get("breakdown") or []:
        if isinstance(item, dict) and item.get("key") and item.get("reason"):
            _add_reason(
                str(item["key"]),
                str(item["reason"]),
                int(item.get("points") or 0),
                deleted_at=item.get("deleted_at"),
                matched_receipt_id=item.get("matched_receipt_id"),
            )

    if detected_duplicate_of:
        if is_perm_deleted_exact and "PREVIOUSLY_DELETED_DUPLICATE" not in seen_keys:
            from backend.risk_engine import format_deleted_timestamp_label

            when_label = format_deleted_timestamp_label(perm_deleted_at)
            _add_reason(
                "PREVIOUSLY_DELETED_DUPLICATE",
                f"Rejected: this exact file was uploaded before and permanently deleted on {when_label}.",
                config.RISK_POINTS["exact_duplicate"],
                deleted_at=perm_deleted_at,
                matched_receipt_id=detected_duplicate_of,
            )
        elif not is_perm_deleted_exact and "exact_duplicate" not in seen_keys:
            _add_reason(
                "exact_duplicate",
                "An identical receipt file was previously uploaded.",
                config.RISK_POINTS["exact_duplicate"],
            )

    if arithmetic_status != "PASS" and "arithmetic_mismatch" not in seen_keys:
        _add_reason(
            "totals_unverified",
            (ver.get("arithmetic") or {}).get("message")
            or "Totals check did not pass automatically.",
            0,
        )

    if not currency_confirmed:
        _add_reason("unconfirmed_currency", "Currency needs confirmation before auto-approval.", 0)

    if vis_dup.get("status") in {"MATCH", "POTENTIAL_MATCH"}:
        if vis_dup.get("permanently_deleted"):
            _add_reason(
                "visual_duplicate",
                "Visually similar receipt detected (earlier receipt was permanently deleted).",
                0,
            )
        else:
            _add_reason("visual_duplicate", "Visually similar receipt detected and needs review.", 0)

    if tx_dup.get("status") in {"MATCH", "POTENTIAL_MATCH"} and "transaction_duplicate" not in seen_keys:
        _add_reason(
            "transaction_duplicate",
            "Matching transaction details were found in an earlier receipt.",
            config.RISK_POINTS["transaction_duplicate"],
        )

    if date_status != "PASS" and "invalid_date" not in seen_keys:
        _add_reason(
            "partial_date",
            (ver.get("date") or {}).get("message") or "Receipt date needs confirmation.",
            0,
        )

    if low_conf_required and "low_confidence" not in seen_keys:
        _add_reason(
            "low_confidence_required",
            f"Required field(s) need confirmation: {', '.join(low_conf_required)}.",
            0,
        )

    if has_suspicious_image and "visual_anomaly" not in seen_keys:
        _add_reason(
            "visual_anomaly",
            "Image integrity check flagged candidate regions for review.",
            config.RISK_POINTS["visual_anomaly"],
        )

    if system_decision == "passed":
        _add_reason(
            "clean_pass",
            "All verification checks passed with low risk and confirmed currency.",
            0,
        )

    pct = (
        config.SPOT_CHECK_PERCENT
        if spot_check_percent is None
        else max(0.0, min(100.0, float(spot_check_percent)))
    )
    use_shadow = config.SHADOW_MODE if shadow_mode is None else bool(shadow_mode)

    spot_check = (
        system_decision == "passed"
        and pct > 0.0
        and float(spot_check_rng()) < (pct / 100.0)
    )
    if spot_check:
        _add_reason(
            "spot_check",
            f"Selected for random quality spot check ({pct:g}% sample).",
            0,
        )

    decided_at = datetime.now(timezone.utc).isoformat()

    if use_shadow:
        final_decision = "needs_review"
        effective_duplicate_of = None
    else:
        final_decision = system_decision
        effective_duplicate_of = detected_duplicate_of

    return {
        "system_decision": system_decision,
        "final_decision": final_decision,
        "decision_source": "system",
        "decision_reasons": decision_reasons,
        "decided_by": "system",
        "decided_at": decided_at,
        "rules_version": config.RULES_VERSION,
        "duplicate_of": effective_duplicate_of,
        "duplicate_decision": "duplicate" if effective_duplicate_of else None,
        "duplicate_status": "duplicate" if effective_duplicate_of else None,
        "spot_check": spot_check,
        "shadow_mode": use_shadow,
    }
