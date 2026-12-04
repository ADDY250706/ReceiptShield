"""
ReceiptShield - Receipt Parser & Structural Normalizer (receipt_parser.py)

Responsibilities:
    1. Standardize receipt number formatting where justified.
    2. Convert "Not found", "N/A", "null", and blank strings into None (null in JSON).
    3. Ensure monetary fields are clean floats without altering values to force reconciliation.
    4. Validate YYYY-MM-DD dates and 24-hour timestamps.
    5. Preserve individual item entries (including duplicate descriptions) and separate unit_price from total_price.
    6. Preserve tax_rate and per-field confidence/uncertainty information.
    7. Flag missing or malformed fields with structural-only validation metadata.
"""

import re
import json
from datetime import datetime
from typing import Any, Dict, List, Optional


MISSING_TOKENS = {"not found", "n/a", "na", "none", "null", "unknown", "-", ""}
CONFIDENCE_REVIEW_THRESHOLD = 0.75


def normalize_null(value: Any) -> Any:
    """Convert placeholder missing strings into true None."""
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned.lower() in MISSING_TOKENS:
            return None
        return cleaned
    return value


def parse_monetary(value: Any, field_name: str, warnings: List[str]) -> Optional[float]:
    """Safely parse monetary fields to float without forcing math reconciliation."""
    val = normalize_null(value)
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return round(float(val), 2)
    if isinstance(val, str):
        cleaned = re.sub(r"[^0-9.\-]", "", val)
        if not cleaned or cleaned in {"-", ".", "-."}:
            warnings.append(f"Malformed monetary value in '{field_name}': {value!r}")
            return None
        try:
            return round(float(cleaned), 2)
        except ValueError:
            warnings.append(f"Unparseable monetary value in '{field_name}': {value!r}")
            return None
    warnings.append(f"Unexpected type for '{field_name}': {type(value).__name__}")
    return None


def parse_quantity(value: Any, warnings: List[str]) -> Optional[float]:
    """Parse item quantity to float."""
    val = normalize_null(value)
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        cleaned = re.sub(r"[^0-9.\-]", "", val)
        if not cleaned:
            warnings.append(f"Malformed item quantity: {value!r}")
            return None
        try:
            return float(cleaned)
        except ValueError:
            warnings.append(f"Unparseable item quantity: {value!r}")
            return None
    return None


def standardize_receipt_number(value: Any) -> Optional[str]:
    """Clean whitespace and standardize mixed space/hyphen separators in receipt IDs."""
    val = normalize_null(value)
    if val is None:
        return None
    text = str(val).strip()
    text = re.sub(r"\s+", "-", text)
    text = re.sub(r"-{2,}", "-", text)
    return text.upper()


def standardize_date(value: Any, warnings: List[str]) -> Optional[str]:
    """Validate and standardize date into YYYY-MM-DD."""
    val = normalize_null(value)
    if val is None:
        return None
    text = str(val).strip()
    date_formats = [
        "%Y-%m-%d",
        "%Y/%m/%d",
        "%d-%m-%Y",
        "%d/%m/%Y",
        "%m-%d-%Y",
        "%m/%d/%Y",
        "%d %b %Y",
        "%d %B %Y",
        "%b %d, %Y",
    ]
    for fmt in date_formats:
        try:
            parsed = datetime.strptime(text, fmt)
            return parsed.strftime("%Y-%m-%d")
        except ValueError:
            continue
    warnings.append(f"Unrecognized date format: {value!r}")
    return text


def standardize_time(value: Any, warnings: List[str]) -> Optional[str]:
    """Validate and standardize time into HH:MM:SS or HH:MM."""
    val = normalize_null(value)
    if val is None:
        return None
    text = str(val).strip().upper()
    time_formats = ["%H:%M:%S", "%H:%M", "%I:%M:%S %p", "%I:%M %p", "%I:%M:%S%p", "%I:%M%p"]
    for fmt in time_formats:
        try:
            parsed = datetime.strptime(text, fmt)
            return parsed.strftime("%H:%M:%S") if "%S" in fmt else parsed.strftime("%H:%M")
        except ValueError:
            continue
    warnings.append(f"Unrecognized time format: {value!r}")
    return text


