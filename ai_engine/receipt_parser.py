"""
ReceiptShield - Receipt Parser & Structural Normalizer (receipt_parser.py)

Responsibilities:
    1. Standardize receipt number formatting where justified.
    2. Convert "Not found", "N/A", "null", and blank strings into None (null in JSON).
    3. Detect, infer from unambiguous context, and preserve ISO 4217 currency
       (code, printed symbol, confidence, review flag) without defaulting ambiguous
       '$' (e.g. +1 US vs Canada) or '¥' tokens to USD/JPY.
    4. Parse monetary fields cleanly using Decimal with format-aware grouping/decimal
       handling (Indian 1,23,456.00, European 1.234,56, JPY 0-decimal) and minor units.
    5. Validate YYYY-MM-DD dates and 24-hour timestamps.
    6. Preserve individual item entries (including duplicate descriptions) and separate
       unit_price from total_price with item currency and minor units.
    7. Preserve tax_rate, tax_breakdown, discount/round_off recovery, and per-field confidence.
    8. Flag missing or malformed fields with structural-only validation metadata.
"""

from datetime import datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import json
import re
from typing import Any, Dict, List, Optional


MISSING_TOKENS = {"not found", "n/a", "na", "none", "null", "unknown", "-", ""}
CONFIDENCE_REVIEW_THRESHOLD = 0.75

# Curated ISO 4217 codes for validation
ISO_4217_CODES = {
    "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN",
    "BAM", "BBD", "BDT", "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL",
    "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CLP", "CNY",
    "COP", "CRC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD", "EGP",
    "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP", "GMD",
    "GNF", "GTQ", "GYD", "HKD", "HNL", "HRK", "HTG", "HUF", "IDR", "ILS",
    "INR", "IQD", "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR",
    "KMF", "KPW", "KRW", "KWD", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD",
    "LSL", "LYD", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU",
    "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK",
    "NPR", "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG",
    "QAR", "RON", "RSD", "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK",
    "SGD", "SHP", "SLE", "SLL", "SOS", "SRD", "SSP", "STN", "SVC", "SYP",
    "SZL", "THB", "TJS", "TMT", "TND", "TOP", "TRY", "TTD", "TWD", "TZS",
    "UAH", "UGX", "USD", "UYU", "UZS", "VES", "VND", "VUV", "WST", "XAF",
    "XCD", "XOF", "XPF", "YER", "ZAR", "ZMW", "ZWL",
}

ZERO_DECIMAL_CURRENCIES = {
    "BIF", "CLP", "DJF", "GNF", "IDR", "JPY", "KMF", "KRW",
    "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
}

THREE_DECIMAL_CURRENCIES = {"BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"}

# Unambiguous explicit tokens -> (regex, ISO 4217 code, canonical symbol)
UNAMBIGUOUS_SYMBOL_OR_TOKEN_MAP = [
    (r"₹", "INR", "₹"),
    (r"\bRS\.?\s*(?=\d|\b)", "INR", "Rs."),
    (r"\bINR\b", "INR", "INR"),
    (r"\bRUPEES?\b", "INR", "Rs."),
    (r"€", "EUR", "€"),
    (r"\bEUR\b|\bEUROS?\b", "EUR", "€"),
    (r"£", "GBP", "£"),
    (r"\bGBP\b", "GBP", "£"),
    (r"\bAED\b|\bDHS\.?\b|\bDIRHAMS?\b", "AED", "AED"),
    (r"\bSAR\b|\bRIYALS?\b", "SAR", "SAR"),
    (r"\bQAR\b", "QAR", "QAR"),
    (r"\bKWD\b", "KWD", "KWD"),
    (r"\bBHD\b", "BHD", "BHD"),
    (r"\bOMR\b", "OMR", "OMR"),
    (r"US\$|\bUSD\b", "USD", "US$"),
    (r"CA\$|C\$|\bCAD\b", "CAD", "CA$"),
    (r"AU\$|A\$|\bAUD\b", "AUD", "A$"),
    (r"SG\$|S\$|\bSGD\b", "SGD", "S$"),
    (r"NZ\$|\bNZD\b", "NZD", "NZ$"),
    (r"HK\$|\bHKD\b", "HKD", "HK$"),
    (r"\bJPY\b|\bYEN\b", "JPY", "¥"),
    (r"\bCNY\b|\bRMB\b|\bYUAN\b", "CNY", "¥"),
    (r"\bCHF\b", "CHF", "CHF"),
    (r"\bPKR\b", "PKR", "PKR"),
    (r"\bLKR\b", "LKR", "LKR"),
    (r"\bNPR\b", "NPR", "NPR"),
    (r"\bBDT\b", "BDT", "BDT"),
    (r"\bMYR\b|\bRM\s*(?=\d)", "MYR", "RM"),
    (r"\bTHB\b|฿", "THB", "฿"),
    (r"\bKRW\b|₩", "KRW", "₩"),
    (r"\bZAR\b", "ZAR", "ZAR"),
    (r"\bMXN\b", "MXN", "MXN"),
    (r"\bBRL\b|R\$", "BRL", "R$"),
    (r"\bTRY\b|₺", "TRY", "₺"),
]


