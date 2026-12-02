# ReceiptShield — AI Engine

The **ReceiptShield AI Engine** extracts structured financial data from receipt images and PDFs, normalizes and validates the extracted schema, and runs visual forensic checks for potential image tampering—returning a single unified Python dictionary ready for backend verification and frontend display.

---

## 📁 Folder Structure

```text
ai_engine/
├── __init__.py               # Unified package entry point (`analyze_receipt`)
├── image_preprocessing.py    # PDF-to-image conversion, OpenCV preprocessing & Gemini extraction
├── receipt_parser.py         # Schema normalization, date/number cleaning & structural validation
├── tampering_detector.py     # Visual alteration indicators (ELA, noise variance, copy-move)
├── demo_images/              # Sample test receipts for local verification
├── sample_outputs/           # Reference JSON outputs for testing and offline demos
├── requirements.txt          # Python dependencies
└── README.md                 # Integration and usage documentation
```

---

## ⚙️ Setup & Installation

1. **Install dependencies:**
   ```bash
   pip install -r ai_engine/requirements.txt
   ```

2. **Add your Gemini API key:**
   Create a `.env` file in the root `ReceiptShield/` directory (or inside `ai_engine/`):
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   ```

---

## 🚀 Quick Usage for Backend Integration

Import `analyze_receipt` from `ai_engine` and pass either raw uploaded file `bytes` (recommended for FastAPI/Flask uploads) or a file path (`.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`, `.tiff`, `.pdf`). It returns a standard Python `dict` directly in memory.

```python
from ai_engine import analyze_receipt

# Example inside a FastAPI upload endpoint:
file_bytes = await file.read()
result = analyze_receipt(image_source=file_bytes, filename=file.filename)

# Access extracted fields directly
merchant = result["merchant"]
total = result["total"]
items = result["items"]

# Access visual tampering indicators
tampering_status = result["tampering_analysis"]["status"]
composite_score = result["tampering_analysis"]["composite_anomaly_score"]
suspicious_boxes = result["tampering_analysis"]["suspicious_regions"]
```

### Function Signature
```python
analyze_receipt(
    image_source: str | Path | bytes | np.ndarray,
    filename: str | None = None,
    save_artifacts: bool = False
) -> dict
```
* **`image_source`**: Raw uploaded `bytes`, file path (`str`/`Path`), or an OpenCV `np.ndarray`. Supports `.pdf` files automatically via PyMuPDF.
* **`filename`**: Original uploaded filename (used to detect `.pdf` files when passing raw bytes and recorded in `source_metadata`).
* **`save_artifacts`**: When `False` (default for backend calls), keeps disk clean without saving debug images.

---

## 📦 Output JSON Contract

```json
{
  "merchant": "AJA'S EXPRESS",
  "receipt_number": "5-44367-324",
  "date": "2020-08-23",
  "time": "14:31",
  "subtotal": 53.46,
  "discount": null,
  "tax_rate": null,
  "tax": 2.14,
  "additional_charges": null,
  "total": 95.6,
  "payment_method": "AMEX",
  "items": [
    {
      "description": "THE GOT ADULT MEN",
      "quantity": null,
      "unit_price": null,
      "total_price": null
    }
  ],
  "confidence": {
    "merchant": 0.99,
    "receipt_number": 0.98,
    "date": 0.99,
    "subtotal": 0.99,
    "tax": 0.99,
    "total": 0.95
  },
  "uncertain_fields": [],
  "parser_metadata": {
    "status": "STRUCTURALLY_VALID",
    "validation_scope": "structural_only",
    "missing_required_fields": [],
    "warnings": []
  },
  "tampering_analysis": {
    "status": "REVIEW_RECOMMENDED",
    "indicator_level": "HIGH_CONFIDENCE_INDICATOR",
    "composite_anomaly_score": 0.7,
    "indicators": {
      "ela_compression": {
        "score": 1.0,
        "explanation": "Elevated global JPEG compression differences detected, likely caused by prior resaving or resizing rather than a localized edit."
      },
      "noise_consistency": {
        "score": 1.0,
        "explanation": "Detected 33 region(s) where local surface grain or edge sharpness differs significantly from surrounding receipt paper."
      },
      "copy_move": {
        "score": 0.0,
        "explanation": "No duplicated or cloned visual patches detected across separated areas."
      }
    },
    "suspicious_regions": [
      {
        "indicator": "LOCAL_NOISE_SPIKE",
        "bbox": [176, 49, 44, 49],
        "severity": 1.0,
        "explanation": "Sharp local edge/noise spike relative to neighboring receipt regions; possible pasted text or sharp font splice."
      }
    ],
    "warnings": [
      "Elevated global JPEG compression differences detected."
    ],
    "disclaimer": "Experimental visual forensic indicators only; composite score is not a probability of fraud. Combine with independent backend financial verification."
  },
  "source_metadata": {
    "filename": "case3_tampered_amount.jpg",
    "is_pdf": false,
    "image_width": 534,
    "image_height": 597
  }
}
```

---

## 🔍 Notes for Backend & Frontend Teams

1. **Structural vs. Financial Validation (`parser_metadata.status`):**
   * `"STRUCTURALLY_VALID"` confirms that required fields are present and properly formatted (`YYYY-MM-DD` dates, numeric floats, `null` for missing values).
   * The AI engine **never modifies extracted numbers** to force totals to match. Independent arithmetic reconciliation (`items sum == subtotal`, `subtotal + tax - discount == total`), duplicate `receipt_number` checks, and final risk scoring belong in the backend.
2. **Frontend Bounding Box Overlay (`tampering_analysis.suspicious_regions`):**
   * Each `bbox` is formatted as `[x, y, width, height]` in pixel coordinates relative to the original uploaded image (`source_metadata.image_width` × `image_height`), ready to draw directly on the frontend receipt preview.
3. **PDF Support & Automatic Model Fallback:**
   * Uploaded `.pdf` files are rendered at 200 DPI automatically before extraction and tampering analysis.
   * Primary extraction uses `gemini-3.5-flash-lite` with automatic `503` retry and fallback to `gemini-3.8-flash`.
