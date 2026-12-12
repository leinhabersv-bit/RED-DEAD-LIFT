import { useState } from "react";
import { ArrowRight, CheckCircle2, X } from "lucide-react";
import type { Movement } from "../../../types/contracts.ts";
import { emitAssessmentComplete } from "../p4Events.ts";

interface MovementGuide {
    id: Movement;
    name: string;
    view: string;
    focus: string;
    framingCue: string;
}

const MOVEMENT_GUIDES: ReadonlyArray<MovementGuide> = [
    {
        id: "deadlift",
        name: "Deadlift",
        view: "Side View",
        focus: "Unloaded hip hinge, trunk neutrality & bilateral lockout",
        framingCue:
            "Position your phone at hip height on your side so head, shoulders, hips, knees, and ankles remain fully inside the frame.",
    },
    {
        id: "squat",
        name: "Squat",
        view: "Front / Side View",
        focus: "Knee alignment, depth symmetry & torso control",
        framingCue:
            "Stand 2 to 3 meters back with even lighting so both knees and feet remain clearly visible throughout descent and ascent.",
    },
    {
        id: "lunge",
        name: "Lunge",
        view: "Front View",
        focus: "Pelvic stability, knee tracking & left-right balance",
        framingCue:
            "Face the camera directly with enough clearance for a full forward step while keeping head-to-toe landmarks in frame.",
    },
    {
        id: "running",
        name: "Running",
        view: "Side / Rear View",
        focus: "Stride symmetry, cadence rhythm & stance control",
        framingCue:
            "Keep the camera steady at mid-thigh height with a clean backdrop so foot strike and knee drive stay unobstructed.",
    },
    {
        id: "jump",
        name: "Jump",
        view: "Front View",
        focus: "Landing symmetry, knee valgus & post-landing stabilization",
        framingCue:
            "Leave extra vertical headroom above your standing reach so takeoff, flight, and landing remain completely inside frame.",
    },
];

interface FrontierOverviewProps {
    onOpenDashboard: () => void;
    onOpenCoaching: (movement?: Movement) => void;
    onOpenVoice: () => void;
}