def get_currency_decimals(currency_code: Optional[str]) -> int:
    """Return standard decimal places for an ISO 4217 currency code."""
    if not currency_code:
        return 2
    code = str(currency_code).strip().upper()
    if code in ZERO_DECIMAL_CURRENCIES:
        return 0
    if code in THREE_DECIMAL_CURRENCIES:
        return 3
    return 2


def to_minor_units(decimal_val: Optional[Decimal], currency_code: Optional[str]) -> Optional[int]:
    """Convert Decimal major units to integer minor units for safe storage and math."""
    if decimal_val is None:
        return None
    decimals = get_currency_decimals(currency_code)
    scale = Decimal(10) ** decimals
    return int((decimal_val * scale).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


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


def _collect_currency_text_corpus(raw_data: Dict[str, Any]) -> str:
    """Gather textual clues from raw extraction data for currency inspection."""
    parts: List[str] = []
    for key in ("raw_text", "merchant", "merchant_name", "address", "tax_rate", "payment_method"):
        val = raw_data.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val.strip())

    for key in ("subtotal", "discount", "tax", "additional_charges", "round_off", "total", "tip"):
        val = raw_data.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val.strip())

    raw_items = raw_data.get("items")
    if isinstance(raw_items, list):
        for item in raw_items:
            if isinstance(item, dict):
                for ikey in ("description", "name", "unit_price", "price", "total_price", "total", "amount"):
                    ival = item.get(ikey)
                    if isinstance(ival, str) and ival.strip():
                        parts.append(ival.strip())

    return "\n".join(parts)


def _normalize_confidence_level(raw_conf: Any, default_score: float) -> tuple[str, float]:
    """Normalize currency confidence into ('high'|'medium'|'low'|'none', numeric_score)."""
    if isinstance(raw_conf, (int, float)) and not isinstance(raw_conf, bool):
        score = max(0.0, min(1.0, round(float(raw_conf), 4)))
        if score >= 0.85:
            return "high", score
        if score >= CONFIDENCE_REVIEW_THRESHOLD:
            return "medium", score
        if score > 0:
            return "low", score
        return "none", 0.0

    if isinstance(raw_conf, str):
        label = raw_conf.strip().lower()
        if label == "high":
            return "high", 0.95
        if label == "medium":
            return "medium", 0.80
        if label == "low":
            return "low", 0.35
        if label == "none":
            return "none", 0.0
        try:
            return _normalize_confidence_level(float(label), default_score)
        except ValueError:
            pass

    if default_score >= 0.85:
        return "high", default_score
    if default_score >= CONFIDENCE_REVIEW_THRESHOLD:
        return "medium", default_score
    if default_score > 0:
        return "low", default_score
    return "none", 0.0


def _resolve_dollar_from_context(corpus: str) -> Optional[str]:
    """
    Resolve bare '$' only when unambiguous country/region indicators exist.
    Note: '+1' alone is shared by both US and Canada and does NOT disambiguate USD vs CAD.
    """
    if not corpus:
        return None

    has_us = bool(
        re.search(
            r"\b(USA|U\.S\.A\.?|United States)\b"
            r"|\b(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\s+\d{5}(?:-\d{4})?\b"
            r"|\bSales\s+Tax\b",
            corpus,
            re.IGNORECASE,
        )
    )
    has_ca = bool(
        re.search(
            r"\b(Canada|PST|HST|QST|GST/HST)\b|\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b",
            corpus,
            re.IGNORECASE,
        )
    )
    has_au = bool(
        re.search(
            r"\b(Australia|ABN|ACN)\b|\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+\d{4}\b",
            corpus,
            re.IGNORECASE,
        )
    )
    has_sg = bool(
        re.search(r"\b(Singapore|UEN)\b", corpus, re.IGNORECASE)
    )

    matches = [
        code
        for flag, code in ((has_us, "USD"), (has_ca, "CAD"), (has_au, "AUD"), (has_sg, "SGD"))
        if flag
    ]
    if len(matches) == 1:
        return matches[0]
    return None


