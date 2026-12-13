import { useState, type FormEvent } from "react";
import { MessageSquare, Send } from "lucide-react";
import type { VoiceTranscriptEntry } from "../types.ts";
import { QUICK_ASSISTANT_PROMPTS } from "../voiceModel.ts";

interface AssistantChatPanelProps {
    transcript: ReadonlyArray<VoiceTranscriptEntry>;
    conversationId: string | null;
    sending: boolean;
    disabledForHold: boolean;
    recoveryLocked?: boolean;
    onSendPrompt: (message: string) => void;
}

export function AssistantChatPanel({
    transcript,
    conversationId,
    sending,
    disabledForHold,
    recoveryLocked = false,
    onSendPrompt,
}: AssistantChatPanelProps) {
    const [draft, setDraft] = useState("");

    function handleSubmit(event: FormEvent) {
        event.preventDefault();
        const trimmed = draft.trim();
        if (!trimmed || sending || recoveryLocked) return;
        setDraft("");
        onSendPrompt(trimmed);
    }

    return (
        <section className="sm-card p4-chat" aria-label="Conversational movement assistant">
            <header className="p4-section-head">
                <div><span className="p4-chat-kicker">Movement assistant</span><h3>Ask RED DEAD Lift</h3></div>
                <MessageSquare size={20} aria-hidden="true" />
            </header>
            {disabledForHold && <p className="p3-callout danger">Normal coaching is restricted until current safety is confirmed. Questions can receive safety guidance only.</p>}
            <div className="p4-chat-prompts" aria-label="Suggested questions">
                {QUICK_ASSISTANT_PROMPTS.map(prompt => (
                    <button key={prompt} type="button" className="sm-btn" disabled={sending || recoveryLocked} onClick={() => onSendPrompt(prompt)}>{prompt}</button>
                ))}
            </div>
            <div className="p4-transcript" role="log" aria-label="Conversation" aria-live="polite">
                {transcript.length === 0 ? <div className="p4-chat-empty"><MessageSquare size={26} aria-hidden="true" />
                    <strong>{conversationId ? 'Continue the conversation' : 'Start a conversation'}</strong><p>Ask about your findings, restrictions or practice recommendations.</p></div> :
                    transcript.map(entry => <article key={entry.id} className="p4-message" data-role={entry.role} data-playback={entry.playbackMode}>
                        <span className="p4-message-label">{entry.role === 'user' ? 'You' : entry.role === 'system' ? 'Service notice' : 'RED DEAD Lift'}</span>
                        <p>{entry.text}</p>
                    </article>)}
                {sending && <p className="p4-chat-thinking" role="status">Preparing a response…</p>}
            </div>
            <form onSubmit={handleSubmit} className="p4-chat-form">
                <input type="text" aria-label="Ask the RED DEAD Lift assistant" maxLength={200} className="sm-input"
                    placeholder={disabledForHold ? 'Ask about your safety hold' : 'Ask a question…'}
                    disabled={recoveryLocked} value={draft} onChange={event => setDraft(event.target.value)} />
                <button type="submit" className="sm-btn sm-btn--primary" disabled={sending || recoveryLocked || draft.trim().length === 0}>
                    <Send size={16} aria-hidden="true" /> Send
                </button>
            </form>
            <p className="p4-note">The assistant cannot diagnose injuries, clear return-to-sport or override safety alerts.</p>
        </section>
    );
}
