
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from backend.currency import validate_currency_code


class ReceiptItem(BaseModel):
    name: str | None = None
    quantity: float | None = None
    unit_price: float | None = None
    line_total: float | None = None
    unit_price_minor_units: int | None = None
    total_price_minor_units: int | None = None
    currency: str | None = None

    @field_validator("currency", mode="before")
    @classmethod
    def check_currency(cls, value: Any) -> str | None:
        code, is_valid = validate_currency_code(value)
        if not is_valid:
            raise ValueError(f"Invalid ISO 4217 currency code: {value!r}")
        return code


class DecisionReasonItem(BaseModel):
    key: str
    reason: str
    points: int = 0
    deleted_at: str | None = None
    matched_receipt_id: str | None = None


class TaxBreakdownItem(BaseModel):
    name: str | None = None
    label: str | None = None
    rate: str | None = None
    amount: float | None = None
    amount_minor_units: int | None = None


class ReceiptData(BaseModel):
    merchant: str | None = None
    invoice_number: str | None = None
    date: str | None = None
    receipt_date: str | None = None
    receipt_date_valid: bool = False
    raw_receipt_date: str | None = None
    checked_at: str | None = None
    currency: str | None = None
    currency_symbol: str | None = None
    currency_confidence: str | None = None
    currency_needs_review: bool = False
    subtotal: float | None = None
    discount: float | None = None
    tax_rate: str | None = None
    tax: float | None = None
    tax_breakdown: list[TaxBreakdownItem] = Field(default_factory=list)
    additional_charges: float | None = None
    round_off: float | None = None
    total: float | None = None
    subtotal_minor_units: int | None = None
    discount_minor_units: int | None = None
    tax_minor_units: int | None = None
    additional_charges_minor_units: int | None = None
    round_off_minor_units: int | None = None
    total_minor_units: int | None = None
    has_unparsed_taxes: bool = False
    has_unparsed_adjustments: bool = False
    items: list[ReceiptItem] = Field(default_factory=list)
    system_decision: str | None = None
    final_decision: str | None = None
    decision_source: str | None = None
    decision_reasons: list[DecisionReasonItem] = Field(default_factory=list)
    decided_by: str | None = None
    decided_at: str | None = None
    rules_version: str | None = None
    duplicate_of: str | None = None
    spot_check: bool = False
    shadow_mode: bool = False

    @field_validator("currency", mode="before")
    @classmethod
    def check_currency(cls, value: Any) -> str | None:
        code, is_valid = validate_currency_code(value)
        if not is_valid:
            raise ValueError(f"Invalid ISO 4217 currency code: {value!r}")
        return code


class OCRPage(BaseModel):
    page: int
    width: int | None = None
    height: int | None = None


class OCRData(BaseModel):
    pages: list[OCRPage] = Field(default_factory=list)


class VerificationResult(BaseModel):
    status: str = "NOT_CHECKED"
    message: str | None = None
    currency: str | None = None
    expected_total: float | None = None
    actual_total: float | None = None
    difference: float | None = None
    expected_total_minor_units: int | None = None
    actual_total_minor_units: int | None = None
    difference_minor_units: int | None = None
    steps: dict[str, float] | None = None
    missing_fields: list[str] = Field(default_factory=list)


class VerificationData(BaseModel):
    arithmetic: VerificationResult = Field(default_factory=VerificationResult)
    line_items: VerificationResult = Field(default_factory=VerificationResult)
    required_fields: VerificationResult = Field(default_factory=VerificationResult)
    date: VerificationResult = Field(default_factory=VerificationResult)


class DuplicateResult(BaseModel):
    status: str = "NOT_CHECKED"
    matched_receipt_id: str | None = None
    matched_receipt_deleted: bool = False
    similarity: float | None = None
    message: str | None = None


class DuplicateData(BaseModel):
    exact_file: DuplicateResult = Field(default_factory=DuplicateResult)
    visual_similarity: DuplicateResult = Field(default_factory=DuplicateResult)
    transaction: DuplicateResult = Field(default_factory=DuplicateResult)


