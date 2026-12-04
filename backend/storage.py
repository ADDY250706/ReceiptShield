from contextlib import contextmanager
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from firebase_admin import storage as fb_storage
from backend.auth import get_firebase_app

PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOCAL_ORIGINALS_DIR = PROJECT_ROOT / "storage" / "originals"


def is_firebase_storage_enabled() -> bool:
    return bool(os.getenv("FIREBASE_STORAGE_BUCKET", "").strip())


def _get_bucket():
    app = get_firebase_app()
    bucket_name = os.getenv("FIREBASE_STORAGE_BUCKET", "").strip()
    return fb_storage.bucket(name=bucket_name, app=app)


def build_storage_key(user_id: str, receipt_id: str, extension: str) -> str:
    """Generate a safe, user-scoped object key (never uses client filenames)."""
    return f"receipts/{user_id}/{receipt_id}{extension}"


def save_receipt_bytes(
    file_bytes: bytes,
    storage_key: str,
    content_type: str,
) -> None:
    """Save receipt bytes to Firebase Storage or local disk."""
    if is_firebase_storage_enabled():
        bucket = _get_bucket()
        blob = bucket.blob(storage_key)
        blob.upload_from_string(file_bytes, content_type=content_type)
        return

    LOCAL_ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)
    local_path = (LOCAL_ORIGINALS_DIR / Path(storage_key).name).resolve()
    if local_path.parent != LOCAL_ORIGINALS_DIR.resolve():
        raise ValueError("Invalid local storage path.")
    with local_path.open("xb") as f:
        f.write(file_bytes)


def read_receipt_bytes(storage_key: str) -> bytes | None:
    """Read receipt bytes from Firebase Storage or local disk."""
    if not storage_key:
        return None

    if is_firebase_storage_enabled():
        bucket = _get_bucket()
        blob = bucket.blob(storage_key)
        if not blob.exists():
            return None
        return blob.download_as_bytes()

    local_path = (LOCAL_ORIGINALS_DIR / Path(storage_key).name).resolve()
    if local_path.parent != LOCAL_ORIGINALS_DIR.resolve() or not local_path.is_file():
        return None
    return local_path.read_bytes()


def delete_receipt_bytes(storage_key: str) -> None:
    """Delete receipt bytes from Firebase Storage or local disk."""
    if not storage_key:
        return

    if is_firebase_storage_enabled():
        try:
            bucket = _get_bucket()
            blob = bucket.blob(storage_key)
            if blob.exists():
                blob.delete()
        except Exception as exc:
            print(f"Warning: failed to delete remote blob {storage_key}: {exc}")
        return

    local_path = (LOCAL_ORIGINALS_DIR / Path(storage_key).name).resolve()
    if local_path.parent == LOCAL_ORIGINALS_DIR.resolve():
        local_path.unlink(missing_ok=True)


@contextmanager
def materialize_for_ai(storage_key: str, extension: str):
    """
    Create a temporary local file for AI analysis and remove it immediately afterward.
    """
    data = read_receipt_bytes(storage_key)
    if data is None:
        raise FileNotFoundError("Stored receipt file was not found.")

    tmp = NamedTemporaryFile(delete=False, suffix=extension)
    try:
        tmp.write(data)
        tmp.flush()
        tmp.close()
        yield Path(tmp.name)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
