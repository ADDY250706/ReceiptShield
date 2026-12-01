# ReceiptShield -- Project Specification

This document defines the MVP scope, module ownership, data contracts,
and integration rules for the ReceiptShield team.

> **Status:** Proposed implementation contract. Update this document
> when the team agrees on a schema change. The listed features should
> not be assumed to be implemented until verified in the repository.

## 1. Product objective

Build a receipt-review prototype that accepts a receipt image or PDF,
extracts its information, performs consistency and duplicate checks,
examines possible image-tampering indicators, and returns an explainable
review result.

Distinguish between: - A deterministic check (for example, identical
file hash). - A potential match or anomaly (for example, similar
pHash). - A missing or uncertain extraction. - A manual-review
recommendation.

A heuristic is not proof of fraud.

## 2. MVP scope

### P0 -- Required for the working demo

-   JPG, JPEG, PNG upload; PDF if implemented within the schedule.
-   File validation and unique receipt ID.
-   Preserve original upload.
-   OCR text and bounding-box extraction.
-   Structured extraction of merchant, date, invoice number, items,
    subtotal, tax, and total where present.
-   Explicit missing/low-confidence field states.
-   Arithmetic verification when sufficient values exist.
-   Exact duplicate detection using SHA-256.
-   Potential visual duplicate detection using pHash.
-   Transaction duplicate candidate detection using extracted fields.
-   Explainable rule-based risk result.
-   Results page with extracted fields and verification explanations.
-   Graceful handling of unsupported, corrupted, or low-quality input.

### P1 -- Differentiating prototype features

-   Image preprocessing and OCR confidence improvements.
-   Experimental tampering indicators.
-   Suspicious-region coordinates and frontend overlays.
-   Receipt history and dashboard summaries.
-   Downloadable audit report.

### Out of scope for the initial MVP

-   A universal or conclusive forgery classifier.
-   Training an OCR model from scratch.
-   Automatic reimbursement or payment approval.
-   Guaranteed live GST or merchant verification.
-   Enterprise authentication and multi-organization workflows unless
    time permits.

## 3. Module ownership

### Member 1 -- AI / ML

Owns `ai_engine/`.

  File                       Responsibility
  -------------------------- --------------------------------------------
  `image_preprocessing.py`   Prepare image copies for OCR
  `ocr_engine.py`            OCR text, bounding boxes, confidence
  `receipt_parser.py`        Convert OCR output into normalized fields
  `tampering_detector.py`    Experimental visual indicators and regions

Proposed interface (illustrative):

``` python
def analyze_receipt(image_path: str) -> dict:
    """Return OCR, parsed fields, and tampering analysis."""
```

Agree on the actual function name and import path before integration.
The AI module must not modify the original uploaded file.

### Member 2 -- Backend

Owns `backend/`.

Responsibilities: - FastAPI application and API routes. - Upload
validation and original-file storage. - SHA-256 calculation from
original file bytes. - pHash calculation from decoded image content. -
Transaction duplicate comparisons using parsed receipt fields. -
Database models and persistence. - Financial verification. - Risk
aggregation and explanations. - Receipt history, dashboard statistics,
and report endpoint.

The backend has access to the original upload. Duplicate detection does
**not** depend on the OCR JSON alone.

### Member 3 -- Frontend

Owns `frontend/`.

Responsibilities: - Upload form and status display. - Analysis results
and item table. - Financial and duplicate-check status. - Receipt image
preview. - Suspicious-region overlays using returned coordinates. - Risk
result and reason list. - History, dashboard, and report download.

The frontend displays backend results. It must not independently
recalculate the risk score.

## 4. End-to-end processing sequence

1.  Frontend sends a multipart file upload to the backend.
2.  Backend validates the file, assigns a receipt ID, stores the
    original, and calculates SHA-256.
3.  Backend calculates a visual fingerprint (pHash) from the original
    image or a consistently rendered PDF page.
4.  Backend compares exact and visual fingerprints against stored
    receipts.
5.  Backend invokes the AI analysis function using the stored original
    or a working copy.