def _resolve_yen_from_context(corpus: str) -> Optional[str]:
    """Resolve bare '¥' only when country/region cues distinguish JPY vs CNY."""
    if not corpus:
        return None
    has_jp = bool(re.search(r"\b(Japan|Tokyo|Osaka)\b|消費税|円", corpus, re.IGNORECASE))
    has_cn = bool(re.search(r"\b(China|Beijing|Shanghai|RMB)\b|人民币|元", corpus, re.IGNORECASE))
    if has_jp and not has_cn:
        return "JPY"
    if has_cn and not has_jp:
        return "CNY"
    return None


def _infer_currency_from_context(corpus: str) -> Optional[str]:
    """Fallback currency inference from unambiguous tax registrations, phone codes, or countries."""
    if not corpus:
        return None
    if re.search(
        r"\b(GSTIN|CGST|SGST|IGST|FSSAI)\b|\+91[\s\-]?\d{8,10}|\bIndia\b"
        r"|(?:\bSERVICE\s+TAX\b.*\bVAT\b|\bVAT\b.*\bSERVICE\s+TAX\b)"
        r"|\b(New Delhi|Delhi|Gurgaon|Gurugram|Mumbai|Bengaluru|Bangalore|Chennai|Hyderabad|Pune|Kolkata|Noida)\b",
        corpus,
        re.IGNORECASE | re.DOTALL,
    ):
        return "INR"
    if re.search(r"\b(United Kingdom|UK)\b|\+44[\s\-]?\d{8,10}|\b[A-Z]{1,2}\d[A-Z\d]?\s+\d[A-Z]{2}\b", corpus, re.IGNORECASE):
        return "GBP"
    if re.search(r"\b(Deutschland|Germany|France|Espa[nñ]a|Spain|Italia|Italy|Nederland|Netherlands)\b", corpus, re.IGNORECASE):
        return "EUR"
    if re.search(r"\b(Dubai|Abu Dhabi|Sharjah|U\.?A\.?E\.?|United Arab Emirates)\b|\+971", corpus, re.IGNORECASE):
        return "AED"
    return None


