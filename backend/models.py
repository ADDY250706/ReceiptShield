
from typing import Any

from pydantic import BaseModel, Field


class ReceiptItem(BaseModel):
    name: str | None = None
    quantity: float | None = None
    unit_price: float | None = None
    line_total: float | None = None


class ReceiptData(BaseModel):
    merchant: str | None = None
    invoice_number: str | None = None
    date: str | None = None
    subtotal: float | None = None
    tax: float | None = None
    total: float | None = None
    items: list[ReceiptItem] = Field(default_factory=list)


class OCRPage(BaseModel):
    page: int
    width: int | None = None
    height: int | None = None


class OCRData(BaseModel):
    pages: list[OCRPage] = Field(default_factory=list)


class VerificationResult(BaseModel):
    status: str = "NOT_CHECKED"
    message: str | None = None
    expected_total: float | None = None
    actual_total: float | None = None
    difference: float | None = None
    missing_fields: list[str] = Field(default_factory=list)


class VerificationData(BaseModel):
    arithmetic: VerificationResult = Field(default_factory=VerificationResult)
    line_items: VerificationResult = Field(default_factory=VerificationResult)
    required_fields: VerificationResult = Field(default_factory=VerificationResult)
    date: VerificationResult = Field(default_factory=VerificationResult)


class DuplicateResult(BaseModel):
    status: str = "NOT_CHECKED"
    matched_receipt_id: str | None = None
    similarity: float | None = None
    message: str | None = None


class DuplicateData(BaseModel):
    exact_file: DuplicateResult = Field(default_factory=DuplicateResult)
    visual_similarity: DuplicateResult = Field(default_factory=DuplicateResult)
    transaction: DuplicateResult = Field(default_factory=DuplicateResult)


class TamperingData(BaseModel):
    status: str = "NOT_AVAILABLE"
    indicators: list[Any] = Field(default_factory=list)
    suspicious_regions: list[Any] = Field(default_factory=list)


class RiskData(BaseModel):
    score: int = 0
    level: str = "REVIEW_REQUIRED"
    reasons: list[str] = Field(default_factory=list)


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


class DashboardStats(BaseModel):
    checked: int = 0
    low_risk: int = 0
    needs_review: int = 0
    high_risk: int = 0
