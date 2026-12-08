"""Supabase Storage integration (private bucket, zero local-disk fallback)."""

from __future__ import annotations

import os
import threading
from typing import Any

from supabase import Client, create_client


class StorageUnavailableError(RuntimeError):
    """Raised when Supabase Storage is misconfigured or unreachable."""


_CLIENT_LOCK = threading.Lock()
_CACHED_CLIENT: Client | None = None
_CACHED_URL: str = ""
_CACHED_KEY: str = ""


def _read_storage_config() -> tuple[str, str, str]:
    url = os.getenv("SUPABASE_URL", "").strip()
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    bucket = os.getenv("SUPABASE_BUCKET", "receipts").strip() or "receipts"
    if not url or not key:
        raise StorageUnavailableError(
            "Supabase Storage is not configured (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY)."
        )
    return url, key, bucket


def _get_bucket():
    global _CACHED_CLIENT, _CACHED_URL, _CACHED_KEY
    url, key, bucket_name = _read_storage_config()
    with _CLIENT_LOCK:
        if _CACHED_CLIENT is None or _CACHED_URL != url or _CACHED_KEY != key:
            _CACHED_CLIENT = create_client(url, key)
            _CACHED_URL = url
            _CACHED_KEY = key
        client = _CACHED_CLIENT
    return client.storage.from_(bucket_name)


def build_storage_key(user_id: str, receipt_id: str, extension: str) -> str:
    """Generate the canonical private bucket object key: originals/{firebase_uid}/{receipt_id}.{ext}."""
    clean_ext = extension if extension.startswith(".") else f".{extension}" if extension else ""
    return f"originals/{user_id}/{receipt_id}{clean_ext.lower()}"


def build_report_storage_key(user_id: str, receipt_id: str) -> str:
    """Generate the canonical object key for an ephemeral PDF audit report."""
    return f"reports/{user_id}/{receipt_id}/ReceiptShield-{receipt_id}.pdf"


def _is_not_found_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return (
        "not found" in msg
        or "404" in msg
        or "does not exist" in msg
        or "no such key" in msg
    )


def save_receipt_bytes(
    file_bytes: bytes,
    storage_key: str,
    content_type: str,
    *,
    upsert: bool = False,
) -> None:
    """Upload original bytes unchanged to Supabase Storage. Never falls back to local disk."""
    try:
        bucket = _get_bucket()
        bucket.upload(
            storage_key,
            file_bytes,
            {"content-type": content_type, "upsert": "true" if upsert else "false"},
        )
    except StorageUnavailableError:
        raise
    except Exception as exc:
        raise StorageUnavailableError(f"Failed to upload object to Supabase Storage: {type(exc).__name__}") from exc


def read_receipt_bytes(storage_key: str) -> bytes | None:
    """Download object bytes from Supabase Storage. Returns None only if the object does not exist."""
    if not storage_key:
        return None
    try:
        bucket = _get_bucket()
        data = bucket.download(storage_key)
        return bytes(data) if data is not None else None
    except StorageUnavailableError:
        raise
    except Exception as exc:
        if _is_not_found_error(exc):
            return None
        raise StorageUnavailableError(f"Failed to read object from Supabase Storage: {type(exc).__name__}") from exc


def delete_receipt_bytes(storage_key: str) -> bool:
    """
    Delete an object from Supabase Storage.
    Returns True if deleted or already absent; raises StorageUnavailableError on transport/service failure.
    """
    if not storage_key:
        return True
    try:
        bucket = _get_bucket()
        res: Any = bucket.remove([storage_key])
        if isinstance(res, dict) and res.get("error"):
            err_msg = str(res["error"]).lower()
            if "not found" in err_msg or "404" in err_msg:
                return True
            raise StorageUnavailableError("Supabase Storage remove reported an error.")
        return True
    except StorageUnavailableError:
        raise
    except Exception as exc:
        if _is_not_found_error(exc):
            return True
        raise StorageUnavailableError(f"Failed to delete object from Supabase Storage: {type(exc).__name__}") from exc


def create_signed_download_url(
    storage_key: str,
    *,
    expires_in: int = 300,
    download_filename: str | None = None,
) -> str:
    """Create a short-lived Supabase Storage signed URL after caller ownership has been verified."""
    if not storage_key:
        raise StorageUnavailableError("Cannot create signed URL for an empty storage key.")
    try:
        bucket = _get_bucket()
        options = {"download": download_filename} if download_filename else None
        res = bucket.create_signed_url(storage_key, int(expires_in), options=options) if options else bucket.create_signed_url(storage_key, int(expires_in))
        if isinstance(res, dict):
            url = res.get("signedURL") or res.get("signedUrl") or res.get("signed_url")
            if url:
                return str(url)
        raise StorageUnavailableError("Supabase Storage did not return a signed URL.")
    except StorageUnavailableError:
        raise
    except Exception as exc:
        raise StorageUnavailableError(f"Failed to create signed URL from Supabase Storage: {type(exc).__name__}") from exc
