from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable, Union

import cv2
import numpy as np
from google import genai
from google.genai import types

from dotenv import load_dotenv

_CURRENT_DIR = Path(__file__).resolve().parent
load_dotenv(_CURRENT_DIR / ".env")
load_dotenv(_CURRENT_DIR.parent / ".env")

try:
    import pymupdf as fitz  # PyMuPDF for PDF rendering
except ImportError:
    fitz = None

try:
    from .receipt_parser import parse_receipt
    from .tampering_detector import analyze_tampering
except ImportError:
    from receipt_parser import parse_receipt
    from tampering_detector import analyze_tampering

load_dotenv()

PRIMARY_MODEL = "gemini-3.5-flash-lite"
FALLBACK_MODELS = [
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash",
]
VISION_MAX_DIMENSION = 1280
VISION_JPEG_QUALITY = 85
GEMINI_PRIMARY_TIMEOUT_MS = 14000
GEMINI_FALLBACK_TIMEOUT_MS = 22000
_CLIENT_LOCK = threading.Lock()
_CACHED_CLIENT: genai.Client | None = None


PROMPT = """
You are an expert receipt parser.
Extract all visible text and structured fields from this receipt image.

Return ONLY a valid JSON object matching this exact schema:
{
  "merchant_name": string | null,
  "receipt_number": string | null,
  "date": string | null,
  "time": string | null,
  "currency": string | null,
  "currency_symbol": string | null,
  "currency_confidence": number | null,
  "subtotal": number | string | null,
  "discount": number | string | null,
  "tax_rate": string | null,
  "tax": number | string | null,
  "tax_breakdown": [
    {
      "name": string,
      "rate": string | null,
      "amount": number | string | null
    }
  ],
  "additional_charges": number | string | null,
  "round_off": number | string | null,
  "tip": number | string | null,
  "total": number | string | null,
  "payment_method": string | null,
  "items": [
    {
      "name": string,
      "quantity": number | null,
      "unit_price": number | string | null,
      "amount": number | string | null
    }
  ],
  "raw_text": string,
  "confidence": {
    "merchant_name": number,
    "receipt_number": number,
    "date": number,
    "currency": number,
    "subtotal": number,
    "tax": number,
    "total": number
  }
}

Rules:
- Read carefully from the receipt image.
- Use null if a field is genuinely missing or unreadable.
- Currency detection and contextual inference rules:
  - Set "currency" to the 3-letter ISO 4217 code (e.g. "INR", "USD", "EUR", "GBP", "AED", "JPY", "CNY", "CAD", "AUD", "SGD") ONLY when clear from unambiguous printed symbols/codes/words (e.g. ₹ / Rs. / Rs / INR -> "INR"; € / EUR -> "EUR"; £ / GBP -> "GBP"; AED / DHS -> "AED"; US$ / USD -> "USD"; CA$ / CAD -> "CAD"; A$ / AUD -> "AUD"; S$ / SGD -> "SGD") OR when a printed symbol agrees with clear country/address/tax cues:
    * US ("$" + US state & ZIP, "USA"/"United States", or "Sales Tax") -> "USD" with high "currency_confidence" (>= 0.90).
    * Canada ("$" + "Canada", Canadian province/postal code, "HST", "PST", "QST", or "GST/HST") -> "CAD" with high "currency_confidence" (>= 0.90).
    * Australia ("$" + "Australia"/"ABN") -> "AUD"; Singapore ("$" + "Singapore"/"UEN") -> "SGD".
    * India (₹/Rs., "GSTIN", "CGST", "SGST", "IGST", Indian PIN code, or "+91") -> "INR".
    * UK (£, "+44", UK postcode) -> "GBP"; Eurozone (€, EUR) -> "EUR".
  - Phone "+1" alone is shared by both the US and Canada: NEVER infer "USD" from "$" + "+1" without a US state/ZIP, "USA", or "Sales Tax" (nor "CAD" without Canadian cues).
  - Set "currency_symbol" to the exact printed symbol/token as shown on the receipt (e.g. "₹", "Rs.", "Rs", "$", "US$", "CA$", "€", "£", "¥", "AED"), or null if none is printed.
  - NEVER silently default to "USD". If only an ambiguous "$" or "¥" appears without clear disambiguating country/address/tax cues, set "currency" to null, keep "currency_symbol" as "$" or "¥", and set "currency_confidence" low (e.g. 0.3).
  - If no currency symbol, code, or clear country context exists, set both "currency" and "currency_symbol" to null and "currency_confidence" to 0.0.
- For amounts, extract clean numeric values preserving exact decimals shown (for European numbers like 1.234,56 convert to 1234.56 or keep the exact printed numeric string; handle Indian grouping like 1,23,456.00 accurately). For zero-decimal currencies like JPY or KRW do not invent decimals.
- Discounts, taxes, and adjustments:
  - Always extract any printed discount (e.g. "Discount 50% 475.00" or "-475.00") into "discount" as a positive number (e.g. 475.00).
  - Always list EVERY separate printed tax and charge line (e.g. VAT, Service Tax, GST, CGST, SGST, IGST, Service Charge, Round-Off) in "tax_breakdown" with its "name", "rate" (if shown), and exact printed "amount", and set "tax" to the exact sum of the printed tax amounts. Never omit a second tax line (for example, extract both VAT@12.5% and SERVICE TAX@6%). Do NOT invent or recompute tax percentages yourself.
  - Extract service charges or packaging fees into "additional_charges", and any printed rounding adjustment into "round_off" (keeping its sign, e.g. 0.13 or -0.13).
- Date format and occlusion:
  - Date format: YYYY-MM-DD if the full day, month, and year are clearly visible.
  - If part of the date is covered, cropped, blurred, or unreadable (for example only "02/17" is visible because a thumb or glare covers the day/year), extract ONLY the visible fragment (do NOT guess the missing day, month, or year) and set "confidence.date" low (<= 0.4).
- Confidence values must be between 0.0 and 1.0.
- Do NOT wrap the response in markdown fences or add extra commentary.
"""


