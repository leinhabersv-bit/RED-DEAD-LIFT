import { OctagonX, Play, Square, Volume2, VolumeX } from "lucide-react";
import type { DerivedVoiceState, VoiceCueItem, VoicePlaybackMode } from "../types.ts";
import { SUPPORTED_LANGUAGES } from "../voiceModel.ts";

interface VoicePlayerPanelProps {
    voiceState: DerivedVoiceState;
    queue: ReadonlyArray<VoiceCueItem>;
    optedIn: boolean;
    muted: boolean;
    language: string;
    loading: boolean;
    browserSpeechSupported: boolean;
    onToggleOptIn: () => void;
    onToggleMute: () => void;
    onLanguageChange: (language: string) => void;
    onStopAll: () => void;
    onTriggerCue: (text: string, priority: "routine" | "urgent") => void;
}

const MODE_BADGE: Record<VoicePlaybackMode, { label: string; className: string }> = {
    provider_audio: { label: "PROVIDER AUDIO", className: "sm-pill sm-pill--ok" },
    browser_speech: { label: "BROWSER SPEECH FALLBACK", className: "sm-pill sm-pill--amber" },
    text_only: { label: "TEXT-ONLY FALLBACK", className: "sm-pill sm-pill--crimson" },
    muted: { label: "MUTED (TEXT VISIBLE)", className: "sm-pill" },
    blocked: { label: "HELD BY SAFETY GATE", className: "sm-pill sm-pill--scarlet" },
};

export function VoicePlayerPanel({
    voiceState,
    queue,
    optedIn,
    muted,
    language,
    loading,
    browserSpeechSupported,
    onToggleOptIn,
    onToggleMute,
    onLanguageChange,
    onStopAll,
    onTriggerCue,
}: VoicePlayerPanelProps) {
    const modeBadge = MODE_BADGE[voiceState.playbackMode];

    return (
        <section className="sm-card" aria-label="Voice coaching player and controls">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">VOICE-X · PRIORITY AUDIO &amp; TEXT FALLBACK</span>
                    <h2 className="sm-card-title">SafeMove Voice Coach</h2>
                </div>
                <span className={modeBadge.className}>{modeBadge.label}</span>
            </div>

            <label className="sm-check-box">
                <input
                    type="checkbox"
                    checked={optedIn}
                    onChange={onToggleOptIn}
                />
                <span>Enable spoken coaching cues (opt-in)</span>
            </label>

            <div className="sm-action-row">
                <button
                    type="button"
                    className={`sm-btn ${muted ? "sm-btn--primary" : ""}`}
                    aria-pressed={muted}
                    onClick={onToggleMute}
                >
                    {muted ? <VolumeX size={14} aria-hidden="true" /> : <Volume2 size={14} aria-hidden="true" />}
                    <span>{muted ? "Unmute" : "Mute"}</span>
                </button>

                <button type="button" className="sm-btn" onClick={onStopAll}>
                    <Square size={14} aria-hidden="true" />
                    <span>Stop Speech</span>
                </button>

                <label className="sm-scenario-control">
                    <span className="sm-kpi-label">Language</span>
                    <select
                        aria-label="Voice language selector"
                        className="sm-select sm-select--paper"
                        value={language}
                        onChange={event => onLanguageChange(event.target.value)}
                    >
                        {SUPPORTED_LANGUAGES.map(item => (
                            <option key={item.tag} value={item.tag}>
                                {item.label}
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <div
                className={`sm-callout ${voiceState.isHeld || voiceState.outcome === "error" ? "sm-callout--danger" : ""}`}
                role={voiceState.isHeld ? "alert" : "status"}
                aria-live="polite"
            >
                <div className="sm-callout-head">
                    <strong>
                        {voiceState.isHeld
                            ? "Safety Hold Notice (Audio Blocked)"
                            : voiceState.outcome === "fallback"
                              ? "Deterministic Text Fallback"
                              : "Current Coaching Cue"}
                    </strong>
                    <span className="sm-meta-timestamp">{voiceState.provenanceLabel}</span>
                </div>
                <p style={{ margin: "6px 0 0", fontSize: "0.95rem" }}>{voiceState.text}</p>
                {voiceState.failureMessage && (
                    <div className="sm-kpi-sub" style={{ marginTop: "6px", color: "#7a1b12" }}>
                        Provider status: {voiceState.failureMessage}
                    </div>
                )}
            </div>

            {voiceState.audio && (
                <div className="sm-meta-cell">
                    <span className="sm-kpi-label">Audio Asset Metadata</span>
                    <div className="sm-kpi-sub">
                        {voiceState.audio.media_type} · {voiceState.audio.duration_seconds ?? "?"}s ·
                        Mock assets carry no live stream until ElevenLabs is integrated.
                    </div>
                </div>
            )}

            <div className="sm-action-row">
                <button
                    type="button"
                    className="sm-btn sm-btn--primary"
                    disabled={loading}
                    onClick={() =>
                        onTriggerCue(
                            "Keep both knees aligned over your second toe during descent.",
                            "routine",
                        )
                    }
                >
                    <Play size={14} aria-hidden="true" />
                    <span>Preview Routine Cue</span>
                </button>
                <button
                    type="button"
                    className="sm-btn sm-btn--stop"
                    disabled={loading}
                    onClick={() =>
                        onTriggerCue(
                            "Urgent stop: discomfort reported. Pause movement and review safety status.",
                            "urgent",
                        )
                    }
                >
                    <OctagonX size={14} aria-hidden="true" />
                    <span>Test Urgent Interruption</span>
                </button>
            </div>

            <div className="sm-subsection">
                <span className="sm-kpi-label">Priority Cue Queue ({queue.length})</span>
                {queue.length === 0 ? (
                    <div className="sm-kpi-sub">Queue clear — no overlapping cues.</div>
                ) : (
                    <ul className="sm-row-list">
                        {queue.map(item => (
                            <li key={item.id} className="sm-row-item">
                                <div className="sm-pill-group">
                                    <span
                                        className={`sm-pill ${
                                            item.priority === "urgent" ? "sm-pill--scarlet" : "sm-pill--amber"
                                        }`}
                                    >
                                        {item.priority}
                                    </span>
                                    <span>{item.text}</span>
                                </div>
                                <span className="sm-meta-timestamp">{item.language}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="sm-disclaimer">
                {browserSpeechSupported
                    ? "Browser Web Speech API available when opted in; text remains visible in all modes."
                    : "Web Speech API unavailable in this browser; operating in text-first fallback."}
            </div>
        </section>
    );
}
