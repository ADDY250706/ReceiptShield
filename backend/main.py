import asyncio
from contextlib import asynccontextmanager
import copy
import csv
from datetime import datetime, timezone
import fcntl
import io
import json
import logging
import os
from pathlib import Path
import tempfile
import time
from typing import Any, Callable, Literal
import uuid

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")

from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import (
    FastAPI,
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse
import psycopg
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend import config
from backend.currency import PREFERRED_SYMBOLS, validate_currency_code
from backend.database import (
    initialize_db,
    check_database_health,
    check_required_schema,
    create_receipt,
    update_receipt_result,
    persist_completed_receipt,
    update_receipt_review,
    update_receipt_manual_decision,
    undo_receipt_manual_decision,
    update_receipt_duplicate_decision,
    clear_receipt_duplicate_decision,
    update_receipt_currency_and_result,
    mark_receipt_paid_out,
    list_receipts,
    query_receipts,
    soft_delete_receipt,
    restore_receipt,
    permanent_delete_receipt,
    purge_expired,
    list_audit_logs,
    export_audit_logs,
    get_receipt,
    get_receipt_by_id,
    get_dashboard_stats,
    get_period_stats,
    get_stats_timeseries,
    get_stats_flag_reasons,
    _extract_item_flag_reasons,
)
from backend.storage import (
    StorageUnavailableError,
    build_report_storage_key,
    check_storage_health,
    create_signed_download_url,
    delete_receipt_bytes,
    read_receipt_bytes,
    save_receipt_bytes,
)

from backend.decision_engine import evaluate_system_decision
from backend.models import (
    BulkDecisionRequest,
    BulkReceiptIdsRequest,
    CurrencyConfirmRequest,
    DuplicateDecisionRequest,
    ManualDecisionRequest,
    ReviewDecisionRequest,
)
from backend.report_generator import generate_audit_report
from backend.auth import get_current_user
from backend.upload import save_receipt
from backend.ai_service import analyze_receipt_bytes, analyze_receipt_file
from ai_engine import warmup_ai_engine
from backend.normalizer import normalize_ai_result
from backend.verification import verify_receipt
from backend.duplicate_detector import (
    check_transaction_duplicate,
    detect_duplicates,
    detect_file_duplicates,
)
from backend.risk_engine import calculate_risk

if not logging.getLogger().handlers:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
logger = logging.getLogger("receiptshield.api")


def _serialize_receipt_response(record: dict) -> dict:
    hydrated = record["result"] or {}
    return {
        **hydrated,
        "receipt_id": record["receipt_id"],
        "created_at": record["created_at"],
        "date": hydrated.get("raw_receipt_date") or record.get("receipt_date"),
        "receipt_date": hydrated.get("receipt_date"),
        "receipt_date_valid": bool(hydrated.get("receipt_date_valid")),
        "raw_receipt_date": hydrated.get("raw_receipt_date"),
        "checked_at": hydrated.get("checked_at"),
        "review_status": record.get("review_status"),
        "reviewed_by": hydrated.get("reviewed_by", record.get("reviewed_by")),
        "reviewed_at": hydrated.get("reviewed_at", record.get("reviewed_at")),
        "review_note": record.get("review_note"),
        "duplicate_of": hydrated.get("duplicate_of", record.get("duplicate_of")),
        "duplicate_decision": record.get("duplicate_decision"),
        "system_decision": hydrated.get("system_decision"),
        "final_decision": hydrated.get("final_decision"),
        "decision_source": hydrated.get("decision_source"),
        "decision_reasons": hydrated.get("decision_reasons") or [],
        "decided_by": hydrated.get("decided_by"),
        "decided_at": hydrated.get("decided_at"),
        "rules_version": hydrated.get("rules_version"),
        "spot_check": bool(hydrated.get("spot_check")),
        "shadow_mode": bool(hydrated.get("shadow_mode", config.SHADOW_MODE)),
        "payout_status": hydrated.get("payout_status"),
        "paid_by": hydrated.get("paid_by"),
        "paid_at": hydrated.get("paid_at"),
        "deleted_at": hydrated.get("deleted_at", record.get("deleted_at")),
        "deleted_by": hydrated.get("deleted_by", record.get("deleted_by")),
        "purge_after": hydrated.get("purge_after", record.get("purge_after")),
        "days_left": hydrated.get("days_left"),
        "file_missing": bool(hydrated.get("file_missing", record.get("file_missing"))),
    }


def _snapshot_from_record(record: dict) -> dict:
    hydrated = record.get("result") or {}
    return {
        "final_decision": hydrated.get("final_decision") or record.get("final_decision"),
        "decision_source": hydrated.get("decision_source") or record.get("decision_source") or "system",
        "decided_by": hydrated.get("decided_by") or record.get("decided_by") or "system",
        "decided_at": hydrated.get("decided_at") or record.get("decided_at") or record.get("created_at"),
        "decision_note": record.get("decision_note") or record.get("review_note"),
        "spot_check": bool(hydrated.get("spot_check") or record.get("spot_check")),
        "review_status": record.get("review_status"),
        "reviewed_by": record.get("reviewed_by"),
        "reviewed_at": record.get("reviewed_at"),
        "review_note": record.get("review_note"),
        "duplicate_of": record.get("duplicate_of"),
        "duplicate_decision": record.get("duplicate_decision"),
        "duplicate_status": record.get("duplicate_status"),
    }


def _collect_current_matched_ids(record: dict) -> list[str]:
    result = record.get("result") or {}
    rec_dup = (result.get("receipt") or {}).get("duplicate") or {}
    ver_dup = (result.get("verification") or {}).get("duplicate") or {}
    ids: list[str] = []
    for m in rec_dup.get("matches") or []:
        mid = m.get("matched_receipt_id") if isinstance(m, dict) else None
        if mid and mid not in ids:
            ids.append(mid)
    for key in ("exact_file", "transaction", "visual_similarity"):
        entry = ver_dup.get(key)
        if isinstance(entry, dict) and entry.get("status") in {"MATCH", "POTENTIAL_MATCH"}:
            mid = entry.get("matched_receipt_id")
            if mid and mid not in ids:
                ids.append(mid)
    return ids


def _get_owned_receipt_or_raise(
    receipt_id: str,
    user: dict,
    *,
    include_deleted: bool = False,
    require_result: bool = True,
) -> dict:
    record = get_receipt_by_id(receipt_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    owner_uid = record.get("owner_uid") or record.get("user_id")
    if owner_uid != user["uid"]:
        raise HTTPException(
            status_code=403,
            detail="You do not have permission to access this receipt.",
        )
    if not include_deleted and record.get("deleted_at") is not None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    if require_result and record.get("result") is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return record


_SCHEDULER_LOCK_PATH = Path(tempfile.gettempdir()) / "receiptshield_purge_scheduler.lock"


@asynccontextmanager
async def lifespan(app: FastAPI):
    is_test_isolated = os.getenv("DISABLE_BACKGROUND_PURGE", "").strip() == "1"

    db_ok, db_msg = await run_in_threadpool(check_database_health)
    if db_ok:
        print("[startup] Database connectivity (SELECT 1): OK", flush=True)
    else:
        print(f"[startup] Database connectivity (SELECT 1): FAILED — {db_msg}", flush=True)

    if db_ok:
        try:
            await run_in_threadpool(initialize_db)
        except Exception as exc:
            logger.exception("Database schema initialization failed during startup")
            print(f"[startup] Schema initialization: FAILED ({type(exc).__name__}) — check backend/migrations/001_init.sql and SUPABASE_DB_URL", flush=True)

    schema_ok, schema_msg = (
        await run_in_threadpool(check_required_schema)
        if db_ok
        else (False, "Skipped schema check (database unreachable — check SUPABASE_DB_URL)")
    )
    if schema_ok:
        print("[startup] Required tables & columns (receipts, duplicate_dismissals, audit_log): OK", flush=True)
    else:
        print(f"[startup] Required tables & columns: FAILED — {schema_msg}", flush=True)

    if not is_test_isolated:
        st_ok, st_msg = await run_in_threadpool(lambda: check_storage_health(run_roundtrip=True))
        if st_ok:
            print(f"[startup] Supabase Storage bucket '{config.SUPABASE_BUCKET}' & upload/delete roundtrip: OK", flush=True)
        else:
            print(f"[startup] Supabase Storage bucket '{config.SUPABASE_BUCKET}' & roundtrip: FAILED — {st_msg}", flush=True)

        warmup_info = await run_in_threadpool(warmup_ai_engine)
        print(
            "[startup] AI engine warmup: gemini_ready=%s opencv_ready=%s warmup_ms=%s"
            % (
                warmup_info.get("gemini_client_ready"),
                warmup_info.get("opencv_ready"),
                warmup_info.get("warmup_ms"),
            ),
            flush=True,
        )

    scheduler: BackgroundScheduler | None = None
    lock_fh = None

    if not is_test_isolated:
        # Acquire single-instance OS file lock so --reload or multi-worker setups run one scheduler.
        try:
            lock_fh = open(_SCHEDULER_LOCK_PATH, "w", encoding="utf-8")
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            lock_fh.write(str(os.getpid()))
            lock_fh.flush()

            await run_in_threadpool(purge_expired)
            scheduler = BackgroundScheduler(timezone="UTC")
            scheduler.add_job(
                purge_expired,
                trigger=IntervalTrigger(hours=24),
                id="purge_expired_receipts",
                replace_existing=True,
                coalesce=True,
                max_instances=1,
            )
            scheduler.start()
        except BlockingIOError:
            if lock_fh is not None:
                lock_fh.close()
                lock_fh = None
        except Exception as exc:
            logger.exception("Purge scheduler setup warning")
            print(f"Purge scheduler setup warning: {type(exc).__name__}: {exc}", flush=True)

    try:
        yield
    finally:
        if scheduler is not None:
            try:
                scheduler.shutdown(wait=False)
            except Exception:
                pass
        if lock_fh is not None:
            try:
                fcntl.flock(lock_fh.fileno(), fcntl.LOCK_UN)
            except Exception:
                pass
            try:
                lock_fh.close()
            except Exception:
                pass


app = FastAPI(
    title="ReceiptShield API",
    description="AI-powered receipt intelligence and verification.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=["X-Request-ID", "Server-Timing"],
)


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    rid = request.headers.get("X-Request-ID", "").strip()[:32] or uuid.uuid4().hex[:12]
    request.state.request_id = rid
    response = await call_next(request)
    response.headers["X-Request-ID"] = rid
    return response


def _get_req_id(request: Request) -> str:
    return getattr(getattr(request, "state", None), "request_id", None) or uuid.uuid4().hex[:12]


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
    rid = _get_req_id(request)
    if exc.status_code >= 500:
        logger.error(
            "HTTP %s [request_id=%s] %s %s: %s",
            exc.status_code,
            rid,
            request.method,
            request.url.path,
            detail,
            exc_info=exc.__cause__ or exc,
        )
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail, "request_id": rid},
            headers={**(getattr(exc, "headers", None) or {}), "X-Request-ID": rid},
        )
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": detail},
        headers={**(getattr(exc, "headers", None) or {}), "X-Request-ID": rid},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    rid = _get_req_id(request)
    errors = exc.errors()
    messages = []
    for err in errors:
        msg = err.get("msg") or "Invalid request."
        loc = [str(part) for part in (err.get("loc") or []) if part != "body"]
        messages.append(f"{'.'.join(loc)}: {msg}" if loc else str(msg))
    detail = "; ".join(messages) if messages else "Invalid request payload."
    return JSONResponse(
        status_code=422,
        content={"detail": detail},
        headers={"X-Request-ID": rid},
    )


