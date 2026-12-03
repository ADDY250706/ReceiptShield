
from backend.models import AnalyzeResponse, DashboardStats
from backend.report_generator import generate_audit_report


# Test API response model validation.
sample_response = {
    "receipt_id": "test-receipt-001",
    "status": "COMPLETED",
    "receipt": {
        "merchant": "Test Store",
        "invoice_number": "INV-001",
        "date": "2026-12-03",
        "subtotal": 100.0,
        "tax": 5.0,
        "total": 105.0,
        "items": [
            {
                "name": "Notebook",
                "quantity": 2,
                "unit_price": 50.0,
                "line_total": 100.0
            }
        ]
    },
    "verification": {
        "arithmetic": {
            "status": "PASS",
            "message": "Totals match."
        }
    },
    "risk": {
        "score": 0,
        "level": "LOW_RISK",
        "reasons": ["No significant issues detected."]
    }
}

validated = AnalyzeResponse(**sample_response)

assert validated.receipt.merchant == "Test Store"
assert validated.risk.level == "LOW_RISK"

stats = DashboardStats(checked=5, low_risk=3)
assert stats.checked == 5
assert stats.needs_review == 0


# Test PDF report generation.
pdf_bytes = generate_audit_report(sample_response)

assert isinstance(pdf_bytes, bytes)
assert pdf_bytes.startswith(b"%PDF")
assert len(pdf_bytes) > 1000

print("ALL MODEL AND REPORT TESTS PASSED")
