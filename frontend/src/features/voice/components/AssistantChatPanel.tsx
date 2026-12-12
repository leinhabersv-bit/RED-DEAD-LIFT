import { useState, type FormEvent } from "react";
import { MessageSquare, Send } from "lucide-react";
import type { VoiceTranscriptEntry } from "../types.ts";
import { QUICK_ASSISTANT_PROMPTS } from "../voiceModel.ts";

interface AssistantChatPanelProps {
    transcript: ReadonlyArray<VoiceTranscriptEntry>;
    conversationId: string | null;
    sending: boolean;
    disabledForHold: boolean;
    onSendPrompt: (message: string) => void;
}

export function AssistantChatPanel({
    transcript,
    conversationId,
    sending,
    disabledForHold,
    onSendPrompt,
}: AssistantChatPanelProps) {
    const [draft, setDraft] = useState("");

    function handleSubmit(event: FormEvent) {
        event.preventDefault();
        const trimmed = draft.trim();
        if (!trimmed || sending) return;
        setDraft("");
        onSendPrompt(trimmed);
    }

    return (
        <section className="sm-card sm-card--ledger" aria-label="Conversational movement assistant">
            <div className="sm-card-header">
                <div>
                    <span className="sm-eyebrow">MOVEMENT ASSISTANT</span>
                    <h2 className="sm-card-title">Ask RED DEAD Lift</h2>
                </div>
                <span className="sm-pill">
                    {conversationId ? `THREAD ${conversationId.slice(0, 8)}` : "NEW SESSION"}
                </span>
            </div>

            <div className="sm-action-row">
                {QUICK_ASSISTANT_PROMPTS.map(prompt => (
                    <button
                        key={prompt}
                        type="button"
                        className="sm-btn"
                        style={{ minHeight: "36px", padding: "6px 12px", fontSize: "12.5px" }}
                        disabled={sending}
                        onClick={() => onSendPrompt(prompt)}
                    >
                        {prompt}
                    </button>
                ))}
            </div>

            <div
                style={{
                    background: "#fff8e7",
                    border: "1px solid #cfb391",
                    padding: "12px",
                    minHeight: "190px",
                    maxHeight: "320px",
                    overflowY: "auto",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                }}
            >
                {transcript.length === 0 ? (
                    <div className="sm-kpi-sub">
                        <MessageSquare size={14} style={{ verticalAlign: "text-bottom", marginRight: "6px" }} />
                        Ask a question above or select a quick prompt. Responses explain findings,
                        restrictions, and progress without diagnosing injuries.
                    </div>
                ) : (
                    transcript.map(entry => (
                        <div
                            key={entry.id}
                            className="sm-row-item"
                            style={{
                                borderLeftColor:
                                    entry.role === "user"
                                        ? "#b67b50"
                                        : entry.playbackMode === "blocked"
                                          ? "#8f281d"
                                          : "#2f684c",
                            }}
                        >
                            <div style={{ width: "100%" }}>
                                <div className="sm-callout-head">
                                    <span className="sm-kpi-label">
                                        {entry.role === "user" ? "YOU" : entry.role === "system" ? "STATUS" : "RED DEAD LIFT"} · {entry.provenanceLabel}
                                    </span>
                                    <span className="sm-meta-timestamp">{entry.playbackMode}</span>
                                </div>
                                <p style={{ margin: "4px 0 0", fontSize: "0.92rem" }}>
                                    {entry.text}
                                </p>
                            </div>
                        </div>
                    ))
                )}
            </div>

            <form onSubmit={handleSubmit} className="sm-action-row">
                <input
                    type="text"
                    aria-label="Ask the RED DEAD Lift assistant"
                    maxLength={200}
                    className="sm-input"
                    placeholder={
                        disabledForHold
                            ? "Safety hold active — prompts return safety guidance only"
                            : "Ask about your findings, pain alerts, or practice plan..."
                    }
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    style={{ flex: "1 1 240px" }}
                />
                <button
                    type="submit"
                    className="sm-btn sm-btn--primary"
                    disabled={sending || draft.trim().length === 0}
                >
                    <Send size={14} aria-hidden="true" />
                    <span>{sending ? "Sending..." : "Send"}</span>
                </button>
            </form>

            <div className="sm-disclaimer">
                The assistant cannot diagnose injuries, clear return-to-sport, or override safety alerts.
            </div>
        </section>
    );
}
