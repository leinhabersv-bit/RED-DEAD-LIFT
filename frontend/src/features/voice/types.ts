import type { createConfiguredApiClient } from "../../services/api.ts";
import type { ApiResult } from "../../services/api-client.ts";
import type {
    AudioMetadata,
    SafetyDecision,
    VoiceResult,
} from "../../types/contracts.ts";

export type VoiceClient = ReturnType<typeof createConfiguredApiClient>;

export type VoiceCuePriority = "routine" | "urgent";

export type VoicePlaybackMode =
    | "provider_audio"
    | "browser_speech"
    | "text_only"
    | "muted"
    | "blocked";

export interface VoiceCueItem {
    id: string;
    text: string;
    priority: VoiceCuePriority;
    language: string;
    createdAt: string;
}

export interface VoiceTranscriptEntry {
    id: string;
    role: "user" | "assistant" | "system";
    text: string;
    priority: VoiceCuePriority;
    playbackMode: VoicePlaybackMode;
    provenanceLabel: string;
    safetyStatus?: SafetyDecision["status"];
    timestamp: string;
}

export interface DerivedVoiceState {
    outcome: "idle" | "available" | "blocked" | "fallback" | "error";
    playbackMode: VoicePlaybackMode;
    isHeld: boolean;
    text: string;
    audio: AudioMetadata | null;
    safety: SafetyDecision | null;
    conversationId: string | null;
    failureMessage: string | null;
    policyVersion: string | null;
    provenanceLabel: string;
}

export interface VoiceCoachProps {
    /** Optional injected API client for P5 integration or unit tests. */
    client?: VoiceClient;
    /** Initial mock scenario (used when VITE_API_MODE=mock). */
    initialScenario?: string;
    /** Optional controlled scenario synchronized from a parent workspace shell. */
    controlledScenario?: string;
    /** Omit standalone topbar/compliance/footer when embedded inside a unified shell. */
    embedded?: boolean;
    /** Optional active session ID from P3/Dashboard handoff. */
    sessionId?: string | null;
    /** Optional safety decision ID from P2/P3 handoff. */
    safetyDecisionId?: string;
    /** Initial language tag. */
    initialLanguage?: string;
    /** Optional externally triggered cue text (e.g. from PracticeCoachPanel). */
    pendingCue?: { text: string; priority: VoiceCuePriority; nonce: number } | null;
    /** Optional navigation callback back to Dashboard. */
    onBackToDashboard?: () => void;
}

export interface VoiceInputBundle {
    result: ApiResult<VoiceResult> | null;
    muted: boolean;
    optedIn: boolean;
    browserSpeechSupported: boolean;
    nowIso?: string;
}