@app.exception_handler(StorageUnavailableError)
async def storage_exception_handler(request: Request, exc: StorageUnavailableError):
    rid = _get_req_id(request)
    logger.exception(
        "Storage unavailable [request_id=%s] %s %s",
        rid,
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=503,
        content={"detail": "Receipt storage service is temporarily unavailable.", "request_id": rid},
        headers={"X-Request-ID": rid},
    )


@app.exception_handler(psycopg.Error)
async def database_exception_handler(request: Request, exc: psycopg.Error):
    rid = _get_req_id(request)
    logger.exception(
        "Database error [request_id=%s] %s %s",
        rid,
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=503,
        content={"detail": "Database service is temporarily unavailable.", "request_id": rid},
        headers={"X-Request-ID": rid},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    rid = _get_req_id(request)
    logger.exception(
        "Unhandled exception [request_id=%s] %s %s",
        rid,
        request.method,
        request.url.path,
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error.", "request_id": rid},
        headers={"X-Request-ID": rid},
    )


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


@app.get("/api/health")
async def api_health_check():
    db_ok, _ = await run_in_threadpool(check_database_health)
    st_ok, _ = await run_in_threadpool(lambda: check_storage_health(run_roundtrip=False))
    overall_ok = db_ok and st_ok
    return JSONResponse(
        status_code=200 if overall_ok else 503,
        content={
            "status": "ok" if overall_ok else "failed",
            "database": "ok" if db_ok else "failed",
            "storage": "ok" if st_ok else "failed",
        },
    )


api_router = APIRouter(
    prefix="/api",
    dependencies=[Depends(get_current_user)],
)


@api_router.get("/me")
async def current_user(user: dict = Depends(get_current_user)):
    return {
        "uid": user["uid"],
        "authenticated": True,
    }


def _cleanup_uploaded_blob(upload_data: dict) -> None:
    try:
        delete_receipt_bytes(upload_data.get("stored_filename") or "")
    except Exception:
        pass


def _format_server_timing(timings: dict[str, Any]) -> str:
    metric_keys = [
        ("upload", "upload_ms"),
        ("preprocess", "preprocess_ms"),
        ("extract", "extract_ms"),
        ("tampering", "tampering_ms"),
        ("duplicate", "duplicate_ms"),
        ("verify", "verify_ms"),
        ("persist", "persist_ms"),
        ("total", "total_ms"),
    ]
    parts = []
    for name, key in metric_keys:
        val = timings.get(key)
        if val is not None:
            parts.append(f"{name};dur={float(val):.1f}")
    return ", ".join(parts)


async def _run_analyze_pipeline(
    upload_data: dict,
    user_id: str,
    emit_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
    *,
    upload_ms: float = 0.0,
    request_id: str | None = None,
    timings_out: dict[str, Any] | None = None,
) -> dict:
    pipeline_t0 = time.perf_counter()
    stage_timings: dict[str, Any] = {"upload_ms": round(float(upload_ms or 0.0), 1)}

    def _emit(stage: str, status: str, meta: dict[str, Any] | None = None) -> None:
        if status == "done" and isinstance(meta, dict) and "duration_ms" in meta:
            if stage == "preprocessing":
                stage_timings["preprocess_ms"] = meta["duration_ms"]
            elif stage == "extracting":
                stage_timings["extract_ms"] = meta["duration_ms"]
                if meta.get("model"):
                    stage_timings["model_used"] = meta.get("model")
            elif stage == "tampering":
                stage_timings["tampering_ms"] = meta["duration_ms"]
        if emit_stage is not None:
            emit_stage(stage, status, meta)

    _emit("preprocessing", "active", None)

    file_bytes = upload_data.get("file_bytes") or b""
    ext = upload_data.get("extension") or ""
    orig_name = upload_data.get("original_filename")

    def _run_file_dups() -> tuple[dict, float]:
        t0 = time.perf_counter()
        res = detect_file_duplicates(upload_data, user_id)
        return res, round((time.perf_counter() - t0) * 1000, 1)

    def _run_ai() -> tuple[dict, float]:
        t0 = time.perf_counter()
        res = analyze_receipt_bytes(
            file_bytes,
            ext,
            orig_name,
            _emit,
            analyze_receipt_file,
        )
        return res, round((time.perf_counter() - t0) * 1000, 1)

    # 1. Run AI analysis (uses ephemeral tempfile deleted in finally) concurrently with duplicate checks.
    (raw_ai_result, ai_total_ms), (file_dups, file_dup_ms) = await asyncio.gather(
        run_in_threadpool(_run_ai),
        run_in_threadpool(_run_file_dups),
    )
    upload_data.pop("file_bytes", None)
    raw_stage = raw_ai_result.get("_stage_timings") if isinstance(raw_ai_result, dict) else None
    if isinstance(raw_stage, dict):
        stage_timings.setdefault("preprocess_ms", raw_stage.get("preprocess_ms"))
        stage_timings.setdefault("extract_ms", raw_stage.get("extract_ms"))
        stage_timings.setdefault("tampering_ms", raw_stage.get("tampering_ms"))
        if raw_stage.get("model_used"):
            stage_timings["model_used"] = raw_stage["model_used"]
    stage_timings["ai_ms"] = ai_total_ms

    _emit("verifying", "active", None)
    t_ver0 = time.perf_counter()

    # 2. Convert flat AI output to canonical API structure and verify arithmetic/dates/tx duplicates.
    normalized = normalize_ai_result(raw_ai_result)
    receipt = normalized["receipt"]

    def _run_verify() -> tuple[dict, float]:
        t0 = time.perf_counter()
        res = verify_receipt(receipt)
        return res, round((time.perf_counter() - t0) * 1000, 1)

    def _run_tx_dup() -> tuple[dict, float]:
        t0 = time.perf_counter()
        res = check_transaction_duplicate(receipt, user_id)
        return res, round((time.perf_counter() - t0) * 1000, 1)

    (verification, verify_ms), (transaction_dup, tx_dup_ms) = await asyncio.gather(
        run_in_threadpool(_run_verify),
        run_in_threadpool(_run_tx_dup),
    )

    duplicates = {
        "exact_file": file_dups["exact_file"],
        "exact_file_history": file_dups.get("exact_file_history") or {"status": "NO_MATCH"},
        "transaction": transaction_dup,
        "visual_similarity": file_dups["visual_similarity"],
    }
    verification["duplicate"] = duplicates
    stage_timings["duplicate_ms"] = round(file_dup_ms + tx_dup_ms, 1)
    stage_timings["verify_ms"] = verify_ms
    _emit("verifying", "done", {"duration_ms": round((time.perf_counter() - t_ver0) * 1000, 1)})

    # 3. Calculate risk, automatic decision, and persist result.
    _emit("finalizing", "active", None)
    t_fin0 = time.perf_counter()

    risk = calculate_risk(
        verification,
        duplicates,
        normalized["tampering_analysis"],
        receipt,
    )

    source_metadata = normalized["source_metadata"]
    image_width = source_metadata.get("image_width")
    image_height = source_metadata.get("image_height")
    ocr_pages = (
        [{"page": 1, "width": int(image_width), "height": int(image_height)}]
        if image_width and image_height
        else []
    )

    decision_info = evaluate_system_decision(
        verification=verification,
        duplicates=duplicates,
        tampering_analysis=normalized["tampering_analysis"],
        receipt=receipt,
        risk=risk,
    )
    checked_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    result = {
        "receipt_id": upload_data["receipt_id"],
        "status": "COMPLETED",
        "checked_at": checked_at,
        "receipt": receipt,
        "ocr": {"pages": ocr_pages},
        "verification": verification,
        "tampering_analysis": normalized["tampering_analysis"],
        "risk": risk,
        "recommendation": risk.get("recommendation", ""),
        "parser_metadata": normalized["parser_metadata"],
        "source_metadata": normalized["source_metadata"],
        **decision_info,
    }

    def _persist() -> tuple[dict, float]:
        t0 = time.perf_counter()
        saved = persist_completed_receipt(upload_data, user_id, result)
        return _serialize_receipt_response(saved), round((time.perf_counter() - t0) * 1000, 1)

    final_payload, persist_ms = await run_in_threadpool(_persist)
    pipeline_ms = round((time.perf_counter() - pipeline_t0) * 1000, 1)
    stage_timings["persist_ms"] = persist_ms
    stage_timings["pipeline_ms"] = pipeline_ms
    stage_timings["total_ms"] = round(stage_timings["upload_ms"] + pipeline_ms, 1)
    if timings_out is not None:
        timings_out.update(stage_timings)

    logger.info(
        "[timing] upload_analyze request_id=%s receipt_id=%s upload_ms=%s preprocess_ms=%s "
        "extract_ms=%s tampering_ms=%s duplicate_ms=%s verify_ms=%s persist_ms=%s total_ms=%s model=%s",
        request_id or "-",
        upload_data["receipt_id"],
        stage_timings.get("upload_ms"),
        stage_timings.get("preprocess_ms"),
        stage_timings.get("extract_ms"),
        stage_timings.get("tampering_ms"),
        stage_timings.get("duplicate_ms"),
        stage_timings.get("verify_ms"),
        stage_timings.get("persist_ms"),
        stage_timings.get("total_ms"),
        stage_timings.get("model_used") or "-",
    )
    print(
        "[timing] upload_analyze receipt_id=%s upload_ms=%s preprocess_ms=%s extract_ms=%s "
        "tampering_ms=%s duplicate_ms=%s verify_ms=%s persist_ms=%s total_ms=%s"
        % (
            upload_data["receipt_id"],
            stage_timings.get("upload_ms"),
            stage_timings.get("preprocess_ms"),
            stage_timings.get("extract_ms"),
            stage_timings.get("tampering_ms"),
            stage_timings.get("duplicate_ms"),
            stage_timings.get("verify_ms"),
            stage_timings.get("persist_ms"),
            stage_timings.get("total_ms"),
        ),
        flush=True,
    )

    _emit(
        "finalizing",
        "done",
        {
            "duration_ms": round((time.perf_counter() - t_fin0) * 1000, 1),
            "total_ms": stage_timings["total_ms"],
            "timings": stage_timings,
        },
    )
    return final_payload


@api_router.post("/receipts/analyze")
async def analyze_uploaded_receipt(
    request: Request,
    response: Response,
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    rid = _get_req_id(request)
    user_id = user["uid"]

    # Validate and store the original upload.
    t_up0 = time.perf_counter()
    upload_data = await save_receipt(file, user_id)
    upload_ms = round((time.perf_counter() - t_up0) * 1000, 1)
    timings: dict[str, Any] = {}

    try:
        payload = await _run_analyze_pipeline(
            upload_data,
            user_id,
            upload_ms=upload_ms,
            request_id=rid,
            timings_out=timings,
        )
        server_timing = _format_server_timing(timings)
        if server_timing:
            response.headers["Server-Timing"] = server_timing
        return payload

    except HTTPException:
        # Clean up stored file if a known HTTPException happens mid-pipeline
        _cleanup_uploaded_blob(upload_data)
        raise

    except Exception as exc:
        _cleanup_uploaded_blob(upload_data)
        logger.exception("Receipt analysis failed [request_id=%s]", rid)

        raise HTTPException(
            status_code=500,
            detail="Receipt analysis failed. Please try again.",
        ) from exc


@api_router.post("/receipts/analyze/stream")
async def analyze_uploaded_receipt_stream(
    request: Request,
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    rid = _get_req_id(request)
    user_id = user["uid"]
    t_up0 = time.perf_counter()
    upload_data = await save_receipt(file, user_id)
    upload_ms = round((time.perf_counter() - t_up0) * 1000, 1)

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[tuple[str, dict] | None] = asyncio.Queue()

    def _enqueue(event_name: str, payload: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, (event_name, payload))

    def _emit_stage(stage: str, status: str, meta: dict[str, Any] | None = None) -> None:
        _enqueue("stage", {"stage": stage, "status": status, "meta": meta or {}})

    _enqueue("stage", {"stage": "uploading", "status": "done", "meta": {"duration_ms": upload_ms}})

    async def _worker() -> None:
        try:
            payload = await _run_analyze_pipeline(
                upload_data,
                user_id,
                emit_stage=_emit_stage,
                upload_ms=upload_ms,
                request_id=rid,
            )
            _enqueue("result", payload)
        except Exception as exc:
            _cleanup_uploaded_blob(upload_data)
            logger.exception("Streaming receipt analysis failed [request_id=%s]", rid)
            detail = exc.detail if isinstance(exc, HTTPException) else "Receipt analysis failed. Please try again."
            _enqueue("error", {"detail": str(detail), "request_id": rid})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    worker_task = asyncio.create_task(_worker())

    async def _event_stream():
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                event_name, payload = item
                yield f"event: {event_name}\ndata: {json.dumps(payload, default=str)}\n\n"
        finally:
            if not worker_task.done():
                worker_task.cancel()

    return StreamingResponse(
        _event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


_SORT_OPTIONS = {
    "checked_at",
    "checked_at_desc",
    "checked_at_asc",
    "receipt_date",
    "receipt_date_desc",
    "receipt_date_asc",
    "amount_desc",
    "amount_asc",
    "total_desc",
    "total_asc",
    "risk_desc",
    "risk_asc",
    "merchant_asc",
    "merchant_desc",
    "flags_desc",
    "flags_asc",
}


def _safe_csv_cell(val) -> str:
    if val is None:
        return ""
    text = str(val)
    if text and text[0] in ("=", "+", "@", "\t", "\r"):
        return "'" + text
    if text.startswith("-") and not text[1:].replace(".", "", 1).isdigit():
        return "'" + text
    return text


def _apply_manual_decision_for_record(
    record: dict,
    *,
    decision: str,
    note: str | None,
    user: dict,
    require_note_on_override: bool = True,
) -> dict:
    hydrated = record["result"] or {}
    dup_status = ((hydrated.get("receipt") or {}).get("duplicate") or {}).get("status")
    sys_dec = hydrated.get("system_decision") or record.get("system_decision")

    target_map = {
        "approved": "passed",
        "rejected": "rejected",
        "needs_review": "needs_review",
    }
    target_final = target_map[decision]
    cleaned_note = note.strip() if isinstance(note, str) and note.strip() else None

    if decision == "approved" and dup_status == "unresolved":
        raise HTTPException(status_code=409, detail="Resolve the duplicate first")

    is_override = (
        (sys_dec == "rejected" and target_final == "passed")
        or (sys_dec == "passed" and target_final == "rejected")
        or (bool(record.get("duplicate_of")) and target_final == "passed")
    )
    if require_note_on_override and is_override and not cleaned_note:
        raise HTTPException(
            status_code=422,
            detail="A note is required when overriding an automatic system decision.",
        )

    actor_label = user.get("email") or user.get("name") or user["uid"]
    decided_at = datetime.now(timezone.utc).isoformat()
    snapshot = _snapshot_from_record(record)
    clear_dup = bool(record.get("duplicate_of")) and target_final == "passed"
    spot_flag = False if target_final == "needs_review" else None

    return update_receipt_manual_decision(
        receipt_id=record["receipt_id"],
        user_id=user["uid"],
        final_decision=target_final,
        decided_by=actor_label,
        decided_at=decided_at,
        note=cleaned_note,
        snapshot=snapshot,
        spot_check=spot_flag,
        clear_duplicate_link=clear_dup,
    )


@api_router.get("/receipts")
async def receipt_history(
    status: str | None = Query(default=None),
    q: str | None = Query(default=None),
    receipt_date_from: str | None = Query(default=None),
    receipt_date_to: str | None = Query(default=None),
    checked_from: str | None = Query(default=None),
    checked_to: str | None = Query(default=None),
    currency: str | None = Query(default=None),
    amount_min: float | None = Query(default=None),
    amount_max: float | None = Query(default=None),
    decision_source: str | None = Query(default=None),
    reviewer: str | None = Query(default=None),
    flag_reason: str | None = Query(default=None),
    sort: str = Query(default="checked_at"),
    date_field: Literal["checked_at", "receipt_date"] = Query(default="checked_at"),
    date_from: str | None = Query(default=None, alias="from"),
    to: str | None = Query(default=None),
    page: int | None = Query(default=None, ge=1),
    page_size: int | None = Query(default=None, ge=1, le=200),
    user: dict = Depends(get_current_user),
):
    eff_sort = sort if sort in _SORT_OPTIONS else "checked_at"
    if (status or "").strip().lower() == "deleted":
        await run_in_threadpool(purge_expired)
    res = query_receipts(
        user["uid"],
        status=status,
        q=q,
        receipt_date_from=receipt_date_from,
        receipt_date_to=receipt_date_to,
        checked_from=checked_from,
        checked_to=checked_to,
        date_field=date_field,
        date_from=date_from,
        date_to=to,
        currency=currency,
        amount_min=amount_min,
        amount_max=amount_max,
        decision_source=decision_source,
        reviewer=reviewer,
        flag_reason=flag_reason,
        sort=eff_sort,
        page=page,
        page_size=page_size,
    )
    if page is not None or page_size is not None:
        return res
    return res["items"]


@api_router.get("/receipts/export")
async def export_receipts_csv(
    status: str | None = Query(default=None),
    q: str | None = Query(default=None),
    receipt_date_from: str | None = Query(default=None),
    receipt_date_to: str | None = Query(default=None),
    checked_from: str | None = Query(default=None),
    checked_to: str | None = Query(default=None),
    currency: str | None = Query(default=None),
    amount_min: float | None = Query(default=None),
    amount_max: float | None = Query(default=None),
    decision_source: str | None = Query(default=None),
    reviewer: str | None = Query(default=None),
    flag_reason: str | None = Query(default=None),
    sort: str = Query(default="checked_at"),
    ids: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    eff_sort = sort if sort in _SORT_OPTIONS else "checked_at"
    items = query_receipts(
        user["uid"],
        status=status,
        q=q,
        receipt_date_from=receipt_date_from,
        receipt_date_to=receipt_date_to,
        checked_from=checked_from,
        checked_to=checked_to,
        currency=currency,
        amount_min=amount_min,
        amount_max=amount_max,
        decision_source=decision_source,
        reviewer=reviewer,
        flag_reason=flag_reason,
        sort=eff_sort,
    )["items"]

    if ids:
        wanted = {part.strip() for part in ids.split(",") if part.strip()}
        items = [it for it in items if it.get("receipt_id") in wanted]

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "receipt_id",
        "merchant",
        "invoice_number",
        "receipt_date",
        "raw_receipt_date",
        "checked_at",
        "currency",
        "amount",
        "system_decision",
        "final_decision",
        "decision_source",
        "decided_by",
        "reviewed_at",
        "risk_score",
        "flags_count",
        "flag_reasons",
        "duplicate_status",
        "duplicate_of",
    ])
    for it in items:
        flags = _extract_item_flag_reasons(it)
        writer.writerow([
            _safe_csv_cell(it.get("receipt_id")),
            _safe_csv_cell(it.get("merchant")),
            _safe_csv_cell(it.get("invoice_number")),
            _safe_csv_cell(it.get("receipt_date") if it.get("receipt_date_valid") else ""),
            _safe_csv_cell(it.get("raw_receipt_date")),
            _safe_csv_cell(it.get("checked_at")),
            _safe_csv_cell(it.get("currency") or "UNCONFIRMED"),
            it.get("total") if it.get("total") is not None else "",
            _safe_csv_cell(it.get("system_decision")),
            _safe_csv_cell(it.get("final_decision")),
            _safe_csv_cell(it.get("decision_source")),
            _safe_csv_cell(it.get("decided_by")),
            _safe_csv_cell(it.get("reviewed_at")),
            (it.get("risk") or {}).get("score", 0),
            len(flags),
            _safe_csv_cell("; ".join(f["label"] for f in flags)),
            _safe_csv_cell(it.get("duplicate_status")),
            _safe_csv_cell(it.get("duplicate_of")),
        ])

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="receiptshield-receipts-export.csv"'
        },
    )


@api_router.post("/receipts/bulk-decision")
async def bulk_decide_receipts(
    body: BulkDecisionRequest,
    user: dict = Depends(get_current_user),
):
    cleaned_note = body.note.strip() if isinstance(body.note, str) and body.note.strip() else None
    if body.decision == "rejected" and not cleaned_note:
        raise HTTPException(
            status_code=422,
            detail="A note is required when rejecting receipts in bulk.",
        )

    seen_ids: list[str] = []
    for raw_id in body.ids:
        rid = str(raw_id or "").strip()
        if rid and rid not in seen_ids:
            seen_ids.append(rid)

    results = []
    succeeded = 0
    failed = 0

    for rid in seen_ids:
        record = get_receipt_by_id(rid)
        if record is None or record["result"] is None or record.get("deleted_at") is not None:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Receipt not found."})
            continue
        owner_uid = record.get("owner_uid") or record.get("user_id")
        if owner_uid != user["uid"]:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Permission denied."})
            continue
        try:
            updated = _apply_manual_decision_for_record(
                record,
                decision=body.decision,
                note=cleaned_note,
                user=user,
                require_note_on_override=True,
            )
            serialized = _serialize_receipt_response(updated)
            succeeded += 1
            results.append({
                "receipt_id": rid,
                "status": "updated",
                "final_decision": serialized.get("final_decision"),
                "receipt": serialized,
            })
        except HTTPException as exc:
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": str(exc.detail),
            })

    return {
        "total": len(seen_ids),
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
    }


