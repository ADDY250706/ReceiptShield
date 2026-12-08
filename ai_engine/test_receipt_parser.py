import glob
import json
from pathlib import Path

from ai_engine.image_preprocessing import PROMPT
from ai_engine.receipt_parser import (
    detect_currency,
    parse_receipt,
    standardize_currency,
)

# 1. Prompt schema & rules check
for required_token in (
    '"currency_symbol"',
    '"currency_confidence"',
    '"tax_rate"',
    '"tax_breakdown"',
    '"additional_charges"',
    '"round_off"',
    "+1",
    "CAD",
):
    assert required_token in PROMPT, f"Missing {required_token!r} in image_preprocessing.PROMPT"


# 2. INR detection & Indian number format (₹ / Rs. / GSTIN)
inr_symbol = parse_receipt({
    "merchant": "Garam Dharam",
    "receipt_number": "R010716",
    "date": "2026-12-01",
    "raw_text": "GARAM DHARAM\nGSTIN 07AAACG1234F1Z5\nTotal ₹1,23,456.00",
    "subtotal": "₹1,17,577.14",
    "tax": "₹5,878.86",
    "total": "₹1,23,456.00",
    "items": [{"description": "Dinner Platter", "quantity": 1, "total_price": "₹1,17,577.14"}],
})
assert inr_symbol["currency"] == "INR"
assert inr_symbol["currency_symbol"] == "₹"
assert inr_symbol["currency_needs_review"] is False
assert inr_symbol["total"] == 123456.0
assert inr_symbol["total_minor_units"] == 12345600
assert inr_symbol["items"][0]["currency"] == "INR"

inr_rs = parse_receipt({
    "merchant": "Metro Mart",
    "date": "2026-12-01",
    "raw_text": "Rs. 450.00 Paid",
    "subtotal": "Rs. 400.00",
    "tax": "Rs. 50.00",
    "total": "Rs. 450.00",
    "items": [{"description": "Tea", "quantity": 1, "total_price": "Rs. 400.00"}],
})
assert inr_rs["currency"] == "INR"
assert inr_rs["currency_symbol"] == "Rs."
assert inr_rs["total"] == 450.0
assert inr_rs["currency_needs_review"] is False


# 3. EUR & European number formatting (1.234,56 and 12,50)
eur_eu = parse_receipt({
    "merchant": "Berlin Bakery",
    "date": "2026-12-01",
    "raw_text": "Summe €1.234,56",
    "subtotal": "€1.037,45",
    "tax": "€197,11",
    "round_off": "-0,01",
    "total": "€1.234,55",
    "items": [{"description": "Pastry Box", "quantity": 1, "total_price": "€1.037,45"}],
})
assert eur_eu["currency"] == "EUR"
assert eur_eu["currency_symbol"] == "€"
assert eur_eu["currency_needs_review"] is False
assert eur_eu["subtotal"] == 1037.45
assert eur_eu["round_off"] == -0.01
assert eur_eu["total"] == 1234.55
assert eur_eu["total_minor_units"] == 123455


# 4. JPY zero-decimal handling
explicit_jpy = parse_receipt({
    "merchant": "Tokyo Station Cafe",
    "date": "2026-12-01",
    "currency": "JPY",
    "raw_text": "Total JPY 1,234",
    "subtotal": "1,122",
    "tax": "112",
    "total": "1,234",
    "items": [{"description": "Matcha", "quantity": 1, "total_price": "1,122"}],
})
assert explicit_jpy["currency"] == "JPY"
assert explicit_jpy["total"] == 1234.0
assert explicit_jpy["total_minor_units"] == 1234
assert explicit_jpy["items"][0]["total_price_minor_units"] == 1122


# 5. Ambiguous '$' and '¥' without disambiguating cues MUST require review
ambiguous_dollar = parse_receipt({
    "merchant": "Corner Shop",
    "date": "2026-12-01",
    "raw_text": "Total $48.20",
    "total": "$48.20",
    "items": [{"description": "Coffee", "quantity": 1, "total_price": "$48.20"}],
})
assert ambiguous_dollar["currency"] is None
assert ambiguous_dollar["currency_symbol"] == "$"
assert ambiguous_dollar["currency_confidence"] == "low"
assert ambiguous_dollar["currency_needs_review"] is True
assert "currency" in ambiguous_dollar["uncertain_fields"]
assert ambiguous_dollar["parser_metadata"]["status"] == "STRUCTURAL_REVIEW_REQUIRED"

# '+1' phone alone MUST NOT guess USD (shared between US and Canada)
plus_one_ambiguous = parse_receipt({
    "merchant": "North Border Store",
    "date": "2026-12-01",
    "raw_text": "Tel: +1 555-0192\nTotal $48.20",
    "total": "$48.20",
    "items": [{"description": "Snack", "quantity": 1, "total_price": "$48.20"}],
})
assert plus_one_ambiguous["currency"] is None
assert plus_one_ambiguous["currency_symbol"] == "$"
assert plus_one_ambiguous["currency_needs_review"] is True

