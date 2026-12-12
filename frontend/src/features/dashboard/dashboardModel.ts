import type { ApiResult } from "../../services/api-client.ts";
import type {
    AssessmentReport,
    DataMode,
    PainRecord,
    PainRequest,
    ProgressEntry,
    ProviderStatus,
    Reassessment,
    SafetyAlert,
    SafetyDecision,
    SafetyStatus,
    WearableSnapshot,
} from "../../types/contracts.ts";
import type {
    BodyRegionOption,
    DailyPainCheckInDraft,
    DashboardDataBundle,
    DashboardSummaryState,
    DualVerifyEvaluation,
    FormattedDelta,
    MockScenarioOption,
} from "./types.ts";

export const DEFAULT_REPORT_ID = "00000000-0000-4000-8000-000000000035";

export const BODY_REGIONS: ReadonlyArray<BodyRegionOption> = [
    { id: "neck", label: "Neck", region: "Neck", side: "midline", view: "both", cx: 70, cy: 34 },
    { id: "l-shoulder", label: "L Shoulder", region: "Left shoulder", side: "left", view: "both", cx: 46, cy: 50 },
    { id: "r-shoulder", label: "R Shoulder", region: "Right shoulder", side: "right", view: "both", cx: 94, cy: 50 },
    { id: "chest", label: "Chest & Core", region: "Chest and core", side: "midline", view: "front", cx: 70, cy: 70 },
    { id: "lower-back", label: "Lower Back", region: "Lower back", side: "midline", view: "back", cx: 70, cy: 84 },
    { id: "l-hip", label: "L Hip", region: "Left hip", side: "left", view: "both", cx: 56, cy: 102 },
    { id: "r-hip", label: "R Hip", region: "Right hip", side: "right", view: "both", cx: 84, cy: 102 },
    { id: "l-knee", label: "L Knee", region: "Left knee", side: "left", view: "both", cx: 56, cy: 144 },
    { id: "r-knee", label: "R Knee", region: "Right knee", side: "right", view: "both", cx: 84, cy: 144 },
    { id: "l-ankle", label: "L Ankle", region: "Left ankle", side: "left", view: "both", cx: 56, cy: 184 },
    { id: "r-ankle", label: "R Ankle", region: "Right ankle", side: "right", view: "both", cx: 84, cy: 184 },
];

export const MOCK_SCENARIOS: ReadonlyArray<MockScenarioOption> = [
    { value: "healthy-athlete", label: "Healthy Athlete (Eligible)", group: "Core" },
    { value: "caution", label: "Caution (Restricted Deadlift)", group: "Core" },
    { value: "previous-knee-injury", label: "Previous Knee Injury", group: "Core" },
    { value: "synthetic-wearable", label: "Wearable-Enhanced (Synthetic)", group: "Core" },
    { value: "camera-only", label: "Camera-Only Mode", group: "Core" },
    { value: "movement-deterioration", label: "Movement Deterioration", group: "Core" },
    { value: "consult", label: "Consult Hold (Medical Review)", group: "Safety Holds" },
    { value: "urgent", label: "Urgent Hold (Red-Flag)", group: "Safety Holds" },
    { value: "persistent-pain", label: "Persistent Pain Hold", group: "Safety Holds" },
    { value: "worsening-symptoms", label: "Worsening Symptoms Hold", group: "Safety Holds" },
    { value: "urgent-provider-unavailable", label: "Urgent Hold + Provider Outage", group: "Safety Holds" },
    { value: "low-confidence", label: "Low Confidence / Abstention", group: "Edge & Faults" },
    { value: "provider-unavailable", label: "Provider Unavailable (Fallback)", group: "Edge & Faults" },
    { value: "network-timeout", label: "Network Timeout (5s > 4s limit)", group: "Edge & Faults" },
    { value: "unauthorized", label: "HTTP 401 Unauthorized", group: "Edge & Faults" },
    { value: "server-error", label: "HTTP 500 Server Error", group: "Edge & Faults" },
];

const SAFETY_RANK: Record<SafetyStatus, number> = {
    eligible: 0,
    caution: 1,
    consult: 2,
    urgent: 3,
};

export function pickHighestSafetyStatus(statuses: ReadonlyArray<SafetyStatus | null | undefined>): SafetyStatus {
    let highest: SafetyStatus = "eligible";
    for (const status of statuses) {
        if (status && SAFETY_RANK[status] > SAFETY_RANK[highest]) {
            highest = status;
        }
    }
    return highest;
}

