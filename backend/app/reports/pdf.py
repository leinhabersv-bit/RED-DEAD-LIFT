from dataclasses import dataclass
from datetime import UTC, datetime
from io import BytesIO
from uuid import UUID
from xml.sax.saxutils import escape

from reportlab.graphics.shapes import Circle, Drawing, Line, Rect, String
from reportlab.lib.colors import HexColor, white
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import CondPageBreak, KeepTogether, LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from ..longitudinal.analysis import find_observation
from ..longitudinal.schemas import Alert, Assessment, Comparison, MovementTrend, PainTrend
from ..personalization.schemas import InjuryRecord, PainRecord, ProfileRecord


INK = HexColor("#172D36")
MUTED = HexColor("#455F69")
TEAL = HexColor("#08685D")
PALE = HexColor("#EAF4F0")
LINE = HexColor("#D6E3E5")
STRIPE = HexColor("#F4F8F9")
AMBER = HexColor("#875107")
RED = HexColor("#9C2A37")
MARGIN = 48
PAGE_WIDTH, PAGE_HEIGHT = A4
CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN - 12  # Account for the ReportLab page frame padding.
MISSING = "Not recorded"
MAX_PAGES = 36
MAX_BYTES = 2 * 1024 * 1024


@dataclass(frozen=True)
class ReportData:
    assessment: Assessment
    generated_at: datetime
    profile: ProfileRecord | None
    injuries: tuple[InjuryRecord, ...]
    symptoms: tuple[PainRecord, ...]
    comparisons: tuple[Comparison, ...]
    assessments_by_id: dict[UUID, Assessment]
    movement_trends: tuple[MovementTrend, ...]
    symptom_trends: tuple[PainTrend, ...]
    lookback_days: int
    minimum_confidence: float
    alerts: tuple[Alert, ...]
    synthetic: bool
    assessment_follow_up: str | None
    history_truncated: bool
    injuries_truncated: bool
    symptoms_truncated: bool
    alerts_limited: bool
    offline_context: tuple[str, ...] = ()


STYLES = {
    "title": ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=29, leading=32, textColor=INK,
                            spaceAfter=10, keepWithNext=True),
    "section": ParagraphStyle("section", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=TEAL,
                              spaceBefore=13, spaceAfter=6, keepWithNext=True),
    "subhead": ParagraphStyle("subhead", fontName="Helvetica-Bold", fontSize=11, leading=15, textColor=INK,
                              spaceBefore=10, spaceAfter=4, keepWithNext=True),
    "body": ParagraphStyle("body", fontName="Helvetica", fontSize=10, leading=14, textColor=INK, spaceAfter=7),
    "note": ParagraphStyle("note", fontName="Helvetica", fontSize=9, leading=13, textColor=MUTED, spaceAfter=6),
    "cell": ParagraphStyle("cell", fontName="Helvetica", fontSize=9, leading=12, textColor=INK),
    "label": ParagraphStyle("label", fontName="Helvetica-Bold", fontSize=9, leading=12, textColor=white),
    "notice": ParagraphStyle("notice", fontName="Helvetica-Bold", fontSize=10, leading=14, textColor=TEAL,
                             backColor=PALE, borderPadding=8, leftIndent=8, rightIndent=8,
                             spaceBefore=7, spaceAfter=9),
}

LIMITATIONS = {
    "baseline_assessment_missing": "No earlier eligible baseline for this movement",
    "measurement_conditions_missing": "Measurement conditions were not recorded for both sessions",
    "confidence_missing": "Confidence was not recorded for both sessions",
    "confidence_below_threshold": "Confidence falls below the comparison threshold",
    "measurement_abstained": "At least one session withheld measurements",
    "protocol_mismatch": "Assessment protocols differ",
    "camera_view_mismatch": "Camera views differ",
    "scoring_version_mismatch": "Scoring versions differ",
    "model_version_mismatch": "Pose model versions differ",
    "data_mode_mismatch": "Capture and synthetic data modes differ",
    "score_missing": "Movement score is missing from one or both sessions",
    "asymmetry_percent_missing": "Asymmetry is missing from one or both sessions",
    "repetition_consistency_percent_missing": "Repetition consistency is missing from one or both sessions",
    "joint_metrics_missing": "Joint measurements were not recorded",
    "joint_metrics_unpaired": "Some joint measurements have no match",
    "joint_metric_side_unknown": "Side is unknown for a joint measurement",
    "joint_metric_unit_mismatch": "Joint measurement units differ",
}


