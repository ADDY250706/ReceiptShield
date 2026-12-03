
from pathlib import Path
from uuid import uuid4
import hashlib

from fastapi import UploadFile, HTTPException


# Project root: D:\ReceiptShield
PROJECT_ROOT = Path(__file__).resolve().parent.parent

# Original receipts are stored outside the frontend.
UPLOAD_DIR = PROJECT_ROOT / "storage" / "originals"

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


async def save_receipt(file: UploadFile) -> dict:
    """
    Validate and permanently store an uploaded receipt.

    Returns metadata about the saved original.
    Does not modify the uploaded file.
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

    # Read in chunks and enforce the size limit independently
    # of the request's Content-Length header.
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

    # Validate the actual file signature, not just its extension.
    if not file_info["signature"](file_bytes):
        raise HTTPException(
            status_code=415,
            detail="File content does not match its extension."
        )

    receipt_id = uuid4().hex
    stored_filename = f"{receipt_id}{extension}"

    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

    stored_path = UPLOAD_DIR / stored_filename

    try:
        # Exclusive creation prevents accidental overwriting.
        with stored_path.open("xb") as destination:
            destination.write(file_bytes)

    except OSError:
        raise HTTPException(
            status_code=500,
            detail="Unable to store uploaded receipt."
        )

    sha256_hash = hashlib.sha256(file_bytes).hexdigest()

    return {
        "receipt_id": receipt_id,
        "original_filename": file.filename,
        "stored_filename": stored_filename,
        "stored_path": str(stored_path),
        "file_type": file_info["mime"],
        "file_size": len(file_bytes),
        "sha256": sha256_hash,
    }
