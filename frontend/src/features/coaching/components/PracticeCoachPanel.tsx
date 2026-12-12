import { useEffect, useState } from "react";
import { Check, OctagonX, Pause, Play, Plus, RotateCcw, Volume2 } from "lucide-react";
import type { Recommendation } from "../../../types/contracts.ts";
import { formatElapsedTime } from "../coachingModel.ts";

interface PracticeCoachPanelProps {
    recommendations: ReadonlyArray<Recommendation>;
    provenanceLabel: string;
    onSpeakCue?: (cueText: string, priority: "routine" | "urgent") => void;
}

export function PracticeCoachPanel({
    recommendations,
    provenanceLabel,
    onSpeakCue,
}: PracticeCoachPanelProps) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [stepIndex, setStepIndex] = useState(0);
    const [reps, setReps] = useState(0);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [running, setRunning] = useState(false);
    const [discomfortStopped, setDiscomfortStopped] = useState(false);

    const activeRec = recommendations[selectedIndex] ?? recommendations[0] ?? null;

    useEffect(() => {
        if (!running || discomfortStopped) return;
        const timer = window.setInterval(() => {
            setElapsedSeconds(prev => prev + 1);
        }, 1000);
        return () => window.clearInterval(timer);
    }, [running, discomfortStopped]);

    if (!activeRec) {
        return (
            <section className="sm-card" aria-label="Guided corrective coaching">
                <div className="sm-card-header">
                    <div>
                        <span className="sm-eyebrow">COACH-X · GUIDED PRACTICE</span>
                        <h2 className="sm-card-title">Corrective Exercise Coach</h2>
                    </div>
                </div>
                <div className="sm-empty">No corrective recommendations are available for this session.</div>
            </section>
        );
    }

    const activeStep = activeRec.steps[stepIndex] ?? activeRec.steps[0] ?? null;

    function handleSelectRecommendation(idx: number) {
        setSelectedIndex(idx);
        setStepIndex(0);
        setReps(0);
        setElapsedSeconds(0);
        setRunning(false);
        setDiscomfortStopped(false);
    }

    function handleDiscomfortStop() {
        setRunning(false);
        setDiscomfortStopped(true);
        onSpeakCue?.("Discomfort reported. Stopping exercise immediately. Please rest and log symptoms.", "urgent");
    }

    function handleReset() {
        setRunning(false);
        setDiscomfortStopped(false);
        setReps(0);
        setElapsedSeconds(0);
        setStepIndex(0);
    }

    return (
        <section className="sm-card" aria-label="Guided corrective coaching">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">COACH-X · {provenanceLabel.toUpperCase()}</span>
                    <h2 className="sm-card-title">Guided Corrective Practice</h2>
                </div>
                <span className="sm-pill sm-pill--amber">
                    {(activeRec.movement ?? "general").toUpperCase()}
                </span>
            </div>

            {recommendations.length > 1 && (
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    {recommendations.map((rec, idx) => (
                        <button
                            key={rec.id}
                            type="button"
                            className={`sm-btn ${idx === selectedIndex ? "sm-btn--primary" : ""}`}
                            onClick={() => handleSelectRecommendation(idx)}
                        >
                            {rec.title}
                        </button>
                    ))}
                </div>
            )}

            <div className="sm-callout">
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ color: "var(--sm-white)" }}>{activeRec.title}</strong>
                    {activeRec.sport && <span className="sm-pill">Sport: {activeRec.sport}</span>}
                </div>
                <p style={{ margin: "6px 0 0", fontSize: "0.88rem" }}>{activeRec.explanation}</p>
            </div>

            {discomfortStopped && (
                <div className="sm-callout sm-callout--danger" role="alert">
                    <strong>Practice stopped for discomfort:</strong> Do not continue loading the
                    affected area. Record any new or worsening pain in the Dashboard and seek
                    professional review if symptoms persist.
                </div>
            )}

            <div className="sm-kpi-grid">
                <div className="sm-kpi-well">
                    <span className="sm-kpi-label">Repetitions Logged</span>
                    <span className="sm-kpi-value sm-kpi-value--amber">
                        {reps}
                        {activeStep?.repetitions !== null && activeStep?.repetitions !== undefined
                            ? ` / ${activeStep.repetitions}`
                            : ""}
                    </span>
                    <span className="sm-kpi-sub">Controlled pace · stop on discomfort</span>
                </div>
                <div className="sm-kpi-well">
                    <span className="sm-kpi-label">Session Timer</span>
                    <span className="sm-kpi-value">{formatElapsedTime(elapsedSeconds)}</span>
                    <span className="sm-kpi-sub">
                        {running ? "Active coaching timer" : discomfortStopped ? "Stopped" : "Paused"}
                    </span>
                </div>
            </div>

            <div>
                <span className="sm-kpi-label" style={{ display: "block", marginBottom: "8px" }}>
                    Practice Steps
                </span>
                <ul className="sm-row-list">
                    {activeRec.steps.map((step, idx) => {
                        const isCurrent = idx === stepIndex;
                        return (
                            <li
                                key={`${activeRec.id}-step-${idx}`}
                                className="sm-row-item"
                                style={{
                                    borderLeftColor: isCurrent ? "var(--sm-amber)" : "var(--sm-crimson)",
                                }}
                            >
                                <div>
                                    <strong style={{ color: "var(--sm-white)" }}>
                                        Step {idx + 1}: {step.instruction}
                                    </strong>
                                    <div className="sm-kpi-sub" style={{ marginTop: "4px" }}>
                                        Target reps: {step.repetitions ?? "As comfortable"} · Duration:{" "}
                                        {step.duration_seconds !== null ? `${step.duration_seconds}s` : "Controlled tempo"}
                                    </div>
                                </div>
                                <div style={{ display: "flex", gap: "6px" }}>
                                    <button
                                        type="button"
                                        className={`sm-btn ${isCurrent ? "sm-btn--amber" : ""}`}
                                        onClick={() => setStepIndex(idx)}
                                    >
                                        {isCurrent ? <Check size={13} aria-hidden="true" /> : null}
                                        <span>{isCurrent ? "Active" : "Focus"}</span>
                                    </button>
                                    {onSpeakCue && (
                                        <button
                                            type="button"
                                            className="sm-btn"
                                            aria-label={`Speak step ${idx + 1}`}
                                            onClick={() => onSpeakCue(step.instruction, "routine")}
                                        >
                                            <Volume2 size={13} aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            </div>

            {activeRec.restrictions.length > 0 && (
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    {activeRec.restrictions.map((r, idx) => (
                        <span key={`${r.movement ?? "all"}-${idx}`} className="sm-pill sm-pill--scarlet">
                            {r.kind.toUpperCase()} {r.movement ?? "activity"}: {r.reason}
                        </span>
                    ))}
                </div>
            )}

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                    type="button"
                    className="sm-btn sm-btn--primary"
                    disabled={discomfortStopped}
                    onClick={() => setRunning(prev => !prev)}
                >
                    {running ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    <span>{running ? "Pause Practice" : "Start Practice"}</span>
                </button>
                <button
                    type="button"
                    className="sm-btn sm-btn--amber"
                    disabled={discomfortStopped}
                    onClick={() => setReps(prev => prev + 1)}
                >
                    <Plus size={14} aria-hidden="true" />
                    <span>Log Rep</span>
                </button>
                <button type="button" className="sm-btn" onClick={handleReset}>
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>Reset</span>
                </button>
                <button
                    type="button"
                    className="sm-btn sm-btn--stop"
                    onClick={handleDiscomfortStop}
                >
                    <OctagonX size={14} aria-hidden="true" />
                    <span>Discomfort Stop</span>
                </button>
            </div>
        </section>
    );
}