def detect_currency(raw_data: Dict[str, Any], warnings: List[str]) -> Dict[str, Any]:
    """
    Detect currency code (ISO 4217), printed symbol, confidence, and human-review flag.
    Never silently defaults unknown or ambiguous symbols (such as bare '$' with '+1' or '¥') to USD/JPY.
    """
    raw_currency = normalize_null(raw_data.get("currency"))
    raw_symbol = normalize_null(raw_data.get("currency_symbol"))
    raw_conf = raw_data.get("currency_confidence")
    if raw_conf is None and isinstance(raw_data.get("confidence"), dict):
        raw_conf = raw_data["confidence"].get("currency")

    corpus = _collect_currency_text_corpus(raw_data)

    detected_code: Optional[str] = None
    detected_symbol: Optional[str] = str(raw_symbol).strip() if raw_symbol else None
    needs_review = False
    default_score = 0.0

    # 1. Inspect explicit raw_currency if provided
    if raw_currency is not None:
        token = str(raw_currency).strip()
        upper = token.upper()

        if upper in {"RS", "RS.", "RUPEE", "RUPEES", "₹", "INR"}:
            detected_code = "INR"
            detected_symbol = detected_symbol or (
                "₹" if "₹" in token or "₹" in corpus else "Rs." if "RS" in upper else "INR"
            )
            default_score = 0.95
        elif upper in {"€", "EURO", "EUROS", "EUR"}:
            detected_code = "EUR"
            detected_symbol = detected_symbol or "€"
            default_score = 0.95
        elif upper in {"£", "GBP"}:
            detected_code = "GBP"
            detected_symbol = detected_symbol or "£"
            default_score = 0.95
        elif upper in {"AED", "DHS", "DH"}:
            detected_code = "AED"
            detected_symbol = detected_symbol or "AED"
            default_score = 0.95
        elif token == "$":
            detected_symbol = detected_symbol or "$"
            resolved = _resolve_dollar_from_context(corpus)
            if resolved:
                detected_code = resolved
                default_score = 0.85
            else:
                detected_code = None
                needs_review = True
                default_score = 0.30
                warnings.append("Ambiguous '$' currency symbol requires review.")
        elif token in {"¥", "￥"}:
            detected_symbol = detected_symbol or "¥"
            resolved = _resolve_yen_from_context(corpus)
            if resolved:
                detected_code = resolved
                default_score = 0.85
            else:
                detected_code = None
                needs_review = True
                default_score = 0.30
                warnings.append("Ambiguous '¥' currency symbol requires review.")
        elif upper in ISO_4217_CODES:
            conf_level_pre, conf_score_pre = _normalize_confidence_level(raw_conf, 0.92)
            # Protect against guessing USD when context for bare '$' clearly matches another '$' country (e.g. CAD +1)
            if upper in {"USD", "CAD", "AUD", "SGD"} and detected_symbol in {None, "$"}:
                resolved_ctx = _resolve_dollar_from_context(corpus)
                if resolved_ctx and resolved_ctx != upper:
                    detected_code = None
                    needs_review = True
                    default_score = 0.30
                    warnings.append(
                        f"Detected currency '{upper}' conflicts with regional cues for '{resolved_ctx}'; requires review."
                    )
                elif conf_level_pre == "low":
                    detected_code = None
                    needs_review = True
                    default_score = conf_score_pre or 0.30
                else:
                    detected_code = upper
                    default_score = 0.92
            elif conf_level_pre == "low" and upper in {"JPY", "CNY"}:
                detected_code = None
                needs_review = True
                default_score = conf_score_pre or 0.30
            else:
                detected_code = upper
                default_score = 0.92
        else:
            for pattern, iso_code, sym in UNAMBIGUOUS_SYMBOL_OR_TOKEN_MAP:
                if re.search(pattern, token, re.IGNORECASE):
                    detected_code = iso_code
                    detected_symbol = detected_symbol or sym
                    default_score = 0.92
                    break
            if detected_code is None:
                warnings.append(f"Unrecognized currency code: {raw_currency!r}")
                needs_review = True
                default_score = 0.25

    # 2. Scan text corpus & symbol for explicit unambiguous symbols/codes if still unresolved
    if detected_code is None and not needs_review:
        scan_text = f"{detected_symbol or ''}\n{corpus}"
        for pattern, iso_code, default_sym in UNAMBIGUOUS_SYMBOL_OR_TOKEN_MAP:
            match = re.search(pattern, scan_text, re.IGNORECASE)
            if match:
                detected_code = iso_code
                if not detected_symbol:
                    matched_txt = match.group(0).strip()
                    detected_symbol = matched_txt if matched_txt else default_sym
                default_score = 0.95
                break

    # 3. Check for ambiguous symbols ('$' or '¥') in symbol or text corpus
    if detected_code is None and not needs_review:
        scan_text = f"{detected_symbol or ''}\n{corpus}"
        if "$" in scan_text:
            detected_symbol = detected_symbol or "$"
            resolved = _resolve_dollar_from_context(corpus)
            if resolved:
                detected_code = resolved
                default_score = 0.85
            else:
                detected_code = None
                needs_review = True
                default_score = 0.30
                warnings.append("Ambiguous '$' currency symbol requires review.")
        elif "¥" in scan_text or "￥" in scan_text:
            detected_symbol = detected_symbol or "¥"
            resolved = _resolve_yen_from_context(corpus)
            if resolved:
                detected_code = resolved
                default_score = 0.85
            else:
                detected_code = None
                needs_review = True
                default_score = 0.30
                warnings.append("Ambiguous '¥' currency symbol requires review.")

    # 4. Context fallback when no explicit symbol or code exists
    if detected_code is None and not needs_review:
        inferred = _infer_currency_from_context(corpus)
        if inferred:
            detected_code = inferred
            default_score = 0.80
        else:
            needs_review = True
            default_score = 0.0
            warnings.append("Currency could not be determined from receipt.")

    conf_level, conf_score = _normalize_confidence_level(raw_conf, default_score)

    if detected_code is None or conf_level in {"low", "none"}:
        needs_review = True

    if detected_symbol is None and detected_code == "INR" and re.search(r"₹", corpus):
        detected_symbol = "₹"
    elif detected_symbol is None and detected_code == "INR" and re.search(r"\bRs\.?", corpus, re.IGNORECASE):
        detected_symbol = "Rs."

    return {
        "currency": detected_code,
        "currency_symbol": detected_symbol,
        "currency_confidence": conf_level,
        "currency_confidence_score": conf_score,
        "currency_needs_review": needs_review,
    }


def standardize_currency(raw_val: Any, raw_data: Dict[str, Any]) -> Optional[str]:
    """Normalize ISO 4217 currency code or infer from unambiguous context cues."""
    merged = {**raw_data, "currency": raw_val} if isinstance(raw_data, dict) else {"currency": raw_val}
    return detect_currency(merged, [])["currency"]