# Clear US cues alongside '$' and '+1' resolve cleanly to USD
us_dollar = parse_receipt({
    "merchant": "AJA'S EXPRESS",
    "date": "2020-08-23",
    "raw_text": "AJA'S EXPRESS\nEdison, NJ 08817\nTel: +1 (609) 555-0192\nSales Tax $2.14\nTotal $55.60",
    "subtotal": "$53.46",
    "tax": "$2.14",
    "total": "$55.60",
    "items": [{"description": "Item 1", "quantity": 1, "total_price": "$53.46"}],
})
assert us_dollar["currency"] == "USD"
assert us_dollar["currency_symbol"] == "$"
assert us_dollar["currency_needs_review"] is False

# Clear Canadian cues alongside '$' and '+1' resolve to CAD (not USD)
cad_dollar = parse_receipt({
    "merchant": "Maple Mart",
    "date": "2026-12-01",
    "raw_text": "Maple Mart\nToronto ON M5V 2T6\nTel: +1 416-555-0199\nHST 13%: $5.20\nTotal $45.20",
    "subtotal": "$40.00",
    "tax": "$5.20",
    "total": "$45.20",
    "items": [{"description": "Pastry", "quantity": 1, "total_price": "$40.00"}],
})
assert cad_dollar["currency"] == "CAD"
assert cad_dollar["currency_symbol"] == "$"
assert cad_dollar["currency_needs_review"] is False

# Gemini guessing USD on a clearly Canadian receipt gets flagged for review
conflicting_usd = parse_receipt({
    "merchant": "Maple Mart",
    "date": "2026-12-01",
    "currency": "USD",
    "currency_symbol": "$",
    "raw_text": "Toronto ON M5V 2T6\nHST $5.20\nTotal $45.20",
    "total": 45.20,
    "items": [{"description": "Pastry", "quantity": 1, "total_price": 40.0}],
})
assert conflicting_usd["currency"] is None
assert conflicting_usd["currency_needs_review"] is True

ambiguous_yen = parse_receipt({
    "merchant": "Noodle Bar",
    "date": "2026-12-01",
    "raw_text": "Total ¥1,234",
    "total": "¥1,234",
    "items": [{"description": "Ramen", "quantity": 1, "total_price": "¥1,234"}],
})
assert ambiguous_yen["currency"] is None
assert ambiguous_yen["currency_symbol"] == "¥"
assert ambiguous_yen["currency_needs_review"] is True
assert ambiguous_yen["total"] == 1234.0


# 6. Teammate standardize_currency compatibility + strict ISO 4217 rejection
assert standardize_currency("USD", {}) == "USD"
assert standardize_currency("rs.", {}) == "INR"
assert standardize_currency("FAKE", {}) is None
assert standardize_currency(None, {"raw_text": "Tel +1 555-0100\nTotal $20.00"}) is None
assert standardize_currency(None, {"raw_text": "Toronto ON M5V 2T6\nHST $5.00"}) == "CAD"
assert standardize_currency(None, {"raw_text": "London SW1A 1AA\nTotal £20.00"}) == "GBP"
assert detect_currency({"currency": "BADCODE"}, [])["currency_needs_review"] is True


# 7. Discount, tax_breakdown, and round-off extraction (structured + raw_text fallback)
garam_fallback = parse_receipt({
    "merchant": "GARAM DHARAM",
    "date": "2017-02-02",
    "currency": "INR",
    "raw_text": (
        "Subtotal: ₹950.00\n"
        "Discount 50%: ₹475.00\n"
        "VAT 12.5%: ₹59.37\n"
        "Service Tax 6%: ₹28.50\n"
        "Round Off: 0.13\n"
        "Gross Amount: ₹563.00\n"
    ),
    "subtotal": 950.0,
    "discount": None,
    "tax": None,
    "total": 563.0,
    "items": [{"description": "Meal", "quantity": 1, "total_price": 950.0}],
})
assert garam_fallback["discount"] == 475.0
assert garam_fallback["discount_minor_units"] == 47500
assert len(garam_fallback["tax_breakdown"]) == 2
assert garam_fallback["tax"] == 87.87
assert garam_fallback["tax_minor_units"] == 8787
assert garam_fallback["round_off"] == 0.13
assert garam_fallback["round_off_minor_units"] == 13
assert garam_fallback["has_unparsed_taxes"] is False

