"""
ReceiptShield AI Engine package.

Exposes the unified `analyze_receipt` entry point for the backend service.
"""

from pathlib import Path
from typing import Any, Callable, Dict, Union
import numpy as np

from .image_preprocessing import process_receipt, warmup_ai_engine
from .receipt_parser import parse_receipt
from .tampering_detector import analyze_tampering

ImageInput = Union[str, Path, bytes, bytearray, np.ndarray]


def analyze_receipt(
    image_source: ImageInput,
    filename: str | None = None,
    save_artifacts: bool = False,
    on_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
) -> Dict[str, Any]:
    """
    Run the full ReceiptShield AI analysis pipeline on an uploaded receipt.

    Args:
        image_source: File path (str/Path), raw uploaded bytes (bytes/bytearray),
                    or an OpenCV BGR numpy.ndarray.
        filename: Original uploaded filename (e.g., "receipt.pdf" or "invoice.jpg"),
                used to detect PDF inputs and populate source metadata.
        save_artifacts: If True, writes debug images and JSON output to disk.
                        Should remain False in production backend calls.

    Returns:
        Dictionary containing:
        - receipt: Normalized merchant, invoice_number, date, subtotal, tax,
        total, currency, payment_method, and line_items.
        - extraction: Model status, raw extraction, and normalization flags.
        - ocr: Raw transcription and line metadata.
        - tampering_analysis: Tampering score, status, indicator scores,
                                suspicious_regions bounding boxes, and warnings.
        - source_metadata: Filename, is_pdf flag, image_width, and image_height.
    """
    return process_receipt(
        image_source=image_source,
        filename=filename,
        save_artifacts=save_artifacts,
        on_stage=on_stage,
    )


__all__ = [
    "analyze_receipt",
    "process_receipt",
    "warmup_ai_engine",
    "parse_receipt",
    "analyze_tampering",
]
