from pathlib import Path
from uuid import uuid4
import hashlib

from fastapi import UploadFile, HTTPException

from backend.storage import (
    build_storage_key,
    save_receipt_bytes,
    LOCAL_ORIGINALS_DIR,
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
        "signature": lambda data: data.startswith(
            b"\x89PNG\r\n\x1a\n"
        ),
    },
    ".pdf": {
        "mime": "application/pdf",
        "signature": lambda data: data.startswith(b"%PDF-"),
    },
}


async def save_receipt(file: UploadFile, user_id: str) -> dict:
    """
    Validate and store an uploaded receipt in persistent storage (Firebase or local disk).
    """
    if not file.filename:
        raise HTTPException(
            status_code=400,
            detail="Filename is missing."
        )

    extension = Path(file.filename).suffix.lower()

    if extension not in ALLOWED_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Only JPG, JPEG, PNG and PDF files are supported."
        )

    file_bytes = bytearray()

    while True:
        chunk = await file.read(CHUNK_SIZE)
        if not chunk:
            break

        file_bytes.extend(chunk)
        if len(file_bytes) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="File exceeds the 10 MB upload limit."
            )

    if not file_bytes:
        raise HTTPException(
            status_code=400,
            detail="Uploaded file is empty."
        )

    file_bytes = bytes(file_bytes)
    file_info = ALLOWED_TYPES[extension]

    if not file_info["signature"](file_bytes):
        raise HTTPException(
            status_code=415,
            detail="File content does not match its extension."
        )

    receipt_id = uuid4().hex
    storage_key = build_storage_key(user_id, receipt_id, extension)

    try:
        save_receipt_bytes(
            file_bytes=file_bytes,
            storage_key=storage_key,
            content_type=file_info["mime"],
        )
    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Unable to store uploaded receipt."
        )

    sha256_hash = hashlib.sha256(file_bytes).hexdigest()

    return {
        "receipt_id": receipt_id,
        "extension": extension,
        "original_filename": file.filename,
        "stored_filename": storage_key,
        "stored_path": str(LOCAL_ORIGINALS_DIR / f"{receipt_id}{extension}"),
        "file_type": file_info["mime"],
        "file_size": len(file_bytes),
        "sha256": sha256_hash,
    }