def _dedupe_receipt_ids(raw_ids: list[str]) -> list[str]:
    seen_ids: list[str] = []
    for raw_id in raw_ids:
        rid = str(raw_id or "").strip()
        if rid and rid not in seen_ids:
            seen_ids.append(rid)
    return seen_ids


@api_router.post("/receipts/bulk-restore")
async def bulk_restore_deleted_receipts(
    body: BulkReceiptIdsRequest,
    user: dict = Depends(get_current_user),
):
    seen_ids = _dedupe_receipt_ids(body.ids)
    results = []
    succeeded = 0
    failed = 0

    for rid in seen_ids:
        record = get_receipt_by_id(rid)
        if record is None:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Receipt not found."})
            continue
        owner_uid = record.get("owner_uid") or record.get("user_id")
        if owner_uid != user["uid"]:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Permission denied."})
            continue
        if record.get("deleted_at") is None:
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": "Receipt is not in Recently deleted.",
            })
            continue
        try:
            restored = restore_receipt(rid, user["uid"])
            if restored is None:
                failed += 1
                results.append({"receipt_id": rid, "status": "failed", "detail": "Receipt not found."})
                continue
            succeeded += 1
            results.append({"receipt_id": rid, "status": "restored"})
        except Exception:
            logger.exception("Bulk restore failed for receipt_id=%s", rid)
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": "Could not restore receipt.",
            })

    return {
        "total": len(seen_ids),
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
    }