ImageInput = Union[str, Path, bytes, bytearray, np.ndarray]


def _render_pdf_bytes_to_bgr(pdf_bytes: bytes, dpi: int = 200) -> np.ndarray:
    """Render all pages of a PDF byte stream into a single vertically stacked BGR image."""
    if fitz is None:
        raise ImportError(
            "PyMuPDF is required to process PDF receipts. Install it with: pip install PyMuPDF"
        )

    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    if doc.page_count == 0:
        raise ValueError("Uploaded PDF contains 0 pages.")

    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)
    page_images: list[np.ndarray] = []

    for page in doc:
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        img_rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
        img_bgr = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2BGR)
        page_images.append(img_bgr)

    doc.close()

    if len(page_images) == 1:
        return page_images[0]

    max_width = max(img.shape[1] for img in page_images)
    padded_pages = []
    for img in page_images:
        if img.shape[1] < max_width:
            pad = np.full((img.shape[0], max_width - img.shape[1], 3), 255, dtype=np.uint8)
            img = np.hstack([img, pad])
        padded_pages.append(img)

    return np.vstack(padded_pages)


def load_image(
    image_source: ImageInput,
    filename: str | None = None,
) -> tuple[np.ndarray, bool]:
    """
    Load a receipt image or PDF from:
      - file path (str or pathlib.Path)
      - raw bytes / bytearray (e.g., from FastAPI UploadFile.read() or Flask FileStorage.read())
      - OpenCV BGR numpy.ndarray

    Returns:
      (original_bgr_image, is_pdf)
    """
    if isinstance(image_source, np.ndarray):
        if image_source.size == 0:
            raise ValueError("Provided numpy image array is empty.")
        return image_source.copy(), False

    if isinstance(image_source, (str, Path)):
        path = Path(image_source)
        if not path.exists():
            raise FileNotFoundError(f"Receipt file not found: {path}")
        raw_bytes = path.read_bytes()
        inferred_name = filename or path.name
    elif isinstance(image_source, (bytes, bytearray)):
        raw_bytes = bytes(image_source)
        inferred_name = filename or ""
    else:
        raise TypeError(
            f"Unsupported image_source type: {type(image_source).__name__}. "
            "Expected str, Path, bytes, or numpy.ndarray."
        )

    if not raw_bytes:
        raise ValueError("Uploaded receipt file is empty (0 bytes).")

    is_pdf = inferred_name.lower().endswith(".pdf") or raw_bytes[:5] == b"%PDF-"
    if is_pdf:
        return _render_pdf_bytes_to_bgr(raw_bytes), True

    np_buffer = np.frombuffer(raw_bytes, dtype=np.uint8)
    image = cv2.imdecode(np_buffer, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("Failed to decode receipt image bytes. Ensure valid JPG/PNG/PDF format.")

    return image, False


def preprocess_for_ocr(image: np.ndarray) -> np.ndarray:
    """Create a cleaned grayscale image for visual inspection / local OCR fallback."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    h, w = gray.shape
    if max(h, w) > 2200:
        scale = 2200.0 / max(h, w)
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)

    denoised = cv2.fastNlMeansDenoising(gray, h=8)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    enhanced = clahe.apply(denoised)
    return enhanced


def encode_image_jpeg(image: np.ndarray, quality: int = 92) -> bytes:
    """Encode an OpenCV image to JPEG bytes for Gemini Vision."""
    success, buffer = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not success:
        raise RuntimeError("Failed to encode image as JPEG.")
    return buffer.tobytes()


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Safely parse JSON from Gemini response text."""
    text = raw_text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, flags=re.DOTALL)
        if match:
            return json.loads(match.group(0))
        raise ValueError(f"Gemini returned invalid JSON:\n{raw_text}")


