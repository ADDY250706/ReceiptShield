import re
from datetime import date
from decimal import Decimal

from backend import config
from backend.currency import (
    format_currency_amount,
    get_currency_tolerance,
    quantize_decimal,
    to_decimal,
    to_minor_units,
    validate_currency_code,
)


def _sum_tax_breakdown(receipt: dict, currency: str | None) -> Decimal | None:
    """Sum tax_breakdown component amounts using Decimal when available."""
    breakdown = receipt.get("tax_breakdown")
    if not isinstance(breakdown, list) or not breakdown:
        return None
    amounts = []
    for entry in breakdown:
        if not isinstance(entry, dict):
            continue
        amt = to_decimal(entry.get("amount"), currency=currency)
        if amt is not None:
            amounts.append(quantize_decimal(amt, currency))
    if not amounts:
        return None
    return sum(amounts, Decimal("0"))


def check_arithmetic(receipt: dict) -> dict:
    """
    Currency-aware verification:
    subtotal - discount + tax + additional_charges + round_off = total
    All comparisons use Decimal / integer minor units, never binary float arithmetic.
    """
    currency, is_valid_currency = validate_currency_code(receipt.get("currency"))
    if not is_valid_currency:
        return {
            "status": "MISMATCH",
            "currency": None,
            "message": "Invalid currency code prevents reliable financial verification.",
            "expected_total": None,
            "actual_total": None,
            "difference": None,
        }

    subtotal = to_decimal(receipt.get("subtotal"), currency=currency)
    breakdown_sum = _sum_tax_breakdown(receipt, currency)
    tax = breakdown_sum if breakdown_sum is not None else to_decimal(receipt.get("tax"), currency=currency)
    total = to_decimal(receipt.get("total"), currency=currency)

    discount = to_decimal(receipt.get("discount"), currency=currency)
    additional = to_decimal(receipt.get("additional_charges"), currency=currency)
    round_off = to_decimal(receipt.get("round_off"), currency=currency)

    if subtotal is None or total is None:
        return {
            "status": "COULD_NOT_VERIFY",
            "currency": currency,
            "message": "Could not verify total because subtotal or grand total was not extracted.",
            "expected_total": None,
            "actual_total": float(quantize_decimal(total, currency)) if total is not None else None,
            "actual_total_minor_units": to_minor_units(total, currency),
            "difference": None,
        }

    subtotal_q = quantize_decimal(subtotal, currency)
    total_q = quantize_decimal(total, currency)
    discount_q = abs(quantize_decimal(discount, currency)) if discount is not None else Decimal("0")
    additional_q = quantize_decimal(additional, currency) if additional is not None else Decimal("0")
    round_off_q = quantize_decimal(round_off, currency) if round_off is not None else Decimal("0")
    tolerance = get_currency_tolerance(currency, total=total_q)

    # If tax lines were not extracted at all:
    # pass if subtotal - discount (+ adjustments) already equals total cleanly;
    # otherwise do not guess or fail -> mark "Could not verify".
    if tax is None:
        no_tax_expected = quantize_decimal(
            subtotal_q - discount_q + additional_q + round_off_q, currency
        )
        no_tax_diff = abs(no_tax_expected - total_q)
        if no_tax_diff <= tolerance:
            tax_q = Decimal("0")
        else:
            return {
                "status": "COULD_NOT_VERIFY",
                "currency": currency,
                "message": "Could not verify total because tax or adjustment lines could not be fully extracted.",
                "expected_total": None,
                "actual_total": float(total_q),
                "actual_total_minor_units": to_minor_units(total_q, currency),
                "difference": None,
            }
    else:
        tax_q = quantize_decimal(tax, currency)

    expected = quantize_decimal(
        subtotal_q - discount_q + tax_q + additional_q + round_off_q,
        currency,
    )
    difference = abs(expected - total_q)

    if difference <= tolerance:
        status = "PASS"
        if difference > Decimal("0"):
            diff_text = format_currency_amount(difference, currency, use_symbol=True)
            message = f"Receipt total matches the calculated amount. Differs by {diff_text} (rounding)."
        else:
            message = "Receipt total matches the calculated amount."
    elif receipt.get("has_unparsed_taxes"):
        return {
            "status": "COULD_NOT_VERIFY",
            "currency": currency,
            "message": "Could not verify total because one or more tax lines could not be fully extracted.",
            "expected_total": float(expected),
            "actual_total": float(total_q),
            "difference": float(difference),
            "expected_total_minor_units": to_minor_units(expected, currency),
            "actual_total_minor_units": to_minor_units(total_q, currency),
            "difference_minor_units": to_minor_units(difference, currency),
        }
    elif receipt.get("has_unparsed_adjustments") and discount is None:
        return {
            "status": "COULD_NOT_VERIFY",
            "currency": currency,
            "message": "Could not verify total because discount or adjustment lines could not be fully parsed.",
            "expected_total": float(expected),
            "actual_total": float(total_q),
            "difference": float(difference),
            "expected_total_minor_units": to_minor_units(expected, currency),
            "actual_total_minor_units": to_minor_units(total_q, currency),
            "difference_minor_units": to_minor_units(difference, currency),
        }
    else:
        status = "MISMATCH"
        fmt = lambda amt: format_currency_amount(amt, currency, use_symbol=True)
        step_parts = [f"Subtotal {fmt(subtotal_q)}"]
        if discount_q > Decimal("0"):
            step_parts.append(f"- Discount {fmt(discount_q)}")
        step_parts.append(f"+ Tax {fmt(tax_q)}")
        if additional_q != Decimal("0"):
            step_parts.append(f"+ Charges {fmt(additional_q)}")
        if round_off_q != Decimal("0"):
            sign_lbl = "+" if round_off_q > 0 else "-"
            step_parts.append(f"{sign_lbl} Round-off {fmt(abs(round_off_q))}")
        formula_str = " ".join(step_parts)
        message = (
            f"Receipt total does not match the calculated amount: "
            f"{formula_str} = Expected {fmt(expected)} vs Printed {fmt(total_q)} "
            f"(difference {fmt(difference)})."
        )

    return {
        "status": status,
        "currency": currency,
        "message": message,
        "expected_total": float(expected),
        "actual_total": float(total_q),
        "difference": float(difference),
        "expected_total_minor_units": to_minor_units(expected, currency),
        "actual_total_minor_units": to_minor_units(total_q, currency),
        "difference_minor_units": to_minor_units(difference, currency),
        "steps": {
            "subtotal": float(subtotal_q),
            "discount": float(discount_q),
            "tax": float(tax_q),
            "additional_charges": float(additional_q),
            "round_off": float(round_off_q),
            "expected_total": float(expected),
            "printed_total": float(total_q),
            "difference": float(difference),
        },
    }


