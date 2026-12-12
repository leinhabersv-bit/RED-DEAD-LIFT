import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Dumbbell, RefreshCw, Shield, ShieldAlert } from "lucide-react";
import { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type {
    CoachingResponse,
    ExplainResponse,
    ProgressPage,
} from "../../types/contracts.ts";
import { MOCK_SCENARIOS } from "../dashboard/dashboardModel.ts";
import {
    SAFEMOVE_EVENTS,
    parseAssessmentCompleteDetail,
    type AssessmentCompleteDetail,
} from "../dashboard/p4Events.ts";
import "../dashboard/dashboard.css";
import {
    DEFAULT_ANALYSIS_ID,
    DEFAULT_FINDING_ID,
    DEFAULT_SAFETY_DECISION_ID,
    DEFAULT_SESSION_ID,
    deriveCoachingState,
} from "./coachingModel.ts";
import { GhostSkeletonPanel } from "./components/GhostSkeletonPanel.tsx";
import { ImprovementPlanPanel } from "./components/ImprovementPlanPanel.tsx";
import { PracticeCoachPanel } from "./components/PracticeCoachPanel.tsx";
import type { CoachingBundle, CoachingProps } from "./types.ts";

const INITIAL_BUNDLE: CoachingBundle = {
    coaching: { status: "cancelled" },
    explain: { status: "cancelled" },
    progress: { status: "cancelled" },
};

export function CoachingView({
    client,
    initialScenario = "healthy-athlete",
    controlledScenario,
    embedded = false,
    sessionId,
    movement,
    safetyDecisionId = DEFAULT_SAFETY_DECISION_ID,
    analysisId = DEFAULT_ANALYSIS_ID,
    findingId = DEFAULT_FINDING_ID,
    language = "en-US",
    onBackToDashboard,
    onSpeakCue,
}: CoachingProps) {
    const [internalScenario, setInternalScenario] = useState(initialScenario);
    const scenario = controlledScenario ?? internalScenario;
    const [loading, setLoading] = useState(true);
    const [reloadTick, setReloadTick] = useState(0);
    const [bundle, setBundle] = useState<CoachingBundle>(INITIAL_BUNDLE);
    const [handoff, setHandoff] = useState<AssessmentCompleteDetail | null>(null);

    const activeClient = useMemo(
        () => client ?? createConfiguredApiClient({ mockScenario: scenario }),
        [client, scenario],
    );
    const isMockMode = activeClient.mode === "mock";
    const resolvedSessionId = handoff?.session_id ?? sessionId ?? DEFAULT_SESSION_ID;

    useEffect(() => {
        function onAssessmentComplete(event: Event) {
            const detail = parseAssessmentCompleteDetail((event as CustomEvent).detail);
            if (!detail) return;
            setHandoff(detail);
            setReloadTick(tick => tick + 1);
        }
        window.addEventListener(SAFEMOVE_EVENTS.assessmentComplete, onAssessmentComplete);
        return () =>
            window.removeEventListener(SAFEMOVE_EVENTS.assessmentComplete, onAssessmentComplete);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        const dataMode = isMockMode ? "synthetic" : "real";

        async function fetchCoaching() {
            const [coaching, explain, progress] = await Promise.all([
                activeClient.request(
                    "getRecommendations",
                    {
                        body: {
                            session_id: resolvedSessionId,
                            safety_decision_id: safetyDecisionId,
                            analysis_id: analysisId,
                            goal: null,
                            language,
                            data_mode: dataMode,
                        },
                    },
                    { signal },
                ),
                activeClient.request(
                    "explainCoaching",
                    {
                        body: {
                            session_id: resolvedSessionId,
                            safety_decision_id: safetyDecisionId,
                            analysis_id: analysisId,
                            finding_id: findingId,
                            language,
                            data_mode: dataMode,
                        },
                    },
                    { signal },
                ),
                activeClient.request("getProgress", { query: { limit: 5 } }, { signal }),
            ]);
            if (signal.aborted) return;
            setBundle({
                coaching: coaching as ApiResult<CoachingResponse>,
                explain: explain as ApiResult<ExplainResponse>,
                progress: progress as ApiResult<ProgressPage>,
            });
            setLoading(false);
        }

        void fetchCoaching();
        return () => controller.abort();
    }, [
        activeClient,
        analysisId,
        findingId,
        isMockMode,
        language,
        reloadTick,
        resolvedSessionId,
        safetyDecisionId,
    ]);

    const state = useMemo(() => deriveCoachingState(bundle), [bundle]);

    function handleScenarioChange(next: string) {
        setLoading(true);
        setInternalScenario(next);
    }

    function handleRefresh() {
        setLoading(true);
        setReloadTick(tick => tick + 1);
    }

    return (
        <div className={`sm-dash ${embedded ? "sm-dash--embedded" : ""}`}>
            {!embedded && (
                <>
                    <header className="sm-nav">
                        <div className="sm-nav-inner">
                            <div className="sm-brand">
                                <div className="sm-brand-mark" aria-hidden="true">
                                    <Dumbbell size={18} />
                                </div>
                                <div>
                                    <h1 className="sm-brand-title">
                                        RED DEAD <span className="sm-brand-accent">LIFT</span>
                                    </h1>
                                    <span className="sm-brand-sub">SAFEMOVE · P4 CORRECTIVE COACHING &amp; GHOST-FIT</span>
                                </div>
                            </div>

                            <div className="sm-nav-controls">
                                {isMockMode && !client && (
                                    <label className="sm-scenario-control">
                                        <span className="sm-kpi-label">Scenario</span>
                                        <select
                                            aria-label="Mock scenario selector"
                                            className="sm-select"
                                            value={scenario}
                                            onChange={event => handleScenarioChange(event.target.value)}
                                        >
                                            {MOCK_SCENARIOS.map(option => (
                                                <option key={option.value} value={option.value}>
                                                    {option.group}: {option.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                                <button
                                    type="button"
                                    className="sm-nav-btn"
                                    onClick={handleRefresh}
                                    disabled={loading}
                                >
                                    <RefreshCw size={14} aria-hidden="true" />
                                    <span>{loading ? "Syncing..." : "Refresh"}</span>
                                </button>
                            </div>
                        </div>
                    </header>

                    <div className="sm-compliance-bar">
                        <div className="sm-compliance-inner">
                            <div className="sm-compliance-note">
                                <Shield size={14} color="#efb17f" aria-hidden="true" />
                                <span>
                                    Corrective practice is gated by MED-GUARD. Stop immediately on new or worsening pain.
                                </span>
                            </div>
                            <span className="sm-pill">
                                {isMockMode ? "SYNTHETIC MOCK MODE" : "LIVE API MODE"}
                            </span>
                        </div>
                    </div>
                </>
            )}

            <main className="sm-container">
                <section className="sm-banner" aria-label="Coaching header">
                    <div>
                        <span className="sm-eyebrow">COACH-X · GHOST-FIT · PLAN-X</span>
                        <h2 className="sm-h1">Personalized Corrective Coaching</h2>
                        <p className="sm-subtitle">
                            Guided exercise steps, counterfactual reference alignment, and adaptive
                            progression gated by your current safety decision.
                        </p>
                    </div>
                    {onBackToDashboard && (
                        <div className="sm-banner-actions">
                            <button type="button" className="sm-btn" onClick={onBackToDashboard}>
                                <ArrowLeft size={14} aria-hidden="true" />
                                <span>Back to Dashboard</span>
                            </button>
                        </div>
                    )}
                </section>

                {loading && (
                    <div className="sm-callout" role="status" aria-live="polite">
                        Loading recommendations, finding explanation, and movement safety gate...
                    </div>
                )}

                {state.isHeld && state.safety && (
                    <section
                        className={`sm-alert-banner sm-alert-banner--${state.safety.status}`}
                        role="alert"
                        aria-label="Coaching safety hold"
                    >
                        <div className="sm-alert-header">
                            <div>
                                <span className="sm-eyebrow">MED-GUARD SAFETY HOLD</span>
                                <h2 className="sm-alert-title">
                                    <ShieldAlert size={20} aria-hidden="true" />
                                    <span>
                                        COACHING BLOCKED ({state.safety.status.toUpperCase()})
                                    </span>
                                </h2>
                            </div>
                            <span className="sm-pill sm-pill--scarlet">NO ACTIONABLE PRACTICE</span>
                        </div>

                        <p className="sm-alert-guidance">
                            {state.blockMessage ??
                                "Exercise guidance is held while a consult or urgent safety condition is active."}
                        </p>

                        {state.safety.referral && (
                            <div className="sm-callout sm-callout--danger">
                                <strong>Referral ({state.safety.referral.urgency}):</strong>{" "}
                                {state.safety.referral.message}
                            </div>
                        )}

                        {state.safety.alert && (
                            <div className="sm-callout sm-callout--danger">
                                <strong>{state.safety.alert.message}</strong> —{" "}
                                {state.safety.alert.action}
                            </div>
                        )}
                    </section>
                )}

                {state.isFallback && (
                    <section className="sm-alert-banner sm-alert-banner--caution" role="status">
                        <div className="sm-alert-header">
                            <div>
                                <span className="sm-eyebrow">DETERMINISTIC FALLBACK</span>
                                <h2 className="sm-alert-title">
                                    AI Recommendation Provider Unavailable
                                </h2>
                            </div>
                            <span className="sm-pill sm-pill--amber">
                                POLICY {state.fallbackPolicyVersion ?? "FALLBACK"}
                            </span>
                        </div>
                        <p className="sm-alert-guidance">
                            {state.fallbackMessage ??
                                "Live recommendation generation is unavailable. Safety restrictions remain active."}
                        </p>
                        <div className="sm-meta-timestamp">
                            Failure code: {state.fallbackCode ?? "unavailable"}
                            {state.retryAfterSeconds !== null
                                ? ` · Retry after ${state.retryAfterSeconds}s`
                                : ""}
                        </div>
                    </section>
                )}

                {state.outcome === "error" && (
                    <div className="sm-callout sm-callout--danger" role="status">
                        {state.fallbackMessage ?? "Unable to load coaching recommendations."}
                    </div>
                )}

                {state.outcome === "available" && (
                    <>
                        <div className="sm-workbench-grid">
                            <GhostSkeletonPanel
                                movement={handoff?.movement ?? movement ?? state.activeMovement}
                                abstained={state.isAbstained}
                                abstainReason={state.abstainReason}
                                abstainRetryHint={state.abstainRetryHint}
                            />
                            <PracticeCoachPanel
                                recommendations={state.recommendations}
                                provenanceLabel={state.provenanceLabel}
                                onSpeakCue={onSpeakCue}
                            />
                        </div>

                        <ImprovementPlanPanel
                            plan={state.plan}
                            explanationText={state.explanationText}
                            explanationEvidence={state.explanationEvidence}
                            safetyStatus={state.safety?.status}
                        />
                    </>
                )}
            </main>

            {!embedded && (
                <footer className="sm-footer">
                    <div className="sm-footer-inner">
                        <span>Red Dead Lift Frontier · SafeMove P4</span>
                        <span>Predict. Prevent. Perform.</span>
                    </div>
                </footer>
            )}
        </div>
    );
}