@api_router.post("/receipts/bulk-permanent-delete")
async def bulk_permanent_delete_receipts(
    body: BulkReceiptIdsRequest,
    user: dict = Depends(get_current_user),
):
    seen_ids = _dedupe_receipt_ids(body.ids)
    results = []
    succeeded = 0
    failed = 0

    for rid in seen_ids:
        record = get_receipt_by_id(rid)
        if record is None:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Receipt not found."})
            continue
        owner_uid = record.get("owner_uid") or record.get("user_id")
        if owner_uid != user["uid"]:
            failed += 1
            results.append({"receipt_id": rid, "status": "failed", "detail": "Permission denied."})
            continue
        if record.get("deleted_at") is None:
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": "Only receipts already in Recently deleted can be permanently deleted.",
            })
            continue
        try:
            res = permanent_delete_receipt(rid, user["uid"])
            if res is None or res.get("not_in_trash"):
                failed += 1
                results.append({
                    "receipt_id": rid,
                    "status": "failed",
                    "detail": "Receipt not found in Recently deleted.",
                })
                continue
            succeeded += 1
            results.append({"receipt_id": rid, "status": "deleted"})
        except StorageUnavailableError:
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": "Could not remove file from Supabase Storage; receipt kept in Recently deleted.",
            })
        except Exception:
            logger.exception("Bulk permanent delete failed for receipt_id=%s", rid)
            failed += 1
            results.append({
                "receipt_id": rid,
                "status": "failed",
                "detail": "Could not permanently delete receipt.",
            })

    return {
        "total": len(seen_ids),
        "succeeded": succeeded,
        "failed": failed,
        "results": results,
    }


