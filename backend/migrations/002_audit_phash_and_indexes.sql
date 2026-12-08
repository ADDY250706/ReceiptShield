-- Migration 002: Perceptual hash retention on audit_log + query/duplicate performance indexes
-- Safe & idempotent: does not alter or delete existing audit_log or receipts rows.

BEGIN;

ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS perceptual_hash TEXT;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS perceptual_hash_algo TEXT;

-- Duplicate & upload-lookup indexes on receipts
CREATE INDEX IF NOT EXISTS idx_receipts_owner_visual_dhash
    ON receipts (owner_uid, visual_dhash)
    WHERE visual_dhash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_receipts_owner_tx_lookup
    ON receipts (owner_uid, LOWER(TRIM(merchant)), LOWER(TRIM(receipt_number)), receipt_date);

CREATE INDEX IF NOT EXISTS idx_receipts_deleted_at
    ON receipts (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Audit log lookup indexes for purged/deleted hash matching & Activity log UI
CREATE INDEX IF NOT EXISTS idx_audit_log_owner_sha256
    ON audit_log (owner_uid, file_hash_sha256)
    WHERE file_hash_sha256 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_audit_log_owner_phash
    ON audit_log (owner_uid, perceptual_hash)
    WHERE perceptual_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_audit_log_owner_receipt_created
    ON audit_log (owner_uid, receipt_id, created_at DESC, id DESC);

COMMIT;
