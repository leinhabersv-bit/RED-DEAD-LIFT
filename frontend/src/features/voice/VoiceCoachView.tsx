import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Mic, Shield } from "lucide-react";
import { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type { VoiceResult } from "../../types/contracts.ts";
import { DEFAULT_SAFETY_DECISION_ID, DEFAULT_SESSION_ID } from "../coaching/coachingModel.ts";
import { MOCK_SCENARIOS } from "../dashboard/dashboardModel.ts";
import {
    SAFEMOVE_EVENTS,
    parseAssessmentCompleteDetail,
    type VoiceCueDetail,
} from "../dashboard/p4Events.ts";
import "../dashboard/dashboard.css";
import { AssistantChatPanel } from "./components/AssistantChatPanel.tsx";
import { VoicePlayerPanel } from "./components/VoicePlayerPanel.tsx";
import type {
    VoiceCoachProps,
    VoiceCueItem,
    VoiceCuePriority,
    VoiceTranscriptEntry,
} from "./types.ts";
import { deriveVoiceOutcome, enqueueVoiceCue } from "./voiceModel.ts";

function browserSupportsSpeech(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window;
}

function speakWithBrowser(text: string, language: string) {
    if (!browserSupportsSpeech()) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    window.speechSynthesis.speak(utterance);
}

export function VoiceCoachView({
    client,
    initialScenario = "healthy-athlete",
    controlledScenario,
    embedded = false,
    sessionId,
    safetyDecisionId = DEFAULT_SAFETY_DECISION_ID,
    initialLanguage = "en-US",
    pendingCue,
    onBackToDashboard,
}: VoiceCoachProps) {
    const [internalScenario, setInternalScenario] = useState(initialScenario);
    const scenario = controlledScenario ?? internalScenario;
    const [language, setLanguage] = useState(initialLanguage);
    const [optedIn, setOptedIn] = useState(false);
    const [muted, setMuted] = useState(false);
    const [loading, setLoading] = useState(false);
    const [latestResult, setLatestResult] = useState<ApiResult<VoiceResult> | null>(null);
    const [queue, setQueue] = useState<ReadonlyArray<VoiceCueItem>>([]);
    const [transcript, setTranscript] = useState<ReadonlyArray<VoiceTranscriptEntry>>([]);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [handoffSessionId, setHandoffSessionId] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    const activeClient = useMemo(
        () => client ?? createConfiguredApiClient({ mockScenario: scenario }),
        [client, scenario],
    );
    const isMockMode = activeClient.mode === "mock";
    const resolvedSessionId = handoffSessionId ?? sessionId ?? DEFAULT_SESSION_ID;
    const speechSupported = browserSupportsSpeech();

    const voiceState = useMemo(
        () =>
            deriveVoiceOutcome({
                result: latestResult,
                muted,
                optedIn,
                browserSpeechSupported: speechSupported,
            }),
        [latestResult, muted, optedIn, speechSupported],
    );

    async function dispatchSpeak(text: string, priority: VoiceCuePriority) {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        const cue: VoiceCueItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            text,
            priority,
            language,
            createdAt: new Date().toISOString(),
        };
        setQueue(prev => enqueueVoiceCue(prev, cue));
        if (priority === "urgent" && speechSupported) {
            window.speechSynthesis.cancel();
        }
        setLoading(true);

        const result = await activeClient.request(
            "speak",
            {
                body: {
                    session_id: resolvedSessionId,
                    safety_decision_id: safetyDecisionId,
                    text,
                    language,
                    data_mode: isMockMode ? "synthetic" : "real",
                },
            },
            { signal: controller.signal },
        );

        if (controller.signal.aborted) return;
        setLoading(false);
        setLatestResult(result);

        const derived = deriveVoiceOutcome({
            result,
            muted,
            optedIn,
            browserSpeechSupported: speechSupported,
        });
        if (!derived.isHeld && derived.playbackMode === "browser_speech") {
            speakWithBrowser(derived.text, language);
        }
    }

    async function dispatchChat(message: string) {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        const userEntry: VoiceTranscriptEntry = {
            id: `u-${Date.now()}`,
            role: "user",
            text: message,
            priority: "routine",
            playbackMode: "text_only",
            provenanceLabel: "Prompt",
            timestamp: new Date().toISOString(),
        };
        setTranscript(prev => [...prev, userEntry]);
        setLoading(true);

        const result = await activeClient.request(
            "chat",
            {
                body: {
                    session_id: resolvedSessionId,
                    safety_decision_id: safetyDecisionId,
                    conversation_id: conversationId,
                    message,
                    language,
                    data_mode: isMockMode ? "synthetic" : "real",
                },
            },
            { signal: controller.signal },
        );

        if (controller.signal.aborted) return;
        setLoading(false);
        setLatestResult(result);

        const derived = deriveVoiceOutcome({
            result,
            muted,
            optedIn,
            browserSpeechSupported: speechSupported,
        });
        if (derived.conversationId) {
            setConversationId(derived.conversationId);
        }
        const assistantEntry: VoiceTranscriptEntry = {
            id: `a-${Date.now()}`,
            role: "assistant",
            text: derived.text,
            priority: derived.isHeld ? "urgent" : "routine",
            playbackMode: derived.playbackMode,
            provenanceLabel: derived.provenanceLabel,
            safetyStatus: derived.safety?.status,
            timestamp: new Date().toISOString(),
        };
        setTranscript(prev => [...prev, assistantEntry]);

        if (!derived.isHeld && derived.playbackMode === "browser_speech") {
            speakWithBrowser(derived.text, language);
        }
    }

    useEffect(() => {
        if (!pendingCue) return;
        const controller = new AbortController();
        const cue = pendingCue;
        async function sendPending() {
            const res = await activeClient.request(
                "speak",
                {
                    body: {
                        session_id: resolvedSessionId,
                        safety_decision_id: safetyDecisionId,
                        text: cue.text,
                        language,
                        data_mode: isMockMode ? "synthetic" : "real",
                    },
                },
                { signal: controller.signal },
            );
            if (controller.signal.aborted) return;
            setLatestResult(res);
            setQueue(prev =>
                enqueueVoiceCue(prev, {
                    id: `ext-${cue.nonce}`,
                    text: cue.text,
                    priority: cue.priority,
                    language,
                    createdAt: new Date().toISOString(),
                }),
            );
        }
        void sendPending();
        return () => controller.abort();
    }, [activeClient, isMockMode, language, pendingCue, resolvedSessionId, safetyDecisionId]);

    useEffect(() => {
        function onAssessmentComplete(event: Event) {
            const detail = parseAssessmentCompleteDetail((event as CustomEvent).detail);
            if (!detail) return;
            setHandoffSessionId(detail.session_id);
        }

        function onVoiceCue(event: Event) {
            const raw = (event as CustomEvent).detail as VoiceCueDetail | undefined;
            if (!raw || typeof raw.text !== "string" || !raw.text.trim()) return;
            const priority: VoiceCuePriority = raw.priority === "urgent" ? "urgent" : "routine";
            setQueue(prev =>
                enqueueVoiceCue(prev, {
                    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    text: raw.text,
                    priority,
                    language: raw.language ?? language,
                    createdAt: new Date().toISOString(),
                }),
            );
            if (priority === "urgent" && speechSupported) {
                window.speechSynthesis.cancel();
            }
        }

        function onVoiceStop() {
            abortRef.current?.abort();
            if (speechSupported) window.speechSynthesis.cancel();
            setQueue([]);
            setLoading(false);
        }

        window.addEventListener(SAFEMOVE_EVENTS.assessmentComplete, onAssessmentComplete);
        window.addEventListener(SAFEMOVE_EVENTS.voiceCue, onVoiceCue);
        window.addEventListener(SAFEMOVE_EVENTS.voiceStop, onVoiceStop);
        return () => {
            window.removeEventListener(SAFEMOVE_EVENTS.assessmentComplete, onAssessmentComplete);
            window.removeEventListener(SAFEMOVE_EVENTS.voiceCue, onVoiceCue);
            window.removeEventListener(SAFEMOVE_EVENTS.voiceStop, onVoiceStop);
        };
    }, [language, speechSupported]);

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
            if (speechSupported) window.speechSynthesis.cancel();
        };
    }, [speechSupported]);

    function handleStopAll() {
        abortRef.current?.abort();
        if (speechSupported) window.speechSynthesis.cancel();
        setQueue([]);
        setLoading(false);
    }

    function handleToggleMute() {
        const nextMuted = !muted;
        if (nextMuted && speechSupported) {
            window.speechSynthesis.cancel();
        }
        setMuted(nextMuted);
    }

    return (
        <div className={`sm-dash ${embedded ? "sm-dash--embedded" : ""}`}>
            {!embedded && (
                <>
                    <header className="sm-nav">
                        <div className="sm-nav-inner">
                            <div className="sm-brand">
                                <div className="sm-brand-mark" aria-hidden="true">
                                    <Mic size={18} />
                                </div>
                                <div>
                                    <h1 className="sm-brand-title">
                                        RED DEAD <span className="sm-brand-accent">LIFT</span>
                                    </h1>
                                    <span className="sm-brand-sub">SAFEMOVE · P4 VOICE COACH &amp; ASSISTANT</span>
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
                                            onChange={event => {
                                                handleStopAll();
                                                setLatestResult(null);
                                                setInternalScenario(event.target.value);
                                            }}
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
                                    {muted ? "MUTED" : optedIn ? "AUDIO ON" : "TEXT-FIRST"}
                                </span>
                            </div>
                        </div>
                    </header>

                    <div className="sm-compliance-bar">
                        <div className="sm-compliance-inner">
                            <div className="sm-compliance-note">
                                <Shield size={14} color="#efb17f" aria-hidden="true" />
                                <span>
                                    Text cues remain visible in all modes. Urgent safety alerts interrupt routine speech.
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
                <section className="sm-banner" aria-label="Voice coach header">
                    <div>
                        <span className="sm-eyebrow">VOICE-X · CONVERSE-X · LINGUA-X</span>
                        <h2 className="sm-h1">Voice Coaching &amp; Movement Assistant</h2>
                        <p className="sm-subtitle">
                            Opt-in voice cues with urgent safety interruption, deterministic text-only
                            fallback, and grounded conversational guidance.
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

                <div className="sm-grid-2">
                    <VoicePlayerPanel
                        voiceState={voiceState}
                        queue={queue}
                        optedIn={optedIn}
                        muted={muted}
                        language={language}
                        loading={loading}
                        browserSpeechSupported={speechSupported}
                        onToggleOptIn={() => setOptedIn(prev => !prev)}
                        onToggleMute={handleToggleMute}
                        onLanguageChange={setLanguage}
                        onStopAll={handleStopAll}
                        onTriggerCue={(text, priority) => void dispatchSpeak(text, priority)}
                    />
                    <AssistantChatPanel
                        transcript={transcript}
                        conversationId={conversationId}
                        sending={loading}
                        disabledForHold={voiceState.isHeld}
                        onSendPrompt={msg => void dispatchChat(msg)}
                    />
                </div>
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