6.  AI module returns extracted fields, OCR metadata, and tampering
    indicators.
7.  Backend persists the extraction result.
8.  Backend performs transaction-level duplicate checks.
9.  Backend runs financial and required-field verification.
10. Backend combines available results into an explainable risk
    assessment.
11. Frontend displays the final response.
12. Backend exposes the saved analysis and report through the
    corresponding endpoints.

For long-running processing, the API may return a processing ID and
status. For a simple MVP, a synchronous request is acceptable if it
completes reliably within client/server timeouts.

## 5. AI-to-backend data contract

### 5.1 Field object

Each extracted scalar field should follow this shape:

``` json
{
  "value": "ABC Electronics",
  "confidence": 0.96,
  "status": "FOUND",
  "bbox": [20, 30, 300, 70],
  "source_text": "ABC Electronics"
}
```

Rules: - `value` may be `null` when not found. - `confidence` should be
between 0 and 1 when available; otherwise `null`. - `status` should be
`FOUND`, `MISSING`, or `LOW_CONFIDENCE`. - `bbox` should be
`[x1, y1, x2, y2]` in a documented coordinate system; use `null` if
unavailable. - `source_text` should preserve supporting OCR text when
available.

### 5.2 Proposed AI response

``` json
{
  "ocr": {
    "raw_text": "ABC Electronics\nInvoice INV102\n...",
    "engine": "PaddleOCR",
    "pages": [
      {
        "page": 1,
        "width": 800,
        "height": 1200
      }
    ]
  },
  "receipt": {
    "merchant": {
      "value": "ABC Electronics",
      "confidence": 0.96,
      "status": "FOUND",
      "bbox": [20, 30, 300, 70],
      "source_text": "ABC Electronics"
    },
    "invoice_number": {
      "value": "INV102",
      "confidence": 0.91,
      "status": "FOUND",
      "bbox": [20, 90, 200, 120],
      "source_text": "Invoice INV102"
    },
    "date": {
      "value": "2026-11-30",
      "confidence": 0.94,
      "status": "FOUND",
      "bbox": [20, 130, 200, 160],
      "source_text": "30/11/2026"
    },
    "items": [
      {
        "name": "Keyboard",
        "quantity": 1,
        "unit_price": 4000.0,
        "line_total": 4000.0,
        "confidence": 0.93,
        "bbox": [20, 200, 350, 240],
        "source_text": "Keyboard 1 4000.00 4000.00"
      }
    ],
    "subtotal": {
      "value": 4000.0,
      "confidence": 0.95,
      "status": "FOUND",
      "bbox": [20, 400, 300, 430],
      "source_text": "Subtotal 4000.00"
    },
    "tax": {
      "value": 720.0,
      "confidence": 0.95,
      "status": "FOUND",
      "bbox": [20, 440, 300, 470],
      "source_text": "Tax 720.00"
    },
    "total": {
      "value": 4720.0,
      "confidence": 0.98,
      "status": "FOUND",
      "bbox": [20, 480, 300, 520],
      "source_text": "TOTAL 4720.00"
    }
  },
  "tampering_analysis": {
    "status": "NOT_AVAILABLE",
    "indicators": [],
    "suspicious_regions": []
  },
  "errors": []
}
```

This is an example contract. The implementation may add fields, but
should not silently change agreed field names or types.

### 5.3 Tampering result shape

``` json
{
  "status": "REVIEW_REQUIRED",
  "indicators": [
    {
      "type": "LOCAL_TEXTURE_INCONSISTENCY",
      "description": "Possible local texture inconsistency",
      "confidence": 0.78
    }
  ],
  "suspicious_regions": [
    {
      "page": 1,
      "bbox": [120, 500, 400, 545],
      "reason": "Possible local visual inconsistency"
    }
  ]
}
```

Possible status values: `CLEAR`, `REVIEW_REQUIRED`, `NOT_AVAILABLE`,
`ERROR`.

A confidence value is an algorithm score unless the model has been
calibrated. Do not describe it as the probability that a receipt is
forged.

## 6. Backend duplicate detection contract

