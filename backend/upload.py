"""Validate uploaded receipts in memory, compute hashes before upload, and store in Supabase Storage."""

from __future__ import annotations

import hashlib
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException, UploadFile

from backend import config
from backend.duplicate_detector import compute_dhash_hex_from_bytes
from backend.storage import (
    StorageUnavailableError,
    build_storage_key,
    save_receipt_bytes,
)

MAX_FILE_SIZE = 10 * 1024 * 1024  # 10 MB
CHUNK_SIZE = 64 * 1024

ALLOWED_TYPES = {
    ".jpg": {
        "mime": "image/jpeg",
        "signature": lambda data: data.startswith(b"\xff\xd8\xff"),
    },
    ".jpeg": {
        "mime": "image/jpeg",
        "signature": lambda data: data.startswith(b"\xff\xd8\xff"),
    },
    ".png": {
        "mime": "image/png",
        "signature": lambda data: data.startswith(b"\x89PNG\r\n\x1a\n"),
    },
    ".pdf": {
        "mime": "application/pdf",
        "signature": lambda data: data.startswith(b"%PDF-"),
    },
}


async def save_receipt(file: UploadFile, user_id: str) -> dict:
    """
    Validate uploaded bytes, compute SHA-256 and visual dHash from the original bytes in memory,
    and upload the untouched original bytes to Supabase Storage.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename is missing.")

    extension = Path(file.filename).suffix.lower()
    if extension not in ALLOWED_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Only JPG, JPEG, PNG and PDF files are supported.",
        )

    buf = bytearray()
    while True:
        chunk = await file.read(CHUNK_SIZE)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > MAX_FILE_SIZE:
            raise HTTPException(status_code=413, detail="File exceeds the 10 MB upload limit.")

    if not buf:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    file_bytes = bytes(buf)
    file_info = ALLOWED_TYPES[extension]

    if not file_info["signature"](file_bytes):
        raise HTTPException(status_code=415, detail="File content does not match its extension.")

    # Compute hashes strictly from original unmodified bytes prior to upload
    sha256_hash = hashlib.sha256(file_bytes).hexdigest()
    visual_dhash = compute_dhash_hex_from_bytes(file_bytes, extension=extension)

    receipt_id = uuid4().hex
    storage_key = build_storage_key(user_id, receipt_id, extension)

    try:
        save_receipt_bytes(
            file_bytes=file_bytes,
            storage_key=storage_key,
            content_type=file_info["mime"],
        )
    except StorageUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail="Receipt storage service is currently unavailable. Please try again later.",
        ) from exc

    return {
        "receipt_id": receipt_id,
        "extension": extension,
        "original_filename": file.filename,
        "stored_filename": storage_key,
        "file_type": file_info["mime"],
        "file_size": len(file_bytes),
        "sha256": sha256_hash,
        "visual_dhash": visual_dhash,
        "phash_algorithm": config.PHASH_ALGORITHM,
        "file_bytes": file_bytes,
    }
