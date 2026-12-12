import { useState } from "react";
import { CalendarClock, CheckCircle2, Sparkles } from "lucide-react";
import type { SafetyStatus, TrainingPlan } from "../../../types/contracts.ts";
import { formatUtcShort } from "../../dashboard/dashboardModel.ts";
import { SEVEN_DAY_PROGRAMME, canAdvanceProgramme } from "../coachingModel.ts";

interface ImprovementPlanPanelProps {
    plan: TrainingPlan | null;
    explanationText: string | null;
    explanationEvidence: ReadonlyArray<string>;
    safetyStatus?: SafetyStatus | null;
}

export function ImprovementPlanPanel({
    plan,
    explanationText,
    explanationEvidence,
    safetyStatus = "eligible",
}: ImprovementPlanPanelProps) {
    const [completedDays, setCompletedDays] = useState<ReadonlyArray<number>>([1]);
    const progressionAllowed = canAdvanceProgramme(safetyStatus);

    function toggleDay(day: number) {
        if (!progressionAllowed) return;
        setCompletedDays(prev =>
            prev.includes(day) ? prev.filter(item => item !== day) : [...prev, day],
        );
    }

    return (
        <section className="sm-card sm-card--ledger" aria-label="Adaptive improvement plan and AI explanation">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">PLAN-X, ADAPT-X &amp; EXPLAIN-X</span>
                    <h2 className="sm-card-title">Adaptive Plan &amp; Finding Explanation</h2>
                </div>
                <div className="sm-pill-group">
                    {plan?.sport && <span className="sm-pill">{plan.sport.toUpperCase()}</span>}
                    <span className="sm-pill sm-pill--amber">
                        {completedDays.length}/{SEVEN_DAY_PROGRAMME.length} DAYS
                    </span>
                </div>
            </div>

            {explanationText && (
                <div className="sm-callout">
                    <div className="sm-pill-group">
                        <Sparkles size={15} color="#922c20" aria-hidden="true" />
                        <strong>Why this was recommended</strong>
                    </div>
                    <p className="sm-callout-body">{explanationText}</p>
                    {explanationEvidence.length > 0 && (
                        <div className="sm-meta-timestamp" style={{ marginTop: "6px" }}>
                            Evidence: {explanationEvidence.join(" · ")}
                        </div>
                    )}
                </div>
            )}

            {!plan ? (
                <div className="sm-empty">No adaptive training plan returned for this session.</div>
            ) : (
                <div className="sm-subsection">
                    <div className="sm-meta-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
                        <div className="sm-meta-cell">
                            <span className="sm-kpi-label">Plan Goal</span>
                            <div className="sm-meta-value">{plan.goal}</div>
                        </div>
                        <div className="sm-meta-cell">
                            <span className="sm-kpi-label">Reassessment Target</span>
                            <div className="sm-meta-value sm-meta-value--amber">
                                <CalendarClock size={14} style={{ verticalAlign: "text-bottom", marginRight: "6px" }} />
                                {plan.reassessment_at ? formatUtcShort(plan.reassessment_at) : "Symptom-gated"}
                            </div>
                        </div>
                    </div>

                    <ul className="sm-row-list">
                        {plan.activities.map((activity, idx) => (
                            <li key={`${activity.id}-${idx}`} className="sm-row-item">
                                <div>
                                    <strong>
                                        {activity.title} ({(activity.movement ?? "general").toUpperCase()})
                                    </strong>
                                    <div className="sm-callout-body">{activity.explanation}</div>
                                </div>
                                <span className="sm-pill sm-pill--amber">
                                    {activity.steps.length} step{activity.steps.length === 1 ? "" : "s"}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div className="sm-subsection sm-subsection--divided">
                <span className="sm-kpi-label">
                    Seven-Day Adaptive Improvement Programme (Pain-Free Progression Only)
                </span>
                <div className="sm-day-grid">
                    {SEVEN_DAY_PROGRAMME.map(item => {
                        const done = completedDays.includes(item.day);
                        return (
                            <button
                                key={item.day}
                                type="button"
                                className={`sm-day-card ${done ? "sm-day-card--done" : ""}`}
                                aria-pressed={done}
                                disabled={!progressionAllowed}
                                onClick={() => toggleDay(item.day)}
                            >
                                <div className="sm-callout-head">
                                    <span className="sm-kpi-label">Day {item.day}</span>
                                    {done && <CheckCircle2 size={14} color="#2f684c" aria-hidden="true" />}
                                </div>
                                <strong style={{ fontSize: "0.9rem" }}>{item.title}</strong>
                                <span className="sm-kpi-sub">{item.focus}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="sm-disclaimer">
                ADAPT-X rule: Difficulty only progresses for pain-free, improving users. Any new
                discomfort or persistent pain immediately suspends progression.
            </div>
        </section>
    );
}