Duplicate detection belongs to the backend because the backend receives
the original file and can access stored historical files/fingerprints.

### 6.1 Exact duplicate

-   Compute SHA-256 from the original uploaded bytes.
-   Store the hexadecimal digest with the receipt record.
-   Compare it with prior records.
-   An exact digest match means the uploaded bytes are identical.

### 6.2 Visual duplicate candidate

-   Decode the uploaded image.
-   Normalize it consistently before pHash calculation.
-   For PDFs, define a consistent page-rendering resolution and compare
    page fingerprints.
-   Store pHash and algorithm/version metadata.
-   Compare hashes using Hamming distance.
-   Tune the threshold using genuine, transformed, and unrelated receipt
    samples.

A pHash match indicates visual similarity, not transaction identity.
Similar templates may match. Return a candidate for review rather than
treating it as definitive.

### 6.3 Transaction duplicate candidate

Recommended matching priority:

1.  Normalized merchant + invoice number, when both exist.
2.  Normalized merchant + date + total, when invoice number is absent.
3.  Optional fuzzy merchant matching only if implemented and tested.

Do not treat amount and date alone as a duplicate because unrelated
purchases can share them.

### 6.4 Proposed stored fingerprint fields

``` json
{
  "receipt_id": "RCP001",
  "file_hash_sha256": "hex_digest",
  "perceptual_hash": "phash_value",
  "phash_version": "implementation_version",
  "merchant_normalized": "abc electronics",
  "invoice_number_normalized": "INV102",
  "purchase_date": "2026-11-30",
  "total_amount": 4720.0
}
```

### 6.5 Proposed duplicate result

``` json
{
  "exact_file": {
    "status": "CLEAR",
    "matched_receipt_id": null
  },
  "visual_similarity": {
    "status": "POTENTIAL_MATCH",
    "matched_receipt_id": "RCP014",
    "hamming_distance": 6
  },
  "transaction": {
    "status": "CLEAR",
    "matched_receipt_id": null
  }
}
```

Use statuses consistently: `CLEAR`, `MATCH`, `POTENTIAL_MATCH`,
`NOT_CHECKED`, `ERROR`.

## 7. Financial verification contract

Each check should return a status and explanation, rather than only a
Boolean.

``` json
{
  "arithmetic": {
    "status": "MISMATCH",
    "message": "Printed grand total differs from the calculated amount",
    "expected": 3540.0,
    "observed": 4540.0,
    "difference": 1000.0
  },
  "required_fields": {
    "status": "INCOMPLETE",
    "missing_fields": ["invoice_number"]
  },
  "date": {
    "status": "PASS",
    "message": "Date is valid"
  }
}
```

Possible statuses: `PASS`, `MISMATCH`, `INCOMPLETE`, `NOT_ENOUGH_DATA`,
`NOT_CHECKED`, `ERROR`.

Only apply calculations when required values are present and
interpretable. Account for discounts, other charges, tax structures, and
rounding.

## 8. Final backend-to-frontend response

Primary endpoint:

`POST /api/receipts/analyze`

Request: - `multipart/form-data` - Field name: `file`

Proposed response:

``` json
{
  "receipt_id": "RCP001",
  "status": "COMPLETED",
  "receipt": {
    "merchant": "ABC Electronics",
    "invoice_number": "INV102",
    "date": "2026-11-30",
    "items": [
      {
        "name": "Keyboard",
        "quantity": 1,
        "unit_price": 4000.0,
        "line_total": 4000.0
      }
    ],
    "subtotal": 4000.0,
    "tax": 720.0,
    "total": 4720.0
  },
  "verification": {
    "arithmetic": {
      "status": "PASS",
      "message": "Calculated total matches printed total"
    },
    "duplicate": {
      "exact_file": {
        "status": "CLEAR",
        "matched_receipt_id": null
      },
      "visual_similarity": {
        "status": "CLEAR",
        "matched_receipt_id": null
      },
      "transaction": {
        "status": "CLEAR",
        "matched_receipt_id": null
      }
    },
    "required_fields": {
      "status": "PASS",
      "missing_fields": []
    },
    "date": {
      "status": "PASS"
    }
  },
  "tampering_analysis": {
    "status": "REVIEW_REQUIRED",
    "indicators": [],
    "suspicious_regions": []
  },
  "risk": {
    "score": 20,
    "level": "REVIEW_REQUIRED",
    "reasons": [
      "Potential visual inconsistency detected"
    ]
  },
  "recommendation": "Manual verification recommended"
}
```

