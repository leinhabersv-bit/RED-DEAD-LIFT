import type { ApiResult } from "../../services/api-client.ts";
import type {
    AnalysisResponse,
    CoachingResponse,
    Movement,
    SafetyStatus,
} from "../../types/contracts.ts";
import { describeApiFailure } from "../dashboard/dashboardModel.ts";
import type {
    CoachingBundle,
    DerivedCoachingState,
    GhostJointPoint,
    GhostOverlayFrame,
    JointVisibilityMetric,
    SevenDayPlanItem,
    TimestampFindingItem,
} from "./types.ts";

export const DEFAULT_SESSION_ID = "00000000-0000-4000-8000-000000000019";
export const DEFAULT_SAFETY_DECISION_ID = "00000000-0000-4000-8000-000000000009";
export const DEFAULT_ANALYSIS_ID = "00000000-0000-4000-8000-000000000022";
export const DEFAULT_FINDING_ID = "00000000-0000-4000-8000-000000000024";

export const SEVEN_DAY_PROGRAMME: ReadonlyArray<SevenDayPlanItem> = [
    { day: 1, title: "Baseline assessment", focus: "Establish movement reference & symptoms" },
    { day: 2, title: "Guided movement control", focus: "Controlled tempo & knee alignment" },
    { day: 3, title: "Appropriate stability practice", focus: "Unilateral balance & trunk control" },
    { day: 4, title: "Recovery and symptom review", focus: "Pain check-in & workload check" },
    { day: 5, title: "Movement technique practice", focus: "Phase-specific cueing & ghost match" },
    { day: 6, title: "Suitable sport-specific practice", focus: "Low-fatigue movement transfer" },
    { day: 7, title: "Reassessment and comparison", focus: "Verify score delta & pain trend" },
];

export function canAdvanceProgramme(status: SafetyStatus | null | undefined): boolean {
    return status === "eligible" || status === "caution";
}

