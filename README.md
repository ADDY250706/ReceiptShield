# ReceiptShield

**AI-Powered Receipt Authenticity & Expense Verification System**

ReceiptShield is a receipt-analysis prototype that combines OCR-based
information extraction, rule-based financial verification, duplicate
detection, and experimental image-tampering indicators to produce an
explainable review result.

> **Status:** Hackathon prototype / MVP\
> ReceiptShield is a decision-support tool, not a definitive fraud
> detector. A flagged receipt requires human review. OCR errors and
> visual anomalies can also occur on genuine receipts.

## Problem Statement

Manual receipt verification is time-consuming and can miss arithmetic
inconsistencies, repeated submissions, missing information, and possible
image manipulation. OCR can extract text, but extraction alone does not
establish whether a receipt is internally consistent or trustworthy.

ReceiptShield brings these checks together in one workflow and explains
why a receipt may need further review.

## Proposed Solution

A user uploads a receipt image or PDF. ReceiptShield:

1.  Validates and stores the uploaded file.
2.  Extracts text and receipt fields using OCR.
3.  Checks financial calculations and required fields.
4.  Searches for exact, visually similar, and transaction-level
    duplicates.
5.  Runs experimental image-tampering analysis.
6.  Combines results into an explainable risk assessment.
7.  Presents findings and an audit report.

## Core Features

### 1. Receipt upload and document handling

-   Accept JPG, JPEG, PNG, and PDF files.
-   Validate file type, MIME type, and configured file-size limits.
-   Generate a unique receipt ID and preserve the original upload.
-   Convert PDF pages to images for OCR where PDF support is enabled.
-   Handle unsupported, empty, or corrupted files gracefully.
-   Calculate a SHA-256 hash for exact-file duplicate checks.
-   Track processing states such as `UPLOADED`, `PROCESSING`,
    `COMPLETED`, and `FAILED`.

### 2. OCR and structured information extraction

The planned OCR engine is PaddleOCR. It should extract recognized text,
bounding boxes, and confidence values.

Target fields include: - Merchant name and available contact/address
details - Invoice or receipt number - Purchase date and time - Item
descriptions, quantities, unit prices, and line totals - Subtotal,
discount, tax, and grand total - Available payment and tax information,
such as GSTIN

Each extracted field should preserve its value, confidence, source text
or bounding box where available, and extraction status. Missing or
uncertain information must be represented explicitly rather than
guessed.

### 3. Financial and logical verification

-   Quantity × unit price versus line total
-   Sum of item totals versus subtotal
-   Discount and tax calculations when enough information is available
-   Printed grand total versus calculated total
-   Missing or low-confidence required fields
-   Invalid or inconsistent date values

Receipt formats and tax structures vary. Apply a check only when enough
information is available, and make rounding tolerance configurable.

### 4. Duplicate detection

  -----------------------------------------------------------------------
  Type                    Method                  Input
  ----------------------- ----------------------- -----------------------
  Exact-file duplicate    SHA-256 hash comparison Original uploaded file

  Visual duplicate        Perceptual hash (pHash) Original uploaded image
  candidate               and Hamming distance    

  Transaction duplicate   Merchant, invoice       Extracted receipt data
  candidate               number, date, and       
                          amount comparison       
  -----------------------------------------------------------------------

A visual similarity match is a **potential duplicate**, not proof that
two submissions represent the same transaction. Similar receipt layouts
can produce similar fingerprints. Thresholds must be evaluated on
representative test images.

### 5. Experimental tampering analysis

The image-analysis prototype may examine: - Local texture or noise
inconsistencies - Unusual edges or boundaries - Repeated/copy-move-like
regions - Text alignment or size inconsistencies - Suspicious regions
around important numerical fields

The module should return indicator descriptions and image coordinates
when available. These techniques are not conclusive proof of forgery;
compression, lighting, shadows, printing differences, and camera capture
can also create anomalies.

### 6. Explainable risk assessment

A backend rule engine combines available verification results and
returns a risk score for prioritizing review, a risk category,
contributing reasons, and a recommended next action.

The score is a prototype rule-based prioritization value. It is **not a
calibrated probability of fraud**.

### 7. Dashboard, history, and audit report

The interface is intended to display: - Upload and processing status -
Extracted receipt information - Financial and duplicate-check results -
Original receipt preview and suspicious-region overlays - Risk score,
category, and explanations - Receipt history and dashboard summaries - A
downloadable audit report

## System Workflow

``` mermaid
flowchart TD
    A[Upload receipt image or PDF] --> B[Backend file validation]
    B --> C[Preserve original and calculate SHA-256]
    C --> D[Image / PDF preparation]
    D --> E[OCR and receipt parsing]
    C --> F[pHash visual fingerprint]
    E --> G[Structured receipt data]
    G --> H[Financial verification]
    G --> I[Transaction duplicate check]
    F --> J[Visual duplicate comparison]
    E --> K[Experimental tampering analysis]
    H --> L[Explainable risk engine]
    I --> L
    J --> L
    K --> L
    L --> M[Dashboard and audit report]
```

