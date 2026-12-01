# ReceiptShield Frontend Specification Coverage

Source of truth: [PROJECT_SPEC.md](../../PROJECT_SPEC.md) and [README.md](../../README.md).

## Frontend-Owned Requirements

| Source | Requirement | Status | Implementing File(s) |
| :--- | :--- | :--- | :--- |
| Spec §2 (P0) | Accept JPG, JPEG, PNG, and PDF uploads; client-side validation (type, MIME, size, signature bytes) | Done | `src/services/api.js`, `src/pages/UploadPage.jsx` |
| Spec §2 (P0) | Display extracted merchant, date, invoice number, items, subtotal, tax, and total | Done | `src/pages/ResultPage.jsx`, `src/utils/formatters.js` |
| Spec §2 (P0) | Explicit missing (`"Not found"`) and low-confidence (`"Low confidence"`) field states; never guess values | Done | `src/pages/ResultPage.jsx`, `src/utils/formatters.js` |
| Spec §2 (P0) | Display financial verification checks (arithmetic, required fields, date) | Done | `src/pages/ResultPage.jsx`, `src/utils/statusMappings.js` |
| Spec §2 (P0) | Display duplicate checks separately (exact file, visual similarity, transaction) with matched ID links | Done | `src/pages/ResultPage.jsx`, `src/utils/statusMappings.js` |
| Spec §2 (P0) | Explainable rule-based risk score, level pill, reasons list, and recommendation | Done | `src/pages/ResultPage.jsx`, `src/components/RiskScoreRing.jsx` |
| Spec §2 (P0) | Graceful handling of unsupported, empty, or corrupted files | Done | `src/services/api.js`, `src/pages/UploadPage.jsx`, `src/components/ErrorBanner.jsx` |
| Spec §2 (P1) | Experimental tampering indicators (`description`, `Score` label) and status | Done | `src/pages/ResultPage.jsx` |
| Spec §2 (P1) | Receipt image preview with scaled suspicious-region overlays (`bbox`, page `width`/`height`) and multi-page selector | Done | `src/components/ReceiptPreview.jsx`, `src/services/api.js` |
| Spec §2 (P1) | Receipt history dashboard and summary counts (with charts, search, filter, sort, pagination) | Done | `src/pages/DashboardPage.jsx`, `src/components/DashboardCharts.jsx` |
| Spec §2 (P1) | Downloadable audit report fetched via authenticated blob URL | Done | `src/services/api.js`, `src/pages/ResultPage.jsx` |
| Spec §3 (Member 3) | Frontend never independently calculates or modifies risk scores | Done | `src/pages/ResultPage.jsx`, `src/pages/DashboardPage.jsx` |
| Spec §5.1 / §5.2 | Handle `FOUND`, `MISSING`, `LOW_CONFIDENCE` field objects and `ocr.pages` dimensions cleanly | Done | `src/utils/formatters.js`, `src/components/ReceiptPreview.jsx` |
| Spec §5.3 | Tampering status (`CLEAR`, `REVIEW_REQUIRED`, `NOT_AVAILABLE`, `ERROR`); label confidence as `Score`, never fraud probability | Done | `src/pages/ResultPage.jsx`, `src/utils/statusMappings.js` |
| Spec §6.5 | Duplicate statuses (`CLEAR`, `MATCH`, `POTENTIAL_MATCH`, `NOT_CHECKED`, `ERROR`) rendered per check | Done | `src/pages/ResultPage.jsx`, `src/utils/statusMappings.js` |
| Spec §7 | Financial check statuses (`PASS`, `MISMATCH`, `INCOMPLETE`, `NOT_ENOUGH_DATA`, `NOT_CHECKED`, `ERROR`) | Done | `src/utils/statusMappings.js`, `src/pages/ResultPage.jsx` |
| Spec §8 | Exact API contract calls (`POST /api/receipts/analyze` field `file`, `GET /api/receipts`, `GET /api/receipts/{id}`, `GET /api/dashboard/stats`, `GET /api/receipts/{id}/report`, `GET /api/receipts/{id}/file`) | Done | `src/services/api.js` |
| Spec §10 | Friendly sanitized error messages for invalid files, OCR/analysis failures, service unavailable, report failures; no stack traces or file paths | Done | `src/services/api.js`, `src/components/ErrorBanner.jsx` |
| Spec §11 | Configurable `VITE_API_BASE_URL` via `.env.example`, `.env` gitignored, no hardcoded/mock data | Done | `frontend/.env.example`, `frontend/.gitignore`, `src/services/api.js` |
| Spec §12 / README | Support all upload/processing lifecycle states (`UPLOADED`, `PROCESSING`, `COMPLETED`, `FAILED`) and empty/not-found states | Done | `src/pages/UploadPage.jsx`, `src/pages/ResultPage.jsx`, `src/pages/DashboardPage.jsx` |
| README (Responsible Use) | Human-in-the-loop disclaimer (`"Automated review. A person should confirm flagged receipts."`), no raw receipt logs or leaked secrets | Done | `src/pages/ResultPage.jsx`, `src/services/api.js` |

## Backend & AI Engine Dependencies (Owned by Other Teammates)

- `backend/` (`main.py`, `upload.py`, `verification.py`, `duplicate_detector.py`, `risk_engine.py`, `report_generator.py`, `database.py`, `models.py`, `requirements.txt`) and `ai_engine/` files are currently 0-byte placeholders in the repository.
- See [BACKEND_HANDOFF.md](./BACKEND_HANDOFF.md) for the exact auth, CORS, security, and endpoint contract required by the frontend.
