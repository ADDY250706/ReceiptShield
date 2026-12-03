
from backend.risk_engine import calculate_risk


# Case 1: Clean receipt
clean = calculate_risk(
    verification={
        "arithmetic": {"status": "PASS"},
        "line_items": {"status": "PASS"},
        "required_fields": {"status": "PASS", "missing_fields": []},
        "date": {"status": "PASS"}
    },
    duplicates={
        "exact_file": {"status": "CLEAR"},
        "transaction": {"status": "CLEAR"}
    },
    tampering_analysis={"status": "CLEAR", "indicators": []},
    receipt={"confidence": {"merchant": 0.98}}
)

assert clean["score"] == 0
assert clean["level"] == "LOW_RISK"


# Case 2: Arithmetic mismatch
mismatch = calculate_risk(
    verification={
        "arithmetic": {"status": "MISMATCH"},
        "line_items": {"status": "PASS"},
        "required_fields": {"status": "PASS"},
        "date": {"status": "PASS"}
    },
    duplicates={
        "exact_file": {"status": "CLEAR"},
        "transaction": {"status": "CLEAR"}
    },
    tampering_analysis={"status": "CLEAR"},
    receipt={}
)

assert mismatch["score"] == 35
assert mismatch["level"] == "REVIEW_REQUIRED"


# Case 3: Multiple warning signals
high = calculate_risk(
    verification={
        "arithmetic": {"status": "MISMATCH"},
        "line_items": {"status": "MISMATCH"},
        "required_fields": {
            "status": "INCOMPLETE",
            "missing_fields": ["merchant"]
        },
        "date": {"status": "MISMATCH"}
    },
    duplicates={
        "exact_file": {"status": "MATCH"},
        "transaction": {"status": "MATCH"}
    },
    tampering_analysis={"status": "REVIEW_REQUIRED"},
    receipt={}
)

assert high["score"] == 100
assert high["level"] == "HIGH_RISK"

print("ALL RISK ENGINE TESTS PASSED")