def standardize_tax_rate(value: Any) -> Optional[str]:
    """Preserve tax_rate string (e.g., '4%' or '8.25%')."""
    val = normalize_null(value)
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return f"{val}%"
    return str(val).strip()


def extract_confidence_map(raw_data: Dict[str, Any]) -> Dict[str, float]:
    """Preserve per-field confidence scores from Gemini output."""
    raw_conf = raw_data.get("confidence") or raw_data.get("field_confidence") or {}
    if not isinstance(raw_conf, dict):
        return {}
    cleaned_conf: Dict[str, float] = {}
    for key, score in raw_conf.items():
        norm_key = "merchant" if str(key) == "merchant_name" else str(key)
        if isinstance(score, (int, float)):
            cleaned_conf[norm_key] = round(float(score), 4)
        elif isinstance(score, str):
            try:
                cleaned_conf[norm_key] = round(float(score.strip()), 4)
            except ValueError:
                continue
    return cleaned_conf


def parse_items(raw_items: Any, warnings: List[str]) -> List[Dict[str, Any]]:
    """Preserve all line items, separating unit_price from total_price."""
    items_val = normalize_null(raw_items)
    if items_val is None or not isinstance(items_val, list):
        if items_val is not None:
            warnings.append("Invalid 'items' structure; expected a list.")
        return []

    parsed_items: List[Dict[str, Any]] = []
    for idx, item in enumerate(items_val):
        if not isinstance(item, dict):
            warnings.append(f"Item at index {idx} is not a valid object; skipped.")
            continue

        desc = normalize_null(item.get("description") or item.get("name"))
        qty = parse_quantity(item.get("quantity"), warnings)
        unit_price = parse_monetary(
            item.get("unit_price") if "unit_price" in item else item.get("price"),
            f"items[{idx}].unit_price",
            warnings,
        )
        line_total = parse_monetary(
            item.get("total_price") or item.get("total") or item.get("amount"),
            f"items[{idx}].total_price",
            warnings,
        )

        # Default quantity to 1.0 and unit_price to line_total only when line_total exists
        if line_total is not None:
            if qty is None:
                qty = 1.0
            if unit_price is None and qty > 0:
                unit_price = round(line_total / qty, 2)

        parsed_items.append({
            "description": desc,
            "quantity": qty,
            "unit_price": unit_price,
            "total_price": line_total,
        })

    return parsed_items

def standardize_currency(raw_val: Any, raw_data: Dict[str, Any]) -> Optional[str]:
    """Normalize ISO 4217 currency code or infer from raw_text cues if omitted."""
    cleaned = normalize_null(raw_val)
    if cleaned is not None:
        upper = cleaned.upper().strip()
        symbol_map = {
            "₹": "INR", "RS": "INR", "RS.": "INR", "INR": "INR",
            "US$": "USD", "USD": "USD",
            "£": "GBP", "GBP": "GBP",
            "€": "EUR", "EUR": "EUR",
            "CA$": "CAD", "CAD": "CAD",
            "A$": "AUD", "AUD": "AUD",
        }
        if upper in symbol_map:
            return symbol_map[upper]
        if len(upper) == 3 and upper.isalpha():
            return upper

    # Fallback inference from raw_text when currency is null or bare "$"
    raw_text = str(raw_data.get("raw_text") or "")
    text_upper = raw_text.upper()
    if any(k in text_upper for k in ("₹", "RS.", "GSTIN", "CGST", "SGST", "IGST", "+91")):
        return "INR"
    if "$" in raw_text or cleaned == "$":
        if any(k in text_upper for k in ("+1", "USA", "UNITED STATES", "SALES TAX", "NJ ", "NY ", "CA ", "TX ", "FL ")):
            return "USD"
        if any(k in text_upper for k in ("CANADA", "HST", "PST", "GST/HST", "ON ", "BC ", "AB ")):
            return "CAD"
        if any(k in text_upper for k in ("AUSTRALIA", "ABN", "NSW ", "VIC ", "QLD ")):
            return "AUD"
    if "£" in raw_text or "+44" in raw_text:
        return "GBP"
    if "€" in raw_text:
        return "EUR"
    return None


