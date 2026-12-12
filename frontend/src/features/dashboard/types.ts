import type { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type {
    AlertsPage,
    AssessmentReport,
    IntegrationStatus,
    PainPage,
    PainTrend,
    ProgressPage,
    SafetyStatus,
    Side,
} from "../../types/contracts.ts";

export type DashboardClient = ReturnType<typeof createConfiguredApiClient>;

export type DashboardTab = "all" | "overview" | "progress" | "recovery" | "report";

export type MockScenarioOption = {
    value: string;
    label: string;
    group: "Core" | "Safety Holds" | "Edge & Faults";
};

export interface DailyPainCheckInDraft {
    region: string;
    side: Side;
    intensity: number;
    durationHours: number | null;
    trend: PainTrend;
    persistent: boolean;
}

export interface BodyRegionOption {
    id: string;
    label: string;
    region: string;
    side: Side;
    view: "front" | "back" | "both";
    cx: number;
    cy: number;
}

export interface DashboardProps {
    /** Optional injected API client for P5 integration or unit tests. */
    client?: DashboardClient;
    /** Initial mock scenario (used when running in VITE_API_MODE=mock). */
    initialScenario?: string;
    /** Optional controlled scenario synchronized from a parent workspace shell. */
    controlledScenario?: string;
    /** Report ID to load via GET /api/report/{id}. */
    reportId?: string;
    /** Omit standalone topbar/compliance/footer when embedded inside a unified shell. */
    embedded?: boolean;
    /** Optional navigation callback for P5 shared routing to P4 Coaching. */
    onOpenCoaching?: (sessionId: string | null) => void;
    /** Optional navigation callback to return to P3 Assessment / Reassess. */
    onReassess?: () => void;
}

export interface DashboardDataBundle {
    progress: ApiResult<ProgressPage>;
    alerts: ApiResult<AlertsPage>;
    pain: ApiResult<PainPage>;
    report: ApiResult<AssessmentReport>;
    integrations: ApiResult<IntegrationStatus>;
}

export interface DualVerifyEvaluation {
    movementDirection: "improving" | "unchanged" | "worsening" | "unavailable";
    painTrend: "improving" | "unchanged" | "worsening" | "unknown" | "none";
    safetyOverridesProgress: boolean;
    headline: string;
    detail: string;
}

export interface FormattedDelta {
    pointsLabel: string;
    percentLabel: string;
    isPositive: boolean | null;
}

export interface DashboardSummaryState {
    effectiveSafetyStatus: SafetyStatus;
    isHoldActive: boolean;
    isUrgent: boolean;
    hasWorseningOrPersistentPain: boolean;
    hasLowConfidenceOrAbstention: boolean;
    isProviderDegraded: boolean;
    isCameraOnly: boolean;
    hasTimeoutOrOutage: boolean;
    dualVerify: DualVerifyEvaluation;
}