@api_router.get("/dashboard/stats")
async def dashboard_stats(user: dict = Depends(get_current_user)):
    return get_dashboard_stats(user["uid"])


@api_router.get("/stats")
async def period_stats(
    date_from: str | None = Query(default=None, alias="from"),
    to: str | None = Query(default=None),
    compare: bool = Query(default=False),
    user: dict = Depends(get_current_user),
):
    return get_period_stats(
        user["uid"],
        date_from=date_from,
        date_to=to,
        compare=compare,
    )


@api_router.get("/stats/timeseries")
async def stats_timeseries(
    date_from: str | None = Query(default=None, alias="from"),
    to: str | None = Query(default=None),
    bucket: Literal["day", "week"] = Query(default="day"),
    group_by: Literal["decision"] = Query(default="decision"),
    user: dict = Depends(get_current_user),
):
    return get_stats_timeseries(
        user["uid"],
        date_from=date_from,
        date_to=to,
        bucket=bucket,
        group_by=group_by,
    )


@api_router.get("/stats/flag-reasons")
async def stats_flag_reasons(
    date_from: str | None = Query(default=None, alias="from"),
    to: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    return get_stats_flag_reasons(
        user["uid"],
        date_from=date_from,
        date_to=to,
    )


@api_router.get("/receipts/{receipt_id}")
async def receipt_details(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user, include_deleted=True)
    return _serialize_receipt_response(record)


@api_router.api_route("/receipts/{receipt_id}/review", methods=["PATCH", "POST"])
async def review_receipt_decision(
    receipt_id: str,
    body: ReviewDecisionRequest,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)

    dup_status = (
        (record["result"].get("receipt") or {}).get("duplicate") or {}
    ).get("status")
    if body.decision == "approved" and dup_status == "unresolved":
        raise HTTPException(status_code=409, detail="Resolve the duplicate first")

    cleaned_note = (
        body.note.strip()
        if isinstance(body.note, str) and body.note.strip()
        else None
    )

    if body.decision in {"approved", "rejected"}:
        reviewer_label = user.get("email") or user.get("name") or user["uid"]
        reviewed_at = datetime.now(timezone.utc).isoformat()
        target_final = "passed" if body.decision == "approved" else "rejected"
        updated = update_receipt_manual_decision(
            receipt_id=receipt_id,
            user_id=user["uid"],
            final_decision=target_final,
            decided_by=reviewer_label,
            decided_at=reviewed_at,
            note=cleaned_note,
            snapshot=_snapshot_from_record(record),
        )
    else:
        updated = undo_receipt_manual_decision(receipt_id, user["uid"])

    return _serialize_receipt_response(updated)


@api_router.post("/receipts/{receipt_id}/decision")
async def decide_receipt(
    receipt_id: str,
    body: ManualDecisionRequest,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)
    updated = _apply_manual_decision_for_record(
        record,
        decision=body.decision,
        note=body.note,
        user=user,
        require_note_on_override=True,
    )
    return _serialize_receipt_response(updated)


@api_router.post("/receipts/{receipt_id}/decision/undo")
async def undo_receipt_decision(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    _get_owned_receipt_or_raise(receipt_id, user)
    updated = undo_receipt_manual_decision(receipt_id, user["uid"])
    return _serialize_receipt_response(updated)


@api_router.patch("/receipts/{receipt_id}/currency")
async def confirm_receipt_currency_endpoint(
    receipt_id: str,
    body: CurrencyConfirmRequest,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)
    code, is_valid = validate_currency_code(body.currency)
    if not is_valid or not code:
        raise HTTPException(status_code=422, detail="Provide a valid 3-letter ISO 4217 currency code.")

    updated_result = copy.deepcopy(record["result"])
    rec = dict(updated_result.get("receipt") or {})
    rec.setdefault("detected_currency", rec.get("currency"))
    rec.setdefault("detected_currency_symbol", rec.get("currency_symbol"))
    symbol = PREFERRED_SYMBOLS.get(code) or rec.get("currency_symbol")
    rec["currency"] = code
    rec["currency_symbol"] = symbol
    rec["currency_confidence"] = "confirmed"
    rec["currency_needs_review"] = False
    rec["uncertain_fields"] = [f for f in (rec.get("uncertain_fields") or []) if f != "currency"]
    updated_result["receipt"] = rec

    refreshed_ver = verify_receipt(rec)
    existing_dup = (updated_result.get("verification") or {}).get("duplicate") or {}
    refreshed_ver["duplicate"] = existing_dup
    updated_result["verification"] = refreshed_ver

    refreshed_risk = calculate_risk(
        refreshed_ver,
        existing_dup,
        updated_result.get("tampering_analysis"),
        rec,
    )
    updated_result["risk"] = refreshed_risk
    updated_result["recommendation"] = refreshed_risk.get("recommendation", "")

    eval_out = evaluate_system_decision(
        verification=refreshed_ver,
        duplicates=existing_dup,
        tampering_analysis=updated_result.get("tampering_analysis"),
        receipt=rec,
        risk=refreshed_risk,
        shadow_mode=config.SHADOW_MODE,
        spot_check_percent=0.0,
    )
    actor_label = user.get("email") or user.get("name") or user["uid"]
    confirmed_at = datetime.now(timezone.utc).isoformat()

    updated = update_receipt_currency_and_result(
        receipt_id=receipt_id,
        user_id=user["uid"],
        currency=code,
        currency_symbol=symbol,
        confirmed_by=actor_label,
        confirmed_at=confirmed_at,
        updated_result=updated_result,
        final_decision=eval_out["final_decision"],
        decision_source="user",
        decision_reasons=eval_out["decision_reasons"],
    )
    return _serialize_receipt_response(updated)


@api_router.post("/receipts/{receipt_id}/payout")
async def payout_receipt(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)
    hydrated = record["result"] or {}
    final_dec = hydrated.get("final_decision")
    is_dup = bool(hydrated.get("duplicate_of") or record.get("duplicate_of"))
    if is_dup or final_dec not in {"passed", "approved"}:
        raise HTTPException(
            status_code=409,
            detail="Only receipts with final_decision 'passed' or 'approved' can be paid out.",
        )

    actor_label = user.get("email") or user.get("name") or user["uid"]
    paid_at = datetime.now(timezone.utc).isoformat()
    updated = mark_receipt_paid_out(
        receipt_id=receipt_id,
        user_id=user["uid"],
        paid_by=actor_label,
        paid_at=paid_at,
    )
    return _serialize_receipt_response(updated)


@api_router.post("/receipts/{receipt_id}/duplicate-decision")
async def resolve_receipt_duplicate(
    receipt_id: str,
    body: DuplicateDecisionRequest,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)
    actor_label = user.get("email") or user.get("name") or user["uid"]
    decided_at = datetime.now(timezone.utc).isoformat()

    updated_result = copy.deepcopy(record["result"])
    existing_ver = updated_result.setdefault("verification", {})
    existing_dup = copy.deepcopy(existing_ver.get("duplicate") or {})
    existing_risk = copy.deepcopy(updated_result.get("risk") or {})
    snapshot = {
        "duplicate": existing_dup,
        "risk": existing_risk,
        "recommendation": updated_result.get("recommendation", ""),
        "final_decision": updated_result.get("final_decision") or record.get("final_decision"),
        "decision_source": updated_result.get("decision_source") or record.get("decision_source") or "system",
        "decided_by": updated_result.get("decided_by") or record.get("decided_by") or "system",
        "decided_at": updated_result.get("decided_at") or record.get("decided_at") or record.get("created_at"),
        "duplicate_of": record.get("duplicate_of"),
        "decision_reasons": updated_result.get("decision_reasons") or [],
    }

    if body.decision == "duplicate":
        if body.original_id == receipt_id:
            raise HTTPException(
                status_code=422,
                detail="A receipt cannot be marked as a duplicate of itself.",
            )
        orig_record = get_receipt_by_id(body.original_id)
        if orig_record is None:
            hist_match = list_audit_logs(user["uid"], receipt_id=body.original_id, page_size=1).get("items") or []
            if not hist_match:
                raise HTTPException(status_code=404, detail="Original receipt not found.")
        elif (orig_record.get("owner_uid") or orig_record.get("user_id")) != user["uid"]:
            raise HTTPException(
                status_code=403,
                detail="You do not have permission to link that original receipt.",
            )

        updated_reasons = list(updated_result.get("decision_reasons") or [])
        if not any(r.get("key") == "duplicate_of" for r in updated_reasons if isinstance(r, dict)):
            updated_reasons.append({
                "key": "duplicate_of",
                "reason": f"Confirmed as duplicate of {body.original_id}.",
                "points": config.RISK_POINTS["exact_duplicate"],
            })

        updated = update_receipt_duplicate_decision(
            receipt_id=receipt_id,
            user_id=user["uid"],
            duplicate_status="duplicate",
            duplicate_decision="duplicate",
            duplicate_of=body.original_id,
            duplicate_note=body.note,
            duplicate_decided_by=actor_label,
            duplicate_decided_at=decided_at,
            snapshot=snapshot,
            dismissed_ids=None,
            updated_result=updated_result,
            final_decision="rejected",
            decision_source="user",
            decision_reasons=updated_reasons,
        )
        return _serialize_receipt_response(updated)

    # decision == "not_duplicate"
    dismissed_ids = _collect_current_matched_ids(record)
    if body.original_id and body.original_id not in dismissed_ids and body.original_id != receipt_id:
        dismissed_ids.append(body.original_id)

    cleared_dup = copy.deepcopy(existing_dup)
    for key in ("exact_file", "transaction", "visual_similarity"):
        entry = cleared_dup.get(key)
        if isinstance(entry, dict) and entry.get("status") in {"MATCH", "POTENTIAL_MATCH"}:
            entry["status"] = "CLEAR"
            entry["matched_receipt_id"] = None
            if key == "transaction":
                entry["message"] = "Marked as not a duplicate by reviewer."

    existing_ver["duplicate"] = cleared_dup
    recalculated_risk = calculate_risk(
        existing_ver,
        cleared_dup,
        updated_result.get("tampering_analysis"),
        updated_result.get("receipt"),
    )
    updated_result["risk"] = recalculated_risk
    updated_result["recommendation"] = recalculated_risk.get("recommendation", "")

    eval_out = evaluate_system_decision(
        verification=existing_ver,
        duplicates=cleared_dup,
        tampering_analysis=updated_result.get("tampering_analysis"),
        receipt=updated_result.get("receipt"),
        risk=recalculated_risk,
        shadow_mode=config.SHADOW_MODE,
        spot_check_percent=0.0,
    )

    updated = update_receipt_duplicate_decision(
        receipt_id=receipt_id,
        user_id=user["uid"],
        duplicate_status="not_duplicate",
        duplicate_decision="not_duplicate",
        duplicate_of=None,
        duplicate_note=body.note,
        duplicate_decided_by=actor_label,
        duplicate_decided_at=decided_at,
        snapshot=snapshot,
        dismissed_ids=dismissed_ids,
        updated_result=updated_result,
        final_decision=eval_out["final_decision"],
        decision_source="user",
        decision_reasons=eval_out["decision_reasons"],
    )
    return _serialize_receipt_response(updated)


@api_router.post("/receipts/{receipt_id}/duplicate-decision/undo")
async def undo_receipt_duplicate_decision(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user)
    restored_result = copy.deepcopy(record["result"])
    raw_snapshot = record.get("duplicate_snapshot_json")

    restored_final = None
    restored_source = None
    restored_by = None
    restored_at = None
    restored_dup_of = None
    restored_reasons = None

    if raw_snapshot:
        try:
            snap = json.loads(raw_snapshot)
            restored_dup = snap.get("duplicate") or {}
            restored_result.setdefault("verification", {})["duplicate"] = restored_dup
            restored_risk = snap.get("risk") or calculate_risk(
                restored_result["verification"],
                restored_dup,
                restored_result.get("tampering_analysis"),
                restored_result.get("receipt"),
            )
            restored_result["risk"] = restored_risk
            restored_result["recommendation"] = snap.get(
                "recommendation", restored_risk.get("recommendation", "")
            )
            restored_final = snap.get("final_decision")
            restored_source = snap.get("decision_source")
            restored_by = snap.get("decided_by")
            restored_at = snap.get("decided_at")
            restored_dup_of = snap.get("duplicate_of")
            restored_reasons = snap.get("decision_reasons")
        except Exception:
            raw_snapshot = None

    if not raw_snapshot:
        fallback_bytes = None
        if record.get("stored_filename") and not record.get("file_missing"):
            try:
                fallback_bytes = read_receipt_bytes(record["stored_filename"])
            except StorageUnavailableError:
                fallback_bytes = None
        ext = Path(str(record.get("original_filename") or "")).suffix.lower()
        restored_dup = detect_duplicates(
            {
                "sha256": record.get("sha256"),
                "visual_dhash": record.get("visual_dhash"),
                "file_bytes": fallback_bytes,
                "extension": ext,
            },
            restored_result.get("receipt") or {},
            user["uid"],
            exclude_receipt_id=receipt_id,
        )
        restored_result.setdefault("verification", {})["duplicate"] = restored_dup
        restored_risk = calculate_risk(
            restored_result["verification"],
            restored_dup,
            restored_result.get("tampering_analysis"),
            restored_result.get("receipt"),
        )
        restored_result["risk"] = restored_risk
        restored_result["recommendation"] = restored_risk.get("recommendation", "")
        eval_out = evaluate_system_decision(
            verification=restored_result["verification"],
            duplicates=restored_dup,
            tampering_analysis=restored_result.get("tampering_analysis"),
            receipt=restored_result.get("receipt"),
            risk=restored_risk,
            shadow_mode=config.SHADOW_MODE,
            spot_check_percent=0.0,
        )
        restored_final = eval_out["final_decision"]
        restored_source = "system"
        restored_by = "system"
        restored_at = record.get("created_at")
        restored_dup_of = eval_out.get("duplicate_of")
        restored_reasons = eval_out["decision_reasons"]

    ver_dup = (restored_result.get("verification") or {}).get("duplicate") or {}
    has_match = any(
        isinstance(ver_dup.get(k), dict)
        and ver_dup[k].get("status") in {"MATCH", "POTENTIAL_MATCH"}
        for k in ("exact_file", "transaction", "visual_similarity")
    )
    restored_status = "unresolved" if has_match else "clear"

    updated = clear_receipt_duplicate_decision(
        receipt_id=receipt_id,
        user_id=user["uid"],
        restored_result=restored_result,
        restored_status=restored_status,
        restored_final_decision=restored_final,
        restored_decision_source=restored_source,
        restored_decided_by=restored_by,
        restored_decided_at=restored_at,
        restored_duplicate_of=restored_dup_of,
        restored_decision_reasons=restored_reasons,
    )
    return _serialize_receipt_response(updated)


@api_router.get("/receipts/{receipt_id}/file")
async def receipt_original_file(
    receipt_id: str,
    format: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user, include_deleted=True, require_result=False)
    stored_key = record.get("stored_filename") or ""
    if bool(record.get("file_missing")) or not stored_key:
        raise HTTPException(status_code=404, detail="Receipt file not found.")

    try:
        signed_url = create_signed_download_url(
            stored_key,
            expires_in=config.SIGNED_URL_TTL_SECONDS,
        )
    except StorageUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail="Receipt storage service is unavailable.",
        ) from exc

    if format == "json":
        return {
            "signed_url": signed_url,
            "expires_in": config.SIGNED_URL_TTL_SECONDS,
            "content_type": record.get("file_type"),
            "filename": record.get("original_filename"),
        }

    return RedirectResponse(url=signed_url, status_code=307)


@api_router.get("/receipts/{receipt_id}/report")
async def receipt_audit_report(
    receipt_id: str,
    format: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user, include_deleted=False, require_result=True)

    pdf_bytes = generate_audit_report({
        **record["result"],
        "receipt_id": record["receipt_id"],
        "review_status": record.get("review_status"),
        "reviewed_by": record.get("reviewed_by"),
        "reviewed_at": record.get("reviewed_at"),
        "review_note": record.get("review_note"),
        "duplicate_of": record.get("duplicate_of"),
        "duplicate_decision": record.get("duplicate_decision"),
    })

    report_key = build_report_storage_key(user["uid"], receipt_id)
    report_filename = f"ReceiptShield-{receipt_id}.pdf"
    try:
        save_receipt_bytes(
            pdf_bytes,
            report_key,
            "application/pdf",
            upsert=True,
        )
        signed_url = create_signed_download_url(
            report_key,
            expires_in=config.SIGNED_URL_TTL_SECONDS,
            download_filename=report_filename,
        )
    except StorageUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail="Report storage service is unavailable.",
        ) from exc

    if format == "json":
        return {
            "signed_url": signed_url,
            "expires_in": config.SIGNED_URL_TTL_SECONDS,
            "content_type": "application/pdf",
            "filename": report_filename,
        }

    return RedirectResponse(url=signed_url, status_code=307)