## Technology Stack

  Layer                    Planned technology
  ------------------------ --------------------------------
  Frontend                 React, Tailwind CSS
  Backend API              Python, FastAPI
  OCR                      PaddleOCR
  Image processing         OpenCV
  Data storage             Supabase Postgres (direct connection, RLS enabled) & Supabase Storage (private bucket)
  Authentication           Firebase Authentication
  Data validation          Python / Pydantic
  Duplicate fingerprints   SHA-256, perceptual hashing
  ML utilities             scikit-learn where appropriate
  Reports                  In-memory PDF generation (`reportlab`), short-lived signed URLs

Update this table to reflect the actual implementation and versions
selected by the team.

## Architecture

The project is divided into three independently developed parts:

-   **Frontend:** upload experience, result visualization, history, and
    report download.
-   **Backend:** API, file handling, persistence, duplicate detection,
    financial checks, risk aggregation, and report delivery.
-   **AI engine:** image preprocessing, OCR, receipt parsing, and
    experimental tampering indicators.

The backend receives the original uploaded file directly. It can
therefore calculate SHA-256 and pHash itself; it does not need the OCR
module to send image data inside its JSON response. The AI engine
separately returns structured extracted data and image-analysis results.

## Project Structure

Intended structure; update it to match the actual repository as
implementation evolves.

``` text
ReceiptShield/
├── backend/
│   ├── main.py
│   ├── config.py
│   ├── auth.py
│   ├── database.py
│   ├── storage.py
│   ├── models.py
│   ├── upload.py
│   ├── verification.py
│   ├── duplicate_detector.py
│   ├── risk_engine.py
│   ├── report_generator.py
│   ├── migrations/
│   │   └── 001_init.sql
│   ├── scripts/
│   │   └── migrate_local_to_supabase.py
│   └── requirements.txt
├── ai_engine/
│   ├── image_preprocessing.py
│   ├── ocr_engine.py
│   ├── receipt_parser.py
│   ├── tampering_detector.py
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   ├── services/
│   │   └── App.jsx
│   └── package.json
├── scripts/
│   └── test_all.sh
├── docs/
│   └── regression-checklist.md
├── README.md
└── PROJECT_SPEC.md
```

Do not commit private receipts, credentials, local databases, virtual
environments, or large generated files. Add suitable entries to
`.gitignore`.

## API Overview

Proposed endpoints:

  Method   Endpoint                      Purpose
  -------- ----------------------------- -------------------------------
  `POST`   `/api/receipts/analyze`       Upload and analyze a receipt
  `GET`    `/api/receipts`               Retrieve receipt history
  `GET`    `/api/receipts/{id}`          Retrieve one analysis
  `GET`    `/api/dashboard/stats`        Retrieve dashboard statistics
  `GET`    `/api/receipts/{id}/report`   Download an audit report

Maintain request and response schemas consistently between backend and
frontend. See [`PROJECT_SPEC.md`](PROJECT_SPEC.md) for the proposed
integration contract.

## Duplicate Detection

Duplicate detection is performed by the backend because it receives and
stores the original upload:

1.  **Exact-file matching:** calculate SHA-256 from the original file
    bytes and compare with stored hashes.
2.  **Visual-similarity matching:** calculate pHash from a decoded image
    and compare fingerprints using Hamming distance. For PDFs, define a
    consistent page-rendering strategy before hashing.
3.  **Transaction matching:** compare normalized merchant name and
    invoice number first. If the invoice number is unavailable, a
    combination of merchant, date, and total can identify a candidate.

Store the match type, matched receipt ID, comparison result, and
threshold used. Do not automatically reject a receipt based only on
visual similarity.

## Risk Assessment

Possible signals include arithmetic mismatch, exact or potential
duplicate, missing required fields, low OCR confidence on important
fields, invalid date, and experimental image-tampering indicators.

The backend should return the reasons behind the score. Avoid presenting
the score as a percentage chance that a receipt is fraudulent.

## Setup and Run

These are starting-point commands. Adjust them when dependency files and
application entry points are finalized.

### Prerequisites

-   Python 3.10 or later (use the version selected by the team)
-   Node.js and npm
-   Git

### Clone the repository

``` bash
git clone <YOUR_GITHUB_REPOSITORY_URL>
cd ReceiptShield
```

### Backend

``` bash
cd backend
python -m venv .venv
```

Activate the environment:

**Windows PowerShell**

``` powershell
.venv\Scripts\Activate.ps1
```

**macOS / Linux**

``` bash
source .venv/bin/activate
```

Install dependencies and start the API from the repository root:

``` bash
pip install -r backend/requirements.txt
uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Configure root `.env` using `.env.example` before running:
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL` (`sslmode=require`), `SUPABASE_BUCKET` (default `receipts`), `TRASH_RETENTION_DAYS` (default `30`), optional `SIGNED_URL_TTL_SECONDS` (default `300`), and optional `MIGRATION_OWNER_UID` (for legacy migration when an explicit single owner UID is supplied).
- Apply `backend/migrations/001_init.sql` to Supabase Postgres before first run (or let `database.initialize_db()` apply it idempotently).
- Back up local SQLite/files first, run `MIGRATION_DRY_RUN=1 python backend/scripts/migrate_local_to_supabase.py`, review the report, then run without dry-run.