class TamperingData(BaseModel):
    status: str = "NOT_AVAILABLE"
    indicator_level: str | None = None
    composite_anomaly_score: float | None = None
    indicators: list[Any] = Field(default_factory=list)
    suspicious_regions: list[Any] = Field(default_factory=list)
    image_dimensions: dict[str, Any] | None = None
    analyzed_width: int | None = None
    analyzed_height: int | None = None
    orientation: int | None = None
    receipt_roi: list[int] | None = None
    bbox_format: str | None = None


class RiskData(BaseModel):
    score: int = 0
    level: str = "REVIEW_REQUIRED"
    reasons: list[str] = Field(default_factory=list)
    breakdown: list[DecisionReasonItem] = Field(default_factory=list)


class AnalyzeResponse(BaseModel):
    receipt_id: str
    status: str
    receipt: ReceiptData = Field(default_factory=ReceiptData)
    ocr: OCRData = Field(default_factory=OCRData)
    verification: VerificationData = Field(default_factory=VerificationData)
    duplicate: DuplicateData = Field(default_factory=DuplicateData)
    tampering_analysis: TamperingData = Field(default_factory=TamperingData)
    risk: RiskData = Field(default_factory=RiskData)
    recommendation: str | None = None
    review_status: str | None = None
    reviewed_by: str | None = None
    reviewed_at: str | None = None
    review_note: str | None = None
    receipt_date: str | None = None
    receipt_date_valid: bool = False
    raw_receipt_date: str | None = None
    checked_at: str | None = None
    duplicate_of: str | None = None
    duplicate_decision: str | None = None
    system_decision: str | None = None
    final_decision: str | None = None
    decision_source: str | None = None
    decision_reasons: list[DecisionReasonItem] = Field(default_factory=list)
    decided_by: str | None = None
    decided_at: str | None = None
    rules_version: str | None = None
    spot_check: bool = False
    shadow_mode: bool = False
    payout_status: str | None = None
    paid_at: str | None = None
    paid_by: str | None = None


class ReviewDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected", "pending"] | None = Field(...)
    note: str | None = Field(default=None, max_length=500)


class ManualDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected", "needs_review"]
    note: str | None = Field(default=None, max_length=500)


class BulkDecisionRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=200)
    decision: Literal["approved", "rejected", "needs_review"]
    note: str | None = Field(default=None, max_length=500)


class BulkReceiptIdsRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=100)


class CurrencyConfirmRequest(BaseModel):
    currency: str


class DuplicateDecisionRequest(BaseModel):
    decision: Literal["duplicate", "not_duplicate"]
    original_id: str | None = None
    note: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def validate_decision_fields(self):
        orig = self.original_id.strip() if isinstance(self.original_id, str) else None
        note_clean = self.note.strip() if isinstance(self.note, str) else None
        self.original_id = orig or None
        self.note = note_clean or None
        if self.decision == "duplicate" and not self.original_id:
            raise ValueError("original_id is required when decision is 'duplicate'.")
        if self.decision == "not_duplicate" and not self.note:
            raise ValueError("note is required when decision is 'not_duplicate'.")
        return self


class DashboardStats(BaseModel):
    checked: int = 0
    low_risk: int = 0
    needs_review: int = 0
    high_risk: int = 0
    reviewed: int = 0
    pending_duplicates: int = 0
    confirmed_duplicates: int = 0
    passed: int = 0
    rejected: int = 0
    rejected_as_duplicate: int = 0
    overridden: int = 0
    shadow_mode: bool = False
    rules_version: str | None = None


class SoftDeleteResponse(BaseModel):
    deleted: bool = True
    receipt_id: str
    deleted_at: str
    purge_after: str


class PermanentDeleteResponse(BaseModel):
    deleted: bool = True
    permanent: bool = True
    receipt_id: str


class SignedUrlResponse(BaseModel):
    signed_url: str
    expires_in: int
    content_type: str | None = None
    filename: str | None = None


class AuditLogEntry(BaseModel):
    id: int
    receipt_id: str
    owner_uid: str
    actor: str
    action: str
    decision: str | None = None
    decision_source: str | None = None
    risk_score: int | None = None
    amount: float | None = None
    currency: str | None = None
    merchant_name: str | None = None
    file_hash_sha256: str | None = None
    reason_codes: list[str] = Field(default_factory=list)
    created_at: str


class AuditLogPageResponse(BaseModel):
    items: list[AuditLogEntry] = Field(default_factory=list)
    total: int = 0
    page: int = 1
    page_size: int = 25