export function isSafetyHold(status: SafetyStatus): boolean {
    return status === "consult" || status === "urgent";
}

export function formatScoreDelta(comparison: Reassessment | null): FormattedDelta {
    if (!comparison) {
        return { pointsLabel: "Unavailable", percentLabel: "Unavailable", isPositive: null };
    }
    const pts = comparison.score_point_change;
    const pct = comparison.percent_change;
    const pointsLabel = pts === null ? "Unavailable" : `${pts > 0 ? "+" : ""}${pts} score pts`;
    const percentLabel = pct === null
        ? "Relative % unavailable"
        : `${pct > 0 ? "+" : ""}${Number(pct.toFixed(1))}% relative`;
    return {
        pointsLabel,
        percentLabel,
        isPositive: pts === null ? null : pts > 0,
    };
}

export function formatUtcShort(timestamp: string | null | undefined): string {
    if (!timestamp) return "Unavailable";
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) return timestamp;
    return parsed.toISOString().replace(".000Z", "Z").replace("T", " ");
}

export function formatDuration(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined) return "Unavailable";
    const mins = Math.round(seconds / 60);
    if (mins < 60) return `${mins} min`;
    const hours = seconds / 3600;
    return `${hours.toFixed(1)} h`;
}

export function formatConfidence(confidence: number | null | undefined): string {
    if (confidence === null || confidence === undefined) return "Unavailable";
    return `${Math.round(confidence * 100)}% (${confidence.toFixed(2)})`;
}

export function describeApiFailure<T>(result: ApiResult<T>, label: string): string | null {
    if (result.status === "success" || result.status === "cancelled") return null;
    if (result.status === "unavailable") {
        if (result.reason === "timeout") {
            return `${label} timed out before the server responded. Safety holds and fallback controls remain active.`;
        }
        if (result.reason === "network") {
            return `${label} is unreachable due to a network error.`;
        }
        return `${label} temporarily unavailable (HTTP ${result.httpStatus ?? "503"}).`;
    }
    if (result.reason === "protocol") {
        return `${label} failed protocol validation (HTTP ${result.httpStatus}).`;
    }
    const code = result.error?.code ?? `http_${result.httpStatus}`;
    const msg = result.error?.message ?? `Request failed with HTTP ${result.httpStatus}.`;
    return `${label} error (${code}): ${msg}`;
}

export function evaluateDualVerify(
    latestEntry: ProgressEntry | null,
    latestPain: PainRecord | null,
    safetyStatus: SafetyStatus,
): DualVerifyEvaluation {
    const comparison = latestEntry?.comparison ?? null;
    let movementDirection: DualVerifyEvaluation["movementDirection"] = "unavailable";
    if (comparison && comparison.score_point_change !== null) {
        if (comparison.score_point_change > 0) movementDirection = "improving";
        else if (comparison.score_point_change < 0) movementDirection = "worsening";
        else movementDirection = "unchanged";
    }

    const painTrend: DualVerifyEvaluation["painTrend"] = latestPain ? latestPain.pain.trend : "none";
    const painConcern =
        latestPain !== null &&
        (latestPain.pain.trend === "worsening" || latestPain.pain.persistent === true);

    if (safetyStatus === "urgent") {
        return {
            movementDirection,
            painTrend,
            safetyOverridesProgress: true,
            headline: "Urgent safety hold overrides movement metrics",
            detail: "Red-flag or urgent clinical alert active. Pause activity and seek urgent medical attention regardless of movement score.",
        };
    }

    if (movementDirection === "improving" && painConcern) {
        return {
            movementDirection,
            painTrend,
            safetyOverridesProgress: true,
            headline: "Movement score rose, but pain requires caution",
            detail: "A higher movement index is never medical recovery or clearance. Reported persistent or worsening pain overrides movement gains.",
        };
    }

    if (safetyStatus === "consult" || painConcern) {
        return {
            movementDirection,
            painTrend,
            safetyOverridesProgress: true,
            headline: "Professional consultation recommended",
            detail: "Ongoing or worsening symptoms override movement practice progression. Defer affected activities.",
        };
    }

    if (movementDirection === "improving") {
        return {
            movementDirection,
            painTrend,
            safetyOverridesProgress: false,
            headline: "Movement index improved without worsening symptoms",
            detail: "Descriptive improvement observed against baseline. Continue monitoring pain and confidence before progressing.",
        };
    }

    return {
        movementDirection,
        painTrend,
        safetyOverridesProgress: false,
        headline: "Pain and movement tracked independently",
        detail: "SafeMove evaluates symptom progression separately from movement scores so rising scores never mask pain.",
    };
}