def warmup_ai_engine() -> dict[str, Any]:
    """Warm up the Gemini client, OpenCV kernels, and tampering detector at app startup."""
    timings: dict[str, Any] = {}
    t0 = time.perf_counter()
    try:
        get_gemini_client()
        timings["gemini_client_ready"] = True
    except Exception as exc:
        timings["gemini_client_ready"] = False
        timings["gemini_error"] = type(exc).__name__

    try:
        dummy = np.zeros((128, 128, 3), dtype=np.uint8)
        _prepare_vision_jpeg(dummy)
        analyze_tampering(dummy)
        timings["opencv_ready"] = True
    except Exception as exc:
        timings["opencv_ready"] = False
        timings["opencv_error"] = type(exc).__name__

    timings["warmup_ms"] = round((time.perf_counter() - t0) * 1000, 1)
    return timings


def get_gemini_client() -> genai.Client:
    global _CACHED_CLIENT
    if _CACHED_CLIENT is not None:
        return _CACHED_CLIENT
    with _CLIENT_LOCK:
        if _CACHED_CLIENT is None:
            api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
            if not api_key:
                raise RuntimeError("Missing GEMINI_API_KEY in .env or environment variables.")
            _CACHED_CLIENT = genai.Client(api_key=api_key)
    return _CACHED_CLIENT


