import { useEffect, useMemo, useState } from "react";
import { Activity, ArrowRight, RefreshCw, RotateCcw, Shield } from "lucide-react";
import { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type { PainRecord, SafetyDecision } from "../../types/contracts.ts";
import {
    DEFAULT_REPORT_ID,
    MOCK_SCENARIOS,
    buildPainCheckInRequest,
    deriveDashboardSummary,
    describeApiFailure,
    unwrapData,
} from "./dashboardModel.ts";
import { PainAndWearablePanel } from "./components/PainAndWearablePanel.tsx";
import { ProgressOverview } from "./components/ProgressOverview.tsx";
import { ReportAndStatusPanel } from "./components/ReportAndStatusPanel.tsx";
import { SafetyAlertBanner } from "./components/SafetyAlertBanner.tsx";
import "./dashboard.css";
import {
    SAFEMOVE_EVENTS,
    parseAssessmentCompleteDetail,
    type AssessmentCompleteDetail,
} from "./p4Events.ts";
import type {
    DailyPainCheckInDraft,
    DashboardDataBundle,
    DashboardProps,
    DashboardTab,
} from "./types.ts";

const LOADING_BUNDLE: DashboardDataBundle = {
    progress: { status: "cancelled" },
    alerts: { status: "cancelled" },
    pain: { status: "cancelled" },
    report: { status: "cancelled" },
    integrations: { status: "cancelled" },
};

const TABS: ReadonlyArray<{ id: DashboardTab; label: string }> = [
    { id: "all", label: "00 FULL DOSSIER" },
    { id: "overview", label: "01 SAFETY GATE" },
    { id: "progress", label: "02 PROGRESS & TRENDS" },
    { id: "recovery", label: "03 PAIN & RECOVERY" },
    { id: "report", label: "04 REPORT & PROVIDERS" },
];

export function DashboardView({
    client,
    initialScenario = "healthy-athlete",
    controlledScenario,
    reportId = DEFAULT_REPORT_ID,
    embedded = false,
    onOpenCoaching,
    onReassess,
}: DashboardProps) {
    const [internalScenario, setInternalScenario] = useState(initialScenario);
    const scenario = controlledScenario ?? internalScenario;
    const [activeTab, setActiveTab] = useState<DashboardTab>("all");
    const [loading, setLoading] = useState(true);
    const [reloadTick, setReloadTick] = useState(0);
    const [stopAcknowledged, setStopAcknowledged] = useState(false);
    const [bundle, setBundle] = useState<DashboardDataBundle>(LOADING_BUNDLE);
    const [localCheckIns, setLocalCheckIns] = useState<ReadonlyArray<PainRecord>>([]);
    const [latestSafetyCheck, setLatestSafetyCheck] = useState<SafetyDecision | null>(null);
    const [submittingCheckIn, setSubmittingCheckIn] = useState(false);
    const [checkInMessage, setCheckInMessage] = useState<string | null>(null);
    const [handoffReceipt, setHandoffReceipt] = useState<AssessmentCompleteDetail | null>(null);

    const activeClient = useMemo(
        () => client ?? createConfiguredApiClient({ mockScenario: scenario }),
        [client, scenario],
    );

    const isMockMode = activeClient.mode === "mock";

    useEffect(() => {
        function handleAssessmentComplete(event: Event) {
            const detail = parseAssessmentCompleteDetail((event as CustomEvent).detail);
            if (!detail) return;
            setHandoffReceipt(detail);
            setReloadTick(tick => tick + 1);
        }
        window.addEventListener(SAFEMOVE_EVENTS.assessmentComplete, handleAssessmentComplete);
        return () =>
            window.removeEventListener(
                SAFEMOVE_EVENTS.assessmentComplete,
                handleAssessmentComplete,
            );
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        async function fetchDashboard() {
            const [progress, alerts, pain, report, integrations] = await Promise.all([
                activeClient.request("getProgress", { query: { limit: 20 } }, { signal }),
                activeClient.request("getAlerts", { query: { limit: 20 } }, { signal }),
                activeClient.request("listPain", { query: { limit: 20 } }, { signal }),
                activeClient.request("getReport", { path: { id: reportId } }, { signal }),
                activeClient.request("getIntegrationStatus", {}, { signal }),
            ]);
            if (signal.aborted) return;
            setBundle({
                progress: progress as ApiResult<
                    NonNullable<
                        ReturnType<typeof unwrapData<typeof progress extends ApiResult<infer T> ? T : never>>
                    >
                >,
                alerts,
                pain,
                report,
                integrations,
            });
            setLocalCheckIns([]);
            setLatestSafetyCheck(null);
            setCheckInMessage(null);
            setStopAcknowledged(false);
            setLoading(false);
        }
        void fetchDashboard();
        return () => controller.abort();
    }, [activeClient, reportId, reloadTick]);

    function handleScenarioChange(nextScenario: string) {
        setLoading(true);
        setStopAcknowledged(false);
        setInternalScenario(nextScenario);
    }

    function handleRefresh() {
        setLoading(true);
        setStopAcknowledged(false);
        setReloadTick(tick => tick + 1);
    }

    async function handleSubmitPainCheckIn(draft: DailyPainCheckInDraft) {
        setSubmittingCheckIn(true);
        setCheckInMessage(null);
        const dataMode = isMockMode ? "synthetic" : "real";
        const painPayload = buildPainCheckInRequest(draft, dataMode);
        const progressDataCurrent = unwrapData(bundle.progress);
        const currentEntry = progressDataCurrent?.items[0] ?? null;

        const [painRes, safetyRes] = await Promise.all([
            activeClient.request("recordPain", { body: painPayload }),
            activeClient.request("checkSafety", {
                body: {
                    session_id: currentEntry?.session_id ?? null,
                    requested_movements: [currentEntry?.movement ?? "squat"],
                    current_pain: painPayload,
                    injury_ids: [],
                    critical_information_complete: true,
                    data_mode: dataMode,
                },
            }),
        ]);

        setSubmittingCheckIn(false);

        if (painRes.status !== "success") {
            setCheckInMessage(
                describeApiFailure(painRes, "Daily symptom check-in") ??
                    "Could not submit symptom check-in.",
            );
            return;
        }

        setLocalCheckIns(prev => [painRes.data, ...prev]);
        if (safetyRes.status === "success") {
            setLatestSafetyCheck(safetyRes.data);
        }
        setCheckInMessage(
            `Symptom check-in recorded (${painRes.data.pain.location.region}, ${painRes.data.pain.intensity}/10, ${painRes.data.pain.trend}). Safety gate re-evaluated.`,
        );
    }

    const latestCheckInPain = localCheckIns[0] ?? null;
    const summary = useMemo(
        () => deriveDashboardSummary(bundle, { latestCheckInPain, latestSafetyCheck }),
        [bundle, latestCheckInPain, latestSafetyCheck],
    );
    const progressData = unwrapData(bundle.progress);
    const reportData = unwrapData(bundle.report);
    const latestEntry = progressData?.items[0] ?? null;
    const latestSessionId = latestEntry?.session_id ?? reportData?.session_id ?? null;
    const wearable = latestEntry?.recovery?.wearable ?? null;
    const recoveryPain = latestEntry?.recovery?.pain ?? null;
    const restrictions =
        latestSafetyCheck?.restrictions ??
        reportData?.safety.restrictions ??
        latestEntry?.recovery?.restrictions ??
        [];

    const showSafety = true;
    const showProgress = activeTab === "all" || activeTab === "progress";
    const showRecovery = activeTab === "all" || activeTab === "recovery";
    const showReport = activeTab === "all" || activeTab === "report";

    return (
        <div className={`sm-dash ${embedded ? "sm-dash--embedded" : ""}`}>
            {!embedded && (
                <>
                    <header className="sm-nav">
                        <div className="sm-nav-inner">
                            <div className="sm-brand">
                                <div className="sm-brand-mark" aria-hidden="true">
                                    <Activity size={18} />
                                </div>
                                <div>
                                    <h1 className="sm-brand-title">
                                        RED DEAD <span className="sm-brand-accent">LIFT</span>
                                    </h1>
                                    <span className="sm-brand-sub">SAFEMOVE · P4 PROGRESS &amp; RECOVERY DOSSIER</span>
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

                                <span className="sm-pill">
                                    {summary.isCameraOnly ? "CAMERA-ONLY" : "WEARABLE-ENHANCED"}
                                </span>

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
                                    Movement intelligence prototype. No clinical diagnosis or return-to-sport clearance.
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
                <section className="sm-banner" aria-label="Dashboard overview">
                    <div>
                        <span className="sm-eyebrow">PREDICT · PREVENT · PERFORM</span>
                        <h2 className="sm-h1">Movement &amp; Recovery Field Dossier</h2>
                        <p className="sm-subtitle">
                            Track baseline-to-latest movement scores, independent pain progression,
                            optional wearable context, and clinician-ready assessment summaries.
                        </p>
                    </div>

                    <div className="sm-banner-actions">
                        <span className="sm-pill" style={{ background: "#1a1412", color: "#efb17f", borderColor: "#a9845f" }}>
                            {summary.isCameraOnly ? "CAMERA-ONLY" : "WEARABLE-ENHANCED"}
                        </span>
                        {onReassess && (
                            <button type="button" className="sm-btn" onClick={onReassess}>
                                <RotateCcw size={14} aria-hidden="true" />
                                <span>Reassess</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className="sm-btn sm-btn--primary"
                            disabled={summary.isHoldActive || !onOpenCoaching}
                            title={
                                summary.isHoldActive
                                    ? "Coaching blocked during consult/urgent safety hold"
                                    : !onOpenCoaching
                                      ? "Coaching route integration pending P5 wiring"
                                      : "Open corrective coaching"
                            }
                            onClick={() => onOpenCoaching?.(latestSessionId)}
                        >
                            <span>
                                {summary.isHoldActive ? "Coaching Held" : "Open Coaching"}
                            </span>
                            <ArrowRight size={14} aria-hidden="true" />
                        </button>
                    </div>
                </section>

                <nav className="sm-tabs" aria-label="Dashboard sections">
                    {TABS.map(tab => (
                        <button
                            key={tab.id}
                            type="button"
                            className={`sm-tab ${activeTab === tab.id ? "sm-tab--active" : ""}`}
                            aria-pressed={activeTab === tab.id}
                            onClick={() => setActiveTab(tab.id)}
                        >
                            {tab.label}
                        </button>
                    ))}
                </nav>

                {loading && (
                    <div className="sm-callout" role="status" aria-live="polite">
                        Loading SafeMove progress, pain records, safety alerts, and report...
                    </div>
                )}

                {handoffReceipt && (
                    <div className="sm-callout" role="status">
                        <strong>P3 → P4 Handoff Received ({SAFEMOVE_EVENTS.assessmentComplete}):</strong>{" "}
                        Session <code>{handoffReceipt.session_id.slice(0, 8)}</code> ·{" "}
                        {handoffReceipt.movement.toUpperCase()} assessment synced.
                    </div>
                )}

                {showSafety && (
                    <SafetyAlertBanner
                        effectiveStatus={summary.effectiveSafetyStatus}
                        alertsResult={bundle.alerts}
                        restrictions={restrictions}
                        isProviderDegraded={summary.isProviderDegraded}
                        onAcknowledgeStop={() => setStopAcknowledged(true)}
                        stopAcknowledged={stopAcknowledged}
                    />
                )}

                {showProgress && (
                    <ProgressOverview
                        progressResult={bundle.progress}
                        dualVerify={summary.dualVerify}
                        isHoldActive={summary.isHoldActive}
                    />
                )}

                {(showRecovery || showReport) && (
                    <div className={showRecovery && showReport ? "sm-grid-2" : ""}>
                        {showRecovery && (
                            <PainAndWearablePanel
                                painResult={bundle.pain}
                                recoveryPain={recoveryPain}
                                localCheckIns={localCheckIns}
                                wearable={wearable}
                                submittingCheckIn={submittingCheckIn}
                                checkInStatusMessage={checkInMessage}
                                onSubmitCheckIn={draft => void handleSubmitPainCheckIn(draft)}
                            />
                        )}
                        {showReport && (
                            <ReportAndStatusPanel
                                reportResult={bundle.report}
                                integrationsResult={bundle.integrations}
                            />
                        )}
                    </div>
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
