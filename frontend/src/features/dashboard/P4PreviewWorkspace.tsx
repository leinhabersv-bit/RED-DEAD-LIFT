import { useState } from "react";
import { Activity, Send, Shield } from "lucide-react";
import type { Movement } from "../../types/contracts.ts";
import { CoachingView } from "../coaching/CoachingView.tsx";
import { VoiceCoachView } from "../voice/VoiceCoachView.tsx";
import { DashboardView } from "./DashboardView.tsx";
import { FrontierOverview } from "./components/FrontierOverview.tsx";
import { MOCK_SCENARIOS } from "./dashboardModel.ts";
import { emitAssessmentComplete } from "./p4Events.ts";
import "./dashboard.css";

type P4ViewMode = "overview" | "dashboard" | "coaching" | "voice";

export function P4PreviewWorkspace() {
    const params = new URLSearchParams(window.location.search);
    const initialScenario = params.get("scenario") ?? "healthy-athlete";
    const initialViewParam = params.get("view");
    const initialView: P4ViewMode =
        initialViewParam === "overview" ||
        initialViewParam === "coaching" ||
        initialViewParam === "voice"
            ? initialViewParam
            : "dashboard";

    const [view, setView] = useState<P4ViewMode>(initialView);
    const [scenario, setScenario] = useState(initialScenario);
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [activeMovement, setActiveMovement] = useState<Movement | null>(null);
    const [pendingCue, setPendingCue] = useState<{
        text: string;
        priority: "routine" | "urgent";
        nonce: number;
    } | null>(null);

    function handleSimulateP3Handoff(movement: Movement = "squat") {
        const sessionId = "00000000-0000-4000-8000-000000000019";
        setActiveSessionId(sessionId);
        emitAssessmentComplete({
            assessment_id: "00000000-0000-4000-8000-000000000022",
            session_id: sessionId,
            movement,
        });
    }

    return (
        <div className="sm-dash">
            <header className="sm-nav">
                <div className="sm-nav-inner">
                    <button
                        type="button"
                        className="sm-brand"
                        style={{ background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left" }}
                        onClick={() => setView("overview")}
                    >
                        <div className="sm-brand-mark" aria-hidden="true">
                            <Activity size={18} />
                        </div>
                        <div>
                            <h1 className="sm-brand-title">
                                RED DEAD <span className="sm-brand-accent">LIFT</span>
                            </h1>
                            <span className="sm-brand-sub">SAFEMOVE · P4 COACHING &amp; RECOVERY SUITE</span>
                        </div>
                    </button>

                    <div className="sm-nav-controls">
                        <label className="sm-scenario-control">
                            <span className="sm-kpi-label">Scenario</span>
                            <select
                                aria-label="Mock scenario selector"
                                className="sm-select"
                                value={scenario}
                                onChange={event => setScenario(event.target.value)}
                            >
                                {MOCK_SCENARIOS.map(option => (
                                    <option key={option.value} value={option.value}>
                                        {option.group}: {option.label}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <button
                            type="button"
                            className="sm-nav-btn"
                            title="Emit safemove:assessment-complete event matching P3 Replay handoff"
                            onClick={() => handleSimulateP3Handoff(activeMovement ?? "squat")}
                        >
                            <Send size={13} aria-hidden="true" />
                            <span>Emit P3 Handoff</span>
                        </button>
                    </div>
                </div>
            </header>

            <div className="sm-compliance-bar">
                <div className="sm-compliance-inner">
                    <div className="sm-compliance-note">
                        <Shield size={13} color="#efb17f" aria-hidden="true" />
                        <span>
                            Movement screening &amp; coaching prototype. No diagnosis or return-to-sport
                            clearance. · Camera video stays on your device.
                        </span>
                    </div>
                    <span className="sm-pill">P4 ISOLATED PREVIEW · MOCK MODE</span>
                </div>
            </div>

            <nav className="sm-rail" aria-label="P4 feature preview switcher">
                <div className="sm-rail-inner">
                    {(
                        [
                            ["overview", "00", "Overview"],
                            ["dashboard", "01", "Dashboard & Recovery"],
                            ["coaching", "02", "Coaching & Ghost-Fit"],
                            ["voice", "03", "Voice & Assistant"],
                        ] as const
                    ).map(([id, stepNum, label]) => (
                        <button
                            key={id}
                            type="button"
                            className={`sm-rail-btn ${view === id ? "sm-rail-btn--active" : ""}`}
                            aria-current={view === id ? "step" : undefined}
                            onClick={() => setView(id)}
                        >
                            <b>{stepNum}</b>
                            <span>{label}</span>
                        </button>
                    ))}
                </div>
            </nav>

            {view === "overview" && (
                <FrontierOverview
                    onOpenDashboard={() => setView("dashboard")}
                    onOpenCoaching={selectedMovement => {
                        if (selectedMovement) setActiveMovement(selectedMovement);
                        setView("coaching");
                    }}
                    onOpenVoice={() => setView("voice")}
                />
            )}

            {view === "dashboard" && (
                <DashboardView
                    key={scenario}
                    embedded
                    controlledScenario={scenario}
                    onOpenCoaching={sessionId => {
                        setActiveSessionId(sessionId);
                        setView("coaching");
                    }}
                    onReassess={() => setView("overview")}
                />
            )}

            {view === "coaching" && (
                <CoachingView
                    key={scenario}
                    embedded
                    controlledScenario={scenario}
                    sessionId={activeSessionId}
                    movement={activeMovement}
                    onBackToDashboard={() => setView("dashboard")}
                    onSpeakCue={(text, priority) => {
                        setPendingCue({ text, priority, nonce: Date.now() });
                        setView("voice");
                    }}
                />
            )}

            {view === "voice" && (
                <VoiceCoachView
                    key={scenario}
                    embedded
                    controlledScenario={scenario}
                    sessionId={activeSessionId}
                    pendingCue={pendingCue}
                    onBackToDashboard={() => setView("dashboard")}
                />
            )}

            <footer className="sm-footer">
                <div className="sm-footer-inner">
                    <span>Red Dead Lift Frontier · SafeMove P4</span>
                    <span>Predict. Prevent. Perform.</span>
                </div>
            </footer>
        </div>
    );
}
