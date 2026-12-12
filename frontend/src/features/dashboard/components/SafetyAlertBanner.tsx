import { AlertTriangle, CheckCircle2, ChevronDown, OctagonAlert, ShieldAlert } from "lucide-react";
import type { ApiResult } from "../../../services/api-client.ts";
import type { AlertsPage, Restriction, SafetyStatus } from "../../../types/contracts.ts";
import { describeApiFailure, formatUtcShort } from "../dashboardModel.ts";

interface SafetyAlertBannerProps {
    effectiveStatus: SafetyStatus;
    alertsResult: ApiResult<AlertsPage>;
    restrictions: ReadonlyArray<Restriction>;
    isProviderDegraded: boolean;
    onAcknowledgeStop?: () => void;
    stopAcknowledged?: boolean;
}

const STATUS_META: Record<
    SafetyStatus,
    { label: string; badge: string; guidance: string }
> = {
    urgent: {
        label: "LEVEL 4 — URGENT MEDICAL ATTENTION",
        badge: "URGENT HOLD",
        guidance:
            "Stop exercise immediately and seek urgent or emergency medical evaluation. Actionable coaching and progression are blocked.",
    },
    consult: {
        label: "LEVEL 3 — PROFESSIONAL CONSULTATION RECOMMENDED",
        badge: "CONSULT HOLD",
        guidance:
            "Pause affected movements and arrange review with a doctor or physiotherapist. Movement coaching is held.",
    },
    caution: {
        label: "LEVEL 2 — CAUTION & RESTRICTIONS ACTIVE",
        badge: "CAUTION",
        guidance:
            "Proceed only with permitted movements. Observe restrictions below and stop immediately if discomfort increases.",
    },
    eligible: {
        label: "LEVEL 1 — ROUTINE MONITORING",
        badge: "ELIGIBLE",
        guidance:
            "No blocking symptoms reported in this check. Continue permitted monitoring and reassess if symptoms appear.",
    },
};

export function SafetyAlertBanner({
    effectiveStatus,
    alertsResult,
    restrictions,
    isProviderDegraded,
    onAcknowledgeStop,
    stopAcknowledged = false,
}: SafetyAlertBannerProps) {
    const meta = STATUS_META[effectiveStatus];
    const alerts = alertsResult.status === "success" ? alertsResult.data.items : [];
    const alertsFailure = describeApiFailure(alertsResult, "Safety alerts");

    const Icon =
        effectiveStatus === "urgent"
            ? OctagonAlert
            : effectiveStatus === "consult"
              ? ShieldAlert
              : effectiveStatus === "caution"
                ? AlertTriangle
                : CheckCircle2;

    return (
        <section
            aria-label="Safety and medical escalation status"
            className={`sm-alert-banner sm-alert-banner--${effectiveStatus}`}
            role={effectiveStatus === "urgent" || effectiveStatus === "consult" ? "alert" : "region"}
        >
            <div className="sm-alert-header">
                <div>
                    <span className="sm-eyebrow">MED-GUARD · DETERMINISTIC SAFETY GATE</span>
                    <h2 className="sm-alert-title">
                        <Icon size={20} aria-hidden="true" />
                        <span>{meta.label}</span>
                    </h2>
                </div>

                <div className="sm-alert-badges">
                    <span
                        className={`sm-pill ${
                            effectiveStatus === "urgent" || effectiveStatus === "consult"
                                ? "sm-pill--scarlet"
                                : effectiveStatus === "caution"
                                  ? "sm-pill--amber"
                                  : "sm-pill--ok"
                        }`}
                    >
                        {meta.badge}
                    </span>
                    {isProviderDegraded && (
                        <span className="sm-pill sm-pill--amber">PROVIDER FALLBACK ACTIVE</span>
                    )}
                </div>
            </div>

            <p className="sm-alert-guidance">{meta.guidance}</p>

            {alertsFailure && (
                <div className="sm-callout sm-callout--danger" role="status">
                    {alertsFailure}
                </div>
            )}

            {alerts.length > 0 && (
                <ul className="sm-alert-list">
                    {alerts.map(alert => (
                        <li key={alert.id} className="sm-alert-item">
                            <div>
                                <div className="sm-pill-group">
                                    <span className="sm-pill sm-pill--scarlet">{alert.severity}</span>
                                    <strong style={{ color: "var(--sm-white)" }}>{alert.message}</strong>
                                </div>
                                <div className="sm-callout-body">
                                    Recommended action: {alert.action}
                                </div>
                            </div>
                            <span className="sm-meta-timestamp">
                                {formatUtcShort(alert.created_at)} · {alert.data_mode.toUpperCase()}
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {restrictions.length > 0 && (
                <details className="sm-details" open>
                    <summary className="sm-details-summary">
                        <span className="sm-kpi-label">
                            Movement restrictions ({restrictions.length})
                        </span>
                        <ChevronDown size={15} className="sm-details-chevron" aria-hidden="true" />
                    </summary>
                    <div className="sm-details-body">
                        <div className="sm-pill-group">
                            {restrictions.map((item, idx) => (
                                <span
                                    key={`${item.movement ?? "all"}-${idx}`}
                                    className="sm-pill sm-pill--amber"
                                >
                                    {item.kind.toUpperCase()} {item.movement ?? "activity"}:{" "}
                                    {item.reason}
                                </span>
                            ))}
                        </div>
                    </div>
                </details>
            )}

            {(effectiveStatus === "urgent" || effectiveStatus === "consult") && onAcknowledgeStop && (
                <div className="sm-alert-action-row">
                    <button
                        type="button"
                        className="sm-btn sm-btn--primary"
                        onClick={onAcknowledgeStop}
                        disabled={stopAcknowledged}
                    >
                        {stopAcknowledged ? "Activity Paused — Review Recommended" : "Stop & Acknowledge Hold"}
                    </button>
                    <span className="sm-kpi-sub">
                        Safety holds take precedence over movement scores and AI provider availability.
                    </span>
                </div>
            )}
        </section>
    );
}
