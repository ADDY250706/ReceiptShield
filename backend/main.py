from contextlib import asynccontextmanager
from pathlib import Path

from fastapi.responses import FileResponse, Response

from backend.database import (
    initialize_db,
    create_receipt,
    update_receipt_result,
    list_receipts,
    get_receipt,
    get_dashboard_stats,
)
from backend.report_generator import generate_audit_report

from dotenv import load_dotenv
from fastapi import (
    FastAPI,
    APIRouter,
    Depends,
    File,
    HTTPException,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

PROJECT_ROOT = Path(__file__).resolve().parent.parent
load_dotenv(PROJECT_ROOT / ".env")

from backend.auth import get_current_user
from backend.upload import save_receipt
from backend.ai_service import analyze_receipt_file
from backend.normalizer import normalize_ai_result
from backend.verification import verify_receipt
from backend.duplicate_detector import detect_duplicates
from backend.risk_engine import calculate_risk


@asynccontextmanager
async def lifespan(app: FastAPI):
    initialize_db()
    yield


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
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.get("/health")
async def health_check():
    return {"status": "healthy"}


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


@api_router.post("/receipts/analyze")
async def analyze_uploaded_receipt(
    file: UploadFile = File(...),
    user: dict = Depends(get_current_user),
):
    user_id = user["uid"]

    # 1. Validate and store the original upload.
    upload_data = await save_receipt(file)

    try:
        # 2. Run Gemini extraction and visual analysis off the event loop.
        raw_ai_result = await run_in_threadpool(
            analyze_receipt_file,
            upload_data["stored_path"],
        )

        # 3. Convert Isha's flat AI output to our API structure.
        normalized = normalize_ai_result(raw_ai_result)
        receipt = normalized["receipt"]

        # 4. Run independent financial checks.
        verification = verify_receipt(receipt)

        # 5. Check duplicates BEFORE inserting this receipt.
        duplicates = detect_duplicates(
            upload_data,
            receipt,
            user_id,
        )

        verification["duplicate"] = duplicates

        # 6. Calculate explainable review risk.
        risk = calculate_risk(
            verification,
            duplicates,
            normalized["tampering_analysis"],
            receipt,
        )

        source_metadata = normalized["source_metadata"]

        image_width = source_metadata.get("image_width")
        image_height = source_metadata.get("image_height")

        ocr_pages = []

        if image_width and image_height:
            ocr_pages.append({
                "page": 1,
                "width": int(image_width),
                "height": int(image_height),
            })

        result = {
            "receipt_id": upload_data["receipt_id"],
            "status": "COMPLETED",
            "receipt": receipt,
            # The current AI output doesn't provide raw OCR text or page data.
            # Raw OCR text is unavailable, but original image dimensions are preserved.
            "ocr": {"pages": ocr_pages},
            "verification": verification,
            "tampering_analysis": normalized["tampering_analysis"],
            "risk": risk,
            "recommendation": risk.get("recommendation", ""),
            "parser_metadata": normalized["parser_metadata"],
            "source_metadata": normalized["source_metadata"],
        }

        # 7. Persist only after analysis has succeeded.
        create_receipt(upload_data, user_id)
        update_receipt_result(
            upload_data["receipt_id"],
            user_id,
            result,
            status="COMPLETED",
        )

        return result

    except HTTPException:
        raise

    except Exception as exc:
        # Do not expose internal AI, database, or credential errors.
        stored_path = Path(upload_data["stored_path"])
        stored_path.unlink(missing_ok=True)

        print(f"Receipt analysis failed: {type(exc).__name__}: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Receipt analysis failed. Please try again.",
        )


@api_router.get("/receipts")
async def receipt_history(user: dict = Depends(get_current_user)):
    return list_receipts(user["uid"])


@api_router.get("/dashboard/stats")
async def dashboard_stats(user: dict = Depends(get_current_user)):
    return get_dashboard_stats(user["uid"])


@api_router.get("/receipts/{receipt_id}")
async def receipt_details(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = get_receipt(receipt_id, user["uid"])

    if record is None or record["result"] is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")

    return {
        **record["result"],
        "receipt_id": record["receipt_id"],
        "created_at": record["created_at"],
    }


@api_router.get("/receipts/{receipt_id}/file")
async def receipt_original_file(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = get_receipt(receipt_id, user["uid"])

    if record is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")

    originals_dir = (PROJECT_ROOT / "storage" / "originals").resolve()
    file_path = (originals_dir / record["stored_filename"]).resolve()

    # Ensure the stored path cannot escape the originals directory.
    if file_path.parent != originals_dir or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Receipt file not found.")

    return FileResponse(
        path=file_path,
        media_type=record["file_type"],
        filename=record["original_filename"],
    )


@api_router.get("/receipts/{receipt_id}/report")
async def receipt_audit_report(
    receipt_id: str,
    user: dict = Depends(get_current_user),
):
    record = get_receipt(receipt_id, user["uid"])

    if record is None or record["result"] is None:
        raise HTTPException(status_code=404, detail="Receipt not found.")

    pdf_bytes = generate_audit_report(record["result"])

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": (
                f'attachment; filename="ReceiptShield-{receipt_id}.pdf"'
            )
        },
    )

app.include_router(api_router)