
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

# Case 4: Diagnostic indicators exist, but no actual anomaly is detected
no_anomaly = calculate_risk(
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
    tampering_analysis={
        "status": "CLEAR",
        "composite_anomaly_score": 0.0,
        "indicators": [
            {"name": "ela_compression", "score": 0.0},
            {"name": "noise_consistency", "score": 0.0},
            {"name": "copy_move", "score": 0.0}
        ],
        "suspicious_regions": []
    },
    receipt={"confidence": {"merchant": 1.0}}
)

assert no_anomaly["score"] == 0
assert no_anomaly["level"] == "LOW_RISK"
assert "Visual anomaly indicators require manual review." not in no_anomaly["reasons"]

print("ALL RISK ENGINE TESTS PASSED")
