"""Duplicate detection across exact file SHA-256, visual dHash, and normalized transaction fields."""

from __future__ import annotations

from decimal import Decimal

from backend import config
from backend.currency import (
    quantize_decimal,
    to_decimal,
    to_minor_units,
    validate_currency_code,
)
from backend.database import (
    find_exact_duplicate,
    find_purged_audit_history,
    get_connection,
    get_dismissed_match_ids,
)


def normalize_text(value):
    """Normalize text before comparing receipt fields."""
    if value is None:
        return None
    cleaned = " ".join(str(value).strip().lower().split())
    return cleaned or None


def normalize_amount(value, currency: str | None = None) -> Decimal | None:
    """Normalize monetary values using exact currency decimal precision."""
    dec = to_decimal(value, currency=currency)
    if dec is None:
        return None
    return quantize_decimal(dec, currency=currency)


def compute_dhash_int_from_bytes(file_bytes: bytes, *, extension: str = "") -> int | None:
    """Compute a 64-bit difference hash (dHash) directly from in-memory image bytes."""
    if not file_bytes or extension.lower() == ".pdf":
        return None
    try:
        import cv2
        import numpy as np
    except Exception:
        return None

    arr = np.frombuffer(file_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
    if img is None:
        return None
    resized = cv2.resize(img, (9, 8), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    hash_val = 0
    for bit in diff.flatten():
        hash_val = (hash_val << 1) | int(bool(bit))
    return hash_val


def compute_dhash_hex_from_bytes(file_bytes: bytes, *, extension: str = "") -> str | None:
    val = compute_dhash_int_from_bytes(file_bytes, extension=extension)
    return f"{val:016x}" if val is not None else None


def check_exact_duplicate(
    sha256: str,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    dismissed_ids: set[str] | None = None,
):
    """Check whether this exact file was previously uploaded (including trashed receipts)."""
    if not sha256 or not user_id:
        return {
            "status": "NOT_CHECKED",
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
        }

    match = find_exact_duplicate(
        sha256,
        user_id,
        exclude_receipt_id=exclude_receipt_id,
        exclude_ids=dismissed_ids,
    )
    if not match:
        return {
            "status": "CLEAR",
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
        }

    if isinstance(match, dict):
        matched_id = match.get("receipt_id")
        is_deleted = bool(match.get("deleted_at") is not None)
    else:
        matched_id = match
        is_deleted = False

    return {
        "status": "MATCH" if matched_id else "CLEAR",
        "matched_receipt_id": matched_id,
        "matched_receipt_deleted": is_deleted if matched_id else False,
    }


def check_transaction_duplicate(
    receipt: dict,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    dismissed_ids: set[str] | None = None,
):
    """
    Find a previously uploaded receipt (active or trashed) with matching transaction details.
    Currency-aware: two receipts with the same amount but different currencies
    (or known currency vs unknown legacy record) are NEVER treated as duplicates.
    """
    merchant = normalize_text(receipt.get("merchant"))
    receipt_number = normalize_text(
        receipt.get("invoice_number") or receipt.get("receipt_number")
    )
    receipt_date = normalize_text(receipt.get("date"))
    currency, is_valid_currency = validate_currency_code(receipt.get("currency"))
    total_dec = normalize_amount(receipt.get("total"), currency=currency)
    total_minor = to_minor_units(total_dec, currency=currency)

    if not is_valid_currency:
        return {
            "status": "NOT_CHECKED",
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
            "message": "Invalid currency prevents transaction duplicate comparison.",
        }

    if not all([merchant, receipt_number, receipt_date]) or total_dec is None:
        return {
            "status": "NOT_CHECKED",
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
            "message": "Insufficient transaction details for comparison.",
        }

    excluded = set(dismissed_ids or set())
    if exclude_receipt_id:
        excluded.add(exclude_receipt_id)

    exclude_clause = ""
    exclude_params: list = []
    if excluded:
        placeholders = ", ".join("%s" for _ in excluded)
        exclude_clause = f"AND receipt_id NOT IN ({placeholders})"
        exclude_params = list(excluded)

    with get_connection() as connection:
        with connection.cursor() as cur:
            if currency is not None:
                cur.execute(
                    f"""
                    SELECT receipt_id, deleted_at
                    FROM receipts
                    WHERE COALESCE(owner_uid, user_id) = %s
                      {exclude_clause}
                      AND LOWER(TRIM(merchant)) = %s
                      AND LOWER(TRIM(receipt_number)) = %s
                      AND receipt_date = %s
                      AND UPPER(TRIM(currency)) = %s
                      AND (
                        (total_minor_units IS NOT NULL AND total_minor_units = %s)
                        OR (total_minor_units IS NULL AND total = %s)
                      )
                    ORDER BY created_at ASC
                    LIMIT 1
                    """,
                    (
                        user_id,
                        *exclude_params,
                        merchant,
                        receipt_number,
                        receipt_date,
                        currency,
                        total_minor,
                        float(total_dec),
                    ),
                )
            else:
                cur.execute(
                    f"""
                    SELECT receipt_id, deleted_at
                    FROM receipts
                    WHERE COALESCE(owner_uid, user_id) = %s
                      {exclude_clause}
                      AND LOWER(TRIM(merchant)) = %s
                      AND LOWER(TRIM(receipt_number)) = %s
                      AND receipt_date = %s
                      AND currency IS NULL
                      AND total = %s
                    ORDER BY created_at ASC
                    LIMIT 1
                    """,
                    (
                        user_id,
                        *exclude_params,
                        merchant,
                        receipt_number,
                        receipt_date,
                        float(total_dec),
                    ),
                )
            row = cur.fetchone()

    matched_id = row["receipt_id"] if row else None
    is_deleted = bool(row and row.get("deleted_at") is not None)

    return {
        "status": "MATCH" if matched_id else "CLEAR",
        "matched_receipt_id": matched_id,
        "matched_receipt_deleted": is_deleted if matched_id else False,
        "message": (
            "A receipt with matching transaction details was found."
            if matched_id
            else "No matching transaction was found."
        ),
    }


def check_visual_duplicate(
    upload_data: dict,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    dismissed_ids: set[str] | None = None,
):
    """Compare perceptual dHash from original bytes against earlier user uploads (including trashed)."""
    if not user_id or not isinstance(upload_data, dict):
        return {
            "status": "NOT_CHECKED",
            "similarity": None,
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
        }

    target_hash: int | None = None
    raw_hex = upload_data.get("visual_dhash")
    if raw_hex:
        try:
            target_hash = int(str(raw_hex), 16)
        except ValueError:
            target_hash = None

    if target_hash is None and upload_data.get("file_bytes"):
        ext = str(upload_data.get("extension") or "")
        target_hash = compute_dhash_int_from_bytes(upload_data["file_bytes"], extension=ext)
        if target_hash is not None:
            upload_data["visual_dhash"] = f"{target_hash:016x}"

    if target_hash is None:
        return {
            "status": "NOT_CHECKED",
            "similarity": None,
            "matched_receipt_id": None,
            "matched_receipt_deleted": False,
        }

    excluded = set(dismissed_ids or set())
    if exclude_receipt_id:
        excluded.add(exclude_receipt_id)

    with get_connection() as connection:
        with connection.cursor() as cur:
            cur.execute(
                """
                SELECT receipt_id, visual_dhash, deleted_at
                FROM receipts
                WHERE COALESCE(owner_uid, user_id) = %s
                  AND status = 'COMPLETED'
                  AND visual_dhash IS NOT NULL
                ORDER BY created_at ASC
                """,
                (user_id,),
            )
            rows = cur.fetchall()

    best_id = None
    best_sim = 0.0
    best_deleted = False
    for row in rows:
        rid = row["receipt_id"]
        if rid in excluded:
            continue
        raw_dhash = row.get("visual_dhash")
        if not raw_dhash:
            continue
        try:
            cand_hash = int(raw_dhash, 16)
        except ValueError:
            continue
        dist = (target_hash ^ cand_hash).bit_count()
        sim = round(1.0 - (dist / 64.0), 4)
        if sim > best_sim:
            best_sim = sim
            best_id = rid
            best_deleted = bool(row.get("deleted_at") is not None)

    if best_id and best_sim >= 0.88:
        return {
            "status": "MATCH" if best_sim >= 0.95 else "POTENTIAL_MATCH",
            "similarity": best_sim,
            "matched_receipt_id": best_id,
            "matched_receipt_deleted": best_deleted,
            "permanently_deleted": False,
        }

    return {
        "status": "CLEAR",
        "similarity": best_sim if best_id else 0.0,
        "matched_receipt_id": None,
        "matched_receipt_deleted": False,
        "permanently_deleted": False,
    }


def _check_purged_visual_candidates(
    target_hash: int | None,
    candidates: list[dict],
) -> dict | None:
    if target_hash is None or not candidates:
        return None
    best = None
    best_sim = 0.0
    for cand in candidates:
        algo = cand.get("perceptual_hash_algo")
        if algo and algo != config.PHASH_ALGORITHM:
            continue
        raw_h = cand.get("perceptual_hash")
        if not raw_h:
            continue
        try:
            cand_hash = int(str(raw_h), 16)
        except ValueError:
            continue
        dist = (target_hash ^ cand_hash).bit_count()
        sim = round(1.0 - (dist / 64.0), 4)
        if sim > best_sim:
            best_sim = sim
            best = cand
    if best and best_sim >= 0.88:
        return {
            "status": "MATCH" if best_sim >= 0.95 else "POTENTIAL_MATCH",
            "similarity": best_sim,
            "matched_receipt_id": best["receipt_id"],
            "matched_receipt_deleted": False,
            "permanently_deleted": True,
            "deleted_at": best.get("deleted_at"),
            "deleted_action": best.get("action"),
        }
    return None


def detect_file_duplicates(
    upload_data: dict,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
    dismissed_ids: set[str] | None = None,
) -> dict:
    """Run exact-file, visual-similarity, and permanently-deleted audit history checks."""
    eff_dismissed = (
        dismissed_ids
        if dismissed_ids is not None
        else (
            get_dismissed_match_ids(exclude_receipt_id, user_id)
            if exclude_receipt_id
            else set()
        )
    )
    sha = upload_data.get("sha256")
    exact = check_exact_duplicate(
        sha,
        user_id,
        exclude_receipt_id=exclude_receipt_id,
        dismissed_ids=eff_dismissed,
    )
    visual = check_visual_duplicate(
        upload_data,
        user_id,
        exclude_receipt_id=exclude_receipt_id,
        dismissed_ids=eff_dismissed,
    )

    exact_history = {
        "status": "CLEAR",
        "matched_receipt_id": None,
        "deleted_at": None,
    }

    need_exact_history = exact.get("status") != "MATCH" and bool(sha)
    need_visual_history = (
        visual.get("status") == "CLEAR"
        and bool(upload_data.get("visual_dhash"))
    )
    if (need_exact_history or need_visual_history) and user_id:
        purged = find_purged_audit_history(
            user_id,
            sha256=sha if need_exact_history else None,
            visual_dhash=upload_data.get("visual_dhash") if need_visual_history else None,
            exclude_receipt_id=exclude_receipt_id,
        )
        if need_exact_history and purged.get("exact"):
            from backend.risk_engine import format_deleted_timestamp_label

            ex = purged["exact"]
            ts_label = format_deleted_timestamp_label(ex.get("deleted_at"))
            msg = (
                f"Rejected: this exact file was uploaded before and permanently deleted on {ts_label}."
                if ts_label
                else "Rejected: this exact file was uploaded before and permanently deleted."
            )
            exact = {
                "status": "MATCH",
                "matched_receipt_id": ex["receipt_id"],
                "matched_receipt_deleted": False,
                "permanently_deleted": True,
                "deleted_at": ex.get("deleted_at"),
                "action": ex.get("action"),
                "merchant_name": ex.get("merchant_name"),
                "amount": ex.get("amount"),
                "currency": ex.get("currency"),
            }
            exact_history = {
                "status": "MATCH",
                "matched_receipt_id": ex["receipt_id"],
                "deleted_at": ex.get("deleted_at"),
                "action": ex.get("action"),
                "permanently_deleted": True,
                "message": msg,
            }
        if need_visual_history and purged.get("visual_candidates"):
            try:
                target_int = int(str(upload_data["visual_dhash"]), 16)
            except ValueError:
                target_int = None
            vis_purged = _check_purged_visual_candidates(
                target_int, purged["visual_candidates"]
            )
            if vis_purged is not None:
                visual = vis_purged

    return {
        "exact_file": exact,
        "exact_file_history": exact_history,
        "visual_similarity": visual,
    }


def detect_duplicates(
    upload_data: dict,
    receipt: dict,
    user_id: str,
    *,
    exclude_receipt_id: str | None = None,
):
    """Run exact-file, purged-history, transaction, and visual-similarity duplicate checks."""
    dismissed_ids = (
        get_dismissed_match_ids(exclude_receipt_id, user_id)
        if exclude_receipt_id
        else set()
    )

    file_dups = detect_file_duplicates(
        upload_data,
        user_id,
        exclude_receipt_id=exclude_receipt_id,
        dismissed_ids=dismissed_ids,
    )

    transaction = check_transaction_duplicate(
        receipt,
        user_id,
        exclude_receipt_id=exclude_receipt_id,
        dismissed_ids=dismissed_ids,
    )

    return {
        "exact_file": file_dups["exact_file"],
        "exact_file_history": file_dups["exact_file_history"],
        "transaction": transaction,
        "visual_similarity": file_dups["visual_similarity"],
    }
