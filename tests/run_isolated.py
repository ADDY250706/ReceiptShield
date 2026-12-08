"""Run a ReceiptShield test script against an isolated Postgres schema (and optionally in-memory bucket)."""

from __future__ import annotations

import os
from pathlib import Path
import runpy
import sys
import uuid

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from dotenv import load_dotenv
load_dotenv(PROJECT_ROOT / ".env")


def _install_memory_storage():
    from backend import main as main_mod
    from backend import database as db_mod
    from backend import storage as st_mod
    from backend import upload as up_mod

    mem_bucket: dict[str, tuple[bytes, str]] = {}

    def _save(file_bytes: bytes, storage_key: str, content_type: str, *, upsert: bool = False) -> None:
        if not upsert and storage_key in mem_bucket:
            raise st_mod.StorageUnavailableError("Duplicate key in mock bucket")
        mem_bucket[storage_key] = (bytes(file_bytes), content_type)

    def _read(storage_key: str) -> bytes | None:
        item = mem_bucket.get(storage_key)
        return item[0] if item else None

    def _delete(storage_key: str) -> bool:
        mem_bucket.pop(storage_key, None)
        return True

    def _signed(storage_key: str, *, expires_in: int = 300, download_filename: str | None = None) -> str:
        if storage_key not in mem_bucket:
            raise st_mod.StorageUnavailableError("Object missing in mock bucket")
        return f"https://mock-supabase.local/storage/v1/object/sign/receipts/{storage_key}?token=mock&exp={expires_in}"

    for mod in (st_mod, up_mod, db_mod, main_mod):
        if hasattr(mod, "save_receipt_bytes"):
            mod.save_receipt_bytes = _save
        if hasattr(mod, "read_receipt_bytes"):
            mod.read_receipt_bytes = _read
        if hasattr(mod, "delete_receipt_bytes"):
            mod.delete_receipt_bytes = _delete
        if hasattr(mod, "create_signed_download_url"):
            mod.create_signed_download_url = _signed

    return mem_bucket


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("Usage: python tests/run_isolated.py <path-to-test-script.py>")

    target = Path(sys.argv[1]).resolve()
    os.environ.setdefault("DISABLE_BACKGROUND_PURGE", "1")

    created_schema = None
    if not os.getenv("PG_SCHEMA", "").strip():
        created_schema = f"test_iso_{uuid.uuid4().hex[:12]}"
        os.environ["PG_SCHEMA"] = created_schema

    schema_name = os.environ["PG_SCHEMA"]

    import psycopg
    db_url = os.getenv("SUPABASE_DB_URL", "").strip()
    if created_schema and db_url:
        with psycopg.connect(db_url, sslmode="require", autocommit=True) as conn:
            conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{schema_name}"')

    try:
        from backend import database
        database.initialize_db()

        if os.getenv("USE_REAL_SUPABASE_STORAGE", "").strip() != "1":
            _install_memory_storage()

        runpy.run_path(str(target), run_name="__main__")
    finally:
        if created_schema and db_url:
            try:
                with psycopg.connect(db_url, sslmode="require", autocommit=True) as conn:
                    conn.execute(f'DROP SCHEMA IF EXISTS "{created_schema}" CASCADE')
            except Exception as exc:
                print(f"Warning: could not drop temporary test schema {created_schema}: {exc}", file=sys.stderr)


if __name__ == "__main__":
    main()