def paragraph(value: object, style: str = "body") -> Paragraph:
    # ReportLab paragraphs interpret markup. Treat values as plain text.
    return Paragraph(escape(" ".join(str(value).split())), STYLES[style])


def label(value: str | None) -> str:
    return value.replace("_", " ").capitalize() if value else MISSING


def date_label(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%d %b %Y")


def timestamp(value: datetime) -> str:
    return value.astimezone(UTC).strftime("%d %b %Y, %H:%M:%S UTC")


def value_text(value: float | None, suffix: str = "") -> str:
    return f"{value:g}{suffix}" if value is not None else MISSING


def confidence_text(value: float | None) -> str:
    return value_text(value * 100, "%") if value is not None else MISSING


def delta_text(value: float | None, suffix: str = "") -> str:
    return f"{value:+g}{suffix}" if value is not None else "Unavailable"


def table(headings: tuple[str, ...], rows, widths: tuple[float, ...]) -> LongTable:
    cells = [
        [paragraph(heading, "label") for heading in headings],
        *[[paragraph(cell, "cell") for cell in row] for row in rows],
    ]
    return LongTable(
        cells, [w * CONTENT_WIDTH for w in widths], repeatRows=1, splitInRow=1, hAlign="LEFT",
        spaceAfter=7, style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), TEAL),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), (STRIPE, white)),
            ("LINEBELOW", (0, 0), (-1, -1), 0.45, LINE),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 9),
            ("RIGHTPADDING", (0, 0), (-1, -1), 9),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]),
    )


