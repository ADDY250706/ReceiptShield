
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)


def display_value(value):
    """Convert missing or complex values into readable PDF text."""

    if value is None or value == "":
        return "Not available"

    if isinstance(value, (dict, list)):
        return str(value)

    return str(value)


def safe_text(value):
    """Escape text so receipt contents cannot break PDF markup."""

    return escape(display_value(value))


def generate_audit_report(result: dict) -> bytes:
    """
    Generate a PDF audit report from a completed ReceiptShield result.
    Returns PDF bytes; does not write a file to disk.
    """

    buffer = BytesIO()

    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        rightMargin=18 * mm,
        leftMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
        title="ReceiptShield Audit Report",
        author="ReceiptShield"
    )

    styles = getSampleStyleSheet()

    title_style = ParagraphStyle(
        "ReportTitle",
        parent=styles["Title"],
        alignment=TA_CENTER,
        fontSize=20,
        spaceAfter=8
    )

    section_style = ParagraphStyle(
        "SectionHeading",
        parent=styles["Heading2"],
        fontSize=12,
        spaceBefore=12,
        spaceAfter=6
    )

    body_style = styles["BodyText"]

    story = []

    receipt = result.get("receipt") or {}
    verification = result.get("verification") or {}
    duplicates = (
    result.get("duplicate")
    or (result.get("verification") or {}).get("duplicate")
    or {}
)
    risk = result.get("risk") or {}
    tampering = result.get("tampering_analysis") or {}

    story.append(Paragraph("ReceiptShield", title_style))
    story.append(Paragraph("Receipt Audit Report", styles["Heading2"]))
    story.append(Spacer(1, 8))

    # Receipt identification
    story.append(Paragraph("Receipt Information", section_style))

    receipt_rows = [
        ["Field", "Extracted Value"],
        ["Receipt ID", safe_text(result.get("receipt_id"))],
        ["Merchant", safe_text(receipt.get("merchant"))],
        ["Invoice Number", safe_text(receipt.get("invoice_number"))],
        ["Date", safe_text(receipt.get("date"))],
        ["Subtotal", safe_text(receipt.get("subtotal"))],
        ["Tax", safe_text(receipt.get("tax"))],
        ["Total", safe_text(receipt.get("total"))],
    ]

    receipt_table = Table(receipt_rows, colWidths=[45 * mm, 115 * mm])
    receipt_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#263445")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("PADDING", (0, 0), (-1, -1), 7),
    ]))
    story.append(receipt_table)

    # Line items
    story.append(Paragraph("Extracted Line Items", section_style))

    item_rows = [["Item", "Quantity", "Unit Price", "Line Total"]]

    for item in receipt.get("items") or []:
        item_rows.append([
            safe_text(item.get("name")),
            safe_text(item.get("quantity")),
            safe_text(item.get("unit_price")),
            safe_text(item.get("line_total"))
        ])

    if len(item_rows) == 1:
        item_rows.append(["No line items extracted", "-", "-", "-"])

    item_table = Table(
        item_rows,
        colWidths=[65 * mm, 25 * mm, 35 * mm, 35 * mm],
        repeatRows=1
    )
    item_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#263445")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(item_table)

    # Verification
    story.append(Paragraph("Verification Results", section_style))

    verification_rows = [["Check", "Status", "Details"]]

    for check_name, check_result in verification.items():
        if not isinstance(check_result, dict):
            continue

        verification_rows.append([
            safe_text(check_name.replace("_", " ").title()),
            safe_text(check_result.get("status")),
            safe_text(check_result.get("message"))
        ])

    if len(verification_rows) == 1:
        verification_rows.append(["No checks available", "-", "-"])

    verification_table = Table(
        verification_rows,
        colWidths=[40 * mm, 35 * mm, 85 * mm],
        repeatRows=1
    )
    verification_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#263445")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(verification_table)

    # Duplicate checks
    story.append(Paragraph("Duplicate Detection", section_style))

    duplicate_rows = [["Method", "Status", "Details"]]

    for method, details in duplicates.items():
        if isinstance(details, dict):
            status_txt = safe_text(details.get("status"))
            detail_parts = []
            if details.get("permanently_deleted"):
                short_id = f"#{str(details.get('matched_receipt_id') or '')[:6]}" if details.get("matched_receipt_id") else ""
                detail_parts.append(
                    f"Matched receipt: permanently deleted {short_id}".strip()
                )
                if details.get("deleted_at"):
                    detail_parts.append(f"Deleted at: {details.get('deleted_at')}")
            elif details.get("matched_receipt_id"):
                detail_parts.append(f"Matched receipt: #{str(details.get('matched_receipt_id'))[:6]}")
            duplicate_rows.append([
                safe_text(method.replace("_", " ").title()),
                status_txt,
                safe_text("; ".join(detail_parts) or "-"),
            ])

    if len(duplicate_rows) == 1:
        duplicate_rows.append(["No duplicate checks available", "-", "-"])

    duplicate_table = Table(duplicate_rows, colWidths=[45 * mm, 35 * mm, 80 * mm])
    duplicate_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#263445")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.4, colors.grey),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(duplicate_table)

    # Tampering analysis
    story.append(Paragraph("Visual Anomaly Analysis", section_style))
    story.append(Paragraph(
        "Status: " + safe_text(tampering.get("status")),
        body_style
    ))

    indicators = tampering.get("indicators") or []

    if indicators:
        for indicator in indicators:
            story.append(Paragraph(
                "• " + safe_text(indicator),
                body_style
            ))
    else:
        story.append(Paragraph(
            "No visual anomaly indicators were supplied.",
            body_style
        ))

    # Risk assessment
    story.append(Paragraph("Risk Assessment", section_style))

    story.append(Paragraph(
        "Review-priority score: " + safe_text(risk.get("score")),
        body_style
    ))
    story.append(Paragraph(
        "Review level: " + safe_text(risk.get("level")),
        body_style
    ))

    for reason in risk.get("reasons") or []:
        story.append(Paragraph("• " + safe_text(reason), body_style))

    story.append(Spacer(1, 8))
    story.append(Paragraph(
        "<b>Important:</b> This report contains automated extraction "
        "and verification indicators. A mismatch or anomaly is not "
        "proof of fraud. Human review is required before making "
        "a final determination.",
        body_style
    ))

    document.build(story)

    pdf_bytes = buffer.getvalue()
    buffer.close()

    return pdf_bytes