export function FrontierOverview({
    onOpenDashboard,
    onOpenCoaching,
    onOpenVoice,
}: FrontierOverviewProps) {
    const [selectedGuide, setSelectedGuide] = useState<MovementGuide | null>(null);
    const [checklistConfirmed, setChecklistConfirmed] = useState(false);

    function openGuide(guide: MovementGuide) {
        setSelectedGuide(guide);
        setChecklistConfirmed(false);
    }

    function launchCoachingFromGuide() {
        if (!selectedGuide) return;
        const movement = selectedGuide.id;
        emitAssessmentComplete({
            assessment_id: "00000000-0000-4000-8000-000000000022",
            session_id: "00000000-0000-4000-8000-000000000019",
            movement,
        });
        setSelectedGuide(null);
        onOpenCoaching(movement);
    }

    return (
        <main className="sm-container">
            {/* 2-Column Frontier Hero (Matches red-dead-lift-frontier.vercel.app /) */}
            <section className="sm-hero-split" aria-label="Red Dead Lift P4 Overview">
                <div className="sm-hero-left">
                    <span className="sm-eyebrow" style={{ color: "#efb17f" }}>
                        MOVEMENT COACHING &amp; RECOVERY
                    </span>
                    <h2 className="sm-hero-display">
                        RED DEAD <em>LIFT.</em>
                    </h2>
                    <p className="sm-subtitle">
                        Review movement scores, independent pain progression, counterfactual Ghost-Fit
                        coaching, and priority voice guidance — built to match the Red Dead Lift
                        Frontier screening workflow.
                    </p>
                    <div className="sm-banner-actions">
                        <button
                            type="button"
                            className="sm-btn sm-btn--amber"
                            onClick={onOpenDashboard}
                        >
                            <span>Open P4 Dashboard</span>
                            <ArrowRight size={15} aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            className="sm-btn"
                            style={{ background: "#211918", color: "#f3e7d3", borderColor: "#a9845f" }}
                            onClick={() => onOpenCoaching("squat")}
                        >
                            <span>Open Coaching &amp; Ghost-Fit</span>
                        </button>
                    </div>
                </div>

                <div className="sm-hero-right" aria-hidden="true">
                    <span className="sm-hud-badge sm-hud-tl">DEADLIFT | SIDE VIEW</span>
                    <svg viewBox="0 0 220 220" width="210" height="210">
                        {[44, 88, 132, 176].map(x => (
                            <line
                                key={x}
                                x1={x}
                                y1={0}
                                x2={x}
                                y2={220}
                                stroke="#5A4535"
                                opacity="0.28"
                            />
                        ))}
                        <polyline
                            points="110,30 110,74 88,128 84,186"
                            fill="none"
                            stroke="#FFB900"
                            strokeWidth="3.5"
                            strokeDasharray="6 4"
                            strokeLinecap="round"
                        />
                        <polyline
                            points="110,74 134,128 138,186"
                            fill="none"
                            stroke="#FFB900"
                            strokeWidth="3.5"
                            strokeDasharray="6 4"
                            strokeLinecap="round"
                        />
                        <polyline
                            points="116,34 114,76 92,132 84,186"
                            fill="none"
                            stroke="#D40810"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                        />
                        <polyline
                            points="114,76 132,130 138,186"
                            fill="none"
                            stroke="#D40810"
                            strokeWidth="3.2"
                            strokeLinecap="round"
                        />
                        {[
                            [116, 34, 7],
                            [114, 76, 4],
                            [92, 132, 4],
                            [132, 130, 4],
                            [84, 186, 4],
                            [138, 186, 4],
                        ].map(([cx, cy, r], i) => (
                            <circle
                                key={i}
                                cx={cx}
                                cy={cy}
                                r={r}
                                fill="#F4EDE0"
                                stroke="#0D0B0A"
                                strokeWidth="1.5"
                            />
                        ))}
                    </svg>
                    <span className="sm-hud-badge sm-hud-br">LANDMARKS ONLY · P4 COACHING</span>
                </div>
            </section>

            {/* 5-Movement Library (Matches "Choose your movement." + Setup Modal) */}
            <section className="sm-card" aria-label="Choose your movement">
                <div className="sm-card-header">
                    <div>
                        <span className="sm-eyebrow">FIVE CORE MOVEMENT PROTOCOLS</span>
                        <h2 className="sm-card-title">Choose your movement.</h2>
                    </div>
                    <span className="sm-pill">CLICK FOR FRAMING &amp; GHOST-FIT</span>
                </div>

                <div className="sm-movement-grid">
                    {MOVEMENT_GUIDES.map(guide => (
                        <button
                            key={guide.id}
                            type="button"
                            className="sm-movement-card"
                            onClick={() => openGuide(guide)}
                        >
                            <span className="sm-kpi-label">{guide.view}</span>
                            <h3>{guide.name}</h3>
                            <span className="sm-kpi-sub">{guide.focus}</span>
                        </button>
                    ))}
                </div>
            </section>

            {/* 3-Step Protocol Strip (Matches 00 Overview Cards) */}
            <section className="sm-protocol-grid" aria-label="SafeMove P4 Workflow">
                <div className="sm-card">
                    <span className="sm-eyebrow">01 · SAFETY &amp; PROGRESS</span>
                    <h3 className="sm-card-title">Screen &amp; verify trends</h3>
                    <p className="sm-kpi-sub">
                        Review MED-GUARD status, baseline-to-latest movement scores, daily pain
                        check-ins, wearable snapshots, and clinician-ready JSON reports.
                    </p>
                    <button type="button" className="sm-btn sm-btn--primary" onClick={onOpenDashboard}>
                        <span>Open Dashboard</span>
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                </div>

                <div className="sm-card">
                    <span className="sm-eyebrow">02 · COACH-X &amp; GHOST-FIT</span>
                    <h3 className="sm-card-title">Practice with Ghost-Fit</h3>
                    <p className="sm-kpi-sub">
                        Scrub the counterfactual skeleton trace, jump to timestamp-linked findings,
                        track reps &amp; timer, and follow your 7-day adaptive programme.
                    </p>
                    <button
                        type="button"
                        className="sm-btn sm-btn--primary"
                        onClick={() => onOpenCoaching("squat")}
                    >
                        <span>Open Coaching</span>
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                </div>

                <div className="sm-card sm-card--ledger">
                    <span className="sm-eyebrow">03 · VOICE-X &amp; CONVERSE-X</span>
                    <h3 className="sm-card-title">Listen &amp; ask SafeMove</h3>
                    <p className="sm-kpi-sub">
                        Enable opt-in spoken cues with urgent safety interruption, deterministic
                        text-only fallback, and grounded movement Q&amp;A.
                    </p>
                    <button type="button" className="sm-btn sm-btn--primary" onClick={onOpenVoice}>
                        <span>Open Voice Coach</span>
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                </div>
            </section>

            {/* Movement Framing Setup Modal (Exact Match to Landing Page <dialog>) */}
            {selectedGuide && (
                <div
                    className="sm-dialog-backdrop"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="sm-guide-dialog-title"
                >
                    <div className="sm-dialog-card">
                        <div className="sm-card-header">
                            <div>
                                <span className="sm-eyebrow">SETUP GUIDE · {selectedGuide.view}</span>
                                <h2 id="sm-guide-dialog-title" className="sm-card-title">
                                    {selectedGuide.name} setup
                                </h2>
                            </div>
                            <button
                                type="button"
                                className="sm-btn"
                                style={{ minHeight: "36px", padding: "6px 10px" }}
                                aria-label="Close setup guide"
                                onClick={() => setSelectedGuide(null)}
                            >
                                <X size={16} aria-hidden="true" />
                            </button>
                        </div>

                        <p style={{ margin: 0 }}>{selectedGuide.framingCue}</p>

                        <label className="sm-check-box">
                            <input
                                type="checkbox"
                                checked={checklistConfirmed}
                                onChange={event => setChecklistConfirmed(event.target.checked)}
                            />
                            <span>I&apos;ve reviewed the camera framing.</span>
                        </label>

                        <div className="sm-callout" role="status">
                            {checklistConfirmed ? (
                                <span className="sm-pill-group">
                                    <CheckCircle2 size={15} color="#2f684c" aria-hidden="true" />
                                    <strong>Framing checklist complete.</strong>
                                </span>
                            ) : (
                                "Review the framing cue before you open P4 coaching."
                            )}
                        </div>

                        <div className="sm-action-row" style={{ justifyContent: "flex-end" }}>
                            <button
                                type="button"
                                className="sm-btn"
                                onClick={() => setSelectedGuide(null)}
                            >
                                Close
                            </button>
                            <button
                                type="button"
                                className="sm-btn sm-btn--primary"
                                onClick={launchCoachingFromGuide}
                            >
                                <span>Open {selectedGuide.name} Coaching</span>
                                <ArrowRight size={14} aria-hidden="true" />
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
}