def _normalize_numeric_string(raw: str) -> str:
    """
    Normalize a formatted monetary string (Indian 1,23,456.00, European 1.234,56,
    plain comma decimals 12,50, or prefixes like 'Rs. 450.00') into canonical Decimal syntax.
    """
    text = raw.strip().replace("\u00a0", " ")
    if not text:
        return ""

    is_negative = bool(re.search(r"-\s*\d|\d\s*-$", text)) or text.startswith("-")
    match = re.search(r"\d(?:[\d., ]*\d)?", text)
    if not match:
        return ""
    cleaned = match.group(0).replace(" ", "")

    has_dot = "." in cleaned
    has_comma = "," in cleaned

    if has_dot and has_comma:
        last_dot = cleaned.rfind(".")
        last_comma = cleaned.rfind(",")
        if last_comma > last_dot:
            normalized = cleaned.replace(".", "").replace(",", ".")
        else:
            normalized = cleaned.replace(",", "")
    elif has_comma:
        comma_parts = cleaned.split(",")
        if len(comma_parts) == 2:
            right = comma_parts[1]
            if 1 <= len(right) <= 2:
                normalized = f"{comma_parts[0]}.{right}"
            else:
                normalized = "".join(comma_parts)
        else:
            normalized = "".join(comma_parts)
    elif has_dot:
        dot_parts = cleaned.split(".")
        if len(dot_parts) > 2:
            normalized = "".join(dot_parts)
        else:
            normalized = cleaned
    else:
        normalized = cleaned

    if is_negative and not normalized.startswith("-"):
        normalized = f"-{normalized}"
    return normalized


def parse_monetary_decimal(
    value: Any,
    field_name: str,
    warnings: List[str],
    currency_code: Optional[str] = None,
) -> Optional[Decimal]:
    """Safely parse monetary fields to quantized Decimal without binary float rounding bugs."""
    val = normalize_null(value)
    if val is None or isinstance(val, bool):
        return None

    decimals = get_currency_decimals(currency_code)
    quant = Decimal("1") if decimals == 0 else Decimal(f"1e-{decimals}")

    if isinstance(val, (int, float)):
        try:
            dec = Decimal(str(val))
            return dec.quantize(quant, rounding=ROUND_HALF_UP)
        except (InvalidOperation, ValueError):
            warnings.append(f"Unparseable monetary value in '{field_name}': {value!r}")
            return None

    if isinstance(val, str):
        normalized = _normalize_numeric_string(val)
        if not normalized or normalized in {"-", ".", "-."}:
            warnings.append(f"Malformed monetary value in '{field_name}': {value!r}")
            return None
        try:
            dec = Decimal(normalized)
            return dec.quantize(quant, rounding=ROUND_HALF_UP)
        except InvalidOperation:
            warnings.append(f"Unparseable monetary value in '{field_name}': {value!r}")
            return None

    warnings.append(f"Unexpected type for '{field_name}': {type(value).__name__}")
    return None


def parse_monetary(
    value: Any,
    field_name: str,
    warnings: List[str],
    currency_code: Optional[str] = None,
) -> Optional[float]:
    """Safely parse monetary fields into precision-preserved JSON numeric values."""
    dec = parse_monetary_decimal(value, field_name, warnings, currency_code=currency_code)
    if dec is None:
        return None
    if get_currency_decimals(currency_code) == 0:
        return float(int(dec))
    return float(dec)


def parse_quantity(value: Any, warnings: List[str]) -> Optional[float]:
    """Parse item quantity to float."""
    val = normalize_null(value)
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str):
        normalized = _normalize_numeric_string(val)
        if not normalized:
            warnings.append(f"Malformed item quantity: {value!r}")
            return None
        try:
            return float(normalized)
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


def extract_confidence_map(raw_data: Dict[str, Any], currency_score: float = 0.0) -> Dict[str, float]:
    """Preserve per-field confidence scores from Gemini output."""
    raw_conf = raw_data.get("confidence") or raw_data.get("field_confidence") or {}
    if not isinstance(raw_conf, dict):
        raw_conf = {}
    cleaned_conf: Dict[str, float] = {}
    for key, score in raw_conf.items():
        norm_key = "merchant" if str(key) == "merchant_name" else str(key)
        if isinstance(score, (int, float)) and not isinstance(score, bool):
            cleaned_conf[norm_key] = round(float(score), 4)
        elif isinstance(score, str):
            try:
                cleaned_conf[norm_key] = round(float(score.strip()), 4)
            except ValueError:
                continue
    if "currency" not in cleaned_conf:
        cleaned_conf["currency"] = round(float(currency_score), 4)
    return cleaned_conf