def check_line_items(receipt: dict) -> dict:
    """Compare the sum of item totals with the extracted subtotal using currency precision."""
    currency, is_valid_currency = validate_currency_code(receipt.get("currency"))
    if not is_valid_currency:
        currency = None

    items = receipt.get("items")
    subtotal = to_decimal(receipt.get("subtotal"), currency=currency)

    if not isinstance(items, list) or not items or subtotal is None:
        return {
            "status": "NOT_ENOUGH_DATA",
            "currency": currency,
            "message": "Insufficient item or subtotal data.",
            "calculated_subtotal": None,
            "receipt_subtotal": float(quantize_decimal(subtotal, currency)) if subtotal is not None else None,
            "receipt_subtotal_minor_units": to_minor_units(subtotal, currency),
        }

    subtotal_q = quantize_decimal(subtotal, currency)
    item_totals = []

    for item in items:
        if not isinstance(item, dict):
            return {
                "status": "NOT_ENOUGH_DATA",
                "currency": currency,
                "message": "An item has an invalid structure.",
                "calculated_subtotal": None,
                "receipt_subtotal": float(subtotal_q),
                "receipt_subtotal_minor_units": to_minor_units(subtotal_q, currency),
            }

        item_currency, item_valid = validate_currency_code(item.get("currency"))
        if not item_valid or (item_currency is not None and currency is not None and item_currency != currency):
            return {
                "status": "MISMATCH",
                "currency": currency,
                "message": "Line items have conflicting or invalid currencies and cannot be summed together.",
                "calculated_subtotal": None,
                "receipt_subtotal": float(subtotal_q),
                "receipt_subtotal_minor_units": to_minor_units(subtotal_q, currency),
            }

        value = to_decimal(item.get("total_price", item.get("line_total")), currency=currency)
        if value is None:
            return {
                "status": "NOT_ENOUGH_DATA",
                "currency": currency,
                "message": "One or more item totals are missing.",
                "calculated_subtotal": None,
                "receipt_subtotal": float(subtotal_q),
                "receipt_subtotal_minor_units": to_minor_units(subtotal_q, currency),
            }

        item_totals.append(quantize_decimal(value, currency))

    calculated = sum(item_totals, Decimal("0"))
    difference = abs(calculated - subtotal_q)
    tolerance = get_currency_tolerance(currency, total=subtotal_q)

    if difference <= tolerance:
        status = "PASS"
        message = "Item totals match the receipt subtotal."
    else:
        status = "MISMATCH"
        message = "Item totals do not match the receipt subtotal."

    return {
        "status": status,
        "currency": currency,
        "message": message,
        "calculated_subtotal": float(calculated),
        "receipt_subtotal": float(subtotal_q),
        "difference": float(difference),
        "calculated_subtotal_minor_units": to_minor_units(calculated, currency),
        "receipt_subtotal_minor_units": to_minor_units(subtotal_q, currency),
        "difference_minor_units": to_minor_units(difference, currency),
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
        "missing_fields": missing,
    }