def _prepare_vision_jpeg(
    image: np.ndarray,
    *,
    max_dim: int = VISION_MAX_DIMENSION,
    quality: int = VISION_JPEG_QUALITY,
) -> bytes:
    """Create a bandwidth-optimized JPEG copy for Gemini Vision without mutating original pixels."""
    h, w = image.shape[:2]
    scale = min(1.0, float(max_dim) / float(max(h, w))) if max(h, w) > max_dim else 1.0
    if scale < 1.0:
        resized = cv2.resize(
            image,
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        resized = image
    return encode_image_jpeg(resized, quality=quality)


def extract_receipt_with_gemini(
    image: np.ndarray,
    *,
    prepared_jpeg: bytes | None = None,
) -> dict[str, Any]:
    """Send the receipt image to Gemini Vision and get structured JSON with bounded latency."""
    client = get_gemini_client()
    image_bytes = prepared_jpeg if prepared_jpeg is not None else _prepare_vision_jpeg(image)

    models_to_try = [PRIMARY_MODEL] + [m for m in FALLBACK_MODELS if m != PRIMARY_MODEL]
    last_error = None

    for idx, model_name in enumerate(models_to_try):
        req_timeout_ms = (
            GEMINI_PRIMARY_TIMEOUT_MS if idx == 0 else GEMINI_FALLBACK_TIMEOUT_MS
        )
        http_opts = types.HttpOptions(
            timeout=req_timeout_ms,
            retry_options=types.HttpRetryOptions(attempts=1),
        )
        for thinking_level in ("MINIMAL", None):
            try:
                cfg_kwargs: dict[str, Any] = {
                    "temperature": 0.0,
                    "response_mime_type": "application/json",
                    "http_options": http_opts,
                }
                if thinking_level is not None:
                    cfg_kwargs["thinking_config"] = types.ThinkingConfig(
                        thinking_level=thinking_level
                    )

                response = client.models.generate_content(
                    model=model_name,
                    contents=[
                        types.Part.from_bytes(
                            data=image_bytes,
                            mime_type="image/jpeg",
                        ),
                        PROMPT,
                    ],
                    config=types.GenerateContentConfig(**cfg_kwargs),
                )
                if not response.text:
                    raise RuntimeError(f"{model_name} returned empty response.")

                parsed = extract_json_object(response.text)
                parsed["_model_used"] = model_name
                return parsed

            except Exception as e:
                last_error = e
                err_str = str(e)
                # Retry once without thinking_level only if that specific parameter is rejected
                if (
                    thinking_level is not None
                    and "thinking" in err_str.lower()
                    and "400" in err_str
                ):
                    continue
                print(f"[Warning] {model_name} unavailable ({type(e).__name__}), failing over...")
                break

    raise RuntimeError(f"All Gemini models failed. Last error: {last_error}")


def process_receipt(
    image_source: ImageInput,
    filename: str | None = None,
    save_artifacts: bool = False,
    on_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
) -> dict[str, Any]:
    """
    Full ReceiptShield AI pipeline:
      1. Load original image or render PDF pages (keeping original pixels intact for forensics)
      2. Prepare a compact JPEG copy for Gemini Vision (skipping unused denoising unless save_artifacts=True)
      3. Run Gemini Vision structured extraction AND pixel-level tampering detection concurrently
      4. Normalize and validate extracted fields
    """
    def _emit(stage: str, status: str, meta: dict[str, Any] | None = None) -> None:
        if on_stage is not None:
            try:
                on_stage(stage, status, meta)
            except Exception:
                pass

    t_prep0 = time.perf_counter()
    original, is_pdf = load_image(image_source, filename=filename)
    if save_artifacts:
        preprocessed = preprocess_for_ocr(original)
        cv2.imwrite("preprocessed_preview.jpg", preprocessed)
    vision_jpeg = _prepare_vision_jpeg(original)
    prep_ms = round((time.perf_counter() - t_prep0) * 1000, 1)
    _emit(
        "preprocessing",
        "done",
        {
            "duration_ms": prep_ms,
            "width": int(original.shape[1]),
            "height": int(original.shape[0]),
            "vision_bytes": len(vision_jpeg),
        },
    )

    _emit("extracting", "active", None)
    _emit("tampering", "active", None)

    structured_output: dict[str, Any] | None = None
    tampering_report: dict[str, Any] | None = None
    ext_ms = 0.0
    tamp_ms = 0.0
    model_used = None

    def _run_extraction() -> dict[str, Any]:
        t0 = time.perf_counter()
        raw_json = extract_receipt_with_gemini(original, prepared_jpeg=vision_jpeg)
        parsed = parse_receipt(raw_json)
        return {
            "parsed": parsed,
            "duration_ms": round((time.perf_counter() - t0) * 1000, 1),
            "model": raw_json.get("_model_used"),
        }

    def _run_tampering() -> dict[str, Any]:
        t0 = time.perf_counter()
        rep = analyze_tampering(original)
        if is_pdf:
            rep.setdefault("warnings", []).append(
                "PDF upload was rendered to an image prior to pixel forensics; JPEG compression indicators may differ from camera photos."
            )
        return {
            "report": rep,
            "duration_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    with ThreadPoolExecutor(max_workers=2) as pool:
        ext_future = pool.submit(_run_extraction)
        tamp_future = pool.submit(_run_tampering)
        for fut in as_completed([ext_future, tamp_future]):
            if fut is ext_future:
                ext_res = fut.result()
                structured_output = ext_res["parsed"]
                ext_ms = ext_res["duration_ms"]
                model_used = ext_res["model"]
                _emit(
                    "extracting",
                    "done",
                    {
                        "duration_ms": ext_ms,
                        "model": model_used,
                    },
                )
            else:
                tamp_res = fut.result()
                tampering_report = tamp_res["report"]
                tamp_ms = tamp_res["duration_ms"]
                _emit(
                    "tampering",
                    "done",
                    {"duration_ms": tamp_ms},
                )

    assert structured_output is not None and tampering_report is not None
    structured_output["tampering_analysis"] = tampering_report
    structured_output["source_metadata"] = {
        "filename": filename or (str(image_source) if isinstance(image_source, (str, Path)) else None),
        "is_pdf": is_pdf,
        "image_width": int(original.shape[1]),
        "image_height": int(original.shape[0]),
    }
    structured_output["_stage_timings"] = {
        "preprocess_ms": prep_ms,
        "extract_ms": ext_ms,
        "tampering_ms": tamp_ms,
        "model_used": model_used,
    }

    return structured_output


if __name__ == "__main__":
    test_image_path = sys.argv[1] if len(sys.argv) > 1 else "demo_images/case3_tampered_amount.jpg"
    final_output = process_receipt(test_image_path, save_artifacts=True)

    print("\n--- FINAL STRUCTURED RECEIPT + TAMPERING OUTPUT ---")
    print(json.dumps(final_output, indent=2, ensure_ascii=False))

    with open("final_receipt.json", "w", encoding="utf-8") as f:
        json.dump(final_output, f, indent=2, ensure_ascii=False)