@api_router.delete("/receipts/{receipt_id}")
async def soft_remove_receipt(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    _get_owned_receipt_or_raise(receipt_id, user, include_deleted=False, require_result=False)
    deleted = soft_delete_receipt(receipt_id, user["uid"])
    if deleted is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return deleted


@api_router.post("/receipts/{receipt_id}/restore")
async def restore_deleted_receipt(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user, include_deleted=True, require_result=False)
    if record.get("deleted_at") is None:
        raise HTTPException(status_code=409, detail="Receipt is not in Recently deleted.")
    restored = restore_receipt(receipt_id, user["uid"])
    if restored is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return _serialize_receipt_response(restored)


@api_router.delete("/receipts/{receipt_id}/permanent")
async def permanent_remove_receipt(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = _get_owned_receipt_or_raise(receipt_id, user, include_deleted=True, require_result=False)
    if record.get("deleted_at") is None:
        raise HTTPException(
            status_code=409,
            detail="Only receipts already in Recently deleted can be permanently deleted.",
        )
    try:
        res = permanent_delete_receipt(receipt_id, user["uid"])
    except StorageUnavailableError as exc:
        raise HTTPException(
            status_code=503,
            detail="Could not remove file from Supabase Storage; receipt kept in Recently deleted.",
        ) from exc
    if res is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return res


@api_router.get("/audit")
async def list_my_audit_log(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    action: str | None = Query(default=None),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
    q: str | None = Query(default=None),
    receipt_id: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    return list_audit_logs(
        user["uid"],
        page=page,
        page_size=page_size,
        action=action,
        date_from=date_from,
        date_to=date_to,
        q=q,
        receipt_id=receipt_id,
    )


@api_router.get("/audit/export")
async def export_my_audit_log_csv(
    action: str | None = Query(default=None),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
    q: str | None = Query(default=None),
    receipt_id: str | None = Query(default=None),
    user: dict = Depends(get_current_user),
):
    items = export_audit_logs(
        user["uid"],
        action=action,
        date_from=date_from,
        date_to=date_to,
        q=q,
        receipt_id=receipt_id,
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Time",
        "Action",
        "Receipt ID",
        "Merchant",
        "Amount",
        "Currency",
        "Decision",
        "Decision Source",
        "Risk Score",
        "Actor",
        "Reason Codes",
        "File SHA-256",
        "Perceptual Hash",
        "Perceptual Hash Algorithm",
    ])
    for item in items:
        actor_raw = str(item.get("actor") or "")
        actor_label = "System" if actor_raw.lower() == "system" else "You"
        writer.writerow([
            _safe_csv_cell(item.get("created_at")),
            _safe_csv_cell(item.get("action")),
            _safe_csv_cell(item.get("receipt_id")),
            _safe_csv_cell(item.get("merchant_name")),
            _safe_csv_cell(item.get("amount")),
            _safe_csv_cell(item.get("currency")),
            _safe_csv_cell(item.get("decision")),
            _safe_csv_cell(item.get("decision_source")),
            _safe_csv_cell(item.get("risk_score")),
            _safe_csv_cell(actor_label),
            _safe_csv_cell(", ".join(item.get("reason_codes") or [])),
            _safe_csv_cell(item.get("file_hash_sha256")),
            _safe_csv_cell(item.get("perceptual_hash")),
            _safe_csv_cell(item.get("perceptual_hash_algo")),
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="receiptshield-activity-log.csv"'},
    )


app.include_router(api_router)