def progress_chart(
    points: tuple[tuple[datetime, float | None], ...], scale: int, color, *, connect: bool,
) -> Drawing:
    drawing = Drawing(CONTENT_WIDTH, 101)
    left, right, bottom, top = 39, CONTENT_WIDTH - 19, 25, 86
    drawing.add(Rect(0, 0, CONTENT_WIDTH, drawing.height, fillColor=STRIPE, strokeColor=None, rx=5, ry=5))

    for tick in (0, scale // 2, scale):
        y = bottom + (top - bottom) * tick / scale
        drawing.add(Line(left, y, right, y, strokeColor=LINE))
        drawing.add(String(left - 8, y - 3, str(tick), textAnchor="end", fillColor=MUTED, fontSize=8))

    first, last = points[0][0], points[-1][0]
    span = (last - first).total_seconds()
    if span:
        same_day = first.astimezone(UTC).date() == last.astimezone(UTC).date()
        first_label, last_label = (timestamp(first), timestamp(last)) if same_day else (date_label(first), date_label(last))
        drawing.add(String(left, 10, first_label, fillColor=MUTED, fontSize=8))
        drawing.add(String(right, 10, last_label, textAnchor="end", fillColor=MUTED, fontSize=8))
    else:
        drawing.add(String((left + right) / 2, 10, date_label(first), textAnchor="middle", fillColor=MUTED, fontSize=8))

    previous = None
    for observed_at, value in points:
        if value is None:
            previous = None
            continue
        fraction = (observed_at - first).total_seconds() / span if span else 0.5
        x = left + (right - left) * fraction
        y = bottom + (top - bottom) * value / scale
        if connect and previous:
            drawing.add(Line(*previous, x, y, strokeColor=color, strokeWidth=1.5))
        drawing.add(Circle(x, y, 3.1, fillColor=color, strokeColor=white, strokeWidth=0.7))
        previous = (x, y)

    return drawing


def page_chrome(canvas: Canvas, doc: SimpleDocTemplate, data: ReportData) -> None:
    canvas.saveState()
    left, right = MARGIN + 6, PAGE_WIDTH - MARGIN - 6
    canvas.setFillColor(TEAL)
    canvas.roundRect(left, PAGE_HEIGHT - 52, 24, 24, 6, fill=1, stroke=0)
    canvas.setStrokeColor(white)
    canvas.setLineWidth(1.25)
    mark = canvas.beginPath()
    mark.moveTo(left + 4, PAGE_HEIGHT - 41)
    mark.lineTo(left + 8, PAGE_HEIGHT - 41)
    mark.lineTo(left + 11, PAGE_HEIGHT - 34)
    mark.lineTo(left + 14, PAGE_HEIGHT - 45)
    mark.lineTo(left + 17, PAGE_HEIGHT - 39)
    mark.lineTo(left + 20, PAGE_HEIGHT - 39)
    canvas.drawPath(mark)
    canvas.setFillColor(INK)
    canvas.setFont("Helvetica-Bold", 15)
    canvas.drawString(left + 32, PAGE_HEIGHT - 46, "SafeMove")
    canvas.setFillColor(MUTED)
    canvas.setFont("Helvetica", 9)
    canvas.drawRightString(right, PAGE_HEIGHT - 44, "Synthetic sample" if data.synthetic else "Private assessment report")
    canvas.setStrokeColor(LINE)
    canvas.setLineWidth(0.6)
    canvas.line(left, PAGE_HEIGHT - 63, right, PAGE_HEIGHT - 63)
    canvas.line(left, 43, right, 43)
    canvas.drawString(left, 27, f"SafeMove  /  {data.assessment.report_id}")
    canvas.drawRightString(right, 27, f"Page {doc.page}")
    canvas.restoreState()


def overview(data: ReportData) -> list:
    assessment = data.assessment
    elements = [
        paragraph("Movement assessment report", "title"),
        table(("Report ID", "Assessment completed", "Report generated"), [(
            assessment.report_id, timestamp(assessment.completed_at), timestamp(data.generated_at),
        )], (0.42, 0.29, 0.29)),
        paragraph(f"Assessment session {assessment.session_id}", "note"),
        paragraph("This report is not a medical diagnosis. It does not provide medical clearance.", "notice"),
        paragraph("Assessment-time screening", "section"),
        paragraph(f"Screening status at this assessment was {assessment.safety_status}."),
    ]
    if assessment.safety_reason_codes:
        elements.append(paragraph(". ".join(label(code) for code in assessment.safety_reason_codes) + ".", "note"))
    if data.assessment_follow_up:
        elements.append(paragraph(data.assessment_follow_up, "notice"))
    elements.extend([
        paragraph("Records at download", "section"),
        paragraph(
            "Profile, injury history, self-reported symptoms, and safety alerts reflect records available "
            "when this PDF was generated.", "note",
        ),
        paragraph("Safety alerts and follow-up", "subhead"),
        paragraph("Includes pending saved alerts and alerts identified from the symptom and injury records read for this report.", "note"),
    ])
    if data.alerts_limited:
        elements.append(paragraph("The history or alert limit was reached. Additional records may affect this safety summary.", "note"))
    if data.alerts:
        elements.append(table(
            ("Safety alert", "Alert reason", "Recommended action"),
            ((
                f"{label(row.severity)} | {label(row.source)} | {date_label(row.created_at)}"
                + (" | Acknowledged" if row.acknowledged_at else ""),
                ". ".join(label(code) for code in row.reason_codes) or MISSING,
                row.recommended_next_action,
            ) for row in data.alerts), (0.23, 0.33, 0.44),
        ))
    else:
        elements.append(paragraph("No alerts were found in the records reviewed for this report."))
        elements.append(paragraph(
            "Share this report with a qualified healthcare professional to review symptoms, restrictions, "
            "and questions about returning to activity.", "note",
        ))
    elements.append(paragraph("Reported activity and sport", "subhead"))
    if data.profile:
        profile = data.profile
        elements.append(table(
            ("Primary sport", "Activity level", "Training experience", "Training frequency"),
            [(profile.primary_sport or MISSING, label(profile.activity_level), label(profile.training_experience),
              f"{profile.training_days_per_week} days/week")], (0.28, 0.21, 0.27, 0.24),
        ))
    else:
        elements.append(paragraph("No activity profile was recorded."))
    elements.append(paragraph("Reported injury history", "subhead"))
    if data.injuries_truncated:
        elements.append(paragraph(f"Showing the {len(data.injuries)} most recent injury records by injury date.", "note"))
    if data.injuries:
        elements.append(table(
            ("Injury date", "Injury and region", "Reported recovery", "Reported clearance"),
            ((
                row.injury_date.strftime("%d %b %Y"), f"{row.injury_type} | {label(row.side)} {label(row.region).lower()}",
                label(row.recovery_status), label(row.professional_clearance_status),
            ) for row in data.injuries), (0.17, 0.35, 0.22, 0.26),
        ))
    else:
        elements.append(paragraph("No injury history was recorded."))
    return elements


def observations(data: ReportData) -> list:
    elements = [
        CondPageBreak(175),
        paragraph("Assessment-time movement observations", "section"),
        paragraph(
            "Movement scores describe recorded performance. Joint measurements from pose analysis are estimates. "
            f"Comparison requires matching conditions and at least {confidence_text(data.minimum_confidence)} confidence "
            "in both sessions.", "note",
        ),
    ]
    if data.history_truncated:
        elements.append(paragraph(
            f"Showing the latest {len(data.assessments_by_id)} completed assessments through the selected session. "
            "Older assessments were omitted. The baseline is the earliest eligible session in this window.", "note",
        ))
    if data.assessment.analysis_id:
        elements.append(paragraph(f"Analysis reference {data.assessment.analysis_id}", "note"))
    if not data.assessment.movements:
        elements.append(paragraph("No movement observations were recorded for this assessment."))
        return elements

    comparisons = {row.movement: row for row in data.comparisons}
    trends = {row.movement: row for row in data.movement_trends}
    for observation in data.assessment.movements:
        movement = observation.movement
        comparison, trend = comparisons[movement], trends[movement]
        elements.append(paragraph(label(movement), "subhead"))
        baseline_session = data.assessments_by_id.get(comparison.baseline_session_id)
        baseline = find_observation(baseline_session, movement)
        baseline_when = date_label(baseline_session.completed_at) if baseline_session else "unavailable"
        elements.append(paragraph(
            f"Comparison status. {label(comparison.status)}. "
            f"Baseline {baseline_when}."
            f" Selected session confidence {confidence_text(observation.confidence)}.", "note",
        ))
        conditions = observation.conditions
        mode = observation.data_mode or (conditions.data_mode if conditions else None)
        elements.append(paragraph(
            f"Measured at {timestamp(observation.measured_at) if observation.measured_at else MISSING} | "
            f"Data mode {label(mode)}.", "note",
        ))
        if data.assessment.observation_status == "abstained":
            code = observation.abstention_reason
            reason = LIMITATIONS.get(code, label(code)) if code else "The reason was not recorded"
            elements.append(paragraph(f"Measurements withheld. {reason}.", "note"))
        if conditions:
            elements.append(paragraph(
                f"Protocol {label(conditions.protocol)} | Camera {label(conditions.camera_view)} | "
                f"Scoring {label(conditions.scoring_version)} | Model {conditions.model_version or MISSING}.", "note",
            ))
        else:
            elements.append(paragraph("Protocol, camera view, and scoring version were not recorded.", "note"))

        elements.append(table(
            ("Measure", "Baseline", "Selected session", "Change"),
            [
                ("Movement score (/100)", value_text(baseline.score if baseline else None),
                 value_text(observation.score), delta_text(comparison.score_difference, " pts")),
                ("Asymmetry", value_text(baseline.asymmetry_percent if baseline else None, "%"),
                 value_text(observation.asymmetry_percent, "%"), delta_text(comparison.asymmetry_change, " pp")),
                ("Repetition consistency", value_text(baseline.repetition_consistency_percent if baseline else None, "%"),
                 value_text(observation.repetition_consistency_percent, "%"),
                 delta_text(comparison.repetition_consistency_change, " pp")),
            ], (0.36, 0.18, 0.23, 0.23),
        ))
        if comparison.limitations:
            explanations = [LIMITATIONS.get(code, label(code)) for code in comparison.limitations]
            elements.append(paragraph(". ".join(explanations) + ".", "note"))
        if observation.joint_metrics:
            deltas = {(row.name, row.side): row for row in comparison.joint_metric_differences}
            elements.append(table(
                ("Joint measurement", "Baseline", "Selected session", "Change"),
                ((
                    f"{label(metric.name)} | {label(metric.side)}",
                    value_text(delta.baseline, f" {metric.unit}") if delta else "Unavailable",
                    value_text(metric.value, f" {metric.unit}"),
                    delta_text(delta.difference, f" {metric.unit}") if delta else "Unavailable",
                ) for metric in observation.joint_metrics for delta in (deltas.get((metric.name, metric.side)),)),
                (0.36, 0.18, 0.23, 0.23),
            ))

        selected_at = observation.measured_at or data.assessment.completed_at
        points = tuple(
            (point.measured_at or point.completed_at, point.comparable_score)
            for point in trend.points if (point.measured_at or point.completed_at) <= selected_at
        )
        if any(score is not None for _, score in points):
            elements.append(KeepTogether([
                paragraph(f"{label(movement)} score history (/100)", "subhead"),
                progress_chart(points, 100, TEAL, connect=True),
                Spacer(1, 4),
                paragraph(
                    "The chart shows baseline and comparable performance scores through the selected assessment.",
                    "note",
                ),
            ]))
        else:
            elements.append(paragraph("There are no comparable scores to chart for this movement.", "note"))
    return elements


def symptoms(data: ReportData) -> list:
    elements = [
        paragraph("Self-reported symptoms at download", "section"),
        paragraph(
            f"Entries from the {data.lookback_days} days before this report was generated. "
            "Reports can precede or follow the selected assessment.", "note",
        ),
    ]
    if data.symptoms_truncated:
        elements.append(paragraph(
            f"Showing the latest {len(data.symptoms)} symptom reports in this period. "
            "The trend is unavailable because earlier entries were omitted.", "note",
        ))
    if not data.symptoms:
        elements.append(paragraph("No symptoms were reported in this period."))
        return elements
    elements.append(table(
        ("Reported on (UTC)", "Area and intensity", "Reported details"),
        ((
            timestamp(row.recorded_at), f"{label(row.side)} {label(row.region).lower()} | {row.intensity}/10",
            " | ".join(filter(None, (
                f"{label(row.pain_type)}. {row.duration_minutes} min. {label(row.onset)} onset. {label(row.progression)}.",
                row.location_details, label(row.activity_related_symptoms.timing) + ".",
                row.activity_related_symptoms.activity, row.activity_related_symptoms.symptoms,
            ))),
        ) for row in data.symptoms), (0.21, 0.27, 0.52),
    ))
    chart_header = [
        paragraph("Symptom intensity over time", "section"),
        paragraph("Each marker shows the last reported intensity for that body area on a reporting day.", "note"),
    ]
    for trend in data.symptom_trends:
        points = tuple((row.recorded_at, row.intensity) for row in trend.points)
        elements.append(KeepTogether([
            *chart_header,
            paragraph(f"{label(trend.side)} {label(trend.region).lower()} (/10) | {label(trend.status)}", "subhead"),
            progress_chart(points, 10, AMBER, connect=False),
        ]))
        chart_header = []
    return elements


def render_pdf(data: ReportData) -> bytes:
    with BytesIO() as output:
        doc = SimpleDocTemplate(
            output, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=76, bottomMargin=52,
            title="SafeMove Movement Assessment Report", author="SafeMove",
            subject="Movement observations, reported symptoms, and progress",
        )

        def draw_page(canvas: Canvas, document: SimpleDocTemplate) -> None:
            if document.page > MAX_PAGES:
                raise ValueError("Report exceeds the page limit.")
            page_chrome(canvas, document, data)

        sections = overview(data) + observations(data) + symptoms(data)
        if data.offline_context:
            sections.append(paragraph("Offline review context", "section"))
            sections.extend(paragraph(line) for line in data.offline_context)
        doc.build(sections, onFirstPage=draw_page, onLaterPages=draw_page)
        if output.tell() > MAX_BYTES:
            raise ValueError("Report exceeds the PDF size limit.")
        return output.getvalue()