export function unwrapData<T>(result: ApiResult<T>): T | null {
    return result.status === "success" ? result.data : null;
}

export function buildPainCheckInRequest(
    draft: DailyPainCheckInDraft,
    dataMode: DataMode,
    nowIso = new Date().toISOString(),
): PainRequest {
    const clampedIntensity = Math.min(10, Math.max(0, Math.round(draft.intensity)));
    const region = draft.region.trim() || "knee";
    const duration =
        draft.durationHours !== null && Number.isFinite(draft.durationHours) && draft.durationHours >= 0
            ? draft.durationHours
            : null;
    return {
        intensity: clampedIntensity,
        duration_hours: duration,
        location: {
            region,
            side: draft.side,
            detail: null,
        },
        trend: draft.trend,
        persistent: draft.persistent,
        measured_at: nowIso,
        data_mode: dataMode,
    };
}

export function derivePainCheckInSafetyFloor(pain: PainRequest | null): SafetyStatus {
    if (!pain) return "eligible";
    if (pain.intensity >= 8 && pain.trend === "worsening") return "urgent";
    if (pain.trend === "worsening" || pain.persistent === true || pain.intensity >= 6) return "consult";
    if (pain.intensity >= 3) return "caution";
    return "eligible";
}

export function deriveDashboardSummary(
    bundle: DashboardDataBundle,
    extra?: {
        latestCheckInPain?: PainRecord | null;
        latestSafetyCheck?: SafetyDecision | null;
    },
): DashboardSummaryState {
    const progress = unwrapData(bundle.progress);
    const alerts = unwrapData(bundle.alerts);
    const painPage = unwrapData(bundle.pain);
    const report = unwrapData(bundle.report);
    const integrations = unwrapData(bundle.integrations);

    const latestEntry = progress?.items[0] ?? null;
    const latestPain =
        extra?.latestCheckInPain ?? latestEntry?.recovery?.pain ?? painPage?.items[0] ?? null;
    const alertStatuses = (alerts?.items ?? []).map((item: SafetyAlert) => item.severity);

    const effectiveSafetyStatus = pickHighestSafetyStatus([
        latestEntry?.safety_status,
        report?.safety.status,
        extra?.latestSafetyCheck?.status,
        derivePainCheckInSafetyFloor(extra?.latestCheckInPain?.pain ?? null),
        ...alertStatuses,
    ]);

    const hold = isSafetyHold(effectiveSafetyStatus);
    const hasWorseningOrPersistentPain =
        latestPain !== null &&
        (latestPain.pain.trend === "worsening" || latestPain.pain.persistent === true);

    const hasLowConfidenceOrAbstention = Boolean(
        latestEntry && (latestEntry.score === null || (latestEntry.score.confidence !== null && latestEntry.score.confidence < 0.7)),
    );

    const capabilities: ProviderStatus[] = integrations?.capabilities ?? [];
    const isProviderDegraded = capabilities.some(
        cap => cap.availability === "unavailable" || cap.availability === "degraded",
    );

    const wearable: WearableSnapshot | null = latestEntry?.recovery?.wearable ?? null;
    const isCameraOnly = wearable === null;

    const results = [bundle.progress, bundle.alerts, bundle.pain, bundle.report, bundle.integrations];
    const hasTimeoutOrOutage = results.some(
        r => r.status === "unavailable" || r.status === "error",
    );

    return {
        effectiveSafetyStatus,
        isHoldActive: hold,
        isUrgent: effectiveSafetyStatus === "urgent",
        hasWorseningOrPersistentPain,
        hasLowConfidenceOrAbstention,
        isProviderDegraded,
        isCameraOnly,
        hasTimeoutOrOutage,
        dualVerify: evaluateDualVerify(latestEntry, latestPain, effectiveSafetyStatus),
    };
}

export function buildReportExportJson(report: AssessmentReport): string {
    return JSON.stringify(
        {
            exported_at: new Date().toISOString(),
            notice: "Synthetic or prototype assessment record — not a clinical diagnosis.",
            report,
        },
        null,
        2,
    );
}