This is a schema example, not a hardcoded result. If a module is
unavailable or a check cannot run, return `NOT_AVAILABLE` or
`NOT_CHECKED` with an explanation instead of inventing a pass.

### Additional endpoints

  Method   Endpoint                      Purpose
  -------- ----------------------------- ----------------------
  `GET`    `/api/receipts`               Receipt history
  `GET`    `/api/receipts/{id}`          One receipt analysis
  `GET`    `/api/dashboard/stats`        Dashboard statistics
  `GET`    `/api/receipts/{id}/report`   PDF report

## 9. Risk engine

The backend owns risk aggregation. The frontend only displays the score,
level, and reasons.

Illustrative starting weights:

  Signal                                Example points
  ----------------------------------- ----------------
  Arithmetic mismatch                              +25
  Exact duplicate                                  +40
  Potential visual duplicate                       +15
  Suspicious image indicator                       +20
  Low confidence on important field                +10
  Invalid date                                     +15
  Missing required field                            +5

Example bands: - 0--19: `LOW_RISK` - 20--49: `REVIEW_REQUIRED` -
50--100: `HIGH_RISK`

Cap at 100. These are illustrative prototype rules, not validated
fraud-risk weights. Avoid double-counting correlated signals. A missing
field or low OCR confidence should prompt review, not automatically
imply fraud.

## 10. Error handling

The API should return clear errors for: - Unsupported file type - File
exceeds configured size limit - Empty or corrupted file - OCR failure -
Unsupported PDF rendering - AI module unavailable - Database failure -
Report generation failure

Do not return stack traces, secrets, or local filesystem paths to the
browser.

## 11. Integration rules

1.  Freeze field names and data types before parallel development.
2.  Keep the original upload available to backend duplicate detection
    and image analysis.
3.  AI module must not overwrite the original file.
4.  Frontend must use mock API data until backend is ready.
5.  Backend must expose one agreed response shape.
6.  Risk scoring must happen only in the backend.
7.  Every uncertain or unavailable result must have an explicit status.
8.  Use a shared `.env.example`; never commit real `.env` files or API
    keys.
9.  Pin important dependency versions once the environment is stable.
10. Merge and test small changes frequently.

## 12. Acceptance tests

  -----------------------------------------------------------------------
  Test                                Expected behavior
  ----------------------------------- -----------------------------------
  Clear genuine receipt               Extract fields and return available
                                      checks

  Altered printed total               Arithmetic mismatch where values
                                      are extractable

  Same file uploaded twice            Exact duplicate match

  Resized/recompressed same receipt   Potential visual match if within
                                      evaluated threshold

  Missing invoice number              Field marked missing; no fabricated
                                      value

  Blurry receipt                      Low confidence or processing
                                      warning

  Edited image region                 Experimental indicator may flag it;
                                      no guarantee

  Unknown merchant layout             Best-effort extraction; uncertain
                                      fields marked

  Corrupt/unsupported file            Clear error response

  Multi-page PDF                      Process pages consistently if PDF
                                      support is enabled
  -----------------------------------------------------------------------

## 13. Definition of done

The MVP is ready for demonstration when: - A user can upload a supported
receipt. - Backend stores the original and assigns a receipt ID. - OCR
returns structured data or explicit extraction failures. - Financial
checks run when enough data exists. - Exact duplicate checking works. -
Visual duplicate checking has been tested on transformed samples, or is
clearly marked unavailable. - Transaction matching works on supported
fields. - Risk result includes understandable reasons. - Frontend
displays returned results. - The team can demonstrate normal,
inconsistent, duplicate, and low-quality receipt cases. - The team can
explain the limitations honestly.
