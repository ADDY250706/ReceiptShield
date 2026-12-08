# Backend Requests & Implemented Status

### Previously Requested (Now Implemented)
- Duplicate resolution contract (`receipt.duplicate`), `POST /api/receipts/{id}/duplicate-decision`, `POST /api/receipts/{id}/duplicate-decision/undo`, and `409` duplicate guard on approval.
- Date contract (`receipt_date`, `receipt_date_valid`, `raw_receipt_date`, `checked_at`, `reviewed_at`, `reviewed_by`).
- Dashboard period analytics (`GET /api/stats?from=&to=&compare=true`, `GET /api/stats/timeseries`, `GET /api/stats/flag-reasons`).
- Receipts worklist server-side filtering, paging (`GET /api/receipts?...&page=&page_size=`), CSV export (`GET /api/receipts/export`), and bulk decisions (`POST /api/receipts/bulk-decision`).

---

### Remaining Optional / Unavailable Backend Endpoints

#### `DELETE /api/receipts/{receipt_id}`
- **Status:** Not available yet on backend.
- **Used by:** Receipts table row menu ("Delete" action).
- **Current behavior:** Row menu provides **View details**, **Open original** (for duplicates), and **Restore auto decision** (via existing `POST /api/receipts/{receipt_id}/decision/undo` for human-reviewed receipts), while permanent deletion is omitted until `DELETE /api/receipts/{receipt_id}` exists.
