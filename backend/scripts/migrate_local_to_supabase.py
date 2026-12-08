"""One-time, idempotent migration from local SQLite + storage/originals to Supabase Postgres + Storage."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import sqlite3
import sys

from dotenv import load_dotenv
import psycopg
from supabase import create_client

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_SQLITE_PATH = PROJECT_ROOT / "storage" / "receiptshield.db"
DEFAULT_ORIGINALS_DIR = PROJECT_ROOT / "storage" / "originals"

MIME_EXT_MAP = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "application/pdf": ".pdf",
}


def _norm_decision(raw: str | None) -> str | None:
    if not raw:
        return None
    val = str(raw).strip().lower()
    if val in {"passed", "approved"}:
        return "PASSED"
    if val == "rejected":
        return "REJECTED"
    if val == "needs_review":
        return "NEEDS_REVIEW"
    return None


def _norm_decision_source(raw: str | None) -> str | None:
    if not raw:
        return None
    val = str(raw).strip().lower()
    if val == "system":
        return "AUTO"
    if val == "user":
        return "MANUAL"
    return None


def _parse_ts(raw: str | None) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    text = str(raw).strip()
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _extract_reason_codes(row_dict: dict, result_obj: dict | None) -> list[str]:
    codes: list[str] = []
    seen: set[str] = set()
    sources = []
    if row_dict.get("decision_reasons_json"):
        try:
            loaded = json.loads(row_dict["decision_reasons_json"])
            if isinstance(loaded, list):
                sources.extend(loaded)
        except Exception:
            pass
    if not sources and isinstance(result_obj, dict):
        sources.extend(result_obj.get("decision_reasons") or [])
        if not sources:
            sources.extend(((result_obj.get("risk") or {}).get("breakdown")) or [])
    for entry in sources:
        if isinstance(entry, dict):
            key = str(entry.get("key") or "").strip()
            if key and key not in seen:
                seen.add(key)
                codes.append(key)
    return codes


def _resolve_local_file(originals_dir: Path, row: dict) -> Path | None:
    candidates: list[Path] = []
    stored = str(row.get("stored_filename") or "").strip()
    if stored:
        candidates.append(originals_dir / Path(stored).name)
    ext = Path(str(row.get("original_filename") or "")).suffix.lower() or MIME_EXT_MAP.get(
        str(row.get("file_type") or "").lower(), ""
    )
    if row.get("receipt_id") and ext:
        candidates.append(originals_dir / f"{row['receipt_id']}{ext}")
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


def _target_object_path(owner_uid: str, row: dict, local_file: Path | None) -> str:
    ext = ""
    if local_file is not None:
        ext = local_file.suffix.lower()
    if not ext:
        ext = Path(str(row.get("stored_filename") or "")).suffix.lower()
    if not ext:
        ext = Path(str(row.get("original_filename") or "")).suffix.lower()
    if not ext:
        ext = MIME_EXT_MAP.get(str(row.get("file_type") or "").lower(), ".bin")
    if not ext.startswith("."):
        ext = f".{ext}"
    return f"originals/{owner_uid}/{row['receipt_id']}{ext}"


def _list_bucket_paths(storage_bucket, prefix: str = "originals") -> set[str]:
    paths: set[str] = set()
    try:
        top_items = storage_bucket.list(prefix)
    except Exception:
        return paths

    for item in top_items or []:
        name = item.get("name") if isinstance(item, dict) else getattr(item, "name", None)
        if not name:
            continue
        item_id = item.get("id") if isinstance(item, dict) else getattr(item, "id", None)
        sub_prefix = f"{prefix}/{name}"
        if item_id is None:
            # Folder (e.g. originals/<owner_uid>)
            try:
                nested = storage_bucket.list(sub_prefix)
            except Exception:
                nested = []
            for child in nested or []:
                c_name = child.get("name") if isinstance(child, dict) else getattr(child, "name", None)
                if c_name:
                    paths.add(f"{sub_prefix}/{c_name}")
        else:
            paths.add(sub_prefix)
    return paths


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate ReceiptShield local SQLite & files to Supabase.")
    parser.add_argument("--dry-run", action="store_true", help="Report plan and counts without modifying Supabase.")
    parser.add_argument("--sqlite-path", default=str(DEFAULT_SQLITE_PATH), help="Path to source SQLite DB.")
    parser.add_argument("--originals-dir", default=str(DEFAULT_ORIGINALS_DIR), help="Path to local originals folder.")
    args = parser.parse_args()

    load_dotenv(PROJECT_ROOT / ".env")
    sqlite_path = Path(args.sqlite_path).resolve()
    originals_dir = Path(args.originals_dir).resolve()

    if not sqlite_path.is_file():
        print(f"ERROR: Source SQLite database not found: {sqlite_path}", file=sys.stderr)
        return 1
    if not originals_dir.is_dir():
        print(f"ERROR: Source originals directory not found: {originals_dir}", file=sys.stderr)
        return 1

    supabase_url = os.getenv("SUPABASE_URL", "").strip()
    service_role_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    db_url = os.getenv("SUPABASE_DB_URL", "").strip()
    bucket_name = os.getenv("SUPABASE_BUCKET", "receipts").strip() or "receipts"
    fallback_owner = os.getenv("MIGRATION_OWNER_UID", "").strip()

    if not supabase_url or not service_role_key or not db_url:
        print(
            "ERROR: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_DB_URL must be configured in env.",
            file=sys.stderr,
        )
        return 1

    # Read-only SQLite connection
    sq_conn = sqlite3.connect(f"file:{sqlite_path}?mode=ro", uri=True)
    sq_conn.row_factory = sqlite3.Row
    try:
        receipt_rows = [dict(r) for r in sq_conn.execute("SELECT * FROM receipts ORDER BY created_at ASC").fetchall()]
        has_dismissals = (
            sq_conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='duplicate_dismissals'"
            ).fetchone()
            is not None
        )
        dismissal_rows = (
            [dict(r) for r in sq_conn.execute("SELECT * FROM duplicate_dismissals").fetchall()]
            if has_dismissals
            else []
        )
    finally:
        sq_conn.close()

    disk_files = {
        p.name: p
        for p in sorted(originals_dir.iterdir())
        if p.is_file() and p.name != ".gitkeep"
    }

    matched_disk_names: set[str] = set()
    rows_without_file: list[str] = []
    owner_by_receipt_id: dict[str, str] = {}
    resolved_files: dict[str, Path | None] = {}
    missing_uid_rows: list[str] = []

    for row in receipt_rows:
        rid = row["receipt_id"]
        uid = str(row.get("user_id") or "").strip() or fallback_owner
        if not uid:
            missing_uid_rows.append(rid)
        else:
            owner_by_receipt_id[rid] = uid

        local_file = _resolve_local_file(originals_dir, row)
        resolved_files[rid] = local_file
        if local_file is None:
            rows_without_file.append(rid)
        else:
            matched_disk_names.add(local_file.name)

    orphan_files = sorted(name for name in disk_files if name not in matched_disk_names)

    print("=== Source Inventory (Read-Only) ===")
    print(f"SQLite receipts rows:            {len(receipt_rows)}")
    print(f"SQLite duplicate_dismissals:     {len(dismissal_rows)}")
    print(f"Local files in storage/originals:{len(disk_files)}")
    print(f"Rows with no matching file:      {len(rows_without_file)}")
    print(f"Files with no matching row:      {len(orphan_files)}")

    if missing_uid_rows:
        print(
            f"ERROR: {len(missing_uid_rows)} receipt row(s) have no Firebase UID and MIGRATION_OWNER_UID is not set: "
            f"{missing_uid_rows[:5]}",
            file=sys.stderr,
        )
        return 1

    # Check Supabase Storage bucket access
    sb_client = create_client(supabase_url, service_role_key)
    storage_bucket = sb_client.storage.from_(bucket_name)
    existing_bucket_paths = _list_bucket_paths(storage_bucket, prefix="originals")

    # Connect to Postgres (autocommit=True so each explicit `with pg_conn.transaction():` commits cleanly)
    try:
        pg_conn = psycopg.connect(db_url, sslmode="require", connect_timeout=15, autocommit=True)
    except Exception as exc:
        print(f"ERROR: Could not connect to Supabase Postgres (SUPABASE_DB_URL): {type(exc).__name__}: {exc}", file=sys.stderr)
        print("Hint: On IPv4-only networks, use the Supabase Session Pooler connection string rather than direct IPv6 db.<ref>.supabase.co, and URL-encode special characters like '#' (%23) in passwords.", file=sys.stderr)
        return 2

    migrated = 0
    skipped = 0
    failed = 0
    missing_files_list: list[str] = []
    hash_mismatch_list: list[str] = []

    try:
        with pg_conn.cursor() as cur:
            cur.execute("SELECT receipt_id FROM receipts")
            existing_pg_ids = {r[0] for r in cur.fetchall()}

            cur.execute("SELECT DISTINCT receipt_id FROM audit_log WHERE action = 'IMPORTED'")
            existing_imported_audits = {r[0] for r in cur.fetchall()}

        print(f"Existing Postgres receipts:      {len(existing_pg_ids)}")
        print(f"Existing bucket objects:         {len(existing_bucket_paths)}")
        print(f"Mode:                            {'DRY-RUN (no writes)' if args.dry_run else 'LIVE MIGRATION'}")
        print("")

        for row in receipt_rows:
            rid = row["receipt_id"]
            owner_uid = owner_by_receipt_id[rid]
            local_file = resolved_files[rid]
            obj_path = _target_object_path(owner_uid, row, local_file)
            file_missing = local_file is None

            if file_missing:
                missing_files_list.append(rid)
            else:
                file_bytes = local_file.read_bytes()
                actual_sha = hashlib.sha256(file_bytes).hexdigest()
                stored_sha = str(row.get("sha256") or "").strip().lower()
                if stored_sha and actual_sha.lower() != stored_sha:
                    hash_mismatch_list.append(rid)
                    skipped += 1
                    print(f"[SKIP] {rid}: SHA-256 mismatch (stored={stored_sha[:12]}..., disk={actual_sha[:12]}...)")
                    continue

            already_in_pg = rid in existing_pg_ids
            already_in_bucket = obj_path in existing_bucket_paths

            if args.dry_run:
                action_notes = []
                if file_missing:
                    action_notes.append("file_missing=true")
                elif already_in_bucket:
                    action_notes.append("bucket object exists (skip upload)")
                else:
                    action_notes.append(f"would upload -> {obj_path}")

                if already_in_pg:
                    action_notes.append("DB row exists (skip insert)")
                    skipped += 1
                else:
                    action_notes.append("would insert row + IMPORTED audit_log")
                    migrated += 1

                print(f"[DRY-RUN] {rid} owner={owner_uid[:8]}...: {', '.join(action_notes)}")
                continue

            # Live migration per receipt (failure on one does not stop others)
            try:
                if not file_missing and not already_in_bucket:
                    content_type = row.get("file_type") or mimetypes.guess_type(local_file.name)[0] or "application/octet-stream"
                    storage_bucket.upload(
                        obj_path,
                        file_bytes,
                        {"content-type": content_type, "upsert": "false"},
                    )
                    existing_bucket_paths.add(obj_path)

                if already_in_pg:
                    skipped += 1
                else:
                    raw_res_str = row.get("result_json")
                    result_obj = json.loads(raw_res_str) if raw_res_str else None
                    risk_score = None
                    if isinstance(result_obj, dict):
                        try:
                            rs = (result_obj.get("risk") or {}).get("score")
                            risk_score = int(rs) if rs is not None else None
                        except (TypeError, ValueError):
                            risk_score = None

                    with pg_conn.transaction():
                        with pg_conn.cursor() as cur:
                            cur.execute(
                                """
                                INSERT INTO receipts (
                                    receipt_id, owner_uid, user_id, original_filename, stored_filename,
                                    file_type, file_size, sha256, merchant, receipt_number, receipt_date,
                                    currency, currency_symbol, currency_confidence, currency_needs_review,
                                    detected_currency, detected_currency_symbol, currency_confirmed_by, currency_confirmed_at,
                                    total, total_minor_units, review_status, reviewed_by, reviewed_at, review_note,
                                    duplicate_status, duplicate_decision, duplicate_of, duplicate_note,
                                    duplicate_decided_by, duplicate_decided_at, duplicate_snapshot_json,
                                    system_decision, final_decision, decision_source, decision_reasons_json,
                                    decided_by, decided_at, rules_version, spot_check, decision_note,
                                    decision_snapshot_json, payout_status, paid_by, paid_at, checked_at,
                                    visual_dhash, status, result_json, created_at, deleted_at, deleted_by,
                                    purge_after, file_missing
                                ) VALUES (
                                    %s, %s, %s, %s, %s,
                                    %s, %s, %s, %s, %s, %s,
                                    %s, %s, %s, %s,
                                    %s, %s, %s, %s,
                                    %s, %s, %s, %s, %s, %s,
                                    %s, %s, %s, %s,
                                    %s, %s, %s,
                                    %s, %s, %s, %s,
                                    %s, %s, %s, %s, %s,
                                    %s, %s, %s, %s, %s,
                                    %s, %s, %s::jsonb, %s, NULL, NULL, NULL, %s
                                )
                                ON CONFLICT (receipt_id) DO NOTHING
                                """,
                                (
                                    rid,
                                    owner_uid,
                                    owner_uid,
                                    row["original_filename"],
                                    obj_path,
                                    row["file_type"],
                                    int(row["file_size"]),
                                    row["sha256"],
                                    row.get("merchant"),
                                    row.get("receipt_number"),
                                    row.get("receipt_date"),
                                    row.get("currency"),
                                    row.get("currency_symbol"),
                                    row.get("currency_confidence"),
                                    bool(row.get("currency_needs_review")),
                                    row.get("detected_currency"),
                                    row.get("detected_currency_symbol"),
                                    row.get("currency_confirmed_by"),
                                    _parse_ts(row.get("currency_confirmed_at")),
                                    row.get("total"),
                                    row.get("total_minor_units"),
                                    row.get("review_status"),
                                    row.get("reviewed_by"),
                                    _parse_ts(row.get("reviewed_at")),
                                    row.get("review_note"),
                                    row.get("duplicate_status"),
                                    row.get("duplicate_decision"),
                                    row.get("duplicate_of"),
                                    row.get("duplicate_note"),
                                    row.get("duplicate_decided_by"),
                                    _parse_ts(row.get("duplicate_decided_at")),
                                    row.get("duplicate_snapshot_json"),
                                    row.get("system_decision"),
                                    row.get("final_decision"),
                                    row.get("decision_source"),
                                    row.get("decision_reasons_json"),
                                    row.get("decided_by"),
                                    _parse_ts(row.get("decided_at")),
                                    row.get("rules_version"),
                                    bool(row.get("spot_check")),
                                    row.get("decision_note"),
                                    row.get("decision_snapshot_json"),
                                    row.get("payout_status"),
                                    row.get("paid_by"),
                                    _parse_ts(row.get("paid_at")),
                                    _parse_ts(row.get("checked_at")),
                                    row.get("visual_dhash"),
                                    row.get("status") or "COMPLETED",
                                    raw_res_str,
                                    _parse_ts(row.get("created_at")) or datetime.now(timezone.utc),
                                    file_missing,
                                ),
                            )
                            if rid not in existing_imported_audits:
                                cur.execute(
                                    """
                                    INSERT INTO audit_log (
                                        receipt_id, owner_uid, actor, action, decision, decision_source,
                                        risk_score, amount, currency, merchant_name, file_hash_sha256,
                                        perceptual_hash, perceptual_hash_algo, reason_codes
                                    ) VALUES (%s, %s, 'system', 'IMPORTED', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                                    """,
                                    (
                                        rid,
                                        owner_uid,
                                        _norm_decision(row.get("final_decision") or row.get("system_decision")),
                                        _norm_decision_source(row.get("decision_source")),
                                        risk_score,
                                        row.get("total"),
                                        row.get("currency"),
                                        row.get("merchant"),
                                        row.get("sha256"),
                                        row.get("visual_dhash"),
                                        "dhash64_v1" if row.get("visual_dhash") else None,
                                        json.dumps(_extract_reason_codes(row, result_obj)),
                                    ),
                                )
                                existing_imported_audits.add(rid)
                    existing_pg_ids.add(rid)
                    migrated += 1
                    print(f"[OK] {rid} -> {obj_path} (file_missing={file_missing})")
            except Exception as exc:
                failed += 1
                print(f"[FAIL] {rid}: {type(exc).__name__}: {exc}", file=sys.stderr)

        # Migrate duplicate_dismissals
        dismissal_migrated = 0
        if dismissal_rows and not args.dry_run:
            with pg_conn.transaction():
                with pg_conn.cursor() as cur:
                    for drow in dismissal_rows:
                        d_uid = str(drow.get("user_id") or "").strip() or fallback_owner
                        cur.execute(
                            """
                            INSERT INTO duplicate_dismissals (
                                owner_uid, user_id, receipt_id, matched_receipt_id, note, decided_by, decided_at
                            ) VALUES (%s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (owner_uid, receipt_id, matched_receipt_id) DO NOTHING
                            """,
                            (
                                d_uid,
                                d_uid,
                                drow["receipt_id"],
                                drow["matched_receipt_id"],
                                drow.get("note"),
                                drow.get("decided_by"),
                                _parse_ts(drow.get("decided_at")) or datetime.now(timezone.utc),
                            ),
                        )
                        dismissal_migrated += cur.rowcount

        print("")
        print("=== Migration Summary ===")
        print(f"Migrated:        {migrated}")
        print(f"Skipped:         {skipped}")
        print(f"Failed:          {failed}")
        print(f"Missing files:   {len(missing_files_list)} {missing_files_list if missing_files_list else ''}")
        print(f"Hash mismatches: {len(hash_mismatch_list)} {hash_mismatch_list if hash_mismatch_list else ''}")
        if dismissal_rows:
            print(f"Dismissals:      {dismissal_migrated} new / {len(dismissal_rows)} total")

        if not args.dry_run:
            with pg_conn.cursor() as cur:
                cur.execute("SELECT COUNT(*) FROM receipts")
                pg_receipts = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM duplicate_dismissals")
                pg_dismissals = cur.fetchone()[0]
                cur.execute("SELECT COUNT(*) FROM audit_log WHERE action = 'IMPORTED'")
                pg_imports = cur.fetchone()[0]
            final_bucket_paths = _list_bucket_paths(storage_bucket, prefix="originals")
            print("")
            print("=== Verification Counts ===")
            print(f"SQLite receipts:             {len(receipt_rows)}")
            print(f"Postgres receipts:           {pg_receipts}")
            print(f"SQLite duplicate_dismissals: {len(dismissal_rows)}")
            print(f"Postgres duplicate_dismissals:{pg_dismissals}")
            print(f"Postgres IMPORTED audits:    {pg_imports}")
            print(f"Bucket objects (originals/): {len(final_bucket_paths)}")
    finally:
        pg_conn.close()

    return 1 if failed > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
