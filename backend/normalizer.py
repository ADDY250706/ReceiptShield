from typing import Any


def normalize_ai_result(raw: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise TypeError("AI engine must return a dictionary.")

    items = raw.get("items") or []

    receipt = {
        "merchant": raw.get("merchant"),
        "invoice_number": raw.get("receipt_number"),
        "date": raw.get("date"),
        "time": raw.get("time"),
        "subtotal": raw.get("subtotal"),
        "discount": raw.get("discount"),
        "tax_rate": raw.get("tax_rate"),
        "tax": raw.get("tax"),
        "additional_charges": raw.get("additional_charges"),
        "total": raw.get("total"),
        "currency": raw.get("currency"),
        "payment_method": raw.get("payment_method"),
        "items": [
            {
                "name": item.get("description"),
                "quantity": item.get("quantity"),
                "unit_price": item.get("unit_price"),
                "line_total": item.get("total_price"),
            }
            for item in items
        ],
        "confidence": raw.get("confidence") or {},
        "uncertain_fields": raw.get("uncertain_fields") or [],
    }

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
        "parser_metadata": raw.get("parser_metadata") or {},
        "tampering_analysis": tampering,
        "source_metadata": raw.get("source_metadata") or {},
    }