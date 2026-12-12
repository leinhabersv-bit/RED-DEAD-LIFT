import type { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type {
    AnalysisResponse,
    CoachingResponse,
    ExplainResponse,
    GhostSource,
    Movement,
    PracticeStep,
    ProgressPage,
    ProviderFailureCode,
    Recommendation,
    SafetyDecision,
    TrainingPlan,
} from "../../types/contracts.ts";

export type CoachingClient = ReturnType<typeof createConfiguredApiClient>;

export interface CoachingProps {
    /** Optional injected API client for P5 integration or unit tests. */
    client?: CoachingClient;
    /** Initial mock scenario (used when VITE_API_MODE=mock). */
    initialScenario?: string;
    /** Optional controlled scenario synchronized from a parent workspace shell. */
    controlledScenario?: string;
    /** Omit standalone topbar/compliance/footer when embedded inside a unified shell. */
    embedded?: boolean;
    /** Optional active session ID from P3/Dashboard handoff. */
    sessionId?: string | null;
    /** Optional movement override from P3 handoff or Overview selection. */
    movement?: Movement | null;
    /** Optional safety decision ID from P2/P3 handoff. */
    safetyDecisionId?: string;
    /** Optional analysis ID for /api/coach/explain. */
    analysisId?: string;
    /** Optional finding ID for /api/coach/explain. */
    findingId?: string;
    /** Optional language tag. */
    language?: string;
    /** Optional navigation callback back to Dashboard. */
    onBackToDashboard?: () => void;
    /** Optional callback when user wants to trigger voice playback of a cue. */
    onSpeakCue?: (cueText: string, priority: "routine" | "urgent") => void;
}

export interface SevenDayPlanItem {
    day: number;
    title: string;
    focus: string;
}

export interface CoachingBundle {
    coaching: ApiResult<CoachingResponse>;
    explain: ApiResult<ExplainResponse>;
    analysis?: ApiResult<AnalysisResponse>;
    progress: ApiResult<ProgressPage>;
}

export interface DerivedCoachingState {
    outcome: "loading" | "available" | "blocked" | "fallback" | "error";
    isHeld: boolean;
    isFallback: boolean;
    isAbstained: boolean;
    safety: SafetyDecision | null;
    blockMessage: string | null;
    fallbackMessage: string | null;
    fallbackCode: ProviderFailureCode | string | null;
    fallbackPolicyVersion: string | null;
    retryAfterSeconds: number | null;
    recommendations: ReadonlyArray<Recommendation>;
    plan: TrainingPlan | null;
    explanationText: string | null;
    explanationEvidence: ReadonlyArray<string>;
    abstainReason: string | null;
    abstainRetryHint: string | null;
    provenanceLabel: string;
    activeMovement: Movement;
}

export interface GhostJointPoint {
    x: number;
    y: number;
    label: string;
}

export interface JointVisibilityMetric {
    label: string;
    quality: number;
    ok: boolean;
}

export interface TimestampFindingItem {
    id: string;
    timestampMs: number;
    phase: string;
    message: string;
}

export interface GhostOverlayFrame {
    frameNumber: number;
    timestampMs: number;
    phaseLabel: string;
    phaseName: string;
    source: GhostSource;
    sourceLabel: string;
    targetAngleDeg: number;
    observedAngleDeg: number;
    cue: string;
    targetJoints: ReadonlyArray<GhostJointPoint>;
    observedJoints: ReadonlyArray<GhostJointPoint>;
    segments: ReadonlyArray<readonly [number, number]>;
}

export interface ActivePracticeSummary {
    recommendation: Recommendation;
    step: PracticeStep;
    stepIndex: number;
    completedReps: number;
    elapsedSeconds: number;
    isRunning: boolean;
    stoppedForDiscomfort: boolean;
}