export function deriveCoachingState(bundle: CoachingBundle): DerivedCoachingState {
    const coachingRes = bundle.coaching;
    const explainRes = bundle.explain;
    const analysisRes = bundle.analysis;
    const progressRes = bundle.progress;

    const activeMovement: Movement =
        progressRes.status === "success" && progressRes.data.items[0]
            ? progressRes.data.items[0].movement
            : analysisRes?.status === "success"
              ? analysisRes.data.movement
              : "squat";

    const progressScoreWithheld =
        progressRes.status === "success" &&
        progressRes.data.items[0] !== undefined &&
        progressRes.data.items[0].score === null;

    const isAbstained =
        (analysisRes?.status === "success" && analysisRes.data.outcome === "abstained") ||
        progressScoreWithheld;
    const abstainReason =
        analysisRes?.status === "success" && analysisRes.data.outcome === "abstained"
            ? analysisRes.data.reason
            : progressScoreWithheld
              ? "Low tracking confidence or active safety restriction."
              : null;
    const abstainRetryHint =
        analysisRes?.status === "success" && analysisRes.data.outcome === "abstained"
            ? analysisRes.data.retry_hint
            : progressScoreWithheld
              ? "Check camera framing, lighting, and safety status before continuing."
              : null;

    if (coachingRes.status === "cancelled") {
        return {
            outcome: "loading",
            isHeld: false,
            isFallback: false,
            isAbstained,
            safety: null,
            blockMessage: null,
            fallbackMessage: null,
            fallbackCode: null,
            fallbackPolicyVersion: null,
            retryAfterSeconds: null,
            recommendations: [],
            plan: null,
            explanationText: null,
            explanationEvidence: [],
            abstainReason,
            abstainRetryHint,
            provenanceLabel: "Loading",
            activeMovement,
        };
    }

    if (coachingRes.status !== "success") {
        const failureText = describeApiFailure(coachingRes, "Coaching recommendations");
        return {
            outcome: "error",
            isHeld: false,
            isFallback: false,
            isAbstained,
            safety: null,
            blockMessage: null,
            fallbackMessage: failureText,
            fallbackCode: coachingRes.status === "unavailable" ? coachingRes.reason : "http_error",
            fallbackPolicyVersion: null,
            retryAfterSeconds: null,
            recommendations: [],
            plan: null,
            explanationText: null,
            explanationEvidence: [],
            abstainReason,
            abstainRetryHint,
            provenanceLabel: "Unavailable",
            activeMovement,
        };
    }

    const payload: CoachingResponse = coachingRes.data;

    if (payload.outcome === "blocked") {
        return {
            outcome: "blocked",
            isHeld: true,
            isFallback: false,
            isAbstained,
            safety: payload.safety,
            blockMessage: payload.message,
            fallbackMessage: null,
            fallbackCode: null,
            fallbackPolicyVersion: null,
            retryAfterSeconds: null,
            recommendations: [],
            plan: null,
            explanationText: null,
            explanationEvidence: [],
            abstainReason,
            abstainRetryHint,
            provenanceLabel: `Safety hold (${payload.safety.status})`,
            activeMovement,
        };
    }

    if (payload.outcome === "fallback") {
        return {
            outcome: "fallback",
            isHeld: false,
            isFallback: true,
            isAbstained,
            safety: payload.safety,
            blockMessage: null,
            fallbackMessage: payload.message,
            fallbackCode: payload.failure.code,
            fallbackPolicyVersion: payload.provenance.policy_version,
            retryAfterSeconds: payload.failure.retry_after_seconds,
            recommendations: [],
            plan: null,
            explanationText: null,
            explanationEvidence: [],
            abstainReason,
            abstainRetryHint,
            provenanceLabel: `Deterministic fallback · ${payload.provenance.policy_version}`,
            activeMovement,
        };
    }

    let explanationText: string | null = null;
    let explanationEvidence: ReadonlyArray<string> = [];
    if (explainRes.status === "success") {
        if (explainRes.data.outcome === "available") {
            explanationText = explainRes.data.explanation;
            explanationEvidence = explainRes.data.evidence;
        } else if (explainRes.data.outcome === "fallback") {
            explanationText = explainRes.data.message;
        }
    }

    return {
        outcome: "available",
        isHeld: false,
        isFallback: false,
        isAbstained,
        safety: payload.safety,
        blockMessage: null,
        fallbackMessage: null,
        fallbackCode: null,
        fallbackPolicyVersion: payload.provenance.policy_version,
        retryAfterSeconds: null,
        recommendations: payload.recommendations,
        plan: payload.plan,
        explanationText,
        explanationEvidence,
        abstainReason,
        abstainRetryHint,
        provenanceLabel: `${payload.provenance.source} · ${payload.provenance.model_version ?? "v1"}`,
        activeMovement,
    };
}

const SKELETON_SEGMENTS: ReadonlyArray<readonly [number, number]> = [
    [0, 1], // head -> neck/mid-shoulder
    [1, 2], // mid-shoulder -> hip-L
    [1, 3], // mid-shoulder -> hip-R
    [2, 3], // pelvis
    [2, 4], // hip-L -> knee-L
    [4, 6], // knee-L -> ankle-L
    [3, 5], // hip-R -> knee-R
    [5, 7], // knee-R -> ankle-R
];