def parse_receipt(raw_data: Dict[str, Any]) -> Dict[str, Any]:
    """
    Clean, normalize, and structurally validate raw Gemini receipt extraction.
    Does NOT perform financial reconciliation or fraud scoring (handled by backend).
    """
    if not isinstance(raw_data, dict):
        raise ValueError("raw_data must be a dictionary.")

    warnings: List[str] = []
    missing_fields: List[str] = []

    merchant = normalize_null(raw_data.get("merchant") or raw_data.get("merchant_name"))
    receipt_number = standardize_receipt_number(raw_data.get("receipt_number"))
    date = standardize_date(raw_data.get("date"), warnings)
    time_val = standardize_time(raw_data.get("time"), warnings)
    currency = standardize_currency(raw_data.get("currency"), raw_data)


    subtotal = parse_monetary(raw_data.get("subtotal"), "subtotal", warnings)
    discount = parse_monetary(raw_data.get("discount"), "discount", warnings)
    if discount is not None and discount < 0:
        discount = abs(discount)

    tax_rate = standardize_tax_rate(raw_data.get("tax_rate"))
    tax = parse_monetary(raw_data.get("tax"), "tax", warnings)

    raw_additional = parse_monetary(raw_data.get("additional_charges"), "additional_charges", warnings)
    raw_tip = parse_monetary(raw_data.get("tip"), "tip", warnings)
    if raw_additional is not None and raw_tip is not None:
        additional_charges = round(raw_additional + raw_tip, 2)
    else:
        additional_charges = raw_additional if raw_additional is not None else raw_tip

    total = parse_monetary(raw_data.get("total"), "total", warnings)

    payment_method = normalize_null(raw_data.get("payment_method"))

    items = parse_items(raw_data.get("items"), warnings)

    # Track missing core fields
    core_checks = {
        "merchant": merchant,
        "date": date,
        "total": total,
    }
    for field_name, field_val in core_checks.items():
        if field_val is None:
            missing_fields.append(field_name)

    if not items:
        missing_fields.append("items")

    # Preserve confidence scores & flag low-confidence fields
    confidence_map = extract_confidence_map(raw_data)
    low_confidence_fields = [
        k for k, v in confidence_map.items() if v < CONFIDENCE_REVIEW_THRESHOLD
    ]

    # Preserve any extraction-level uncertain flags
    raw_uncertain = raw_data.get("uncertain_fields") or []
    if not isinstance(raw_uncertain, list):
        raw_uncertain = []

    uncertain_fields = sorted(set(str(x) for x in raw_uncertain) | set(low_confidence_fields))

    structural_status = (
        "STRUCTURALLY_VALID"
        if not missing_fields and not warnings
        else "STRUCTURAL_REVIEW_REQUIRED"
    )

    return {
        "merchant": merchant,
        "receipt_number": receipt_number,
        "date": date,
        "time": time_val,
        "currency": currency,
        "subtotal": subtotal,
        "discount": discount,
        "tax_rate": tax_rate,
        "tax": tax,
        "additional_charges": additional_charges,
        "total": total,
        "payment_method": payment_method,
        "items": items,
        "confidence": confidence_map,
        "uncertain_fields": uncertain_fields,
        "parser_metadata": {
            "status": structural_status,
            "validation_scope": "structural_only",
            "missing_required_fields": missing_fields,
            "warnings": warnings,
        },
    }


if __name__ == "__main__":
    sample_raw = {
        "merchant": "AJA'S EXPRESS",
        "receipt_number": "5-44367 324",
        "date": "2020-08-23",
        "time": "14:31",
        "subtotal": 53.46,
        "discount": "Not found",
        "tax_rate": "4%",
        "tax": 2.14,
        "additional_charges": None,
        "total": 55.60,
        "payment_method": "AMEX",
        "items": [
            {"description": "THE GOT ADULT MEN", "quantity": None, "price": None, "total_price": 49.98},
            {"description": "UNDR ARMO KIDS", "quantity": None, "price": None, "total_price": 2.49},
            {"description": "BRTHDY PARTY DECO", "quantity": None, "price": None, "total_price": 0.99},
        ],
        "confidence": {
            "merchant": 0.99,
            "receipt_number": 0.98,
            "date": 0.99,
            "subtotal": 0.99,
            "tax_rate": 0.97,
            "tax": 0.99,
            "total": 0.99,
        },
    }
    print(json.dumps(parse_receipt(sample_raw), indent=2))
