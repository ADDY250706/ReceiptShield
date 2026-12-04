from datetime import date
from decimal import Decimal, InvalidOperation


DEFAULT_TOLERANCE = Decimal("0.02")
ZERO_DECIMAL_CURRENCIES = {"JPY", "KRW", "VND", "IDR"}
CASH_ROUNDING_CURRENCIES = {"INR", "CAD", "AUD", "NZD", "CHF", "SEK", "NOK", "DKK"}


def to_decimal(value):
    """Convert a valid monetary value to Decimal."""
    if value is None or isinstance(value, bool):
        return None

    try:
        return Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return None


def get_currency_tolerance(currency: str | None, expected: Decimal, actual: Decimal) -> tuple[Decimal, bool]:
    """
    Return (tolerance, cash_rounding_applied) based on currency rules.
    Standard tolerance is 0.02; cash-rounded currencies allow up to 0.50
    only when the printed total is a whole integer (e.g., 562.87 -> 563.00).
    """
    code = (currency or "").strip().upper()
    if code in ZERO_DECIMAL_CURRENCIES:
        return Decimal("1"), False

    diff = abs(expected - actual)
    if code in CASH_ROUNDING_CURRENCIES and actual == actual.to_integral_value() and diff <= Decimal("0.50"):
        return Decimal("0.50"), True

    return DEFAULT_TOLERANCE, False


def check_arithmetic(receipt: dict) -> dict:
    """
    Check:
    subtotal + tax + additional charges - discount = total
    """

    subtotal = to_decimal(receipt.get("subtotal"))
    tax = to_decimal(receipt.get("tax"))
    total = to_decimal(receipt.get("total"))
    currency = receipt.get("currency")

    raw_discount = to_decimal(receipt.get("discount"))
    raw_additional = to_decimal(receipt.get("additional_charges"))

    if subtotal is None or tax is None or total is None:
        missing = [
            name for name, val in [("subtotal", subtotal), ("tax", tax), ("total", total)]
            if val is None
        ]
        return {
            "status": "INCOMPLETE",
            "message": "Insufficient monetary data to verify the receipt total.",
            "expected_total": None,
            "actual_total": float(total) if total is not None else None,
            "difference": None,
            "missing_components": missing,
        }

    # Guard: do not silently treat missing discount as 0 when total is well below subtotal.
    if raw_discount is None and (subtotal - total) > Decimal("1.00"):
        return {
            "status": "INCOMPLETE",
            "message": "Printed total is lower than subtotal, but no discount was extracted.",
            "expected_total": None,
            "actual_total": float(total),
            "difference": None,
            "missing_components": ["discount"],
        }

    discount = abs(raw_discount) if raw_discount is not None else Decimal("0")
    additional = raw_additional if raw_additional is not None else Decimal("0")

    expected = subtotal + tax + additional - discount
    difference = abs(expected - total)
    tolerance, cash_rounded = get_currency_tolerance(currency, expected, total)

    if difference <= tolerance:
        status = "PASS"
        if cash_rounded and difference > DEFAULT_TOLERANCE:
            message = f"Receipt total matches calculated amount after {currency} cash rounding ({difference})."
        else:
            message = "Receipt total matches the calculated amount."
    else:
        status = "MISMATCH"
        message = "Receipt total does not match the calculated amount."

    return {
        "status": status,
        "message": message,
        "expected_total": float(expected),
        "actual_total": float(total),
        "difference": float(difference),
        "components_used": {
            "subtotal": float(subtotal),
            "discount": float(discount),
            "tax": float(tax),
            "additional_charges": float(additional),
        },
    }


def check_line_items(receipt: dict) -> dict:
    """Compare the sum of item totals with the extracted subtotal."""

    items = receipt.get("items")
    subtotal = to_decimal(receipt.get("subtotal"))

    if not isinstance(items, list) or not items or subtotal is None:
        return {
            "status": "NOT_ENOUGH_DATA",
            "message": "Insufficient item or subtotal data.",
            "calculated_subtotal": None,
            "receipt_subtotal": float(subtotal) if subtotal is not None else None
        }

    item_totals = []

    for item in items:
        if not isinstance(item, dict):
            return {
                "status": "NOT_ENOUGH_DATA",
                "message": "An item has an invalid structure.",
                "calculated_subtotal": None,
                "receipt_subtotal": float(subtotal)
            }

        value = to_decimal(item.get("total_price", item.get("line_total")))

        # Fallback: compute quantity * unit_price when line_total is missing
        if value is None:
            qty = to_decimal(item.get("quantity"))
            unit_price = to_decimal(item.get("unit_price"))
            if qty is not None and unit_price is not None:
                value = qty * unit_price

        if value is None:
            return {
                "status": "NOT_ENOUGH_DATA",
                "message": "One or more item totals are missing.",
                "calculated_subtotal": None,
                "receipt_subtotal": float(subtotal)
            }

        item_totals.append(value)

    calculated = sum(item_totals, Decimal("0"))
    difference = abs(calculated - subtotal)

    if difference <= DEFAULT_TOLERANCE:
        status = "PASS"
        message = "Item totals match the receipt subtotal."
    else:
        status = "MISMATCH"
        message = "Item totals do not match the receipt subtotal."

    return {
        "status": status,
        "message": message,
        "calculated_subtotal": float(calculated),
        "receipt_subtotal": float(subtotal),
        "difference": float(difference)
    }



def check_required_fields(receipt: dict) -> dict:
    """Check whether essential receipt fields were extracted."""

    required = ["merchant", "date", "total"]

    missing = [
        field for field in required
        if receipt.get(field) is None or receipt.get(field) == ""
    ]

    return {
        "status": "PASS" if not missing else "INCOMPLETE",
        "missing_fields": missing
    }


def check_date(receipt: dict) -> dict:
    """Check whether the extracted date is a valid YYYY-MM-DD date."""

    receipt_date = receipt.get("date")

    if not receipt_date:
        return {
            "status": "INCOMPLETE",
            "message": "Receipt date was not extracted."
        }

    try:
        date.fromisoformat(str(receipt_date))
        return {
            "status": "PASS",
            "message": "Receipt date is valid."
        }
    except ValueError:
        return {
            "status": "MISMATCH",
            "message": "Receipt date is not a valid YYYY-MM-DD date."
        }


def verify_receipt(receipt: dict) -> dict:
    """Run all financial and structural verification checks."""

    return {
        "arithmetic": check_arithmetic(receipt),
        "line_items": check_line_items(receipt),
        "required_fields": check_required_fields(receipt),
        "date": check_date(receipt)
    }
