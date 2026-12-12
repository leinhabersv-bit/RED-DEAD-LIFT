import { useEffect, useMemo, useState } from "react";
import { Eye, EyeOff, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import type { Movement } from "../../../types/contracts.ts";
import {
    buildGhostOverlayFrames,
    buildJointVisibilityMetrics,
    buildTimestampFindings,
    findNearestFrameIndex,
} from "../coachingModel.ts";

interface GhostSkeletonPanelProps {
    movement: Movement;
    abstained: boolean;
    abstainReason: string | null;
    abstainRetryHint: string | null;
}

export function GhostSkeletonPanel({
    movement,
    abstained,
    abstainReason,
    abstainRetryHint,
}: GhostSkeletonPanelProps) {
    const frames = useMemo(() => buildGhostOverlayFrames(movement), [movement]);
    const findings = useMemo(() => buildTimestampFindings(movement), [movement]);
    const joints = useMemo(() => buildJointVisibilityMetrics(abstained), [abstained]);

    const [frameIndex, setFrameIndex] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [showGhost, setShowGhost] = useState(true);

    useEffect(() => {
        if (!playing) return;
        const timer = window.setInterval(() => {
            setFrameIndex(prev => (prev + 1) % frames.length);
        }, 160);
        return () => window.clearInterval(timer);
    }, [playing, frames.length]);

    const current = frames[frameIndex % frames.length];
    const angleDelta = current.targetAngleDeg - current.observedAngleDeg;
    const minObservedKnee = Math.min(...frames.map(f => f.observedAngleDeg));
    const calibrationPct = abstained ? 42 : 100;

    function handleJumpToTimestamp(timestampMs: number) {
        setPlaying(false);
        const target = findNearestFrameIndex(frames, timestampMs, 400);
        if (target !== null) {
            setFrameIndex(target);
        }
    }

    return (
        <section className="sm-viewport" aria-label="Ghost reference skeleton overlay">
            <div className="sm-viewport-head">
                <div>
                    <span className="sm-eyebrow" style={{ marginBottom: "2px" }}>
                        GHOST-FIT &amp; REPLAY · {movement.toUpperCase()}
                    </span>
                    <h2 className="sm-card-title" style={{ fontSize: "1.2rem" }}>
                        Reference &amp; Counterfactual Skeleton
                    </h2>
                </div>
                <div className="sm-pill-group">
                    <span className="sm-pill sm-pill--amber">{current.sourceLabel}</span>
                    <span className="sm-meta-timestamp">
                        {current.frameNumber} / {frames.length}
                    </span>
                </div>
            </div>

            {abstained && (
                <div style={{ padding: "10px 16px 0" }}>
                    <div className="sm-callout sm-callout--danger" role="status">
                        <strong>Tracking abstained ({abstainReason ?? "low confidence"}):</strong>{" "}
                        {abstainRetryHint ??
                            "Recalibrate camera framing and lighting before relying on alignment comparisons."}
                    </div>
                </div>
            )}

            <div className="sm-viewport-stage">
                <span className="sm-hud-badge sm-hud-tl">{current.phaseLabel}</span>
                <span className="sm-hud-badge sm-hud-br">LANDMARKS ONLY · NO RAW VIDEO</span>

                <svg
                    viewBox="0 0 280 256"
                    role="img"
                    aria-label={`${movement} ghost skeleton overlay at ${current.phaseLabel}`}
                    style={{
                        width: "100%",
                        maxHeight: "300px",
                        display: "block",
                    }}
                >
                    {[35, 70, 105, 140, 175, 210, 245].map(x => (
                        <line
                            key={`vx-${x}`}
                            x1={x}
                            y1={0}
                            x2={x}
                            y2={256}
                            stroke="#5A4535"
                            opacity="0.24"
                            strokeWidth="1"
                        />
                    ))}
                    {[52, 104, 156, 208].map(y => (
                        <line
                            key={`hy-${y}`}
                            x1={0}
                            y1={y}
                            x2={280}
                            y2={y}
                            stroke="#5A4535"
                            opacity="0.18"
                            strokeWidth="1"
                        />
                    ))}

                    {/* Target counterfactual ghost skeleton (#FFB900 gold dashed) */}
                    {showGhost &&
                        current.segments.map(([a, b], idx) => {
                            const ja = current.targetJoints[a];
                            const jb = current.targetJoints[b];
                            return (
                                <line
                                    key={`ghost-seg-${idx}`}
                                    x1={ja.x}
                                    y1={ja.y}
                                    x2={jb.x}
                                    y2={jb.y}
                                    stroke="#FFB900"
                                    strokeWidth="3.5"
                                    strokeDasharray="6 4"
                                    strokeLinecap="round"
                                    opacity={0.92}
                                />
                            );
                        })}

                    {/* Observed skeleton (#D40810 crimson solid) */}
                    {current.segments.map(([a, b], idx) => {
                        const ja = current.observedJoints[a];
                        const jb = current.observedJoints[b];
                        return (
                            <line
                                key={`obs-seg-${idx}`}
                                x1={ja.x}
                                y1={ja.y}
                                x2={jb.x}
                                y2={jb.y}
                                stroke="#D40810"
                                strokeWidth="3.2"
                                strokeLinecap="round"
                            />
                        );
                    })}

                    {showGhost &&
                        current.targetJoints.map((pt, idx) => (
                            <circle
                                key={`ghost-pt-${idx}`}
                                cx={pt.x}
                                cy={pt.y}
                                r={4.5}
                                fill="none"
                                stroke="#FFB900"
                                strokeWidth="1.8"
                            />
                        ))}

                    {current.observedJoints.map((pt, idx) => (
                        <circle
                            key={`obs-pt-${idx}`}
                            cx={pt.x}
                            cy={pt.y}
                            r={idx === 0 ? 7 : 3.8}
                            fill="#F4EDE0"
                            stroke="#0D0B0A"
                            strokeWidth="1.4"
                        />
                    ))}
                </svg>
            </div>

            {/* 4-column Frontier Telemetry Bar */}
            <div className="sm-telemetry-bar">
                <div className="sm-telemetry-cell">
                    <span className="sm-kpi-label">Selected Knee</span>
                    <strong>{current.observedAngleDeg}°</strong>
                </div>
                <div className="sm-telemetry-cell">
                    <span className="sm-kpi-label">Target Ghost</span>
                    <strong>{current.targetAngleDeg}°</strong>
                </div>
                <div className="sm-telemetry-cell">
                    <span className="sm-kpi-label">Min Knee Angle</span>
                    <strong>{minObservedKnee}°</strong>
                </div>
                <div className="sm-telemetry-cell">
                    <span className="sm-kpi-label">Alignment Delta</span>
                    <strong>{angleDelta >= 0 ? `+${angleDelta}°` : `${angleDelta}°`}</strong>
                </div>
            </div>

            <div className="sm-viewport-foot">
                {/* Replay Position Scrubber */}
                <label className="sm-field" style={{ gap: "4px" }}>
                    <span className="sm-kpi-label">Replay position</span>
                    <input
                        type="range"
                        min={0}
                        max={frames.length - 1}
                        step={1}
                        value={frameIndex}
                        className="sm-scrubber"
                        onChange={event => {
                            setPlaying(false);
                            setFrameIndex(Number(event.target.value));
                        }}
                    />
                </label>

                <div className="sm-action-row">
                    <button
                        type="button"
                        className="sm-btn sm-btn--primary"
                        onClick={() => setPlaying(prev => !prev)}
                    >
                        {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                        <span>{playing ? "Pause Replay" : "Play Replay"}</span>
                    </button>
                    <button
                        type="button"
                        className="sm-btn"
                        aria-label="Previous frame"
                        onClick={() => {
                            setPlaying(false);
                            setFrameIndex(prev => (prev - 1 + frames.length) % frames.length);
                        }}
                    >
                        <SkipBack size={14} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="sm-btn"
                        aria-label="Next frame"
                        onClick={() => {
                            setPlaying(false);
                            setFrameIndex(prev => (prev + 1) % frames.length);
                        }}
                    >
                        <SkipForward size={14} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="sm-btn"
                        aria-pressed={showGhost}
                        onClick={() => setShowGhost(prev => !prev)}
                    >
                        {showGhost ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
                        <span>{showGhost ? "Hide Ghost" : "Show Ghost"}</span>
                    </button>
                </div>

                {/* Clickable Joint-Angle Trace Bar Chart (Exact .p3-chart match) */}
                <div className="sm-subsection" style={{ gap: "4px" }}>
                    <div className="sm-chart-header">
                        <span className="sm-kpi-label">Joint-Angle Trace (Click Any Bar to Scrub)</span>
                        <span className="sm-meta-timestamp">{current.phaseLabel}</span>
                    </div>
                    <div className="sm-trace-chart" role="group" aria-label="Joint angle frame trace">
                        {frames.map((f, idx) => {
                            const heightPct = Math.max(8, (f.observedAngleDeg / 180) * 100);
                            const isActive = idx === frameIndex;
                            return (
                                <button
                                    key={f.frameNumber}
                                    type="button"
                                    className={`sm-trace-bar ${isActive ? "sm-trace-bar--active" : ""}`}
                                    style={{ height: `${heightPct}%` }}
                                    aria-label={`Jump to ${(f.timestampMs / 1000).toFixed(2)} seconds`}
                                    aria-pressed={isActive}
                                    onClick={() => {
                                        setPlaying(false);
                                        setFrameIndex(idx);
                                    }}
                                />
                            );
                        })}
                    </div>
                </div>

                {/* Timestamp-Linked Findings with Jump Buttons (1.2s ->) */}
                <div className="sm-subsection" style={{ gap: "6px" }}>
                    <span className="sm-kpi-label">Timestamp-Linked Findings</span>
                    <ul className="sm-row-list">
                        {findings.map(item => (
                            <li key={item.id} className="sm-row-item">
                                <span style={{ fontSize: "0.88rem" }}>{item.message}</span>
                                <button
                                    type="button"
                                    className="sm-jump-btn"
                                    onClick={() => handleJumpToTimestamp(item.timestampMs)}
                                >
                                    {(item.timestampMs / 1000).toFixed(1)}s ↗
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>

                {/* Reliability Engine Calibration Bar & 2x2 Joint Visibility Pills */}
                <div className="sm-subsection sm-subsection--divided" style={{ gap: "8px" }}>
                    <div className="sm-chart-header">
                        <span className="sm-kpi-label">
                            Reliability Engine · {abstained ? "Low Confidence (Abstained)" : "Calibrated · Tracking Locked"}
                        </span>
                        <span className="sm-meta-timestamp">{calibrationPct}%</span>
                    </div>
                    <div
                        className="sm-cal-bar"
                        role="progressbar"
                        aria-valuenow={calibrationPct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                    >
                        <div
                            className={`sm-cal-fill ${abstained ? "" : "sm-cal-fill--ready"}`}
                            style={{ width: `${calibrationPct}%` }}
                        />
                    </div>
                    <div className="sm-joint-grid">
                        {joints.map(joint => (
                            <div
                                key={joint.label}
                                className={`sm-joint-pill ${joint.ok ? "sm-joint-pill--ok" : "sm-joint-pill--bad"}`}
                            >
                                <span>
                                    {joint.ok ? "✓" : "○"} {joint.label}
                                </span>
                                <strong>{Math.round(joint.quality * 100)}%</strong>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="sm-callout">
                    <strong>Correction Cue:</strong> {current.cue}
                </div>

                <div className="sm-disclaimer">
                    Gold dashed overlay = synthetic counterfactual reference alignment; crimson solid
                    lines = illustrative observed trajectory. Respects individual mobility &amp; restrictions.
                </div>
            </div>
        </section>
    );
}
