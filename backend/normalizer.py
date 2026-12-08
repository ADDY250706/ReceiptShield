from typing import Any

from backend.currency import to_minor_units, validate_currency_code


def normalize_ai_result(raw: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise TypeError("AI engine must return a dictionary.")

    items = raw.get("items") or []

    validated_code, is_valid_code = validate_currency_code(raw.get("currency"))
    currency_needs_review = (
        bool(raw.get("currency_needs_review")) or not is_valid_code or validated_code is None
    )
    currency_symbol = raw.get("currency_symbol")
    currency_confidence = raw.get("currency_confidence")

    parser_metadata = raw.get("parser_metadata") or {}
    if not is_valid_code:
        currency_confidence = "low"
        warnings = list(parser_metadata.get("warnings") or [])
        warnings.append(f"Invalid currency code rejected: {raw.get('currency')!r}")
        parser_metadata["warnings"] = warnings

    raw_breakdown = raw.get("tax_breakdown") or []
    normalized_breakdown = []
    if isinstance(raw_breakdown, list):
        for entry in raw_breakdown:
            if not isinstance(entry, dict):
                continue
            row_name = entry.get("name") or entry.get("label") or entry.get("type") or "Tax"
            row_amt = entry.get("amount")
            normalized_breakdown.append({
                "name": row_name,
                "label": row_name,
                "rate": entry.get("rate"),
                "amount": row_amt,
                "amount_minor_units": entry.get("amount_minor_units")
                if entry.get("amount_minor_units") is not None
                else to_minor_units(row_amt, validated_code),
            })

    receipt = {
        "merchant": raw.get("merchant"),
        "invoice_number": raw.get("receipt_number"),
        "date": raw.get("date"),
        "time": raw.get("time"),
        "currency": validated_code,
        "currency_symbol": currency_symbol,
        "currency_confidence": currency_confidence,
        "currency_needs_review": currency_needs_review,
        "subtotal": raw.get("subtotal"),
        "subtotal_minor_units": raw.get("subtotal_minor_units")
        if raw.get("subtotal_minor_units") is not None
        else to_minor_units(raw.get("subtotal"), validated_code),
        "discount": raw.get("discount"),
        "discount_minor_units": raw.get("discount_minor_units")
        if raw.get("discount_minor_units") is not None
        else to_minor_units(raw.get("discount"), validated_code),
        "tax_rate": raw.get("tax_rate"),
        "tax": raw.get("tax"),
        "tax_minor_units": raw.get("tax_minor_units")
        if raw.get("tax_minor_units") is not None
        else to_minor_units(raw.get("tax"), validated_code),
        "tax_breakdown": normalized_breakdown,
        "additional_charges": raw.get("additional_charges"),
        "additional_charges_minor_units": raw.get("additional_charges_minor_units")
        if raw.get("additional_charges_minor_units") is not None
        else to_minor_units(raw.get("additional_charges"), validated_code),
        "round_off": raw.get("round_off"),
        "round_off_minor_units": raw.get("round_off_minor_units")
        if raw.get("round_off_minor_units") is not None
        else to_minor_units(raw.get("round_off"), validated_code),
        "total": raw.get("total"),
        "total_minor_units": raw.get("total_minor_units")
        if raw.get("total_minor_units") is not None
        else to_minor_units(raw.get("total"), validated_code),
        "has_unparsed_taxes": bool(raw.get("has_unparsed_taxes")),
        "has_unparsed_adjustments": bool(raw.get("has_unparsed_adjustments")),
        "payment_method": raw.get("payment_method"),
        "items": [],
        "confidence": raw.get("confidence") or {},
        "uncertain_fields": raw.get("uncertain_fields") or [],
    }

    for item in items:
        item_raw_curr = item.get("currency") if item.get("currency") is not None else validated_code
        item_code, item_valid = validate_currency_code(item_raw_curr)
        if not item_valid:
            item_code = None
        unit_price = item.get("unit_price")
        line_total = item.get("total_price") if "total_price" in item else item.get("line_total")
        receipt["items"].append({
            "name": item.get("description") or item.get("name"),
            "quantity": item.get("quantity"),
            "unit_price": unit_price,
            "line_total": line_total,
            "unit_price_minor_units": item.get("unit_price_minor_units")
            if item.get("unit_price_minor_units") is not None
            else to_minor_units(unit_price, item_code),
            "total_price_minor_units": item.get("total_price_minor_units")
            if item.get("total_price_minor_units") is not None
            else to_minor_units(line_total, item_code),
            "currency": item_code,
        })

    tampering = raw.get("tampering_analysis") or {}
    raw_indicators = tampering.get("indicators") or {}

    if isinstance(raw_indicators, dict):
        indicators = [
            {"name": name, **details}
            for name, details in raw_indicators.items()
            if isinstance(details, dict)
        ]
    elif isinstance(raw_indicators, list):
        indicators = raw_indicators
    else:
        indicators = []

    tampering_status = tampering.get("status", "NOT_AVAILABLE")

    if tampering_status == "NO_VISUAL_ANOMALY_DETECTED":
        tampering_status = "CLEAR"
    elif tampering_status in {"REVIEW_RECOMMENDED", "REVIEW_REQUIRED"}:
        tampering_status = "REVIEW_REQUIRED"
    elif tampering_status not in {"CLEAR", "NOT_AVAILABLE", "ERROR"}:
        tampering_status = "NOT_AVAILABLE"

    tampering["status"] = tampering_status
    tampering["indicators"] = indicators

    return {
        "receipt": receipt,
        "parser_metadata": parser_metadata,
        "tampering_analysis": tampering,
        "source_metadata": raw.get("source_metadata") or {},
    }
