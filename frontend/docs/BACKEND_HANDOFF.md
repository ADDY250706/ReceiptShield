# ReceiptShield Backend Integration & Security Handoff

This document describes what the frontend expects from `/backend` to run end-to-end securely. As of this handoff, `/backend/*` and `/ai_engine/*` in the repository are 0-byte placeholder files.

## 1. Authentication (Firebase ID Token Verification)

- Verify a Firebase ID token using `firebase-admin` (`firebase_admin.auth.verify_id_token`) on **every** `/api/*` route (`Authorization: Bearer <id_token>`).
- Return HTTP `401 Unauthorized` when the token is missing, malformed, expired, or revoked. The frontend automatically signs out and redirects to `/login` on `401`.
- Store the authenticated user's `uid` on every receipt record at upload time.
- Scope all queries (`GET /api/receipts`, `GET /api/receipts/{id}`, `GET /api/dashboard/stats`, `GET /api/receipts/{id}/file`, `GET /api/receipts/{id}/report`) strictly to `uid == current_user.uid`. Return `404` or `403` if a user requests another user's receipt.
- Note: Mock/demo login has been removed from the frontend; every API request requires a signed-in Firebase user token.

## 2. CORS Configuration

Configure strict CORS allowlisting in FastAPI (`CORSMiddleware`):
- Allowed origins: explicit list only (e.g. `http://localhost:5173` for local dev and the deployed frontend origin). Do **not** use `allow_origins=["*"]` with credentials/auth.
- Allowed methods: `GET`, `POST`, `OPTIONS`.
- Allowed headers: `Authorization`, `Content-Type`.

## 3. Upload Security & Rate Limiting

- Re-validate uploaded files server-side regardless of client checks:
  - Extension allowlist: `.jpg`, `.jpeg`, `.png`, `.pdf`
  - MIME / magic-byte inspection (JPEG `FF D8 FF`, PNG `89 50 4E 47`, PDF `25 50 44 46`)
  - Max file size matching configured limit (default `10 MB`; return `413` if exceeded)
  - Reject empty (`0` bytes) or unreadable files with HTTP `400` or `422`.
- Apply rate limiting on `POST /api/receipts/analyze` and report generation endpoints (e.g. per `uid` / IP).
- Store uploads outside web-served directories using generated `receipt_id` filenames rather than user-supplied filenames.
- Never return stack traces, internal exception details, or local filesystem paths in JSON error responses. Return concise user-safe `detail` strings.

## 4. Required Endpoints

| Method | Endpoint | Purpose | Notes |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/receipts/analyze` | Upload and analyze receipt | `multipart/form-data`, field name `"file"`. Returns Section 8 JSON shape. |
| `GET` | `/api/receipts` | List current user's receipts | Return array (or `{ receipts: [...] }`) ordered newest-first. |
| `GET` | `/api/receipts/{id}` | Get one receipt analysis | Return Section 8 JSON shape scoped to `uid`. |
| `GET` | `/api/dashboard/stats` | Get dashboard counts | Return `{ checked, low_risk, needs_review, high_risk }` scoped to `uid`. |
| `GET` | `/api/receipts/{id}/file` | Serve original image / PDF page | Required by frontend preview. Support `?page=<n>` if multi-page PDF pages are rendered as images, or return the original image/PDF with accurate `Content-Type`. |
| `GET` | `/api/receipts/{id}/report` | Download PDF audit report | Return `application/pdf` bytes scoped to `uid`. |

### Frontend Fallback for `/api/dashboard/stats`

If `GET /api/dashboard/stats` is missing or returns an error while `GET /api/receipts` succeeds, the frontend counts `LOW_RISK`, `REVIEW_REQUIRED`, and `HIGH_RISK` statuses directly from the returned receipts list so the summary cards and charts still render. The frontend **never** computes or modifies risk scores.

## 5. Required Response Additions Beyond Section 8 Example

To render overlays and extraction states accurately, include these fields from Section 5 alongside Section 8:

1. **Page dimensions (`ocr.pages`)**:
   ```json
   "ocr": {
     "pages": [
       { "page": 1, "width": 800, "height": 1120 }
     ]
   }
   ```
   The frontend uses `width` and `height` of the matching `page` to scale `tampering_analysis.suspicious_regions[].bbox` (`[x1, y1, x2, y2]`) proportionally onto the displayed receipt image.

2. **Per-field extraction status**:
   Each field under `receipt` (`merchant`, `invoice_number`, `date`, `subtotal`, `tax`, `total`) may be returned either as a Section 5.1 object:
   ```json
   {
     "value": null,
     "confidence": null,
     "status": "MISSING"
   }
   ```
   (`status`: `"FOUND"`, `"MISSING"`, or `"LOW_CONFIDENCE"`), or as a scalar alongside `verification.required_fields.missing_fields`. Returning Section 5.1 objects enables the frontend to show `"Low confidence"` badges accurately.