def _is_partial_date_fragment(text: str) -> bool:
    """Return True when the extracted text looks like a cropped/obscured date fragment (e.g. '02/17')."""
    cleaned = text.strip()
    if re.fullmatch(r"\d{1,2}\s*[/-]\s*\d{2,4}", cleaned):
        return True
    if re.fullmatch(r"\d{4}\s*[/-]\s*\d{1,2}", cleaned):
        return True
    if re.fullmatch(r"[A-Za-z]{3,9}\s+\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}", cleaned):
        return True
    return False


def check_date(receipt: dict) -> dict:
    """Check whether the extracted date is a full YYYY-MM-DD date with adequate confidence."""
    receipt_date = receipt.get("date")

    if not receipt_date:
        return {
            "status": "INCOMPLETE",
            "message": "Receipt date was not extracted.",
        }

    text = str(receipt_date).strip()
    confidence_map = receipt.get("confidence") or {}
    uncertain_fields = set(receipt.get("uncertain_fields") or [])
    date_conf = None
    if isinstance(confidence_map, dict) and confidence_map.get("date") is not None:
        try:
            date_conf = float(confidence_map["date"])
        except (TypeError, ValueError):
            date_conf = None

    date_uncertain = (
        "date" in uncertain_fields
        or (date_conf is not None and date_conf < config.REQUIRED_FIELD_CONFIDENCE_THRESHOLD)
    )

    if _is_partial_date_fragment(text):
        return {
            "status": "INCOMPLETE",
            "message": "Only part of the receipt date is visible; please confirm the full date.",
        }

    try:
        date.fromisoformat(text)
        if date_uncertain:
            return {
                "status": "INCOMPLETE",
                "message": "Receipt date has low OCR confidence; please confirm it against the image.",
            }
        return {
            "status": "PASS",
            "message": "Receipt date is valid.",
        }
    except ValueError:
        if date_uncertain:
            return {
                "status": "INCOMPLETE",
                "message": "Receipt date could not be reliably read and needs confirmation.",
            }
        return {
            "status": "MISMATCH",
            "message": "Receipt date is not a valid YYYY-MM-DD date.",
        }


def verify_receipt(receipt: dict) -> dict:
    """Run all financial and structural verification checks."""
    return {
        "arithmetic": check_arithmetic(receipt),
        "line_items": check_line_items(receipt),
        "required_fields": check_required_fields(receipt),
        "date": check_date(receipt),
    }