const KEYFRAME_TARGETS: ReadonlyArray<ReadonlyArray<GhostJointPoint>> = [
    [
        { x: 140, y: 28, label: "Head" },
        { x: 140, y: 66, label: "Torso" },
        { x: 118, y: 122, label: "L Hip" },
        { x: 162, y: 122, label: "R Hip" },
        { x: 115, y: 178, label: "L Knee" },
        { x: 165, y: 178, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 136, y: 52, label: "Head" },
        { x: 138, y: 88, label: "Torso" },
        { x: 116, y: 148, label: "L Hip" },
        { x: 164, y: 148, label: "R Hip" },
        { x: 108, y: 188, label: "L Knee" },
        { x: 172, y: 188, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 134, y: 74, label: "Head" },
        { x: 138, y: 110, label: "Torso" },
        { x: 114, y: 170, label: "L Hip" },
        { x: 166, y: 170, label: "R Hip" },
        { x: 104, y: 196, label: "L Knee" },
        { x: 176, y: 196, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 138, y: 40, label: "Head" },
        { x: 140, y: 76, label: "Torso" },
        { x: 117, y: 134, label: "L Hip" },
        { x: 163, y: 134, label: "R Hip" },
        { x: 112, y: 182, label: "L Knee" },
        { x: 168, y: 182, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 140, y: 28, label: "Head" },
        { x: 140, y: 66, label: "Torso" },
        { x: 118, y: 122, label: "L Hip" },
        { x: 162, y: 122, label: "R Hip" },
        { x: 115, y: 178, label: "L Knee" },
        { x: 165, y: 178, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
];

const KEYFRAME_OBSERVED: ReadonlyArray<ReadonlyArray<GhostJointPoint>> = [
    [
        { x: 140, y: 28, label: "Head" },
        { x: 140, y: 66, label: "Torso" },
        { x: 118, y: 122, label: "L Hip" },
        { x: 162, y: 122, label: "R Hip" },
        { x: 117, y: 178, label: "L Knee" },
        { x: 163, y: 178, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 142, y: 54, label: "Head" },
        { x: 141, y: 90, label: "Torso" },
        { x: 118, y: 148, label: "L Hip" },
        { x: 164, y: 148, label: "R Hip" },
        { x: 125, y: 190, label: "L Knee" },
        { x: 156, y: 190, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 144, y: 78, label: "Head" },
        { x: 143, y: 114, label: "Torso" },
        { x: 120, y: 174, label: "L Hip" },
        { x: 168, y: 168, label: "R Hip" },
        { x: 128, y: 198, label: "L Knee" },
        { x: 158, y: 194, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 141, y: 42, label: "Head" },
        { x: 141, y: 78, label: "Torso" },
        { x: 119, y: 135, label: "L Hip" },
        { x: 163, y: 135, label: "R Hip" },
        { x: 122, y: 184, label: "L Knee" },
        { x: 160, y: 184, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
    [
        { x: 140, y: 28, label: "Head" },
        { x: 140, y: 66, label: "Torso" },
        { x: 118, y: 122, label: "L Hip" },
        { x: 162, y: 122, label: "R Hip" },
        { x: 117, y: 178, label: "L Knee" },
        { x: 163, y: 178, label: "R Knee" },
        { x: 112, y: 234, label: "L Ankle" },
        { x: 168, y: 234, label: "R Ankle" },
    ],
];

const KEYFRAME_TARGET_ANGLES = [172, 110, 84, 140, 170] as const;
const KEYFRAME_OBS_ANGLES = [170, 102, 76, 132, 168] as const;

function lerpJoints(
    a: ReadonlyArray<GhostJointPoint>,
    b: ReadonlyArray<GhostJointPoint>,
    t: number,
): ReadonlyArray<GhostJointPoint> {
    return a.map((pt, i) => ({
        x: Math.round((pt.x + (b[i].x - pt.x) * t) * 10) / 10,
        y: Math.round((pt.y + (b[i].y - pt.y) * t) * 10) / 10,
        label: pt.label,
    }));
}

export function buildGhostOverlayFrames(movement: Movement): ReadonlyArray<GhostOverlayFrame> {
    const label = movement.toUpperCase();
    const totalFrames = 24;
    const frames: GhostOverlayFrame[] = [];

    for (let i = 0; i < totalFrames; i += 1) {
        const progress = i / (totalFrames - 1);
        const scaled = progress * 4;
        const seg = Math.min(3, Math.floor(scaled));
        const localT = scaled - seg;
        const timestampMs = i * 100;

        let phaseName = "SETUP";
        let cue = `${label}: Neutral stance with even left-right weight balance before initiation.`;
        if (i >= 4 && i < 10) {
            phaseName = "DESCENT";
            cue = `${label}: Track knees over midfoot (gold ghost) rather than drifting inward (crimson).`;
        } else if (i >= 10 && i < 15) {
            phaseName = "BOTTOM";
            cue = `${label}: Maintain symmetric hip depth and neutral knee tracking at peak flexion.`;
        } else if (i >= 15 && i < 21) {
            phaseName = "ASCENT";
            cue = `${label}: Drive evenly through both heels while keeping knees aligned over toes.`;
        } else if (i >= 21) {
            phaseName = "TOP";
            cue = `${label}: Controlled return to standing posture with locked alignment.`;
        }

        const targetAngleDeg = Math.round(
            KEYFRAME_TARGET_ANGLES[seg] +
                (KEYFRAME_TARGET_ANGLES[seg + 1] - KEYFRAME_TARGET_ANGLES[seg]) * localT,
        );
        const observedAngleDeg = Math.round(
            KEYFRAME_OBS_ANGLES[seg] +
                (KEYFRAME_OBS_ANGLES[seg + 1] - KEYFRAME_OBS_ANGLES[seg]) * localT,
        );

        frames.push({
            frameNumber: i + 1,
            timestampMs,
            phaseName,
            phaseLabel: `${(timestampMs / 1000).toFixed(2)}s · ${phaseName}`,
            source: "synthetic_reference",
            sourceLabel: "SYNTHETIC REFERENCE DEMO",
            targetAngleDeg,
            observedAngleDeg,
            cue,
            targetJoints: lerpJoints(KEYFRAME_TARGETS[seg], KEYFRAME_TARGETS[seg + 1], localT),
            observedJoints: lerpJoints(KEYFRAME_OBSERVED[seg], KEYFRAME_OBSERVED[seg + 1], localT),
            segments: SKELETON_SEGMENTS,
        });
    }
    return frames;
}

export function buildTimestampFindings(movement: Movement): ReadonlyArray<TimestampFindingItem> {
    const label = movement.toUpperCase();
    return [
        {
            id: "f-descent",
            timestampMs: 700,
            phase: "DESCENT",
            message: `${label}: Early inward knee drift observed relative to counterfactual reference.`,
        },
        {
            id: "f-bottom",
            timestampMs: 1200,
            phase: "BOTTOM",
            message: `${label}: Peak flexion asymmetry (8° bilateral delta) at lowest point.`,
        },
        {
            id: "f-ascent",
            timestampMs: 1800,
            phase: "ASCENT",
            message: `${label}: Gradual alignment recovery during controlled drive upward.`,
        },
    ];
}

export function findNearestFrameIndex(
    frames: ReadonlyArray<GhostOverlayFrame>,
    timestampMs: number,
    toleranceMs = 400,
): number | null {
    let bestIdx: number | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < frames.length; i += 1) {
        const diff = Math.abs(frames[i].timestampMs - timestampMs);
        if (diff <= toleranceMs && diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
        }
    }
    return bestIdx;
}

export function buildJointVisibilityMetrics(abstained: boolean): ReadonlyArray<JointVisibilityMetric> {
    if (abstained) {
        return [
            { label: "L Shoulder", quality: 0.72, ok: true },
            { label: "L Hip", quality: 0.48, ok: false },
            { label: "L Knee", quality: 0.34, ok: false },
            { label: "L Ankle", quality: 0.29, ok: false },
        ];
    }
    return [
        { label: "L Shoulder", quality: 0.96, ok: true },
        { label: "L Hip", quality: 0.95, ok: true },
        { label: "L Knee", quality: 0.92, ok: true },
        { label: "L Ankle", quality: 0.94, ok: true },
    ];
}

export function formatElapsedTime(totalSeconds: number): string {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function hasAnalysisFailed(res: ApiResult<AnalysisResponse>): boolean {
    return res.status === "unavailable" || res.status === "error";
}
