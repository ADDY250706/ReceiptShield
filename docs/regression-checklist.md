# ReceiptShield Regression Checklist

Run the automated test harness before every merge:
```bash
./scripts/test_all.sh
```

And check every functional area below in local smoke verification (`http://127.0.0.1:8000` + `http://localhost:5173`):

## 1. Automated Gate (`scripts/test_all.sh` & `npm run test:all`)
- [ ] All `backend/tests/test_*.py` pass against an isolated temporary `SQLITE_DB_PATH` (real `storage/receiptshield.db` untouched).
- [ ] `tests/test_fixtures_smoke.py` passes across all fixtures in `tests/fixtures/` (`clean_inr.json`, `clean_usd.json`, `garam_dharam_discount_two_taxes.json`, `duplicate_pair.json`, `partial_date.json`, `sample_receipt.pdf`, `sample_receipt.png`).
- [ ] `ai_engine/test_receipt_parser.py` passes.
- [ ] `frontend` `npm run test:all` (`node --test src/utils/*.test.mjs`, `npm run lint`, `npm run build`) passes cleanly with 0 warnings/errors.

## 2. Core Smoke Flow
- [ ] `GET /health` returns `{"status":"healthy"}` and `/docs` loads.
- [ ] Login / Sign-up screen (`/login`) authenticates cleanly with a test account and redirects into the app.
- [ ] Clean receipt upload (`/upload`) completes staged SSE progress cleanly and lands on result/passed state.
- [ ] Duplicate upload (`exact_file`, `transaction`, or `visual_similarity`) is flagged/rejected appropriately and blocks accidental approval while `unresolved` (`409`).
- [ ] Open a **Needs review** receipt: verify **Approve**, **Reject**, **Reopen**/**Undo**, and **Confirm currency** (on an ambiguous `$` receipt).
- [ ] Delete flow works from row 3-dots menu, bulk selection bar (`Approve` / `Reject` / `Delete`), Quick Preview drawer, mobile cards, and Detail page header — and removed receipts vanish from Dashboard counts, Receipts table, and files.
- [ ] Backend restart (`uvicorn`) preserves all non-deleted receipts and decisions across restarts.

## 3. Regression Feature Checks
- [ ] **Currency preservation**: INR (`₹`), USD (`$`), EUR (`€`), JPY (`¥`), etc. keep distinct totals without cross-currency summing on Dashboard or mixed-currency mismatches on line items; ambiguous `$` routes for currency confirmation rather than silently assuming USD.
- [ ] **Totals check with discount and multiple taxes**: Receipts like `GARAM DHARAM` (`subtotal - discount + CGST + SGST + round_off = total`) verify as `PASS` using Decimal / minor-unit math.
- [ ] **Duplicate detection**: SHA-256 exact file, 64-bit visual dHash, and normalized currency-aware transaction duplicate checks trigger correctly, and `duplicate_dismissals` excludes dismissed pairs.
- [ ] **Review & decision flow**: Auto decisions (`passed`, `needs_review`, `rejected`), human overrides (requiring note where policy demands), spot checks, and undo/reopen transitions persist accurately.
- [ ] **Date display**: Valid ISO `receipt_date` renders without timezone shifting; `partial_date` fragments (e.g., `02/17`) are marked incomplete/needs-review rather than misread as full dates; `checked_at` displays local date/time cleanly.
- [ ] **Flagged-area overlay**: Tampering bounding boxes scale proportionally against `analyzed_width` / `analyzed_height` with `object-contain` letterboxing accounted for in `ReceiptPreview`.
- [ ] **Dark mode & responsive layout**: Toggle light and dark theme across Dashboard, Upload, Receipts, Flagged, Reports, and Result Detail at desktop (`1280×800`) and mobile width (`390×844`) with 0 console errors and no clipped menus/overflow.