def parse_items(
    raw_items: Any,
    warnings: List[str],
    currency_code: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Preserve all line items, separating unit_price from total_price and attaching currency."""
    items_val = normalize_null(raw_items)
    if items_val is None or not isinstance(items_val, list):
        if items_val is not None:
            warnings.append("Invalid 'items' structure; expected a list.")
        return []

    decimals = get_currency_decimals(currency_code)
    quant = Decimal("1") if decimals == 0 else Decimal(f"1e-{decimals}")

    parsed_items: List[Dict[str, Any]] = []
    for idx, item in enumerate(items_val):
        if not isinstance(item, dict):
            warnings.append(f"Item at index {idx} is not a valid object; skipped.")
            continue

        desc = normalize_null(item.get("description") or item.get("name"))
        qty = parse_quantity(item.get("quantity"), warnings)
        unit_dec = parse_monetary_decimal(
            item.get("unit_price") if "unit_price" in item else item.get("price"),
            f"items[{idx}].unit_price",
            warnings,
            currency_code=currency_code,
        )
        line_dec = parse_monetary_decimal(
            item.get("total_price") or item.get("total") or item.get("amount"),
            f"items[{idx}].total_price",
            warnings,
            currency_code=currency_code,
        )

        # Default quantity to 1.0 and unit_price to line_total only when line_total exists
        if line_dec is not None:
            if qty is None:
                qty = 1.0
            if unit_dec is None and qty > 0:
                unit_dec = (line_dec / Decimal(str(qty))).quantize(quant, rounding=ROUND_HALF_UP)

        parsed_items.append({
            "description": desc,
            "quantity": qty,
            "unit_price": float(unit_dec) if unit_dec is not None else None,
            "total_price": float(line_dec) if line_dec is not None else None,
            "unit_price_minor_units": to_minor_units(unit_dec, currency_code),
            "total_price_minor_units": to_minor_units(line_dec, currency_code),
            "currency": currency_code,
        })

    return parsed_items


def parse_tax_breakdown(
    raw_breakdown: Any,
    warnings: List[str],
    currency_code: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Parse structured tax component rows (VAT, Service Tax, CGST, SGST, Service Charge, etc.)."""
    val = normalize_null(raw_breakdown)
    if val is None or not isinstance(val, list):
        return []
    parsed_rows: List[Dict[str, Any]] = []
    for idx, entry in enumerate(val):
        if not isinstance(entry, dict):
            continue
        tax_name = normalize_null(entry.get("name") or entry.get("label") or entry.get("type"))
        rate = standardize_tax_rate(entry.get("rate"))
        amt_dec = parse_monetary_decimal(
            entry.get("amount"),
            f"tax_breakdown[{idx}].amount",
            warnings,
            currency_code=currency_code,
        )
        if tax_name or amt_dec is not None:
            resolved_name = tax_name or "Tax"
            parsed_rows.append({
                "name": resolved_name,
                "label": resolved_name,
                "rate": rate,
                "amount": float(amt_dec) if amt_dec is not None else None,
                "amount_minor_units": to_minor_units(amt_dec, currency_code),
            })
    return parsed_rows


def _is_standalone_amount_line(line: str) -> Optional[str]:
    """Return numeric token if line contains only a standalone monetary amount."""
    stripped = line.strip()
    if not stripped:
        return None
    m = re.fullmatch(
        r"(-?\s*(?:₹|Rs\.?|INR|€|£|\$|AED)?\s*\d[\d., ]*)",
        stripped,
        re.IGNORECASE,
    )
    return m.group(1) if m else None


def _extract_adjustments_from_raw_text(
    raw_text: str,
    currency_code: Optional[str],
    warnings: List[str],
) -> Dict[str, Any]:
    """
    Recover explicit printed discount, tax lines, charges, and round-off from OCR raw_text
    when missing from top-level fields, without guessing or recomputing percentages.
    """
    extracted: Dict[str, Any] = {
        "discount": None,
        "round_off": None,
        "additional_charges": None,
        "tax_lines": [],
        "unparsed_adjustment_clues": False,
        "unparsed_tax_clues": False,
    }
    if not raw_text:
        return extracted

    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    idx = 0
    while idx < len(lines):
        stripped = lines[idx]

        # Strip percentage tokens (e.g. '2.5%', '@2.5%', '@ 12.5') so tax rates never merge into amounts
        line_wo_pct = re.sub(r"@\s*\d+(?:[.,]\d+)?\s*%?", " ", stripped)
        line_wo_pct = re.sub(r"\d+(?:[.,]\d+)?\s*%", " ", line_wo_pct)
        amount_matches = list(
            re.finditer(
                r"(-?\s*(?:₹|Rs\.?|INR|€|£|\$|AED)?\s*\d[\d.,]*)(?!\s*%)",
                line_wo_pct,
                re.IGNORECASE,
            )
        )
        last_amt_raw = amount_matches[-1].group(1) if amount_matches else None
        consumed_next = False
        if not last_amt_raw and idx + 1 < len(lines):
            next_amt = _is_standalone_amount_line(lines[idx + 1])
            if next_amt:
                last_amt_raw = next_amt
                consumed_next = True

        if (
            re.search(r"\b(discount|less\s*disc|promo|coupon|rebate)\b", stripped, re.IGNORECASE)
            and not re.search(
                r"\b(?:total|subtotal|net|amount)\s+after\s+discount\b|\bdiscounted\s+(?:total|subtotal|amount)\b",
                stripped,
                re.IGNORECASE,
            )
        ):
            if last_amt_raw:
                amt = parse_monetary_decimal(last_amt_raw, "discount", warnings, currency_code)
                if amt is not None:
                    extracted["discount"] = (extracted["discount"] or Decimal("0")) + abs(amt)
                else:
                    extracted["unparsed_adjustment_clues"] = True
            else:
                extracted["unparsed_adjustment_clues"] = True
        elif re.search(r"\bround(?:ing)?[\s\-]*off\b", stripped, re.IGNORECASE):
            if last_amt_raw:
                amt = parse_monetary_decimal(last_amt_raw, "round_off", warnings, currency_code)
                if amt is not None:
                    extracted["round_off"] = amt
        elif re.search(r"\bservice\s*charge\b", stripped, re.IGNORECASE):
            if last_amt_raw:
                amt = parse_monetary_decimal(last_amt_raw, "additional_charges", warnings, currency_code)
                if amt is not None:
                    extracted["additional_charges"] = (extracted["additional_charges"] or Decimal("0")) + amt
        elif (
            re.search(r"\b(vat|service\s*tax|cgst|sgst|igst|gst)\b", stripped, re.IGNORECASE)
            and not re.search(r"\b(gstin|vat\s*no|service\s*tax\s*no|tin)\b", stripped, re.IGNORECASE)
        ):
            if last_amt_raw:
                amt = parse_monetary_decimal(last_amt_raw, "tax_line", warnings, currency_code)
                if amt is not None:
                    rate_match = re.search(r"(\d+(?:\.\d+)?\s*%)", stripped)
                    name_part = re.split(r"[@:]", stripped)[0].strip()
                    name_part = re.sub(r"\s+\d+(?:\.\d+)?\s*%?$", "", name_part).strip()[:40]
                    extracted["tax_lines"].append({
                        "name": name_part or "Tax",
                        "label": name_part or "Tax",
                        "rate": rate_match.group(1) if rate_match else None,
                        "amount": float(amt),
                        "amount_minor_units": to_minor_units(amt, currency_code),
                    })
                else:
                    extracted["unparsed_tax_clues"] = True
            else:
                extracted["unparsed_tax_clues"] = True
        else:
            consumed_next = False

        idx += 2 if consumed_next else 1

    return extracted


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

    currency_info = detect_currency(raw_data, warnings)
    currency_code = currency_info["currency"]

    raw_text = raw_data.get("raw_text") or ""
    raw_text_hints = _extract_adjustments_from_raw_text(
        raw_text if isinstance(raw_text, str) else "",
        currency_code,
        warnings,
    )

    subtotal_dec = parse_monetary_decimal(raw_data.get("subtotal"), "subtotal", warnings, currency_code)
    discount_dec = parse_monetary_decimal(raw_data.get("discount"), "discount", warnings, currency_code)
    if discount_dec is not None:
        discount_dec = abs(discount_dec)
    elif raw_text_hints["discount"] is not None:
        discount_dec = raw_text_hints["discount"]

    tax_rate = standardize_tax_rate(raw_data.get("tax_rate"))
    tax_breakdown = parse_tax_breakdown(raw_data.get("tax_breakdown"), warnings, currency_code)
    if raw_text_hints["tax_lines"]:
        def _tax_dedupe_key(entry: Dict[str, Any]) -> tuple[str, Any]:
            raw_lbl = str(entry.get("name") or entry.get("label") or "").lower()
            canon_lbl = re.sub(r"[^a-z]+", "", raw_lbl) or "tax"
            return (canon_lbl, entry.get("amount_minor_units"))

        existing_keys = {_tax_dedupe_key(tb) for tb in tax_breakdown}
        existing_labels = {
            re.sub(r"[^a-z]+", "", str(tb.get("name") or tb.get("label") or "").lower())
            for tb in tax_breakdown
            if tb.get("amount_minor_units") is not None
        }
        for hint_tb in raw_text_hints["tax_lines"]:
            hint_key = _tax_dedupe_key(hint_tb)
            hint_lbl = hint_key[0]
            # Avoid corrupt/duplicate raw-text tax lines when structured tax_breakdown already captured that tax type
            if hint_key in existing_keys or (hint_lbl in existing_labels and hint_lbl != "tax"):
                continue
            tax_breakdown.append(hint_tb)
            existing_keys.add(hint_key)
            existing_labels.add(hint_lbl)

    tax_dec = parse_monetary_decimal(raw_data.get("tax"), "tax", warnings, currency_code)
    if tax_breakdown:
        tb_amounts = [
            parse_monetary_decimal(tb.get("amount"), "tax_breakdown", warnings, currency_code)
            for tb in tax_breakdown
            if tb.get("amount") is not None
        ]
        if tb_amounts:
            # Deterministic sum of extracted tax lines prevents LLM mental-math drift (e.g. 59.37 + 28.50 = 87.87)
            tax_dec = sum((a for a in tb_amounts if a is not None), Decimal("0"))

    additional_dec = parse_monetary_decimal(
        raw_data.get("additional_charges"), "additional_charges", warnings, currency_code
    )
    if additional_dec is None and raw_text_hints["additional_charges"] is not None:
        additional_dec = raw_text_hints["additional_charges"]

    round_off_dec = parse_monetary_decimal(raw_data.get("round_off"), "round_off", warnings, currency_code)
    if round_off_dec is None and raw_text_hints["round_off"] is not None:
        round_off_dec = raw_text_hints["round_off"]

    total_dec = parse_monetary_decimal(raw_data.get("total"), "total", warnings, currency_code)
    payment_method = normalize_null(raw_data.get("payment_method"))

    items = parse_items(raw_data.get("items"), warnings, currency_code=currency_code)

    # Track missing core fields
    core_checks = {
        "merchant": merchant,
        "date": date,
        "total": total_dec,
    }
    for field_name, field_val in core_checks.items():
        if field_val is None:
            missing_fields.append(field_name)

    if not items:
        missing_fields.append("items")

    # Preserve confidence scores & flag low-confidence or partial/unrecognized fields
    confidence_map = extract_confidence_map(raw_data, currency_info["currency_confidence_score"])

    date_is_partial_or_invalid = False
    if date is not None and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(date)):
        date_is_partial_or_invalid = True
        prior_date_conf = confidence_map.get("date", 0.35)
        confidence_map["date"] = round(min(float(prior_date_conf), 0.35), 4)

    low_confidence_fields = [
        k for k, v in confidence_map.items() if v < CONFIDENCE_REVIEW_THRESHOLD
    ]

    # Preserve any extraction-level uncertain flags
    raw_uncertain = raw_data.get("uncertain_fields") or []
    if not isinstance(raw_uncertain, list):
        raw_uncertain = []

    uncertain_set = set(str(x) for x in raw_uncertain) | set(low_confidence_fields)
    if currency_info["currency_needs_review"]:
        uncertain_set.add("currency")
    if date_is_partial_or_invalid:
        uncertain_set.add("date")
    uncertain_fields = sorted(uncertain_set)

    has_unparsed_taxes = bool(
        raw_text_hints["unparsed_tax_clues"]
        or any(tb.get("amount") is None for tb in tax_breakdown)
    )
    has_unparsed_adjustments = bool(
        (raw_text_hints["unparsed_adjustment_clues"] and discount_dec is None)
        or has_unparsed_taxes
    )

    structural_status = (
        "STRUCTURALLY_VALID"
        if not missing_fields
        and not warnings
        and not currency_info["currency_needs_review"]
        and not date_is_partial_or_invalid
        else "STRUCTURAL_REVIEW_REQUIRED"
    )

    return {
        "merchant": merchant,
        "receipt_number": receipt_number,
        "date": date,
        "time": time_val,
        "currency": currency_code,
        "currency_symbol": currency_info["currency_symbol"],
        "currency_confidence": currency_info["currency_confidence"],
        "currency_needs_review": currency_info["currency_needs_review"],
        "subtotal": float(subtotal_dec) if subtotal_dec is not None else None,
        "subtotal_minor_units": to_minor_units(subtotal_dec, currency_code),
        "discount": float(discount_dec) if discount_dec is not None else None,
        "discount_minor_units": to_minor_units(discount_dec, currency_code),
        "tax_rate": tax_rate,
        "tax": float(tax_dec) if tax_dec is not None else None,
        "tax_minor_units": to_minor_units(tax_dec, currency_code),
        "tax_breakdown": tax_breakdown,
        "additional_charges": float(additional_dec) if additional_dec is not None else None,
        "additional_charges_minor_units": to_minor_units(additional_dec, currency_code),
        "round_off": float(round_off_dec) if round_off_dec is not None else None,
        "round_off_minor_units": to_minor_units(round_off_dec, currency_code),
        "total": float(total_dec) if total_dec is not None else None,
        "total_minor_units": to_minor_units(total_dec, currency_code),
        "has_unparsed_taxes": has_unparsed_taxes,
        "has_unparsed_adjustments": has_unparsed_adjustments,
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
        "currency": "USD",
        "currency_symbol": "$",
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
