
from backend.verification import verify_receipt


receipt = {
    "merchant": "Test Store",
    "date": "2026-12-03",
    "subtotal": 100.00,
    "tax": 5.00,
    "additional_charges": 0,
    "discount": 0,
    "total": 105.00,
    "items": [
        {"description": "Item A", "total_price": 60.00},
        {"description": "Item B", "total_price": 40.00}
    ]
}

result = verify_receipt(receipt)

assert result["arithmetic"]["status"] == "PASS"
assert result["line_items"]["status"] == "PASS"
assert result["required_fields"]["status"] == "PASS"
assert result["date"]["status"] == "PASS"

# Test an incorrect receipt total.
receipt["total"] = 110.00
result = verify_receipt(receipt)

assert result["arithmetic"]["status"] == "MISMATCH"

print("ALL VERIFICATION TESTS PASSED")
