-- ReceiptShield PostgreSQL Schema & Security Policies (Supabase)
-- Apply via psql, Supabase SQL Editor, or backend migration runner.

BEGIN;

CREATE TABLE IF NOT EXISTS receipts (
    receipt_id TEXT PRIMARY KEY,
    owner_uid TEXT NOT NULL,
    user_id TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    stored_filename TEXT NOT NULL,
    file_type TEXT NOT NULL,
    file_size BIGINT NOT NULL,
    sha256 TEXT NOT NULL,
    merchant TEXT,
    receipt_number TEXT,
    receipt_date TEXT,
    currency TEXT,
    currency_symbol TEXT,
    currency_confidence TEXT,
    currency_needs_review BOOLEAN NOT NULL DEFAULT FALSE,
    detected_currency TEXT,
    detected_currency_symbol TEXT,
    currency_confirmed_by TEXT,
    currency_confirmed_at TIMESTAMPTZ,
    total DOUBLE PRECISION,
    total_minor_units BIGINT,
    review_status TEXT,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    duplicate_status TEXT,
    duplicate_decision TEXT,
    duplicate_of TEXT,
    duplicate_note TEXT,
    duplicate_decided_by TEXT,
    duplicate_decided_at TIMESTAMPTZ,
    duplicate_snapshot_json TEXT,
    system_decision TEXT,
    final_decision TEXT,
    decision_source TEXT,
    decision_reasons_json TEXT,
    decided_by TEXT,
    decided_at TIMESTAMPTZ,
    rules_version TEXT,
    spot_check BOOLEAN NOT NULL DEFAULT FALSE,
    decision_note TEXT,
    decision_snapshot_json TEXT,
    payout_status TEXT,
    paid_by TEXT,
    paid_at TIMESTAMPTZ,
    checked_at TIMESTAMPTZ,
    visual_dhash TEXT,
    status TEXT NOT NULL DEFAULT 'PROCESSING',
    result_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ,
    deleted_by TEXT,
    purge_after TIMESTAMPTZ,
    file_missing BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE receipts ADD COLUMN IF NOT EXISTS owner_uid TEXT;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS deleted_by TEXT;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS file_missing BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_receipts_owner_created
    ON receipts (owner_uid, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipts_owner_sha256
    ON receipts (owner_uid, sha256);

CREATE INDEX IF NOT EXISTS idx_receipts_owner_active
    ON receipts (owner_uid, deleted_at, checked_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipts_purge_after
    ON receipts (purge_after)
    WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS duplicate_dismissals (
    owner_uid TEXT NOT NULL,
    user_id TEXT NOT NULL,
    receipt_id TEXT NOT NULL,
    matched_receipt_id TEXT NOT NULL,
    note TEXT,
    decided_by TEXT,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_uid, receipt_id, matched_receipt_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
    id BIGSERIAL PRIMARY KEY,
    receipt_id TEXT NOT NULL,
    owner_uid TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL CHECK (
        action IN (
            'UPLOADED',
            'DECISION_AUTO',
            'DECISION_MANUAL',
            'REOPENED',
            'DELETED',
            'RESTORED',
            'PURGED',
            'PERMANENTLY_DELETED',
            'IMPORTED'
        )
    ),
    decision TEXT CHECK (
        decision IS NULL OR decision IN ('PASSED', 'NEEDS_REVIEW', 'REJECTED')
    ),
    decision_source TEXT CHECK (
        decision_source IS NULL OR decision_source IN ('AUTO', 'MANUAL')
    ),
    risk_score INTEGER,
    amount DOUBLE PRECISION,
    currency TEXT,
    merchant_name TEXT,
    file_hash_sha256 TEXT,
    reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_owner_created
    ON audit_log (owner_uid, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_log_receipt_created
    ON audit_log (receipt_id, created_at DESC);

-- Append-only enforcement: block UPDATE and DELETE on audit_log
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_log is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_append_only ON audit_log;
CREATE TRIGGER trg_audit_log_append_only
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW
    EXECUTE FUNCTION prevent_audit_log_mutation();

-- Lock down Supabase PostgREST / anon key access: enable RLS with NO policies.
-- Only the backend direct Postgres role accesses these tables.
ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE duplicate_dismissals ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

COMMIT;