# 7b. Wrapped raw_text recovery + overriding wrong LLM sum (88.77 -> 87.87) + partial date "02/17"
garam_wrapped = parse_receipt({
    "merchant": "GARAM DHARAM",
    "receipt_number": "R010716",
    "date": "02/17",
    "currency": "INR",
    "raw_text": (
        "Sub Total\n950.00\n"
        "Discount 50%\n475.00\n"
        "VAT@12.5%\n59.37\n"
        "SERVICE TAX@6%\n28.50\n"
        "Gross Amount\n563.00\n"
    ),
    "subtotal": 950.0,
    "discount": 475.0,
    "tax": 88.77,
    "tax_breakdown": [
        {"name": "VAT", "rate": "12.5%", "amount": 59.37},
    ],
    "total": 563.0,
    "items": [{"description": "Meal", "quantity": 1, "total_price": 950.0}],
    "confidence": {"merchant": 0.99, "date": 0.9, "subtotal": 0.99, "tax": 0.99, "total": 0.99},
})
assert len(garam_wrapped["tax_breakdown"]) == 2
assert garam_wrapped["tax_breakdown"][0]["name"] == "VAT"
assert garam_wrapped["tax_breakdown"][1]["amount"] == 28.5
assert garam_wrapped["tax"] == 87.87
assert garam_wrapped["has_unparsed_taxes"] is False
assert garam_wrapped["confidence"]["date"] <= 0.4
assert "date" in garam_wrapped["uncertain_fields"]
assert garam_wrapped["parser_metadata"]["status"] == "STRUCTURAL_REVIEW_REQUIRED"

# 7c. Unparseable tax line flags has_unparsed_taxes for backend COULD_NOT_VERIFY
partial_tax = parse_receipt({
    "merchant": "GARAM DHARAM",
    "date": "2017-02-02",
    "currency": "INR",
    "raw_text": "Subtotal 950.00\nDiscount 50% 475.00\nVAT@12.5% 59.37\nSERVICE TAX@6% [unreadable]\nTotal 563.00",
    "subtotal": 950.0,
    "discount": 475.0,
    "tax": 59.37,
    "tax_breakdown": [{"name": "VAT", "rate": "12.5%", "amount": 59.37}],
    "total": 563.0,
    "items": [{"description": "Meal", "quantity": 1, "total_price": 950.0}],
})
assert partial_tax["has_unparsed_taxes"] is True

# 7d. Dravidam Cafe regression: percentage rate next to amount never merges (2.5% 11.25 != 251125)
dravidam_parsed = parse_receipt({
    "merchant": "Dravidam Cafe",
    "date": "2020-03-20",
    "currency": "INR",
    "currency_symbol": "₹",
    "raw_text": "Subtotal 459.00\nCGST@2.5 11.25\nSGST 2.5 11.25\nRound off 0.50\nTotal 482.00",
    "subtotal": 459.0,
    "tax_breakdown": [
        {"name": "CGST", "rate": "2.5%", "amount": 11.25},
        {"name": "SGST", "rate": "2.5%", "amount": 11.25},
    ],
    "round_off": 0.50,
    "total": 482.0,
    "items": [{"description": "Filter Coffee", "quantity": 1, "total_price": 459.0}],
})
assert len(dravidam_parsed["tax_breakdown"]) == 2
assert dravidam_parsed["tax"] == 22.5

# 7e. Double-counted VAT 10% regression
vat_deduped = parse_receipt({
    "merchant": "Sample Bistro",
    "date": "2024-06-22",
    "currency": "INR",
    "raw_text": "Subtotal 8086.00\nCGST 2.5% 114.65\nSGST 2.5% 114.65\nVAT 10%: 350.00\nTotal 9474.00",
    "subtotal": 8086.0,
    "tax_breakdown": [
        {"name": "CGST2.5", "rate": "2.5%", "amount": 114.65},
        {"name": "SGST2.5", "rate": "2.5%", "amount": 114.65},
        {"name": "VAT", "rate": "10%", "amount": 350.0},
    ],
    "total": 9474.0,
    "items": [{"description": "Catering", "quantity": 1, "total_price": 8086.0}],
})
assert len(vat_deduped["tax_breakdown"]) == 3
assert vat_deduped["tax"] == 579.3


# 8. All sample_outputs/*.json conform to updated parser schema
sample_paths = sorted(glob.glob("ai_engine/sample_outputs/*.json"))
assert len(sample_paths) == 7
required_top_keys = {
    "merchant", "receipt_number", "date", "time", "currency", "currency_symbol",
    "currency_confidence", "currency_needs_review", "subtotal", "subtotal_minor_units",
    "discount", "discount_minor_units", "tax_rate", "tax", "tax_minor_units",
    "tax_breakdown", "additional_charges", "additional_charges_minor_units",
    "round_off", "round_off_minor_units", "total", "total_minor_units",
    "has_unparsed_taxes", "has_unparsed_adjustments", "payment_method", "items",
    "confidence", "uncertain_fields", "parser_metadata", "tampering_analysis", "source_metadata",
}
for sp in sample_paths:
    data = json.loads(Path(sp).read_text(encoding="utf-8"))
    missing = required_top_keys - set(data.keys())
    assert not missing, f"{sp} missing keys: {missing}"
    reparsed = parse_receipt(data)
    assert reparsed["currency"] == data["currency"]
    assert reparsed["total_minor_units"] == data["total_minor_units"]
    assert reparsed["tax_rate"] == data["tax_rate"]

print("ALL AI ENGINE PARSER & CURRENCY TESTS PASSED")