#### Soft Delete, Storage & Audit Retention
- **Private Storage:** Original receipt bytes are stored unchanged at `originals/{firebase_uid}/{receipt_id}.{ext}` in a private Supabase bucket and served only via short-lived signed URLs after Firebase token & `owner_uid` verification. OCR uses transient temp files deleted in a `finally` block; PDF reports are generated in memory.
- **30-Day Recoverable Delete:** `DELETE /api/receipts/{id}` sets `deleted_at`, `deleted_by`, and `purge_after` (`TRASH_RETENTION_DAYS`). Active endpoints exclude trashed receipts; duplicates still match trashed receipts (`matched_receipt_deleted=true`). `POST /api/receipts/{id}/restore` restores while in trash; `DELETE /api/receipts/{id}/permanent` removes the storage object first and only deletes the Postgres row if storage removal succeeds. A single-instance daily `APScheduler` job (plus app startup and `status=deleted` queries) runs `purge_expired()`.
- **Append-Only Audit Log & Retention:** `audit_log` has no foreign key to `receipts` and is protected by Postgres trigger `trg_audit_log_append_only` (`BEFORE UPDATE OR DELETE` raises an exception), so `UPLOADED`, `DECISION_AUTO`, `DECISION_MANUAL`, `REOPENED`, `DELETED`, `RESTORED`, `PURGED`, `PERMANENTLY_DELETED`, and `IMPORTED` events survive receipt purge. Audit entries store metadata and reason codes only (no raw receipt images, OCR text, bank/card digits, or GSTINs); retain entries per your organization's financial compliance window (typically 1-7 years) and prune only via privileged database maintenance outside the application API.

### Frontend

Open a second terminal:

``` bash
cd frontend
npm install
npm run dev
```

Configure the frontend API base URL using an environment variable rather
than hardcoding a developer's local address. Document required variables
in `frontend/.env.example`.

## Team Responsibilities

  -----------------------------------------------------------------------
  Area                                Responsibility
  ----------------------------------- -----------------------------------
  AI / ML                             Image preprocessing, OCR,
                                      structured field extraction,
                                      confidence values, experimental
                                      tampering indicators

  Backend                             Upload and storage, API, database,
                                      SHA-256, pHash, transaction
                                      duplicate checks, financial
                                      verification, risk engine, history,
                                      report generation

  Frontend                            Upload UI, analysis results,
                                      receipt preview, suspicious-region
                                      overlays, dashboard, history,
                                      report download
  -----------------------------------------------------------------------

### Integration principles

-   Agree on JSON field names and API response schemas before
    integration.
-   Keep module interfaces stable; communicate schema changes to all
    team members.
-   Use mock responses so frontend and backend can work independently.
-   Keep duplicate detection in the backend, which has access to the
    original upload.
-   Keep risk calculation in the backend; the frontend displays the
    returned result.
-   Use `null` and explicit statuses for missing or uncertain fields.
-   Test the complete upload-to-report workflow before adding optional
    features.

## Testing Scenarios

At minimum, test: 1. A clear, ordinary receipt. 2. A receipt with a
deliberately changed printed total. 3. The exact same file uploaded
twice. 4. The same receipt resized or recompressed. 5. A receipt with a
missing invoice number. 6. A blurry, tilted, or low-resolution receipt.
7. A receipt containing a manually altered region. 8. A receipt from an
unfamiliar merchant. 9. An unsupported or corrupted file. 10. A
multi-page PDF, if multi-page support is implemented.

Use synthetic or otherwise authorized test receipts. Do not upload
private customer or financial information into a public repository.

## Limitations

-   OCR quality depends on image clarity, language, layout, and print
    quality.
-   Receipt layouts and tax calculations vary; not every receipt
    supports every check.
-   pHash identifies visual similarity but cannot establish that two
    receipts represent the same transaction.
-   Visual tampering indicators can produce false positives and false
    negatives.
-   A receipt from an unfamiliar merchant may still be genuine.
-   The risk score is a rule-based review aid, not a validated fraud
    probability.
-   External verification of merchants, invoices, GST registrations, or
    payment transactions is outside the initial prototype unless
    explicitly implemented.

## Future Scope

-   Broader multilingual OCR support.
-   Improved line-item extraction across diverse receipt layouts.
-   Evaluation and calibration of tampering-detection models on larger,
    representative datasets.
-   Merchant and tax identifier verification through authorized sources.
-   Configurable organization-specific expense policies.
-   Authentication, role-based access, and secure deployment.
-   More comprehensive audit trails and integrations with
    expense-management systems.

## Responsible Use

ReceiptShield should support human review rather than make irreversible
financial decisions automatically. Store receipt images securely,
restrict access, and avoid exposing personal or payment information in
logs, screenshots, test fixtures, or public repositories.

## License

Add the license selected by the project team before publishing or
distributing the repository.
