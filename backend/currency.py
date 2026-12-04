"""
Shared currency validation, precision, minor-unit conversion, and locale-aware formatting
for ReceiptShield backend and PDF reports.
"""

from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any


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

PREFERRED_SYMBOLS = {
    "INR": "₹",
    "USD": "$",
    "EUR": "€",
    "GBP": "£",
    "JPY": "¥",
    "CNY": "¥",
    "AED": "AED",
    "CAD": "CA$",
    "AUD": "A$",
    "SGD": "S$",
    "CHF": "CHF",
    "KRW": "₩",
    "THB": "฿",
    "BRL": "R$",
    "TRY": "₺",
}


def validate_currency_code(code: Any) -> tuple[str | None, bool]:
    """
    Validate an ISO 4217 code.
    Returns (normalized_code, is_valid). None/empty counts as unknown (valid=True, code=None).
    """
    if code is None:
        return None, True
    text = str(code).strip().upper()
    if not text:
        return None, True
    if text in ISO_4217_CODES:
        return text, True
    return None, False


def get_currency_decimals(currency: str | None) -> int:
    """Return minor-unit decimal places for the currency."""
    if not currency:
        return 2
    code = str(currency).strip().upper()
    if code in ZERO_DECIMAL_CURRENCIES:
        return 0
    if code in THREE_DECIMAL_CURRENCIES:
        return 3
    return 2


def get_currency_tolerance(currency: str | None, total: Decimal | None = None) -> Decimal:
    """
    Return currency-appropriate rounding tolerance:
    within 1.00 of the currency's major unit or 0.5% of total, whichever is smaller.
    """
    decimals = get_currency_decimals(currency)
    major_one = Decimal("1") if decimals == 0 else Decimal("1.00") if decimals == 2 else Decimal("1.000")
    if total is None:
        return Decimal("0.02") if decimals == 2 else Decimal("1") if decimals == 0 else Decimal("0.002")

    abs_total = abs(total)
    if abs_total == 0:
        return Decimal("0")
    pct_cap = abs_total * Decimal("0.005")
    return min(major_one, pct_cap)


def to_decimal(value: Any, currency: str | None = None) -> Decimal | None:
    """Convert monetary input to Decimal without binary float drift."""
    if value is None or isinstance(value, bool):
        return None
    try:
        dec = value if isinstance(value, Decimal) else Decimal(str(value))
        if not dec.is_finite():
            return None
        return dec
    except (InvalidOperation, ValueError, TypeError):
        return None


def quantize_decimal(value: Decimal, currency: str | None = None) -> Decimal:
    """Quantize Decimal to the currency's exact minor-unit decimal places."""
    decimals = get_currency_decimals(currency)
    quant = Decimal("1") if decimals == 0 else Decimal(f"1e-{decimals}")
    return value.quantize(quant, rounding=ROUND_HALF_UP)


def to_minor_units(value: Any, currency: str | None = None) -> int | None:
    """Convert major-unit numeric value into exact integer minor units."""
    dec = to_decimal(value, currency=currency)
    if dec is None:
        return None
    decimals = get_currency_decimals(currency)
    scale = Decimal(10) ** decimals
    return int((dec * scale).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def format_indian_integer(int_digits: str) -> str:
    """Format an integer digit string with Indian 3-2-2 grouping (e.g. 123456 -> 1,23,456)."""
    if len(int_digits) <= 3:
        return int_digits
    last_three = int_digits[-3:]
    rest = int_digits[:-3]
    groups = []
    while len(rest) > 2:
        groups.append(rest[-2:])
        rest = rest[:-2]
    if rest:
        groups.append(rest)
    groups.reverse()
    return ",".join(groups) + "," + last_three


def format_standard_integer(int_digits: str, sep: str = ",") -> str:
    """Format an integer digit string with 3-digit grouping."""
    if len(int_digits) <= 3:
        return int_digits
    groups = []
    rest = int_digits
    while len(rest) > 3:
        groups.append(rest[-3:])
        rest = rest[:-3]
    if rest:
        groups.append(rest)
    groups.reverse()
    return sep.join(groups)


def format_currency_amount(
    value: Any,
    currency: str | None = None,
    *,
    use_symbol: bool = True,
    include_code: bool = False,
) -> str:
    """
    Format a monetary amount strictly using the receipt's currency code and grouping rules:
      - INR -> Indian grouping (₹1,23,456.00 or INR 1,23,456.00)
      - EUR -> European grouping (1.234,56 € or 1.234,56 EUR)
      - JPY/KRW/0-decimal -> zero decimals (¥1,234 or JPY 1,234)
      - Unknown (None) -> plain number with NO fake symbol (e.g. 1,234.56)
    """
    dec = to_decimal(value, currency=currency)
    if dec is None:
        return "Not available"

    valid_code, is_valid = validate_currency_code(currency)
    if not is_valid:
        valid_code = None

    quantized = quantize_decimal(dec, valid_code)
    sign = "-" if quantized < 0 else ""
    abs_val = abs(quantized)
    fixed_str = f"{abs_val:f}"
    if "." in fixed_str:
        int_part, frac_part = fixed_str.split(".", 1)
    else:
        int_part, frac_part = fixed_str, ""

    decimals = get_currency_decimals(valid_code)
    if decimals == 0:
        frac_part = ""
    elif len(frac_part) < decimals:
        frac_part = frac_part.ljust(decimals, "0")

    if valid_code == "INR":
        grouped = format_indian_integer(int_part)
        num_str = f"{grouped}.{frac_part}" if frac_part else grouped
    elif valid_code == "EUR":
        grouped = format_standard_integer(int_part, sep=".")
        num_str = f"{grouped},{frac_part}" if frac_part else grouped
    else:
        grouped = format_standard_integer(int_part, sep=",")
        num_str = f"{grouped}.{frac_part}" if frac_part else grouped

    if not valid_code:
        return f"{sign}{num_str}"

    prefix = PREFERRED_SYMBOLS.get(valid_code, valid_code) if use_symbol else valid_code

    if valid_code == "EUR":
        formatted = f"{sign}{num_str} {prefix}"
    elif len(prefix) > 1 and not prefix.endswith("$"):
        formatted = f"{sign}{prefix} {num_str}"
    else:
        formatted = f"{sign}{prefix}{num_str}"

    if include_code and valid_code not in formatted:
        return f"{formatted} ({valid_code})"
    return formatted
