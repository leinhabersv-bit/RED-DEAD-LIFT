from datetime import UTC, datetime
from uuid import NAMESPACE_URL, UUID, uuid5

from ..personalization.safe_gate import STATUS_ORDER, SafeGate, urgent_decision
from ..personalization.schemas import InjuryRecord, PainRecord
from ..personalization.screening_schemas import SafetyDecision
from .schemas import Alert, Alerts, PainTrends


CONSULT_ACTION = "Pause the affected activity and discuss the reported symptoms or restrictions with a qualified healthcare professional."
CAUTION_ACTION = "Follow any professional restrictions and review the recorded injury before continuing the affected activity."


def screening_alert(
    user_id: UUID, decision: SafetyDecision, now: datetime, session_id: UUID | None = None,
) -> Alert | None:
    if decision.status == "eligible":
        return None
    codes = tuple(sorted(decision.reason_codes))
    scope = str(session_id) if session_id is not None else now.astimezone(UTC).date().isoformat()
    key = ":".join((str(user_id), "screening", scope, decision.status,
                    *codes, *sorted(decision.restricted_movements)))
    return Alert(
        id=uuid5(NAMESPACE_URL, f"safemove:{key}"), source="screening", session_id=session_id,
        severity=decision.status, reason_codes=codes, created_at=now,
        recommended_next_action=decision.escalation_message or CONSULT_ACTION,
    )


def independent_alerts(
    user_id: UUID, pain: tuple[PainRecord, ...], injuries: tuple[InjuryRecord, ...], trends: PainTrends,
    safe_gate: SafeGate, now: datetime,
) -> tuple[Alert, ...]:
    alerts = []
    since = now - safe_gate.rules.recent_pain_window
    for record in pain:
        if since <= record.recorded_at <= now:
            alert = pain_report_alert(user_id, record, safe_gate, now)
            if alert is not None:
                alerts.append(alert)
    for injury in injuries:
        review = safe_gate.injury_review(injury)
        if review is None:
            continue
        code, severity = review
        alerts.append(Alert(
            id=uuid5(NAMESPACE_URL, f"safemove:{user_id}:injury:{injury.id}:{code}"),
            source="injury", severity=severity, reason_codes=(code,), evidence_id=injury.id,
            created_at=now, recommended_next_action=CAUTION_ACTION if severity == "caution" else CONSULT_ACTION,
        ))
    for trend in trends.trends:
        if trend.status not in ("worsening", "persistent"):
            continue
        code = f"reported_symptoms_{trend.status}"
        newest = trend.points[-1]
        alerts.append(Alert(
            id=uuid5(NAMESPACE_URL, f"safemove:{user_id}:pain_trend:{code}:{newest.record_id}"),
            source="pain_trend", severity="consult", reason_codes=(code,), evidence_id=newest.record_id,
            created_at=now, recommended_next_action=CONSULT_ACTION,
        ))
    return tuple(alerts)


def pain_report_alert(user_id: UUID, record: PainRecord, safe_gate: SafeGate, now: datetime) -> Alert | None:
    answers = record.red_flags.model_dump()
    flags = tuple(sorted(f"red_flag_{key}" for key, value in answers.items() if value is True))
    if flags:
        decision = urgent_decision(flags)
        severity, codes, action = "urgent", flags, decision.escalation_message
    else:
        codes = safe_gate.symptom_review_codes(record)
        if None in answers.values():
            codes += ("recent_pain_red_flags_unanswered",)
        if not codes:
            return None
        severity, action = "consult", CONSULT_ACTION
    return Alert(
        id=uuid5(NAMESPACE_URL, f"safemove:{user_id}:pain_report:{record.id}"),
        source="pain_report", severity=severity, reason_codes=codes, evidence_id=record.id,
        created_at=now, recommended_next_action=action,
    )


def summarize_alerts(stored: tuple[Alert, ...], current: tuple[Alert, ...]) -> Alerts:
    # Prefer the persisted receipt so reconciliation preserves acknowledgement and the original time.
    current_by_id = {row.id: row for row in current}
    by_id = {**current_by_id, **{row.id: row for row in stored}}
    ordered = tuple(sorted(by_id.values(), key=lambda row: (
        row.acknowledged_at is None, STATUS_ORDER.index(row.severity), row.created_at, row.id,
    ), reverse=True))
    pending = tuple(row for row in ordered if row.acknowledged_at is None)
    active = sorted(current_by_id.values(), key=lambda row: (STATUS_ORDER.index(row.severity), row.id), reverse=True)
    return Alerts(
        alerts=ordered, unacknowledged_count=len(pending), highest_severity=pending[0].severity if pending else None,
        current_alert_ids=tuple(row.id for row in active), highest_current_severity=active[0].severity if active else None,
    )
